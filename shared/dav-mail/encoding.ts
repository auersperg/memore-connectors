// Zero-dependency encoding, folding, and single-pass streaming WebDAV XML scanner
// for MMP/1 CalDAV & CardDAV modules (zero node:* imports).

import { ModuleError } from '@memore/module';

export const textEncoder = new TextEncoder();
export const textDecoder = new TextDecoder('utf-8', { fatal: false });
export const strictUtf8Decoder = new TextDecoder('utf-8', { fatal: true });

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  const chunk = 8192;
  for (let i = 0; i < bytes.byteLength; i += chunk) {
    const slice = bytes.subarray(i, Math.min(i + chunk, bytes.byteLength));
    bin += String.fromCharCode(...slice);
  }
  return btoa(bin);
}

export function base64ToBytes(b64: string): Uint8Array {
  const cleaned = b64.replace(/\s+/g, '');
  let bin: string;
  try {
    bin = atob(cleaned);
  } catch {
    throw new ModuleError('INVALID_INPUT', 'Invalid base64 payload.');
  }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function base64UrlEncode(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64UrlDecode(str: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(str)) {
    throw new ModuleError('INVALID_INPUT', 'Invalid base64url handle.');
  }
  let padded = str.replace(/-/g, '+').replace(/_/g, '/');
  const mod = padded.length % 4;
  if (mod === 1) throw new ModuleError('INVALID_INPUT', 'Invalid base64url handle.');
  if (mod === 2) padded += '==';
  else if (mod === 3) padded += '=';
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function ensureTrailingSlash(url: string): string {
  return url.endsWith('/') ? url : `${url}/`;
}

export function digitsOnly(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 48 && c <= 57) out += s[i];
  }
  return out;
}

export function foldBase(input: string): string {
  let out = '';
  let prevAsciiLatin = false;
  for (const ch of input.toLowerCase()) {
    switch (ch) {
      case 'ß':
        out += 'ss';
        prevAsciiLatin = true;
        break;
      case 'æ':
        out += 'ae';
        prevAsciiLatin = true;
        break;
      case 'œ':
        out += 'oe';
        prevAsciiLatin = true;
        break;
      case 'ø':
        out += 'o';
        prevAsciiLatin = true;
        break;
      case 'ł':
        out += 'l';
        prevAsciiLatin = true;
        break;
      case 'ё':
        out += 'е';
        prevAsciiLatin = false;
        break;
      default: {
        const cp = ch.codePointAt(0)!;
        if (prevAsciiLatin && cp >= 0x0300 && cp <= 0x036f) continue;
        if (cp < 128) {
          out += ch;
          prevAsciiLatin = (cp >= 97 && cp <= 122) || (cp >= 65 && cp <= 90);
        } else {
          const nfd = Array.from(ch.normalize('NFD'));
          if (nfd.length > 0) {
            const first = nfd[0]!;
            const fcp = first.codePointAt(0)!;
            const firstLatin = (fcp >= 97 && fcp <= 122) || (fcp >= 65 && fcp <= 90);
            out += first;
            prevAsciiLatin = firstLatin;
            for (let i = 1; i < nfd.length; i++) {
              const mcp = nfd[i]!.codePointAt(0)!;
              if (prevAsciiLatin && mcp >= 0x0300 && mcp <= 0x036f) continue;
              out += nfd[i]!;
            }
          }
        }
      }
    }
  }
  return out;
}

export function foldGerman(input: string): string {
  let expanded = '';
  for (const ch of input.toLowerCase()) {
    if (ch === 'ä') expanded += 'ae';
    else if (ch === 'ö') expanded += 'oe';
    else if (ch === 'ü') expanded += 'ue';
    else expanded += ch;
  }
  return foldBase(expanded);
}

export class FoldedQuery {
  private readonly tokens: readonly (readonly [string, string])[];
  private readonly fullBase: string;
  private readonly fullGerman: string;

  private constructor(tokens: readonly (readonly [string, string])[], fullBase: string, fullGerman: string) {
    this.tokens = tokens;
    this.fullBase = fullBase;
    this.fullGerman = fullGerman;
  }

  static parse(query: string): FoldedQuery | null {
    const trimmed = query.trim();
    if (!trimmed) return null;
    const tokens: [string, string][] = [];
    for (const tok of trimmed.split(/\s+/)) {
      const b = foldBase(tok);
      const g = foldGerman(tok);
      if (b.length > 0) tokens.push([b, g]);
    }
    if (tokens.length === 0) return null;
    const joined = trimmed.split(/\s+/).join(' ');
    return new FoldedQuery(tokens, foldBase(joined), foldGerman(joined));
  }

  matchesFields(fields: readonly string[]): boolean {
    const folded = fields
      .filter((s) => s.length > 0)
      .map((s) => [foldBase(s), foldGerman(s)] as const);
    return this.matchesFoldedFields(folded);
  }

  matchesFoldedFields(folded: readonly (readonly [string, string])[]): boolean {
    return this.tokens.every(([tb, tg]) =>
      folded.some(([hb, hg]) => hb.includes(tb) || hg.includes(tg) || hb.includes(tg) || hg.includes(tb)),
    );
  }

  matchTierFolded(hayBase: string, hayGerman: string): number {
    if (
      hayBase === this.fullBase ||
      hayGerman === this.fullGerman ||
      hayBase === this.fullGerman ||
      hayGerman === this.fullBase
    ) {
      return 0;
    }
    if (
      hayBase.startsWith(this.fullBase) ||
      hayGerman.startsWith(this.fullGerman) ||
      hayBase.startsWith(this.fullGerman) ||
      hayGerman.startsWith(this.fullBase)
    ) {
      return 1;
    }
    return 2;
  }
}

