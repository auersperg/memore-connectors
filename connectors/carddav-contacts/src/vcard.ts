/**
 * Zero-dependency RFC 2426 vCard 3.0 line-preserving parser, patcher, and serializer
 * tailored for Apple iCloud CardDAV (with `libphonenumber-js@1.13.18/max` for phone formatting).
 *
 * Ports `backend/src/connectors/icloud/contacts/vcard/{mod,mutate}.rs` and
 * `backend/src/connectors/icloud/contacts/handles.rs` validation semantics 1:1.
 */
import {
  type CountryCode,
  isSupportedCountry,
  parsePhoneNumberFromString,
} from "libphonenumber-js/max";
import { ProviderError } from "./error.ts";
import type {
  ContactDateEntry,
  ContactInstantMessage,
  ContactPatch,
  ContactPhoneWarning,
  ContactPostalAddress,
  ContactRelatedName,
  ContactSocialProfile,
  ContactTypedEntry,
  JsonValue,
  RawContactFormat,
} from "./types.ts";

export const MAX_FOLD_OCTETS = 75;
const APPLE_OMIT_YEAR = "1604";
const MAX_GROUP_NAME_CHARS = 200;
const encoder = new TextEncoder();

export interface VCardLine {
  group: string | null;
  name: string;
  params: Array<[string, string[]]>;
  value: string;
}

export interface ContactView {
  uid: string;
  fullName: string;
  firstName?: string;
  lastName?: string;
  middleName?: string;
  prefix?: string;
  suffix?: string;
  nickname?: string;
  maidenName?: string;
  organization?: string;
  department?: string;
  title?: string;
  birthday?: string;
  emails: ContactTypedEntry[];
  phones: ContactTypedEntry[];
  addresses: ContactPostalAddress[];
  urls: ContactTypedEntry[];
  relatedNames: ContactRelatedName[];
  dates: ContactDateEntry[];
  socialProfiles: ContactSocialProfile[];
  instantMessages: ContactInstantMessage[];
  phoneticFirstName?: string;
  phoneticMiddleName?: string;
  phoneticLastName?: string;
  phoneticOrganization?: string;
  notes?: string;
  isCompany: boolean;
  hasPhoto: boolean;
}

export interface GroupView {
  uid: string;
  name: string;
  memberUids: string[];
}

/**
 * Validated patch payload matching Rust `vcard::ContactFields`:
 * `undefined` = untouched; `null` = clear; value = set.
 */
export interface ContactFields {
  fullName?: string;
  firstName?: string | null;
  lastName?: string | null;
  middleName?: string | null;
  prefix?: string | null;
  suffix?: string | null;
  nickname?: string | null;
  organization?: string | null;
  department?: string | null;
  maidenName?: string | null;
  title?: string | null;
  birthday?: string | null;
  dates?: ContactDateEntry[];
  socialProfiles?: ContactSocialProfile[];
  instantMessages?: ContactInstantMessage[];
  emails?: ContactTypedEntry[];
  phones?: ContactTypedEntry[];
  addresses?: ContactPostalAddress[];
  urls?: ContactTypedEntry[];
  notes?: string | null;
  relatedNames?: ContactRelatedName[];
  isCompany?: boolean;
  phoneticFirstName?: string | null;
  phoneticMiddleName?: string | null;
  phoneticLastName?: string | null;
  phoneticOrganization?: string | null;
  photo?: Uint8Array | null;
  normalizePhones: boolean;
  phoneRegion?: string;
}

type LabelSpec = [name: string, types: readonly string[], abLabel: string | null];

const PHONE_LABELS: readonly LabelSpec[] = [
  ["mobile", ["CELL", "VOICE"], null],
  ["iPhone", ["IPHONE", "CELL", "VOICE"], null],
  ["main", ["MAIN"], null],
  ["home", ["HOME", "VOICE"], null],
  ["work", ["WORK", "VOICE"], null],
  ["home fax", ["HOME", "FAX"], null],
  ["work fax", ["WORK", "FAX"], null],
  ["pager", ["PAGER"], null],
  ["other", ["OTHER", "VOICE"], null],
];

const EMAIL_LABELS: readonly LabelSpec[] = [
  ["home", ["HOME", "INTERNET"], null],
  ["work", ["WORK", "INTERNET"], null],
  ["iCloud", ["INTERNET"], "iCloud"],
  ["other", ["OTHER", "INTERNET"], null],
];

const ADDRESS_LABELS: readonly LabelSpec[] = [
  ["home", ["HOME"], null],
  ["work", ["WORK"], null],
  ["other", ["OTHER"], null],
];

const URL_LABELS: readonly LabelSpec[] = [
  ["homepage", [], "_$!<HomePage>!$_"],
  ["home", ["HOME"], null],
  ["work", ["WORK"], null],
  ["other", [], "_$!<Other>!$_"],
];

const IM_LABELS: readonly LabelSpec[] = [
  ["home", ["HOME"], null],
  ["work", ["WORK"], null],
  ["other", ["OTHER"], null],
];

const DATE_LABELS: readonly LabelSpec[] = [
  ["anniversary", [], "_$!<Anniversary>!$_"],
  ["other", [], "_$!<Other>!$_"],
];

const RELATED_LABELS = [
  "Spouse",
  "Partner",
  "Child",
  "Mother",
  "Father",
  "Parent",
  "Brother",
  "Sister",
  "Friend",
  "Assistant",
  "Manager",
] as const;

function labelTable(prop: string): readonly LabelSpec[] {
  switch (prop) {
    case "TEL":
      return PHONE_LABELS;
    case "EMAIL":
      return EMAIL_LABELS;
    case "ADR":
      return ADDRESS_LABELS;
    case "URL":
      return URL_LABELS;
    case "IMPP":
      return IM_LABELS;
    case "X-ABDATE":
      return DATE_LABELS;
    default:
      return [];
  }
}

function standardLabel(table: readonly LabelSpec[], label: string): LabelSpec | undefined {
  const wanted = label.trim().toLowerCase();
  return table.find(([name]) => name.toLowerCase() === wanted);
}

function significantTypes(types: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const t of types) {
    const low = t.toLowerCase();
    if (low !== "pref" && low !== "voice" && low !== "internet") {
      out.add(low);
    }
  }
  return out;
}

function setsEqual(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const x of a) {
    if (!b.has(x)) return false;
  }
  return true;
}

function viewLabel(
  prop: string,
  label: string | undefined,
  types: readonly string[],
): string | undefined {
  const table = labelTable(prop);
  if (label !== undefined) {
    const std = standardLabel(table, label);
    return std ? std[0] : label;
  }
  const have = significantTypes(types);
  if (have.size === 0) return undefined;
  for (const spec of table) {
    if (spec[2] === null && setsEqual(significantTypes(spec[1]), have)) {
      return spec[0];
    }
  }
  return undefined;
}

function writtenLabel(
  prop: string,
  types: readonly string[],
  label: string | null | undefined,
  defaultInternet: boolean,
): [string[], string | null] {
  let out = types.map((t) => t.trim().toUpperCase()).filter(Boolean);
  const trimmedLabel = label?.trim() || undefined;
  const std = trimmedLabel ? standardLabel(labelTable(prop), trimmedLabel) : undefined;
  let abLabel: string | null = null;
  if (std) {
    const [, set, written] = std;
    if (set.length > 0) {
      const pref = out.includes("PREF");
      out = [...set];
      if (pref) out.push("PREF");
    }
    abLabel = written;
  } else if (trimmedLabel) {
    abLabel = escapeText(trimmedLabel);
  }
  if (defaultInternet && !out.includes("INTERNET")) {
    out.unshift("INTERNET");
  }
  return [out, abLabel];
}

function isControlCode(cp: number): boolean {
  return cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f);
}

function charCount(s: string): number {
  let n = 0;
  for (const _ of s) n++;
  return n;
}

export function rejectSingleLineInjection(value: string, field: string): void {
  for (const ch of value) {
    const cp = ch.codePointAt(0)!;
    if (ch === "\r" || ch === "\n" || isControlCode(cp)) {
      throw new ProviderError(
        "INVALID_INPUT",
        `\`${field}\` must not contain control characters or line breaks`,
      );
    }
  }
}

