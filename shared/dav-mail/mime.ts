// Zero-dependency RFC 5322 / MIME parser, HTML-to-text renderer, RFC 2047 decoder,
// bulk-header classifier, and RFC 5322 / multipart composer (zero node:* imports).

import { ModuleError } from '@memore/module';
import type { Mail1AttachmentUpload } from '@memore/module/contracts/mail@1';
import { bytesToBase64, textDecoder, textEncoder } from './encoding.js';

export interface ParsedAttachment {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly size: number;
  readonly bytes: Uint8Array;
}

export interface ParsedEmail {
  readonly subject: string;
  readonly from: string;
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly date: string;
  readonly messageId: string | null;
  readonly inReplyTo: string | null;
  readonly references: readonly string[];
  readonly text: string;
  readonly snippet: string;
  readonly attachments: readonly ParsedAttachment[];
  readonly isBulk: boolean;
}

/* ---- Control-char & HTML/Text Cleaning (parity with v2 text.ts) ---- */

export function isControlCodePoint(cp: number): boolean {
  return (cp >= 0x00 && cp <= 0x1f) || (cp >= 0x7f && cp <= 0x9f);
}

export function hasControlChar(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    if (isControlCodePoint(s.charCodeAt(i))) return true;
  }
  return false;
}

function isInvisibleCodePoint(cp: number): boolean {
  if (
    cp === 0x00ad ||
    cp === 0x034f ||
    cp === 0x061c ||
    cp === 0x115f ||
    cp === 0x1160 ||
    cp === 0x17b4 ||
    cp === 0x17b5 ||
    cp === 0x180e ||
    (cp >= 0x200b && cp <= 0x200f) ||
    (cp >= 0x202a && cp <= 0x202e) ||
    (cp >= 0x2060 && cp <= 0x206f) ||
    cp === 0xfeff ||
    cp === 0xfffc
  ) {
    return true;
  }
  if (isControlCodePoint(cp)) {
    return !(cp >= 0x09 && cp <= 0x0d) && cp !== 0x85;
  }
  return false;
}

const HTML_SKIP_TAGS = new Set(['script', 'style', 'noscript', 'template', 'svg', 'head']);
const HTML_BLOCK_TAGS = new Set([
  'p',
  'div',
  'br',
  'li',
  'ul',
  'ol',
  'tr',
  'td',
  'th',
  'table',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'section',
  'article',
  'header',
  'footer',
  'title',
  'blockquote',
]);

const HTML_ENTITIES: Record<string, string | null> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  '#39': "'",
  nbsp: ' ',
  ensp: ' ',
  emsp: ' ',
  thinsp: ' ',
  shy: null,
  zwnj: null,
  zwj: null,
  zwsp: null,
  auml: 'ä',
  ouml: 'ö',
  uuml: 'ü',
  Auml: 'Ä',
  Ouml: 'Ö',
  Uuml: 'Ü',
  szlig: 'ß',
  euro: '€',
  ndash: '\u2013',
  mdash: '\u2014',
  hellip: '…',
  copy: '©',
  reg: '®',
  trade: '™',
};

function decodeHtmlEntity(entity: string): string | null | undefined {
  if (Object.hasOwn(HTML_ENTITIES, entity)) return HTML_ENTITIES[entity];
  if (entity.startsWith('#x') || entity.startsWith('#X')) {
    const cp = Number.parseInt(entity.slice(2), 16);
    if (Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff)) {
      return String.fromCodePoint(cp);
    }
  } else if (entity.startsWith('#')) {
    const cp = Number.parseInt(entity.slice(1), 10);
    if (Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff)) {
      return String.fromCodePoint(cp);
    }
  }
  return undefined;
}

