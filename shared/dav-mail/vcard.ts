// Zero-dependency lossless RFC 2426 vCard 3.0 (+ vCard 4.0 read/restore) parser,
// line-preserving patcher, Apple group vCard codec, and serializer.

import { ModuleError } from '@memore/module';
import type { Contacts1Photo } from '@memore/module/contracts/contacts@1';
import { bytesToBase64, textDecoder, textEncoder } from './encoding.js';

const MAX_FOLD_OCTETS = 75;
const APPLE_OMIT_YEAR = '1604';

export interface VCardLine {
  group: string | null;
  name: string;
  params: [string, string[]][];
  value: string;
}

export interface ParsedContactView {
  readonly uid: string;
  readonly displayName: string;
  readonly givenName: string | null;
  readonly familyName: string | null;
  readonly organization: string | null;
  readonly emails: readonly string[];
  readonly phones: readonly string[];
  readonly note: string | null;
  readonly birthday: string | null;
  readonly isGroup: boolean;
  readonly memberUids: readonly string[];
}

export interface ContactPatchFields {
  readonly displayName?: string;
  readonly givenName?: string;
  readonly familyName?: string;
  readonly organization?: string;
  readonly emails?: readonly string[];
  readonly phones?: readonly string[];
  readonly note?: string;
  readonly birthday?: string;
  readonly photo?: Contacts1Photo;
  readonly photoClear?: boolean;
}

function isControlCode(cp: number): boolean {
  return cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f);
}

export function rejectSingleLineInjection(value: string, field: string): void {
  for (const ch of value) {
    const cp = ch.codePointAt(0)!;
    if (ch === '\r' || ch === '\n' || isControlCode(cp)) {
      throw new ModuleError('INVALID_INPUT', `"${field}" must not contain control characters or line breaks.`);
    }
  }
}

export function rejectMultilineInjection(value: string, field: string): void {
  for (const ch of value) {
    const cp = ch.codePointAt(0)!;
    if (ch === '\r' || (isControlCode(cp) && ch !== '\n' && ch !== '\t')) {
      throw new ModuleError('INVALID_INPUT', `"${field}" must not contain CR or control characters.`);
    }
  }
}

function validateContactDate(value: string, field: string): void {
  let full: string;
  if (value.startsWith('--')) {
    const md = value.slice(2);
    if (!/^\d{2}-\d{2}$/.test(md)) {
      throw new ModuleError('INVALID_INPUT', `"${field}" must be YYYY-MM-DD or --MM-DD.`);
    }
    full = `2000-${md}`;
  } else if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    full = value;
  } else {
    throw new ModuleError('INVALID_INPUT', `"${field}" must be YYYY-MM-DD or --MM-DD.`);
  }
  const [y, m, d] = full.split('-').map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    throw new ModuleError('INVALID_INPUT', `Invalid date in "${field}".`);
  }
}

export function escapeVcardText(s: string): string {
  let out = '';
  for (const ch of s) {
    if (ch === '\\') out += '\\\\';
    else if (ch === ';') out += '\\;';
    else if (ch === ',') out += '\\,';
    else if (ch === '\n') out += '\\n';
    else out += ch;
  }
  return out;
}

export function unescapeVcardText(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && i + 1 < s.length) {
      const next = s[++i]!;
      if (next === 'n' || next === 'N') out += '\n';
      else if (next === '\\' || next === ',' || next === ';' || next === ':') out += next;
      else out += `\\${next}`;
    } else {
      out += s[i]!;
    }
  }
  return out;
}