export function rejectMultilineInjection(value: string, field: string): void {
  for (const ch of value) {
    const cp = ch.codePointAt(0)!;
    if (ch === "\r" || (isControlCode(cp) && ch !== "\n" && ch !== "\t")) {
      throw new ProviderError(
        "INVALID_INPUT",
        `\`${field}\` must not contain CR or control characters`,
      );
    }
  }
}

function rejectParamToken(token: string, field: string): void {
  rejectSingleLineInjection(token, field);
  if (!token || token.length > 64 || !/^[A-Za-z0-9\-_ ]+$/.test(token)) {
    throw new ProviderError("INVALID_INPUT", `Invalid \`${field}\` parameter value`);
  }
}

export function validateContactDate(value: string, field: string): void {
  const err = () =>
    new ProviderError("INVALID_INPUT", `\`${field}\` must be YYYY-MM-DD or --MM-DD`);
  let full: string;
  if (value.startsWith("--")) {
    const md = value.slice(2);
    if (!/^\d{2}-\d{2}$/.test(md)) throw err();
    full = `2000-${md}`;
  } else if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    full = value;
  } else {
    throw err();
  }
  const [y, m, d] = full.split("-").map(Number);
  const dt = new Date(0);
  dt.setUTCFullYear(y, m - 1, d);
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    throw err();
  }
}

export function validateGroupName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed || charCount(trimmed) > MAX_GROUP_NAME_CHARS) {
    throw new ProviderError("INVALID_INPUT", "`groupName` must be 1..200 characters");
  }
  rejectSingleLineInjection(trimmed, "groupName");
  return trimmed;
}

export function escapeText(s: string): string {
  let out = "";
  for (const ch of s) {
    if (ch === "\\") out += "\\\\";
    else if (ch === ";") out += "\\;";
    else if (ch === ",") out += "\\,";
    else if (ch === "\n") out += "\\n";
    else out += ch;
  }
  return out;
}

export function unescapeText(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "\\" && i + 1 < s.length) {
      const next = s[++i];
      if (next === "n" || next === "N") out += "\n";
      else if (next === "\\" || next === "," || next === ";" || next === ":") out += next;
      else out += "\\" + next;
    } else {
      out += s[i];
    }
  }
  return out;
}

export function splitStructured(raw: string): string[] {
  const parts: string[] = [];
  let cur = "";
  let escaped = false;
  for (const ch of raw) {
    if (escaped) {
      if (ch === "n" || ch === "N") cur += "\n";
      else if (ch === "\\" || ch === ";" || ch === "," || ch === ":") cur += ch;
      else cur += "\\" + ch;
      escaped = false;
    } else if (ch === "\\") {
      escaped = true;
    } else if (ch === ";") {
      parts.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (escaped) cur += "\\";
  parts.push(cur);
  return parts;
}

export function unfold(input: string): string[] {
  const out: string[] = [];
  const normalized = input.replace(/\r\n/g, "\n");
  let qpContinuation = false;
  for (const rawLine of normalized.split("\n")) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (qpContinuation) {
      if (out.length > 0) {
        let last = out[out.length - 1] + line;
        if (last.endsWith("=")) {
          last = last.slice(0, -1);
        } else {
          qpContinuation = false;
        }
        out[out.length - 1] = last;
        continue;
      }
      qpContinuation = false;
    }
    if (line.startsWith(" ") || line.startsWith("\t")) {
      if (out.length > 0) out[out.length - 1] += line.slice(1);
    } else if (line.length > 0) {
      const colonIdx = line.indexOf(":");
      const isQpSoft = line.endsWith("=") &&
        colonIdx !== -1 &&
        line.slice(0, colonIdx).toUpperCase().includes("QUOTED-PRINTABLE");
      if (isQpSoft) {
        out.push(line.slice(0, -1));
        qpContinuation = true;
      } else {
        out.push(line);
      }
    }
  }
  return out;
}

export function foldLine(line: string): string {
  const bytes = encoder.encode(line);
  if (bytes.length <= MAX_FOLD_OCTETS) return `${line}\r\n`;
  let out = "";
  let first = true;
  let chunk = "";
  let chunkBytes = 0;
  for (const ch of line) {
    const chBytes = encoder.encode(ch).length;
    const limit = first ? MAX_FOLD_OCTETS : MAX_FOLD_OCTETS - 1;
    if (chunkBytes + chBytes > limit && chunkBytes > 0) {
      out += (first ? "" : " ") + chunk + "\r\n";
      first = false;
      chunk = ch;
      chunkBytes = chBytes;
    } else {
      chunk += ch;
      chunkBytes += chBytes;
    }
  }
  if (chunk.length > 0) {
    out += (first ? "" : " ") + chunk + "\r\n";
  }
  return out;
}

function findUnquotedColon(line: string): number {
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (ch === ":" && !inQuotes) return i;
  }
  return -1;
}

function splitUnquoted(input: string, delim: string): string[] {
  const out: string[] = [];
  let inQuotes = false;
  let start = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (ch === delim && !inQuotes) {
      out.push(input.slice(start, i));
      start = i + 1;
    }
  }
  out.push(input.slice(start));
  return out;
}

function parseLine(line: string): VCardLine | null {
  const colon = findUnquotedColon(line);
  if (colon < 0) return null;
  const head = line.slice(0, colon);
  const value = line.slice(colon + 1);
  const segments = splitUnquoted(head, ";");
  const rawName = (segments.shift() ?? "").trim();
  if (!rawName) return null;
  let group: string | null = null;
  let name: string;
  const dot = rawName.indexOf(".");
  if (dot > 0 && dot < rawName.length - 1) {
    group = rawName.slice(0, dot);
    name = rawName.slice(dot + 1).toUpperCase();
  } else {
    name = rawName.toUpperCase();
  }
  const params: Array<[string, string[]]> = [];
  for (const rawSeg of segments) {
    const seg = rawSeg.trim();
    if (!seg) continue;
    const eq = seg.indexOf("=");
    if (eq >= 0) {
      const key = seg.slice(0, eq).trim().toUpperCase();
      const valStr = seg.slice(eq + 1);
      const vals = splitUnquoted(valStr, ",")
        .map((p) => {
          const t = p.trim();
          return t.startsWith('"') && t.endsWith('"') && t.length >= 2 ? t.slice(1, -1) : t;
        })
        .filter(Boolean);
      params.push([key, vals]);
    } else {
      params.push(["TYPE", [seg]]);
    }
  }
  return { group, name, params, value };
}

function formatParamValue(val: string): string {
  if (/[:;,]/.test(val)) return `"${val.replace(/"/g, "")}"`;
  return val;
}

function serializeLine(line: VCardLine): string {
  let raw = line.group ? `${line.group}.${line.name}` : line.name;
  for (const [k, vals] of line.params) {
    raw += `;${k}`;
    if (vals.length > 0) {
      raw += `=${vals.map(formatParamValue).join(",")}`;
    }
  }
  raw += `:${line.value}`;
  return foldLine(raw);
}

function decodeQpBytes(raw: string): Uint8Array {
  const rawBytes = encoder.encode(raw);
  const out: number[] = [];
  const hex = (b: number): number => {
    if (b >= 48 && b <= 57) return b - 48;
    if (b >= 97 && b <= 102) return b - 97 + 10;
    if (b >= 65 && b <= 70) return b - 65 + 10;
    return -1;
  };
  let i = 0;
  while (i < rawBytes.length) {
    if (rawBytes[i] === 61 && i + 2 < rawBytes.length) {
      const hi = hex(rawBytes[i + 1]);
      const lo = hex(rawBytes[i + 2]);
      if (hi >= 0 && lo >= 0) {
        out.push((hi << 4) | lo);
        i += 3;
        continue;
      }
    }
    out.push(rawBytes[i++]);
  }
  return new Uint8Array(out);
}

function decodeLineValue(line: VCardLine): string {
  const isQp = line.params.some(
    ([k, vals]) =>
      (k === "ENCODING" || k === "TYPE") &&
      vals.some((v) => v.toUpperCase() === "QUOTED-PRINTABLE"),
  );
  if (!isQp) return line.value;
  const decoded = decodeQpBytes(line.value);
  const charsetParam = line.params.find(([k]) => k === "CHARSET")?.[1]?.[0]?.trim() || "utf-8";
  try {
    return new TextDecoder(charsetParam).decode(decoded);
  } catch {
    return new TextDecoder("utf-8").decode(decoded);
  }
}

