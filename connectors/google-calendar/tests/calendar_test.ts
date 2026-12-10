import type { CalendarV1Operations, ContractHandlers } from "../../../sdk/contracts.ts";
import {
  CALENDAR_CAPABILITIES,
  createCalendarHandlers,
} from "../src/main.ts";
import { ProviderOpError } from "../src/errors.ts";
import type { CallContext } from "../src/types.ts";

// Compile-time check that handlers satisfy `CalendarV1Operations` from the generated SDK.
const _typeCheck: ContractHandlers<CalendarV1Operations, CallContext> =
  createCalendarHandlers().handlers;
void _typeCheck;

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, val]) => [k, canonical(val)]),
    );
  }
  return v;
}

function assertEq<T>(actual: T, expected: T, msg?: string): void {
  const a = JSON.stringify(canonical(actual));
  const e = JSON.stringify(canonical(expected));
  if (a !== e) {
    throw new Error(`${msg ?? "assertEq"}: expected ${e}, got ${a}`);
  }
}

function makeCtx(token?: string, access: "read" | "write" = "write"): CallContext {
  const map = new Map<string, string>();
  if (token) map.set("access_token", token);
  return {
    signal: new AbortController().signal,
    access,
    secretMode: "process",
    secrets: {
      mode: "process",
      get: (k) => map.get(k),
      require: (k) => {
        const v = map.get(k);
        if (!v) throw new Error(`missing ${k}`);
        return v;
      },
      keys: () => [...map.keys()],
    },
  };
}

interface FakeCalendarState {
  calendars: Array<{
    id: string;
    summary: string;
    backgroundColor?: string;
    accessRole: string;
  }>;
  events: Map<string, Map<string, Record<string, unknown>>>;
  nextStatus?: number;
  nextReason?: string;
  lastAuth?: string | null;
  lastPatch?: { calendarId: string; eventId: string; body: Record<string, unknown> };
  deleted: Array<{ calendarId: string; eventId: string }>;
}

