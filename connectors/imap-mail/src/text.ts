/**
 * Faithful TypeScript port of Memore's Rust text, HTML, MIME, folding, snippet,
 * bulk-header, and message-handle logic:
 * - `backend/src/text/html.rs`
 * - `backend/src/text/excerpt.rs` (`clip_checked`)
 * - `backend/src/text/fold.rs` (`fold_base`, `fold_german`)
 * - `backend/src/connectors/icloud/mail/mime.rs`
 * - `backend/src/connectors/icloud/mail/actions.rs` (`encode_message_id`, `decode_message_id`)
 * - `backend/src/connectors/icloud/mail/imap.rs` (`is_bulk_headers`, `reject_imap_control`)
 */

import { Buffer } from "node:buffer";
import { invalidInput } from "./errors.ts";
import type { WatchFilterSignals } from "./types.ts";

export const SNIPPET_MAX_CHARS = 240;

const HTML_SKIP_TAGS = new Set(["script", "style", "noscript", "template", "svg"]);
const HTML_BLOCK_TAGS = new Set([
  "p",
  "div",
  "br",
  "li",
  "ul",
  "ol",
  "tr",
  "td",
  "th",
  "table",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "section",
  "article",
  "header",
  "footer",
  "title",
  "blockquote",
]);

const HTML_ENTITIES: Record<string, string | null> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  "#39": "'",
  nbsp: " ",
  ensp: " ",
  emsp: " ",
  thinsp: " ",
  shy: null,
  zwnj: null,
  zwj: null,
  zwsp: null,
  auml: "ä",
  ouml: "ö",
  uuml: "ü",
  Auml: "Ä",
  Ouml: "Ö",
  Uuml: "Ü",
  szlig: "ß",
  euro: "€",
  sect: "§",
  ndash: "\u2013",
  mdash: "\u2014",
  hellip: "…",
  laquo: "«",
  raquo: "»",
  lsquo: "\u2018",
  rsquo: "\u2019",
  sbquo: "\u201A",
  ldquo: "\u201C",
  rdquo: "\u201D",
  bdquo: "\u201E",
  copy: "©",
  reg: "®",
  trade: "™",
  bull: "•",
  middot: "·",
  deg: "°",
  plusmn: "±",
  times: "×",
  divide: "÷",
  frac12: "½",
  frac14: "¼",
  frac34: "¾",
  aacute: "á",
  agrave: "à",
  acirc: "â",
  eacute: "é",
  egrave: "è",
  ecirc: "ê",
  iacute: "í",
  igrave: "ì",
  icirc: "î",
  oacute: "ó",
  ograve: "ò",
  ocirc: "ô",
  uacute: "ú",
  ugrave: "ù",
  ucirc: "û",
  ccedil: "ç",
  ntilde: "ñ",
  Eacute: "É",
  Aacute: "Á",
};

/** Exact match of Rust `char::is_control()` (U+0000..=U+001F, U+007F..=U+009F). */
export function isControlCodePoint(cp: number): boolean {
  return (cp >= 0x00 && cp <= 0x1F) || (cp >= 0x7F && cp <= 0x9F);
}

/** Matches Rust `char::is_whitespace()` for control range + standard Unicode whitespace. */
function isWhitespaceChar(ch: string): boolean {
  const cp = ch.codePointAt(0)!;
  if (cp === 0x85) return true; // NEL (Unicode White_Space, Rust considers whitespace)
  if (cp === 0xFEFF) return false; // BOM is NOT whitespace in Rust (it's invisible)
  return /\s/.test(ch);
}

