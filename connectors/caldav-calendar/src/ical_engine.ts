// Full iCalendar engine on top of ical.js@2.2.1 with parity to
// `backend/src/connectors/icloud/calendar/ical/*.rs`.
// Reuses P0 T5 Intl timezone bridge and client-side recurrence expansion.
import ICAL from "ical.js";
import { ProviderError } from "./handles.ts";
import type { EventAvailability } from "./types.ts";

// --- Local Date / Time Types ---

export interface LocalDate {
  year: number;
  month: number; // 1..12
  day: number; // 1..31
}

export interface LocalDateTime extends LocalDate {
  hour: number; // 0..23
  minute: number; // 0..59
  second: number; // 0..59
}

export type EventTime =
  | { kind: "date"; date: LocalDate }
  | { kind: "utc"; utcMs: number }
  | { kind: "zoned"; local: LocalDateTime; tz: string }
  | { kind: "floating"; local: LocalDateTime };

export type DisplayZone =
  | { kind: "tz"; tz: string }
  | { kind: "offset"; offsetSec: number };

export interface Attendee {
  email: string;
  name?: string;
  status?: string;
}

export interface ExpandedCalendarEvent {
  uid: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  timeZone?: string;
  location?: string;
  notes?: string;
  url?: string;
  alarms: number[];
  rrule?: string;
  recurring: boolean;
  recurrenceId?: string;
  recurrenceHandle?: string;
  availability?: EventAvailability;
  attendees: Attendee[];
  sortStartUtcMs: number;
}

export interface EventFields {
  title?: string;
  start?: EventTime;
  end?: EventTime;
  location?: string | null; // undefined = unchanged, null = clear
  notes?: string | null;
  url?: string | null;
  alarms?: number[];
  rrule?: string | null;
  availability?: EventAvailability;
  inheritTz?: boolean;
}

export type EditScope = "series" | "occurrence";

// --- Control Character Guards (no-control-regex lint-clean) ---

function isControlCode(code: number): boolean {
  return (code >= 0x00 && code <= 0x1f) || code === 0x7f;
}

function hasControlOrWhitespace(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (isControlCode(c) || c === 0x20 || /\s/.test(s[i])) return true;
  }
  return false;
}

function hasInvalidRruleChars(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    const ch = s[i];
    if (isControlCode(c) || ch === ":" || ch === '"' || /\s/.test(ch)) return true;
  }
  return false;
}

function hasInvalidTzidChars(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    const ch = s[i];
    if (isControlCode(c) || ch === ";" || ch === ":" || ch === '"' || ch === ",") return true;
  }
  return false;
}

function sanitizeText(s: string): string {
  const normalized = s.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  let out = "";
  for (let i = 0; i < normalized.length; i++) {
    const c = normalized.charCodeAt(i);
    if (isControlCode(c) && c !== 0x09 && c !== 0x0a) continue;
    out += normalized[i];
  }
  return out;
}

// --- Padding & Formatting Helpers ---

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}
function pad4(n: number): string {
  return String(n).padStart(4, "0");
}

function formatDateIso(d: LocalDate): string {
  return `${pad4(d.year)}-${pad2(d.month)}-${pad2(d.day)}`;
}

function formatDateBasic(d: LocalDate): string {
  return `${pad4(d.year)}${pad2(d.month)}${pad2(d.day)}`;
}

function formatLocalIso(l: LocalDateTime): string {
  return `${pad4(l.year)}-${pad2(l.month)}-${pad2(l.day)}T${pad2(l.hour)}:${pad2(l.minute)}:${pad2(l.second)}`;
}

function formatOffset(offsetSec: number): string {
  const sign = offsetSec >= 0 ? "+" : "-";
  const abs = Math.abs(offsetSec);
  const h = Math.floor(abs / 3600);
  const m = Math.floor((abs % 3600) / 60);
  return `${sign}${pad2(h)}:${pad2(m)}`;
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
  return {
    year: dt.getUTCFullYear(),
    month: dt.getUTCMonth() + 1,
    day: dt.getUTCDate(),
  };
}

function diffDays(a: LocalDate, b: LocalDate): number {
  const msA = Date.UTC(a.year, a.month - 1, a.day);
  const msB = Date.UTC(b.year, b.month - 1, b.day);
  return Math.round((msA - msB) / 86_400_000);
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

// --- IANA Timezone Resolution + Windows/Vendor Aliases (Intl-backed) ---

const WINDOWS_TZ_ALIASES: Record<string, string> = {
  "W. Europe Standard Time": "Europe/Berlin",
  "Central European Standard Time": "Europe/Berlin",
  "Central Europe Standard Time": "Europe/Berlin",
  "Romance Standard Time": "Europe/Paris",
  "GMT Standard Time": "Europe/London",
  "FLE Standard Time": "Europe/Helsinki",
  "GTB Standard Time": "Europe/Bucharest",
  "E. Europe Standard Time": "Europe/Chisinau",
  "Russian Standard Time": "Europe/Moscow",
  "Turkey Standard Time": "Europe/Istanbul",
  "Israel Standard Time": "Asia/Jerusalem",
  "Arabian Standard Time": "Asia/Dubai",
  "India Standard Time": "Asia/Kolkata",
  "China Standard Time": "Asia/Shanghai",
  "Singapore Standard Time": "Asia/Singapore",
  "Tokyo Standard Time": "Asia/Tokyo",
  "AUS Eastern Standard Time": "Australia/Sydney",
  "Eastern Standard Time": "America/New_York",
  "US Eastern Standard Time": "America/New_York",
  "Central Standard Time": "America/Chicago",
  "Mountain Standard Time": "America/Denver",
  "US Mountain Standard Time": "America/Denver",
  "Pacific Standard Time": "America/Los_Angeles",
  "Alaskan Standard Time": "America/Anchorage",
  "Hawaiian Standard Time": "Pacific/Honolulu",
  "Atlantic Standard Time": "America/Halifax",
  "SA Pacific Standard Time": "America/Bogota",
  "E. South America Standard Time": "America/Sao_Paulo",
  UTC: "UTC",
  GMT: "UTC",
  "Etc/UTC": "UTC",
  "Etc/GMT": "UTC",
  Universal: "UTC",
  Greenwich: "UTC",
};

const dtfCache = new Map<string, Intl.DateTimeFormat>();
const validTzCache = new Map<string, boolean>();

function isValidIanaTz(tz: string): boolean {
  const cached = validTzCache.get(tz);
  if (cached !== undefined) return cached;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    validTzCache.set(tz, true);
    return true;
  } catch {
    validTzCache.set(tz, false);
    return false;
  }
}

