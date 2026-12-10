// Unit tests for `caldav-calendar` (`calendar@1`) provider.
// Run with `deno test --allow-env tests/caldav_calendar_test.ts` inside `providers/packages/caldav-calendar`.

import {
  CaldavClient,
  DEFAULT_ICLOUD_BASE_URL,
  resolveBaseUrlFromConfig,
} from "../src/caldav_client.ts";
import {
  decodeCalendarId,
  decodeEventId,
  encodeCalendarId,
  encodeEventId,
  FoldedQuery,
  ProviderError,
} from "../src/handles.ts";
import {
  buildNewCalendar,
  deleteOccurrence,
  displayZoneFromIsoOffset,
  displayZoneFromTzName,
  expandCalendarIn,
  formatEventTimeIso,
  normalizeRrule,
  parseUserTime,
  parseWindowBound,
  patchCalendarWithHandle,
} from "../src/ical_engine.ts";

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

function assertEq<T>(actual: T, expected: T, msg: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) {
    throw new Error(`${msg}\n  actual:   ${a}\n  expected: ${e}`);
  }
}

function assertThrowsCode(fn: () => unknown, code: string, msg: string): void {
  try {
    fn();
  } catch (err) {
    if (err instanceof ProviderError && err.code === code) return;
    throw new Error(`${msg}: expected ProviderError(${code}), got ${String(err)}`);
  }
  throw new Error(`${msg}: expected ProviderError(${code}), but did not throw`);
}

Deno.test("config resolution supports iCloud preset and generic CalDAV", () => {
  assertEq(resolveBaseUrlFromConfig({}), DEFAULT_ICLOUD_BASE_URL, "empty config defaults to iCloud");
  assertEq(
    resolveBaseUrlFromConfig({ preset: "icloud" }),
    DEFAULT_ICLOUD_BASE_URL,
    "icloud preset",
  );
  assertEq(
    resolveBaseUrlFromConfig({
      preset: "generic",
      host: "dav.example.invalid",
      port: 8443,
      basePath: "/remote.php/dav/",
    }),
    "https://dav.example.invalid:8443/remote.php/dav/",
    "generic host+port+basePath",
  );
  assertEq(
    resolveBaseUrlFromConfig({ baseUrl: "http://127.0.0.1:18080/" }),
    "http://127.0.0.1:18080/",
    "explicit baseUrl",
  );
});

Deno.test("legacy calendarId and eventId handle parity and traversal checks", () => {
  const prod = new CaldavClient(DEFAULT_ICLOUD_BASE_URL);
  const home = "https://p42-caldav.icloud.com/1001/calendars/";
  const calHref = "https://p42-caldav.icloud.com/1001/calendars/personal/";

  const cid = encodeCalendarId(calHref);
  assertEq(
    decodeCalendarId(cid, home, prod.validateTargetUrl),
    calHref,
    "calendarId round-trip",
  );

  const eid = encodeEventId(calHref, "evt-1.ics", "2026-03-30T08:00:00Z");
  const dec = decodeEventId(eid, home, prod.validateTargetUrl);
  assertEq(dec.eventUrl, `${calHref}evt-1.ics`, "eventUrl");
  assertEq(dec.calHref, calHref, "calHref");
  assertEq(dec.embeddedRecId, "2026-03-30T08:00:00Z", "embeddedRecId");

  assertThrowsCode(
    () => decodeEventId(encodeEventId(calHref, "../other.ics", null), home, prod.validateTargetUrl),
    "INVALID_INPUT",
    "path traversal rejected",
  );
  assertThrowsCode(
    () =>
      decodeCalendarId(
        encodeCalendarId("https://p42-caldav.icloud.com/9999/calendars/other/"),
        home,
        prod.validateTargetUrl,
      ),
    "INVALID_INPUT",
    "other account rejected",
  );
});

