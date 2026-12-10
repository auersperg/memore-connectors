import { gmail as createGoogleGmail, type gmail_v1 } from "@googleapis/gmail";
import { mapGoogleError, ProviderOpError } from "./errors.ts";
import {
  buildRfc5322Message,
  type ComposeAttachmentData,
  decodeBase64Url,
  encodeBase64,
  extractBulkSignals,
  extractPayloadContent,
  formatIsoDate,
  getHeaderValue,
  mapLabelsToFlags,
  normalizeSnippet,
  parseAddressHeader,
  sha256Hex,
  truncateChars,
} from "./mime.ts";
import type {
  BinaryPayloadRef,
  CallContext,
  MailArchiveRequest,
  MailArchiveResponse,
  MailAttachmentRequest,
  MailAttachmentResponse,
  MailCapabilities,
  MailComposeRequest,
  MailDraftResponse,
  MailFlagRequest,
  MailFlagResponse,
  MailListMailboxesRequest,
  MailListMailboxesResponse,
  MailMailbox,
  MailMoveRequest,
  MailMoveResponse,
  MailReadRequest,
  MailReadResponse,
  MailSearchRequest,
  MailSearchResponse,
  MailSendResponse,
  MailSummary,
  WatchCapabilities,
  WatchEventItem,
  WatchPollRequest,
  WatchPollResponse,
} from "./types.ts";

export const MAIL_CAPABILITIES: MailCapabilities = {
  supportsSend: true,
  supportsDrafts: true,
  supportsMove: true,
  supportsFlags: true,
  supportsArchive: true,
  supportsAttachmentsRead: true,
  supportsAttachmentsSend: true,
  supportsThreading: true,
  supportsLabels: true,
  supportsWatch: true,
};

export const WATCH_CAPABILITIES: WatchCapabilities = {
  supportsWatch: true,
  minIntervalMinutes: 3,
  supportsBulkSignals: true,
  supportsCursorReset: true,
};

const MAX_CONCURRENT_GETS = 6;
const SYSTEM_MAILBOX_LABELS = new Set([
  "INBOX",
  "SENT",
  "DRAFT",
  "TRASH",
  "SPAM",
  "STARRED",
  "IMPORTANT",
]);
const NON_MOVABLE_LABELS = new Set(["SENT", "DRAFT", "UNREAD", "CHAT"]);

export interface GmailFactoryOptions {
  /** Test-only override for fake Gmail REST endpoints. */
  rootUrl?: string;
}

function getAccessToken(ctx: CallContext): string {
  const token = ctx.secrets.get("access_token")?.trim();
  if (!token) {
    throw new ProviderOpError("MISSING_SECRET", "Missing required `access_token` process secret");
  }
  return token;
}

function makeClient(ctx: CallContext, opts?: GmailFactoryOptions): gmail_v1.Gmail {
  const token = getAccessToken(ctx);
  return createGoogleGmail({
    version: "v1",
    rootUrl: opts?.rootUrl,
    headers: { Authorization: `Bearer ${token}` },
    fetchImplementation: globalThis.fetch,
    retry: false,
  });
}

function mapSpecialUse(labelId: string): string | undefined {
  switch (labelId) {
    case "INBOX":
      return "inbox";
    case "SENT":
      return "sent";
    case "DRAFT":
      return "drafts";
    case "TRASH":
      return "trash";
    case "SPAM":
      return "junk";
    default:
      return undefined;
  }
}

function primaryMailboxFromLabels(
  labelIds?: string[] | null,
  labelNameById?: Map<string, string>,
): string {
  const set = new Set(labelIds ?? []);
  if (set.has("INBOX")) return "INBOX";
  if (set.has("DRAFT")) return "DRAFT";
  if (set.has("SENT")) return "SENT";
  if (set.has("TRASH")) return "TRASH";
  if (set.has("SPAM")) return "SPAM";
  for (const id of labelIds ?? []) {
    if (
      id !== "UNREAD" &&
      id !== "STARRED" &&
      id !== "IMPORTANT" &&
      !id.startsWith("CATEGORY_")
    ) {
      return labelNameById?.get(id) ?? id;
    }
  }
  return "Archive";
}

