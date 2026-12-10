/**
 * Warm IMAP (993 TLS) + SMTP (587 STARTTLS) mail provider engine built on
 * `imapflow@2.12.2`, `mailparser@3.15.2`, and `nodemailer@10.6.5`.
 *
 * Generic IMAP/SMTP with iCloud as the default preset (`imap.mail.me.com:993`,
 * `smtp.mail.me.com:587`). All network traffic flows through the configured
 * HTTP CONNECT proxy (`HTTPS_PROXY` / `config.proxyUrl`); no PII, addresses,
 * subjects, or message bodies are logged.
 */

import { Buffer } from "node:buffer";
import { ImapFlow, type MessageStructureObject, type SearchObject } from "imapflow";
import { simpleParser } from "mailparser";
import nodemailer from "nodemailer";
import {
  buildRfc5322,
  type ComposeMail,
  type MailAttachmentInput,
  normalizeRawMessageId,
  parseAndValidateEmail,
  rejectHeaderInjection,
} from "./compose.ts";
import {
  invalidInput,
  missingSecret,
  notFound,
  payloadTooLarge,
  ProviderCallError,
  sanitizeErrorText,
  unauthorized,
  unavailable,
} from "./errors.ts";
import {
  classifyBulkHeaders,
  clipChecked,
  decodeMessageId,
  decodePartSnippet,
  encodeMessageId,
  foldGerman,
  formatFlags,
  formatIsoDate,
  formatParsedAddresses,
  hasControlChar,
  makeSnippet,
  type PartEncoding,
  rejectImapControl,
  resolveSpecialUse,
  selectMessageBody,
  type SnippetPartTarget,
} from "./text.ts";
import type {
  BinaryPayloadRef,
  CallContext,
  ImapMailConfig,
  JsonValue,
  MailArchiveRequest,
  MailArchiveResponse,
  MailAttachmentMeta,
  MailAttachmentRequest,
  MailAttachmentResponse,
  MailChangesResponse,
  MailComposeRequest,
  MailDraftResponse,
  MailFlagRequest,
  MailFlagResponse,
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
  WatchEventItem,
  WatchFilterSignals,
  WatchPollRequest,
  WatchPollResponse,
} from "./types.ts";

export const DEFAULT_ICLOUD_IMAP_HOST = "imap.mail.me.com";
export const DEFAULT_ICLOUD_IMAP_PORT = 993;
export const DEFAULT_ICLOUD_SMTP_HOST = "smtp.mail.me.com";
export const DEFAULT_ICLOUD_SMTP_PORT = 587;
const ICLOUD_LOCAL_PART_DOMAINS = ["icloud.com", "me.com", "mac.com"];

const CONNECT_TIMEOUT_MS = 10_000;
const OP_TIMEOUT_MS = 20_000;
const SEND_TIMEOUT_MS = 20_000;
const NOOP_TIMEOUT_MS = 5_000;
const IMAP_SESSION_IDLE_TTL_MS = 300_000;
const IMAP_NOOP_IDLE_THRESHOLD_MS = 60_000;
const IMAP_MAILBOX_CACHE_TTL_MS = 300_000;
const SEARCH_PREVIEW_BYTES = 8_192;
const MAX_READ_FULL_BYTES = 20 * 1024 * 1024;
const MAX_ATTACHMENT_MSG_BYTES = 36 * 1024 * 1024;
const MAX_FILE_BYTES = 32 * 1024 * 1024;
const MAX_MAILBOXES = 200;

export interface ResolvedMailConfig {
  preset: "icloud" | "generic";
  imapHost: string;
  imapPort: number;
  imapTls: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpStarttls: boolean;
  smtpSecure: boolean;
  proxyUrl?: string;
  tlsCa?: string;
  localPartFallbackDomains: string[];
}

function readEnvProxy(): string | undefined {
  try {
    const raw = Deno.env.get("HTTPS_PROXY") || Deno.env.get("HTTP_PROXY");
    if (raw && raw.trim().length > 0) return raw.trim();
  } catch {
    // --allow-env not granted
  }
  return undefined;
}

export function resolveMailConfig(raw: unknown): ResolvedMailConfig {
  const cfg = (raw && typeof raw === "object" ? raw : {}) as ImapMailConfig;
  const isIcloud = cfg.preset === "icloud" || (!cfg.imapHost && !cfg.smtpHost);
  const preset: "icloud" | "generic" = isIcloud ? "icloud" : "generic";

  const imapHost = (cfg.imapHost?.trim() || DEFAULT_ICLOUD_IMAP_HOST);
  const imapPort = typeof cfg.imapPort === "number" && cfg.imapPort > 0
    ? cfg.imapPort
    : DEFAULT_ICLOUD_IMAP_PORT;
  const imapTls = cfg.imapTls ?? true;

  const smtpHost = (cfg.smtpHost?.trim() || (isIcloud ? DEFAULT_ICLOUD_SMTP_HOST : imapHost));
  const smtpPort = typeof cfg.smtpPort === "number" && cfg.smtpPort > 0
    ? cfg.smtpPort
    : DEFAULT_ICLOUD_SMTP_PORT;
  const smtpStarttls = cfg.smtpStarttls ?? true;
  const smtpSecure = cfg.smtpSecure ?? false;

  const proxyUrl = cfg.proxyUrl === null
    ? undefined
    : (cfg.proxyUrl?.trim() || readEnvProxy());

  const localPartFallbackDomains = Array.isArray(cfg.localPartFallbackDomains)
    ? cfg.localPartFallbackDomains.map((d) => d.toLowerCase())
    : (isIcloud || imapHost.toLowerCase().endsWith(".mail.me.com"))
    ? ICLOUD_LOCAL_PART_DOMAINS
    : [];

  return {
    preset,
    imapHost,
    imapPort,
    imapTls,
    smtpHost,
    smtpPort,
    smtpStarttls,
    smtpSecure,
    proxyUrl,
    tlsCa: cfg.tlsCa,
    localPartFallbackDomains,
  };
}

interface MailCredentials {
  username: string;
  password: string;
  fingerprint: string;
}

function extractCredentials(ctx: CallContext): MailCredentials {
  const username = ctx.secrets.get("username")?.trim() ?? "";
  const password = ctx.secrets.get("app_password") ?? ctx.secrets.get("password") ?? "";
  if (!username || !password) {
    throw missingSecret("Mail credentials (`username`, `app_password`) are required");
  }
  return { username, password, fingerprint: `${username}\0${password}` };
}

function isAuthError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as {
    authenticationFailed?: boolean;
    code?: string;
    serverResponseCode?: string;
    responseStatus?: string;
    responseCode?: number;
    responseText?: string;
    message?: string;
  };
  if (e.authenticationFailed === true) return true;
  if (e.code === "EAUTH") return true;
  if (e.serverResponseCode === "AUTHENTICATIONFAILED") return true;
  if (e.responseCode === 530 || e.responseCode === 535) return true;
  const text = `${e.responseText ?? ""} ${e.message ?? ""}`.toLowerCase();
  if (
    e.responseStatus === "NO" &&
    (text.includes("invalid credentials") || text.includes("authentication") || text.includes("login"))
  ) {
    return true;
  }
  return false;
}