function getDtf(ianaTz: string): Intl.DateTimeFormat {
  let dtf = dtfCache.get(ianaTz);
  if (!dtf) {
    dtf = new Intl.DateTimeFormat("en-CA", {
      timeZone: ianaTz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    dtfCache.set(ianaTz, dtf);
  }
  return dtf;
}

export function resolveTz(name: string): string | null {
  const trimmed = name.trim().replace(/^"+|"+$/g, "");
  if (!trimmed) return null;
  if (isValidIanaTz(trimmed)) return trimmed;

  // Strip vendor-prefixed zoneinfo IDs (e.g. /mozilla.org/20050126_1/Europe/Vienna)
  if (trimmed.startsWith("/")) {
    const segs = trimmed.split("/").filter((s) => s.length > 0);
    for (const take of [3, 2]) {
      if (segs.length >= take) {
        const candidate = segs.slice(segs.length - take).join("/");
        if (isValidIanaTz(candidate)) return candidate;
      }
    }
  }

  const alias = WINDOWS_TZ_ALIASES[trimmed];
  if (alias && isValidIanaTz(alias)) return alias;
  return null;
}

function utcMsToLocalInTz(utcMs: number, ianaTz: string): LocalDateTime {
  const parts = getDtf(ianaTz).formatToParts(new Date(utcMs));
  let year = 0,
    month = 0,
    day = 0,
    hour = 0,
    minute = 0,
    second = 0;
  for (const p of parts) {
    if (p.type === "year") year = Number(p.value);
    else if (p.type === "month") month = Number(p.value);
    else if (p.type === "day") day = Number(p.value);
    else if (p.type === "hour") hour = Number(p.value) === 24 ? 0 : Number(p.value);
    else if (p.type === "minute") minute = Number(p.value);
    else if (p.type === "second") second = Number(p.value);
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

/**
 * Convert wall-clock LocalDateTime in `ianaTz` to UTC epoch ms + offsetSec,
 * matching Rust chrono_tz semantics:
 *  - Normal: exact single instant
 *  - Fall-back ambiguous hour: earliest instant (e.g. +02:00 on 2026-10-25 in Europe/Vienna)
 *  - Spring-forward gap: nudge forward +1 hour (e.g. 02:30 -> 03:30+02:00 on 2026-03-29)
 */
export function localInTzToUtc(
  local: LocalDateTime,
  ianaTz: string,
): { utcMs: number; offsetSec: number; effectiveLocal: LocalDateTime } {
  const naiveMs = localToNaiveMs(local);
  const offBefore = tzOffsetSecAtUtcMs(naiveMs - 18 * 3600 * 1000, ianaTz);
  const offAfter = tzOffsetSecAtUtcMs(naiveMs + 18 * 3600 * 1000, ianaTz);

  const candidates: Array<{ utcMs: number; offsetSec: number }> = [];
  const tried = new Set<number>();
  for (const off of [offBefore, offAfter]) {
    if (tried.has(off)) continue;
    tried.add(off);
    const u = naiveMs - off * 1000;
    const roundTrip = utcMsToLocalInTz(u, ianaTz);
    if (localEq(roundTrip, local)) {
      candidates.push({ utcMs: u, offsetSec: off });
    }
  }

  if (candidates.length > 0) {
    // Pick earliest instant on fall-back ambiguity
    candidates.sort((a, b) => a.utcMs - b.utcMs);
    return { ...candidates[0], effectiveLocal: local };
  }

  // Spring-forward gap: nudge forward 1 hour (matches Rust local_in_tz_to_utc)
  const shifted = naiveMsToLocal(naiveMs + 3600 * 1000);
  const shiftedNaive = localToNaiveMs(shifted);
  const offShifted = tzOffsetSecAtUtcMs(shiftedNaive - offAfter * 1000, ianaTz);
  const u = shiftedNaive - offShifted * 1000;
  return { utcMs: u, offsetSec: offShifted, effectiveLocal: shifted };
}

// --- Custom Intl-backed ICAL.Timezone for ical.js ---

class IntlIcalTimezone extends ICAL.Timezone {
  private readonly ianaTz: string;
  constructor(tzid: string, ianaTz: string) {
    super({ tzid });
    this.ianaTz = ianaTz;
  }
  override utcOffset(tt: ICAL.Time): number {
    const res = localInTzToUtc(
      {
        year: tt.year,
        month: tt.month,
        day: tt.day,
        hour: tt.hour,
        minute: tt.minute,
        second: tt.second,
      },
      this.ianaTz,
    );
    return res.offsetSec;
  }
}

function ensureTimezoneRegistered(tzid: string): void {
  if (!tzid || ICAL.TimezoneService.has(tzid)) return;
  const iana = resolveTz(tzid);
  if (iana) {
    ICAL.TimezoneService.register(new IntlIcalTimezone(tzid, iana), tzid);
  }
}

// --- DisplayZone & ISO Datetime Parsing ---

const ISO_DT_RE =
  /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?([Zz]|([+-])(\d{2}):?(\d{2}))$/;
const NAIVE_DT_RE = /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2})(?::(\d{2}))?$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function isValidYmd(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function isValidHms(h: number, mi: number, s: number): boolean {
  return h >= 0 && h <= 23 && mi >= 0 && mi <= 59 && s >= 0 && s <= 59;
}

export function parseIsoDatetime(
  raw: string,
): { utcMs: number; offsetSec: number; isZulu: boolean } | null {
  const m = ISO_DT_RE.exec(raw.trim());
  if (!m) return null;
  const y = Number(m[1]),
    mo = Number(m[2]),
    d = Number(m[3]);
  const h = Number(m[4]),
    mi = Number(m[5]),
    s = m[6] ? Number(m[6]) : 0;
  if (!isValidYmd(y, mo, d) || !isValidHms(h, mi, s)) return null;
  const isZulu = m[7].toUpperCase() === "Z";
  let offsetSec = 0;
  if (!isZulu) {
    const sign = m[8] === "-" ? -1 : 1;
    const oh = Number(m[9]),
      om = Number(m[10]);
    if (oh > 23 || om > 59) return null;
    offsetSec = sign * (oh * 3600 + om * 60);
  }
  const utcMs = Date.UTC(y, mo - 1, d, h, mi, s) - offsetSec * 1000;
  return { utcMs, offsetSec, isZulu };
}

export function displayZoneFromTzName(name: string): DisplayZone {
  if (!isValidIanaTz(name)) {
    throw new ProviderError("INVALID_INPUT", `Unknown IANA timeZone \`${name}\``);
  }
  return { kind: "tz", tz: name };
}

export function displayZoneFromIsoOffset(raw: string): DisplayZone | undefined {
  const trimmed = raw.trim();
  if (trimmed.endsWith("Z") || trimmed.endsWith("z")) return undefined;
  const parsed = parseIsoDatetime(trimmed);
  if (!parsed) return undefined;
  return { kind: "offset", offsetSec: parsed.offsetSec };
}

export function displayZoneLocalToUtcMs(zone: DisplayZone, local: LocalDateTime): number {
  if (zone.kind === "tz") {
    return localInTzToUtc(local, zone.tz).utcMs;
  }
  return localToNaiveMs(local) - zone.offsetSec * 1000;
}

export function displayZoneFormatUtc(zone: DisplayZone, utcMs: number): string {
  if (zone.kind === "tz") {
    const local = utcMsToLocalInTz(utcMs, zone.tz);
    const off = tzOffsetSecAtUtcMs(utcMs, zone.tz);
    return `${formatLocalIso(local)}${formatOffset(off)}`;
  }
  const shifted = naiveMsToLocal(utcMs + zone.offsetSec * 1000);
  return `${formatLocalIso(shifted)}${formatOffset(zone.offsetSec)}`;
}

// --- EventTime Operations ---

export function isAllDay(t: EventTime): boolean {
  return t.kind === "date";
}

export function eventTimeToUtcMs(t: EventTime, zone?: DisplayZone): number {
  switch (t.kind) {
    case "date": {
      const local: LocalDateTime = { ...t.date, hour: 0, minute: 0, second: 0 };
      return zone ? displayZoneLocalToUtcMs(zone, local) : localToNaiveMs(local);
    }
    case "utc":
      return t.utcMs;
    case "zoned": {
      const iana = resolveTz(t.tz);
      return iana ? localInTzToUtc(t.local, iana).utcMs : localToNaiveMs(t.local);
    }
    case "floating":
      return zone ? displayZoneLocalToUtcMs(zone, t.local) : localToNaiveMs(t.local);
  }
}

export function formatEventTimeIso(t: EventTime, zone?: DisplayZone): string {
  switch (t.kind) {
    case "date":
      return formatDateIso(t.date);
    case "utc":
      return zone ? displayZoneFormatUtc(zone, t.utcMs) : formatUtcIso(t.utcMs);
    case "zoned": {
      const iana = resolveTz(t.tz);
      if (iana) {
        const res = localInTzToUtc(t.local, iana);
        return `${formatLocalIso(res.effectiveLocal)}${formatOffset(res.offsetSec)}`;
      }
      return formatLocalIso(t.local);
    }
    case "floating":
      if (zone) {
        return displayZoneFormatUtc(zone, displayZoneLocalToUtcMs(zone, t.local));
      }
      return formatLocalIso(t.local);
  }
}

export function eventTimeLocalDate(t: EventTime): LocalDate {
  switch (t.kind) {
    case "date":
      return t.date;
    case "utc": {
      const d = new Date(t.utcMs);
      return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
    }
    case "zoned":
    case "floating":
      return { year: t.local.year, month: t.local.month, day: t.local.day };
  }
}

export function recurrenceKey(t: EventTime): string {
  if (t.kind === "date") return formatDateBasic(t.date);
  return formatUtcBasic(eventTimeToUtcMs(t));
}

export function recurrenceHandleKey(t: EventTime): string {
  if (t.kind === "date") return formatDateIso(t.date);
  return formatUtcIso(eventTimeToUtcMs(t));
}

export function matchTemplate(t: EventTime, template: EventTime): EventTime {
  switch (template.kind) {
    case "date":
      if (t.kind === "date") return t;
      return {
        kind: "date",
        date: eventTimeLocalDate({ kind: "utc", utcMs: eventTimeToUtcMs(t) }),
      };
    case "utc":
      return { kind: "utc", utcMs: eventTimeToUtcMs(t) };
    case "zoned": {
      const iana = resolveTz(template.tz);
      if (iana) {
        const local = utcMsToLocalInTz(eventTimeToUtcMs(t), iana);
        return { kind: "zoned", local, tz: template.tz };
      }
      return { kind: "utc", utcMs: eventTimeToUtcMs(t) };
    }
    case "floating":
      if (t.kind === "floating") return t;
      if (t.kind === "zoned") return { kind: "floating", local: t.local };
      return { kind: "floating", local: naiveMsToLocal(eventTimeToUtcMs(t)) };
  }
}

export function addDurationMs(t: EventTime, durMs: number): EventTime {
  switch (t.kind) {
    case "date": {
      const days = Math.max(1, Math.trunc(durMs / 86_400_000));
      return { kind: "date", date: addDaysToDate(t.date, days) };
    }
    case "utc":
      return { kind: "utc", utcMs: t.utcMs + durMs };
    case "zoned": {
      const iana = resolveTz(t.tz);
      if (iana) {
        const endUtc = localInTzToUtc(t.local, iana).utcMs + durMs;
        return { kind: "zoned", local: utcMsToLocalInTz(endUtc, iana), tz: t.tz };
      }
      return { kind: "zoned", local: naiveMsToLocal(localToNaiveMs(t.local) + durMs), tz: t.tz };
    }
    case "floating":
      return { kind: "floating", local: naiveMsToLocal(localToNaiveMs(t.local) + durMs) };
  }
}

export function parseUserTime(
  value: string,
  allDay?: boolean,
  timeZone?: string,
): EventTime {
  const v = value.trim();
  if (!v) throw new ProviderError("INVALID_INPUT", "Time value is required");

  if (allDay === true || DATE_RE.test(v)) {
    const datePart = v.slice(0, 10);
    const m = DATE_RE.exec(datePart);
    if (!m) throw new ProviderError("INVALID_INPUT", "All-day date must be YYYY-MM-DD");
    const year = Number(m[1]),
      month = Number(m[2]),
      day = Number(m[3]);
    if (!isValidYmd(year, month, day)) {
      throw new ProviderError("INVALID_INPUT", "All-day date must be YYYY-MM-DD");
    }
    return { kind: "date", date: { year, month, day } };
  }

  if (timeZone !== undefined && !isValidIanaTz(timeZone)) {
    throw new ProviderError("INVALID_INPUT", `Unknown IANA timeZone \`${timeZone}\``);
  }

  const iso = parseIsoDatetime(v);
  if (iso) {
    if (timeZone) {
      return { kind: "zoned", local: utcMsToLocalInTz(iso.utcMs, timeZone), tz: timeZone };
    }
    return { kind: "utc", utcMs: iso.utcMs };
  }

  const nm = NAIVE_DT_RE.exec(v);
  if (!nm) {
    throw new ProviderError(
      "INVALID_INPUT",
      "Timestamp must be ISO 8601 with offset (e.g. 2026-12-02T10:00:00+01:00 or Z), local ISO with timeZone, or YYYY-MM-DD for all-day",
    );
  }
  const year = Number(nm[1]),
    month = Number(nm[2]),
    day = Number(nm[3]);
  const hour = Number(nm[4]),
    minute = Number(nm[5]),
    second = nm[6] ? Number(nm[6]) : 0;
  if (!isValidYmd(year, month, day) || !isValidHms(hour, minute, second)) {
    throw new ProviderError("INVALID_INPUT", "Invalid timestamp");
  }
  if (!timeZone) {
    throw new ProviderError(
      "INVALID_INPUT",
      "Local datetime without offset requires an IANA timeZone (e.g. Europe/Vienna)",
    );
  }
  return { kind: "zoned", local: { year, month, day, hour, minute, second }, tz: timeZone };
}

export function parseWindowBound(raw: string, isEnd: boolean, zone?: DisplayZone): number {
  const iso = parseIsoDatetime(raw);
  if (iso) return iso.utcMs;

  if (zone) {
    const nm = NAIVE_DT_RE.exec(raw.trim());
    if (nm) {
      const local: LocalDateTime = {
        year: Number(nm[1]),
        month: Number(nm[2]),
        day: Number(nm[3]),
        hour: Number(nm[4]),
        minute: Number(nm[5]),
        second: nm[6] ? Number(nm[6]) : 0,
      };
      if (
        isValidYmd(local.year, local.month, local.day) &&
        isValidHms(local.hour, local.minute, local.second)
      ) {
        return displayZoneLocalToUtcMs(zone, local);
      }
    }
  }

  const dm = DATE_RE.exec(raw.trim());
  if (dm) {
    const year = Number(dm[1]),
      month = Number(dm[2]),
      day = Number(dm[3]);
    if (isValidYmd(year, month, day)) {
      const local: LocalDateTime = isEnd
        ? { year, month, day, hour: 23, minute: 59, second: 59 }
        : { year, month, day, hour: 0, minute: 0, second: 0 };
      return zone ? displayZoneLocalToUtcMs(zone, local) : localToNaiveMs(local);
    }
  }

  throw new ProviderError(
    "INVALID_INPUT",
    "Date window bounds must be ISO 8601 (YYYY-MM-DD or YYYY-MM-DDTHH:MM:SSZ/+offset)",
  );
}

// --- ICAL.Time <-> EventTime Conversion ---

function icalTimeToEventTime(t: ICAL.Time, rawTzid?: string): EventTime {
  if (t.isDate) {
    return { kind: "date", date: { year: t.year, month: t.month, day: t.day } };
  }
  if (t.zone === ICAL.Timezone.utcTimezone || t.zone?.tzid === "Z") {
    return {
      kind: "utc",
      utcMs: Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute, t.second),
    };
  }
  const tz = rawTzid || (t.zone && t.zone !== ICAL.Timezone.localTimezone ? t.zone.tzid : undefined);
  const local: LocalDateTime = {
    year: t.year,
    month: t.month,
    day: t.day,
    hour: t.hour,
    minute: t.minute,
    second: t.second,
  };
  if (tz) {
    return { kind: "zoned", local, tz };
  }
  return { kind: "floating", local };
}

function propToEventTime(prop: ICAL.Property | null): EventTime | null {
  if (!prop) return null;
  const tzid = prop.getParameter("tzid") as string | undefined;
  const val = prop.getFirstValue();
  if (val instanceof ICAL.Time) {
    return icalTimeToEventTime(val, tzid);
  }
  return null;
}

function eventTimeToIcalProp(name: string, t: EventTime): ICAL.Property {
  const prop = new ICAL.Property(name.toLowerCase());
  switch (t.kind) {
    case "date": {
      // `ical.js` automatically serializes `;VALUE=DATE` when an `ICAL.Time` with `isDate: true`
      // is assigned to a date-time property (DTSTART/DTEND/EXDATE/RECURRENCE-ID).
      const it = new ICAL.Time(
        { year: t.date.year, month: t.date.month, day: t.date.day, isDate: true },
        ICAL.Timezone.localTimezone,
      );
      prop.setValue(it);
      break;
    }
    case "utc": {
      const d = new Date(t.utcMs);
      const it = new ICAL.Time(
        {
          year: d.getUTCFullYear(),
          month: d.getUTCMonth() + 1,
          day: d.getUTCDate(),
          hour: d.getUTCHours(),
          minute: d.getUTCMinutes(),
          second: d.getUTCSeconds(),
          isDate: false,
        },
        ICAL.Timezone.utcTimezone,
      );
      prop.setValue(it);
      break;
    }
    case "zoned": {
      ensureTimezoneRegistered(t.tz);
      prop.setParameter("tzid", t.tz);
      const zone = ICAL.TimezoneService.get(t.tz) ?? ICAL.Timezone.localTimezone;
      const it = new ICAL.Time(
        {
          year: t.local.year,
          month: t.local.month,
          day: t.local.day,
          hour: t.local.hour,
          minute: t.local.minute,
          second: t.local.second,
          isDate: false,
        },
        zone,
      );
      prop.setValue(it);
      break;
    }
    case "floating": {
      const it = new ICAL.Time(
        {
          year: t.local.year,
          month: t.local.month,
          day: t.local.day,
          hour: t.local.hour,
          minute: t.local.minute,
          second: t.local.second,
          isDate: false,
        },
        ICAL.Timezone.localTimezone,
      );
      prop.setValue(it);
      break;
    }
  }
  return prop;
}

function setSingleProp(comp: ICAL.Component, prop: ICAL.Property): void {
  comp.removeAllProperties(prop.name);
  comp.addProperty(prop);
}

// --- RRULE Validation & Normalization (exact parity with rrule.rs) ---

const ALLOWED_RRULE_KEYS = new Set([
  "FREQ",
  "INTERVAL",
  "COUNT",
  "UNTIL",
  "BYDAY",
  "BYMONTHDAY",
  "BYMONTH",
  "WKST",
  "BYSETPOS",
  "BYYEARDAY",
  "BYWEEKNO",
  "BYHOUR",
  "BYMINUTE",
  "BYSECOND",
]);
const ALLOWED_FREQS = new Set(["DAILY", "WEEKLY", "MONTHLY", "YEARLY"]);
const ALLOWED_WEEKDAYS = new Set(["MO", "TU", "WE", "TH", "FR", "SA", "SU"]);

function isValidByDayToken(tok: string): boolean {
  const t = tok.trim().toUpperCase();
  if (t.length < 2) return false;
  const wd = t.slice(-2);
  if (!ALLOWED_WEEKDAYS.has(wd)) return false;
  const prefix = t.slice(0, -2);
  if (!prefix) return true;
  if (!/^[+-]?\d+$/.test(prefix)) return false;
  const n = Number(prefix);
  return n !== 0 && Math.abs(n) <= 53;
}

export function validateRruleString(raw: string): string {
  let cleaned = raw.trim();
  if (cleaned.toUpperCase().startsWith("RRULE:")) {
    cleaned = cleaned.slice(6).trim();
  }
  if (!cleaned || cleaned.length > 250 || hasInvalidRruleChars(cleaned)) {
    throw new ProviderError("INVALID_INPUT", "Invalid rrule string");
  }
  const upper = cleaned.toUpperCase();
  let hasFreq = false;
  for (const part of upper.split(";")) {
    if (!part) throw new ProviderError("INVALID_INPUT", "Invalid rrule string");
    const eq = part.indexOf("=");
    if (eq <= 0) throw new ProviderError("INVALID_INPUT", "Invalid rrule string");
    const k = part.slice(0, eq);
    const v = part.slice(eq + 1);
    if (!ALLOWED_RRULE_KEYS.has(k) || !v || !/^[A-Z0-9,+-]+$/.test(v)) {
      throw new ProviderError(
        "INVALID_INPUT",
        "Invalid rrule; expected RFC 5545 RRULE (e.g. FREQ=WEEKLY;BYDAY=MO,WE)",
      );
    }
    if (k === "FREQ") {
      if (!ALLOWED_FREQS.has(v)) throw new ProviderError("INVALID_INPUT", "Invalid rrule FREQ");
      hasFreq = true;
    } else if (k === "INTERVAL") {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1 || n > 1000) {
        throw new ProviderError("INVALID_INPUT", "Invalid rrule INTERVAL");
      }
    } else if (k === "COUNT") {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1 || n > 10000) {
        throw new ProviderError("INVALID_INPUT", "Invalid rrule COUNT");
      }
    } else if (k === "BYDAY") {
      for (const tok of v.split(",")) {
        if (!isValidByDayToken(tok)) {
          throw new ProviderError("INVALID_INPUT", "Invalid rrule BYDAY");
        }
      }
    } else if (k === "BYMONTHDAY") {
      for (const tok of v.split(",")) {
        const n = Number(tok);
        if (!Number.isInteger(n) || n === 0 || Math.abs(n) > 31) {
          throw new ProviderError("INVALID_INPUT", "Invalid rrule BYMONTHDAY");
        }
      }
    } else if (k === "BYMONTH") {
      for (const tok of v.split(",")) {
        const n = Number(tok);
        if (!Number.isInteger(n) || n < 1 || n > 12) {
          throw new ProviderError("INVALID_INPUT", "Invalid rrule BYMONTH");
        }
      }
    } else if (k === "BYSETPOS") {
      for (const tok of v.split(",")) {
        const n = Number(tok);
        if (!Number.isInteger(n) || n === 0 || Math.abs(n) > 366) {
          throw new ProviderError("INVALID_INPUT", "Invalid rrule BYSETPOS");
        }
      }
    } else if (k === "WKST") {
      if (!ALLOWED_WEEKDAYS.has(v)) throw new ProviderError("INVALID_INPUT", "Invalid rrule WKST");
    } else if (k === "UNTIL") {
      if (!/^\d{8}(T\d{6}Z?)?$/.test(v)) {
        throw new ProviderError("INVALID_INPUT", "Invalid rrule UNTIL");
      }
    }
  }
  if (!hasFreq) {
    throw new ProviderError(
      "INVALID_INPUT",
      "Invalid rrule; expected RFC 5545 RRULE (e.g. FREQ=WEEKLY;BYDAY=MO,WE)",
    );
  }
  try {
    ICAL.Recur.fromString(upper);
  } catch {
    throw new ProviderError(
      "INVALID_INPUT",
      "Invalid rrule; expected RFC 5545 RRULE (e.g. FREQ=WEEKLY;BYDAY=MO,WE)",
    );
  }
  return upper;
}