function validateDateYmd(raw: string, field: string): string {
  const trimmed = raw.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    throw new ProviderOpError("INVALID_INPUT", `\`${field}\` must be YYYY-MM-DD`);
  }
  return trimmed.replace(/-/g, "/");
}

function quoteGmailTerm(val: string): string {
  const cleaned = val.replace(/[\r\n]/g, " ").trim();
  if (/[()\s"]/.test(cleaned)) {
    return `"${cleaned.replace(/"/g, '\\"')}"`;
  }
  return cleaned;
}

function hasControlChar(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function validateAddressList(list: string[] | undefined, key: string): string[] {
  if (!list) return [];
  if (!Array.isArray(list)) {
    throw new ProviderOpError("INVALID_INPUT", `\`${key}\` must be an array of email strings`);
  }
  const out: string[] = [];
  for (const raw of list) {
    if (typeof raw !== "string") {
      throw new ProviderOpError("INVALID_INPUT", `\`${key}\` must contain valid email strings`);
    }
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > 320 || hasControlChar(trimmed)) {
      throw new ProviderOpError("INVALID_INPUT", `\`${key}\` must contain valid email strings`);
    }
    out.push(trimmed);
  }
  return out;
}

async function runBounded<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let idx = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const i = idx++;
      if (i >= items.length) return;
      results[i] = await worker(items[i]);
    }
  });
  await Promise.all(runners);
  return results;
}

async function decodeComposeAttachments(
  refs: BinaryPayloadRef[] | undefined,
  ctx: CallContext,
): Promise<ComposeAttachmentData[]> {
  if (!refs || refs.length === 0) return [];
  const out: ComposeAttachmentData[] = [];
  for (let i = 0; i < refs.length; i++) {
    const ref = refs[i];
    if (ref.kind === "inline") {
      const bin = atob(ref.dataBase64);
      const bytes = new Uint8Array(bin.length);
      for (let j = 0; j < bin.length; j++) bytes[j] = bin.charCodeAt(j);
      out.push({
        filename: ref.filename?.trim() || `attachment-${i + 1}`,
        mimeType: ref.mimeType || "application/octet-stream",
        bytes,
      });
    } else if (ref.kind === "stream") {
      if (!ctx.readBinaryIn) {
        throw new ProviderOpError("INVALID_INPUT", "Binary stream reader unavailable for attachment");
      }
      const bytes = await ctx.readBinaryIn();
      out.push({
        filename: ref.filename?.trim() || `attachment-${i + 1}`,
        mimeType: ref.mimeType || "application/octet-stream",
        bytes,
      });
    }
  }
  return out;
}

function parseStartHistoryId(cursor: unknown): string | undefined {
  if (cursor === null || cursor === undefined) return undefined;
  if (typeof cursor === "string" && cursor.trim()) return cursor.trim();
  if (typeof cursor === "number" && Number.isFinite(cursor)) return String(cursor);
  if (typeof cursor === "object") {
    const hid = (cursor as { historyId?: unknown }).historyId;
    if (typeof hid === "string" && hid.trim()) return hid.trim();
    if (typeof hid === "number" && Number.isFinite(hid)) return String(hid);
  }
  return undefined;
}