/** Exact match of Rust `backend/src/text/html.rs::is_invisible_char`. */
export function isInvisibleCodePoint(cp: number): boolean {
  if (
    cp === 0x00AD ||
    cp === 0x034F ||
    cp === 0x061C ||
    cp === 0x115F ||
    cp === 0x1160 ||
    cp === 0x17B4 ||
    cp === 0x17B5 ||
    cp === 0x180E ||
    (cp >= 0x200B && cp <= 0x200F) ||
    (cp >= 0x202A && cp <= 0x202E) ||
    (cp >= 0x2060 && cp <= 0x206F) ||
    cp === 0xFEFF ||
    cp === 0xFFFC
  ) {
    return true;
  }
  if (isControlCodePoint(cp)) {
    // Rust whitespace controls are \t(9), \n(10), \v(11), \f(12), \r(13), NEL(0x85).
    return !(cp >= 0x09 && cp <= 0x0D) && cp !== 0x85;
  }
  return false;
}

export function hasControlChar(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    if (isControlCodePoint(s.charCodeAt(i))) {
      return true;
    }
  }
  return false;
}

/** Exact match of Rust `backend/src/text/html.rs::strip_html_comments`. */
export function stripHtmlComments(text: string): string {
  if (!text.includes("<!--")) {
    return text;
  }
  let out = "";
  let copyStart = 0;
  let i = 0;
  while (i + 4 <= text.length) {
    if (
      text.charCodeAt(i) === 0x3C &&
      text.charCodeAt(i + 1) === 0x21 &&
      text.charCodeAt(i + 2) === 0x2D &&
      text.charCodeAt(i + 3) === 0x2D
    ) {
      out += text.slice(copyStart, i);
      const closeIdx = text.indexOf("-->", i + 4);
      i = closeIdx === -1 ? text.length : closeIdx + 3;
      copyStart = i;
    } else {
      i += 1;
    }
  }
  if (copyStart < text.length) {
    out += text.slice(copyStart);
  }
  return out;
}

function toAsciiLower(s: string): string {
  let out = "";
  let last = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0x41 && c <= 0x5A) {
      out += s.slice(last, i) + String.fromCharCode(c + 32);
      last = i + 1;
    }
  }
  return last === 0 ? s : out + s.slice(last);
}

function findHtmlTagEnd(s: string, start: number): number | null {
  let quote: number | null = null;
  let idx = start + 1;
  while (idx < s.length) {
    const c = s.charCodeAt(idx);
    if (quote !== null) {
      if (c === quote) {
        quote = null;
      }
    } else if (c === 0x22 || c === 0x27) {
      // '"' or '\''
      quote = c;
    } else if (c === 0x3E) {
      // '>'
      return idx + 1;
    }
    idx += 1;
  }
  return null;
}

function decodeHtmlEntity(entity: string): { matched: true; value: string | null } | { matched: false } {
  if (Object.hasOwn(HTML_ENTITIES, entity)) {
    return { matched: true, value: HTML_ENTITIES[entity] };
  }
  if (entity.startsWith("#x") || entity.startsWith("#X")) {
    const hex = entity.slice(2);
    if (/^[0-9a-fA-F]+$/.test(hex)) {
      const cp = parseInt(hex, 16);
      if (cp >= 0 && cp <= 0x10FFFF && !(cp >= 0xD800 && cp <= 0xDFFF)) {
        return { matched: true, value: String.fromCodePoint(cp) };
      }
    }
    return { matched: false };
  }
  if (entity.startsWith("#")) {
    const dec = entity.slice(1);
    if (/^[0-9]+$/.test(dec)) {
      const cp = parseInt(dec, 10);
      if (cp >= 0 && cp <= 0x10FFFF && !(cp >= 0xD800 && cp <= 0xDFFF)) {
        return { matched: true, value: String.fromCodePoint(cp) };
      }
    }
    return { matched: false };
  }
  return { matched: false };
}

function isAsciiWhitespaceCode(c: number): boolean {
  return c === 0x20 || c === 0x09 || c === 0x0A || c === 0x0C || c === 0x0D;
}