function splitStructured(raw: string): string[] {
  const parts: string[] = [];
  let cur = '';
  let escaped = false;
  for (const ch of raw) {
    if (escaped) {
      if (ch === 'n' || ch === 'N') cur += '\n';
      else if (ch === '\\' || ch === ';' || ch === ',' || ch === ':') cur += ch;
      else cur += `\\${ch}`;
      escaped = false;
    } else if (ch === '\\') {
      escaped = true;
    } else if (ch === ';') {
      parts.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (escaped) cur += '\\';
  parts.push(cur);
  return parts;
}

function unfoldVcard(input: string): string[] {
  const out: string[] = [];
  const normalized = input.replace(/\r\n/g, '\n');
  let qpCont = false;
  for (const rawLine of normalized.split('\n')) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (qpCont && out.length > 0) {
      let last = out[out.length - 1] + line;
      if (last.endsWith('=')) last = last.slice(0, -1);
      else qpCont = false;
      out[out.length - 1] = last;
      continue;
    }
    qpCont = false;
    if ((line.startsWith(' ') || line.startsWith('\t')) && out.length > 0) {
      out[out.length - 1] += line.slice(1);
    } else if (line.length > 0) {
      const colon = line.indexOf(':');
      if (line.endsWith('=') && colon !== -1 && line.slice(0, colon).toUpperCase().includes('QUOTED-PRINTABLE')) {
        out.push(line.slice(0, -1));
        qpCont = true;
      } else {
        out.push(line);
      }
    }
  }
  return out;
}

function foldVcardLine(line: string): string {
  if (textEncoder.encode(line).byteLength <= MAX_FOLD_OCTETS) return `${line}\r\n`;
  let out = '';
  let first = true;
  let chunk = '';
  let chunkBytes = 0;
  for (const ch of line) {
    const chBytes = textEncoder.encode(ch).byteLength;
    const limit = first ? MAX_FOLD_OCTETS : MAX_FOLD_OCTETS - 1;
    if (chunkBytes + chBytes > limit && chunkBytes > 0) {
      out += `${first ? '' : ' '}${chunk}\r\n`;
      first = false;
      chunk = ch;
      chunkBytes = chBytes;
    } else {
      chunk += ch;
      chunkBytes += chBytes;
    }
  }
  if (chunk.length > 0) out += `${first ? '' : ' '}${chunk}\r\n`;
  return out;
}

function findUnquotedColon(line: string): number {
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '"') inQ = !inQ;
    else if (line[i] === ':' && !inQ) return i;
  }
  return -1;
}

function splitUnquoted(input: string, delim: string): string[] {
  const out: string[] = [];
  let inQ = false;
  let start = 0;
  for (let i = 0; i < input.length; i++) {
    if (input[i] === '"') inQ = !inQ;
    else if (input[i] === delim && !inQ) {
      out.push(input.slice(start, i));
      start = i + 1;
    }
  }
  out.push(input.slice(start));
  return out;
}

function parseVcardLine(line: string): VCardLine | null {
  const colon = findUnquotedColon(line);
  if (colon < 0) return null;
  const head = line.slice(0, colon);
  const value = line.slice(colon + 1);
  const segs = splitUnquoted(head, ';');
  const rawName = (segs.shift() ?? '').trim();
  if (!rawName) return null;
  let group: string | null = null;
  let name: string;
  const dot = rawName.indexOf('.');
  if (dot > 0 && dot < rawName.length - 1) {
    group = rawName.slice(0, dot);
    name = rawName.slice(dot + 1).toUpperCase();
  } else {
    name = rawName.toUpperCase();
  }
  const params: [string, string[]][] = [];
  for (const rawSeg of segs) {
    const seg = rawSeg.trim();
    if (!seg) continue;
    const eq = seg.indexOf('=');
    if (eq >= 0) {
      const k = seg.slice(0, eq).trim().toUpperCase();
      const vals = splitUnquoted(seg.slice(eq + 1), ',')
        .map((p) => {
          const t = p.trim();
          return t.startsWith('"') && t.endsWith('"') && t.length >= 2 ? t.slice(1, -1) : t;
        })
        .filter(Boolean);
      params.push([k, vals]);
    } else {
      params.push(['TYPE', [seg]]);
    }
  }
  return { group, name, params, value };
}

function decodeQp(raw: string): Uint8Array {
  const bytes = textEncoder.encode(raw);
  const out: number[] = [];
  const hex = (b: number) =>
    b >= 48 && b <= 57 ? b - 48 : b >= 97 && b <= 102 ? b - 87 : b >= 65 && b <= 70 ? b - 55 : -1;
  for (let i = 0; i < bytes.length; ) {
    if (bytes[i] === 61 && i + 2 < bytes.length) {
      const hi = hex(bytes[i + 1]!);
      const lo = hex(bytes[i + 2]!);
      if (hi >= 0 && lo >= 0) {
        out.push((hi << 4) | lo);
        i += 3;
        continue;
      }
    }
    out.push(bytes[i++]!);
  }
  return new Uint8Array(out);
}