export function normalizeRrule(value: unknown): string {
  if (typeof value === "string") {
    return validateRruleString(value);
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ProviderError(
      "INVALID_INPUT",
      "rrule must be an RRULE string or structured object",
    );
  }
  const obj = value as Record<string, unknown>;
  const freqRaw = typeof obj.freq === "string" ? obj.freq.trim().toUpperCase() : "";
  if (!ALLOWED_FREQS.has(freqRaw)) {
    throw new ProviderError(
      "INVALID_INPUT",
      "rrule.freq must be daily, weekly, monthly, or yearly",
    );
  }
  const parts: string[] = [`FREQ=${freqRaw}`];
  if (obj.interval !== undefined && obj.interval !== null) {
    const n = Number(obj.interval);
    if (!Number.isInteger(n) || n < 1 || n > 1000) {
      throw new ProviderError("INVALID_INPUT", "rrule.interval must be 1..1000");
    }
    if (n > 1) parts.push(`INTERVAL=${n}`);
  }
  if (obj.count !== undefined && obj.count !== null) {
    const n = Number(obj.count);
    if (!Number.isInteger(n) || n < 1 || n > 10000) {
      throw new ProviderError("INVALID_INPUT", "rrule.count must be 1..10000");
    }
    parts.push(`COUNT=${n}`);
  }
  if (typeof obj.until === "string") {
    const u = obj.until.trim();
    if (DATE_RE.test(u)) {
      parts.push(`UNTIL=${u.replace(/-/g, "")}T235959Z`);
    } else {
      const dt = parseIsoDatetime(u);
      if (!dt) throw new ProviderError("INVALID_INPUT", "Invalid rrule.until timestamp");
      parts.push(`UNTIL=${formatUtcBasic(dt.utcMs)}`);
    }
  }
  if (Array.isArray(obj.byDay)) {
    const tokens: string[] = [];
    for (const item of obj.byDay) {
      if (typeof item !== "string") {
        throw new ProviderError("INVALID_INPUT", "Invalid rrule.byDay item");
      }
      const tok = item.trim().toUpperCase();
      if (!isValidByDayToken(tok)) {
        throw new ProviderError("INVALID_INPUT", `Invalid rrule.byDay \`${tok}\``);
      }
      tokens.push(tok);
    }
    if (tokens.length > 0) parts.push(`BYDAY=${tokens.join(",")}`);
  }
  if (Array.isArray(obj.byMonthDay)) {
    const nums: string[] = [];
    for (const item of obj.byMonthDay) {
      const n = Number(item);
      if (!Number.isInteger(n) || n === 0 || Math.abs(n) > 31) {
        throw new ProviderError("INVALID_INPUT", "Invalid rrule.byMonthDay");
      }
      nums.push(String(n));
    }
    if (nums.length > 0) parts.push(`BYMONTHDAY=${nums.join(",")}`);
  }
  if (Array.isArray(obj.byMonth)) {
    const nums: string[] = [];
    for (const item of obj.byMonth) {
      const n = Number(item);
      if (!Number.isInteger(n) || n < 1 || n > 12) {
        throw new ProviderError("INVALID_INPUT", "Invalid rrule.byMonth");
      }
      nums.push(String(n));
    }
    if (nums.length > 0) parts.push(`BYMONTH=${nums.join(",")}`);
  }
  if (Array.isArray(obj.bySetPos)) {
    const nums: string[] = [];
    for (const item of obj.bySetPos) {
      const n = Number(item);
      if (!Number.isInteger(n) || n === 0 || Math.abs(n) > 366) {
        throw new ProviderError("INVALID_INPUT", "Invalid rrule.bySetPos");
      }
      nums.push(String(n));
    }
    if (nums.length > 0) parts.push(`BYSETPOS=${nums.join(",")}`);
  }
  return validateRruleString(parts.join(";"));
}