/** Exact match of Rust `backend/src/text/html.rs::html_text_inner`. */
function htmlTextInner(html: string, skipHead: boolean): string {
  const lower = toAsciiLower(html);
  let out = "";
  let i = 0;
  const len = html.length;

  while (i < len) {
    const c = html.charCodeAt(i);
    if (c === 0x3C) {
      // '<'
      if (lower.startsWith("<!--", i)) {
        const end = lower.indexOf("-->", i + 4);
        i = end === -1 ? len : end + 3;
        continue;
      }
      if (lower.startsWith("<!", i)) {
        const end = lower.indexOf(">", i + 2);
        i = end === -1 ? len : end + 1;
        continue;
      }
      const end = findHtmlTagEnd(html, i);
      if (end === null) {
        break;
      }
      const inner = lower.slice(i + 1, end - 1);
      const isClosing = inner.startsWith("/");
      const isSelfClosing = inner.trimEnd().endsWith("/");
      const stripped = inner.replace(/^\/+/, "");
      const tagMatch = stripped.match(/^[^\s/>]*/);
      const tag = tagMatch ? tagMatch[0] : "";
      const shouldSkip = HTML_SKIP_TAGS.has(tag) || (skipHead && tag === "head");
      if (shouldSkip && !isClosing) {
        if (isSelfClosing) {
          i = end;
        } else {
          const close = `</${tag}`;
          let searchFrom = end;
          i = len;
          while (true) {
            const pos = lower.indexOf(close, searchFrom);
            if (pos === -1) break;
            const after = pos + close.length;
            if (
              after < len &&
              (html.charCodeAt(after) === 0x3E || isAsciiWhitespaceCode(html.charCodeAt(after)))
            ) {
              const gt = lower.indexOf(">", after);
              i = gt === -1 ? len : gt + 1;
              break;
            }
            searchFrom = after;
          }
        }
        continue;
      }
      out += HTML_BLOCK_TAGS.has(tag) ? "\n" : " ";
      i = end;
      continue;
    }

    if (c === 0x26) {
      // '&'
      const semi = html.indexOf(";", i + 1);
      if (semi !== -1 && semi - i <= 10) {
        const decoded = decodeHtmlEntity(html.slice(i + 1, semi));
        if (decoded.matched) {
          if (decoded.value !== null) {
            const dcp = decoded.value.codePointAt(0)!;
            if (!isInvisibleCodePoint(dcp)) {
              out += decoded.value;
            }
          }
          i = semi + 1;
          continue;
        }
      }
    }

    const cp = html.codePointAt(i)!;
    const step = cp > 0xFFFF ? 2 : 1;
    if (!isInvisibleCodePoint(cp)) {
      out += html.slice(i, i + step);
    }
    i += step;
  }

  // Collapse runs of spaces and keep at most one blank line (exact match of html.rs:245-260).
  const lines = out.replace(/\r\n/g, "\n").split("\n");
  let text = "";
  let blank = 0;
  for (const rawLine of lines) {
    const collapsed = rawLine.trim().split(/\s+/).filter(Boolean).join(" ");
    if (collapsed.length === 0) {
      blank += 1;
      if (blank === 1 && text.length > 0) {
        text += "\n";
      }
    } else {
      blank = 0;
      text += collapsed + "\n";
    }
  }
  return text.trim();
}

export function htmlText(html: string): string {
  return htmlTextInner(html, false);
}

/** Exact match of Rust `backend/src/text/html.rs::html_text_body`. */
export function htmlTextBody(html: string): string {
  return htmlTextInner(html, true);
}

/** Exact match of Rust `backend/src/connectors/icloud/mail/mime.rs::clean_message_body`. */
export function cleanMessageBody(raw: string): string {
  const withoutComments = stripHtmlComments(raw);
  const normalized = withoutComments.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");
  let out = "";
  let blankRun = 0;
  for (const rawLine of lines) {
    let cleaned = "";
    for (const ch of rawLine) {
      if (!isInvisibleCodePoint(ch.codePointAt(0)!)) {
        cleaned += ch;
      }
    }
    const trimmed = cleaned.trimEnd();
    if (trimmed.trim().length === 0) {
      if (out.length > 0 && blankRun === 0) {
        out += "\n";
        blankRun = 1;
      }
    } else {
      if (out.length > 0) {
        out += "\n";
      }
      out += trimmed;
      blankRun = 0;
    }
  }
  return out.trim();
}

