// Zero-dependency RFC 5545 iCalendar parser, Intl-backed timezone engine,
// client-side RRULE recurrence expander, builder, and series/occurrence/following patcher.

import { ModuleError } from '@memore/module';
import type { Calendar1Attendee } from '@memore/module/contracts/calendar@1';
import { textEncoder } from './encoding.js';

export interface LocalDate {
  readonly year: number;
  readonly month: number; // 1..12
  readonly day: number; // 1..31
}

export interface LocalDateTime extends LocalDate {
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

export type EventTime =
  | { readonly kind: 'date'; readonly date: LocalDate }
  | { readonly kind: 'utc'; readonly utcMs: number }
  | { readonly kind: 'zoned'; readonly local: LocalDateTime; readonly tz: string }
  | { readonly kind: 'floating'; readonly local: LocalDateTime };

export type DisplayZone =
  | { readonly kind: 'tz'; readonly tz: string }
  | { readonly kind: 'offset'; readonly offsetSec: number };

export interface ExpandedEvent {
  readonly uid: string;
  readonly title: string;
  readonly start: string;
  readonly end: string;
  readonly allDay: boolean;
  readonly timeZone: string | null;
  readonly location: string | null;
  readonly description: string | null;
  readonly url: string | null;
  readonly rrule: string | null;
  readonly status: 'confirmed' | 'tentative' | 'cancelled' | null;
  readonly availability: 'busy' | 'free' | null;
  readonly attendees: readonly Calendar1Attendee[];
  readonly recurrenceHandle: string | null;
  readonly sortStartUtcMs: number;
}

export interface EventFields {
  title?: string;
  start?: EventTime;
  end?: EventTime;
  location?: string | null;
  description?: string | null;
  url?: string | null;
  alarms?: readonly number[];
  rrule?: string | null;
  availability?: 'busy' | 'free';
  attendees?: readonly string[];
  inheritTz?: boolean;
}

interface IcalProp {
  name: string;
  params: Record<string, string[]>;
  value: string;
}

interface IcalComp {
  name: string;
  props: IcalProp[];
  children: IcalComp[];
}

/* ---- Helpers ---- */

const pad2 = (n: number) => String(n).padStart(2, '0');
const pad4 = (n: number) => String(n).padStart(4, '0');

function isControlCode(c: number): boolean {
  return (c >= 0x00 && c <= 0x1f) || c === 0x7f;
}

function sanitizeText(s: string): string {
  const norm = s.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  let out = '';
  for (let i = 0; i < norm.length; i++) {
    const c = norm.charCodeAt(i);
    if (isControlCode(c) && c !== 0x09 && c !== 0x0a) continue;
    out += norm[i];
  }
  return out;
}

function escapeIcalText(s: string): string {
  return sanitizeText(s)
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\n/g, '\\n');
}

function unescapeIcalText(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && i + 1 < s.length) {
      const n = s[++i]!;
      if (n === 'n' || n === 'N') out += '\n';
      else if (n === '\\' || n === ';' || n === ',') out += n;
      else out += `\\${n}`;
    } else {
      out += s[i]!;
    }
  }
  return out;
}

export function formatDateIso(d: LocalDate): string {
  return `${pad4(d.year)}-${pad2(d.month)}-${pad2(d.day)}`;
}

function formatDateBasic(d: LocalDate): string {
  return `${pad4(d.year)}${pad2(d.month)}${pad2(d.day)}`;
}

function formatLocalIso(l: LocalDateTime): string {
  return `${pad4(l.year)}-${pad2(l.month)}-${pad2(l.day)}T${pad2(l.hour)}:${pad2(l.minute)}:${pad2(l.second)}`;
}

function formatLocalBasic(l: LocalDateTime): string {
  return `${pad4(l.year)}${pad2(l.month)}${pad2(l.day)}T${pad2(l.hour)}${pad2(l.minute)}${pad2(l.second)}`;
}

function formatOffset(offsetSec: number): string {
  const sign = offsetSec >= 0 ? '+' : '-';
  const abs = Math.abs(offsetSec);
  return `${sign}${pad2(Math.floor(abs / 3600))}:${pad2(Math.floor((abs % 3600) / 60))}`;
}

export function formatUtcIso(utcMs: number): string {
  const d = new Date(utcMs);
  return `${pad4(d.getUTCFullYear())}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}T${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}Z`;
}

function formatUtcBasic(utcMs: number): string {
  const d = new Date(utcMs);
  return `${pad4(d.getUTCFullYear())}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}T${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}${pad2(d.getUTCSeconds())}Z`;
}

function addDaysToDate(d: LocalDate, days: number): LocalDate {
  const dt = new Date(Date.UTC(d.year, d.month - 1, d.day + days));
  return { year: dt.getUTCFullYear(), month: dt.getUTCMonth() + 1, day: dt.getUTCDate() };
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function dayOfWeek(d: LocalDate): number {
  return new Date(Date.UTC(d.year, d.month - 1, d.day)).getUTCDay(); // 0=Sun..6=Sat
}

function localToNaiveMs(l: LocalDateTime): number {
  return Date.UTC(l.year, l.month - 1, l.day, l.hour, l.minute, l.second);
}

function naiveMsToLocal(ms: number): LocalDateTime {
  const d = new Date(ms);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds(),
  };
}