// --- Raw RRULE line extraction (preserves exact key order from source ICS) ---

function extractRawRrulesByUid(ics: string): Map<string, string> {
  const out = new Map<string, string>();
  const normalized = ics.replace(/\r\n/g, "\n");
  const unfolded: string[] = [];
  for (const raw of normalized.split("\n")) {
    const line = raw.replace(/\r$/, "");
    if ((line.startsWith(" ") || line.startsWith("\t")) && unfolded.length > 0) {
      unfolded[unfolded.length - 1] += line.slice(1);
    } else if (line.length > 0) {
      unfolded.push(line);
    }
  }
  let inVevent = false;
  let uid = "";
  let hasRecurrenceId = false;
  let rrule: string | undefined = undefined;
  for (const line of unfolded) {
    const upper = line.toUpperCase();
    if (upper === "BEGIN:VEVENT") {
      inVevent = true;
      uid = "";
      hasRecurrenceId = false;
      rrule = undefined;
    } else if (upper === "END:VEVENT") {
      if (inVevent && !hasRecurrenceId && rrule && !out.has(uid)) {
        out.set(uid, rrule);
      }
      inVevent = false;
    } else if (inVevent) {
      const colon = line.indexOf(":");
      if (colon <= 0) continue;
      const propName = line.slice(0, colon).split(";")[0].trim().toUpperCase();
      const val = line.slice(colon + 1).trim();
      if (propName === "UID") uid = val;
      else if (propName === "RECURRENCE-ID") hasRecurrenceId = true;
      else if (propName === "RRULE" && !rrule) rrule = val;
    }
  }
  return out;
}