/** Exact match of Rust `backend/src/text/excerpt.rs::clip_checked`. */
export function clipChecked(text: string, max: number): { text: string; truncated: boolean } {
  const chars = Array.from(text);
  if (chars.length <= max) {
    return { text, truncated: false };
  }
  const headChars = chars.slice(0, max);
  const floorChars = Math.floor((max * 85) / 100);
  for (let i = headChars.length - 1; i >= floorChars; i--) {
    if (isWhitespaceChar(headChars[i])) {
      const candidate = headChars.slice(0, i).join("").trimEnd();
      if (candidate.length > 0) {
        return { text: candidate + "…", truncated: true };
      }
      break;
    }
  }
  return { text: headChars.join("") + "…", truncated: true };
}

/** Exact match of Rust `backend/src/connectors/icloud/mail/mime.rs::make_snippet`. */
export function makeSnippet(raw: string): string {
  let out = "";
  let charsWritten = 0;
  let pendingSpace = false;
  let truncated = false;

  for (const ch of raw) {
    const cp = ch.codePointAt(0)!;
    if (isInvisibleCodePoint(cp)) {
      continue;
    }
    if (isWhitespaceChar(ch)) {
      if (charsWritten > 0) {
        pendingSpace = true;
      }
      continue;
    }
    if (pendingSpace) {
      if (charsWritten + 1 >= SNIPPET_MAX_CHARS) {
        truncated = true;
        break;
      }
      out += " ";
      charsWritten += 1;
      pendingSpace = false;
    }
    if (charsWritten >= SNIPPET_MAX_CHARS) {
      truncated = true;
      break;
    }
    out += ch;
    charsWritten += 1;
  }
  if (truncated) {
    out += "…";
  }
  return out;
}

/** Exact match of Rust `backend/src/text/fold.rs::fold_base`. */
export function foldBase(input: string): string {
  let out = "";
  let prevAsciiLatin = false;
  for (const ch of input.toLowerCase()) {
    switch (ch) {
      case "ß":
        out += "ss";
        prevAsciiLatin = true;
        break;
      case "æ":
        out += "ae";
        prevAsciiLatin = true;
        break;
      case "œ":
        out += "oe";
        prevAsciiLatin = true;
        break;
      case "ø":
        out += "o";
        prevAsciiLatin = true;
        break;
      case "ł":
        out += "l";
        prevAsciiLatin = true;
        break;
      case "ё":
        out += "е";
        prevAsciiLatin = false;
        break;
      default: {
        const cp = ch.codePointAt(0)!;
        if (prevAsciiLatin && cp >= 0x0300 && cp <= 0x036F) {
          break;
        }
        if (cp < 0x80) {
          out += ch;
          prevAsciiLatin = (cp >= 0x41 && cp <= 0x5A) || (cp >= 0x61 && cp <= 0x7A);
        } else {
          const nfd = Array.from(ch.normalize("NFD"));
          if (nfd.length > 0) {
            const first = nfd[0];
            const fcp = first.codePointAt(0)!;
            const firstLatin = (fcp >= 0x41 && fcp <= 0x5A) || (fcp >= 0x61 && fcp <= 0x7A);
            out += first;
            prevAsciiLatin = firstLatin;
            for (let k = 1; k < nfd.length; k++) {
              const mcp = nfd[k].codePointAt(0)!;
              if (prevAsciiLatin && mcp >= 0x0300 && mcp <= 0x036F) {
                continue;
              }
              out += nfd[k];
            }
          }
        }
      }
    }
  }
  return out;
}

/** Exact match of Rust `backend/src/text/fold.rs::fold_german`. */
export function foldGerman(input: string): string {
  let expanded = "";
  for (const ch of input.toLowerCase()) {
    if (ch === "ä") expanded += "ae";
    else if (ch === "ö") expanded += "oe";
    else if (ch === "ü") expanded += "ue";
    else expanded += ch;
  }
  return foldBase(expanded);
}