function lineTypes(line: VCardLine): string[] {
  const out: string[] = [];
  for (const [k, vals] of line.params) {
    if (k === "TYPE") {
      for (const v of vals) {
        const norm = v.trim().toLowerCase();
        if (norm && norm !== "quoted-printable" && !out.includes(norm)) out.push(norm);
      }
    }
  }
  return out;
}

function paramFirst(line: VCardLine, key: string): string | undefined {
  const upper = key.toUpperCase();
  const found = line.params.find(([k]) => k === upper)?.[1]?.[0]?.trim();
  return found || undefined;
}

function stripAppleLabelSentinel(raw: string): string {
  const unescaped = unescapeText(raw.trim());
  if (unescaped.startsWith("_$!<") && unescaped.endsWith(">!$_")) {
    return unescaped.slice(4, -4);
  }
  return unescaped;
}

function nonEmptyOpt(s: string | undefined): string | undefined {
  const t = s?.trim();
  return t ? t : undefined;
}

function readDate(line: VCardLine): string | undefined {
  const val = decodeLineValue(line).trim();
  if (!val) return undefined;
  const omitYear = paramFirst(line, "X-APPLE-OMIT-YEAR");
  if (omitYear && val.startsWith(`${omitYear}-`)) {
    const md = val.slice(omitYear.length + 1);
    return `--${md.slice(0, 5)}`;
  }
  return val;
}

function dateLine(group: string | null, name: string, date: string): VCardLine {
  if (date.startsWith("--")) {
    const md = date.slice(2);
    return {
      group,
      name,
      params: [["X-APPLE-OMIT-YEAR", [APPLE_OMIT_YEAR]]],
      value: `${APPLE_OMIT_YEAR}-${md}`,
    };
  }
  return { group, name, params: [], value: date };
}

function socialProfileUrl(service: string, username: string): string {
  const user = username.trim().replace(/^@+/, "");
  const safe = user.length > 0 && /^[A-Za-z0-9._-]+$/.test(user);
  const templates: Record<string, string> = {
    twitter: "https://twitter.com/",
    x: "https://x.com/",
    facebook: "https://www.facebook.com/",
    linkedin: "https://www.linkedin.com/in/",
    instagram: "https://www.instagram.com/",
    github: "https://github.com/",
    flickr: "https://www.flickr.com/photos/",
    myspace: "https://myspace.com/",
  };
  const base = templates[service.toLowerCase()];
  if (base && safe) return `${base}${user}`;
  return `x-apple:${username.trim()}`;
}

function imScheme(service: string): string {
  switch (service.toLowerCase()) {
    case "skype":
      return "skype";
    case "aim":
    case "icq":
      return "aim";
    case "msn":
      return "msnim";
    case "yahoo":
      return "ymsgr";
    case "jabber":
    case "gtalk":
    case "googletalk":
    case "facebook":
      return "xmpp";
    default:
      return "x-apple";
  }
}

function relatedLabelValue(label: string): string {
  const trimmed = label.trim();
  const std = RELATED_LABELS.find((s) => s.toLowerCase() === trimmed.toLowerCase());
  return std ? `_$!<${std}>!$_` : escapeText(trimmed);
}

function revNow(): string {
  return new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 8192;
  for (let i = 0; i < bytes.length; i += chunk) {
    const slice = bytes.subarray(i, Math.min(i + chunk, bytes.length));
    bin += String.fromCharCode(...slice);
  }
  return btoa(bin);
}

export function base64ToBytes(b64: string): Uint8Array {
  let bin: string;
  try {
    bin = atob(b64);
  } catch {
    throw new ProviderError("INVALID_INPUT", "Invalid base64 photo payload");
  }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function typeParams(types: string[]): Array<[string, string[]]> {
  return types.length > 0 ? [["TYPE", types]] : [];
}

function plainLine(name: string, value: string): VCardLine {
  return { group: null, name, params: [], value };
}

function parsePhoneRegion(region: string): CountryCode {
  const code = region.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code) || !isSupportedCountry(code)) {
    throw new ProviderError("INVALID_INPUT", "`phoneRegion` must be an ISO 3166-1 alpha-2 code");
  }
  return code as CountryCode;
}

function validateFields(fields: ContactFields): void {
  if (fields.fullName !== undefined) rejectSingleLineInjection(fields.fullName, "fullName");
  const singleText: Array<[string | null | undefined, string]> = [
    [fields.firstName, "firstName"],
    [fields.lastName, "lastName"],
    [fields.middleName, "middleName"],
    [fields.prefix, "prefix"],
    [fields.suffix, "suffix"],
    [fields.nickname, "nickname"],
    [fields.organization, "organization"],
    [fields.department, "department"],
    [fields.maidenName, "maidenName"],
    [fields.title, "title"],
    [fields.birthday, "birthday"],
    [fields.phoneticFirstName, "phoneticFirstName"],
    [fields.phoneticMiddleName, "phoneticMiddleName"],
    [fields.phoneticLastName, "phoneticLastName"],
    [fields.phoneticOrganization, "phoneticOrganization"],
  ];
  for (const [val, name] of singleText) {
    if (typeof val === "string") rejectSingleLineInjection(val, name);
  }
  if (typeof fields.birthday === "string") validateContactDate(fields.birthday, "birthday");
  for (const d of fields.dates ?? []) {
    validateContactDate(d.date.trim(), "dates");
    if (d.label) rejectSingleLineInjection(d.label, "label");
  }
  for (const p of fields.socialProfiles ?? []) {
    const svc = (p.service ?? "").trim();
    if (svc) rejectParamToken(svc, "socialProfiles");
    if (!p.username.trim() || p.username.includes('"')) {
      throw new ProviderError(
        "INVALID_INPUT",
        "`socialProfiles` entries need a username without quotes",
      );
    }
    rejectSingleLineInjection(p.username, "socialProfiles");
    if (p.url) rejectSingleLineInjection(p.url, "socialProfiles");
  }
  for (const im of fields.instantMessages ?? []) {
    rejectParamToken(im.service.trim(), "instantMessages");
    if (!im.username.trim() || /[;,"]/.test(im.username)) {
      throw new ProviderError(
        "INVALID_INPUT",
        "`instantMessages` entries need a username without ; , or quotes",
      );
    }
    rejectSingleLineInjection(im.username, "instantMessages");
    if (im.label) rejectSingleLineInjection(im.label, "label");
  }
  if (typeof fields.notes === "string") rejectMultilineInjection(fields.notes, "notes");
  for (
    const [list, field] of [
      [fields.emails, "emails"],
      [fields.phones, "phones"],
      [fields.urls, "urls"],
    ] as const
  ) {
    for (const e of list ?? []) {
      rejectSingleLineInjection(e.value, field);
      if (!e.value.trim()) {
        throw new ProviderError("INVALID_INPUT", `\`${field}\` entries must have a non-empty value`);
      }
      for (const t of e.types ?? []) rejectParamToken(t, field);
      if (e.label) rejectSingleLineInjection(e.label, "label");
    }
  }
  for (const r of fields.relatedNames ?? []) {
    rejectSingleLineInjection(r.name, "relatedNames");
    if (!r.name.trim()) {
      throw new ProviderError("INVALID_INPUT", "`relatedNames` entries must have a non-empty name");
    }
    if (r.label) rejectSingleLineInjection(r.label, "label");
  }
  if (fields.phoneRegion !== undefined) parsePhoneRegion(fields.phoneRegion);
  for (const a of fields.addresses ?? []) {
    for (
      const [val, part] of [
        [a.poBox ?? "", "poBox"],
        [a.extended ?? "", "extended"],
        [a.street ?? "", "street"],
        [a.city ?? "", "city"],
        [a.region ?? "", "region"],
        [a.postalCode ?? "", "postalCode"],
        [a.country ?? "", "country"],
      ] as const
    ) {
      rejectSingleLineInjection(val, part);
    }
    for (const t of a.types ?? []) rejectParamToken(t, "addresses");
    if (a.label) rejectSingleLineInjection(a.label, "label");
  }
}

function parseOptText(
  raw: unknown,
  key: string,
  max: number,
): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (typeof raw !== "string" || charCount(raw) > max) {
    throw new ProviderError("INVALID_INPUT", `\`${key}\` must be text up to ${max} characters`);
  }
  const trimmed = raw.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function parseTypedList(raw: unknown, key: string): ContactTypedEntry[] | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return [];
  if (!Array.isArray(raw) || raw.length > 20) {
    throw new ProviderError("INVALID_INPUT", `\`${key}\` must be an array of up to 20 entries`);
  }
  const out: ContactTypedEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || typeof (item as { value?: unknown }).value !== "string") {
      throw new ProviderError(
        "INVALID_INPUT",
        `\`${key}\` items must be {value, types?, label?}`,
      );
    }
    const obj = item as Record<string, unknown>;
    const value = obj.value as string;
    if (charCount(value) > 500) {
      throw new ProviderError("INVALID_INPUT", `\`${key}\` values must be at most 500 characters`);
    }
    let types: string[] = [];
    if (obj.types !== undefined && obj.types !== null) {
      if (!Array.isArray(obj.types) || !obj.types.every((t) => typeof t === "string")) {
        throw new ProviderError("INVALID_INPUT", `\`${key}\` items must be {value, types?, label?}`);
      }
      types = obj.types as string[];
    }
    let label: string | undefined;
    if (obj.label !== undefined && obj.label !== null) {
      if (typeof obj.label !== "string") {
        throw new ProviderError("INVALID_INPUT", `\`${key}\` items must be {value, types?, label?}`);
      }
      label = obj.label;
    }
    out.push({ value, types, label });
  }
  return out;
}