// --- Parsing & Registering Timezones in an ICS Document ---

function parseIcsToComponent(ics: string): ICAL.Component {
  let jcal: unknown;
  try {
    jcal = ICAL.parse(ics);
  } catch (e) {
    throw new ProviderError("INVALID_INPUT", `Malformed iCalendar: ${(e as Error).message}`);
  }
  const comp = new ICAL.Component(jcal as unknown[]);
  if (comp.name !== "vcalendar") {
    throw new ProviderError("INVALID_INPUT", "Missing VCALENDAR component");
  }

  // Register IANA-backed timezones for any TZID present in VEVENTs/VTIMEZONEs;
  // fall back to embedded VTIMEZONE only when TZID is not a known IANA/alias zone.
  const vtzs = comp.getAllSubcomponents("vtimezone");
  for (const vtz of vtzs) {
    const tzid = vtz.getFirstPropertyValue("tzid") as string | null;
    if (!tzid) continue;
    if (resolveTz(tzid)) {
      ensureTimezoneRegistered(tzid);
    } else if (!ICAL.TimezoneService.has(tzid)) {
      ICAL.TimezoneService.register(new ICAL.Timezone(vtz), tzid);
    }
  }
  for (const vev of comp.getAllSubcomponents("vevent")) {
    for (const propName of ["dtstart", "dtend", "exdate", "rdate", "recurrence-id"]) {
      for (const p of vev.getAllProperties(propName)) {
        const tzid = p.getParameter("tzid") as string | undefined;
        if (tzid) ensureTimezoneRegistered(tzid);
      }
    }
  }
  // Re-parse after registering timezones so ICAL.Time instances bind to IntlIcalTimezone.
  return new ICAL.Component(ICAL.parse(ics));
}

// --- Extraction Helpers ---

function veventStartEnd(ev: ICAL.Component): [EventTime, EventTime] | null {
  const start = propToEventTime(ev.getFirstProperty("dtstart"));
  if (!start) return null;
  const endProp = ev.getFirstProperty("dtend");
  if (endProp) {
    const end = propToEventTime(endProp);
    if (!end) return null;
    return [start, end];
  }
  const durProp = ev.getFirstProperty("duration");
  if (durProp) {
    const dur = durProp.getFirstValue();
    if (dur instanceof ICAL.Duration) {
      return [start, addDurationMs(start, dur.toSeconds() * 1000)];
    }
  }
  if (isAllDay(start)) {
    return [start, addDurationMs(start, 86_400_000)];
  }
  return [start, start];
}

function veventAlarms(ev: ICAL.Component): number[] {
  const mins: number[] = [];
  for (const child of ev.getAllSubcomponents("valarm")) {
    const trig = child.getFirstProperty("trigger");
    if (!trig) continue;
    const val = trig.getFirstValue();
    if (val instanceof ICAL.Duration) {
      const m = Math.trunc(-val.toSeconds() / 60);
      if (m >= 0 && !mins.includes(m)) mins.push(m);
    }
  }
  mins.sort((a, b) => a - b);
  return mins;
}

function veventAttendees(ev: ICAL.Component): Attendee[] {
  const out: Attendee[] = [];
  for (const prop of ev.getAllProperties("attendee")) {
    const rawVal = String(prop.getFirstValue() ?? "").trim();
    const email = rawVal.replace(/^mailto:/i, "");
    if (!email) continue;
    const cn = prop.getParameter("cn") as string | undefined;
    const partstat = prop.getParameter("partstat") as string | undefined;
    const att: Attendee = { email };
    if (cn && cn.length > 0) att.name = cn;
    if (partstat && partstat.length > 0) att.status = partstat.toLowerCase();
    out.push(att);
  }
  return out;
}

function isCancelled(ev: ICAL.Component): boolean {
  const s = ev.getFirstPropertyValue("status");
  return typeof s === "string" && s.trim().toUpperCase() === "CANCELLED";
}

function collectTimeList(ev: ICAL.Component, propName: string): EventTime[] {
  const out: EventTime[] = [];
  for (const prop of ev.getAllProperties(propName)) {
    const tzid = prop.getParameter("tzid") as string | undefined;
    const vals = prop.getValues();
    for (const v of vals) {
      if (v instanceof ICAL.Time) {
        out.push(icalTimeToEventTime(v, tzid));
      }
    }
  }
  return out;
}

function collectExdates(ev: ICAL.Component): { keys: Set<string>; dates: Set<string> } {
  const keys = new Set<string>();
  const dates = new Set<string>();
  for (const t of collectTimeList(ev, "exdate")) {
    if (t.kind === "date") dates.add(formatDateBasic(t.date));
    keys.add(recurrenceKey(t));
  }
  return { keys, dates };
}

function overlapsWindow(
  start: EventTime,
  end: EventTime,
  fromMs: number,
  toMs: number,
  zone?: DisplayZone,
): boolean {
  if (start.kind === "date") {
    const eDate =
      end.kind === "date" && diffDays(end.date, start.date) > 0
        ? end.date
        : addDaysToDate(start.date, 1);
    const s = eventTimeToUtcMs({ kind: "date", date: start.date }, zone);
    const e = eventTimeToUtcMs({ kind: "date", date: eDate }, zone);
    return s < toMs && e > fromMs;
  }
  const s = eventTimeToUtcMs(start, zone);
  const e = eventTimeToUtcMs(end, zone);
  if (e <= s) return s >= fromMs && s < toMs;
  return s < toMs && e > fromMs;
}

function expandRruleWithIcalJs(
  start: EventTime,
  ruleStr: string,
  fromMs: number,
  toMs: number,
): EventTime[] {
  let recur: ICAL.Recur;
  try {
    recur = ICAL.Recur.fromString(ruleStr);
  } catch {
    return [start];
  }
  const dtstartProp = eventTimeToIcalProp("dtstart", start);
  const dtstart = dtstartProp.getFirstValue() as ICAL.Time;
  const it = recur.iterator(dtstart);

  const out: EventTime[] = [];
  const maxSteps = 20_000;
  const maxHits = 1_000;
  const tzParam = start.kind === "zoned" ? start.tz : undefined;

  for (let step = 0; step < maxSteps; step++) {
    const next = it.next();
    if (!next) break;
    const occ = icalTimeToEventTime(next, tzParam);
    const occUtc = eventTimeToUtcMs(occ);
    if (occUtc > toMs) break;
    if (occUtc >= fromMs) {
      out.push(occ);
      if (out.length >= maxHits) break;
    }
  }
  return out;
}