function hexNibble(b: number): number | null {
  if (b >= 0x30 && b <= 0x39) return b - 0x30;
  if (b >= 0x61 && b <= 0x66) return b - 0x61 + 10;
  if (b >= 0x41 && b <= 0x46) return b - 0x41 + 10;
  return null;
}

/** Exact match of Rust `decode_quoted_printable_tolerant` in `mime.rs:75-115`. */
export function decodeQuotedPrintableTolerant(input: Uint8Array): Uint8Array {
  const out: number[] = [];
  let i = 0;
  while (i < input.length) {
    if (input[i] === 0x3D) {
      // '='
      let j = i + 1;
      while (j < input.length && (input[j] === 0x20 || input[j] === 0x09)) {
        j += 1;
      }
      if (j < input.length && input[j] === 0x0D) {
        if (j + 1 < input.length && input[j + 1] === 0x0A) {
          i = j + 2;
          continue;
        }
        if (j + 1 === input.length) {
          break;
        }
      } else if (j < input.length && input[j] === 0x0A) {
        i = j + 1;
        continue;
      } else if (j === input.length) {
        break;
      }
      if (i + 2 < input.length) {
        const hi = hexNibble(input[i + 1]);
        const lo = hexNibble(input[i + 2]);
        if (hi !== null && lo !== null) {
          out.push((hi << 4) | lo);
          i += 3;
          continue;
        }
      } else if (i + 1 < input.length && hexNibble(input[i + 1]) !== null) {
        break;
      }
      out.push(0x3D);
      i += 1;
    } else {
      out.push(input[i]);
      i += 1;
    }
  }
  return new Uint8Array(out);
}

/** Tolerant base64 decoder that handles whitespace and truncated 8 KiB preview slices. */
export function decodeBase64Tolerant(input: Uint8Array): Uint8Array {
  const cleaned = Buffer.from(input)
    .toString("ascii")
    .replace(/[^A-Za-z0-9+/=]/g, "");
  const usable = cleaned.length - (cleaned.length % 4);
  if (usable <= 0) return new Uint8Array(0);
  return new Uint8Array(Buffer.from(cleaned.slice(0, usable), "base64"));
}

/**
 * Decodes bytes using the declared charset label, falling back cleanly to UTF-8
 * for unknown/broken labels, and strips trailing U+FFFD from partial slice cuts.
 */