function isImapLogicalNo(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as {
    responseStatus?: string;
    mailboxMissing?: boolean;
    serverResponseCode?: string;
  };
  return (
    e.mailboxMissing === true ||
    e.serverResponseCode === "NONEXISTENT" ||
    e.responseStatus === "NO"
  );
}

async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  timeoutMessage: string,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) {
    throw unavailable("Mail operation cancelled");
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(unavailable(timeoutMessage)), ms);
        if (signal) {
          onAbort = () => reject(unavailable("Mail operation cancelled"));
          signal.addEventListener("abort", onAbort, { once: true });
        }
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener("abort", onAbort);
  }
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function findSnippetParts(bs: MessageStructureObject | undefined): SnippetPartTarget[] {
  if (!bs) return [];
  const plains: SnippetPartTarget[] = [];
  const htmls: SnippetPartTarget[] = [];

  const walk = (node: MessageStructureObject) => {
    if (node.childNodes && node.childNodes.length > 0) {
      for (const child of node.childNodes) {
        walk(child);
      }
      return;
    }
    const octets = node.size ?? 0;
    if (octets === 0) return;
    if ((node.disposition ?? "").toLowerCase() === "attachment") return;
    const ty = (node.type ?? "").toLowerCase();
    const isPlain = ty === "text/plain";
    const isHtml = ty === "text/html";
    if (!isPlain && !isHtml) return;
    const rawEnc = (node.encoding ?? "7bit").toLowerCase();
    const encoding: PartEncoding = rawEnc === "base64"
      ? "base64"
      : rawEnc === "quoted-printable"
      ? "quoted-printable"
      : "plain";
    const charset = node.parameters?.charset;
    const target: SnippetPartTarget = {
      part: node.part || "1",
      isHtml,
      charset,
      encoding,
      octets,
    };
    if (isPlain) plains.push(target);
    else htmls.push(target);
  };
  walk(bs);

  const goodPlainIdx = plains.findIndex((p) => p.octets >= 32);
  let bestPlain: SnippetPartTarget | undefined;
  if (goodPlainIdx >= 0) {
    bestPlain = plains.splice(goodPlainIdx, 1)[0];
  } else if (plains.length > 0) {
    bestPlain = plains.shift();
  }
  const bestHtml = htmls.length > 0 ? htmls.shift() : undefined;

  if (bestPlain && bestHtml) {
    return bestPlain.octets < 32 ? [bestHtml] : [bestPlain, bestHtml];
  }
  if (bestPlain) {
    return plains.length > 0 ? [bestPlain, plains[0]] : [bestPlain];
  }
  if (bestHtml) {
    return htmls.length > 0 ? [bestHtml, htmls[0]] : [bestHtml];
  }
  return [];
}

function findSpecialMailbox(boxes: MailMailbox[], role: string, fallback: string): string {
  const hit = boxes.find((b) => b.specialUse === role);
  return hit ? hit.name : fallback;
}

function parseIsoDateArg(raw: string | null | undefined, field: string): Date | undefined {
  if (raw === null || raw === undefined) return undefined;
  const t = raw.trim();
  if (t.length === 0) return undefined;
  const m = t.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) {
    throw invalidInput(`\`${field}\` must be YYYY-MM-DD`);
  }
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== mo - 1 ||
    dt.getUTCDate() !== d
  ) {
    throw invalidInput(`\`${field}\` must be YYYY-MM-DD`);
  }
  return dt;
}

function validateOptSearchStr(
  raw: string | null | undefined,
  field: string,
  max: number,
): string | undefined {
  if (raw === null || raw === undefined) return undefined;
  if (typeof raw !== "string" || Array.from(raw).length > max) {
    throw invalidInput(`\`${field}\` must be text up to ${max} characters`);
  }
  if (hasControlChar(raw)) {
    throw invalidInput(`\`${field}\` must not contain control characters`);
  }
  const t = raw.trim();
  return t.length === 0 ? undefined : t;
}

function encodeSearchCursor(beforeUid: number): string {
  return Buffer.from(JSON.stringify({ beforeUid }), "utf8").toString("base64url");
}

function decodeSearchCursor(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed || !/^[A-Za-z0-9_-]+$/.test(trimmed)) {
    throw invalidInput("Invalid search `cursor`");
  }
  try {
    const parsed = JSON.parse(Buffer.from(trimmed, "base64url").toString("utf8")) as {
      beforeUid?: unknown;
    };
    if (
      typeof parsed?.beforeUid === "number" &&
      Number.isInteger(parsed.beforeUid) &&
      parsed.beforeUid > 0 &&
      parsed.beforeUid <= 0xFFFFFFFF
    ) {
      return parsed.beforeUid;
    }
  } catch {
    // fall through
  }
  throw invalidInput("Invalid search `cursor`");
}

interface ParsedWatchCursor {
  uidValidity: number | null;
  lastUid: number;
}

function parseWatchCursor(raw: JsonValue | null | undefined): ParsedWatchCursor | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "number" && Number.isInteger(raw) && raw >= 0 && raw <= 0xFFFFFFFF) {
    return { uidValidity: null, lastUid: raw };
  }
  if (typeof raw === "object" && !Array.isArray(raw)) {
    const obj = raw as Record<string, JsonValue>;
    const lastUid = obj.lastUid;
    const uv = obj.uidValidity;
    if (typeof lastUid === "number" && Number.isInteger(lastUid) && lastUid >= 0 && lastUid <= 0xFFFFFFFF) {
      const uidValidity = typeof uv === "number" && Number.isInteger(uv) && uv > 0 ? uv : null;
      return { uidValidity, lastUid };
    }
  }
  throw invalidInput("Invalid watch cursor");
}

function normalizeMessageIdHeader(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim().replace(/^<+|>+$/g, "");
  return trimmed.length > 0 ? `<${trimmed}>` : undefined;
}