export function htmlToPlainText(html: string): string {
  const lower = html.toLowerCase();
  let out = '';
  let i = 0;
  const len = html.length;
  while (i < len) {
    const ch = html[i]!;
    if (ch === '<') {
      if (lower.startsWith('<!--', i)) {
        const end = lower.indexOf('-->', i + 4);
        i = end === -1 ? len : end + 3;
        continue;
      }
      if (lower.startsWith('<!', i)) {
        const end = lower.indexOf('>', i + 2);
        i = end === -1 ? len : end + 1;
        continue;
      }
      let quote: string | null = null;
      let gt = -1;
      for (let j = i + 1; j < len; j++) {
        const c = html[j]!;
        if (quote !== null) {
          if (c === quote) quote = null;
        } else if (c === '"' || c === "'") {
          quote = c;
        } else if (c === '>') {
          gt = j;
          break;
        }
      }
      if (gt === -1) break;
      const inner = lower.slice(i + 1, gt);
      const isClosing = inner.startsWith('/');
      const isSelfClosing = inner.trimEnd().endsWith('/');
      const tag = inner.replace(/^\/+/, '').match(/^[^\s/>]*/)?.[0] ?? '';
      if (HTML_SKIP_TAGS.has(tag) && !isClosing) {
        if (isSelfClosing) {
          i = gt + 1;
        } else {
          const close = `</${tag}`;
          const pos = lower.indexOf(close, gt + 1);
          if (pos === -1) {
            i = len;
          } else {
            const closeGt = lower.indexOf('>', pos + close.length);
            i = closeGt === -1 ? len : closeGt + 1;
          }
        }
        continue;
      }
      out += HTML_BLOCK_TAGS.has(tag) ? '\n' : ' ';
      i = gt + 1;
      continue;
    }
    if (ch === '&') {
      const semi = html.indexOf(';', i + 1);
      if (semi !== -1 && semi - i <= 10) {
        const decoded = decodeHtmlEntity(html.slice(i + 1, semi));
        if (decoded !== undefined) {
          if (decoded !== null && !isInvisibleCodePoint(decoded.codePointAt(0)!)) out += decoded;
          i = semi + 1;
          continue;
        }
      }
    }
    const cp = html.codePointAt(i)!;
    const step = cp > 0xffff ? 2 : 1;
    if (!isInvisibleCodePoint(cp)) out += html.slice(i, i + step);
    i += step;
  }
  return cleanMessageBody(out);
}

export function cleanMessageBody(raw: string): string {
  const withoutComments = raw.replace(/<!--[\s\S]*?-->/g, '');
  const lines = withoutComments.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  let out = '';
  let blankRun = 0;
  for (const rawLine of lines) {
    let cleaned = '';
    for (const ch of rawLine) {
      if (!isInvisibleCodePoint(ch.codePointAt(0)!)) cleaned += ch;
    }
    const trimmed = cleaned.trimEnd();
    if (trimmed.trim().length === 0) {
      if (out.length > 0 && blankRun === 0) {
        out += '\n';
        blankRun = 1;
      }
    } else {
      if (out.length > 0) out += '\n';
      out += trimmed;
      blankRun = 0;
    }
  }
  return out.trim();
}

export function makeSnippet(raw: string, maxChars = 240): string {
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  const chars = Array.from(collapsed);
  return chars.length <= maxChars ? collapsed : `${chars.slice(0, maxChars).join('').trimEnd()}…`;
}

export function clipText(text: string, maxChars: number): { readonly text: string; readonly truncated: boolean } {
  const chars = Array.from(text);
  if (chars.length <= maxChars) return { text, truncated: false };
  return { text: `${chars.slice(0, maxChars - 1).join('').trimEnd()}…`, truncated: true };
}

/* ---- Transfer & Charset Decoding ---- */

function hexNibble(b: number): number {
  if (b >= 48 && b <= 57) return b - 48;
  if (b >= 97 && b <= 102) return b - 87;
  if (b >= 65 && b <= 70) return b - 55;
  return -1;
}

export function decodeQuotedPrintable(bytes: Uint8Array): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < bytes.byteLength; ) {
    if (bytes[i] === 0x3d) {
      let j = i + 1;
      while (j < bytes.byteLength && (bytes[j] === 0x20 || bytes[j] === 0x09)) j++;
      if (j < bytes.byteLength && bytes[j] === 0x0d && bytes[j + 1] === 0x0a) {
        i = j + 2;
        continue;
      }
      if (j < bytes.byteLength && bytes[j] === 0x0a) {
        i = j + 1;
        continue;
      }
      if (i + 2 < bytes.byteLength) {
        const hi = hexNibble(bytes[i + 1]!);
        const lo = hexNibble(bytes[i + 2]!);
        if (hi >= 0 && lo >= 0) {
          out.push((hi << 4) | lo);
          i += 3;
          continue;
        }
      }
      out.push(0x3d);
      i++;
    } else {
      out.push(bytes[i++]!);
    }
  }
  return new Uint8Array(out);
}

