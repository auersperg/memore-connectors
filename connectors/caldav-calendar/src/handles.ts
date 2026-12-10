// Exact parity with `backend/src/connectors/icloud/calendar/handles.rs`
// and `backend/src/text/fold.rs`.

import type { ProviderErrorCode } from "./types.ts";

/**
 * Structured provider error carrying a canonical `ProviderErrorCode`.
 *
 * `.code` is propagated by `providers/runtime/harness.ts` in JSON-RPC `error.data.code`.
 */
export class ProviderError extends Error {
  readonly code: ProviderErrorCode;
  readonly detail: string;

  constructor(code: ProviderErrorCode, detail: string) {
    super(detail);
    this.code = code;
    this.detail = detail;
    this.name = "ProviderError";
  }
}

export function base64UrlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64UrlDecode(str: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(str)) {
    throw new ProviderError("INVALID_INPUT", "Invalid base64url handle");
  }
  let padded = str.replace(/-/g, "+").replace(/_/g, "/");
  const mod = padded.length % 4;
  if (mod === 1) throw new ProviderError("INVALID_INPUT", "Invalid base64url handle");
  if (mod === 2) padded += "==";
  else if (mod === 3) padded += "=";
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

export function ensureTrailingSlash(url: string): string {
  return url.endsWith("/") ? url : `${url}/`;
}

export function encodeCalendarId(calHref: string): string {
  return base64UrlEncode(textEncoder.encode(calHref));
}

export function decodeCalendarId(
  id: string,
  homeUrl: string,
  validateTargetUrl: (u: URL) => void,
): string {
  let href: string;
  try {
    href = textDecoder.decode(base64UrlDecode(id));
  } catch {
    throw new ProviderError("INVALID_INPUT", "Invalid calendarId");
  }
  let parsed: URL;
  try {
    parsed = new URL(href);
  } catch {
    throw new ProviderError("INVALID_INPUT", "Invalid calendarId");
  }
  validateTargetUrl(parsed);
  let home: URL;
  try {
    home = new URL(homeUrl);
  } catch {
    throw new ProviderError("INTERNAL", "Invalid calendar home URL");
  }
  if (
    parsed.origin !== home.origin ||
    !parsed.pathname.startsWith(ensureTrailingSlash(home.pathname))
  ) {
    throw new ProviderError("INVALID_INPUT", "Calendar does not belong to account");
  }
  return href;
}

export function encodeEventId(
  calHref: string,
  resourceName: string,
  recurrenceId?: string | null,
): string {
  const payload = JSON.stringify([calHref, resourceName, recurrenceId ?? null]);
  return base64UrlEncode(textEncoder.encode(payload));
}

export function decodeEventId(
  id: string,
  homeUrl: string,
  validateTargetUrl: (u: URL) => void,
): { eventUrl: string; calHref: string; embeddedRecId: string | null } {
  let parsedTuple: unknown;
  try {
    const raw = textDecoder.decode(base64UrlDecode(id));
    parsedTuple = JSON.parse(raw);
  } catch {
    throw new ProviderError("INVALID_INPUT", "Invalid eventId");
  }
  if (
    !Array.isArray(parsedTuple) ||
    parsedTuple.length !== 3 ||
    typeof parsedTuple[0] !== "string" ||
    typeof parsedTuple[1] !== "string" ||
    (parsedTuple[2] !== null && typeof parsedTuple[2] !== "string")
  ) {
    throw new ProviderError("INVALID_INPUT", "Invalid eventId");
  }
  const [calHref, resourceName, recId] = parsedTuple as [string, string, string | null];
  const validatedCal = decodeCalendarId(encodeCalendarId(calHref), homeUrl, validateTargetUrl);
  if (
    resourceName.length === 0 ||
    resourceName.length > 256 ||
    resourceName.includes("/") ||
    resourceName.includes("\\") ||
    resourceName.includes("..") ||
    resourceName.includes("?") ||
    resourceName.includes("#")
  ) {
    throw new ProviderError("INVALID_INPUT", "Invalid eventId");
  }
  const eventUrl = `${ensureTrailingSlash(validatedCal)}${resourceName}`;
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(eventUrl);
  } catch {
    throw new ProviderError("INVALID_INPUT", "Invalid eventId");
  }
  validateTargetUrl(parsedUrl);
  return { eventUrl, calHref: validatedCal, embeddedRecId: recId };
}

export function extractResourceName(eventHref: string, calHref: string): string {
  const calPrefix = ensureTrailingSlash(calHref);
  let segment: string;
  if (eventHref.startsWith(calPrefix)) {
    segment = eventHref.slice(calPrefix.length);
  } else {
    const idx = eventHref.lastIndexOf("/");
    segment = idx >= 0 ? eventHref.slice(idx + 1) : eventHref;
  }
  if (!segment || segment.includes("/") || segment.includes("..")) {
    throw new ProviderError(
      "UNAVAILABLE",
      "Unexpected event resource href from CalDAV server",
    );
  }
  return segment;
}

// --- FoldedQuery parity with `backend/src/text/fold.rs` ---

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
        if (prevAsciiLatin && cp >= 0x0300 && cp <= 0x036f) {
          continue;
        }
        if (cp < 128) {
          out += ch;
          prevAsciiLatin = (cp >= 97 && cp <= 122) || (cp >= 65 && cp <= 90);
        } else {
          const nfd = Array.from(ch.normalize("NFD"));
          if (nfd.length > 0) {
            const first = nfd[0];
            const fcp = first.codePointAt(0)!;
            const firstLatin = (fcp >= 97 && fcp <= 122) || (fcp >= 65 && fcp <= 90);
            out += first;
            prevAsciiLatin = firstLatin;
            for (let i = 1; i < nfd.length; i++) {
              const mcp = nfd[i].codePointAt(0)!;
              if (prevAsciiLatin && mcp >= 0x0300 && mcp <= 0x036f) continue;
              out += nfd[i];
            }
          }
        }
      }
    }
  }
  return out;
}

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

export class FoldedQuery {
  private readonly tokens: Array<[string, string]>;

  private constructor(tokens: Array<[string, string]>) {
    this.tokens = tokens;
  }

  static parse(query: string): FoldedQuery | null {
    const trimmed = query.trim();
    if (!trimmed) return null;
    const tokens: Array<[string, string]> = [];
    for (const tok of trimmed.split(/\s+/)) {
      const b = foldBase(tok);
      const g = foldGerman(tok);
      if (b.length > 0) tokens.push([b, g]);
    }
    return tokens.length > 0 ? new FoldedQuery(tokens) : null;
  }

  matchesFields(fields: string[]): boolean {
    const folded = fields
      .filter((s) => s.length > 0)
      .map((s) => [foldBase(s), foldGerman(s)] as [string, string]);
    return this.tokens.every(([tb, tg]) =>
      folded.some(
        ([hb, hg]) =>
          hb.includes(tb) || hg.includes(tg) || hb.includes(tg) || hg.includes(tb),
      ),
    );
  }
}