function decodeVal(line: VCardLine): string {
  const isQp = line.params.some(
    ([k, vals]) => (k === 'ENCODING' || k === 'TYPE') && vals.some((v) => v.toUpperCase() === 'QUOTED-PRINTABLE'),
  );
  if (!isQp) return line.value;
  const decoded = decodeQp(line.value);
  const charset = line.params.find(([k]) => k === 'CHARSET')?.[1]?.[0]?.trim() || 'utf-8';
  try {
    return new TextDecoder(charset).decode(decoded);
  } catch {
    return textDecoder.decode(decoded);
  }
}

function serializeVcardLine(line: VCardLine): string {
  let raw = line.group ? `${line.group}.${line.name}` : line.name;
  for (const [k, vals] of line.params) {
    raw += `;${k}`;
    if (vals.length > 0) {
      raw += `=${vals.map((v) => (/[:;,]/.test(v) ? `"${v.replace(/"/g, '')}"` : v)).join(',')}`;
    }
  }
  raw += `:${line.value}`;
  return foldVcardLine(raw);
}

function revNow(): string {
  return new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
}

function normalizeMemberUid(raw: string): string {
  const trimmed = raw.trim();
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('urn:uuid:')) return trimmed.slice(9).trim();
  return trimmed;
}

export class VCardDoc {
  lines: VCardLine[];

  constructor(lines: VCardLine[]) {
    this.lines = lines;
  }

  static parse(raw: string): VCardDoc {
    const unfolded = unfoldVcard(raw);
    const lines: VCardLine[] = [];
    let inCard = false;
    for (const u of unfolded) {
      const parsed = parseVcardLine(u);
      if (!parsed) continue;
      if (parsed.name === 'BEGIN' && parsed.value.trim().toUpperCase() === 'VCARD') {
        inCard = true;
        continue;
      }
      if (parsed.name === 'END' && parsed.value.trim().toUpperCase() === 'VCARD') {
        break;
      }
      if (inCard) lines.push(parsed);
    }
    if (!inCard) throw new ModuleError('UNAVAILABLE', 'Invalid vCard payload.');
    return new VCardDoc(lines);
  }

  static createContact(uid: string, fields: ContactPatchFields): VCardDoc {
    const doc = new VCardDoc([
      { group: null, name: 'VERSION', params: [], value: '3.0' },
      { group: null, name: 'PRODID', params: [], value: '-//Memore//CardDAV Module 1.0//EN' },
      { group: null, name: 'UID', params: [], value: uid },
    ]);
    doc.applyPatch(fields);
    return doc;
  }

  static createGroup(uid: string, name: string, memberUids: readonly string[] = []): VCardDoc {
    rejectSingleLineInjection(name, 'name');
    const lines: VCardLine[] = [
      { group: null, name: 'VERSION', params: [], value: '3.0' },
      { group: null, name: 'PRODID', params: [], value: '-//Memore//CardDAV Module 1.0//EN' },
      { group: null, name: 'UID', params: [], value: uid },
      { group: null, name: 'FN', params: [], value: escapeVcardText(name) },
      { group: null, name: 'N', params: [], value: `${escapeVcardText(name)};;;;` },
      { group: null, name: 'X-ADDRESSBOOKSERVER-KIND', params: [], value: 'group' },
      { group: null, name: 'KIND', params: [], value: 'group' },
    ];
    for (const m of memberUids) {
      lines.push({ group: null, name: 'X-ADDRESSBOOKSERVER-MEMBER', params: [], value: `urn:uuid:${m}` });
    }
    lines.push({ group: null, name: 'REV', params: [], value: revNow() });
    return new VCardDoc(lines);
  }

  uid(): string {
    return this.lines.find((l) => l.name === 'UID')?.value.trim() ?? '';
  }

  isGroup(): boolean {
    const appleKind = this.lines
      .find((l) => l.name === 'X-ADDRESSBOOKSERVER-KIND')
      ?.value.trim()
      .toLowerCase();
    const kind = this.lines.find((l) => l.name === 'KIND')?.value.trim().toLowerCase();
    return appleKind === 'group' || kind === 'group';
  }