Deno.test("SSRF and shard allowlist validation matches Rust DavClient", () => {
  const prod = new CaldavClient(DEFAULT_ICLOUD_BASE_URL);
  prod.validateTargetUrl(new URL("https://p99-caldav.icloud.com/1/calendars/"));
  prod.validateTargetUrl(new URL("https://p99-caldav.icloud.com:443/1/calendars/"));

  for (
    const bad of [
      "https://p99-caldav.icloud.com:8443/1/calendars/",
      "http://p99-caldav.icloud.com/1/calendars/",
      "https://user:pass@p99-caldav.icloud.com/1/calendars/",
      "https://evil.example/calendars/",
      "http://127.0.0.1:8080/",
    ]
  ) {
    assertThrowsCode(
      () => prod.validateTargetUrl(new URL(bad)),
      "UNAVAILABLE",
      `must reject ${bad}`,
    );
  }

  const local = new CaldavClient("http://127.0.0.1:18080");
  local.validateTargetUrl(new URL("http://127.0.0.1:18080/1001/calendars/"));
  assertThrowsCode(
    () => local.validateTargetUrl(new URL("http://127.0.0.1:18081/1001/calendars/")),
    "UNAVAILABLE",
    "must reject mismatched port",
  );
});

Deno.test("Intl timezone bridge matches DST spring-forward, fall-back, and aliases", () => {
  // Spring-forward gap: Europe/Vienna 2026-03-29 02:30 -> 03:30+02:00
  const gap = parseUserTime("2026-03-29T02:30:00", false, "Europe/Vienna");
  assertEq(formatEventTimeIso(gap), "2026-03-29T03:30:00+02:00", "spring-forward nudge");

  // Fall-back ambiguity: Europe/Vienna 2026-10-25 02:30 -> earliest (+02:00)
  const ambig = parseUserTime("2026-10-25T02:30:00", false, "Europe/Vienna");
  assertEq(formatEventTimeIso(ambig), "2026-10-25T02:30:00+02:00", "fall-back earliest");

  // Vendor-prefixed + Windows TZID aliases
  const ics = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "BEGIN:VEVENT",
    "UID:tz-alias-1",
    "SUMMARY:Vienna Standup",
    "DTSTART;TZID=/mozilla.org/20050126_1/Europe/Vienna:20260328T090000",
    "DTEND;TZID=/mozilla.org/20050126_1/Europe/Vienna:20260328T093000",
    "RRULE:FREQ=DAILY;COUNT=3",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");

  const occs = expandCalendarIn(
    ics,
    Date.parse("2026-03-27T00:00:00Z"),
    Date.parse("2026-04-01T00:00:00Z"),
  );
  assertEq(
    occs.map((e) => e.start),
    [
      "2026-03-28T09:00:00+01:00",
      "2026-03-29T09:00:00+02:00",
      "2026-03-30T09:00:00+02:00",
    ],
    "wall-clock preserved across DST transition",
  );
});

Deno.test("all-day boundary non-leakage with DisplayZone", () => {
  const ics = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "BEGIN:VEVENT",
    "UID:allday-1",
    "SUMMARY:Austrian Holiday",
    "DTSTART;VALUE=DATE:20260501",
    "DTEND;VALUE=DATE:20260502",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");

  const zone = displayZoneFromTzName("Europe/Vienna");
  const prevDayFrom = parseWindowBound("2026-04-30", false, zone);
  const prevDayTo = parseWindowBound("2026-04-30", true, zone);
  assertEq(
    expandCalendarIn(ics, prevDayFrom, prevDayTo, zone).length,
    0,
    "must not leak into previous local day",
  );

  const offsetZone = displayZoneFromIsoOffset("2026-05-01T00:00:00+02:00");
  const sameDayFrom = parseWindowBound("2026-05-01T00:00:00+02:00", false, offsetZone);
  const sameDayTo = parseWindowBound("2026-05-01T23:59:59+02:00", true, offsetZone);
  const hits = expandCalendarIn(ics, sameDayFrom, sameDayTo, offsetZone);
  assertEq(hits.length, 1, "matches exact day");
  assertEq(hits[0].start, "2026-05-01", "date start");
  assertEq(hits[0].end, "2026-05-02", "exclusive date end");
  assertEq(hits[0].allDay, true, "allDay flag");
});