function normalizeInReplyTo(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim().replace(/^<+|>+$/g, "");
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Extracts raw plain-text and HTML body parts from a `mailparser` result.
 * Uses `skipHtmlToText: true` so `parsed.text` is ONLY populated from actual
 * `text/plain` parts, ensuring HTML-only messages always render through our
 * exact `htmlTextBody` port of `backend/src/text/html.rs`.
 */
async function parseRawMessage(raw: Buffer | Uint8Array) {
  return await simpleParser(Buffer.from(raw), {
    skipHtmlToText: true,
    skipTextToHtml: true,
    skipImageLinks: true,
  });
}

function extractTextFromParsed(parsed: Awaited<ReturnType<typeof parseRawMessage>>): string {
  const plainBodies = typeof parsed.text === "string" && parsed.text.length > 0
    ? [parsed.text]
    : [];
  const htmlBodies = typeof parsed.html === "string" && parsed.html.length > 0
    ? [parsed.html]
    : [];
  return selectMessageBody(plainBodies, htmlBodies);
}

interface CachedSession {
  client: ImapFlow;
  credFingerprint: string;
  lastUsedMs: number;
  mailboxes?: { fetchedAtMs: number; list: MailMailbox[] };
}

export class ImapMailEngine {
  private readonly cfg: ResolvedMailConfig;
  private cached: CachedSession | null = null;
  private opQueue: Promise<void> = Promise.resolve();

  constructor(rawConfig: unknown) {
    this.cfg = resolveMailConfig(rawConfig);
  }

  private runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.opQueue.then(fn, fn);
    this.opQueue = run.then(
      () => {},
      () => {},
    );
    return run;
  }

  private buildImapFlow(user: string, pass: string): ImapFlow {
    const opts: Record<string, unknown> = {
      host: this.cfg.imapHost,
      port: this.cfg.imapPort,
      secure: this.cfg.imapTls,
      auth: { user, pass },
      logger: false,
      disableAutoIdle: true,
      connectionTimeout: CONNECT_TIMEOUT_MS,
      greetingTimeout: CONNECT_TIMEOUT_MS,
      socketTimeout: OP_TIMEOUT_MS,
    };
    if (!this.cfg.imapTls) {
      opts.doSTARTTLS = false;
    } else {
      opts.tls = {
        servername: this.cfg.imapHost,
        rejectUnauthorized: true,
        ...(this.cfg.tlsCa ? { ca: [this.cfg.tlsCa] } : {}),
      };
    }
    if (this.cfg.proxyUrl) {
      opts.proxy = this.cfg.proxyUrl;
    }
    const client = new ImapFlow(opts as ConstructorParameters<typeof ImapFlow>[0]);
    // Prevent unhandled EventEmitter 'error' crashes on unexpected server disconnects.
    client.on("error", () => {});
    return client;
  }

  private async openImap(creds: MailCredentials, signal?: AbortSignal): Promise<CachedSession> {
    const attemptConnect = async (loginUser: string): Promise<ImapFlow> => {
      const client = this.buildImapFlow(loginUser, creds.password);
      try {
        await withTimeout(
          client.connect(),
          CONNECT_TIMEOUT_MS,
          "Timed out connecting to IMAP server",
          signal,
        );
        return client;
      } catch (err) {
        try {
          client.close();
        } catch {
          // ignore
        }
        throw err;
      }
    };

    try {
      const client = await attemptConnect(creds.username);
      return { client, credFingerprint: creds.fingerprint, lastUsedMs: Date.now() };
    } catch (err) {
      if (isAuthError(err)) {
        const atIdx = creds.username.indexOf("@");
        if (atIdx > 0) {
          const local = creds.username.slice(0, atIdx);
          const domain = creds.username.slice(atIdx + 1).toLowerCase();
          if (this.cfg.localPartFallbackDomains.includes(domain)) {
            try {
              const retryClient = await attemptConnect(local);
              return {
                client: retryClient,
                credFingerprint: creds.fingerprint,
                lastUsedMs: Date.now(),
              };
            } catch (retryErr) {
              if (isAuthError(retryErr)) {
                throw unauthorized(
                  "Mail credentials were rejected; verify IMAP Mail is enabled and reconnect",
                );
              }
              throw unavailable("IMAP login failed");
            }
          }
        }
        throw unauthorized(
          "Mail credentials were rejected; verify IMAP Mail is enabled and reconnect",
        );
      }
      if (err instanceof ProviderCallError) throw err;
      throw unavailable("Could not reach IMAP server");
    }
  }

  private async dropCached(): Promise<void> {
    const cur = this.cached;
    this.cached = null;
    if (cur) {
      try {
        await cur.client.logout();
      } catch {
        try {
          cur.client.close();
        } catch {
          // ignore
        }
      }
    }
  }

  private async withImap<T>(
    creds: MailCredentials,
    retryOnTransport: boolean,
    signal: AbortSignal | undefined,
    fn: (sess: CachedSession) => Promise<T>,
  ): Promise<T> {
    return await this.runSerialized(async () => {
      let reused = false;
      const now = Date.now();
      if (this.cached) {
        const expired = now - this.cached.lastUsedMs >= IMAP_SESSION_IDLE_TTL_MS;
        const credChanged = this.cached.credFingerprint !== creds.fingerprint;
        const closed = !this.cached.client.usable;
        if (expired || credChanged || closed) {
          await this.dropCached();
        } else if (now - this.cached.lastUsedMs >= IMAP_NOOP_IDLE_THRESHOLD_MS) {
          try {
            await withTimeout(
              this.cached.client.noop(),
              NOOP_TIMEOUT_MS,
              "IMAP NOOP timed out",
              signal,
            );
            reused = true;
          } catch {
            await this.dropCached();
          }
        } else {
          reused = true;
        }
      }

      if (!this.cached) {
        this.cached = await this.openImap(creds, signal);
        reused = false;
      }

      const execute = async (sess: CachedSession): Promise<T> => {
        return await withTimeout(
          fn(sess),
          OP_TIMEOUT_MS,
          "IMAP operation timed out",
          signal,
        );
      };

      try {
        const res = await execute(this.cached);
        this.cached.lastUsedMs = Date.now();
        return res;
      } catch (err) {
        if (err instanceof ProviderCallError && err.code !== "UNAVAILABLE") {
          if (this.cached) this.cached.lastUsedMs = Date.now();
          throw err;
        }
        // Transport / protocol error -> drop broken session; retry once if reused & safe.
        await this.dropCached();
        if (reused && retryOnTransport && !signal?.aborted) {
          this.cached = await this.openImap(creds, signal);
          try {
            const res = await execute(this.cached);
            this.cached.lastUsedMs = Date.now();
            return res;
          } catch (retryErr) {
            if (retryErr instanceof ProviderCallError && retryErr.code !== "UNAVAILABLE") {
              if (this.cached) this.cached.lastUsedMs = Date.now();
              throw retryErr;
            }
            await this.dropCached();
            if (retryErr instanceof ProviderCallError) throw retryErr;
            throw unavailable(
              sanitizeErrorText("IMAP operation failed", [creds.password, this.cfg.proxyUrl ?? ""]),
            );
          }
        }
        if (err instanceof ProviderCallError) throw err;
        throw unavailable(
          sanitizeErrorText("IMAP operation failed", [creds.password, this.cfg.proxyUrl ?? ""]),
        );
      }
    });
  }

  private async listMailboxesInSession(sess: CachedSession, forceRefresh: boolean): Promise<MailMailbox[]> {
    if (
      !forceRefresh &&
      sess.mailboxes &&
      Date.now() - sess.mailboxes.fetchedAtMs < IMAP_MAILBOX_CACHE_TTL_MS
    ) {
      return sess.mailboxes.list;
    }
    let rawBoxes;
    try {
      rawBoxes = await sess.client.list();
    } catch (err) {
      if (isImapLogicalNo(err)) throw notFound("Failed to list mailboxes");
      throw unavailable("Failed to list mailboxes");
    }
    const list: MailMailbox[] = [];
    for (const entry of rawBoxes) {
      const name = entry.path;
      if (!name) continue;
      const specialUse = resolveSpecialUse(entry.specialUse, entry.flags, name);
      list.push(specialUse ? { name, specialUse } : { name });
      if (list.length >= MAX_MAILBOXES) break;
    }
    sess.mailboxes = { fetchedAtMs: Date.now(), list };
    return list;
  }

  async mailboxes(ctx: CallContext): Promise<MailListMailboxesResponse> {
    const creds = extractCredentials(ctx);
    const list = await this.withImap(creds, true, ctx.signal, async (sess) => {
      return await this.listMailboxesInSession(sess, false);
    });
    return { mailboxes: list };
  }

  async search(req: MailSearchRequest, ctx: CallContext): Promise<MailSearchResponse> {
    const creds = extractCredentials(ctx);

    const rawMailbox = req.mailbox ?? "INBOX";
    if (typeof rawMailbox !== "string" || rawMailbox.trim().length === 0 || Array.from(rawMailbox).length > 200) {
      throw invalidInput("`mailbox` must be a mailbox name up to 200 characters");
    }
    const mailbox = rawMailbox.trim();
    rejectImapControl(mailbox, "mailbox");

    let limit = 20;
    if (req.limit !== undefined && req.limit !== null) {
      if (typeof req.limit !== "number" || !Number.isInteger(req.limit) || req.limit < 1 || req.limit > 50) {
        throw invalidInput("`limit` must be 1..50");
      }
      limit = req.limit;
    }

    const from = validateOptSearchStr(req.from, "from", 200);
    const to = validateOptSearchStr(req.to, "to", 200);
    const subject = validateOptSearchStr(req.subject, "subject", 200);
    const text = validateOptSearchStr(req.text, "text", 200);
    const since = parseIsoDateArg(req.since, "since");
    const before = parseIsoDateArg(req.before, "before");

    if (req.unseen !== undefined && req.unseen !== null && typeof req.unseen !== "boolean") {
      throw invalidInput("`unseen` must be a boolean");
    }
    if (req.flagged !== undefined && req.flagged !== null && typeof req.flagged !== "boolean") {
      throw invalidInput("`flagged` must be a boolean");
    }

    const beforeUid = req.cursor ? decodeSearchCursor(req.cursor) : undefined;

    const searchQuery: SearchObject = {};
    let hasCriteria = false;
    if (from) {
      searchQuery.from = from;
      hasCriteria = true;
    }
    if (to) {
      searchQuery.to = to;
      hasCriteria = true;
    }
    if (subject) {
      searchQuery.subject = subject;
      hasCriteria = true;
    }
    if (text) {
      searchQuery.text = text;
      hasCriteria = true;
    }
    if (since) {
      searchQuery.since = since;
      hasCriteria = true;
    }
    if (before) {
      searchQuery.before = before;
      hasCriteria = true;
    }
    if (typeof req.unseen === "boolean") {
      searchQuery.seen = !req.unseen;
      hasCriteria = true;
    }
    if (typeof req.flagged === "boolean") {
      searchQuery.flagged = req.flagged;
      hasCriteria = true;
    }
    if (!hasCriteria) {
      searchQuery.all = true;
    }

    return await this.withImap(creds, true, ctx.signal, async (sess) => {
      let lock;
      try {
        lock = await sess.client.getMailboxLock(mailbox, { readOnly: true });
      } catch (err) {
        if (isImapLogicalNo(err)) throw notFound("Mailbox not found or inaccessible");
        throw unavailable("Mailbox not found or inaccessible");
      }
      try {
        const found = await sess.client.search(searchQuery, { uid: true });
        let uids = Array.isArray(found) ? [...found] : [];
        uids.sort((a, b) => b - a);
        if (beforeUid !== undefined) {
          uids = uids.filter((u) => u < beforeUid);
        }
        const truncated = uids.length > limit;
        const pageUids = uids.slice(0, limit);
        if (pageUids.length === 0) {
          return { mailbox, messages: [] };
        }

        // Step 2: metadata + BODYSTRUCTURE + headers (BODY.PEEK never sets \Seen).
        const byUid = new Map<number, MailSummary>();
        const candidatesByUid = new Map<number, SnippetPartTarget[]>();
        const metaMsgs = [];
        for await (
          const msg of sess.client.fetch(
            pageUids.join(","),
            {
              uid: true,
              flags: true,
              internalDate: true,
              size: true,
              bodyStructure: true,
              headers: ["from", "to", "cc", "subject", "date", "message-id"],
            },
            { uid: true },
          )
        ) {
          metaMsgs.push(msg);
        }

        for (const msg of metaMsgs) {
          if (!msg.uid) continue;
          const uid = msg.uid;
          const size = msg.size ?? 0;
          const flags = formatFlags(msg.flags);
          const internalDate = formatIsoDate(msg.internalDate);
          let fromAddrs: string[] = [];
          let toAddrs: string[] = [];
          let subj = "";
          let dateStr = internalDate;
          if (msg.headers && msg.headers.byteLength > 0) {
            try {
              const parsedHdr = await parseRawMessage(msg.headers);
              fromAddrs = formatParsedAddresses(parsedHdr.from);
              toAddrs = formatParsedAddresses(parsedHdr.to);
              subj = (parsedHdr.subject ?? "").trim();
              dateStr = formatIsoDate(parsedHdr.date) ?? internalDate;
            } catch {
              // keep empty headers
            }
          }
          const summary: MailSummary = {
            id: encodeMessageId(mailbox, uid),
            uid,
            mailbox,
            from: fromAddrs,
            to: toAddrs,
            subject: subj,
            ...(dateStr ? { date: dateStr } : {}),
            flags,
            size,
            snippet: "",
          };
          byUid.set(uid, summary);

          const candidates = findSnippetParts(msg.bodyStructure);
          if (candidates.length > 0) {
            candidatesByUid.set(uid, candidates);
          }
        }

        // Step 3: bounded 8 KiB BODY.PEEK previews grouped by section.
        if (candidatesByUid.size > 0) {
          const uidsByPart = new Map<string, Set<number>>();
          for (const [uid, targets] of candidatesByUid) {
            for (const t of targets) {
              let s = uidsByPart.get(t.part);
              if (!s) {
                s = new Set();
                uidsByPart.set(t.part, s);
              }
              s.add(uid);
            }
          }
          const decodedByUid = new Map<number, Map<string, string>>();
          for (const [part, partUids] of uidsByPart) {
            const seq = [...partUids].sort((a, b) => a - b).join(",");
            try {
              for await (
                const fetched of sess.client.fetch(
                  seq,
                  { uid: true, bodyParts: [{ key: part, start: 0, maxLength: SEARCH_PREVIEW_BYTES }] },
                  { uid: true },
                )
              ) {
                if (!fetched.uid || !fetched.bodyParts) continue;
                const targets = candidatesByUid.get(fetched.uid);
                const target = targets?.find((c) => c.part === part);
                if (!target) continue;
                const rawBuf = fetched.bodyParts.get(part) ??
                  fetched.bodyParts.get(`${part}<0>`) ??
                  fetched.bodyParts.values().next().value;
                if (rawBuf && rawBuf.byteLength > 0) {
                  const snippet = decodePartSnippet(target, rawBuf);
                  if (snippet.length > 0) {
                    let m = decodedByUid.get(fetched.uid);
                    if (!m) {
                      m = new Map();
                      decodedByUid.set(fetched.uid, m);
                    }
                    m.set(part, snippet);
                  }
                }
              }
            } catch {
              // Ignore individual preview section fetch failure; fallback handles empty snippets.
            }
          }

          for (const [uid, targets] of candidatesByUid) {
            const decoded = decodedByUid.get(uid);
            if (!decoded) continue;
            for (const t of targets) {
              const sn = decoded.get(t.part);
              if (sn) {
                const sum = byUid.get(uid);
                if (sum) sum.snippet = sn;
                break;
              }
            }
          }
        }

        // Step 4: fallback to full-message extraction for non-empty messages with empty snippet.
        const fallbackUids = pageUids.filter((u) => {
          const s = byUid.get(u);
          return s !== undefined && s.snippet.length === 0 && s.size > 0;
        });
        if (fallbackUids.length > 0) {
          try {
            for await (
              const fetched of sess.client.fetch(
                fallbackUids.join(","),
                { uid: true, source: { start: 0, maxLength: MAX_READ_FULL_BYTES } },
                { uid: true },
              )
            ) {
              if (!fetched.uid || !fetched.source) continue;
              const parsed = await parseRawMessage(fetched.source);
              const snippet = makeSnippet(extractTextFromParsed(parsed));
              const sum = byUid.get(fetched.uid);
              if (sum && snippet.length > 0) {
                sum.snippet = snippet;
              }
            }
          } catch {
            // Keep empty snippet if fallback fails
          }
        }

        const messages = pageUids
          .map((u) => byUid.get(u))
          .filter((m): m is MailSummary => m !== undefined);

        const out: MailSearchResponse = { mailbox, messages };
        if (truncated) {
          out.truncated = true;
          if (pageUids.length > 0) {
            out.nextCursor = encodeSearchCursor(pageUids[pageUids.length - 1]);
          }
        }
        return out;
      } finally {
        lock.release();
      }
    });
  }

  async read(req: MailReadRequest, ctx: CallContext): Promise<MailReadResponse> {
    const creds = extractCredentials(ctx);
    const msgId = (req.messageId ?? "").trim();
    if (!msgId) throw invalidInput("`messageId` is required");
    const [mailbox, uid] = decodeMessageId(msgId);

    let maxChars = 8_000;
    if (req.maxChars !== undefined && req.maxChars !== null) {
      if (
        typeof req.maxChars !== "number" ||
        !Number.isInteger(req.maxChars) ||
        req.maxChars < 200 ||
        req.maxChars > 24_000
      ) {
        throw invalidInput("`maxChars` must be 200..24000");
      }
      maxChars = req.maxChars;
    }

    return await this.withImap(creds, true, ctx.signal, async (sess) => {
      let lock;
      try {
        lock = await sess.client.getMailboxLock(mailbox, { readOnly: true });
      } catch (err) {
        if (isImapLogicalNo(err)) throw notFound("Mailbox not found or inaccessible");
        throw unavailable("Mailbox not found or inaccessible");
      }
      try {
        const fetched = await sess.client.fetchOne(
          String(uid),
          {
            uid: true,
            flags: true,
            size: true,
            source: { start: 0, maxLength: MAX_READ_FULL_BYTES },
          },
          { uid: true },
        );
        if (!fetched || typeof fetched === "boolean" || fetched.uid !== uid || !fetched.source) {
          throw notFound("Message not found");
        }
        if (fetched.source.byteLength > MAX_READ_FULL_BYTES) {
          throw payloadTooLarge("Email body exceeded 20 MiB read limit");
        }

        const parsed = await parseRawMessage(fetched.source);
        const rawText = extractTextFromParsed(parsed);
        const clipped = clipChecked(rawText.trim(), maxChars);

        const attachments: MailAttachmentMeta[] = (parsed.attachments ?? []).map((att, index) => ({
          index,
          filename: att.filename?.trim() || `attachment-${index + 1}`,
          mimeType: att.contentType || "application/octet-stream",
          size: att.content.byteLength,
        }));

        const cc = formatParsedAddresses(parsed.cc);
        const replyTo = formatParsedAddresses(parsed.replyTo);
        const date = formatIsoDate(parsed.date);
        const messageIdHeader = normalizeMessageIdHeader(parsed.messageId);
        const inReplyTo = normalizeInReplyTo(parsed.inReplyTo);

        const out: MailReadResponse = {
          id: msgId,
          uid,
          mailbox,
          from: formatParsedAddresses(parsed.from),
          to: formatParsedAddresses(parsed.to),
          subject: (parsed.subject ?? "").trim(),
          flags: formatFlags(fetched.flags),
          size: fetched.size ?? fetched.source.byteLength,
          text: clipped.text,
          attachments,
        };
        if (cc.length > 0) out.cc = cc;
        if (replyTo.length > 0) out.replyTo = replyTo;
        if (date) out.date = date;
        if (messageIdHeader) out.messageIdHeader = messageIdHeader;
        if (inReplyTo) out.inReplyTo = inReplyTo;
        if (clipped.truncated) out.bodyTruncated = true;
        return out;
      } finally {
        lock.release();
      }
    });
  }

  async attachment(req: MailAttachmentRequest, ctx: CallContext): Promise<MailAttachmentResponse> {
    const creds = extractCredentials(ctx);
    const msgId = (req.messageId ?? "").trim();
    if (!msgId) throw invalidInput("`messageId` is required");
    const [mailbox, uid] = decodeMessageId(msgId);

    let attachmentIndex: number | undefined;
    if (req.attachmentIndex !== undefined && req.attachmentIndex !== null) {
      if (
        typeof req.attachmentIndex !== "number" ||
        !Number.isInteger(req.attachmentIndex) ||
        req.attachmentIndex < 0 ||
        req.attachmentIndex > 255
      ) {
        throw invalidInput("`attachmentIndex` must be 0..255");
      }
      attachmentIndex = req.attachmentIndex;
    }

    let wantedName: string | undefined;
    let wantedFolded: string | undefined;
    if (req.filename !== undefined && req.filename !== null) {
      if (
        typeof req.filename !== "string" ||
        req.filename.trim().length === 0 ||
        Array.from(req.filename).length > 255
      ) {
        throw invalidInput("`filename` must be text up to 255 characters");
      }
      const trimmed = req.filename.trim();
      wantedName = trimmed.toLowerCase();
      wantedFolded = foldGerman(trimmed);
    }

    if (attachmentIndex === undefined && wantedName === undefined) {
      throw invalidInput("Provide `attachmentIndex` or `filename`");
    }

    const extracted = await this.withImap(creds, true, ctx.signal, async (sess) => {
      let lock;
      try {
        lock = await sess.client.getMailboxLock(mailbox, { readOnly: true });
      } catch (err) {
        if (isImapLogicalNo(err)) throw notFound("Mailbox not found or inaccessible");
        throw unavailable("Mailbox not found or inaccessible");
      }
      try {
        const meta = await sess.client.fetchOne(
          String(uid),
          { uid: true, size: true },
          { uid: true },
        );
        if (!meta || typeof meta === "boolean" || meta.uid !== uid) {
          throw notFound("Message not found");
        }
        if ((meta.size ?? 0) > MAX_ATTACHMENT_MSG_BYTES) {
          throw payloadTooLarge("Email exceeds 32 MiB attachment limit");
        }

        const fetched = await sess.client.fetchOne(
          String(uid),
          { uid: true, source: true },
          { uid: true },
        );
        if (!fetched || typeof fetched === "boolean" || fetched.uid !== uid || !fetched.source) {
          throw notFound("Message not found");
        }
        if (fetched.source.byteLength > MAX_ATTACHMENT_MSG_BYTES) {
          throw payloadTooLarge("Email exceeds 32 MiB attachment limit");
        }

        const parsed = await parseRawMessage(fetched.source);
        const list = parsed.attachments ?? [];
        let foundIdx = -1;
        if (attachmentIndex !== undefined) {
          if (attachmentIndex < list.length) foundIdx = attachmentIndex;
        } else if (wantedName !== undefined) {
          foundIdx = list.findIndex((a) => a.filename?.trim().toLowerCase() === wantedName);
          if (foundIdx === -1 && wantedFolded !== undefined) {
            foundIdx = list.findIndex(
              (a) => a.filename !== undefined && foldGerman(a.filename.trim()) === wantedFolded,
            );
          }
        }
        if (foundIdx === -1) {
          throw notFound("Attachment not found");
        }
        const att = list[foundIdx];
        const bytes = new Uint8Array(att.content);
        if (bytes.byteLength === 0) {
          throw invalidInput("Attachment is empty");
        }
        if (bytes.byteLength > MAX_FILE_BYTES) {
          throw payloadTooLarge("Attachment exceeds 32 MiB limit");
        }
        const filename = att.filename?.trim() || `attachment-${foundIdx + 1}`;
        const mimeType = att.contentType || "application/octet-stream";
        return { filename, mimeType, bytes };
      } finally {
        lock.release();
      }
    });

    const size = extracted.bytes.byteLength;
    let payload: BinaryPayloadRef;
    if (ctx.downloadStreamId !== undefined) {
      const sha256 = await sha256Hex(extracted.bytes);
      await ctx.writeBinaryOut(extracted.bytes);
      payload = {
        kind: "stream",
        streamId: ctx.downloadStreamId,
        mimeType: extracted.mimeType,
        filename: extracted.filename,
        sizeBytes: size,
        sha256,
      };
    } else {
      payload = {
        kind: "inline",
        dataBase64: Buffer.from(extracted.bytes).toString("base64"),
        mimeType: extracted.mimeType,
        filename: extracted.filename,
        sizeBytes: size,
      };
    }

    return {
      filename: extracted.filename,
      mimeType: extracted.mimeType,
      size,
      payload,
    };
  }

  private async fetchThreadHeaders(
    creds: MailCredentials,
    mailbox: string,
    uid: number,
    signal?: AbortSignal,
  ): Promise<{ messageId?: string; references: string[] }> {
    return await this.withImap(creds, true, signal, async (sess) => {
      let lock;
      try {
        lock = await sess.client.getMailboxLock(mailbox, { readOnly: true });
      } catch (err) {
        if (isImapLogicalNo(err)) throw notFound("Mailbox not found or inaccessible");
        throw unavailable("Mailbox not found or inaccessible");
      }
      try {
        const fetched = await sess.client.fetchOne(
          String(uid),
          { uid: true, headers: ["message-id", "references"] },
          { uid: true },
        );
        if (!fetched || typeof fetched === "boolean" || fetched.uid !== uid) {
          throw notFound("Referenced message not found");
        }
        if (!fetched.headers || fetched.headers.byteLength === 0) {
          return { references: [] };
        }
        const parsed = await parseRawMessage(fetched.headers);
        const messageId = normalizeMessageIdHeader(parsed.messageId);
        const rawRefs = parsed.references;
        const arr = Array.isArray(rawRefs)
          ? rawRefs
          : typeof rawRefs === "string"
          ? rawRefs.split(/\s+/).filter(Boolean)
          : [];
        const references = arr
          .map((r) => normalizeMessageIdHeader(r))
          .filter((r): r is string => r !== undefined);
        return { messageId, references };
      } finally {
        lock.release();
      }
    });
  }

  private async prepareCompose(
    creds: MailCredentials,
    req: MailComposeRequest,
    requireTo: boolean,
    ctx: CallContext,
  ): Promise<ComposeMail> {
    const parseAddrArray = (arr: unknown, field: string): string[] => {
      if (arr === undefined || arr === null) return [];
      if (!Array.isArray(arr)) {
        throw invalidInput(`\`${field}\` must be a list of email strings`);
      }
      const out: string[] = [];
      for (const item of arr) {
        if (typeof item !== "string") {
          throw invalidInput(`\`${field}\` must contain valid email strings`);
        }
        const t = item.trim();
        if (t.length === 0 || t.length > 320 || hasControlChar(t)) {
          throw invalidInput(`\`${field}\` must contain valid email strings`);
        }
        out.push(t);
      }
      return out;
    };

    const to = parseAddrArray(req.to, "to");
    const cc = parseAddrArray(req.cc, "cc");
    const bcc = parseAddrArray(req.bcc, "bcc");

    let subject = "";
    if (req.subject !== undefined && req.subject !== null) {
      if (typeof req.subject !== "string" || Array.from(req.subject).length > 500) {
        throw invalidInput("`subject` must be text up to 500 characters");
      }
      subject = req.subject.trim();
    } else if (requireTo) {
      throw invalidInput("`subject` is required");
    }

    let text = "";
    if (req.text !== undefined && req.text !== null) {
      if (typeof req.text !== "string" || Array.from(req.text).length > 64_000) {
        throw invalidInput("`text` must be plain text up to 64000 characters");
      }
      text = req.text;
    } else if (requireTo) {
      throw invalidInput("`text` is required");
    }

    let inReplyTo: string | undefined;
    let references: string | undefined;
    const replyRef = typeof req.replyToMessageId === "string" ? req.replyToMessageId.trim() : "";
    if (replyRef.length > 0) {
      if (Array.from(replyRef).length > 500 || hasControlChar(replyRef)) {
        throw invalidInput("`replyToMessageId` must be at most 500 printable characters");
      }
      let decoded: [string, number] | null = null;
      try {
        decoded = decodeMessageId(replyRef);
      } catch {
        decoded = null;
      }
      if (decoded) {
        const hdrs = await this.fetchThreadHeaders(creds, decoded[0], decoded[1], ctx.signal);
        if (hdrs.messageId) {
          const refs = [...hdrs.references];
          if (!refs.includes(hdrs.messageId)) {
            refs.push(hdrs.messageId);
          }
          inReplyTo = hdrs.messageId;
          if (refs.length > 0) {
            references = refs.join(" ");
          }
        }
      } else {
        const norm = normalizeRawMessageId(replyRef);
        inReplyTo = norm;
        references = norm;
      }
    }

    let attachments: MailAttachmentInput[] | undefined;
    if (Array.isArray(req.attachments) && req.attachments.length > 0) {
      attachments = [];
      for (let i = 0; i < req.attachments.length; i++) {
        const ref = req.attachments[i];
        if (ref.kind === "inline") {
          const filename = ref.filename?.trim() || `attachment-${i + 1}`;
          rejectHeaderInjection(filename, "attachment.filename");
          attachments.push({
            filename,
            content: new Uint8Array(Buffer.from(ref.dataBase64, "base64")),
            contentType: ref.mimeType,
          });
        } else if (ref.kind === "stream" && ctx.binaryIn) {
          const filename = ref.filename?.trim() || `attachment-${i + 1}`;
          rejectHeaderInjection(filename, "attachment.filename");
          const bytes = await ctx.readBinaryIn();
          attachments.push({
            filename,
            content: bytes,
            contentType: ref.mimeType,
          });
        }
      }
    }

    return { to, cc, bcc, subject, text, inReplyTo, references, attachments };
  }

  async draft(req: MailComposeRequest, ctx: CallContext): Promise<MailDraftResponse> {
    const creds = extractCredentials(ctx);
    const compose = await this.prepareCompose(creds, req, false, ctx);
    const { raw, messageId } = await buildRfc5322(creds.username, compose, {
      requireTo: false,
      keepBcc: true,
    });

    const { mailbox, uid } = await this.withImap(creds, false, ctx.signal, async (sess) => {
      const boxes = await this.listMailboxesInSession(sess, false);
      const draftsBox = findSpecialMailbox(boxes, "drafts", "Drafts");
      try {
        const res = await sess.client.append(draftsBox, Buffer.from(raw), ["\\Draft", "\\Seen"]);
        const appendedUid = res && typeof res === "object" && typeof res.uid === "number" && res.uid > 0
          ? res.uid
          : undefined;
        return { mailbox: draftsBox, uid: appendedUid };
      } catch (err) {
        if (isImapLogicalNo(err)) throw notFound("Failed to save draft");
        throw unavailable("Failed to save draft");
      }
    });

    const out: MailDraftResponse = {
      saved: true,
      mailbox,
      messageIdHeader: messageId,
      to: compose.to,
      subject: compose.subject,
    };
    if (uid !== undefined) {
      out.draftId = encodeMessageId(mailbox, uid);
    }
    return out;
  }

  async send(req: MailComposeRequest, ctx: CallContext): Promise<MailSendResponse> {
    const creds = extractCredentials(ctx);
    const compose = await this.prepareCompose(creds, req, true, ctx);
    const { raw, messageId } = await buildRfc5322(creds.username, compose, {
      requireTo: true,
      keepBcc: false,
    });

    const fromParsed = parseAndValidateEmail(creds.username, "from");
    const envelopeRecipients = [...compose.to, ...compose.cc, ...compose.bcc].map(
      (a) => parseAndValidateEmail(a, "to").email,
    );

    const transportOpts: Record<string, unknown> = {
      host: this.cfg.smtpHost,
      port: this.cfg.smtpPort,
      secure: this.cfg.smtpSecure,
      requireTLS: this.cfg.smtpStarttls,
      ignoreTLS: !this.cfg.smtpStarttls && !this.cfg.smtpSecure,
      pool: false,
      logger: false,
      disableFileAccess: true,
      disableUrlAccess: true,
      connectionTimeout: CONNECT_TIMEOUT_MS,
      greetingTimeout: CONNECT_TIMEOUT_MS,
      socketTimeout: SEND_TIMEOUT_MS,
      auth: {
        user: creds.username,
        pass: creds.password,
      },
    };
    if (this.cfg.proxyUrl) {
      transportOpts.proxy = this.cfg.proxyUrl;
    }
    if (this.cfg.smtpStarttls || this.cfg.smtpSecure) {
      transportOpts.tls = {
        servername: this.cfg.smtpHost,
        rejectUnauthorized: true,
        ...(this.cfg.tlsCa ? { ca: [this.cfg.tlsCa] } : {}),
      };
    }

    const transport = nodemailer.createTransport(
      transportOpts as Parameters<typeof nodemailer.createTransport>[0],
    );
    try {
      await withTimeout(
        transport.sendMail({
          envelope: {
            from: fromParsed.email,
            to: envelopeRecipients,
          },
          raw: Buffer.from(raw),
        }),
        SEND_TIMEOUT_MS,
        "Timed out sending email via SMTP",
        ctx.signal,
      );
    } catch (err) {
      if (err instanceof ProviderCallError) throw err;
      if (isAuthError(err)) {
        throw unauthorized("SMTP authentication was rejected; reconnect in Memore Connectors");
      }
      throw unavailable("Failed to send email via SMTP");
    } finally {
      try {
        transport.close();
      } catch {
        // ignore
      }
    }

    // Best-effort save a copy to Sent folder so it appears in Apple Mail / IMAP clients.
    try {
      await this.withImap(creds, false, ctx.signal, async (sess) => {
        const boxes = await this.listMailboxesInSession(sess, false);
        const sent = findSpecialMailbox(boxes, "sent", "Sent Messages");
        await sess.client.append(sent, Buffer.from(raw), ["\\Seen"]);
      });
    } catch {
      // Best-effort: never fail send on Sent copy error.
    }

    return {
      sent: true,
      messageIdHeader: messageId,
      recipientCount: compose.to.length + compose.cc.length + compose.bcc.length,
    };
  }

  private async moveUidInSession(
    sess: CachedSession,
    mailbox: string,
    uid: number,
    destination: string,
  ): Promise<string | undefined> {
    if (mailbox.toLowerCase() === destination.toLowerCase()) {
      return undefined;
    }
    let lock;
    try {
      lock = await sess.client.getMailboxLock(mailbox, { readOnly: false });
    } catch (err) {
      if (isImapLogicalNo(err)) throw notFound("Mailbox not found or inaccessible");
      throw unavailable("Mailbox not found or inaccessible");
    }
    try {
      let res;
      try {
        res = await sess.client.messageMove(String(uid), destination, { uid: true });
      } catch (err) {
        if (isImapLogicalNo(err)) throw notFound("Failed to move message");
        throw unavailable("Failed to move message");
      }
      if (!res) {
        throw notFound("Message not found");
      }
      if (typeof res === "object" && res.uidMap) {
        const newUid = res.uidMap.get(uid);
        if (typeof newUid === "number" && newUid > 0) {
          return encodeMessageId(destination, newUid);
        }
      }
      return undefined;
    } finally {
      lock.release();
    }
  }

  async move(req: MailMoveRequest, ctx: CallContext): Promise<MailMoveResponse> {
    const creds = extractCredentials(ctx);
    const msgId = (req.messageId ?? "").trim();
    if (!msgId) throw invalidInput("`messageId` is required");
    const destination = (req.destinationMailbox ?? "").trim();
    if (!destination || Array.from(destination).length > 200) {
      throw invalidInput("`destinationMailbox` is required");
    }
    const [mailbox, uid] = decodeMessageId(msgId);
    rejectImapControl(destination, "destinationMailbox");

    const newMessageId = await this.withImap(creds, false, ctx.signal, async (sess) => {
      return await this.moveUidInSession(sess, mailbox, uid, destination);
    });

    const out: MailMoveResponse = {
      moved: true,
      fromMailbox: mailbox,
      toMailbox: destination,
    };
    if (newMessageId) out.newMessageId = newMessageId;
    return out;
  }

  async archive(req: MailArchiveRequest, ctx: CallContext): Promise<MailArchiveResponse> {
    const creds = extractCredentials(ctx);
    const msgId = (req.messageId ?? "").trim();
    if (!msgId) throw invalidInput("`messageId` is required");
    const [mailbox, uid] = decodeMessageId(msgId);

    const { toMailbox, newMessageId } = await this.withImap(creds, false, ctx.signal, async (sess) => {
      const boxes = await this.listMailboxesInSession(sess, false);
      const archive = findSpecialMailbox(boxes, "archive", "Archive");
      const movedId = await this.moveUidInSession(sess, mailbox, uid, archive);
      return { toMailbox: archive, newMessageId: movedId };
    });

    const out: MailArchiveResponse = {
      archived: true,
      fromMailbox: mailbox,
      toMailbox,
    };
    if (newMessageId) out.newMessageId = newMessageId;
    return out;
  }

  async flag(req: MailFlagRequest, ctx: CallContext): Promise<MailFlagResponse> {
    const creds = extractCredentials(ctx);
    const msgId = (req.messageId ?? "").trim();
    if (!msgId) throw invalidInput("`messageId` is required");
    const seen = req.seen === null || req.seen === undefined ? undefined : req.seen;
    const flagged = req.flagged === null || req.flagged === undefined ? undefined : req.flagged;
    if (seen !== undefined && typeof seen !== "boolean") {
      throw invalidInput("`seen` must be a boolean");
    }
    if (flagged !== undefined && typeof flagged !== "boolean") {
      throw invalidInput("`flagged` must be a boolean");
    }
    if (seen === undefined && flagged === undefined) {
      throw invalidInput("Provide `seen` and/or `flagged`");
    }
    const [mailbox, uid] = decodeMessageId(msgId);

    await this.withImap(creds, true, ctx.signal, async (sess) => {
      let lock;
      try {
        lock = await sess.client.getMailboxLock(mailbox, { readOnly: false });
      } catch (err) {
        if (isImapLogicalNo(err)) throw notFound("Mailbox not found or inaccessible");
        throw unavailable("Mailbox not found or inaccessible");
      }
      try {
        const add: string[] = [];
        const remove: string[] = [];
        if (seen === true) add.push("\\Seen");
        else if (seen === false) remove.push("\\Seen");
        if (flagged === true) add.push("\\Flagged");
        else if (flagged === false) remove.push("\\Flagged");

        if (add.length > 0) {
          try {
            await sess.client.messageFlagsAdd(String(uid), add, { uid: true, silent: true });
          } catch (err) {
            if (isImapLogicalNo(err)) throw notFound("Failed to update message flags");
            throw unavailable("Failed to update message flags");
          }
        }
        if (remove.length > 0) {
          try {
            await sess.client.messageFlagsRemove(String(uid), remove, { uid: true, silent: true });
          } catch (err) {
            if (isImapLogicalNo(err)) throw notFound("Failed to update message flags");
            throw unavailable("Failed to update message flags");
          }
        }
      } finally {
        lock.release();
      }
    });

    const out: MailFlagResponse = { updated: true, id: msgId };
    if (seen !== undefined) out.seen = seen;
    if (flagged !== undefined) out.flagged = flagged;
    return out;
  }

  /**
   * Read-only delta poll (`watch@1` `watch.poll`) mirroring `poll_inbox_unseen_uids`:
   * fresh `EXAMINE INBOX`, `UID SEARCH UID <prev+1>:* UNSEEN`, and `BODY.PEEK` on
   * `LIST-ID PRECEDENCE AUTO-SUBMITTED` (never modifying `\Seen`).
   */
  async watchPoll(req: WatchPollRequest, ctx: CallContext): Promise<WatchPollResponse> {
    const creds = extractCredentials(ctx);
    const prev = parseWatchCursor(req.cursor);
    const maxItems = typeof req.maxItems === "number" && req.maxItems > 0
      ? Math.min(Math.floor(req.maxItems), 500)
      : undefined;

    return await this.withImap(creds, true, ctx.signal, async (sess) => {
      // Force a fresh EXAMINE INBOX to obtain up-to-date UIDVALIDITY and UIDNEXT.
      if (sess.client.mailbox) {
        try {
          await sess.client.mailboxClose();
        } catch {
          // ignore
        }
      }
      let lock;
      try {
        lock = await sess.client.getMailboxLock("INBOX", { readOnly: true });
      } catch (err) {
        if (isImapLogicalNo(err)) throw notFound("Mailbox not found or inaccessible");
        throw unavailable("Mailbox not found or inaccessible");
      }
      try {
        const mb = sess.client.mailbox;
        const uidValidity = mb && typeof mb !== "boolean" && mb.uidValidity
          ? Number(mb.uidValidity)
          : null;
        const uidNextMax = mb && typeof mb !== "boolean" && typeof mb.uidNext === "number" && mb.uidNext > 0
          ? mb.uidNext - 1
          : undefined;

        const validityChanged = prev !== null &&
          prev.uidValidity !== null &&
          uidValidity !== null &&
          prev.uidValidity !== uidValidity;

        if (prev === null || validityChanged) {
          let maxUid = uidNextMax;
          if (maxUid === undefined) {
            const all = await sess.client.search({ all: true }, { uid: true });
            const arr = Array.isArray(all) ? all : [];
            maxUid = arr.length > 0 ? Math.max(...arr) : 0;
          }
          const out: WatchPollResponse = {
            cursor: { uidValidity, lastUid: maxUid },
            items: [],
          };
          if (validityChanged) {
            out.reset = true;
          }
          return out;
        }

        if (uidNextMax !== undefined && uidNextMax <= prev.lastUid) {
          return {
            cursor: { uidValidity, lastUid: prev.lastUid },
            items: [],
          };
        }

        const start = prev.lastUid + 1;
        const found = await sess.client.search(
          { uid: `${start}:*`, seen: false },
          { uid: true },
        );
        // RFC 3501: `UID n:*` always includes highest UID even when < n.
        let newUids = (Array.isArray(found) ? found : []).filter((u) => u > prev.lastUid);
        newUids.sort((a, b) => a - b);
        const maxFound = newUids.length > 0 ? newUids[newUids.length - 1] : 0;
        const maxUid = Math.max(prev.lastUid, uidNextMax ?? 0, maxFound);

        if (maxItems !== undefined && newUids.length > maxItems) {
          newUids = newUids.slice(0, maxItems);
        }

        const signalsByUid = new Map<number, Required<WatchFilterSignals>>();
        if (newUids.length > 0) {
          try {
            for await (
              const msg of sess.client.fetch(
                newUids.join(","),
                {
                  uid: true,
                  headers: ["list-id", "precedence", "auto-submitted"],
                },
                { uid: true },
              )
            ) {
              if (!msg.uid) continue;
              const rawHdr = msg.headers ?? new Uint8Array(0);
              signalsByUid.set(msg.uid, classifyBulkHeaders(rawHdr));
            }
          } catch {
            // Fail open on peek error (matching Rust imap.rs:116).
          }
        }

        const items: WatchEventItem[] = newUids.map((uid) => ({
          id: encodeMessageId("INBOX", uid),
          kind: "mail",
          scope: "INBOX",
          signals: signalsByUid.get(uid) ?? {
            listHeader: false,
            bulkPrecedence: false,
            autoSubmitted: false,
          },
        }));

        return {
          cursor: { uidValidity, lastUid: maxUid },
          items,
        };
      } finally {
        lock.release();
      }
    });
  }

  /** Convenience `mail.changes` projection returning `[{id, bulk, autoReply}]` + `cursor`. */
  async changes(req: WatchPollRequest, ctx: CallContext): Promise<MailChangesResponse> {
    const res = await this.watchPoll(req, ctx);
    const out: MailChangesResponse = {
      cursor: res.cursor,
      changes: res.items.map((item) => ({
        id: item.id,
        bulk: Boolean(item.signals?.listHeader || item.signals?.bulkPrecedence),
        autoReply: Boolean(item.signals?.autoSubmitted),
      })),
    };
    if (res.reset) out.reset = true;
    return out;
  }

  async shutdown(): Promise<void> {
    await this.dropCached();
  }
}