export function decodeCharset(charset: string | undefined, bytes: Uint8Array): string {
  const label = (charset ?? "").trim().replace(/^["']|["']$/g, "");
  let decoder: TextDecoder;
  if (label.length > 0) {
    try {
      decoder = new TextDecoder(label, { fatal: false });
    } catch {
      decoder = new TextDecoder("utf-8", { fatal: false });
    }
  } else {
    decoder = new TextDecoder("utf-8", { fatal: false });
  }
  let text = decoder.decode(bytes);
  while (text.endsWith("\uFFFD")) {
    text = text.slice(0, -1);
  }
  return text;
}

export type PartEncoding = "plain" | "quoted-printable" | "base64";

export interface SnippetPartTarget {
  part: string;
  isHtml: boolean;
  charset?: string;
  encoding: PartEncoding;
  octets: number;
}

export function decodePartSnippet(target: SnippetPartTarget, rawPart: Uint8Array): string {
  if (rawPart.byteLength === 0) return "";
  let decodedBytes: Uint8Array;
  if (target.encoding === "quoted-printable") {
    decodedBytes = decodeQuotedPrintableTolerant(rawPart);
  } else if (target.encoding === "base64") {
    decodedBytes = decodeBase64Tolerant(rawPart);
  } else {
    decodedBytes = rawPart;
  }
  const text = decodeCharset(target.charset, decodedBytes);
  if (target.isHtml) {
    return makeSnippet(htmlTextBody(text));
  }
  return makeSnippet(stripHtmlComments(text));
}

/** Exact match of Rust `reject_imap_control` in `imap.rs:688-696`. */
export function rejectImapControl(value: string, field: string): void {
  if (value.trim().length === 0 || hasControlChar(value)) {
    throw invalidInput(`Invalid \`${field}\` value`);
  }
}

/** Byte-identical to Rust `encode_message_id` in `actions.rs:60-64`. */
export function encodeMessageId(mailbox: string, uid: number): string {
  const payload = JSON.stringify([mailbox, uid]);
  return Buffer.from(payload, "utf8").toString("base64url");
}

/** Byte-identical to Rust `decode_message_id` in `actions.rs:66-77`. */
export function decodeMessageId(id: string): [string, number] {
  const trimmed = id.trim();
  if (!trimmed || !/^[A-Za-z0-9_-]+$/.test(trimmed)) {
    throw invalidInput("Invalid messageId");
  }
  let parsed: unknown;
  try {
    const raw = Buffer.from(trimmed, "base64url").toString("utf8");
    parsed = JSON.parse(raw);
  } catch {
    throw invalidInput("Invalid messageId");
  }
  if (
    !Array.isArray(parsed) ||
    parsed.length !== 2 ||
    typeof parsed[0] !== "string" ||
    typeof parsed[1] !== "number" ||
    !Number.isInteger(parsed[1]) ||
    parsed[1] <= 0 ||
    parsed[1] > 0xFFFFFFFF
  ) {
    throw invalidInput("Invalid messageId");
  }
  const [mailbox, uid] = parsed as [string, number];
  rejectImapControl(mailbox, "mailbox");
  return [mailbox, uid];
}

/**
 * Unfolds raw RFC 5322 headers (`LIST-ID`, `PRECEDENCE`, `AUTO-SUBMITTED`) and
 * returns the three deterministic `WatchFilterSignals` flags.
 * Mirrors Rust `is_bulk_headers` in `backend/src/connectors/icloud/mail/imap.rs:30-56`
 * (deliberately ignores `List-Unsubscribe`).
 */
export function classifyBulkHeaders(raw: Uint8Array | string): Required<WatchFilterSignals> {
  const text = typeof raw === "string"
    ? raw
    : new TextDecoder("utf-8", { fatal: false }).decode(raw);
  const headers: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith(" ") || line.startsWith("\t")) {
      if (headers.length > 0) {
        headers[headers.length - 1] += " " + line.trim();
      }
    } else if (line.trim().length > 0) {
      headers.push(line);
    }
  }
  let listHeader = false;
  let bulkPrecedence = false;
  let autoSubmitted = false;
  for (const h of headers) {
    const idx = h.indexOf(":");
    if (idx === -1) continue;
    const name = h.slice(0, idx).trim().toLowerCase();
    const value = h.slice(idx + 1).trim().toLowerCase();
    if (name === "list-id") {
      listHeader = true;
    } else if (name === "precedence" && (value === "bulk" || value === "list" || value === "junk")) {
      bulkPrecedence = true;
    } else if (name === "auto-submitted" && value.startsWith("auto-replied")) {
      autoSubmitted = true;
    }
  }
  return { listHeader, bulkPrecedence, autoSubmitted };
}

export function isBulkHeaders(raw: Uint8Array | string): boolean {
  const s = classifyBulkHeaders(raw);
  return Boolean(s.listHeader || s.bulkPrecedence || s.autoSubmitted);
}

/**
 * Extracts message body text matching Rust `extract_message_text` (`mime.rs:165-193`):
 * - First non-empty `text/plain` wins if it has >= 32 non-whitespace chars.
 * - Otherwise prefer `text/html` rendered with `htmlTextBody` if its visible char
 *   count strictly exceeds plain's visible char count.
 */