function parseAddresses(raw: unknown): ContactPostalAddress[] | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return [];
  if (!Array.isArray(raw) || raw.length > 10) {
    throw new ProviderError("INVALID_INPUT", "`addresses` must be an array of up to 10 entries");
  }
  const out: ContactPostalAddress[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") {
      throw new ProviderError(
        "INVALID_INPUT",
        "`addresses` items must be {street?, city?, region?, postalCode?, country?, poBox?, extended?, types?, label?}",
      );
    }
    const o = item as Record<string, unknown>;
    const optStr = (k: string): string => {
      const v = o[k];
      if (v === undefined || v === null) return "";
      if (typeof v !== "string") {
        throw new ProviderError("INVALID_INPUT", `Invalid address field \`${k}\``);
      }
      return v;
    };
    let types: string[] = [];
    if (o.types !== undefined && o.types !== null) {
      if (!Array.isArray(o.types) || !o.types.every((t) => typeof t === "string")) {
        throw new ProviderError("INVALID_INPUT", "Invalid address `types`");
      }
      types = o.types as string[];
    }
    let label: string | undefined;
    if (o.label !== undefined && o.label !== null) {
      if (typeof o.label !== "string") {
        throw new ProviderError("INVALID_INPUT", "Invalid address `label`");
      }
      label = o.label;
    }
    out.push({
      poBox: optStr("poBox"),
      extended: optStr("extended"),
      street: optStr("street"),
      city: optStr("city"),
      region: optStr("region"),
      postalCode: optStr("postalCode"),
      country: optStr("country"),
      types,
      label,
    });
  }
  return out;
}

function parseRelatedNames(raw: unknown): ContactRelatedName[] | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return [];
  if (!Array.isArray(raw) || raw.length > 20) {
    throw new ProviderError("INVALID_INPUT", "`relatedNames` must be an array of up to 20 entries");
  }
  const out: ContactRelatedName[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || typeof (item as { name?: unknown }).name !== "string") {
      throw new ProviderError("INVALID_INPUT", "`relatedNames` items must be {name, label?}");
    }
    const o = item as Record<string, unknown>;
    const name = o.name as string;
    let label: string | undefined;
    if (o.label !== undefined && o.label !== null) {
      if (typeof o.label !== "string") {
        throw new ProviderError("INVALID_INPUT", "`relatedNames` items must be {name, label?}");
      }
      label = o.label;
    }
    if (charCount(name) > 200 || (label !== undefined && charCount(label) > 100)) {
      throw new ProviderError(
        "INVALID_INPUT",
        "`relatedNames` name must be at most 200 and label at most 100 characters",
      );
    }
    out.push({ name, label });
  }
  return out;
}

function checkObjectStringCap(o: Record<string, unknown>, key: string, shape: string): void {
  for (const v of Object.values(o)) {
    if (typeof v === "string" && charCount(v) > 500) {
      throw new ProviderError("INVALID_INPUT", `\`${key}\` must be up to 20 ${shape}`);
    }
  }
}

function parseDates(raw: unknown): ContactDateEntry[] | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return [];
  if (!Array.isArray(raw) || raw.length > 20) {
    throw new ProviderError("INVALID_INPUT", "`dates` must be up to 20 {date, label?}");
  }
  const out: ContactDateEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || typeof (item as { date?: unknown }).date !== "string") {
      throw new ProviderError("INVALID_INPUT", "`dates` must be up to 20 {date, label?}");
    }
    const o = item as Record<string, unknown>;
    checkObjectStringCap(o, "dates", "{date, label?}");
    const label = o.label === undefined || o.label === null
      ? undefined
      : typeof o.label === "string"
      ? o.label
      : (() => {
        throw new ProviderError("INVALID_INPUT", "`dates` must be up to 20 {date, label?}");
      })();
    out.push({ date: o.date as string, label });
  }
  return out;
}

function parseSocialProfiles(raw: unknown): ContactSocialProfile[] | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return [];
  if (!Array.isArray(raw) || raw.length > 20) {
    throw new ProviderError(
      "INVALID_INPUT",
      "`socialProfiles` must be up to 20 {service, username, url?}",
    );
  }
  const out: ContactSocialProfile[] = [];
  for (const item of raw) {
    if (
      !item || typeof item !== "object" ||
      typeof (item as { username?: unknown }).username !== "string"
    ) {
      throw new ProviderError(
        "INVALID_INPUT",
        "`socialProfiles` must be up to 20 {service, username, url?}",
      );
    }
    const o = item as Record<string, unknown>;
    checkObjectStringCap(o, "socialProfiles", "{service, username, url?}");
    const service = o.service === undefined || o.service === null
      ? ""
      : typeof o.service === "string"
      ? o.service
      : (() => {
        throw new ProviderError(
          "INVALID_INPUT",
          "`socialProfiles` must be up to 20 {service, username, url?}",
        );
      })();
    const url = o.url === undefined || o.url === null
      ? undefined
      : typeof o.url === "string"
      ? o.url
      : (() => {
        throw new ProviderError(
          "INVALID_INPUT",
          "`socialProfiles` must be up to 20 {service, username, url?}",
        );
      })();
    out.push({ service, username: o.username as string, url });
  }
  return out;
}

function parseInstantMessages(raw: unknown): ContactInstantMessage[] | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return [];
  if (!Array.isArray(raw) || raw.length > 20) {
    throw new ProviderError(
      "INVALID_INPUT",
      "`instantMessages` must be up to 20 {service, username, label?}",
    );
  }
  const out: ContactInstantMessage[] = [];
  for (const item of raw) {
    if (
      !item ||
      typeof item !== "object" ||
      typeof (item as { service?: unknown }).service !== "string" ||
      typeof (item as { username?: unknown }).username !== "string"
    ) {
      throw new ProviderError(
        "INVALID_INPUT",
        "`instantMessages` must be up to 20 {service, username, label?}",
      );
    }
    const o = item as Record<string, unknown>;
    checkObjectStringCap(o, "instantMessages", "{service, username, label?}");
    const label = o.label === undefined || o.label === null
      ? undefined
      : typeof o.label === "string"
      ? o.label
      : (() => {
        throw new ProviderError(
          "INVALID_INPUT",
          "`instantMessages` must be up to 20 {service, username, label?}",
        );
      })();
    out.push({ service: o.service as string, username: o.username as string, label });
  }
  return out;
}

/**
 * Converts a `contacts@1` `ContactPatch` (plus optional binary upload bytes) into
 * validated `ContactFields` matching Rust `handles::parse_contact_fields`.
 */