export function decodeBase64Tolerant(bytes: Uint8Array): Uint8Array {
  let ascii = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    const b = bytes[i]!;
    if (
      (b >= 65 && b <= 90) ||
      (b >= 97 && b <= 122) ||
      (b >= 48 && b <= 57) ||
      b === 43 ||
      b === 47 ||
      b === 61
    ) {
      ascii += String.fromCharCode(b);
    }
  }
  const usable = ascii.length - (ascii.length % 4);
  if (usable <= 0) return new Uint8Array(0);
  try {
    const bin = atob(ascii.slice(0, usable));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return new Uint8Array(0);
  }
}

export function decodeCharset(charset: string | undefined, bytes: Uint8Array): string {
  const label = (charset ?? '').trim().replace(/^["']|["']$/g, '');
  if (label) {
    try {
      return new TextDecoder(label, { fatal: false }).decode(bytes);
    } catch {
      // fall back to UTF-8
    }
  }
  return textDecoder.decode(bytes);
}

export function decodeRfc2047(raw: string): string {
  // Collapse whitespace between adjacent encoded-words (RFC 2047 §6.2)
  const collapsed = raw.replace(/(\?=\s+)(=\?)/g, '?=$2');
  return collapsed.replace(/=\?([^?\s]+)\?([QqBb])\?([^?]*)\?=/g, (match, charset: string, enc: string, payload: string) => {
    try {
      let bytes: Uint8Array;
      if (enc.toUpperCase() === 'B') {
        bytes = decodeBase64Tolerant(textEncoder.encode(payload));
      } else {
        const q = payload.replace(/_/g, ' ');
        bytes = decodeQuotedPrintable(textEncoder.encode(q));
      }
      return decodeCharset(charset, bytes);
    } catch {
      return match;
    }
  });
}

/* ---- Header & MIME Tree Parsing ---- */

function findHeaderBodySplit(raw: Uint8Array): { headerEnd: number; bodyStart: number } {
  for (let i = 0; i < raw.byteLength; i++) {
    if (raw[i] === 0x0d && raw[i + 1] === 0x0a && raw[i + 2] === 0x0d && raw[i + 3] === 0x0a) {
      return { headerEnd: i, bodyStart: i + 4 };
    }
    if (raw[i] === 0x0a && raw[i + 1] === 0x0a) {
      return { headerEnd: i, bodyStart: i + 2 };
    }
  }
  return { headerEnd: raw.byteLength, bodyStart: raw.byteLength };
}

export function parseHeaderBlock(rawText: string): Map<string, string[]> {
  const map = new Map<string, string[]>();
  const unfolded: string[] = [];
  for (const line of rawText.split(/\r?\n/)) {
    if ((line.startsWith(' ') || line.startsWith('\t')) && unfolded.length > 0) {
      unfolded[unfolded.length - 1] += ` ${line.trim()}`;
    } else if (line.trim().length > 0) {
      unfolded.push(line);
    }
  }
  for (const line of unfolded) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();
    const list = map.get(key) ?? [];
    list.push(val);
    map.set(key, list);
  }
  return map;
}

export function isBulkHeaderMap(headers: Map<string, string[]>): boolean {
  if (headers.has('list-id')) return true;
  const prec = (headers.get('precedence')?.[0] ?? '').toLowerCase();
  if (prec === 'bulk' || prec === 'list' || prec === 'junk') return true;
  const auto = (headers.get('auto-submitted')?.[0] ?? '').toLowerCase();
  if (auto.startsWith('auto-replied')) return true;
  return false;
}

function parseHeaderParams(raw: string | undefined): { value: string; params: Record<string, string> } {
  if (!raw) return { value: '', params: {} };
  const parts: string[] = [];
  let inQ = false;
  let start = 0;
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '"') inQ = !inQ;
    else if (raw[i] === ';' && !inQ) {
      parts.push(raw.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(raw.slice(start));
  const value = (parts.shift() ?? '').trim().toLowerCase();
  const params: Record<string, string> = {};
  for (const seg of parts) {
    const eq = seg.indexOf('=');
    if (eq <= 0) continue;
    const k = seg.slice(0, eq).trim().toLowerCase();
    let v = seg.slice(eq + 1).trim();
    if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) v = v.slice(1, -1);
    params[k] = v;
  }
  return { value, params };
}

function decodeRfc2231Filename(params: Record<string, string>): string | undefined {
  if (params['filename*']) {
    const v = params['filename*'];
    const parts = v.split("'");
    if (parts.length >= 3) {
      const charset = parts[0] || 'utf-8';
      const encoded = parts.slice(2).join("'");
      try {
        const bytes: number[] = [];
        for (let i = 0; i < encoded.length; i++) {
          if (encoded[i] === '%' && i + 2 < encoded.length) {
            bytes.push(Number.parseInt(encoded.slice(i + 1, i + 3), 16));
            i += 2;
          } else {
            bytes.push(encoded.charCodeAt(i));
          }
        }
        return decodeCharset(charset, new Uint8Array(bytes));
      } catch {
        // fall through
      }
    }
  }
  const raw = params.filename ?? params.name;
  return raw ? decodeRfc2047(raw) : undefined;
}

function splitAddresses(rawList: readonly string[] | undefined): string[] {
  if (!rawList || rawList.length === 0) return [];
  const joined = rawList.join(', ');
  const out: string[] = [];
  let inQ = false;
  let inAngle = false;
  let start = 0;
  for (let i = 0; i < joined.length; i++) {
    const ch = joined[i]!;
    if (ch === '"' && !inAngle) inQ = !inQ;
    else if (ch === '<' && !inQ) inAngle = true;
    else if (ch === '>' && !inQ) inAngle = false;
    else if (ch === ',' && !inQ && !inAngle) {
      const seg = decodeRfc2047(joined.slice(start, i).trim());
      if (seg) out.push(seg.slice(0, 320));
      start = i + 1;
    }
  }
  const tail = decodeRfc2047(joined.slice(start).trim());
  if (tail) out.push(tail.slice(0, 320));
  return out;
}

export function normalizeIsoDate(raw: string | undefined): string {
  if (raw) {
    const ms = Date.parse(raw.trim());
    if (Number.isFinite(ms)) return new Date(ms).toISOString();
  }
  return new Date(0).toISOString();
}

function indexOfBytes(haystack: Uint8Array, needle: Uint8Array, start = 0): number {
  outer: for (let i = start; i <= haystack.byteLength - needle.byteLength; i++) {
    for (let j = 0; j < needle.byteLength; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

function splitMultipart(body: Uint8Array, boundary: string): Uint8Array[] {
  const delim = textEncoder.encode(`--${boundary}`);
  const parts: Uint8Array[] = [];
  let pos = indexOfBytes(body, delim, 0);
  while (pos !== -1) {
    pos += delim.byteLength;
    if (body[pos] === 0x2d && body[pos + 1] === 0x2d) break; // closing --
    if (body[pos] === 0x0d && body[pos + 1] === 0x0a) pos += 2;
    else if (body[pos] === 0x0a) pos += 1;
    const next = indexOfBytes(body, delim, pos);
    if (next === -1) break;
    let end = next;
    if (end >= 2 && body[end - 2] === 0x0d && body[end - 1] === 0x0a) end -= 2;
    else if (end >= 1 && body[end - 1] === 0x0a) end -= 1;
    if (end >= pos) parts.push(body.subarray(pos, end));
    pos = next;
  }
  return parts;
}

export function parseMimeMessage(raw: Uint8Array): ParsedEmail {
  const { headerEnd, bodyStart } = findHeaderBodySplit(raw);
  const headers = parseHeaderBlock(textDecoder.decode(raw.subarray(0, headerEnd)));
  const bodyBytes = raw.subarray(bodyStart);

  const plainParts: string[] = [];
  const htmlParts: string[] = [];
  const attachments: ParsedAttachment[] = [];

  const walkPart = (partHeaders: Map<string, string[]>, partBody: Uint8Array, pathId: string, depth: number) => {
    if (depth > 8) return;
    const ct = parseHeaderParams(partHeaders.get('content-type')?.[0]);
    const mime = ct.value || 'text/plain';
    const cd = parseHeaderParams(partHeaders.get('content-disposition')?.[0]);
    const enc = (partHeaders.get('content-transfer-encoding')?.[0] ?? '7bit').trim().toLowerCase();

    if (mime.startsWith('multipart/') && ct.params.boundary) {
      const children = splitMultipart(partBody, ct.params.boundary);
      for (let i = 0; i < children.length; i++) {
        const child = children[i]!;
        const split = findHeaderBodySplit(child);
        const childHdrs = parseHeaderBlock(textDecoder.decode(child.subarray(0, split.headerEnd)));
        walkPart(childHdrs, child.subarray(split.bodyStart), `${pathId}.${i + 1}`, depth + 1);
      }
      return;
    }

    const decodedBytes =
      enc === 'base64'
        ? decodeBase64Tolerant(partBody)
        : enc === 'quoted-printable'
          ? decodeQuotedPrintable(partBody)
          : partBody;

    const filename = decodeRfc2231Filename(cd.params) ?? decodeRfc2231Filename(ct.params);
    const isAttachment =
      cd.value === 'attachment' ||
      (Boolean(filename) && mime !== 'text/plain' && mime !== 'text/html') ||
      (mime !== 'text/plain' && mime !== 'text/html' && !mime.startsWith('multipart/') && Boolean(filename));

    if (isAttachment) {
      const idx = attachments.length;
      attachments.push({
        id: `att-${idx}`,
        name: (filename || `attachment-${idx + 1}`).slice(0, 255),
        type: mime.slice(0, 128) || 'application/octet-stream',
        size: decodedBytes.byteLength,
        bytes: new Uint8Array(decodedBytes),
      });
      return;
    }

    if (mime === 'text/plain') {
      plainParts.push(decodeCharset(ct.params.charset, decodedBytes));
    } else if (mime === 'text/html') {
      htmlParts.push(decodeCharset(ct.params.charset, decodedBytes));
    }
  };

  walkPart(headers, bodyBytes, '1', 0);

  let bestPlain = '';
  for (const p of plainParts) {
    const c = cleanMessageBody(p);
    if (c.length > 0) {
      bestPlain = c;
      break;
    }
  }
  const visibleLen = (s: string) => s.replace(/\s+/g, '').length;
  let text = bestPlain;
  if (visibleLen(bestPlain) < 32 && htmlParts.length > 0) {
    for (const h of htmlParts) {
      const rendered = htmlToPlainText(h);
      if (visibleLen(rendered) > visibleLen(bestPlain)) {
        text = rendered;
        break;
      }
    }
  }

  const subject = decodeRfc2047(headers.get('subject')?.[0] ?? '').slice(0, 500);
  const from = splitAddresses(headers.get('from'))[0] ?? '';
  const to = splitAddresses(headers.get('to'));
  const cc = splitAddresses(headers.get('cc'));
  const date = normalizeIsoDate(headers.get('date')?.[0]);
  const messageId = headers.get('message-id')?.[0]?.trim() || null;
  const inReplyTo = headers.get('in-reply-to')?.[0]?.trim() || null;
  const references = (headers.get('references')?.[0] ?? '').split(/\s+/).filter(Boolean);

  return {
    subject,
    from,
    to,
    cc,
    date,
    messageId,
    inReplyTo,
    references,
    text,
    snippet: makeSnippet(text),
    attachments,
    isBulk: isBulkHeaderMap(headers),
  };
}

/* ---- RFC 5322 Composer ---- */

export function rejectHeaderInjection(value: string, field: string): void {
  if (hasControlChar(value)) {
    throw new ModuleError('INVALID_INPUT', `"${field}" must not contain control characters or line breaks.`);
  }
}

export function extractBareEmail(raw: string, field: string): string {
  rejectHeaderInjection(raw, field);
  const t = raw.trim();
  const angle = /^[^<>]*<([^<>\s]+)>$/.exec(t);
  const email = angle ? angle[1]! : t;
  const at = email.indexOf('@');
  if (at <= 0 || at !== email.lastIndexOf('@') || at === email.length - 1 || /\s/.test(email)) {
    throw new ModuleError('INVALID_INPUT', `Invalid email address in "${field}".`);
  }
  return email;
}

function encodeRfc2047IfNeeded(s: string): string {
  if (/^[\x20-\x7e]*$/.test(s)) return s;
  return `=?UTF-8?B?${bytesToBase64(textEncoder.encode(s))}?=`;
}

function wrapBase6476(b64: string): string {
  let out = '';
  for (let i = 0; i < b64.length; i += 76) {
    out += `${b64.slice(i, i + 76)}\r\n`;
  }
  return out;
}

export function composeRfc5322Message(args: {
  readonly fromAddress: string;
  readonly fromName?: string;
  readonly to: readonly string[];
  readonly cc?: readonly string[];
  readonly bcc?: readonly string[];
  readonly subject: string;
  readonly text: string;
  readonly inReplyTo?: string;
  readonly attachments?: readonly Mail1AttachmentUpload[];
  readonly keepBcc: boolean;
  readonly callId: string;
}): { readonly raw: Uint8Array; readonly messageId: string; readonly envelopeFrom: string; readonly envelopeTo: readonly string[] } {
  const envelopeFrom = extractBareEmail(args.fromAddress, 'fromAddress');
  const domain = envelopeFrom.slice(envelopeFrom.indexOf('@') + 1);
  rejectHeaderInjection(args.subject, 'subject');
  if (args.inReplyTo) rejectHeaderInjection(args.inReplyTo, 'inReplyTo');
  if (args.fromName) rejectHeaderInjection(args.fromName, 'fromName');

  const envelopeTo: string[] = [];
  for (const a of args.to) envelopeTo.push(extractBareEmail(a, 'to'));
  for (const a of args.cc ?? []) envelopeTo.push(extractBareEmail(a, 'cc'));
  for (const a of args.bcc ?? []) envelopeTo.push(extractBareEmail(a, 'bcc'));

  const messageId = `<${args.callId}@${domain}>`;
  const fromHeader = args.fromName
    ? `${encodeRfc2047IfNeeded(args.fromName)} <${envelopeFrom}>`
    : envelopeFrom;
  const headers: string[] = [
    `Date: ${new Date().toUTCString()}`,
    `From: ${fromHeader}`,
    `To: ${args.to.join(', ')}`,
  ];
  if (args.cc && args.cc.length > 0) headers.push(`Cc: ${args.cc.join(', ')}`);
  if (args.keepBcc && args.bcc && args.bcc.length > 0) headers.push(`Bcc: ${args.bcc.join(', ')}`);
  headers.push(`Subject: ${encodeRfc2047IfNeeded(args.subject)}`);
  headers.push(`Message-ID: ${messageId}`);
  if (args.inReplyTo) {
    const norm = args.inReplyTo.trim().replace(/^<+|>+$/g, '');
    if (norm) {
      headers.push(`In-Reply-To: <${norm}>`);
      headers.push(`References: <${norm}>`);
    }
  }
  headers.push('MIME-Version: 1.0');

  const normText = args.text.replace(/\r\n|\r|\n/g, '\r\n');
  let rawStr: string;
  if (args.attachments && args.attachments.length > 0) {
    const boundary = `memore_${args.callId.replace(/[^A-Za-z0-9]/g, '')}`;
    headers.push(`Content-Type: multipart/mixed; boundary="${boundary}"`);
    const parts: string[] = [
      `--${boundary}\r\nContent-Type: text/plain; charset="utf-8"\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrapBase6476(bytesToBase64(textEncoder.encode(normText)))}`,
    ];
    for (const att of args.attachments) {
      rejectHeaderInjection(att.name, 'attachment.name');
      rejectHeaderInjection(att.mimeType, 'attachment.mimeType');
      const safeName = encodeRfc2047IfNeeded(att.name).replace(/"/g, '');
      parts.push(
        `--${boundary}\r\nContent-Type: ${att.mimeType}; name="${safeName}"\r\nContent-Disposition: attachment; filename="${safeName}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrapBase6476(bytesToBase64(att.bytes))}`,
      );
    }
    rawStr = `${headers.join('\r\n')}\r\n\r\n${parts.join('')}--${boundary}--\r\n`;
  } else {
    headers.push('Content-Type: text/plain; charset="utf-8"');
    headers.push('Content-Transfer-Encoding: base64');
    rawStr = `${headers.join('\r\n')}\r\n\r\n${wrapBase6476(bytesToBase64(textEncoder.encode(normText)))}`;
  }

  return { raw: textEncoder.encode(rawStr), messageId, envelopeFrom, envelopeTo };
}