function veventToCalendarEvent(
  ev: ICAL.Component,
  start: EventTime,
  end: EventTime,
  recurring: boolean,
  recurrenceTime: EventTime | undefined,
  rruleOverride: string | undefined,
  zone?: DisplayZone,
): ExpandedCalendarEvent {
  const uid = String(ev.getFirstPropertyValue("uid") ?? "").trim();
  const title = String(ev.getFirstPropertyValue("summary") ?? "");
  const locationRaw = ev.getFirstPropertyValue("location");
  const location = typeof locationRaw === "string" && locationRaw.length > 0
    ? locationRaw
    : undefined;
  const notesRaw = ev.getFirstPropertyValue("description");
  const notes = typeof notesRaw === "string" && notesRaw.length > 0 ? notesRaw : undefined;
  const urlRaw = ev.getFirstPropertyValue("url");
  const url = typeof urlRaw === "string" && urlRaw.trim().length > 0 ? urlRaw.trim() : undefined;

  const transpRaw = ev.getFirstPropertyValue("transp");
  let availability: EventAvailability | undefined;
  if (typeof transpRaw === "string") {
    const up = transpRaw.trim().toUpperCase();
    if (up === "TRANSPARENT") availability = "free";
    else if (up === "OPAQUE") availability = "busy";
  }

  const rruleProp = ev.getFirstProperty("rrule");
  const rrule = rruleOverride ?? (rruleProp ? String(rruleProp.getFirstValue()).trim() : undefined);

  const timeZone = start.kind === "zoned" ? start.tz : undefined;
  const recurrenceId = recurrenceTime ? formatEventTimeIso(recurrenceTime, zone) : undefined;
  const recurrenceHandle = recurrenceTime ? recurrenceHandleKey(recurrenceTime) : undefined;

  return {
    uid,
    title,
    start: formatEventTimeIso(start, zone),
    end: formatEventTimeIso(end, zone),
    allDay: isAllDay(start),
    timeZone,
    location,
    notes,
    url,
    alarms: veventAlarms(ev),
    rrule,
    recurring,
    recurrenceId,
    recurrenceHandle,
    availability,
    attendees: veventAttendees(ev),
    sortStartUtcMs: eventTimeToUtcMs(start, zone),
  };
}

export function expandCalendarIn(
  ics: string,
  fromMs: number,
  toMs: number,
  zone?: DisplayZone,
): ExpandedCalendarEvent[] {
  const cal = parseIcsToComponent(ics);
  const rawRrules = extractRawRrulesByUid(ics);
  const byUid = new Map<string, { master: ICAL.Component | null; overrides: ICAL.Component[] }>();

  for (const child of cal.getAllSubcomponents("vevent")) {
    const uid = String(child.getFirstPropertyValue("uid") ?? "").trim();
    let entry = byUid.get(uid);
    if (!entry) {
      entry = { master: null, overrides: [] };
      byUid.set(uid, entry);
    }
    if (child.getFirstProperty("recurrence-id")) {
      entry.overrides.push(child);
    } else if (!entry.master) {
      entry.master = child;
    } else {
      // Server-expanded multiple VEVENTs without RECURRENCE-ID
      entry.overrides.push(child);
    }
  }

  const events: ExpandedCalendarEvent[] = [];

  for (const [uid, { master, overrides }] of byUid.entries()) {
    const overrideMap = new Map<string, ICAL.Component>();
    for (const ov of overrides) {
      const recTime = propToEventTime(ov.getFirstProperty("recurrence-id"));
      if (recTime) overrideMap.set(recurrenceKey(recTime), ov);
    }

    if (master) {
      const pair = veventStartEnd(master);
      if (!pair) continue;
      const [start, end] = pair;
      const rruleProp = master.getFirstProperty("rrule");
      const masterRrule = rruleProp
        ? (rawRrules.get(uid) ?? String(rruleProp.getFirstValue()).trim())
        : undefined;

      if (masterRrule) {
        const { keys: exKeys, dates: exDates } = collectExdates(master);
        const durMs = Math.max(0, eventTimeToUtcMs(end) - eventTimeToUtcMs(start));
        const occs = expandRruleWithIcalJs(
          start,
          masterRrule,
          fromMs - durMs - 86_400_000,
          toMs + 86_400_000,
        );
        const seenKeys = new Set(occs.map(recurrenceKey));
        for (const rdate of collectTimeList(master, "rdate")) {
          const k = recurrenceKey(rdate);
          if (!seenKeys.has(k)) {
            seenKeys.add(k);
            occs.push(rdate);
          }
        }
        for (const occStart of occs) {
          const key = recurrenceKey(occStart);
          if (exKeys.has(key) || exDates.has(formatDateBasic(eventTimeLocalDate(occStart)))) {
            continue;
          }
          if (overrideMap.has(key)) continue;

          let occEnd: EventTime;
          if (occStart.kind === "date") {
            const days =
              start.kind === "date" && end.kind === "date"
                ? Math.max(1, diffDays(end.date, start.date))
                : 1;
            occEnd = { kind: "date", date: addDaysToDate(occStart.date, days) };
          } else {
            occEnd = addDurationMs(occStart, durMs);
          }

          if (!isCancelled(master) && overlapsWindow(occStart, occEnd, fromMs, toMs, zone)) {
            events.push(
              veventToCalendarEvent(
                master,
                occStart,
                occEnd,
                true,
                occStart,
                masterRrule,
                zone,
              ),
            );
          }
        }

        for (const ov of overrides) {
          if (isCancelled(ov)) continue;
          const ovPair = veventStartEnd(ov);
          if (!ovPair) continue;
          const [ovStart, ovEnd] = ovPair;
          if (overlapsWindow(ovStart, ovEnd, fromMs, toMs, zone)) {
            const recTime = propToEventTime(ov.getFirstProperty("recurrence-id")) ?? ovStart;
            events.push(
              veventToCalendarEvent(ov, ovStart, ovEnd, true, recTime, masterRrule, zone),
            );
          }
        }
        continue;
      } else {
        const hasOverrides = overrides.length > 0;
        if (!isCancelled(master) && overlapsWindow(start, end, fromMs, toMs, zone)) {
          events.push(
            veventToCalendarEvent(master, start, end, hasOverrides, undefined, undefined, zone),
          );
        }
      }
    }

    for (const ov of overrides) {
      if (isCancelled(ov)) continue;
      const ovPair = veventStartEnd(ov);
      if (!ovPair) continue;
      const [ovStart, ovEnd] = ovPair;
      if (overlapsWindow(ovStart, ovEnd, fromMs, toMs, zone)) {
        const recTime = propToEventTime(ov.getFirstProperty("recurrence-id")) ?? undefined;
        events.push(
          veventToCalendarEvent(ov, ovStart, ovEnd, recTime !== undefined, recTime, undefined, zone),
        );
      }
    }
  }

  events.sort((a, b) => a.sortStartUtcMs - b.sortStartUtcMs);
  return events;
}

// --- Validation & Creation / Mutation ---

function nowUtcIcalTime(): ICAL.Time {
  const d = new Date();
  return new ICAL.Time(
    {
      year: d.getUTCFullYear(),
      month: d.getUTCMonth() + 1,
      day: d.getUTCDate(),
      hour: d.getUTCHours(),
      minute: d.getUTCMinutes(),
      second: d.getUTCSeconds(),
      isDate: false,
    },
    ICAL.Timezone.utcTimezone,
  );
}

function validateUid(uid: string): string {
  const t = uid.trim();
  if (!t || t.length > 255 || hasControlOrWhitespace(t)) {
    throw new ProviderError("INVALID_INPUT", "Invalid event UID");
  }
  return t;
}

