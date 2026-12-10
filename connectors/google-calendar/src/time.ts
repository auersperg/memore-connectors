import { ProviderOpError } from "./errors.ts";
import type { RruleInput, RruleSpec } from "./types.ts";

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_OFFSET_RE = /([Zz]|[+-]\d{2}:\d{2})$/;
const NAIVE_DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;
const VALID_BYDAY_RE = /^([+-]?[1-5]?)?(MO|TU|WE|TH|FR|SA|SU)$/;

export function validateTimeZone(tz: string): string {
  const trimmed = tz.trim();
  if (!trimmed) {
    throw new ProviderOpError("INVALID_INPUT", "`timeZone` must not be empty");
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: trimmed });
  } catch {
    throw new ProviderOpError("INVALID_INPUT", `Invalid IANA time zone: ${trimmed}`);
  }
  return trimmed;
}

export function extractIsoOffset(raw: string): string | undefined {
  const m = raw.trim().match(ISO_OFFSET_RE);
  if (!m) return undefined;
  return m[1].toUpperCase() === "Z" ? "UTC" : m[1];
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function isValidCalendarDate(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function addDaysToDateOnly(dateStr: string, days: number): string {
  const m = dateStr.match(DATE_ONLY_RE);
  if (!m) {
    throw new ProviderOpError("INVALID_INPUT", `Invalid date: ${dateStr}`);
  }
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (!isValidCalendarDate(y, mo, d)) {
    throw new ProviderOpError("INVALID_INPUT", `Invalid calendar date: ${dateStr}`);
  }
  const dt = new Date(Date.UTC(y, mo - 1, d + days));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

/** Parses a fixed offset string like `+02:00` or `-05:00` into offset minutes east of UTC. */
function parseFixedOffsetMinutes(offset: string): number | undefined {
  if (offset === "UTC" || offset === "Z") return 0;
  const m = offset.match(/^([+-])(\d{2}):(\d{2})$/);
  if (!m) return undefined;
  const sign = m[1] === "+" ? 1 : -1;
  const hh = Number(m[2]);
  const mm = Number(m[3]);
  if (hh > 23 || mm > 59) return undefined;
  return sign * (hh * 60 + mm);
}

/** Gets the UTC offset in minutes for an IANA time zone at the given UTC instant. */
function ianaOffsetMinutes(date: Date, tz: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? "0");
  const asUtc = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour") === 24 ? 0 : get("hour"),
    get("minute"),
    get("second"),
  );
  return Math.round((asUtc - date.getTime()) / 60_000);
}

/** Converts a local wall-clock datetime in `zone` (IANA or fixed offset) to UTC Date. */
export function localToUtc(
  y: number,
  mo: number,
  d: number,
  hh: number,
  mm: number,
  ss: number,
  zone?: string,
): Date {
  const guessMs = Date.UTC(y, mo - 1, d, hh, mm, ss);
  if (!zone || zone === "UTC") {
    return new Date(guessMs);
  }
  const fixed = parseFixedOffsetMinutes(zone);
  if (fixed !== undefined) {
    return new Date(guessMs - fixed * 60_000);
  }
  const off1 = ianaOffsetMinutes(new Date(guessMs), zone);
  const adj1 = guessMs - off1 * 60_000;
  const off2 = ianaOffsetMinutes(new Date(adj1), zone);
  return new Date(guessMs - off2 * 60_000);
}

/** Formats a UTC instant as ISO 8601 in an IANA timeZone, fixed offset, or UTC. */
export function formatInstantInZone(date: Date, zone?: string): string {
  if (!zone || zone === "UTC") {
    return date.toISOString().replace(".000Z", "Z");
  }
  const fixed = parseFixedOffsetMinutes(zone);
  if (fixed !== undefined) {
    const shifted = new Date(date.getTime() + fixed * 60_000);
    const sign = fixed >= 0 ? "+" : "-";
    const abs = Math.abs(fixed);
    const oh = pad2(Math.floor(abs / 60));
    const om = pad2(abs % 60);
    return `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${
      pad2(shifted.getUTCDate())
    }T${pad2(shifted.getUTCHours())}:${pad2(shifted.getUTCMinutes())}:${
      pad2(shifted.getUTCSeconds())
    }${sign}${oh}:${om}`;
  }
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  const h = get("hour") === "24" ? "00" : get("hour");
  const offMin = ianaOffsetMinutes(date, zone);
  const sign = offMin >= 0 ? "+" : "-";
  const abs = Math.abs(offMin);
  const oh = pad2(Math.floor(abs / 60));
  const om = pad2(abs % 60);
  return `${get("year")}-${get("month")}-${get("day")}T${h}:${get("minute")}:${get("second")}${sign}${oh}:${om}`;
}

export function parseWindowBound(raw: string, isEnd: boolean, displayZone?: string): Date {
  const trimmed = raw.trim();
  const dateOnly = trimmed.match(DATE_ONLY_RE);
  if (dateOnly) {
    const y = Number(dateOnly[1]);
    const mo = Number(dateOnly[2]);
    const d = Number(dateOnly[3]);
    if (!isValidCalendarDate(y, mo, d)) {
      throw new ProviderOpError("INVALID_INPUT", `Invalid date window bound: ${trimmed}`);
    }
    return isEnd
      ? localToUtc(y, mo, d, 23, 59, 59, displayZone)
      : localToUtc(y, mo, d, 0, 0, 0, displayZone);
  }
  if (ISO_OFFSET_RE.test(trimmed)) {
    const ms = Date.parse(trimmed);
    if (!Number.isFinite(ms)) {
      throw new ProviderOpError("INVALID_INPUT", `Invalid ISO 8601 timestamp: ${trimmed}`);
    }
    return new Date(ms);
  }
  const naive = trimmed.match(NAIVE_DATETIME_RE);
  if (naive && displayZone) {
    const y = Number(naive[1]);
    const mo = Number(naive[2]);
    const d = Number(naive[3]);
    const hh = Number(naive[4]);
    const mm = Number(naive[5]);
    const ss = Number(naive[6] ?? "0");
    if (!isValidCalendarDate(y, mo, d) || hh > 23 || mm > 59 || ss > 59) {
      throw new ProviderOpError("INVALID_INPUT", `Invalid datetime: ${trimmed}`);
    }
    return localToUtc(y, mo, d, hh, mm, ss, displayZone);
  }
  throw new ProviderOpError(
    "INVALID_INPUT",
    "Date window bounds must be ISO 8601 (YYYY-MM-DD or YYYY-MM-DDTHH:MM:SSZ/+offset)",
  );
}

export interface ParsedEventDateTime {
  allDay: boolean;
  date?: string;
  dateTime?: string;
  timeZone?: string;
  utcMs: number;
}

export function parseUserEventTime(
  raw: string,
  allDayHint?: boolean | null,
  timeZone?: string,
): ParsedEventDateTime {
  const trimmed = raw.trim();
  const dateOnly = trimmed.match(DATE_ONLY_RE);
  if (dateOnly) {
    const y = Number(dateOnly[1]);
    const mo = Number(dateOnly[2]);
    const d = Number(dateOnly[3]);
    if (!isValidCalendarDate(y, mo, d)) {
      throw new ProviderOpError("INVALID_INPUT", `Invalid date: ${trimmed}`);
    }
    if (allDayHint === false) {
      const utc = localToUtc(y, mo, d, 0, 0, 0, timeZone);
      return {
        allDay: false,
        dateTime: formatInstantInZone(utc, timeZone),
        timeZone,
        utcMs: utc.getTime(),
      };
    }
    return {
      allDay: true,
      date: trimmed,
      utcMs: Date.UTC(y, mo - 1, d),
    };
  }

  if (allDayHint === true) {
    const prefix = trimmed.slice(0, 10);
    if (DATE_ONLY_RE.test(prefix)) {
      const m = prefix.match(DATE_ONLY_RE)!;
      const y = Number(m[1]);
      const mo = Number(m[2]);
      const d = Number(m[3]);
      if (isValidCalendarDate(y, mo, d)) {
        return { allDay: true, date: prefix, utcMs: Date.UTC(y, mo - 1, d) };
      }
    }
    throw new ProviderOpError("INVALID_INPUT", "All-day event dates must be YYYY-MM-DD");
  }

  if (ISO_OFFSET_RE.test(trimmed)) {
    const ms = Date.parse(trimmed);
    if (!Number.isFinite(ms)) {
      throw new ProviderOpError("INVALID_INPUT", `Invalid ISO 8601 datetime: ${trimmed}`);
    }
    return {
      allDay: false,
      dateTime: timeZone ? formatInstantInZone(new Date(ms), timeZone) : trimmed,
      timeZone,
      utcMs: ms,
    };
  }

  const naive = trimmed.match(NAIVE_DATETIME_RE);
  if (naive) {
    const y = Number(naive[1]);
    const mo = Number(naive[2]);
    const d = Number(naive[3]);
    const hh = Number(naive[4]);
    const mm = Number(naive[5]);
    const ss = Number(naive[6] ?? "0");
    if (!isValidCalendarDate(y, mo, d) || hh > 23 || mm > 59 || ss > 59) {
      throw new ProviderOpError("INVALID_INPUT", `Invalid datetime: ${trimmed}`);
    }
    if (!timeZone) {
      throw new ProviderOpError(
        "INVALID_INPUT",
        "Local datetime without offset requires `timeZone`",
      );
    }
    const utc = localToUtc(y, mo, d, hh, mm, ss, timeZone);
    return {
      allDay: false,
      dateTime: formatInstantInZone(utc, timeZone),
      timeZone,
      utcMs: utc.getTime(),
    };
  }

  throw new ProviderOpError("INVALID_INPUT", `Invalid event start/end time: ${trimmed}`);
}

/** Normalizes string or structured `RruleInput` to a canonical `RRULE:...` line (or `null` when clearing). */
export function normalizeRrule(input: RruleInput): string | null {
  if (typeof input === "string") {
    const trimmed = input.trim();
    if (!trimmed) return null;
    if (/[\r\n]/.test(trimmed) || trimmed.length > 500) {
      throw new ProviderOpError("INVALID_INPUT", "Invalid `rrule` string");
    }
    const body = trimmed.toUpperCase().startsWith("RRULE:") ? trimmed.slice(6).trim() : trimmed;
    if (!/^FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)(;[A-Z]+=[A-Z0-9,+-]+)*$/i.test(body)) {
      throw new ProviderOpError("INVALID_INPUT", `Invalid RFC 5545 RRULE: ${trimmed}`);
    }
    return `RRULE:${body.toUpperCase()}`;
  }

  const spec = input as RruleSpec;
  const freq = String(spec.freq ?? "").toUpperCase();
  if (!["DAILY", "WEEKLY", "MONTHLY", "YEARLY"].includes(freq)) {
    throw new ProviderOpError("INVALID_INPUT", "`rrule.freq` must be daily, weekly, monthly, or yearly");
  }
  const parts: string[] = [`FREQ=${freq}`];

  if (spec.interval !== undefined && spec.interval !== null) {
    if (!Number.isInteger(spec.interval) || spec.interval < 1 || spec.interval > 1000) {
      throw new ProviderOpError("INVALID_INPUT", "`rrule.interval` must be 1..1000");
    }
    if (spec.interval > 1) parts.push(`INTERVAL=${spec.interval}`);
  }
  if (spec.count !== undefined && spec.count !== null && spec.until) {
    throw new ProviderOpError("INVALID_INPUT", "`rrule` cannot specify both `count` and `until`");
  }
  if (spec.count !== undefined && spec.count !== null) {
    if (!Number.isInteger(spec.count) || spec.count < 1 || spec.count > 1000) {
      throw new ProviderOpError("INVALID_INPUT", "`rrule.count` must be 1..1000");
    }
    parts.push(`COUNT=${spec.count}`);
  }
  if (spec.until) {
    const u = spec.until.trim();
    const dateMatch = u.match(DATE_ONLY_RE);
    if (dateMatch) {
      parts.push(`UNTIL=${dateMatch[1]}${dateMatch[2]}${dateMatch[3]}T235959Z`);
    } else {
      const ms = Date.parse(u);
      if (!Number.isFinite(ms)) {
        throw new ProviderOpError("INVALID_INPUT", `Invalid \`rrule.until\`: ${u}`);
      }
      const d = new Date(ms);
      parts.push(
        `UNTIL=${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}T${
          pad2(d.getUTCHours())
        }${pad2(d.getUTCMinutes())}${pad2(d.getUTCSeconds())}Z`,
      );
    }
  }
  if (spec.byDay && spec.byDay.length > 0) {
    const days = spec.byDay.map((d) => {
      const up = d.trim().toUpperCase();
      if (!VALID_BYDAY_RE.test(up)) {
        throw new ProviderOpError("INVALID_INPUT", `Invalid \`rrule.byDay\` token: ${d}`);
      }
      return up;
    });
    parts.push(`BYDAY=${days.join(",")}`);
  }
  if (spec.byMonthDay && spec.byMonthDay.length > 0) {
    for (const md of spec.byMonthDay) {
      if (!Number.isInteger(md) || md === 0 || md < -31 || md > 31) {
        throw new ProviderOpError("INVALID_INPUT", `Invalid \`rrule.byMonthDay\`: ${md}`);
      }
    }
    parts.push(`BYMONTHDAY=${spec.byMonthDay.join(",")}`);
  }
  if (spec.byMonth && spec.byMonth.length > 0) {
    for (const mo of spec.byMonth) {
      if (!Number.isInteger(mo) || mo < 1 || mo > 12) {
        throw new ProviderOpError("INVALID_INPUT", `Invalid \`rrule.byMonth\`: ${mo}`);
      }
    }
    parts.push(`BYMONTH=${spec.byMonth.join(",")}`);
  }
  if (spec.bySetPos && spec.bySetPos.length > 0) {
    for (const sp of spec.bySetPos) {
      if (!Number.isInteger(sp) || sp === 0 || sp < -366 || sp > 366) {
        throw new ProviderOpError("INVALID_INPUT", `Invalid \`rrule.bySetPos\`: ${sp}`);
      }
    }
    parts.push(`BYSETPOS=${spec.bySetPos.join(",")}`);
  }
  return `RRULE:${parts.join(";")}`;
}

export function stripRrulePrefix(raw: string): string {
  return raw.toUpperCase().startsWith("RRULE:") ? raw.slice(6) : raw;
}