Deno.test("recurrence overrides, EXDATE, series shift, alarms, and unknown props", () => {
  const baseIcs = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Apple Inc.//macOS 15//EN",
    "BEGIN:VEVENT",
    "UID:rec-1",
    "SUMMARY:Weekly Sync",
    "DTSTART;TZID=Europe/Vienna:20260323T100000",
    "DTEND;TZID=Europe/Vienna:20260323T110000",
    "RRULE:FREQ=WEEKLY;COUNT=4",
    "X-APPLE-STRUCTURED-LOCATION:geo:48.2082,16.3738",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");

  // Override 2nd occurrence (2026-03-30, after DST shift -> +02:00)
  const { ics: withOverride, occurrenceHandle } = patchCalendarWithHandle(
    baseIcs,
    "occurrence",
    parseUserTime("2026-03-30T08:00:00Z"),
    { title: "Weekly Sync (Moved)", inheritTz: true },
  );
  assertEq(occurrenceHandle, "2026-03-30T08:00:00Z", "occurrence handle");
  assert(withOverride.includes("X-APPLE-STRUCTURED-LOCATION"), "preserves X-APPLE prop");

  // Delete 3rd occurrence via EXDATE
  const withExdate = deleteOccurrence(withOverride, parseUserTime("2026-04-06T08:00:00Z"));
  const expanded = expandCalendarIn(
    withExdate,
    Date.parse("2026-03-20T00:00:00Z"),
    Date.parse("2026-04-20T00:00:00Z"),
  );
  assertEq(
    expanded.map((e) => [e.title, e.start]),
    [
      ["Weekly Sync", "2026-03-23T10:00:00+01:00"],
      ["Weekly Sync (Moved)", "2026-03-30T10:00:00+02:00"],
      ["Weekly Sync", "2026-04-13T10:00:00+02:00"],
    ],
    "override + EXDATE across DST",
  );

  // Build new event with structured RRULE, alarms [0, 15], availability free
  const rrule = normalizeRrule({ freq: "monthly", byDay: ["FR"], bySetPos: [-1], count: 2 });
  assertEq(rrule, "FREQ=MONTHLY;COUNT=2;BYDAY=FR;BYSETPOS=-1", "structured rrule");
  const built = buildNewCalendar("new-1", {
    title: "Release Freeze",
    start: parseUserTime("2026-01-30T16:00:00", false, "Europe/Vienna"),
    end: parseUserTime("2026-01-30T17:00:00", false, "Europe/Vienna"),
    alarms: [0, 15],
    rrule,
    availability: "free",
  });
  assert(built.includes("TRIGGER:PT0S"), "0-min alarm uses PT0S");
  assert(built.includes("TRIGGER:-PT15M"), "15-min alarm uses -PT15M");
  assert(built.includes("TRANSP:TRANSPARENT"), "free maps to TRANSPARENT");

  // All-day event emits single VALUE=DATE parameter (never duplicate VALUE=DATE;VALUE=DATE)
  const allday = buildNewCalendar("allday-1", {
    title: "Offsite",
    start: parseUserTime("2026-06-15", true),
    end: parseUserTime("2026-06-16", true),
  });
  assert(allday.includes("DTSTART;VALUE=DATE:20260615"), "single VALUE=DATE on DTSTART");
  assert(allday.includes("DTEND;VALUE=DATE:20260616"), "single VALUE=DATE on DTEND");
  assert(!allday.includes("VALUE=DATE;VALUE=DATE"), "must not duplicate VALUE=DATE");
});

Deno.test("FoldedQuery matches German umlauts, diacritics, and Cyrillic", () => {
  const fq = FoldedQuery.parse("Cafe Mueller Strasse елка");
  assert(fq !== null, "parsed FoldedQuery");
  assert(
    fq.matchesFields(["Café Müller", "Ringstraße 12", "Ёлка праздник"]),
    "folded match succeeds",
  );
});