/* ---- Streaming WebDAV XML Scanner ---- */

export function xmlEscape(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function localName(rawTag: string): string {
  const idx = rawTag.lastIndexOf(':');
  return (idx >= 0 ? rawTag.slice(idx + 1) : rawTag).toLowerCase();
}

function decodeXmlEntities(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (m, body: string) => {
    switch (body) {
      case 'amp':
        return '&';
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      default: {
        const isHex = body.startsWith('#x') || body.startsWith('#X');
        const cp = Number.parseInt(body.slice(isHex ? 2 : 1), isHex ? 16 : 10);
        if (Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff)) {
          try {
            return String.fromCodePoint(cp);
          } catch {
            return m;
          }
        }
        return m;
      }
    }
  });
}

function parseAttributes(rawAttrStr: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([A-Za-z_][A-Za-z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(rawAttrStr)) !== null) {
    attrs[localName(m[1]!)] = decodeXmlEntities(m[2] ?? m[3] ?? '');
  }
  return attrs;
}

export function is200Status(statusText: string): boolean {
  const parts = statusText.trim().split(/\s+/);
  return parts.length >= 2 && parts[1] === '200';
}

export interface XmlCallbacks {
  onStart?(name: string, attrs: Record<string, string>): void;
  onEmpty?(name: string, attrs: Record<string, string>): void;
  onEnd?(name: string): void;
  onText?(text: string): void;
}

export function scanXml(xml: string, cb: XmlCallbacks, malformedMsg = 'Malformed WebDAV XML'): void {
  const len = xml.length;
  let pos = 0;
  let sawAnyTag = false;

  while (pos < len) {
    const lt = xml.indexOf('<', pos);
    if (lt < 0) {
      if (pos < len && cb.onText) cb.onText(decodeXmlEntities(xml.slice(pos)));
      break;
    }
    if (lt > pos && cb.onText) cb.onText(decodeXmlEntities(xml.slice(pos, lt)));

    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      if (end < 0) throw new ModuleError('UNAVAILABLE', malformedMsg);
      if (cb.onText) cb.onText(xml.slice(lt + 9, end));
      pos = end + 3;
      continue;
    }
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      if (end < 0) throw new ModuleError('UNAVAILABLE', malformedMsg);
      pos = end + 3;
      continue;
    }
    if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2);
      if (end < 0) throw new ModuleError('UNAVAILABLE', malformedMsg);
      pos = end + 2;
      continue;
    }
    if (xml.startsWith('<!', lt)) {
      const end = xml.indexOf('>', lt + 2);
      if (end < 0) throw new ModuleError('UNAVAILABLE', malformedMsg);
      pos = end + 1;
      continue;
    }

    let quote: string | null = null;
    let gt = -1;
    for (let i = lt + 1; i < len; i++) {
      const ch = xml[i]!;
      if (quote !== null) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        gt = i;
        break;
      }
    }
    if (gt < 0) throw new ModuleError('UNAVAILABLE', malformedMsg);

    const inner = xml.slice(lt + 1, gt).trim();
    pos = gt + 1;
    if (!inner) throw new ModuleError('UNAVAILABLE', malformedMsg);
    sawAnyTag = true;

    if (inner.startsWith('/')) {
      const tagRaw = inner.slice(1).trim().split(/\s+/)[0];
      if (!tagRaw) throw new ModuleError('UNAVAILABLE', malformedMsg);
      cb.onEnd?.(localName(tagRaw));
    } else if (inner.endsWith('/')) {
      const body = inner.slice(0, -1).trim();
      const sp = body.search(/\s/);
      const tagRaw = sp === -1 ? body : body.slice(0, sp);
      const attrs = sp === -1 ? {} : parseAttributes(body.slice(sp + 1));
      if (!tagRaw) throw new ModuleError('UNAVAILABLE', malformedMsg);
      cb.onEmpty?.(localName(tagRaw), attrs);
    } else {
      const sp = inner.search(/\s/);
      const tagRaw = sp === -1 ? inner : inner.slice(0, sp);
      const attrs = sp === -1 ? {} : parseAttributes(inner.slice(sp + 1));
      if (!tagRaw) throw new ModuleError('UNAVAILABLE', malformedMsg);
      cb.onStart?.(localName(tagRaw), attrs);
    }
  }

  if (!sawAnyTag && xml.trim().length > 0) {
    throw new ModuleError('UNAVAILABLE', malformedMsg);
  }
}

export function parseSingleHrefProp(xml: string, targetProp: string): string | null {
  const stack: string[] = [];
  let inPropstat = false;
  let propstatHref: string | null = null;
  let propstatStatus = '';
  let textBuf = '';
  let found: string | null = null;
  const target = targetProp.toLowerCase();

  try {
    scanXml(xml, {
      onStart(name) {
        if (found !== null) return;
        if (name === 'propstat') {
          inPropstat = true;
          propstatHref = null;
          propstatStatus = '';
        }
        textBuf = '';
        stack.push(name);
      },
      onText(t) {
        if (found !== null) return;
        textBuf += t;
      },
      onEnd(name) {
        if (found !== null) return;
        if (inPropstat) {
          if (name === 'href' && stack.length >= 2 && stack[stack.length - 2] === target) {
            const trimmed = textBuf.trim();
            if (trimmed) propstatHref = trimmed;
          } else if (name === 'status' && stack.length >= 2 && stack[stack.length - 2] === 'propstat') {
            propstatStatus = textBuf.trim();
          } else if (name === 'propstat') {
            if (propstatHref !== null && (!propstatStatus || is200Status(propstatStatus))) {
              found = propstatHref;
            }
            inPropstat = false;
          }
        }
        textBuf = '';
        stack.pop();
      },
    });
  } catch {
    return null;
  }
  return found;
}