export function createGmailHandlers(opts?: GmailFactoryOptions) {
  async function listLabels(
    client: gmail_v1.Gmail,
    signal: AbortSignal,
  ): Promise<gmail_v1.Schema$Label[]> {
    try {
      const res = await client.users.labels.list({ userId: "me" }, { signal });
      return res.data.labels ?? [];
    } catch (err) {
      throw mapGoogleError(err, "list labels");
    }
  }

  async function resolveLabel(
    client: gmail_v1.Gmail,
    rawMailbox: string,
    signal: AbortSignal,
  ): Promise<{ id: string; name: string } | null> {
    const trimmed = rawMailbox.trim();
    const upper = trimmed.toUpperCase();
    const aliases: Record<string, string> = {
      INBOX: "INBOX",
      SENT: "SENT",
      "SENT MESSAGES": "SENT",
      "SENT ITEMS": "SENT",
      DRAFT: "DRAFT",
      DRAFTS: "DRAFT",
      TRASH: "TRASH",
      "DELETED MESSAGES": "TRASH",
      SPAM: "SPAM",
      JUNK: "SPAM",
      STARRED: "STARRED",
      IMPORTANT: "IMPORTANT",
    };
    const labels = await listLabels(client, signal);
    const aliasTarget = aliases[upper];
    if (aliasTarget) {
      const found = labels.find((l) => l.id === aliasTarget);
      return { id: aliasTarget, name: found?.name ?? aliasTarget };
    }
    const byId = labels.find((l) => l.id === trimmed);
    if (byId?.id) return { id: byId.id, name: byId.name ?? byId.id };
    const lower = trimmed.toLowerCase();
    const byName = labels.find((l) => l.name?.toLowerCase() === lower);
    if (byName?.id) return { id: byName.id, name: byName.name ?? byName.id };
    return null;
  }

  async function prepareCompose(
    client: gmail_v1.Gmail,
    req: MailComposeRequest,
    requireFields: boolean,
    ctx: CallContext,
  ): Promise<{
    to: string[];
    cc: string[];
    bcc: string[];
    subject: string;
    text: string;
    rawBase64Url: string;
    messageIdHeader: string;
    threadId?: string;
  }> {
    const to = validateAddressList(req?.to, "to");
    const cc = validateAddressList(req?.cc, "cc");
    const bcc = validateAddressList(req?.bcc, "bcc");
    if (requireFields && to.length === 0) {
      throw new ProviderOpError(
        "INVALID_INPUT",
        "`to` must include at least one recipient email address",
      );
    }
    if (to.length + cc.length + bcc.length > 50) {
      throw new ProviderOpError("INVALID_INPUT", "At most 50 total recipients are allowed");
    }

    const subject = typeof req?.subject === "string" ? req.subject.trim() : "";
    if (subject.length > 500) {
      throw new ProviderOpError("INVALID_INPUT", "`subject` must be text up to 500 characters");
    }
    if (requireFields && !subject) {
      throw new ProviderOpError("INVALID_INPUT", "`subject` is required");
    }

    const text = typeof req?.text === "string" ? req.text : "";
    if (text.length > 64_000) {
      throw new ProviderOpError("INVALID_INPUT", "`text` must be plain text up to 64000 characters");
    }
    if (requireFields && !text.trim()) {
      throw new ProviderOpError("INVALID_INPUT", "`text` is required");
    }

    let inReplyTo: string | undefined;
    let references: string | undefined;
    let threadId: string | undefined;
    const replyRef = req?.replyToMessageId?.trim();
    if (replyRef) {
      if (replyRef.length > 500 || hasControlChar(replyRef)) {
        throw new ProviderOpError(
          "INVALID_INPUT",
          "`replyToMessageId` must be at most 500 printable characters",
        );
      }
      if (replyRef.includes("@") || replyRef.startsWith("<")) {
        if (/\s/.test(replyRef)) {
          throw new ProviderOpError(
            "INVALID_INPUT",
            "`replyToMessageId` must be a message id or RFC 5322 Message-ID",
          );
        }
        const normalized = `<${replyRef.replace(/^<+|>+$/g, "")}>`;
        inReplyTo = normalized;
        references = normalized;
      } else {
        try {
          const orig = await client.users.messages.get(
            {
              userId: "me",
              id: replyRef,
              format: "metadata",
              metadataHeaders: ["Message-ID", "References"],
            },
            { signal: ctx.signal },
          );
          threadId = orig.data.threadId ?? undefined;
          const mid = getHeaderValue(orig.data.payload?.headers, "Message-ID")?.trim();
          const prevRefs = getHeaderValue(orig.data.payload?.headers, "References")?.trim();
          if (mid) {
            inReplyTo = mid;
            const refList = prevRefs ? prevRefs.split(/\s+/).filter(Boolean) : [];
            if (!refList.includes(mid)) refList.push(mid);
            references = refList.join(" ");
          }
        } catch (err) {
          throw mapGoogleError(err, "resolve reply-to message");
        }
      }
    }

    const attachments = await decodeComposeAttachments(req.attachments, ctx);
    const { rawBase64Url, messageIdHeader } = buildRfc5322Message({
      to,
      cc,
      bcc,
      subject,
      text,
      inReplyTo,
      references,
      attachments,
    });
    return { to, cc, bcc, subject, text, rawBase64Url, messageIdHeader, threadId };
  }

  async function watchPoll(
    req: WatchPollRequest,
    ctx: CallContext,
  ): Promise<WatchPollResponse> {
    const client = makeClient(ctx, opts);
    const startHistoryId = parseStartHistoryId(req?.cursor);
    const maxItems = typeof req?.maxItems === "number" && Number.isInteger(req.maxItems) &&
        req.maxItems > 0
      ? req.maxItems
      : 50;

    // First run (no cursor): baseline silently using current profile historyId.
    if (!startHistoryId) {
      try {
        const profile = await client.users.getProfile({ userId: "me" }, { signal: ctx.signal });
        const historyId = String(profile.data.historyId ?? "0");
        return { cursor: { historyId }, items: [] };
      } catch (err) {
        throw mapGoogleError(err, "watch baseline profile");
      }
    }

    // Subsequent run: fetch INBOX messageAdded history since startHistoryId.
    const addedIds: string[] = [];
    const seenIds = new Set<string>();
    let latestHistoryId = startHistoryId;
    let pageToken: string | undefined;

    try {
      do {
        const res = await client.users.history.list(
          {
            userId: "me",
            startHistoryId,
            labelId: "INBOX",
            historyTypes: ["messageAdded"],
            maxResults: 500,
            pageToken,
          },
          { signal: ctx.signal },
        );
        if (res.data.historyId) {
          latestHistoryId = String(res.data.historyId);
        }
        for (const h of res.data.history ?? []) {
          for (const added of h.messagesAdded ?? []) {
            const msg = added.message;
            const id = msg?.id?.trim();
            if (!id || seenIds.has(id)) continue;
            // If labelIds are returned in history, skip messages not in INBOX.
            if (msg?.labelIds && !msg.labelIds.includes("INBOX")) continue;
            seenIds.add(id);
            addedIds.push(id);
          }
        }
        pageToken = res.data.nextPageToken ?? undefined;
      } while (pageToken);
    } catch (err) {
      const mapped = mapGoogleError(err, "watch history list");
      if (mapped.code === "NOT_FOUND") {
        // HistoryId expired (HTTP 404/410): re-baseline silently and signal cursor reset.
        try {
          const profile = await client.users.getProfile({ userId: "me" }, { signal: ctx.signal });
          const freshId = String(profile.data.historyId ?? "0");
          return { cursor: { historyId: freshId }, items: [], reset: true };
        } catch (pErr) {
          throw mapGoogleError(pErr, "watch reset profile");
        }
      }
      throw mapped;
    }

    const candidates = addedIds.slice(0, maxItems);
    const inspected = await runBounded(candidates, MAX_CONCURRENT_GETS, async (id) => {
      try {
        const res = await client.users.messages.get(
          {
            userId: "me",
            id,
            format: "metadata",
            metadataHeaders: ["List-Id", "Precedence", "Auto-Submitted"],
          },
          { signal: ctx.signal },
        );
        const labels = res.data.labelIds;
        // Match iCloud read-only INBOX UNSEEN semantics: skip already-read or archived messages.
        if (labels && (!labels.includes("INBOX") || !labels.includes("UNREAD"))) {
          return null;
        }
        const signals = extractBulkSignals(res.data.payload?.headers);
        const item: WatchEventItem = {
          id,
          kind: "mail",
          scope: "INBOX",
        };
        if (signals) item.signals = signals;
        return item;
      } catch (err) {
        const mapped = mapGoogleError(err, "watch message metadata");
        if (mapped.code === "NOT_FOUND") return null;
        // Fail open on transient single-message metadata fetch errors (matching iCloud watcher).
        return { id, kind: "mail", scope: "INBOX" } as WatchEventItem;
      }
    });

    const items = inspected.filter((x): x is WatchEventItem => x !== null);
    return {
      cursor: { historyId: latestHistoryId },
      items,
    };
  }

  return {
    watchPoll,
    handlers: {
      "mail.mailboxes": async (
        _req: MailListMailboxesRequest,
        ctx: CallContext,
      ): Promise<MailListMailboxesResponse> => {
        const client = makeClient(ctx, opts);
        const labels = await listLabels(client, ctx.signal);
        const mailboxes: MailMailbox[] = [];
        for (const l of labels) {
          const id = l.id?.trim();
          const name = l.name?.trim();
          if (!id || !name) continue;
          if (l.type === "system" && !SYSTEM_MAILBOX_LABELS.has(id)) continue;
          const entry: MailMailbox = { id, name };
          const su = mapSpecialUse(id);
          if (su) entry.specialUse = su;
          mailboxes.push(entry);
        }
        return { mailboxes };
      },

      "mail.search": async (
        req: MailSearchRequest,
        ctx: CallContext,
      ): Promise<MailSearchResponse> => {
        const limit = req?.limit ?? 20;
        if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
          throw new ProviderOpError("INVALID_INPUT", "`limit` must be 1..50");
        }
        const mailboxRaw = req?.mailbox?.trim() || "INBOX";
        const client = makeClient(ctx, opts);

        let labelIds: string[] | undefined;
        let mailboxName = mailboxRaw;
        const isAllMail = mailboxRaw.toLowerCase() === "all" ||
          mailboxRaw.toLowerCase() === "all mail";
        if (!isAllMail) {
          const resolved = await resolveLabel(client, mailboxRaw, ctx.signal);
          if (!resolved) {
            throw new ProviderOpError("NOT_FOUND", `Mailbox/label not found: ${mailboxRaw}`);
          }
          labelIds = [resolved.id];
          mailboxName = resolved.name;
        } else {
          mailboxName = "All Mail";
        }

        const qParts: string[] = [];
        if (req?.from?.trim()) qParts.push(`from:${quoteGmailTerm(req.from)}`);
        if (req?.to?.trim()) qParts.push(`to:${quoteGmailTerm(req.to)}`);
        if (req?.subject?.trim()) qParts.push(`subject:${quoteGmailTerm(req.subject)}`);
        if (req?.text?.trim()) qParts.push(req.text.trim());
        if (req?.since?.trim()) qParts.push(`after:${validateDateYmd(req.since, "since")}`);
        if (req?.before?.trim()) qParts.push(`before:${validateDateYmd(req.before, "before")}`);
        if (req?.unseen === true) qParts.push("is:unread");
        if (req?.unseen === false) qParts.push("is:read");
        if (req?.flagged === true) qParts.push("is:starred");
        if (req?.flagged === false) qParts.push("-is:starred");

        let listRes: gmail_v1.Schema$ListMessagesResponse;
        try {
          const res = await client.users.messages.list(
            {
              userId: "me",
              labelIds,
              q: qParts.length > 0 ? qParts.join(" ") : undefined,
              maxResults: limit,
              pageToken: req?.cursor?.trim() || undefined,
            },
            { signal: ctx.signal },
          );
          listRes = res.data;
        } catch (err) {
          throw mapGoogleError(err, "search messages");
        }

        const msgRefs = (listRes.messages ?? []).slice(0, limit);
        const summaries = await runBounded(msgRefs, MAX_CONCURRENT_GETS, async (ref) => {
          const id = ref.id?.trim();
          if (!id) return null;
          try {
            const res = await client.users.messages.get(
              {
                userId: "me",
                id,
                format: "metadata",
                metadataHeaders: ["From", "To", "Subject", "Date"],
              },
              { signal: ctx.signal },
            );
            const m = res.data;
            const hdrs = m.payload?.headers;
            const summary: MailSummary = {
              id,
              mailbox: mailboxName,
              from: parseAddressHeader(getHeaderValue(hdrs, "From")),
              to: parseAddressHeader(getHeaderValue(hdrs, "To")),
              subject: (getHeaderValue(hdrs, "Subject") ?? "").trim(),
              flags: mapLabelsToFlags(m.labelIds),
              size: Number(m.sizeEstimate ?? 0),
              snippet: normalizeSnippet(m.snippet ?? ""),
            };
            const dateIso = formatIsoDate(getHeaderValue(hdrs, "Date"), m.internalDate);
            if (dateIso) summary.date = dateIso;
            return summary;
          } catch (err) {
            const mapped = mapGoogleError(err, "fetch message summary");
            if (mapped.code === "NOT_FOUND") return null;
            throw mapped;
          }
        });

        const messages = summaries.filter((m): m is MailSummary => m !== null);
        const out: MailSearchResponse = { mailbox: mailboxName, messages };
        if (listRes.nextPageToken) {
          out.truncated = true;
          out.nextCursor = listRes.nextPageToken;
        }
        return out;
      },

      "mail.read": async (
        req: MailReadRequest,
        ctx: CallContext,
      ): Promise<MailReadResponse> => {
        const messageId = req?.messageId?.trim();
        if (!messageId) throw new ProviderOpError("INVALID_INPUT", "`messageId` is required");
        const maxChars = req?.maxChars ?? 8000;
        if (!Number.isInteger(maxChars) || maxChars < 200 || maxChars > 24_000) {
          throw new ProviderOpError("INVALID_INPUT", "`maxChars` must be 200..24000");
        }

        const client = makeClient(ctx, opts);
        let msg: gmail_v1.Schema$Message;
        try {
          const res = await client.users.messages.get(
            { userId: "me", id: messageId, format: "full" },
            { signal: ctx.signal },
          );
          msg = res.data;
        } catch (err) {
          throw mapGoogleError(err, "read message");
        }

        const hdrs = msg.payload?.headers;
        const { text: fullText, attachments } = extractPayloadContent(msg.payload);
        const { text, truncated } = truncateChars(fullText, maxChars);

        const out: MailReadResponse = {
          id: msg.id ?? messageId,
          mailbox: primaryMailboxFromLabels(msg.labelIds),
          from: parseAddressHeader(getHeaderValue(hdrs, "From")),
          to: parseAddressHeader(getHeaderValue(hdrs, "To")),
          subject: (getHeaderValue(hdrs, "Subject") ?? "").trim(),
          flags: mapLabelsToFlags(msg.labelIds),
          size: Number(msg.sizeEstimate ?? 0),
          text,
          attachments: attachments.map((a) => a.meta),
        };
        const cc = parseAddressHeader(getHeaderValue(hdrs, "Cc"));
        if (cc.length > 0) out.cc = cc;
        const replyTo = parseAddressHeader(getHeaderValue(hdrs, "Reply-To"));
        if (replyTo.length > 0) out.replyTo = replyTo;
        const dateIso = formatIsoDate(getHeaderValue(hdrs, "Date"), msg.internalDate);
        if (dateIso) out.date = dateIso;
        const messageIdHeader = getHeaderValue(hdrs, "Message-ID")?.trim();
        if (messageIdHeader) out.messageIdHeader = messageIdHeader;
        const inReplyTo = getHeaderValue(hdrs, "In-Reply-To")?.trim();
        if (inReplyTo) out.inReplyTo = inReplyTo;
        if (truncated) out.bodyTruncated = true;
        return out;
      },

      "mail.attachment": async (
        req: MailAttachmentRequest,
        ctx: CallContext,
      ): Promise<MailAttachmentResponse> => {
        const messageId = req?.messageId?.trim();
        if (!messageId) throw new ProviderOpError("INVALID_INPUT", "`messageId` is required");
        const hasIndex = req.attachmentIndex !== undefined && req.attachmentIndex !== null;
        const filenameQuery = req.filename?.trim() ?? "";
        if (!hasIndex && !filenameQuery) {
          throw new ProviderOpError("INVALID_INPUT", "Provide `attachmentIndex` or `filename`");
        }
        if (
          hasIndex &&
          (!Number.isInteger(req.attachmentIndex) ||
            req.attachmentIndex! < 0 ||
            req.attachmentIndex! > 255)
        ) {
          throw new ProviderOpError("INVALID_INPUT", "`attachmentIndex` must be 0..255");
        }

        const client = makeClient(ctx, opts);
        let msg: gmail_v1.Schema$Message;
        try {
          const res = await client.users.messages.get(
            { userId: "me", id: messageId, format: "full" },
            { signal: ctx.signal },
          );
          msg = res.data;
        } catch (err) {
          throw mapGoogleError(err, "fetch message for attachment");
        }

        const { attachments } = extractPayloadContent(msg.payload);
        const chosen = attachments.find((a) => {
          if (hasIndex && a.meta.index === req.attachmentIndex) return true;
          if (filenameQuery && a.meta.filename.toLowerCase() === filenameQuery.toLowerCase()) {
            return true;
          }
          return false;
        });
        if (!chosen) {
          throw new ProviderOpError("NOT_FOUND", "Attachment not found on message");
        }

        let bytes: Uint8Array;
        if (chosen.inlineData) {
          bytes = decodeBase64Url(chosen.inlineData);
        } else if (chosen.attachmentId) {
          try {
            const attRes = await client.users.messages.attachments.get(
              { userId: "me", messageId, id: chosen.attachmentId },
              { signal: ctx.signal },
            );
            bytes = attRes.data.data ? decodeBase64Url(attRes.data.data) : new Uint8Array(0);
          } catch (err) {
            throw mapGoogleError(err, "download attachment");
          }
        } else {
          bytes = new Uint8Array(0);
        }

        const sha256 = await sha256Hex(bytes);
        let payload: BinaryPayloadRef;
        if (ctx.downloadStreamId !== undefined && ctx.writeBinaryOut) {
          await ctx.writeBinaryOut(bytes);
          payload = {
            kind: "stream",
            streamId: ctx.downloadStreamId,
            mimeType: chosen.meta.mimeType,
            filename: chosen.meta.filename,
            sizeBytes: bytes.byteLength,
            sha256,
          };
        } else {
          payload = {
            kind: "inline",
            dataBase64: encodeBase64(bytes),
            mimeType: chosen.meta.mimeType,
            filename: chosen.meta.filename,
            sizeBytes: bytes.byteLength,
          };
        }

        return {
          filename: chosen.meta.filename,
          mimeType: chosen.meta.mimeType,
          size: bytes.byteLength,
          payload,
        };
      },

      "mail.draft": async (
        req: MailComposeRequest,
        ctx: CallContext,
      ): Promise<MailDraftResponse> => {
        const client = makeClient(ctx, opts);
        const built = await prepareCompose(client, req, false, ctx);
        let draftId: string | undefined;
        try {
          const res = await client.users.drafts.create(
            {
              userId: "me",
              requestBody: {
                message: {
                  raw: built.rawBase64Url,
                  ...(built.threadId ? { threadId: built.threadId } : {}),
                },
              },
            },
            { signal: ctx.signal },
          );
          draftId = res.data.id ?? undefined;
        } catch (err) {
          throw mapGoogleError(err, "create draft");
        }
        return {
          saved: true,
          mailbox: "DRAFT",
          messageIdHeader: built.messageIdHeader,
          to: built.to,
          subject: built.subject,
          ...(draftId ? { draftId } : {}),
        };
      },

      "mail.send": async (
        req: MailComposeRequest,
        ctx: CallContext,
      ): Promise<MailSendResponse> => {
        const client = makeClient(ctx, opts);
        const built = await prepareCompose(client, req, true, ctx);
        try {
          await client.users.messages.send(
            {
              userId: "me",
              requestBody: {
                raw: built.rawBase64Url,
                ...(built.threadId ? { threadId: built.threadId } : {}),
              },
            },
            { signal: ctx.signal },
          );
        } catch (err) {
          throw mapGoogleError(err, "send message");
        }
        return {
          sent: true,
          messageIdHeader: built.messageIdHeader,
          recipientCount: built.to.length + built.cc.length + built.bcc.length,
        };
      },

      "mail.archive": async (
        req: MailArchiveRequest,
        ctx: CallContext,
      ): Promise<MailArchiveResponse> => {
        const messageId = req?.messageId?.trim();
        if (!messageId) throw new ProviderOpError("INVALID_INPUT", "`messageId` is required");

        const client = makeClient(ctx, opts);
        let currentLabels: string[];
        try {
          const cur = await client.users.messages.get(
            { userId: "me", id: messageId, format: "minimal" },
            { signal: ctx.signal },
          );
          currentLabels = cur.data.labelIds ?? [];
        } catch (err) {
          throw mapGoogleError(err, "read message for archive");
        }
        const fromMailbox = primaryMailboxFromLabels(currentLabels);

        try {
          await client.users.messages.modify(
            {
              userId: "me",
              id: messageId,
              requestBody: { removeLabelIds: ["INBOX"] },
            },
            { signal: ctx.signal },
          );
        } catch (err) {
          throw mapGoogleError(err, "archive message");
        }

        return {
          archived: true,
          fromMailbox,
          toMailbox: "Archive",
        };
      },

      "mail.move": async (
        req: MailMoveRequest,
        ctx: CallContext,
      ): Promise<MailMoveResponse> => {
        const messageId = req?.messageId?.trim();
        if (!messageId) throw new ProviderOpError("INVALID_INPUT", "`messageId` is required");
        const destRaw = req?.destinationMailbox?.trim();
        if (!destRaw || destRaw.length > 200) {
          throw new ProviderOpError("INVALID_INPUT", "`destinationMailbox` is required");
        }

        const client = makeClient(ctx, opts);
        const dest = await resolveLabel(client, destRaw, ctx.signal);
        if (!dest) {
          throw new ProviderOpError("NOT_FOUND", `Destination label not found: ${destRaw}`);
        }
        if (NON_MOVABLE_LABELS.has(dest.id)) {
          throw new ProviderOpError(
            "INVALID_INPUT",
            `Cannot move messages directly into system label ${dest.name}`,
          );
        }

        const labels = await listLabels(client, ctx.signal);
        const labelNameById = new Map(
          labels.filter((l) => l.id && l.name).map((l) => [l.id!, l.name!]),
        );

        let currentLabels: string[];
        try {
          const cur = await client.users.messages.get(
            { userId: "me", id: messageId, format: "minimal" },
            { signal: ctx.signal },
          );
          currentLabels = cur.data.labelIds ?? [];
        } catch (err) {
          throw mapGoogleError(err, "read message for move");
        }
        const fromMailbox = primaryMailboxFromLabels(currentLabels, labelNameById);

        const removeLabelIds: string[] = [];
        for (const lid of currentLabels) {
          if (lid === dest.id) continue;
          if (lid === "INBOX" || lid === "TRASH" || lid === "SPAM") {
            removeLabelIds.push(lid);
          }
        }

        try {
          await client.users.messages.modify(
            {
              userId: "me",
              id: messageId,
              requestBody: {
                addLabelIds: [dest.id],
                ...(removeLabelIds.length > 0 ? { removeLabelIds } : {}),
              },
            },
            { signal: ctx.signal },
          );
        } catch (err) {
          throw mapGoogleError(err, "move message");
        }

        return {
          moved: true,
          fromMailbox,
          toMailbox: dest.name,
        };
      },

      "mail.flag": async (
        req: MailFlagRequest,
        ctx: CallContext,
      ): Promise<MailFlagResponse> => {
        const messageId = req?.messageId?.trim();
        if (!messageId) throw new ProviderOpError("INVALID_INPUT", "`messageId` is required");
        const hasSeen = typeof req?.seen === "boolean";
        const hasFlagged = typeof req?.flagged === "boolean";
        if (!hasSeen && !hasFlagged) {
          throw new ProviderOpError("INVALID_INPUT", "Provide `seen` and/or `flagged`");
        }

        const addLabelIds: string[] = [];
        const removeLabelIds: string[] = [];
        if (req.seen === true) removeLabelIds.push("UNREAD");
        if (req.seen === false) addLabelIds.push("UNREAD");
        if (req.flagged === true) addLabelIds.push("STARRED");
        if (req.flagged === false) removeLabelIds.push("STARRED");

        const client = makeClient(ctx, opts);
        try {
          await client.users.messages.modify(
            {
              userId: "me",
              id: messageId,
              requestBody: {
                ...(addLabelIds.length > 0 ? { addLabelIds } : {}),
                ...(removeLabelIds.length > 0 ? { removeLabelIds } : {}),
              },
            },
            { signal: ctx.signal },
          );
        } catch (err) {
          throw mapGoogleError(err, "flag message");
        }

        const out: MailFlagResponse = { updated: true, id: messageId };
        if (hasSeen) out.seen = req.seen;
        if (hasFlagged) out.flagged = req.flagged;
        return out;
      },

      "watch.poll": watchPoll,
    },
  };
}

const defaultInstance = createGmailHandlers();

const provider = {
  name: "gmail",
  capabilities: ["mail@1", "watch@1"],
  mailCapabilities: MAIL_CAPABILITIES,
  watchCapabilities: WATCH_CAPABILITIES,
  handlers: defaultInstance.handlers,
  async watch(cursor: string | null, ctx: CallContext): Promise<WatchPollResponse> {
    let parsedCursor: WatchPollRequest["cursor"] = null;
    if (cursor) {
      try {
        parsedCursor = JSON.parse(cursor);
      } catch {
        parsedCursor = cursor;
      }
    }
    return await defaultInstance.watchPoll({ cursor: parsedCursor }, ctx);
  },
};

export default provider;