export async function parseContactPatch(
  patch: ContactPatch,
  readStream?: () => Promise<Uint8Array>,
): Promise<ContactFields> {
  let fullName: string | undefined;
  if (patch.fullName !== undefined && patch.fullName !== null) {
    if (
      typeof patch.fullName !== "string" ||
      patch.fullName.trim().length === 0 ||
      charCount(patch.fullName) > 300
    ) {
      throw new ProviderError("INVALID_INPUT", "`fullName` must be text up to 300 characters");
    }
    fullName = patch.fullName.trim();
  }

  let isCompany: boolean | undefined;
  if (patch.isCompany !== undefined && patch.isCompany !== null) {
    if (typeof patch.isCompany !== "boolean") {
      throw new ProviderError("INVALID_INPUT", "`isCompany` must be a boolean");
    }
    isCompany = patch.isCompany;
  }

  let normalizePhones = false;
  if (patch.normalizePhones !== undefined && patch.normalizePhones !== null) {
    if (typeof patch.normalizePhones !== "boolean") {
      throw new ProviderError("INVALID_INPUT", "`normalizePhones` must be a boolean");
    }
    normalizePhones = patch.normalizePhones;
  }

  let phoneRegion: string | undefined;
  if (patch.phoneRegion !== undefined && patch.phoneRegion !== null) {
    if (typeof patch.phoneRegion !== "string" || patch.phoneRegion.trim().length !== 2) {
      throw new ProviderError(
        "INVALID_INPUT",
        "`phoneRegion` must be an ISO 3166-1 alpha-2 code",
      );
    }
    phoneRegion = patch.phoneRegion.trim().toUpperCase();
  }

  let photo: Uint8Array | null | undefined;
  if (patch.photo !== undefined && patch.photo !== null) {
    if (patch.photo.op === "remove") {
      photo = null;
    } else if (patch.photo.op === "set") {
      const payload = patch.photo.payload;
      if (payload.kind === "inline") {
        photo = base64ToBytes(payload.dataBase64);
      } else if (payload.kind === "stream") {
        if (!readStream) {
          throw new ProviderError("INVALID_INPUT", "Photo binary stream not provided");
        }
        photo = await readStream();
      } else {
        throw new ProviderError("INVALID_INPUT", "Invalid photo payload");
      }
      if (photo.byteLength === 0) {
        throw new ProviderError("INVALID_INPUT", "Photo payload must not be empty");
      }
    } else {
      throw new ProviderError("INVALID_INPUT", "Invalid photo patch operation");
    }
  }

  return {
    fullName,
    firstName: parseOptText(patch.firstName, "firstName", 200),
    lastName: parseOptText(patch.lastName, "lastName", 200),
    middleName: parseOptText(patch.middleName, "middleName", 200),
    prefix: parseOptText(patch.prefix, "prefix", 64),
    suffix: parseOptText(patch.suffix, "suffix", 64),
    nickname: parseOptText(patch.nickname, "nickname", 200),
    organization: parseOptText(patch.organization, "organization", 300),
    department: parseOptText(patch.department, "department", 300),
    maidenName: parseOptText(patch.maidenName, "maidenName", 200),
    title: parseOptText(patch.title, "title", 200),
    birthday: parseOptText(patch.birthday, "birthday", 32),
    notes: parseOptText(patch.notes, "notes", 4000),
    phoneticFirstName: parseOptText(patch.phoneticFirstName, "phoneticFirstName", 200),
    phoneticMiddleName: parseOptText(patch.phoneticMiddleName, "phoneticMiddleName", 200),
    phoneticLastName: parseOptText(patch.phoneticLastName, "phoneticLastName", 200),
    phoneticOrganization: parseOptText(patch.phoneticOrganization, "phoneticOrganization", 300),
    emails: parseTypedList(patch.emails, "emails"),
    phones: parseTypedList(patch.phones, "phones"),
    urls: parseTypedList(patch.urls, "urls"),
    addresses: parseAddresses(patch.addresses),
    relatedNames: parseRelatedNames(patch.relatedNames),
    dates: parseDates(patch.dates),
    socialProfiles: parseSocialProfiles(patch.socialProfiles),
    instantMessages: parseInstantMessages(patch.instantMessages),
    isCompany,
    photo,
    normalizePhones,
    phoneRegion,
  };
}

/**
 * Serializes `ContactView` to a JSON map matching Rust `vcard::ContactView`'s exact
 * `skip_serializing_if` rules (empty arrays and undefined optional fields are omitted).
 */
export function contactViewToJsonMap(view: ContactView): Record<string, JsonValue> {
  const out: Record<string, JsonValue> = {
    uid: view.uid,
    fullName: view.fullName,
  };
  if (view.firstName !== undefined) out.firstName = view.firstName;
  if (view.lastName !== undefined) out.lastName = view.lastName;
  if (view.middleName !== undefined) out.middleName = view.middleName;
  if (view.prefix !== undefined) out.prefix = view.prefix;
  if (view.suffix !== undefined) out.suffix = view.suffix;
  if (view.nickname !== undefined) out.nickname = view.nickname;
  if (view.maidenName !== undefined) out.maidenName = view.maidenName;
  if (view.organization !== undefined) out.organization = view.organization;
  if (view.department !== undefined) out.department = view.department;
  if (view.title !== undefined) out.title = view.title;
  if (view.birthday !== undefined) out.birthday = view.birthday;
  if (view.emails.length > 0) out.emails = view.emails as unknown as JsonValue;
  if (view.phones.length > 0) out.phones = view.phones as unknown as JsonValue;
  if (view.addresses.length > 0) out.addresses = view.addresses as unknown as JsonValue;
  if (view.urls.length > 0) out.urls = view.urls as unknown as JsonValue;
  if (view.relatedNames.length > 0) out.relatedNames = view.relatedNames as unknown as JsonValue;
  if (view.dates.length > 0) out.dates = view.dates as unknown as JsonValue;
  if (view.socialProfiles.length > 0) {
    out.socialProfiles = view.socialProfiles as unknown as JsonValue;
  }
  if (view.instantMessages.length > 0) {
    out.instantMessages = view.instantMessages as unknown as JsonValue;
  }
  if (view.phoneticFirstName !== undefined) out.phoneticFirstName = view.phoneticFirstName;
  if (view.phoneticMiddleName !== undefined) out.phoneticMiddleName = view.phoneticMiddleName;
  if (view.phoneticLastName !== undefined) out.phoneticLastName = view.phoneticLastName;
  if (view.phoneticOrganization !== undefined) {
    out.phoneticOrganization = view.phoneticOrganization;
  }
  if (view.notes !== undefined) out.notes = view.notes;
  out.isCompany = view.isCompany;
  out.hasPhoto = view.hasPhoto;
  return out;
}

export class VCard {
  lines: VCardLine[];

  constructor(lines: VCardLine[]) {
    this.lines = lines;
  }

  static parse(raw: string): VCard {
    const unfolded = unfold(raw);
    let inside = false;
    const lines: VCardLine[] = [];
    for (const text of unfolded) {
      const parsed = parseLine(text);
      if (!parsed) continue;
      if (parsed.name === "BEGIN" && parsed.value.trim().toUpperCase() === "VCARD") {
        inside = true;
        lines.push(parsed);
        continue;
      }
      if (!inside) continue;
      const isEnd = parsed.name === "END" && parsed.value.trim().toUpperCase() === "VCARD";
      lines.push(parsed);
      if (isEnd) break;
    }
    if (
      lines.length < 2 ||
      lines[0].name !== "BEGIN" ||
      lines[lines.length - 1].name !== "END"
    ) {
      throw new ProviderError("UNAVAILABLE", "Malformed vCard data");
    }
    return new VCard(lines);
  }

  serialize(): string {
    return this.lines.map(serializeLine).join("");
  }

  rawFormat(): RawContactFormat {
    const ver = this.firstValue("VERSION")?.trim() ?? "";
    return ver.startsWith("4.") ? "vcard4" : "vcard3";
  }

  uid(): string | undefined {
    const v = this.firstValue("UID");
    return v !== undefined ? unescapeText(v.trim()) : undefined;
  }

  isGroup(): boolean {
    return this.lines.some(
      (l) =>
        l.name === "X-ADDRESSBOOKSERVER-KIND" &&
        l.value.trim().toLowerCase() === "group",
    );
  }

  isCompany(): boolean {
    return this.lines.some(
      (l) => l.name === "X-ABSHOWAS" && l.value.trim().toUpperCase() === "COMPANY",
    );
  }

  private firstValue(name: string): string | undefined {
    const found = this.lines.find((l) => l.name === name);
    return found ? decodeLineValue(found) : undefined;
  }