function startFakeGoogleCalendar() {
  const state: FakeCalendarState = {
    calendars: [
      { id: "primary", summary: "Personal", backgroundColor: "#0b8043", accessRole: "owner" },
      { id: "holidays@group.v.calendar.google.com", summary: "Holidays", accessRole: "reader" },
    ],
    events: new Map([
      [
        "primary",
        new Map<string, Record<string, unknown>>([
          [
            "evt-1",
            {
              id: "evt-1",
              summary: "Dentist Appointment",
              start: { dateTime: "2026-12-15T09:00:00Z", timeZone: "Europe/Vienna" },
              end: { dateTime: "2026-12-15T10:00:00Z", timeZone: "Europe/Vienna" },
              location: "Clinic 1",
              description: "Bring insurance card",
              source: { title: "Booking", url: "https://clinic.example.invalid/1" },
              reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 30 }] },
              transparency: "opaque",
              attendees: [
                { email: "dr@example.invalid", displayName: "Dr. Smith", responseStatus: "accepted" },
              ],
            },
          ],
          [
            "series-1",
            {
              id: "series-1",
              summary: "Weekly Sync",
              start: { dateTime: "2026-12-14T10:00:00Z", timeZone: "UTC" },
              end: { dateTime: "2026-12-14T10:30:00Z", timeZone: "UTC" },
              recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO"],
              transparency: "transparent",
            },
          ],
          [
            "series-1_20261221T100000Z",
            {
              id: "series-1_20261221T100000Z",
              recurringEventId: "series-1",
              originalStartTime: { dateTime: "2026-12-21T10:00:00Z" },
              summary: "Weekly Sync",
              start: { dateTime: "2026-12-21T10:00:00Z", timeZone: "UTC" },
              end: { dateTime: "2026-12-21T10:30:00Z", timeZone: "UTC" },
              transparency: "transparent",
            },
          ],
        ]),
      ],
      [
        "holidays@group.v.calendar.google.com",
        new Map<string, Record<string, unknown>>([
          [
            "hol-1",
            {
              id: "hol-1",
              summary: "Winter Holiday",
              start: { date: "2026-12-25" },
              end: { date: "2026-12-26" },
              transparency: "transparent",
            },
          ],
        ]),
      ],
    ]),
    deleted: [],
  };

  let seq = 100;
  const server = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen() {} }, async (req) => {
    state.lastAuth = req.headers.get("authorization");
    if (state.nextStatus) {
      const status = state.nextStatus;
      const reason = state.nextReason ?? "error";
      state.nextStatus = undefined;
      state.nextReason = undefined;
      return new Response(
        JSON.stringify({
          error: {
            code: status,
            message: "Forced fake error",
            errors: [{ reason, message: "Forced" }],
          },
        }),
        {
          status,
          headers: {
            "content-type": "application/json",
            ...(status === 429 ? { "retry-after": "12" } : {}),
          },
        },
      );
    }

    const url = new URL(req.url);
    const path = url.pathname;

    // GET /calendar/v3/users/me/calendarList
    if (req.method === "GET" && path === "/calendar/v3/users/me/calendarList") {
      return Response.json({ items: state.calendars });
    }

    // /calendar/v3/calendars/:calId/events/:eventId/instances
    const instMatch = path.match(/^\/calendar\/v3\/calendars\/([^/]+)\/events\/([^/]+)\/instances$/);
    if (req.method === "GET" && instMatch) {
      const calId = decodeURIComponent(instMatch[1]);
      const masterId = decodeURIComponent(instMatch[2]);
      const calMap = state.events.get(calId);
      const items = calMap
        ? [...calMap.values()].filter((e) => e.recurringEventId === masterId)
        : [];
      return Response.json({ items });
    }

    // /calendar/v3/calendars/:calId/events/:eventId
    const evMatch = path.match(/^\/calendar\/v3\/calendars\/([^/]+)\/events\/([^/]+)$/);
    if (evMatch) {
      const calId = decodeURIComponent(evMatch[1]);
      const eventId = decodeURIComponent(evMatch[2]);
      const calMap = state.events.get(calId);
      const existing = calMap?.get(eventId);
      if (!existing) {
        return new Response(JSON.stringify({ error: { code: 404, message: "Not found" } }), {
          status: 404,
          headers: { "content-type": "application/json" },
        });
      }
      if (req.method === "GET") {
        return Response.json(existing);
      }
      if (req.method === "PATCH") {
        const body = (await req.json()) as Record<string, unknown>;
        state.lastPatch = { calendarId: calId, eventId, body };
        const updated = { ...existing, ...body };
        calMap!.set(eventId, updated);
        return Response.json(updated);
      }
      if (req.method === "DELETE") {
        calMap!.delete(eventId);
        state.deleted.push({ calendarId: calId, eventId });
        return new Response(null, { status: 204 });
      }
    }

    // /calendar/v3/calendars/:calId/events
    const listMatch = path.match(/^\/calendar\/v3\/calendars\/([^/]+)\/events$/);
    if (listMatch) {
      const calId = decodeURIComponent(listMatch[1]);
      const calMap = state.events.get(calId);
      if (!calMap) {
        return new Response(JSON.stringify({ error: { code: 404, message: "Calendar not found" } }), {
          status: 404,
          headers: { "content-type": "application/json" },
        });
      }
      if (req.method === "GET") {
        const singleEvents = url.searchParams.get("singleEvents") === "true";
        const items = [...calMap.values()].filter((e) =>
          singleEvents ? !e.recurrence : true
        );
        return Response.json({ items });
      }
      if (req.method === "POST") {
        const body = (await req.json()) as Record<string, unknown>;
        const id = `created-${++seq}`;
        const created = { id, ...body };
        calMap.set(id, created);
        return Response.json(created, { status: 200 });
      }
    }

    return new Response(JSON.stringify({ error: { code: 404, message: `Unhandled ${req.method} ${path}` } }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  });

  return {
    state,
    rootUrl: `http://127.0.0.1:${server.addr.port}`,
    shutdown: () => server.shutdown(),
  };
}

