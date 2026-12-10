import type { gmail_v1 } from "@googleapis/gmail";
import type { MailAttachmentMeta, WatchFilterSignals } from "./types.ts";

const SNIPPET_MAX_CHARS = 240;

export function decodeBase64Url(raw: string): Uint8Array {
  const normalized = raw.replace(/-/g, "+").replace(/_/g, "/").replace(/\s+/g, "");
  const padLen = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + "=".repeat(padLen);
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

export function encodeBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(bin);
}

export function encodeBase64Url(bytes: Uint8Array): string {
  return encodeBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function decodeBase64UrlUtf8(raw: string): string {
  return new TextDecoder("utf-8", { fatal: false }).decode(decodeBase64Url(raw));
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy);
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function getHeaderValue(
  headers: gmail_v1.Schema$MessagePartHeader[] | undefined,
  name: string,
): string | undefined {
  if (!headers) return undefined;
  const target = name.toLowerCase();
  for (const h of headers) {
    if (h.name?.toLowerCase() === target && typeof h.value === "string") {
      return h.value;
    }
  }
  return undefined;
}

export function parseAddressHeader(raw?: string): string[] {
  if (!raw || !raw.trim()) return [];
  const entries: string[] = [];
  let current = "";
  let inQuotes = false;
  let angleDepth = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '"' && raw[i - 1] !== "\\") {
      inQuotes = !inQuotes;
      current += ch;
    } else if (!inQuotes && ch === "<") {
      angleDepth++;
      current += ch;
    } else if (!inQuotes && ch === ">") {
      angleDepth = Math.max(0, angleDepth - 1);
      current += ch;
    } else if (!inQuotes && angleDepth === 0 && ch === ",") {
      const cleaned = cleanSingleAddress(current);
      if (cleaned) entries.push(cleaned);
      current = "";
    } else {
      current += ch;
    }
  }
  const last = cleanSingleAddress(current);
  if (last) entries.push(last);
  return entries;
}

function cleanSingleAddress(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const angle = trimmed.match(/^(.*?)<([^<>]+)>$/);
  if (angle) {
    const addr = angle[2].trim();
    const name = angle[1].trim().replace(/^"(.*)"$/, "$1").trim();
    if (!addr) return null;
    return name ? `${name} <${addr}>` : addr;
  }
  return trimmed;
}

export function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : "";
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const cp = parseInt(dec, 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : "";
    })
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

export function htmlToPlainText(html: string): string {
  const stripped = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|head|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote|section|article)>/gi, "\n")
    .replace(/<[^>]+>/g, "");
  return cleanBodyText(decodeHtmlEntities(stripped));
}

export function cleanBodyText(raw: string): string {
  const withoutComments = raw.replace(/<!--[\s\S]*?-->/g, "");
  const lines = withoutComments.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const out: string[] = [];
  let blankRun = 0;
  for (const line of lines) {
    // Strip zero-width / invisible formatting chars like iCloud's `is_invisible_char`.
    const cleaned = line.replace(/[\u200B-\u200D\uFEFF\u00AD\u034F]/g, "").trimEnd();
    if (cleaned.trim().length === 0) {
      if (out.length > 0 && blankRun === 0) {
        out.push("");
        blankRun = 1;
      }
    } else {
      out.push(cleaned);
      blankRun = 0;
    }
  }
  return out.join("\n").trim();
}