  private textValue(name: string): string | undefined {
    const v = this.firstValue(name);
    return v !== undefined ? nonEmptyOpt(unescapeText(v)) : undefined;
  }

  private companyName(): string | undefined {
    const org = this.firstValue("ORG");
    if (!org) return undefined;
    return splitStructured(org).map((p) => p.trim()).find(Boolean);
  }

  private groupLabels(): Map<string, string> {
    const map = new Map<string, string>();
    for (const line of this.lines) {
      if (line.name === "X-ABLABEL" && line.group) {
        const cleaned = stripAppleLabelSentinel(decodeLineValue(line));
        if (cleaned) map.set(line.group.toLowerCase(), cleaned);
      }
    }
    return map;
  }

  toGroupView(): GroupView | null {
    if (!this.isGroup()) return null;
    const uid = this.uid() ?? "";
    const name = unescapeText((this.firstValue("FN") ?? "").trim());
    const memberUids: string[] = [];
    for (const line of this.lines) {
      if (line.name === "X-ADDRESSBOOKSERVER-MEMBER") {
        const raw = line.value.trim();
        const member = raw.replace(/^urn:uuid:/i, "").trim();
        if (member && !memberUids.includes(member)) memberUids.push(member);
      }
    }
    return { uid, name, memberUids };
  }

  toContactView(): ContactView {
    const labels = this.groupLabels();
    const labelFor = (line: VCardLine): string | undefined =>
      line.group ? labels.get(line.group.toLowerCase()) : undefined;

    const nRaw = this.firstValue("N");
    const nParts = nRaw !== undefined ? splitStructured(nRaw) : [];
    const lastName = nonEmptyOpt(nParts[0]);
    const firstName = nonEmptyOpt(nParts[1]);
    const middleName = nonEmptyOpt(nParts[2]);
    const prefix = nonEmptyOpt(nParts[3]);
    const suffix = nonEmptyOpt(nParts[4]);

    const fnRaw = this.firstValue("FN");
    const fnUnescaped = fnRaw !== undefined ? unescapeText(fnRaw.trim()) : "";
    const fullName = fnUnescaped || [firstName, lastName].filter(Boolean).join(" ");

    const orgRaw = this.firstValue("ORG");
    const orgParts = orgRaw !== undefined ? splitStructured(orgRaw) : [];
    const organization = nonEmptyOpt(orgParts[0]);
    const department = nonEmptyOpt(orgParts[1]);

    const emails: ContactTypedEntry[] = [];
    const phones: ContactTypedEntry[] = [];
    const addresses: ContactPostalAddress[] = [];
    const urls: ContactTypedEntry[] = [];
    const relatedNames: ContactRelatedName[] = [];
    const dates: ContactDateEntry[] = [];
    const socialProfiles: ContactSocialProfile[] = [];
    const instantMessages: ContactInstantMessage[] = [];

    for (const line of this.lines) {
      switch (line.name) {
        case "EMAIL": {
          const val = unescapeText(decodeLineValue(line).trim());
          if (val) {
            const types = lineTypes(line);
            const label = viewLabel("EMAIL", labelFor(line), types);
            const entry: ContactTypedEntry = { value: val };
            if (types.length > 0) entry.types = types;
            if (label !== undefined) entry.label = label;
            emails.push(entry);
          }
          break;
        }
        case "TEL": {
          const val = unescapeText(decodeLineValue(line).trim());
          if (val) {
            const types = lineTypes(line);
            const label = viewLabel("TEL", labelFor(line), types);
            const entry: ContactTypedEntry = { value: val };
            if (types.length > 0) entry.types = types;
            if (label !== undefined) entry.label = label;
            phones.push(entry);
          }
          break;
        }
        case "URL": {
          const val = unescapeText(decodeLineValue(line).trim());
          if (val) {
            const types = lineTypes(line);
            const label = viewLabel("URL", labelFor(line), types);
            const entry: ContactTypedEntry = { value: val };
            if (types.length > 0) entry.types = types;
            if (label !== undefined) entry.label = label;
            urls.push(entry);
          }
          break;
        }
        case "X-ABRELATEDNAMES": {
          const name = unescapeText(decodeLineValue(line).trim());
          if (name) {
            const label = labelFor(line);
            relatedNames.push(label !== undefined ? { name, label } : { name });
          }
          break;
        }
        case "X-ABDATE": {
          const d = readDate(line);
          if (d) {
            const label = viewLabel("X-ABDATE", labelFor(line), []);
            dates.push(label !== undefined ? { date: d, label } : { date: d });
          }
          break;
        }
        case "X-SOCIALPROFILE": {
          const value = unescapeText(decodeLineValue(line).trim());
          const appleUser = value.startsWith("x-apple:") ? value.slice(8) : undefined;
          const username = paramFirst(line, "X-USER") ?? appleUser;
          if (username) {
            const sp: ContactSocialProfile = {
              service: paramFirst(line, "TYPE") ?? "",
              username,
            };
            if (appleUser === undefined && value) sp.url = value;
            socialProfiles.push(sp);
          }
          break;
        }
        case "IMPP": {
          const value = unescapeText(decodeLineValue(line).trim());
          const colonIdx = value.indexOf(":");
          const username = colonIdx >= 0 ? value.slice(colonIdx + 1) : value;
          if (username) {
            const types = lineTypes(line);
            const label = viewLabel("IMPP", labelFor(line), types);
            const im: ContactInstantMessage = {
              service: paramFirst(line, "X-SERVICE-TYPE") ?? "",
              username,
            };
            if (label !== undefined) im.label = label;
            instantMessages.push(im);
          }
          break;
        }
        case "ADR": {
          const p = splitStructured(decodeLineValue(line));
          const types = lineTypes(line);
          const label = viewLabel("ADR", labelFor(line), types);
          const addr: ContactPostalAddress = {};
          const poBox = (p[0] ?? "").trim();
          const extended = (p[1] ?? "").trim();
          const street = (p[2] ?? "").trim();
          const city = (p[3] ?? "").trim();
          const region = (p[4] ?? "").trim();
          const postalCode = (p[5] ?? "").trim();
          const country = (p[6] ?? "").trim();
          if (poBox) addr.poBox = poBox;
          if (extended) addr.extended = extended;
          if (street) addr.street = street;
          if (city) addr.city = city;
          if (region) addr.region = region;
          if (postalCode) addr.postalCode = postalCode;
          if (country) addr.country = country;
          if (types.length > 0) addr.types = types;
          if (label !== undefined) addr.label = label;
          addresses.push(addr);
          break;
        }
      }
    }

    const bdayLine = this.lines.find((l) => l.name === "BDAY");
    const view: ContactView = {
      uid: this.uid() ?? "",
      fullName,
      emails,
      phones,
      addresses,
      urls,
      relatedNames,
      dates,
      socialProfiles,
      instantMessages,
      isCompany: this.isCompany(),
      hasPhoto: this.lines.some((l) => l.name === "PHOTO"),
    };
    if (firstName !== undefined) view.firstName = firstName;
    if (lastName !== undefined) view.lastName = lastName;
    if (middleName !== undefined) view.middleName = middleName;
    if (prefix !== undefined) view.prefix = prefix;
    if (suffix !== undefined) view.suffix = suffix;
    const nickname = this.textValue("NICKNAME");
    if (nickname !== undefined) view.nickname = nickname;
    const maidenName = this.textValue("X-MAIDENNAME");
    if (maidenName !== undefined) view.maidenName = maidenName;
    if (organization !== undefined) view.organization = organization;
    if (department !== undefined) view.department = department;
    const title = this.textValue("TITLE");
    if (title !== undefined) view.title = title;
    const bday = bdayLine ? readDate(bdayLine) : undefined;
    if (bday !== undefined) view.birthday = bday;
    const pf = this.textValue("X-PHONETIC-FIRST-NAME");
    if (pf !== undefined) view.phoneticFirstName = pf;
    const pm = this.textValue("X-PHONETIC-MIDDLE-NAME");
    if (pm !== undefined) view.phoneticMiddleName = pm;
    const pl = this.textValue("X-PHONETIC-LAST-NAME");
    if (pl !== undefined) view.phoneticLastName = pl;
    const po = this.textValue("X-PHONETIC-ORG");
    if (po !== undefined) view.phoneticOrganization = po;
    const notes = this.textValue("NOTE");
    if (notes !== undefined) view.notes = notes;
    return view;
  }