  memberUids(): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const l of this.lines) {
      if (l.name === 'X-ADDRESSBOOKSERVER-MEMBER' || l.name === 'MEMBER') {
        const uid = normalizeMemberUid(decodeVal(l));
        const key = uid.toLowerCase();
        if (uid && !seen.has(key)) {
          seen.add(key);
          out.push(uid);
        }
      }
    }
    return out;
  }

  setMemberUids(uids: readonly string[]): void {
    const useRfcMember =
      this.lines.some((l) => l.name === 'MEMBER') && !this.lines.some((l) => l.name === 'X-ADDRESSBOOKSERVER-MEMBER');
    this.lines = this.lines.filter((l) => l.name !== 'X-ADDRESSBOOKSERVER-MEMBER' && l.name !== 'MEMBER');
    const propName = useRfcMember ? 'MEMBER' : 'X-ADDRESSBOOKSERVER-MEMBER';
    for (const u of uids) {
      this.lines.push({ group: null, name: propName, params: [], value: `urn:uuid:${u}` });
    }
    this.touchRev();
  }

  renameGroup(name: string): void {
    rejectSingleLineInjection(name, 'name');
    this.setSingle('FN', escapeVcardText(name));
    this.setSingle('N', `${escapeVcardText(name)};;;;`);
    this.touchRev();
  }

  toView(): ParsedContactView {
    const uid = this.uid();
    const fnLine = this.lines.find((l) => l.name === 'FN');
    const nLine = this.lines.find((l) => l.name === 'N');
    const orgLine = this.lines.find((l) => l.name === 'ORG');
    const noteLine = this.lines.find((l) => l.name === 'NOTE');
    const bdayLine = this.lines.find((l) => l.name === 'BDAY');

    let familyName: string | null = null;
    let givenName: string | null = null;
    if (nLine) {
      const parts = splitStructured(decodeVal(nLine));
      familyName = parts[0]?.trim() || null;
      givenName = parts[1]?.trim() || null;
    }

    const fn = fnLine ? unescapeVcardText(decodeVal(fnLine)).trim() : '';
    const organization = orgLine ? splitStructured(decodeVal(orgLine))[0]?.trim() || null : null;
    const displayName =
      fn || [givenName, familyName].filter(Boolean).join(' ').trim() || organization || '(Unnamed)';

    const emails: string[] = [];
    const phones: string[] = [];
    for (const l of this.lines) {
      if (l.name === 'EMAIL') {
        const v = unescapeVcardText(decodeVal(l)).trim();
        if (v) emails.push(v.slice(0, 254));
      } else if (l.name === 'TEL') {
        const v = unescapeVcardText(decodeVal(l)).trim();
        if (v) phones.push(v.slice(0, 64));
      }
    }

    let birthday: string | null = null;
    if (bdayLine) {
      const raw = decodeVal(bdayLine).trim();
      const omitYear = bdayLine.params.find(([k]) => k === 'X-APPLE-OMIT-YEAR')?.[1]?.[0]?.trim();
      if (omitYear && raw.startsWith(`${omitYear}-`)) birthday = `--${raw.slice(omitYear.length + 1, omitYear.length + 6)}`;
      else if (raw) birthday = raw.slice(0, 32);
    }

    const note = noteLine ? unescapeVcardText(decodeVal(noteLine)).slice(0, 10000) : null;

    return {
      uid,
      displayName: displayName.slice(0, 200),
      givenName: givenName ? givenName.slice(0, 100) : null,
      familyName: familyName ? familyName.slice(0, 100) : null,
      organization: organization ? organization.slice(0, 200) : null,
      emails,
      phones,
      note,
      birthday,
      isGroup: this.isGroup(),
      memberUids: this.isGroup() ? this.memberUids() : [],
    };
  }

  private setSingle(name: string, value: string, params: [string, string[]][] = []): void {
    const idx = this.lines.findIndex((l) => l.name === name);
    const next: VCardLine = { group: null, name, params, value };
    if (idx >= 0) {
      this.lines[idx] = next;
      this.lines = this.lines.filter((l, i) => i === idx || l.name !== name);
    } else {
      this.lines.push(next);
    }
  }

  private removePropAndGroupLabels(name: string): void {
    const removedGroups = new Set<string>();
    for (const l of this.lines) {
      if (l.name === name && l.group) removedGroups.add(l.group);
    }
    this.lines = this.lines.filter(
      (l) => l.name !== name && !(l.name === 'X-ABLABEL' && l.group && removedGroups.has(l.group)),
    );
  }

  private touchRev(): void {
    this.setSingle('REV', revNow());
  }

  applyPatch(fields: ContactPatchFields): void {
    if (fields.displayName !== undefined) {
      rejectSingleLineInjection(fields.displayName, 'displayName');
      this.setSingle('FN', escapeVcardText(fields.displayName.trim()));
    }
    if (fields.givenName !== undefined || fields.familyName !== undefined) {
      const existingN = this.lines.find((l) => l.name === 'N');
      const parts = existingN ? splitStructured(decodeVal(existingN)) : ['', '', '', '', ''];
      while (parts.length < 5) parts.push('');
      if (fields.familyName !== undefined) {
        rejectSingleLineInjection(fields.familyName, 'familyName');
        parts[0] = fields.familyName.trim();
      }
      if (fields.givenName !== undefined) {
        rejectSingleLineInjection(fields.givenName, 'givenName');
        parts[1] = fields.givenName.trim();
      }
      this.setSingle('N', parts.map(escapeVcardText).join(';'));
    } else if (!this.lines.some((l) => l.name === 'N')) {
      const fn = this.lines.find((l) => l.name === 'FN')?.value ?? '';
      const words = unescapeVcardText(fn).trim().split(/\s+/);
      const first = words.length > 1 ? words.slice(0, -1).join(' ') : (words[0] ?? '');
      const last = words.length > 1 ? words[words.length - 1]! : '';
      this.setSingle('N', `${escapeVcardText(last)};${escapeVcardText(first)};;;`);
    }

    if (fields.organization !== undefined) {
      rejectSingleLineInjection(fields.organization, 'organization');
      const t = fields.organization.trim();
      if (!t) this.lines = this.lines.filter((l) => l.name !== 'ORG');
      else this.setSingle('ORG', `${escapeVcardText(t)};`);
    }

    if (fields.emails !== undefined) {
      this.removePropAndGroupLabels('EMAIL');
      for (const email of fields.emails) {
        rejectSingleLineInjection(email, 'emails');
        const t = email.trim();
        if (!t) continue;
        this.lines.push({ group: null, name: 'EMAIL', params: [['TYPE', ['INTERNET']]], value: t });
      }
    }

    if (fields.phones !== undefined) {
      this.removePropAndGroupLabels('TEL');
      for (const phone of fields.phones) {
        rejectSingleLineInjection(phone, 'phones');
        const t = phone.trim();
        if (!t) continue;
        this.lines.push({ group: null, name: 'TEL', params: [['TYPE', ['CELL', 'VOICE']]], value: t });
      }
    }

    if (fields.note !== undefined) {
      rejectMultilineInjection(fields.note, 'note');
      const t = fields.note.trim();
      if (!t) this.lines = this.lines.filter((l) => l.name !== 'NOTE');
      else this.setSingle('NOTE', escapeVcardText(t));
    }

    if (fields.birthday !== undefined) {
      const t = fields.birthday.trim();
      if (!t) {
        this.lines = this.lines.filter((l) => l.name !== 'BDAY');
      } else {
        rejectSingleLineInjection(t, 'birthday');
        validateContactDate(t, 'birthday');
        if (t.startsWith('--')) {
          this.setSingle('BDAY', `${APPLE_OMIT_YEAR}-${t.slice(2)}`, [['X-APPLE-OMIT-YEAR', [APPLE_OMIT_YEAR]]]);
        } else {
          this.setSingle('BDAY', t);
        }
      }
    }

    if (fields.photoClear) {
      this.lines = this.lines.filter((l) => l.name !== 'PHOTO');
    } else if (fields.photo) {
      const photoType = fields.photo.mimeType === 'image/png' ? 'PNG' : 'JPEG';
      this.setSingle('PHOTO', bytesToBase64(fields.photo.bytes), [
        ['ENCODING', ['b']],
        ['TYPE', [photoType]],
      ]);
    }

    if (!this.lines.some((l) => l.name === 'FN')) {
      this.setSingle('FN', '(Unnamed)');
    }
    this.touchRev();
  }

  serialize(): string {
    let out = 'BEGIN:VCARD\r\n';
    for (const l of this.lines) out += serializeVcardLine(l);
    out += 'END:VCARD\r\n';
    return out;
  }
}