Deno.test("google-calendar: capabilities, calendars, events, CRUD, recurrence, and error mapping", async () => {
  assertEq(CALENDAR_CAPABILITIES.supportsWrite, true);
  assertEq(CALENDAR_CAPABILITIES.supportsWatch, false);

  const fake = startFakeGoogleCalendar();
  try {
    const { handlers } = createCalendarHandlers({ rootUrl: fake.rootUrl });
    const ctx = makeCtx("ya29.fake-access-token");

    // 1. calendars
    const cals = await handlers["calendar.calendars"]({}, ctx);
    assertEq(fake.state.lastAuth, "Bearer ya29.fake-access-token");
    assertEq(cals.calendars.length, 2);
    assertEq(cals.calendars[0], {
      id: "primary",
      name: "Personal",
      color: "#0b8043",
      readOnly: false,
    });
    assertEq(cals.calendars[1].readOnly, true);

    // 2. events (all calendars, recurring parent RRULE enrichment, all-day, query filter)
    const evRes = await handlers["calendar.events"](
      { from: "2026-12-01", to: "2026-12-31", timeZone: "Europe/Vienna" },
      ctx,
    );
    assertEq(evRes.events.length, 3);
    assertEq(evRes.events[0].id, "evt-1");
    assertEq(evRes.events[0].alarms, [30]);
    assertEq(evRes.events[0].availability, "busy");
    assertEq(evRes.events[0].attendees?.[0], {
      email: "dr@example.invalid",
      name: "Dr. Smith",
      status: "accepted",
    });
    // Recurring occurrence enriched with parent RRULE (prefix stripped)
    assertEq(evRes.events[1].id, "series-1_20261221T100000Z");
    assertEq(evRes.events[1].recurring, true);
    assertEq(evRes.events[1].rrule, "FREQ=WEEKLY;BYDAY=MO");
    assertEq(evRes.events[1].availability, "free");
    // All-day event
    assertEq(evRes.events[2].id, "hol-1");
    assertEq(evRes.events[2].allDay, true);
    assertEq(evRes.events[2].start, "2026-12-25");
    assertEq(evRes.events[2].end, "2026-12-26");

    // Query filter
    const filtered = await handlers["calendar.events"](
      { from: "2026-12-01", to: "2026-12-31", query: "dentist" },
      ctx,
    );
    assertEq(filtered.events.length, 1);
    assertEq(filtered.events[0].id, "evt-1");

    // 3. create (auto-selects single writable calendar)
    const created = await handlers["calendar.create"](
      {
        title: "Team Lunch",
        start: "2026-12-16T12:00:00Z",
        notes: "Cafeteria",
        alarms: [15],
        rrule: { freq: "weekly", byDay: ["WE"], count: 4 },
        availability: "busy",
      },
      ctx,
    );
    assertEq(created.created, true);
    assertEq(created.calendarId, "primary");
    assertEq(created.allDay, false);
    assert(created.id.startsWith("created-"), "native google id returned as-is");

    // 4. update single occurrence via master + occurrenceStart
    const updOcc = await handlers["calendar.update"](
      {
        eventId: "series-1",
        scope: "occurrence",
        occurrenceStart: "2026-12-21T10:00:00Z",
        title: "Weekly Sync (Moved)",
      },
      ctx,
    );
    assertEq(updOcc, {
      updated: true,
      id: "series-1_20261221T100000Z",
      scope: "occurrence",
    });
    assertEq(fake.state.lastPatch?.eventId, "series-1_20261221T100000Z");

    // 5. read-only calendar rejects mutation with FORBIDDEN
    let roErr: unknown;
    try {
      await handlers["calendar.delete"]({ eventId: "hol-1" }, ctx);
    } catch (e) {
      roErr = e;
    }
    assert(roErr instanceof ProviderOpError && roErr.code === "FORBIDDEN", "read-only delete is FORBIDDEN");

    // 6. delete created event
    const delRes = await handlers["calendar.delete"]({ eventId: created.id }, ctx);
    assertEq(delRes, { deleted: true, id: created.id, scope: "series" });

    // 7. Google HTTP error mapping (401 -> UNAUTHORIZED, 403 -> FORBIDDEN, 429 -> RATE_LIMITED, 404 -> NOT_FOUND)
    for (const [status, reason, expectedCode] of [
      [401, "authError", "UNAUTHORIZED"],
      [403, "insufficientPermissions", "FORBIDDEN"],
      [403, "userRateLimitExceeded", "RATE_LIMITED"],
      [429, "rateLimitExceeded", "RATE_LIMITED"],
      [404, "notFound", "NOT_FOUND"],
    ] as const) {
      fake.state.nextStatus = status;
      fake.state.nextReason = reason;
      let err: unknown;
      try {
        await handlers["calendar.calendars"]({}, ctx);
      } catch (e) {
        err = e;
      }
      assert(
        err instanceof ProviderOpError && err.code === expectedCode,
        `HTTP ${status}/${reason} should map to ${expectedCode}, got ${String(err)}`,
      );
    }

    // 8. Missing access_token secret -> MISSING_SECRET
    let missingErr: unknown;
    try {
      await handlers["calendar.calendars"]({}, makeCtx(undefined));
    } catch (e) {
      missingErr = e;
    }
    assert(
      missingErr instanceof ProviderOpError && missingErr.code === "MISSING_SECRET",
      "missing access_token must return MISSING_SECRET",
    );
  } finally {
    await fake.shutdown();
  }
});