export function selectMessageBody(plainBodies: string[], htmlBodies: string[]): string {
  const countVisible = (s: string): number => {
    let n = 0;
    for (const ch of s) {
      if (!isWhitespaceChar(ch)) n += 1;
    }
    return n;
  };

  let bestPlain: string | null = null;
  for (const plain of plainBodies) {
    const cleaned = cleanMessageBody(plain);
    if (cleaned.length > 0) {
      bestPlain = cleaned;
      break;
    }
  }
  if (bestPlain !== null && countVisible(bestPlain) >= 32) {
    return bestPlain;
  }
  const plainVisible = bestPlain !== null ? countVisible(bestPlain) : 0;
  for (const html of htmlBodies) {
    const rendered = cleanMessageBody(htmlTextBody(html));
    if (rendered.length > 0) {
      if (countVisible(rendered) > plainVisible) {
        return rendered;
      }
    }
  }
  return bestPlain ?? "";
}

/** Formats IMAP flags matching Rust `format_flags` in `mime.rs:210-227`. */
export function formatFlags(flags: Iterable<string> | undefined): string[] {
  if (!flags) return [];
  const out: string[] = [];
  for (const raw of flags) {
    const low = raw.toLowerCase();
    let label: string | null = null;
    if (low === "\\seen" || low === "seen") label = "seen";
    else if (low === "\\answered" || low === "answered") label = "answered";
    else if (low === "\\flagged" || low === "flagged") label = "flagged";
    else if (low === "\\deleted" || low === "deleted") label = "deleted";
    else if (low === "\\draft" || low === "draft") label = "draft";
    else if (low === "\\recent" || low === "recent") label = "recent";
    if (label && !out.includes(label)) {
      out.push(label);
    }
  }
  return out;
}

/** Formats mailparser AddressObject(s) matching Rust `format_addresses` in `mime.rs:195-208`. */
export function formatParsedAddresses(
  addrObj:
    | { value?: Array<{ address?: string; name?: string }> }
    | Array<{ value?: Array<{ address?: string; name?: string }> }>
    | undefined,
): string[] {
  if (!addrObj) return [];
  const list = Array.isArray(addrObj) ? addrObj : [addrObj];
  const out: string[] = [];
  for (const group of list) {
    for (const item of group.value ?? []) {
      const addr = item.address?.trim();
      if (!addr) continue;
      const name = item.name?.trim();
      out.push(name && name.length > 0 ? `${name} <${addr}>` : addr);
    }
  }
  return out;
}

/** Infers canonical special-use role from mailbox name (matching `session.rs:618-628`). */
export function inferSpecialUse(name: string): string | null {
  switch (name.toLowerCase()) {
    case "inbox":
      return "inbox";
    case "sent":
    case "sent messages":
    case "sent items":
      return "sent";
    case "drafts":
      return "drafts";
    case "archive":
      return "archive";
    case "trash":
    case "deleted messages":
      return "trash";
    case "junk":
    case "spam":
      return "junk";
    default:
      return null;
  }
}

/** Maps IMAP special-use attribute(s) to Memore canonical role (matching `session.rs:588-606`). */
export function resolveSpecialUse(
  specialUseAttr: string | undefined,
  flags: Set<string> | undefined,
  name: string,
): string | null {
  const attrs: string[] = [];
  if (specialUseAttr) attrs.push(specialUseAttr);
  if (flags) {
    for (const f of flags) attrs.push(f);
  }
  let role: string | null = null;
  for (const a of attrs) {
    const low = a.toLowerCase();
    if (low.includes("sent")) role = "sent";
    else if (low.includes("drafts")) role = "drafts";
    else if (low.includes("archive")) role = "archive";
    else if (low.includes("trash")) role = "trash";
    else if (low.includes("junk")) role = "junk";
    else if (low.includes("inbox")) role = "inbox";
  }
  return role ?? inferSpecialUse(name);
}

/** Formats RFC 5322 Date to ISO-8601 UTC string matching Rust `to_rfc3339()` (`+00:00` or `Z`). */
export function formatIsoDate(d: Date | string | undefined): string | undefined {
  if (!d) return undefined;
  const date = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(date.getTime())) return undefined;
  // Rust mail_parser::DateTime::to_rfc3339() formats without fractional seconds (e.g. 2026-12-02T12:00:00Z).
  return date.toISOString().replace(/\.000Z$/, "Z");
}