function isValidYmd(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function isValidHms(h: number, mi: number, s: number): boolean {
  return h >= 0 && h <= 23 && mi >= 0 && mi <= 59 && s >= 0 && s <= 59;
}

/* ---- Intl Timezone Bridge ---- */

const WINDOWS_TZ_ALIASES: Record<string, string> = {
  'W. Europe Standard Time': 'Europe/Berlin',
  'Central European Standard Time': 'Europe/Berlin',
  'Central Europe Standard Time': 'Europe/Berlin',
  'Romance Standard Time': 'Europe/Paris',
  'GMT Standard Time': 'Europe/London',
  'FLE Standard Time': 'Europe/Helsinki',
  'GTB Standard Time': 'Europe/Bucharest',
  'Russian Standard Time': 'Europe/Moscow',
  'Turkey Standard Time': 'Europe/Istanbul',
  'Israel Standard Time': 'Asia/Jerusalem',
  'Arabian Standard Time': 'Asia/Dubai',
  'India Standard Time': 'Asia/Kolkata',
  'China Standard Time': 'Asia/Shanghai',
  'Singapore Standard Time': 'Asia/Singapore',
  'Tokyo Standard Time': 'Asia/Tokyo',
  'AUS Eastern Standard Time': 'Australia/Sydney',
  'Eastern Standard Time': 'America/New_York',
  'US Eastern Standard Time': 'America/New_York',
  'Central Standard Time': 'America/Chicago',
  'Mountain Standard Time': 'America/Denver',
  'Pacific Standard Time': 'America/Los_Angeles',
  UTC: 'UTC',
  GMT: 'UTC',
  'Etc/UTC': 'UTC',
  'Etc/GMT': 'UTC',
};

function isValidIanaTz(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function resolveTz(name: string): string | null {
  const trimmed = name.trim().replace(/^"+|"+$/g, '');
  if (!trimmed) return null;
  if (isValidIanaTz(trimmed)) return trimmed;
  if (trimmed.startsWith('/')) {
    const segs = trimmed.split('/').filter(Boolean);
    for (const take of [3, 2]) {
      if (segs.length >= take) {
        const cand = segs.slice(segs.length - take).join('/');
        if (isValidIanaTz(cand)) return cand;
      }
    }
  }
  const alias = WINDOWS_TZ_ALIASES[trimmed];
  return alias && isValidIanaTz(alias) ? alias : null;
}

function utcMsToLocalInTz(utcMs: number, ianaTz: string): LocalDateTime {
  const dtf = new Intl.DateTimeFormat('en-CA', {
    timeZone: ianaTz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  let year = 0,
    month = 0,
    day = 0,
    hour = 0,
    minute = 0,
    second = 0;
  for (const p of dtf.formatToParts(new Date(utcMs))) {
    if (p.type === 'year') year = Number(p.value);
    else if (p.type === 'month') month = Number(p.value);
    else if (p.type === 'day') day = Number(p.value);
    else if (p.type === 'hour') hour = Number(p.value) === 24 ? 0 : Number(p.value);
    else if (p.type === 'minute') minute = Number(p.value);
    else if (p.type === 'second') second = Number(p.value);
  }
  return { year, month, day, hour, minute, second };
}

function tzOffsetSecAtUtcMs(utcMs: number, ianaTz: string): number {
  const local = utcMsToLocalInTz(utcMs, ianaTz);
  return Math.round((localToNaiveMs(local) - utcMs) / 1000);
}

function localEq(a: LocalDateTime, b: LocalDateTime): boolean {
  return (
    a.year === b.year &&
    a.month === b.month &&
    a.day === b.day &&
    a.hour === b.hour &&
    a.minute === b.minute &&
    a.second === b.second
  );
}

export function localInTzToUtc(
  local: LocalDateTime,
  ianaTz: string,
): { utcMs: number; offsetSec: number; effectiveLocal: LocalDateTime } {
  const naiveMs = localToNaiveMs(local);
  const offBefore = tzOffsetSecAtUtcMs(naiveMs - 18 * 3600 * 1000, ianaTz);
  const offAfter = tzOffsetSecAtUtcMs(naiveMs + 18 * 3600 * 1000, ianaTz);
  const candidates: { utcMs: number; offsetSec: number }[] = [];
  const tried = new Set<number>();
  for (const off of [offBefore, offAfter]) {
    if (tried.has(off)) continue;
    tried.add(off);
    const u = naiveMs - off * 1000;
    if (localEq(utcMsToLocalInTz(u, ianaTz), local)) candidates.push({ utcMs: u, offsetSec: off });
  }
  if (candidates.length > 0) {
    candidates.sort((a, b) => a.utcMs - b.utcMs);
    return { ...candidates[0]!, effectiveLocal: local };
  }
  const shifted = naiveMsToLocal(naiveMs + 3600 * 1000);
  const shiftedNaive = localToNaiveMs(shifted);
  const offShifted = tzOffsetSecAtUtcMs(shiftedNaive - offAfter * 1000, ianaTz);
  return { utcMs: shiftedNaive - offShifted * 1000, offsetSec: offShifted, effectiveLocal: shifted };
}

/* ---- ISO & EventTime Parsing ---- */

const ISO_DT_RE =
  /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?([Zz]|([+-])(\d{2}):?(\d{2}))$/;
const NAIVE_DT_RE = /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2})(?::(\d{2}))?$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function parseIsoDatetime(raw: string): { utcMs: number; offsetSec: number; isZulu: boolean } | null {
  const m = ISO_DT_RE.exec(raw.trim());
  if (!m) return null;
  const [y, mo, d, h, mi, s] = [
    Number(m[1]),
    Number(m[2]),
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    m[6] ? Number(m[6]) : 0,
  ];
  if (!isValidYmd(y, mo, d) || !isValidHms(h, mi, s)) return null;
  const isZulu = m[7]!.toUpperCase() === 'Z';
  let offsetSec = 0;
  if (!isZulu) {
    const sign = m[8] === '-' ? -1 : 1;
    const [oh, om] = [Number(m[9]), Number(m[10])];
    if (oh > 23 || om > 59) return null;
    offsetSec = sign * (oh * 3600 + om * 60);
  }
  return { utcMs: Date.UTC(y, mo - 1, d, h, mi, s) - offsetSec * 1000, offsetSec, isZulu };
}

export function displayZoneFromTzName(name: string): DisplayZone {
  if (!isValidIanaTz(name)) throw new ModuleError('INVALID_INPUT', `Unknown IANA timeZone "${name}".`);
  return { kind: 'tz', tz: name };
}

export function displayZoneFromIsoOffset(raw: string): DisplayZone | undefined {
  const t = raw.trim();
  if (t.endsWith('Z') || t.endsWith('z')) return undefined;
  const p = parseIsoDatetime(t);
  return p ? { kind: 'offset', offsetSec: p.offsetSec } : undefined;
}

function displayZoneLocalToUtcMs(zone: DisplayZone, local: LocalDateTime): number {
  return zone.kind === 'tz' ? localInTzToUtc(local, zone.tz).utcMs : localToNaiveMs(local) - zone.offsetSec * 1000;
}

function displayZoneFormatUtc(zone: DisplayZone, utcMs: number): string {
  if (zone.kind === 'tz') {
    const local = utcMsToLocalInTz(utcMs, zone.tz);
    return `${formatLocalIso(local)}${formatOffset(tzOffsetSecAtUtcMs(utcMs, zone.tz))}`;
  }
  return `${formatLocalIso(naiveMsToLocal(utcMs + zone.offsetSec * 1000))}${formatOffset(zone.offsetSec)}`;
}

export function isAllDay(t: EventTime): boolean {
  return t.kind === 'date';
}

export function eventTimeToUtcMs(t: EventTime, zone?: DisplayZone): number {
  switch (t.kind) {
    case 'date': {
      const local: LocalDateTime = { ...t.date, hour: 0, minute: 0, second: 0 };
      return zone ? displayZoneLocalToUtcMs(zone, local) : localToNaiveMs(local);
    }
    case 'utc':
      return t.utcMs;
    case 'zoned': {
      const iana = resolveTz(t.tz);
      return iana ? localInTzToUtc(t.local, iana).utcMs : localToNaiveMs(t.local);
    }
    case 'floating':
      return zone ? displayZoneLocalToUtcMs(zone, t.local) : localToNaiveMs(t.local);
  }
}

export function formatEventTimeIso(t: EventTime, zone?: DisplayZone): string {
  switch (t.kind) {
    case 'date':
      return formatDateIso(t.date);
    case 'utc':
      return zone ? displayZoneFormatUtc(zone, t.utcMs) : formatUtcIso(t.utcMs);
    case 'zoned': {
      const iana = resolveTz(t.tz);
      if (iana) {
        const res = localInTzToUtc(t.local, iana);
        return `${formatLocalIso(res.effectiveLocal)}${formatOffset(res.offsetSec)}`;
      }
      return formatLocalIso(t.local);
    }
    case 'floating':
      return zone
        ? displayZoneFormatUtc(zone, displayZoneLocalToUtcMs(zone, t.local))
        : formatLocalIso(t.local);
  }
}

export function recurrenceKey(t: EventTime): string {
  return t.kind === 'date' ? formatDateBasic(t.date) : formatUtcBasic(eventTimeToUtcMs(t));
}

export function recurrenceHandleKey(t: EventTime): string {
  return t.kind === 'date' ? formatDateIso(t.date) : formatUtcIso(eventTimeToUtcMs(t));
}

export function addDurationMs(t: EventTime, durMs: number): EventTime {
  switch (t.kind) {
    case 'date':
      return { kind: 'date', date: addDaysToDate(t.date, Math.max(1, Math.trunc(durMs / 86_400_000))) };
    case 'utc':
      return { kind: 'utc', utcMs: t.utcMs + durMs };
    case 'zoned': {
      const iana = resolveTz(t.tz);
      if (iana) {
        const endUtc = localInTzToUtc(t.local, iana).utcMs + durMs;
        return { kind: 'zoned', local: utcMsToLocalInTz(endUtc, iana), tz: t.tz };
      }
      return { kind: 'zoned', local: naiveMsToLocal(localToNaiveMs(t.local) + durMs), tz: t.tz };
    }
    case 'floating':
      return { kind: 'floating', local: naiveMsToLocal(localToNaiveMs(t.local) + durMs) };
  }
}

export function matchTemplate(t: EventTime, template: EventTime): EventTime {
  switch (template.kind) {
    case 'date': {
      if (t.kind === 'date') return t;
      const d = new Date(eventTimeToUtcMs(t));
      return { kind: 'date', date: { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() } };
    }
    case 'utc':
      return { kind: 'utc', utcMs: eventTimeToUtcMs(t) };
    case 'zoned': {
      const iana = resolveTz(template.tz);
      return iana
        ? { kind: 'zoned', local: utcMsToLocalInTz(eventTimeToUtcMs(t), iana), tz: template.tz }
        : { kind: 'utc', utcMs: eventTimeToUtcMs(t) };
    }
    case 'floating':
      if (t.kind === 'floating') return t;
      if (t.kind === 'zoned') return { kind: 'floating', local: t.local };
      return { kind: 'floating', local: naiveMsToLocal(eventTimeToUtcMs(t)) };
  }
}

export function parseUserTime(value: string, allDay?: boolean, timeZone?: string): EventTime {
  const v = value.trim();
  if (!v) throw new ModuleError('INVALID_INPUT', 'Time value is required.');
  if (allDay === true || DATE_RE.test(v)) {
    const m = DATE_RE.exec(v.slice(0, 10));
    if (!m) throw new ModuleError('INVALID_INPUT', 'All-day date must be YYYY-MM-DD.');
    const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (!isValidYmd(year, month, day)) throw new ModuleError('INVALID_INPUT', 'Invalid calendar date.');
    return { kind: 'date', date: { year, month, day } };
  }
  if (timeZone !== undefined && !isValidIanaTz(timeZone)) {
    throw new ModuleError('INVALID_INPUT', `Unknown IANA timeZone "${timeZone}".`);
  }
  const iso = parseIsoDatetime(v);
  if (iso) {
    return timeZone
      ? { kind: 'zoned', local: utcMsToLocalInTz(iso.utcMs, timeZone), tz: timeZone }
      : { kind: 'utc', utcMs: iso.utcMs };
  }
  const nm = NAIVE_DT_RE.exec(v);
  if (!nm) {
    throw new ModuleError(
      'INVALID_INPUT',
      'Timestamp must be ISO 8601 with offset, local ISO with timeZone, or YYYY-MM-DD.',
    );
  }
  const [year, month, day, hour, minute, second] = [
    Number(nm[1]),
    Number(nm[2]),
    Number(nm[3]),
    Number(nm[4]),
    Number(nm[5]),
    nm[6] ? Number(nm[6]) : 0,
  ];
  if (!isValidYmd(year, month, day) || !isValidHms(hour, minute, second)) {
    throw new ModuleError('INVALID_INPUT', 'Invalid timestamp.');
  }
  if (!timeZone) {
    throw new ModuleError('INVALID_INPUT', 'Local datetime without offset requires timeZone.');
  }
  return { kind: 'zoned', local: { year, month, day, hour, minute, second }, tz: timeZone };
}

export function parseWindowBound(raw: string, isEnd: boolean, zone?: DisplayZone): number {
  const iso = parseIsoDatetime(raw);
  if (iso) return iso.utcMs;
  const dm = DATE_RE.exec(raw.trim());
  if (dm) {
    const [year, month, day] = [Number(dm[1]), Number(dm[2]), Number(dm[3])];
    if (isValidYmd(year, month, day)) {
      const local: LocalDateTime = isEnd
        ? { year, month, day, hour: 23, minute: 59, second: 59 }
        : { year, month, day, hour: 0, minute: 0, second: 0 };
      return zone ? displayZoneLocalToUtcMs(zone, local) : localToNaiveMs(local);
    }
  }
  throw new ModuleError('INVALID_INPUT', 'Date bounds must be ISO 8601.');
}

export function validateIcsUrl(raw: string): string {
  const t = raw.trim();
  if (!t || t.length > 2000 || /[\r\n\s]/.test(t)) {
    throw new ModuleError('INVALID_INPUT', 'Invalid event URL.');
  }
  try {
    const u = new URL(t);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      throw new ModuleError('INVALID_INPUT', 'Event URL must use http:// or https://.');
    }
    return u.href;
  } catch (err) {
    if (err instanceof ModuleError) throw err;
    throw new ModuleError('INVALID_INPUT', 'Invalid event URL.');
  }
}

/* ---- RRULE Normalization ---- */

const ALLOWED_RRULE_KEYS = new Set([
  'FREQ',
  'INTERVAL',
  'COUNT',
  'UNTIL',
  'BYDAY',
  'BYMONTHDAY',
  'BYMONTH',
  'WKST',
  'BYSETPOS',
]);
const ALLOWED_FREQS = new Set(['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY']);
const WEEKDAY_MAP: Record<string, number> = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

export function normalizeRrule(raw: string): string {
  let s = raw.trim();
  if (s.toUpperCase().startsWith('RRULE:')) s = s.slice(6).trim();
  if (!s || s.length > 500 || /[\r\n\s:"]/.test(s)) {
    throw new ModuleError('INVALID_INPUT', 'Invalid RRULE.');
  }
  const parts: string[] = [];
  const seen = new Set<string>();
  let freq = '';
  for (const seg of s.split(';')) {
    if (!seg) continue;
    const eq = seg.indexOf('=');
    if (eq <= 0 || eq === seg.length - 1) throw new ModuleError('INVALID_INPUT', 'Invalid RRULE segment.');
    const k = seg.slice(0, eq).toUpperCase();
    const v = seg.slice(eq + 1).toUpperCase();
    if (!ALLOWED_RRULE_KEYS.has(k) || seen.has(k)) {
      throw new ModuleError('INVALID_INPUT', `Unsupported or duplicate RRULE part "${k}".`);
    }
    seen.add(k);
    if (k === 'FREQ') {
      if (!ALLOWED_FREQS.has(v)) throw new ModuleError('INVALID_INPUT', `Unsupported RRULE FREQ "${v}".`);
      freq = v;
    } else if (k === 'INTERVAL' || k === 'COUNT') {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1 || n > 10000) {
        throw new ModuleError('INVALID_INPUT', `Invalid RRULE ${k}.`);
      }
    }
    parts.push(`${k}=${v}`);
  }
  if (!freq) throw new ModuleError('INVALID_INPUT', 'RRULE requires FREQ.');
  if (seen.has('COUNT') && seen.has('UNTIL')) {
    throw new ModuleError('INVALID_INPUT', 'RRULE cannot combine COUNT and UNTIL.');
  }
  return parts.join(';');
}

/* ---- RFC 5545 Parser & Serializer ---- */

function unfoldIcal(ics: string): string[] {
  const lines = ics.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const out: string[] = [];
  for (const line of lines) {
    if ((line.startsWith(' ') || line.startsWith('\t')) && out.length > 0) {
      out[out.length - 1] += line.slice(1);
    } else if (line.length > 0) {
      out.push(line);
    }
  }
  return out;
}

function foldIcalLine(line: string): string {
  if (textEncoder.encode(line).byteLength <= 75) return `${line}\r\n`;
  let out = '';
  let first = true;
  let chunk = '';
  let chunkBytes = 0;
  for (const ch of line) {
    const chBytes = textEncoder.encode(ch).byteLength;
    const limit = first ? 75 : 74;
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

function parseIcalProp(line: string): IcalProp | null {
  let inQuote = false;
  let colon = -1;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"') inQuote = !inQuote;
    else if (ch === ':' && !inQuote) {
      colon = i;
      break;
    }
  }
  if (colon <= 0) return null;
  const head = line.slice(0, colon);
  const value = line.slice(colon + 1);
  const segs: string[] = [];
  let start = 0;
  inQuote = false;
  for (let i = 0; i < head.length; i++) {
    if (head[i] === '"') inQuote = !inQuote;
    else if (head[i] === ';' && !inQuote) {
      segs.push(head.slice(start, i));
      start = i + 1;
    }
  }
  segs.push(head.slice(start));
  const name = segs[0]!.trim().toUpperCase();
  const params: Record<string, string[]> = {};
  for (let i = 1; i < segs.length; i++) {
    const seg = segs[i]!.trim();
    const eq = seg.indexOf('=');
    if (eq <= 0) continue;
    const pk = seg.slice(0, eq).trim().toUpperCase();
    const pvRaw = seg.slice(eq + 1);
    const vals: string[] = [];
    let vs = 0;
    let iq = false;
    for (let j = 0; j < pvRaw.length; j++) {
      if (pvRaw[j] === '"') iq = !iq;
      else if (pvRaw[j] === ',' && !iq) {
        vals.push(pvRaw.slice(vs, j).trim().replace(/^"(.*)"$/, '$1'));
        vs = j + 1;
      }
    }
    vals.push(pvRaw.slice(vs).trim().replace(/^"(.*)"$/, '$1'));
    params[pk] = vals;
  }
  return { name, params, value };
}

function parseIcal(ics: string): IcalComp {
  const lines = unfoldIcal(ics);
  const stack: IcalComp[] = [];
  let root: IcalComp | null = null;
  for (const line of lines) {
    const prop = parseIcalProp(line);
    if (!prop) continue;
    if (prop.name === 'BEGIN') {
      const comp: IcalComp = { name: prop.value.trim().toUpperCase(), props: [], children: [] };
      if (stack.length > 0) stack[stack.length - 1]!.children.push(comp);
      else root = comp;
      stack.push(comp);
    } else if (prop.name === 'END') {
      stack.pop();
    } else if (stack.length > 0) {
      stack[stack.length - 1]!.props.push(prop);
    }
  }
  if (!root || root.name !== 'VCALENDAR') {
    throw new ModuleError('UNAVAILABLE', 'Invalid iCalendar data.');
  }
  return root;
}

function serializeIcalComp(comp: IcalComp): string {
  let out = `BEGIN:${comp.name}\r\n`;
  for (const p of comp.props) {
    let line = p.name;
    for (const [k, vals] of Object.entries(p.params)) {
      if (vals.length === 0) continue;
      const formatted = vals.map((v) => (/[:;,]/.test(v) ? `"${v.replace(/"/g, '')}"` : v)).join(',');
      line += `;${k}=${formatted}`;
    }
    line += `:${p.value}`;
    out += foldIcalLine(line);
  }
  for (const child of comp.children) {
    out += serializeIcalComp(child);
  }
  out += `END:${comp.name}\r\n`;
  return out;
}

function getProp(comp: IcalComp, name: string): IcalProp | undefined {
  return comp.props.find((p) => p.name === name);
}

function setProp(comp: IcalComp, prop: IcalProp): void {
  comp.props = comp.props.filter((p) => p.name !== prop.name);
  comp.props.push(prop);
}

function removeProps(comp: IcalComp, name: string): void {
  comp.props = comp.props.filter((p) => p.name !== name);
}

function parseIcalTimeValue(raw: string, tzid?: string, valueType?: string): EventTime | null {
  const v = raw.trim();
  if (valueType === 'DATE' || /^\d{8}$/.test(v)) {
    const m = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
    if (!m) return null;
    const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
    return isValidYmd(year, month, day) ? { kind: 'date', date: { year, month, day } } : null;
  }
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/.exec(v);
  if (!m) return null;
  const [year, month, day, hour, minute, second] = [
    Number(m[1]),
    Number(m[2]),
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    Number(m[6]),
  ];
  if (!isValidYmd(year, month, day) || !isValidHms(hour, minute, second)) return null;
  if (m[7] === 'Z') {
    return { kind: 'utc', utcMs: Date.UTC(year, month - 1, day, hour, minute, second) };
  }
  if (tzid) return { kind: 'zoned', local: { year, month, day, hour, minute, second }, tz: tzid };
  return { kind: 'floating', local: { year, month, day, hour, minute, second } };
}

function propToEventTime(prop: IcalProp | undefined): EventTime | null {
  if (!prop) return null;
  return parseIcalTimeValue(prop.value, prop.params.TZID?.[0], prop.params.VALUE?.[0]?.toUpperCase());
}

function eventTimeToProp(name: string, t: EventTime): IcalProp {
  switch (t.kind) {
    case 'date':
      return { name, params: { VALUE: ['DATE'] }, value: formatDateBasic(t.date) };
    case 'utc':
      return { name, params: {}, value: formatUtcBasic(t.utcMs) };
    case 'zoned':
      return { name, params: { TZID: [t.tz] }, value: formatLocalBasic(t.local) };
    case 'floating':
      return { name, params: {}, value: formatLocalBasic(t.local) };
  }
}

function parseDurationMs(raw: string): number | null {
  const m = /^([+-])?P(?:(\d+)W|(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?)$/.exec(raw.trim());
  if (!m) return null;
  const sign = m[1] === '-' ? -1 : 1;
  const weeks = m[2] ? Number(m[2]) : 0;
  const days = m[3] ? Number(m[3]) : 0;
  const hours = m[4] ? Number(m[4]) : 0;
  const mins = m[5] ? Number(m[5]) : 0;
  const secs = m[6] ? Number(m[6]) : 0;
  return sign * ((((weeks * 7 + days) * 24 + hours) * 60 + mins) * 60 + secs) * 1000;
}

/* ---- RRULE Expansion ---- */

interface ParsedRrule {
  freq: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
  interval: number;
  count?: number;
  untilMs?: number;
  byDay?: readonly { ord?: number; day: number }[];
  byMonthDay?: readonly number[];
  byMonth?: readonly number[];
  bySetPos?: readonly number[];
  wkst: number;
}

function parseRruleForExpand(raw: string): ParsedRrule | null {
  const map: Record<string, string> = {};
  for (const seg of raw.replace(/^RRULE:/i, '').split(';')) {
    const eq = seg.indexOf('=');
    if (eq > 0) map[seg.slice(0, eq).toUpperCase()] = seg.slice(eq + 1).toUpperCase();
  }
  const freq = map.FREQ as ParsedRrule['freq'] | undefined;
  if (!freq || !ALLOWED_FREQS.has(freq)) return null;
  const interval = Math.max(1, Number(map.INTERVAL ?? 1) || 1);
  const count = map.COUNT ? Number(map.COUNT) : undefined;
  let untilMs: number | undefined;
  if (map.UNTIL) {
    const ut = parseIcalTimeValue(map.UNTIL);
    if (ut) {
      untilMs =
        ut.kind === 'date'
          ? Date.UTC(ut.date.year, ut.date.month - 1, ut.date.day, 23, 59, 59)
          : eventTimeToUtcMs(ut);
    }
  }
  const byDay = map.BYDAY
    ? map.BYDAY.split(',')
        .map((tok) => {
          const m = /^([+-]?\d+)?(SU|MO|TU|WE|TH|FR|SA)$/.exec(tok);
          if (!m) return null;
          return { ord: m[1] ? Number(m[1]) : undefined, day: WEEKDAY_MAP[m[2]!]! };
        })
        .filter((x): x is { ord: number | undefined; day: number } => x !== null)
    : undefined;
  const byMonthDay = map.BYMONTHDAY
    ? map.BYMONTHDAY.split(',').map(Number).filter((n) => Number.isInteger(n) && n !== 0)
    : undefined;
  const byMonth = map.BYMONTH
    ? map.BYMONTH.split(',').map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 12)
    : undefined;
  const bySetPos = map.BYSETPOS
    ? map.BYSETPOS.split(',').map(Number).filter((n) => Number.isInteger(n) && n !== 0)
    : undefined;
  const wkst = map.WKST && map.WKST in WEEKDAY_MAP ? WEEKDAY_MAP[map.WKST]! : 1; // MO default
  return { freq, interval, count, untilMs, byDay, byMonthDay, byMonth, bySetPos, wkst };
}

function makeOccurrenceTime(template: EventTime, date: LocalDate): EventTime {
  switch (template.kind) {
    case 'date':
      return { kind: 'date', date };
    case 'utc': {
      const d = new Date(template.utcMs);
      return {
        kind: 'utc',
        utcMs: Date.UTC(date.year, date.month - 1, date.day, d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()),
      };
    }
    case 'zoned':
      return {
        kind: 'zoned',
        local: { ...date, hour: template.local.hour, minute: template.local.minute, second: template.local.second },
        tz: template.tz,
      };
    case 'floating':
      return {
        kind: 'floating',
        local: { ...date, hour: template.local.hour, minute: template.local.minute, second: template.local.second },
      };
  }
}

function startLocalDate(t: EventTime): LocalDate {
  if (t.kind === 'date') return t.date;
  if (t.kind === 'utc') {
    const d = new Date(t.utcMs);
    return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
  }
  return { year: t.local.year, month: t.local.month, day: t.local.day };
}

function compareDate(a: LocalDate, b: LocalDate): number {
  return a.year - b.year || a.month - b.month || a.day - b.day;
}

function applySetPos(dates: LocalDate[], bySetPos?: readonly number[]): LocalDate[] {
  if (!bySetPos || bySetPos.length === 0) return dates;
  const out: LocalDate[] = [];
  for (const pos of bySetPos) {
    const idx = pos > 0 ? pos - 1 : dates.length + pos;
    if (idx >= 0 && idx < dates.length) out.push(dates[idx]!);
  }
  return out;
}

function expandRruleStarts(
  dtstart: EventTime,
  rruleRaw: string,
  windowEndMs: number,
  displayZone?: DisplayZone,
): EventTime[] {
  const rule = parseRruleForExpand(rruleRaw);
  if (!rule) return [dtstart];
  const baseDate = startLocalDate(dtstart);
  const maxUtcMs = rule.untilMs !== undefined ? Math.min(windowEndMs, rule.untilMs) : windowEndMs;
  const results: EventTime[] = [];
  let emitted = 0;
  const MAX_ITER = 5000;

  const pushCandidate = (d: LocalDate): 'ok' | 'stop' => {
    if (compareDate(d, baseDate) < 0) return 'ok';
    const evTime = makeOccurrenceTime(dtstart, d);
    const utcMs = eventTimeToUtcMs(evTime, displayZone);
    if (utcMs > maxUtcMs) return 'stop';
    emitted++;
    results.push(evTime);
    if (rule.count !== undefined && emitted >= rule.count) return 'stop';
    return 'ok';
  };

  if (rule.freq === 'DAILY') {
    let cur = baseDate;
    for (let i = 0; i < MAX_ITER; i++) {
      const okMonth = !rule.byMonth || rule.byMonth.includes(cur.month);
      const okDay = !rule.byDay || rule.byDay.some((b) => b.day === dayOfWeek(cur));
      const okMday =
        !rule.byMonthDay ||
        rule.byMonthDay.some((md) => (md > 0 ? cur.day === md : cur.day === daysInMonth(cur.year, cur.month) + 1 + md));
      if (okMonth && okDay && okMday && pushCandidate(cur) === 'stop') break;
      if (eventTimeToUtcMs(makeOccurrenceTime(dtstart, cur), displayZone) > maxUtcMs) break;
      cur = addDaysToDate(cur, rule.interval);
    }
  } else if (rule.freq === 'WEEKLY') {
    const startDow = dayOfWeek(baseDate);
    const back = (startDow - rule.wkst + 7) % 7;
    let weekStart = addDaysToDate(baseDate, -back);
    const targetDays = rule.byDay ? rule.byDay.map((b) => b.day) : [startDow];
    for (let w = 0; w < MAX_ITER; w++) {
      const batch: LocalDate[] = [];
      for (let offset = 0; offset < 7; offset++) {
        const d = addDaysToDate(weekStart, offset);
        if (targetDays.includes(dayOfWeek(d)) && (!rule.byMonth || rule.byMonth.includes(d.month))) {
          batch.push(d);
        }
      }
      for (const d of applySetPos(batch, rule.bySetPos)) {
        if (pushCandidate(d) === 'stop') return results;
      }
      if (eventTimeToUtcMs(makeOccurrenceTime(dtstart, weekStart), displayZone) > maxUtcMs) break;
      weekStart = addDaysToDate(weekStart, 7 * rule.interval);
    }
  } else if (rule.freq === 'MONTHLY') {
    let year = baseDate.year;
    let month = baseDate.month;
    for (let iter = 0; iter < MAX_ITER; iter++) {
      if (!rule.byMonth || rule.byMonth.includes(month)) {
        const dim = daysInMonth(year, month);
        let batch: LocalDate[] = [];
        if (rule.byDay && rule.byDay.length > 0) {
          for (const spec of rule.byDay) {
            const matching: LocalDate[] = [];
            for (let day = 1; day <= dim; day++) {
              const d = { year, month, day };
              if (dayOfWeek(d) === spec.day) matching.push(d);
            }
            if (spec.ord !== undefined) {
              const idx = spec.ord > 0 ? spec.ord - 1 : matching.length + spec.ord;
              if (idx >= 0 && idx < matching.length) batch.push(matching[idx]!);
            } else {
              batch.push(...matching);
            }
          }
          batch.sort(compareDate);
        } else {
          const mds = rule.byMonthDay ?? [baseDate.day];
          for (const md of mds) {
            const day = md > 0 ? md : dim + 1 + md;
            if (day >= 1 && day <= dim) batch.push({ year, month, day });
          }
          batch.sort(compareDate);
        }
        batch = applySetPos(batch, rule.bySetPos);
        for (const d of batch) {
          if (pushCandidate(d) === 'stop') return results;
        }
      }
      if (eventTimeToUtcMs(makeOccurrenceTime(dtstart, { year, month, day: 1 }), displayZone) > maxUtcMs) break;
      const totalMonths = year * 12 + (month - 1) + rule.interval;
      year = Math.floor(totalMonths / 12);
      month = (totalMonths % 12) + 1;
    }
  } else if (rule.freq === 'YEARLY') {
    let year = baseDate.year;
    for (let iter = 0; iter < MAX_ITER; iter++) {
      const months = rule.byMonth ?? [baseDate.month];
      const batch: LocalDate[] = [];
      for (const month of months) {
        const dim = daysInMonth(year, month);
        if (rule.byDay && rule.byDay.length > 0) {
          for (const spec of rule.byDay) {
            const matching: LocalDate[] = [];
            for (let day = 1; day <= dim; day++) {
              const d = { year, month, day };
              if (dayOfWeek(d) === spec.day) matching.push(d);
            }
            if (spec.ord !== undefined) {
              const idx = spec.ord > 0 ? spec.ord - 1 : matching.length + spec.ord;
              if (idx >= 0 && idx < matching.length) batch.push(matching[idx]!);
            } else {
              batch.push(...matching);
            }
          }
        } else {
          const mds = rule.byMonthDay ?? [baseDate.day];
          for (const md of mds) {
            const day = md > 0 ? md : dim + 1 + md;
            if (day >= 1 && day <= dim) batch.push({ year, month, day });
          }
        }
      }
      batch.sort(compareDate);
      for (const d of applySetPos(batch, rule.bySetPos)) {
        if (pushCandidate(d) === 'stop') return results;
      }
      if (eventTimeToUtcMs(makeOccurrenceTime(dtstart, { year, month: 1, day: 1 }), displayZone) > maxUtcMs) break;
      year += rule.interval;
    }
  }

  return results;
}

/* ---- VEVENT Extraction & Expansion ---- */

function parseAttendees(vevent: IcalComp): Calendar1Attendee[] {
  const out: Calendar1Attendee[] = [];
  for (const p of vevent.props) {
    if (p.name !== 'ATTENDEE') continue;
    const raw = p.value.trim();
    const email = raw.toLowerCase().startsWith('mailto:') ? raw.slice(7).trim() : raw;
    if (!email) continue;
    const cn = p.params.CN?.[0]?.trim() || null;
    const ps = p.params.PARTSTAT?.[0]?.toUpperCase();
    const status: Calendar1Attendee['status'] =
      ps === 'ACCEPTED'
        ? 'accepted'
        : ps === 'DECLINED'
          ? 'declined'
          : ps === 'TENTATIVE'
            ? 'tentative'
            : ps === 'NEEDS-ACTION'
              ? 'needs_action'
              : null;
    out.push({ email, ...(cn ? { name: cn } : {}), ...(status ? { status } : {}) });
  }
  return out;
}

function extractVeventFields(
  vevent: IcalComp,
  start: EventTime,
  end: EventTime,
  displayZone: DisplayZone | undefined,
  recurrenceHandle: string | null,
  rrule: string | null,
): ExpandedEvent {
  const uid = getProp(vevent, 'UID')?.value.trim() ?? '';
  const summary = getProp(vevent, 'SUMMARY')?.value;
  const title = summary ? unescapeIcalText(summary) : '(No title)';
  const loc = getProp(vevent, 'LOCATION')?.value;
  const desc = getProp(vevent, 'DESCRIPTION')?.value;
  const url = getProp(vevent, 'URL')?.value?.trim() || null;
  const statusRaw = getProp(vevent, 'STATUS')?.value?.trim().toUpperCase();
  const status: ExpandedEvent['status'] =
    statusRaw === 'CONFIRMED'
      ? 'confirmed'
      : statusRaw === 'TENTATIVE'
        ? 'tentative'
        : statusRaw === 'CANCELLED'
          ? 'cancelled'
          : null;
  const transp = getProp(vevent, 'TRANSP')?.value?.trim().toUpperCase();
  const availability: ExpandedEvent['availability'] =
    transp === 'TRANSPARENT' ? 'free' : transp === 'OPAQUE' ? 'busy' : null;
  const tz = start.kind === 'zoned' ? (resolveTz(start.tz) ?? start.tz) : null;
  const sortStartUtcMs = eventTimeToUtcMs(start, displayZone);
  return {
    uid,
    title: title.slice(0, 500),
    start: formatEventTimeIso(start, displayZone),
    end: formatEventTimeIso(end, displayZone),
    allDay: isAllDay(start),
    timeZone: tz,
    location: loc ? unescapeIcalText(loc).slice(0, 500) : null,
    description: desc ? unescapeIcalText(desc).slice(0, 10000) : null,
    url: url ? url.slice(0, 2000) : null,
    rrule,
    status,
    availability,
    attendees: parseAttendees(vevent),
    recurrenceHandle,
    sortStartUtcMs,
  };
}

function computeVeventEnd(vevent: IcalComp, start: EventTime): EventTime {
  const dtend = propToEventTime(getProp(vevent, 'DTEND'));
  if (dtend) return dtend;
  const durRaw = getProp(vevent, 'DURATION')?.value;
  if (durRaw) {
    const ms = parseDurationMs(durRaw);
    if (ms !== null && ms > 0) return addDurationMs(start, ms);
  }
  return addDurationMs(start, isAllDay(start) ? 86_400_000 : 3_600_000);
}

export function expandCalendarIn(
  ics: string,
  fromMs: number,
  toMs: number,
  displayZone?: DisplayZone,
): ExpandedEvent[] {
  const cal = parseIcal(ics);
  const vevents = cal.children.filter((c) => c.name === 'VEVENT');
  if (vevents.length === 0) return [];

  let master: IcalComp | undefined;
  const overrides = new Map<string, IcalComp>();
  for (const v of vevents) {
    const recProp = getProp(v, 'RECURRENCE-ID');
    if (recProp) {
      const rt = propToEventTime(recProp);
      if (rt) overrides.set(recurrenceKey(rt), v);
    } else if (!master) {
      master = v;
    }
  }

  const out: ExpandedEvent[] = [];
  const emittedOverrideKeys = new Set<string>();

  if (master) {
    const dtstart = propToEventTime(getProp(master, 'DTSTART'));
    if (dtstart) {
      const dtend = computeVeventEnd(master, dtstart);
      const durMs = Math.max(
        isAllDay(dtstart) ? 86_400_000 : 0,
        eventTimeToUtcMs(dtend, displayZone) - eventTimeToUtcMs(dtstart, displayZone),
      );
      const rruleRaw = getProp(master, 'RRULE')?.value?.trim() || null;

      if (!rruleRaw) {
        const sMs = eventTimeToUtcMs(dtstart, displayZone);
        const eMs = eventTimeToUtcMs(dtend, displayZone);
        if (eMs >= fromMs && sMs <= toMs) {
          out.push(extractVeventFields(master, dtstart, dtend, displayZone, null, null));
        }
      } else {
        const exdates = new Set<string>();
        for (const p of master.props) {
          if (p.name !== 'EXDATE') continue;
          const tzid = p.params.TZID?.[0];
          const vt = p.params.VALUE?.[0]?.toUpperCase();
          for (const part of p.value.split(',')) {
            const et = parseIcalTimeValue(part, tzid, vt);
            if (et) exdates.add(recurrenceKey(et));
          }
        }
        const starts = expandRruleStarts(dtstart, rruleRaw, toMs, displayZone);
        for (const p of master.props) {
          if (p.name !== 'RDATE') continue;
          const tzid = p.params.TZID?.[0];
          const vt = p.params.VALUE?.[0]?.toUpperCase();
          for (const part of p.value.split(',')) {
            const rt = parseIcalTimeValue(part, tzid, vt);
            if (rt) starts.push(rt);
          }
        }
        const seenStarts = new Set<string>();
        for (const occStart of starts) {
          const key = recurrenceKey(occStart);
          if (seenStarts.has(key) || exdates.has(key)) continue;
          seenStarts.add(key);

          const ov = overrides.get(key);
          if (ov) {
            emittedOverrideKeys.add(key);
            const ovStart = propToEventTime(getProp(ov, 'DTSTART')) ?? occStart;
            const ovEnd = computeVeventEnd(ov, ovStart);
            const sMs = eventTimeToUtcMs(ovStart, displayZone);
            const eMs = eventTimeToUtcMs(ovEnd, displayZone);
            if (eMs >= fromMs && sMs <= toMs) {
              out.push(
                extractVeventFields(ov, ovStart, ovEnd, displayZone, recurrenceHandleKey(occStart), rruleRaw),
              );
            }
          } else {
            const occEnd = addDurationMs(occStart, durMs);
            const sMs = eventTimeToUtcMs(occStart, displayZone);
            const eMs = eventTimeToUtcMs(occEnd, displayZone);
            if (eMs >= fromMs && sMs <= toMs) {
              out.push(
                extractVeventFields(master, occStart, occEnd, displayZone, recurrenceHandleKey(occStart), rruleRaw),
              );
            }
          }
        }
      }
    }
  }

  for (const [key, ov] of overrides) {
    if (emittedOverrideKeys.has(key)) continue;
    const ovStart = propToEventTime(getProp(ov, 'DTSTART'));
    if (!ovStart) continue;
    const ovEnd = computeVeventEnd(ov, ovStart);
    const sMs = eventTimeToUtcMs(ovStart, displayZone);
    const eMs = eventTimeToUtcMs(ovEnd, displayZone);
    if (eMs >= fromMs && sMs <= toMs) {
      const recT = propToEventTime(getProp(ov, 'RECURRENCE-ID'));
      out.push(
        extractVeventFields(ov, ovStart, ovEnd, displayZone, recT ? recurrenceHandleKey(recT) : null, null),
      );
    }
  }

  return out;
}

export function extractSingleEvent(
  ics: string,
  recurrenceHandle: string | null,
  displayZone?: DisplayZone,
): ExpandedEvent {
  const cal = parseIcal(ics);
  const vevents = cal.children.filter((c) => c.name === 'VEVENT');
  if (vevents.length === 0) throw new ModuleError('NOT_FOUND', 'Calendar event has no VEVENT.');
  let target = vevents.find((v) => !getProp(v, 'RECURRENCE-ID')) ?? vevents[0]!;
  if (recurrenceHandle) {
    const recTime = parseUserTime(recurrenceHandle);
    const recKey = recurrenceKey(recTime);
    const ov = vevents.find((v) => {
      const rp = propToEventTime(getProp(v, 'RECURRENCE-ID'));
      return rp && recurrenceKey(rp) === recKey;
    });
    if (ov) target = ov;
  }
  const start = propToEventTime(getProp(target, 'DTSTART'));
  if (!start) throw new ModuleError('UNAVAILABLE', 'Event is missing DTSTART.');
  const end = computeVeventEnd(target, start);
  const rrule = getProp(target, 'RRULE')?.value?.trim() || null;
  return extractVeventFields(target, start, end, displayZone, recurrenceHandle, rrule);
}

/* ---- Build, Patch & Delete ---- */

function applyFieldsToVevent(vevent: IcalComp, fields: EventFields): void {
  if (fields.title !== undefined) {
    setProp(vevent, { name: 'SUMMARY', params: {}, value: escapeIcalText(fields.title) });
  }
  if (fields.start !== undefined) {
    setProp(vevent, eventTimeToProp('DTSTART', fields.start));
  }
  if (fields.end !== undefined) {
    removeProps(vevent, 'DURATION');
    setProp(vevent, eventTimeToProp('DTEND', fields.end));
  }
  if (fields.location !== undefined) {
    if (fields.location === null) removeProps(vevent, 'LOCATION');
    else setProp(vevent, { name: 'LOCATION', params: {}, value: escapeIcalText(fields.location) });
  }
  if (fields.description !== undefined) {
    if (fields.description === null) removeProps(vevent, 'DESCRIPTION');
    else setProp(vevent, { name: 'DESCRIPTION', params: {}, value: escapeIcalText(fields.description) });
  }
  if (fields.url !== undefined) {
    if (fields.url === null) removeProps(vevent, 'URL');
    else setProp(vevent, { name: 'URL', params: {}, value: fields.url });
  }
  if (fields.rrule !== undefined) {
    if (fields.rrule === null) removeProps(vevent, 'RRULE');
    else setProp(vevent, { name: 'RRULE', params: {}, value: fields.rrule });
  }
  if (fields.availability !== undefined) {
    setProp(vevent, {
      name: 'TRANSP',
      params: {},
      value: fields.availability === 'free' ? 'TRANSPARENT' : 'OPAQUE',
    });
  }
  if (fields.attendees !== undefined) {
    removeProps(vevent, 'ATTENDEE');
    for (const email of fields.attendees) {
      vevent.props.push({
        name: 'ATTENDEE',
        params: { PARTSTAT: ['NEEDS-ACTION'], RSVP: ['TRUE'] },
        value: `mailto:${email}`,
      });
    }
  }
  if (fields.alarms !== undefined) {
    vevent.children = vevent.children.filter((c) => c.name !== 'VALARM');
    for (const mins of fields.alarms) {
      vevent.children.push({
        name: 'VALARM',
        props: [
          { name: 'ACTION', params: {}, value: 'DISPLAY' },
          { name: 'DESCRIPTION', params: {}, value: 'Reminder' },
          { name: 'TRIGGER', params: {}, value: mins === 0 ? 'PT0S' : `-PT${mins}M` },
        ],
        children: [],
      });
    }
  }
  setProp(vevent, { name: 'DTSTAMP', params: {}, value: formatUtcBasic(Date.now()) });
  const seq = Number(getProp(vevent, 'SEQUENCE')?.value ?? 0);
  setProp(vevent, { name: 'SEQUENCE', params: {}, value: String(Number.isFinite(seq) ? seq + 1 : 1) });
}

export function buildNewCalendar(uid: string, fields: EventFields): string {
  const vevent: IcalComp = {
    name: 'VEVENT',
    props: [{ name: 'UID', params: {}, value: uid }],
    children: [],
  };
  applyFieldsToVevent(vevent, fields);
  const cal: IcalComp = {
    name: 'VCALENDAR',
    props: [
      { name: 'VERSION', params: {}, value: '2.0' },
      { name: 'PRODID', params: {}, value: '-//Memore//CalDAV Module 1.0//EN' },
      { name: 'CALSCALE', params: {}, value: 'GREGORIAN' },
    ],
    children: [vevent],
  };
  return serializeIcalComp(cal);
}

export function patchCalendar(
  ics: string,
  scope: 'series' | 'occurrence' | 'following',
  occStart: EventTime | undefined,
  fields: EventFields,
): { readonly ics: string; readonly splitNewIcs?: string; readonly occurrenceHandle: string | null } {
  const cal = parseIcal(ics);
  const vevents = cal.children.filter((c) => c.name === 'VEVENT');
  const master = vevents.find((v) => !getProp(v, 'RECURRENCE-ID'));
  if (!master) throw new ModuleError('NOT_FOUND', 'Calendar event has no master VEVENT.');

  const masterStart = propToEventTime(getProp(master, 'DTSTART'));
  if (!masterStart) throw new ModuleError('UNAVAILABLE', 'Master VEVENT missing DTSTART.');
  const masterEnd = computeVeventEnd(master, masterStart);

  if (scope === 'series') {
    const f = { ...fields };
    if (f.inheritTz && f.start && masterStart.kind === 'zoned' && f.start.kind === 'utc') {
      f.start = matchTemplate(f.start, masterStart);
    }
    if (f.inheritTz && f.end && masterStart.kind === 'zoned' && f.end.kind === 'utc') {
      f.end = matchTemplate(f.end, masterStart);
    }
    applyFieldsToVevent(master, f);
    return { ics: serializeIcalComp(cal), occurrenceHandle: null };
  }

  if (!occStart) {
    throw new ModuleError('INVALID_INPUT', `occurrenceStart is required when scope="${scope}".`);
  }
  const matchedOcc = matchTemplate(occStart, masterStart);
  const recKey = recurrenceKey(matchedOcc);
  const occHandle = recurrenceHandleKey(matchedOcc);

  if (scope === 'occurrence') {
    let ov = vevents.find((v) => {
      const rp = propToEventTime(getProp(v, 'RECURRENCE-ID'));
      return rp && recurrenceKey(rp) === recKey;
    });
    if (!ov) {
      const durMs = Math.max(
        isAllDay(masterStart) ? 86_400_000 : 0,
        eventTimeToUtcMs(masterEnd) - eventTimeToUtcMs(masterStart),
      );
      ov = {
        name: 'VEVENT',
        props: master.props
          .filter((p) => !['RRULE', 'EXDATE', 'RDATE', 'RECURRENCE-ID', 'DTSTART', 'DTEND', 'DURATION'].includes(p.name))
          .map((p) => ({ name: p.name, params: { ...p.params }, value: p.value })),
        children: master.children.map((c) => ({
          name: c.name,
          props: c.props.map((p) => ({ name: p.name, params: { ...p.params }, value: p.value })),
          children: [],
        })),
      };
      ov.props.push(eventTimeToProp('RECURRENCE-ID', matchedOcc));
      ov.props.push(eventTimeToProp('DTSTART', matchedOcc));
      ov.props.push(eventTimeToProp('DTEND', addDurationMs(matchedOcc, durMs)));
      cal.children.push(ov);
    }
    const f = { ...fields, rrule: undefined };
    applyFieldsToVevent(ov, f);
    return { ics: serializeIcalComp(cal), occurrenceHandle: occHandle };
  }

  // scope === 'following': truncate master RRULE with UNTIL before matchedOcc, build new series ICS
  const untilPropVal =
    matchedOcc.kind === 'date'
      ? formatDateBasic(addDaysToDate(matchedOcc.date, -1))
      : formatUtcBasic(eventTimeToUtcMs(matchedOcc) - 1000);
  const existingRrule = getProp(master, 'RRULE')?.value?.trim();
  if (existingRrule) {
    const filteredParts = existingRrule
      .split(';')
      .filter((seg) => !seg.toUpperCase().startsWith('COUNT=') && !seg.toUpperCase().startsWith('UNTIL='));
    filteredParts.push(`UNTIL=${untilPropVal}`);
    setProp(master, { name: 'RRULE', params: {}, value: filteredParts.join(';') });
  }
  const cutoffMs = eventTimeToUtcMs(matchedOcc);
  cal.children = cal.children.filter((c) => {
    if (c.name !== 'VEVENT' || c === master) return true;
    const rp = propToEventTime(getProp(c, 'RECURRENCE-ID'));
    return !rp || eventTimeToUtcMs(rp) < cutoffMs;
  });

  const durMs = Math.max(
    isAllDay(masterStart) ? 86_400_000 : 0,
    eventTimeToUtcMs(masterEnd) - eventTimeToUtcMs(masterStart),
  );
  const newUid = crypto.randomUUID();
  const newVevent: IcalComp = {
    name: 'VEVENT',
    props: master.props
      .filter((p) => !['UID', 'EXDATE', 'RDATE', 'RECURRENCE-ID', 'DTSTART', 'DTEND', 'DURATION', 'RRULE'].includes(p.name))
      .map((p) => ({ name: p.name, params: { ...p.params }, value: p.value })),
    children: master.children.map((c) => ({
      name: c.name,
      props: c.props.map((p) => ({ name: p.name, params: { ...p.params }, value: p.value })),
      children: [],
    })),
  };
  newVevent.props.push({ name: 'UID', params: {}, value: newUid });
  newVevent.props.push(eventTimeToProp('DTSTART', fields.start ?? matchedOcc));
  newVevent.props.push(eventTimeToProp('DTEND', fields.end ?? addDurationMs(fields.start ?? matchedOcc, durMs)));
  if (fields.rrule !== undefined) {
    if (fields.rrule !== null) newVevent.props.push({ name: 'RRULE', params: {}, value: fields.rrule });
  } else if (existingRrule) {
    newVevent.props.push({ name: 'RRULE', params: {}, value: existingRrule });
  }
  applyFieldsToVevent(newVevent, { ...fields, start: undefined, end: undefined, rrule: undefined });
  const splitCal: IcalComp = {
    name: 'VCALENDAR',
    props: [
      { name: 'VERSION', params: {}, value: '2.0' },
      { name: 'PRODID', params: {}, value: '-//Memore//CalDAV Module 1.0//EN' },
      { name: 'CALSCALE', params: {}, value: 'GREGORIAN' },
    ],
    children: [newVevent],
  };
  return { ics: serializeIcalComp(cal), splitNewIcs: serializeIcalComp(splitCal), occurrenceHandle: null };
}

export function deleteCalendarOccurrence(
  ics: string,
  occStart: EventTime,
  scope: 'occurrence' | 'following',
): string {
  const cal = parseIcal(ics);
  const vevents = cal.children.filter((c) => c.name === 'VEVENT');
  const master = vevents.find((v) => !getProp(v, 'RECURRENCE-ID'));
  if (!master) throw new ModuleError('NOT_FOUND', 'Calendar event has no master VEVENT.');
  const masterStart = propToEventTime(getProp(master, 'DTSTART'));
  if (!masterStart) throw new ModuleError('UNAVAILABLE', 'Master VEVENT missing DTSTART.');
  const matchedOcc = matchTemplate(occStart, masterStart);
  const recKey = recurrenceKey(matchedOcc);

  if (scope === 'occurrence') {
    cal.children = cal.children.filter((c) => {
      if (c.name !== 'VEVENT' || c === master) return true;
      const rp = propToEventTime(getProp(c, 'RECURRENCE-ID'));
      return !rp || recurrenceKey(rp) !== recKey;
    });
    master.props.push(eventTimeToProp('EXDATE', matchedOcc));
    setProp(master, { name: 'DTSTAMP', params: {}, value: formatUtcBasic(Date.now()) });
    return serializeIcalComp(cal);
  }

  const untilPropVal =
    matchedOcc.kind === 'date'
      ? formatDateBasic(addDaysToDate(matchedOcc.date, -1))
      : formatUtcBasic(eventTimeToUtcMs(matchedOcc) - 1000);
  const existingRrule = getProp(master, 'RRULE')?.value?.trim();
  if (!existingRrule) {
    throw new ModuleError('INVALID_INPUT', 'Cannot delete "following" on a non-recurring event.');
  }
  const filteredParts = existingRrule
    .split(';')
    .filter((seg) => !seg.toUpperCase().startsWith('COUNT=') && !seg.toUpperCase().startsWith('UNTIL='));
  filteredParts.push(`UNTIL=${untilPropVal}`);
  setProp(master, { name: 'RRULE', params: {}, value: filteredParts.join(';') });
  const cutoffMs = eventTimeToUtcMs(matchedOcc);
  cal.children = cal.children.filter((c) => {
    if (c.name !== 'VEVENT' || c === master) return true;
    const rp = propToEventTime(getProp(c, 'RECURRENCE-ID'));
    return !rp || eventTimeToUtcMs(rp) < cutoffMs;
  });
  setProp(master, { name: 'DTSTAMP', params: {}, value: formatUtcBasic(Date.now()) });
  return serializeIcalComp(cal);
}