  static buildNew(uid: string, fields: ContactFields): VCard {
    rejectSingleLineInjection(uid, "uid");
    const card = new VCard([
      plainLine("BEGIN", "VCARD"),
      plainLine("VERSION", "3.0"),
      plainLine("PRODID", "-//Memore//iCloud Contacts//EN"),
      plainLine("UID", uid),
      plainLine("END", "VCARD"),
    ]);
    card.applyPatch(fields, true);
    return card;
  }

  static buildGroup(uid: string, name: string): VCard {
    rejectSingleLineInjection(uid, "uid");
    const valid = validateGroupName(name);
    const escaped = escapeText(valid);
    return new VCard([
      plainLine("BEGIN", "VCARD"),
      plainLine("VERSION", "3.0"),
      plainLine("PRODID", "-//Memore//iCloud Contacts//EN"),
      plainLine("UID", uid),
      plainLine("N", `${escaped};;;;`),
      plainLine("FN", escaped),
      plainLine("X-ADDRESSBOOKSERVER-KIND", "group"),
      plainLine("REV", revNow()),
      plainLine("END", "VCARD"),
    ]);
  }

  renameGroup(name: string): boolean {
    if (!this.isGroup()) {
      throw new ProviderError("INVALID_INPUT", "Target vCard is not a contact group");
    }
    const valid = validateGroupName(name);
    const current = unescapeText((this.firstValue("FN") ?? "").trim());
    if (current === valid) return false;
    const escaped = escapeText(valid);
    this.setSingleLine("N", `${escaped};;;;`);
    this.setSingleLine("FN", escaped);
    this.setSingleLine("REV", revNow());
    return true;
  }

  addGroupMember(memberUid: string): boolean {
    if (!this.isGroup()) {
      throw new ProviderError("INVALID_INPUT", "Target vCard is not a contact group");
    }
    rejectSingleLineInjection(memberUid, "memberUid");
    const trimmed = memberUid.trim().replace(/^urn:uuid:/i, "").trim();
    if (!trimmed) throw new ProviderError("INVALID_INPUT", "Member UID must not be empty");
    const exists = this.lines.some(
      (l) =>
        l.name === "X-ADDRESSBOOKSERVER-MEMBER" &&
        l.value.trim().replace(/^urn:uuid:/i, "").trim().toLowerCase() === trimmed.toLowerCase(),
    );
    if (exists) return false;
    this.insertBeforeEnd(plainLine("X-ADDRESSBOOKSERVER-MEMBER", `urn:uuid:${trimmed}`));
    this.setSingleLine("REV", revNow());
    return true;
  }

  removeGroupMember(memberUid: string): boolean {
    if (!this.isGroup()) {
      throw new ProviderError("INVALID_INPUT", "Target vCard is not a contact group");
    }
    rejectSingleLineInjection(memberUid, "memberUid");
    const trimmed = memberUid.trim().replace(/^urn:uuid:/i, "").trim();
    const before = this.lines.length;
    this.lines = this.lines.filter(
      (l) =>
        !(
          l.name === "X-ADDRESSBOOKSERVER-MEMBER" &&
          l.value.trim().replace(/^urn:uuid:/i, "").trim().toLowerCase() === trimmed.toLowerCase()
        ),
    );
    const removed = this.lines.length < before;
    if (removed) this.setSingleLine("REV", revNow());
    return removed;
  }

  normalizePhoneNumbers(region?: string): ContactPhoneWarning[] {
    const regionCode = region !== undefined ? parsePhoneRegion(region) : undefined;
    const warnings: ContactPhoneWarning[] = [];
    let changed = false;
    for (const line of this.lines) {
      if (line.name !== "TEL") continue;
      const raw = unescapeText(decodeLineValue(line).trim());
      if (!raw) continue;
      const bare = raw.replace(/^tel:/i, "").trim();
      const candidate = bare.startsWith("00") ? `+${bare.slice(2)}` : bare;
      let parsed;
      if (candidate.startsWith("+")) {
        parsed = parsePhoneNumberFromString(candidate);
      } else if (regionCode) {
        parsed = parsePhoneNumberFromString(candidate, regionCode);
      } else {
        warnings.push({ value: raw, reason: "needs_region" });
        continue;
      }
      if (parsed && parsed.isValid()) {
        const formatted = parsed.formatInternational();
        if (formatted !== raw) {
          line.value = formatted;
          line.params = line.params.filter(([k]) => k !== "ENCODING" && k !== "CHARSET");
          for (const p of line.params) {
            if (p[0] === "TYPE") {
              p[1] = p[1].filter((v) => v.toUpperCase() !== "QUOTED-PRINTABLE");
            }
          }
          line.params = line.params.filter(([k, vals]) => k !== "TYPE" || vals.length > 0);
          changed = true;
        }
      } else {
        warnings.push({ value: raw, reason: "invalid" });
      }
    }
    if (changed) this.setSingleLine("REV", revNow());
    return warnings;
  }

  applyPatch(fields: ContactFields, isNew: boolean): void {
    validateFields(fields);

    const nTouched = isNew ||
      fields.firstName !== undefined ||
      fields.lastName !== undefined ||
      fields.middleName !== undefined ||
      fields.prefix !== undefined ||
      fields.suffix !== undefined;

    const existingN = this.firstValue("N");
    const nParts = existingN !== undefined ? splitStructured(existingN) : [];
    let family = nParts[0] ?? "";
    let given = nParts[1] ?? "";
    let additional = nParts[2] ?? "";
    let prefix = nParts[3] ?? "";
    let suffix = nParts[4] ?? "";
    const nBefore = [family, given, additional, prefix, suffix];
    const orgBefore = this.companyName();
    const companyBefore = this.isCompany();

    if (fields.lastName !== undefined) family = fields.lastName ?? "";
    if (fields.firstName !== undefined) given = fields.firstName ?? "";
    if (fields.middleName !== undefined) additional = fields.middleName ?? "";
    if (fields.prefix !== undefined) prefix = fields.prefix ?? "";
    if (fields.suffix !== undefined) suffix = fields.suffix ?? "";

    if (nTouched) {
      const nVal = [family, given, additional, prefix, suffix].map(escapeText).join(";");
      this.setSingleLine("N", nVal);
    }

    if (fields.organization !== undefined || fields.department !== undefined) {
      const orgRaw = this.firstValue("ORG");
      const parts = orgRaw !== undefined ? splitStructured(orgRaw) : [];
      while (parts.length < 2) parts.push("");
      if (fields.organization !== undefined) parts[0] = fields.organization ?? "";
      if (fields.department !== undefined) parts[1] = fields.department ?? "";
      while (parts.length > 0 && !parts[parts.length - 1].trim()) parts.pop();
      this.setSingleLine(
        "ORG",
        parts.length > 0 ? parts.map((p) => escapeText(p.trim())).join(";") : null,
      );
    }

    if (fields.maidenName !== undefined) {
      this.setSingleLine(
        "X-MAIDENNAME",
        fields.maidenName !== null ? escapeText(fields.maidenName) : null,
      );
    }
    if (fields.isCompany !== undefined) {
      this.setSingleLine("X-ABSHOWAS", fields.isCompany ? "COMPANY" : null);
    }

    if (fields.fullName !== undefined) {
      this.setSingleLine("FN", escapeText(fields.fullName));
    } else {
      const nAfter = [family, given, additional, prefix, suffix];
      const orgAfter = this.companyName();
      const companyAfter = this.isCompany();
      const nChanged = nAfter.some((v, i) => v !== nBefore[i]);
      const recompute = isNew ||
        nChanged ||
        (orgAfter !== orgBefore && (companyBefore || companyAfter)) ||
        companyAfter !== companyBefore;
      if (recompute) {
        const person = [prefix, given, additional, family, suffix]
          .map((s) => s.trim())
          .filter(Boolean)
          .join(" ");
        let derived = "";
        if (companyAfter) derived = orgAfter || person;
        else if (!person) derived = orgAfter ?? "";
        else derived = person;

        if (derived) {
          this.setSingleLine("FN", escapeText(derived));
        } else if (isNew) {
          throw new ProviderError(
            "INVALID_INPUT",
            "Provide `fullName`, `firstName`/`lastName`, or `organization`",
          );
        }
      }
    }

    if (fields.nickname !== undefined) {
      this.setSingleLine(
        "NICKNAME",
        fields.nickname !== null ? escapeText(fields.nickname) : null,
      );
    }
    for (
      const [val, prop] of [
        [fields.phoneticFirstName, "X-PHONETIC-FIRST-NAME"],
        [fields.phoneticMiddleName, "X-PHONETIC-MIDDLE-NAME"],
        [fields.phoneticLastName, "X-PHONETIC-LAST-NAME"],
        [fields.phoneticOrganization, "X-PHONETIC-ORG"],
      ] as const
    ) {
      if (val !== undefined) {
        this.setSingleLine(prop, val !== null ? escapeText(val) : null);
      }
    }
    if (fields.title !== undefined) {
      this.setSingleLine("TITLE", fields.title !== null ? escapeText(fields.title) : null);
    }
    if (fields.birthday !== undefined) {
      this.lines = this.lines.filter((l) => !(l.name === "BDAY" && l.group === null));
      if (fields.birthday !== null) this.insertBeforeEnd(dateLine(null, "BDAY", fields.birthday));
    }
    if (fields.notes !== undefined) {
      this.setSingleLine("NOTE", fields.notes !== null ? escapeText(fields.notes) : null);
    }

    if (fields.emails !== undefined) this.replaceTypedEntries("EMAIL", fields.emails, true);
    if (fields.phones !== undefined) this.replaceTypedEntries("TEL", fields.phones, false);
    if (fields.urls !== undefined) this.replaceTypedEntries("URL", fields.urls, false);
    if (fields.addresses !== undefined) this.replaceAddresses(fields.addresses);
    if (fields.relatedNames !== undefined) this.replaceRelatedNames(fields.relatedNames);
    if (fields.dates !== undefined) this.replaceDates(fields.dates);
    if (fields.socialProfiles !== undefined) this.replaceSocialProfiles(fields.socialProfiles);
    if (fields.instantMessages !== undefined) this.replaceInstantMessages(fields.instantMessages);

    if (fields.photo !== undefined) {
      this.removePropertyAndOrphanLabels("PHOTO");
      if (fields.photo !== null) {
        this.insertBeforeEnd({
          group: null,
          name: "PHOTO",
          params: [
            ["ENCODING", ["b"]],
            ["TYPE", ["JPEG"]],
          ],
          value: bytesToBase64(fields.photo),
        });
      }
    }

    this.setSingleLine("REV", revNow());
  }