export function normalizeSnippet(raw: string): string {
  const collapsed = decodeHtmlEntities(raw)
    .replace(/[\u200B-\u200D\uFEFF\u00AD\u034F]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const chars = [...collapsed];
  if (chars.length <= SNIPPET_MAX_CHARS) return collapsed;
  return `${chars.slice(0, SNIPPET_MAX_CHARS - 1).join("").trimEnd()}…`;
}

export interface ExtractedAttachmentPart {
  meta: MailAttachmentMeta;
  attachmentId?: string;
  inlineData?: string;
}

export function extractPayloadContent(payload?: gmail_v1.Schema$MessagePart): {
  text: string;
  attachments: ExtractedAttachmentPart[];
} {
  const plainParts: string[] = [];
  const htmlParts: string[] = [];
  const attachments: ExtractedAttachmentPart[] = [];

  function walk(part?: gmail_v1.Schema$MessagePart): void {
    if (!part) return;
    const mime = (part.mimeType ?? "application/octet-stream").toLowerCase();
    const filename = (part.filename ?? "").trim();
    const hasAttachmentId = Boolean(part.body?.attachmentId);

    if (filename.length > 0 || hasAttachmentId) {
      const index = attachments.length;
      attachments.push({
        meta: {
          index,
          filename: filename || `attachment-${index + 1}`,
          mimeType: part.mimeType || "application/octet-stream",
          size: Number(part.body?.size ?? 0),
        },
        attachmentId: part.body?.attachmentId ?? undefined,
        inlineData: part.body?.data ?? undefined,
      });
    } else if (mime === "text/plain" && part.body?.data) {
      const cleaned = cleanBodyText(decodeBase64UrlUtf8(part.body.data));
      if (cleaned) plainParts.push(cleaned);
    } else if (mime === "text/html" && part.body?.data) {
      const rendered = htmlToPlainText(decodeBase64UrlUtf8(part.body.data));
      if (rendered) htmlParts.push(rendered);
    }

    for (const child of part.parts ?? []) {
      walk(child);
    }
  }

  walk(payload);

  // Match iCloud extraction preference: substantial text/plain (>=32 visible chars), else HTML.
  const bestPlain = plainParts[0] ?? "";
  const plainVisible = bestPlain.replace(/\s+/g, "").length;
  if (plainVisible >= 32) {
    return { text: bestPlain, attachments };
  }
  const bestHtml = htmlParts[0] ?? "";
  const htmlVisible = bestHtml.replace(/\s+/g, "").length;
  if (htmlVisible > plainVisible) {
    return { text: bestHtml, attachments };
  }
  return { text: bestPlain, attachments };
}

export function truncateChars(
  text: string,
  maxChars: number,
): { text: string; truncated: boolean } {
  const chars = [...text];
  if (chars.length <= maxChars) return { text, truncated: false };
  return { text: chars.slice(0, maxChars).join(""), truncated: true };
}

/**
 * Classifies Gmail message headers using the exact same bulk rules as iCloud's `is_bulk_headers`:
 * - `List-Id` present -> `listHeader: true`
 * - `Precedence: bulk | list | junk` -> `bulkPrecedence: true`
 * - `Auto-Submitted: auto-replied*` -> `autoSubmitted: true`
 * Deliberately ignores `List-Unsubscribe`.
 */
export function extractBulkSignals(
  headers?: gmail_v1.Schema$MessagePartHeader[],
): WatchFilterSignals | undefined {
  if (!headers || headers.length === 0) return undefined;
  let listHeader = false;
  let bulkPrecedence = false;
  let autoSubmitted = false;

  for (const h of headers) {
    const name = h.name?.trim().toLowerCase();
    const val = (h.value ?? "").trim().toLowerCase();
    if (!name) continue;
    if (name === "list-id") {
      listHeader = true;
    } else if (name === "precedence" && (val === "bulk" || val === "list" || val === "junk")) {
      bulkPrecedence = true;
    } else if (name === "auto-submitted" && val.startsWith("auto-replied")) {
      autoSubmitted = true;
    }
  }

  if (!listHeader && !bulkPrecedence && !autoSubmitted) return undefined;
  const signals: WatchFilterSignals = {};
  if (listHeader) signals.listHeader = true;
  if (bulkPrecedence) signals.bulkPrecedence = true;
  if (autoSubmitted) signals.autoSubmitted = true;
  return signals;
}

export function mapLabelsToFlags(labelIds?: string[] | null): string[] {
  const set = new Set(labelIds ?? []);
  const flags: string[] = [];
  if (!set.has("UNREAD")) flags.push("seen");
  if (set.has("STARRED")) flags.push("flagged");
  if (set.has("DRAFT")) flags.push("draft");
  return flags;
}

export function formatIsoDate(dateHeader?: string, internalDateMs?: string | null): string | undefined {
  if (dateHeader) {
    const parsed = Date.parse(dateHeader);
    if (Number.isFinite(parsed)) {
      return new Date(parsed).toISOString();
    }
  }
  if (internalDateMs) {
    const ms = Number(internalDateMs);
    if (Number.isFinite(ms)) {
      return new Date(ms).toISOString();
    }
  }
  return undefined;
}

function encodeRfc2047IfNeeded(value: string): string {
  if (/^[\x20-\x7e]*$/.test(value)) return value;
  const bytes = new TextEncoder().encode(value);
  return `=?UTF-8?B?${encodeBase64(bytes)}?=`;
}

function wrapBase6476(b64: string): string {
  const lines: string[] = [];
  for (let i = 0; i < b64.length; i += 76) {
    lines.push(b64.slice(i, i + 76));
  }
  return lines.join("\r\n");
}

function sanitizeHeaderValue(raw: string): string {
  return raw.replace(/[\r\n]+/g, " ").trim();
}

export interface ComposeAttachmentData {
  filename: string;
  mimeType: string;
  bytes: Uint8Array;
}

export function buildRfc5322Message(opts: {
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  text: string;
  inReplyTo?: string;
  references?: string;
  attachments?: ComposeAttachmentData[];
}): { rawBase64Url: string; messageIdHeader: string } {
  const messageIdHeader = `<${crypto.randomUUID()}@memore.local>`;
  const headers: string[] = [
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: ${messageIdHeader}`,
    "MIME-Version: 1.0",
  ];
  if (opts.to.length > 0) headers.push(`To: ${opts.to.map(sanitizeHeaderValue).join(", ")}`);
  if (opts.cc.length > 0) headers.push(`Cc: ${opts.cc.map(sanitizeHeaderValue).join(", ")}`);
  if (opts.bcc.length > 0) headers.push(`Bcc: ${opts.bcc.map(sanitizeHeaderValue).join(", ")}`);
  headers.push(`Subject: ${encodeRfc2047IfNeeded(sanitizeHeaderValue(opts.subject))}`);
  if (opts.inReplyTo) headers.push(`In-Reply-To: ${sanitizeHeaderValue(opts.inReplyTo)}`);
  if (opts.references) headers.push(`References: ${sanitizeHeaderValue(opts.references)}`);

  const enc = new TextEncoder();
  const bodyBytes = enc.encode(opts.text.replace(/\r?\n/g, "\r\n"));
  const attachments = opts.attachments ?? [];

  let mimeMessage: string;
  if (attachments.length === 0) {
    headers.push('Content-Type: text/plain; charset="utf-8"');
    headers.push("Content-Transfer-Encoding: base64");
    mimeMessage = `${headers.join("\r\n")}\r\n\r\n${wrapBase6476(encodeBase64(bodyBytes))}`;
  } else {
    const boundary = `memore-${crypto.randomUUID().replace(/-/g, "")}`;
    headers.push(`Content-Type: multipart/mixed; boundary="${boundary}"`);
    const parts: string[] = [
      [
        `--${boundary}`,
        'Content-Type: text/plain; charset="utf-8"',
        "Content-Transfer-Encoding: base64",
        "",
        wrapBase6476(encodeBase64(bodyBytes)),
      ].join("\r\n"),
    ];
    for (const att of attachments) {
      const safeName = sanitizeHeaderValue(att.filename).replace(/"/g, "'");
      const safeMime = sanitizeHeaderValue(att.mimeType) || "application/octet-stream";
      parts.push(
        [
          `--${boundary}`,
          `Content-Type: ${safeMime}; name="${safeName}"`,
          `Content-Disposition: attachment; filename="${safeName}"`,
          "Content-Transfer-Encoding: base64",
          "",
          wrapBase6476(encodeBase64(att.bytes)),
        ].join("\r\n"),
      );
    }
    parts.push(`--${boundary}--`);
    mimeMessage = `${headers.join("\r\n")}\r\n\r\n${parts.join("\r\n")}`;
  }

  return {
    rawBase64Url: encodeBase64Url(enc.encode(mimeMessage)),
    messageIdHeader,
  };
}