export function validateIcsUrl(raw: string): string {
  const t = raw.trim();
  if (!t || t.length > 1000 || hasControlOrWhitespace(t)) {
    throw new ProviderError(
      "INVALID_INPUT",
      "`url` must not contain whitespace or control characters",
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(t);
  } catch {
    throw new ProviderError("INVALID_INPUT", "`url` must be a valid URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ProviderError("INVALID_INPUT", "`url` must use http or https");
  }
  return parsed.href;
}

function validateEventTimeForWrite(t: EventTime): void {
  if (t.kind === "zoned") {
    if (!t.tz || t.tz.length > 120 || hasInvalidTzidChars(t.tz)) {
      throw new ProviderError("INVALID_INPUT", "Invalid TZID in event time");
    }
  }
}

function makeValarm(minutesBefore: number): ICAL.Component {
  const alarm = new ICAL.Component(["valarm", [], []]);
  alarm.addPropertyWithValue("action", "DISPLAY");
  alarm.addPropertyWithValue("description", "Reminder");
  const triggerStr = minutesBefore === 0 ? "PT0S" : `-PT${minutesBefore}M`;
  const trigProp = new ICAL.Property("trigger");
  trigProp.setValue(ICAL.Duration.fromString(triggerStr));
  alarm.addProperty(trigProp);
  return alarm;
}

function applyFieldsToVevent(
  ev: ICAL.Component,
  fields: EventFields,
  isOverride: boolean,
): void {
  if (fields.start) validateEventTimeForWrite(fields.start);
  if (fields.end) validateEventTimeForWrite(fields.end);

  let validatedUrl: string | null | undefined = undefined;
  if (fields.url !== undefined) {
    validatedUrl = fields.url && fields.url.trim() ? validateIcsUrl(fields.url) : null;
  }

  let validatedRrule: string | null | undefined = undefined;
  if (!isOverride && fields.rrule !== undefined) {
    validatedRrule = fields.rrule && fields.rrule.trim()
      ? validateRruleString(fields.rrule)
      : null;
  }

  if (fields.title !== undefined) {
    ev.updatePropertyWithValue("summary", sanitizeText(fields.title));
  }
  if (fields.start) {
    setSingleProp(ev, eventTimeToIcalProp("dtstart", fields.start));
  }
  if (fields.end) {
    setSingleProp(ev, eventTimeToIcalProp("dtend", fields.end));
    ev.removeAllProperties("duration");
  }
  if (fields.location !== undefined) {
    if (fields.location && fields.location.length > 0) {
      ev.updatePropertyWithValue("location", sanitizeText(fields.location));
    } else {
      ev.removeAllProperties("location");
    }
  }
  if (fields.notes !== undefined) {
    if (fields.notes && fields.notes.length > 0) {
      ev.updatePropertyWithValue("description", sanitizeText(fields.notes));
    } else {
      ev.removeAllProperties("description");
    }
  }
  if (validatedUrl !== undefined) {
    if (validatedUrl) {
      ev.updatePropertyWithValue("url", validatedUrl);
    } else {
      ev.removeAllProperties("url");
    }
  }
  if (fields.availability !== undefined) {
    ev.updatePropertyWithValue(
      "transp",
      fields.availability === "free" ? "TRANSPARENT" : "OPAQUE",
    );
  }
  if (validatedRrule !== undefined) {
    if (validatedRrule) {
      const rp = new ICAL.Property("rrule");
      rp.setValue(ICAL.Recur.fromString(validatedRrule));
      setSingleProp(ev, rp);
    } else {
      ev.removeAllProperties("rrule");
    }
  }
  if (fields.alarms !== undefined) {
    ev.removeAllSubcomponents("valarm");
    for (const m of fields.alarms) {
      ev.addSubcomponent(makeValarm(m));
    }
  }

  const stamp = nowUtcIcalTime();
  ev.updatePropertyWithValue("dtstamp", stamp);
  ev.updatePropertyWithValue("last-modified", stamp);
  const prevSeq = Number(ev.getFirstPropertyValue("sequence") ?? -1);
  const nextSeq = (Number.isInteger(prevSeq) ? prevSeq : -1) + 1;
  ev.updatePropertyWithValue("sequence", nextSeq);
}

export function buildNewCalendar(uid: string, fields: EventFields): string {
  const cleanUid = validateUid(uid);
  if (!fields.start) throw new ProviderError("INVALID_INPUT", "`start` is required");
  if (!fields.end) throw new ProviderError("INVALID_INPUT", "`end` is required");
  if (eventTimeToUtcMs(fields.end) < eventTimeToUtcMs(fields.start)) {
    throw new ProviderError("INVALID_INPUT", "`end` must not be before `start`");
  }

  const cal = new ICAL.Component(["vcalendar", [], []]);
  cal.addPropertyWithValue("version", "2.0");
  cal.addPropertyWithValue("prodid", "-//Memore//CalDAV//EN");
  cal.addPropertyWithValue("calscale", "GREGORIAN");

  const ev = new ICAL.Component(["vevent", [], []]);
  const stamp = nowUtcIcalTime();
  ev.addPropertyWithValue("uid", cleanUid);
  ev.addPropertyWithValue("created", stamp);
  applyFieldsToVevent(ev, fields, false);
  cal.addSubcomponent(ev);
  return cal.toString() + "\r\n";
}

function shiftRecurrenceTime(t: EventTime, oldStart: EventTime, newStart: EventTime): EventTime {
  switch (newStart.kind) {
    case "date": {
      const oldD = eventTimeLocalDate(oldStart);
      const tD = eventTimeLocalDate(matchTemplate(t, oldStart));
      return { kind: "date", date: addDaysToDate(tD, diffDays(newStart.date, oldD)) };
    }
    case "zoned": {
      if (oldStart.kind === "date") {
        const tD = eventTimeLocalDate(matchTemplate(t, oldStart));
        const shiftedD = addDaysToDate(tD, diffDays(newStart.local, oldStart.date));
        return {
          kind: "zoned",
          local: {
            ...shiftedD,
            hour: newStart.local.hour,
            minute: newStart.local.minute,
            second: newStart.local.second,
          },
          tz: newStart.tz,
        };
      }
      const oldTpl = matchTemplate(oldStart, newStart);
      const tTpl = matchTemplate(t, newStart);
      const oldLocal = oldTpl.kind === "zoned" || oldTpl.kind === "floating"
        ? oldTpl.local
        : naiveMsToLocal(eventTimeToUtcMs(oldTpl));
      const tLocal = tTpl.kind === "zoned" || tTpl.kind === "floating"
        ? tTpl.local
        : naiveMsToLocal(eventTimeToUtcMs(tTpl));
      const deltaMs = localToNaiveMs(newStart.local) - localToNaiveMs(oldLocal);
      return {
        kind: "zoned",
        local: naiveMsToLocal(localToNaiveMs(tLocal) + deltaMs),
        tz: newStart.tz,
      };
    }
    case "utc": {
      if (oldStart.kind === "date") {
        const tD = eventTimeLocalDate(matchTemplate(t, oldStart));
        const newD = eventTimeLocalDate(newStart);
        const shiftedD = addDaysToDate(tD, diffDays(newD, oldStart.date));
        const nd = new Date(newStart.utcMs);
        return {
          kind: "utc",
          utcMs: Date.UTC(
            shiftedD.year,
            shiftedD.month - 1,
            shiftedD.day,
            nd.getUTCHours(),
            nd.getUTCMinutes(),
            nd.getUTCSeconds(),
          ),
        };
      }
      const deltaMs = newStart.utcMs - eventTimeToUtcMs(oldStart);
      return { kind: "utc", utcMs: eventTimeToUtcMs(t) + deltaMs };
    }
    case "floating": {
      if (oldStart.kind === "date") {
        const tD = eventTimeLocalDate(matchTemplate(t, oldStart));
        const shiftedD = addDaysToDate(tD, diffDays(newStart.local, oldStart.date));
        return {
          kind: "floating",
          local: {
            ...shiftedD,
            hour: newStart.local.hour,
            minute: newStart.local.minute,
            second: newStart.local.second,
          },
        };
      }
      const oldTpl = matchTemplate(oldStart, newStart);
      const tTpl = matchTemplate(t, newStart);
      const oldLocal = oldTpl.kind === "floating" || oldTpl.kind === "zoned"
        ? oldTpl.local
        : naiveMsToLocal(eventTimeToUtcMs(oldTpl));
      const tLocal = tTpl.kind === "floating" || tTpl.kind === "zoned"
        ? tTpl.local
        : naiveMsToLocal(eventTimeToUtcMs(tTpl));
      const deltaMs = localToNaiveMs(newStart.local) - localToNaiveMs(oldLocal);
      return { kind: "floating", local: naiveMsToLocal(localToNaiveMs(tLocal) + deltaMs) };
    }
  }
}

function matchesSeriesInstance(
  cand: EventTime,
  newStart: EventTime,
  newRrule?: string,
): boolean {
  if (!newRrule) return false;
  const candUtc = eventTimeToUtcMs(cand);
  if (candUtc < eventTimeToUtcMs(newStart)) return false;
  const occs = expandRruleWithIcalJs(
    newStart,
    newRrule,
    candUtc - 86_400_000,
    candUtc + 86_400_000,
  );
  const key = recurrenceKey(cand);
  return occs.some((occ) => recurrenceKey(occ) === key);
}

function reconcileSeriesOverridesAndExdates(
  cal: ICAL.Component,
  master: ICAL.Component,
  oldStart: EventTime,
  newStart: EventTime,
  newRrule?: string,
): void {
  const stamp = nowUtcIcalTime();
  const oldExdates = collectTimeList(master, "exdate");
  master.removeAllProperties("exdate");
  const keptExKeys = new Set<string>();
  for (const ex of oldExdates) {
    const shifted = shiftRecurrenceTime(ex, oldStart, newStart);
    const key = recurrenceKey(shifted);
    if (matchesSeriesInstance(shifted, newStart, newRrule) && !keptExKeys.has(key)) {
      keptExKeys.add(key);
      master.addProperty(eventTimeToIcalProp("exdate", shifted));
    }
  }

  const keptOvKeys = new Set<string>();
  const allVevents = cal.getAllSubcomponents("vevent");
  for (const child of allVevents) {
    if (child === master) continue;
    const recProp = child.getFirstProperty("recurrence-id");
    if (!recProp) continue;
    const recTime = propToEventTime(recProp);
    if (!recTime) {
      cal.removeSubcomponent(child);
      continue;
    }
    const shifted = shiftRecurrenceTime(recTime, oldStart, newStart);
    const key = recurrenceKey(shifted);
    if (
      matchesSeriesInstance(shifted, newStart, newRrule) &&
      !keptExKeys.has(key) &&
      !keptOvKeys.has(key)
    ) {
      keptOvKeys.add(key);
      setSingleProp(child, eventTimeToIcalProp("recurrence-id", shifted));
      child.updatePropertyWithValue("dtstamp", stamp);
      child.updatePropertyWithValue("last-modified", stamp);
    } else {
      cal.removeSubcomponent(child);
    }
  }
}

function resolveFieldsForTarget(
  fields: EventFields,
  existingStartEnd?: [EventTime, EventTime],
  tzTemplate?: EventTime,
): EventFields {
  const out: EventFields = { ...fields };
  if (fields.inheritTz && tzTemplate?.kind === "zoned") {
    if (out.start?.kind === "utc") out.start = matchTemplate(out.start, tzTemplate);
    if (out.end?.kind === "utc") out.end = matchTemplate(out.end, tzTemplate);
  }
  if (out.start && !out.end && existingStartEnd) {
    const [oldS, oldE] = existingStartEnd;
    if (out.start.kind === "date") {
      const days =
        oldS.kind === "date" && oldE.kind === "date"
          ? Math.max(1, diffDays(oldE.date, oldS.date))
          : 1;
      out.end = { kind: "date", date: addDaysToDate(out.start.date, days) };
    } else {
      const durMs = Math.max(0, eventTimeToUtcMs(oldE) - eventTimeToUtcMs(oldS));
      out.end = addDurationMs(out.start, durMs);
    }
  }
  return out;
}

export function patchCalendarWithHandle(
  ics: string,
  scope: EditScope,
  occurrenceStart: EventTime | undefined,
  fields: EventFields,
): { ics: string; occurrenceHandle: string | null } {
  const cal = parseIcsToComponent(ics);
  const vevents = cal.getAllSubcomponents("vevent");
  const master = vevents.find((c) => !c.getFirstProperty("recurrence-id")) ?? vevents[0];
  if (!master) {
    throw new ProviderError("NOT_FOUND", "No VEVENT found in calendar resource");
  }

  let occurrenceHandle: string | null = null;

  if (scope === "series") {
    const oldStartEnd = veventStartEnd(master) ?? undefined;
    const oldStart = oldStartEnd?.[0];
    const oldRruleProp = master.getFirstProperty("rrule");
    const oldRrule = oldRruleProp ? String(oldRruleProp.getFirstValue()).trim() : undefined;

    const effective = resolveFieldsForTarget(fields, oldStartEnd, oldStart);
    applyFieldsToVevent(master, effective, false);

    const newStartEnd = veventStartEnd(master);
    if (newStartEnd && eventTimeToUtcMs(newStartEnd[1]) < eventTimeToUtcMs(newStartEnd[0])) {
      throw new ProviderError("INVALID_INPUT", "`end` must not be before `start`");
    }
    const newStart = newStartEnd?.[0];
    const newRruleProp = master.getFirstProperty("rrule");
    const newRrule = newRruleProp ? String(newRruleProp.getFirstValue()).trim() : undefined;

    if (
      oldStart &&
      newStart &&
      (JSON.stringify(oldStart) !== JSON.stringify(newStart) || oldRrule !== newRrule)
    ) {
      reconcileSeriesOverridesAndExdates(cal, master, oldStart, newStart, newRrule);
    }
  } else {
    if (!occurrenceStart) {
      throw new ProviderError(
        "INVALID_INPUT",
        "occurrenceStart (or an occurrence eventId) is required when scope=occurrence",
      );
    }
    const masterPair = veventStartEnd(master);
    if (!masterPair) throw new ProviderError("INTERNAL", "Master event is missing DTSTART");
    const [masterStart, masterEnd] = masterPair;
    const recTime = matchTemplate(occurrenceStart, masterStart);
    const targetKey = recurrenceKey(recTime);
    occurrenceHandle = recurrenceHandleKey(recTime);

    const existingOv = vevents.find((c) => {
      const rt = propToEventTime(c.getFirstProperty("recurrence-id"));
      return rt !== null && recurrenceKey(rt) === targetKey;
    });

    if (existingOv) {
      const ovPair = veventStartEnd(existingOv) ?? undefined;
      const tzTpl = ovPair && ovPair[0].kind === "zoned" ? ovPair[0] : masterStart;
      const effective = resolveFieldsForTarget(fields, ovPair, tzTpl);
      applyFieldsToVevent(existingOv, effective, true);
      const updatedPair = veventStartEnd(existingOv);
      if (updatedPair && eventTimeToUtcMs(updatedPair[1]) < eventTimeToUtcMs(updatedPair[0])) {
        throw new ProviderError("INVALID_INPUT", "`end` must not be before `start`");
      }
    } else {
      // Deep clone master via jCal serialization
      const ov = new ICAL.Component(JSON.parse(JSON.stringify(master.toJSON())));
      ov.removeAllProperties("rrule");
      ov.removeAllProperties("exdate");
      ov.removeAllProperties("rdate");
      setSingleProp(ov, eventTimeToIcalProp("recurrence-id", recTime));

      const durMs = Math.max(0, eventTimeToUtcMs(masterEnd) - eventTimeToUtcMs(masterStart));
      let defaultEnd: EventTime;
      if (recTime.kind === "date") {
        const days =
          masterStart.kind === "date" && masterEnd.kind === "date"
            ? Math.max(1, diffDays(masterEnd.date, masterStart.date))
            : 1;
        defaultEnd = { kind: "date", date: addDaysToDate(recTime.date, days) };
      } else {
        defaultEnd = addDurationMs(recTime, durMs);
      }

      setSingleProp(ov, eventTimeToIcalProp("dtstart", recTime));
      setSingleProp(ov, eventTimeToIcalProp("dtend", defaultEnd));
      ov.removeAllProperties("duration");

      const effective = resolveFieldsForTarget(fields, [recTime, defaultEnd], masterStart);
      applyFieldsToVevent(ov, effective, true);
      const updatedPair = veventStartEnd(ov);
      if (updatedPair && eventTimeToUtcMs(updatedPair[1]) < eventTimeToUtcMs(updatedPair[0])) {
        throw new ProviderError("INVALID_INPUT", "`end` must not be before `start`");
      }
      cal.addSubcomponent(ov);
    }
  }

  return { ics: cal.toString() + "\r\n", occurrenceHandle };
}

export function deleteOccurrence(ics: string, occurrenceStart: EventTime): string {
  const cal = parseIcsToComponent(ics);
  const vevents = cal.getAllSubcomponents("vevent");
  const master = vevents.find((c) => !c.getFirstProperty("recurrence-id"));
  if (!master) {
    throw new ProviderError("NOT_FOUND", "No master VEVENT found in calendar resource");
  }
  const masterPair = veventStartEnd(master);
  if (!masterPair) throw new ProviderError("INTERNAL", "Master event is missing DTSTART");
  const [masterStart] = masterPair;

  const exTime = matchTemplate(occurrenceStart, masterStart);
  const targetKey = recurrenceKey(exTime);

  for (const child of vevents) {
    const rt = propToEventTime(child.getFirstProperty("recurrence-id"));
    if (rt && recurrenceKey(rt) === targetKey) {
      cal.removeSubcomponent(child);
    }
  }

  const { keys: existingKeys, dates: existingDates } = collectExdates(master);
  if (
    !existingKeys.has(targetKey) &&
    !existingDates.has(formatDateBasic(eventTimeLocalDate(exTime)))
  ) {
    master.addProperty(eventTimeToIcalProp("exdate", exTime));
  }

  const stamp = nowUtcIcalTime();
  master.updatePropertyWithValue("dtstamp", stamp);
  master.updatePropertyWithValue("last-modified", stamp);
  const prevSeq = Number(master.getFirstPropertyValue("sequence") ?? -1);
  master.updatePropertyWithValue("sequence", (Number.isInteger(prevSeq) ? prevSeq : -1) + 1);

  return cal.toString() + "\r\n";
}