  private setSingleLine(name: string, value: string | null): void {
    if (value !== null) {
      const existing = this.lines.find((l) => l.name === name && l.group === null);
      if (existing) {
        existing.value = value;
        return;
      }
      this.insertBeforeEnd(plainLine(name, value));
    } else {
      this.lines = this.lines.filter((l) => !(l.name === name && l.group === null));
    }
  }

  private insertBeforeEnd(line: VCardLine): void {
    for (let i = this.lines.length - 1; i >= 0; i--) {
      if (this.lines[i].name === "END") {
        this.lines.splice(i, 0, line);
        return;
      }
    }
    this.lines.push(line);
  }

  private removePropertyAndOrphanLabels(propName: string): void {
    const removedGroups = new Set<string>();
    this.lines = this.lines.filter((l) => {
      if (l.name === propName) {
        if (l.group) removedGroups.add(l.group.toLowerCase());
        return false;
      }
      return true;
    });
    if (removedGroups.size > 0) {
      const stillUsed = new Set<string>();
      for (const l of this.lines) {
        if (l.name !== "X-ABLABEL" && l.group) stillUsed.add(l.group.toLowerCase());
      }
      this.lines = this.lines.filter((l) => {
        if (l.name === "X-ABLABEL" && l.group) {
          const gl = l.group.toLowerCase();
          if (removedGroups.has(gl) && !stillUsed.has(gl)) return false;
        }
        return true;
      });
    }
  }

  private nextItemGroupIndex(): number {
    let maxIdx = 0;
    for (const l of this.lines) {
      if (l.group) {
        const m = /^item(\d+)$/i.exec(l.group);
        if (m) maxIdx = Math.max(maxIdx, Number(m[1]));
      }
    }
    return maxIdx + 1;
  }

  private pushLabeled(line: VCardLine, label: string | null, nextGroup: { n: number }): void {
    if (label === null) {
      this.insertBeforeEnd(line);
      return;
    }
    const group = `item${nextGroup.n++}`;
    line.group = group;
    this.insertBeforeEnd(line);
    this.insertBeforeEnd({ group, name: "X-ABLABEL", params: [], value: label });
  }

  private replaceTypedEntries(
    propName: string,
    entries: ContactTypedEntry[],
    defaultInternet: boolean,
  ): void {
    this.removePropertyAndOrphanLabels(propName);
    const nextGroup = { n: this.nextItemGroupIndex() };
    for (const entry of entries) {
      const [types, label] = writtenLabel(propName, entry.types ?? [], entry.label, defaultInternet);
      const line: VCardLine = {
        group: null,
        name: propName,
        params: typeParams(types),
        value: entry.value.trim(),
      };
      this.pushLabeled(line, label, nextGroup);
    }
  }

  private replaceDates(dates: ContactDateEntry[]): void {
    this.removePropertyAndOrphanLabels("X-ABDATE");
    const nextGroup = { n: this.nextItemGroupIndex() };
    for (const d of dates) {
      const [, lbl] = writtenLabel("X-ABDATE", [], d.label, false);
      const label = lbl ?? "_$!<Other>!$_";
      this.pushLabeled(dateLine(null, "X-ABDATE", d.date.trim()), label, nextGroup);
    }
  }

  private replaceSocialProfiles(profiles: ContactSocialProfile[]): void {
    this.removePropertyAndOrphanLabels("X-SOCIALPROFILE");
    for (const p of profiles) {
      const service = (p.service ?? "").trim().toLowerCase();
      const username = p.username.trim();
      const url = p.url?.trim() || socialProfileUrl(service, username);
      const params: Array<[string, string[]]> = [];
      if (service) params.push(["TYPE", [service]]);
      params.push(["X-USER", [username]]);
      this.insertBeforeEnd({ group: null, name: "X-SOCIALPROFILE", params, value: url });
    }
  }

  private replaceInstantMessages(ims: ContactInstantMessage[]): void {
    this.removePropertyAndOrphanLabels("IMPP");
    const nextGroup = { n: this.nextItemGroupIndex() };
    for (const im of ims) {
      const service = im.service.trim();
      const [types, label] = writtenLabel("IMPP", [], im.label, false);
      const params: Array<[string, string[]]> = [
        ["X-SERVICE-TYPE", [service]],
        ...typeParams(types),
      ];
      const line: VCardLine = {
        group: null,
        name: "IMPP",
        params,
        value: `${imScheme(service)}:${im.username.trim()}`,
      };
      this.pushLabeled(line, label, nextGroup);
    }
  }

  private replaceRelatedNames(names: ContactRelatedName[]): void {
    this.removePropertyAndOrphanLabels("X-ABRELATEDNAMES");
    let idx = this.nextItemGroupIndex();
    for (const r of names) {
      const group = `item${idx++}`;
      this.insertBeforeEnd({
        group,
        name: "X-ABRELATEDNAMES",
        params: [],
        value: escapeText(r.name.trim()),
      });
      if (r.label?.trim()) {
        this.insertBeforeEnd({
          group,
          name: "X-ABLABEL",
          params: [],
          value: relatedLabelValue(r.label),
        });
      }
    }
  }

  private replaceAddresses(addresses: ContactPostalAddress[]): void {
    this.removePropertyAndOrphanLabels("ADR");
    const nextGroup = { n: this.nextItemGroupIndex() };
    for (const a of addresses) {
      const [types, label] = writtenLabel("ADR", a.types ?? [], a.label, false);
      const structured = [
        a.poBox ?? "",
        a.extended ?? "",
        a.street ?? "",
        a.city ?? "",
        a.region ?? "",
        a.postalCode ?? "",
        a.country ?? "",
      ]
        .map((s) => escapeText(s.trim()))
        .join(";");
      const line: VCardLine = {
        group: null,
        name: "ADR",
        params: typeParams(types),
        value: structured,
      };
      this.pushLabeled(line, label, nextGroup);
    }
  }
}
