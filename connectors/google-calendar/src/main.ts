import { calendar as createGoogleCalendar, type calendar_v3 } from "@googleapis/calendar";
import { mapGoogleError, ProviderOpError } from "./errors.ts";
import {
  addDaysToDateOnly,
  extractIsoOffset,
  formatInstantInZone,
  normalizeRrule,
  parseUserEventTime,
  parseWindowBound,
  stripRrulePrefix,
  validateTimeZone,
} from "./time.ts";
import type {
  CalendarAttendee,
  CalendarCapabilities,
  CalendarCreateRequest,
  CalendarCreateResponse,
  CalendarDeleteRequest,
  CalendarDeleteResponse,
  CalendarEvent,
  CalendarEventsRequest,
  CalendarEventsResponse,
  CalendarInfo,
  CalendarListCalendarsRequest,
  CalendarListCalendarsResponse,
  CalendarUpdateRequest,
  CalendarUpdateResponse,
  CallContext,
  EventAvailability,
  RecurrenceScope,
} from "./types.ts";

export const CALENDAR_CAPABILITIES: CalendarCapabilities = {
  supportsWrite: true,
  supportsRecurrenceEdit: true,
  supportsAlarms: true,
  supportsAvailability: true,
  supportsAttendeesRead: true,
  supportsTimeZones: true,
  supportsWatch: false,
};

const MAX_WINDOW_MS = 366 * 24 * 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 2000;
const MAX_CONCURRENT_CALENDARS = 4;

export interface GoogleCalendarFactoryOptions {
  /** Test-only override for fake Google Calendar REST endpoints. */
  rootUrl?: string;
}

function getAccessToken(ctx: CallContext): string {
  const token = ctx.secrets.get("access_token")?.trim();
  if (!token) {
    throw new ProviderOpError("MISSING_SECRET", "Missing required `access_token` process secret");
  }
  return token;
}

function makeClient(
  ctx: CallContext,
  opts?: GoogleCalendarFactoryOptions,
): calendar_v3.Calendar {
  const token = getAccessToken(ctx);
  return createGoogleCalendar({
    version: "v3",
    rootUrl: opts?.rootUrl,
    headers: { Authorization: `Bearer ${token}` },
    fetchImplementation: globalThis.fetch,
    retry: false,
  });
}

function foldText(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

function matchesQuery(ev: CalendarEvent, query: string): boolean {
  const tokens = foldText(query).split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;
  const hay = [
    ev.title,
    ev.location ?? "",
    ev.notes ?? "",
    ...(ev.attendees ?? []).flatMap((a) => [a.email, a.name ?? ""]),
  ]
    .map(foldText)
    .join("\n");
  return tokens.every((t) => hay.includes(t));
}

function mapAttendeeStatus(status?: string | null): string | undefined {
  switch (status) {
    case "accepted":
      return "accepted";
    case "declined":
      return "declined";
    case "tentative":
      return "tentative";
    case "needsAction":
      return "needs-action";
    default:
      return undefined;
  }
}

function mapCalendarEntry(item: calendar_v3.Schema$CalendarListEntry): CalendarInfo | null {
  const id = item.id?.trim();
  if (!id) return null;
  const name = (item.summaryOverride ?? item.summary ?? id).trim() || id;
  const readOnly = item.accessRole !== "owner" && item.accessRole !== "writer";
  const out: CalendarInfo = { id, name, readOnly };
  if (item.backgroundColor) {
    out.color = item.backgroundColor;
  }
  return out;
}

function hasControlOrSpace(s: string): boolean {
  if (/\s/.test(s)) return true;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function validateUrlField(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > 1000 || hasControlOrSpace(trimmed)) {
    throw new ProviderOpError("INVALID_INPUT", "`url` must not contain whitespace or control characters");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ProviderOpError("INVALID_INPUT", "`url` must be a valid URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ProviderOpError("INVALID_INPUT", "`url` must use http or https");
  }
  return parsed.toString();
}

function validateAlarms(raw: number[]): number[] {
  if (!Array.isArray(raw) || raw.length > 5) {
    throw new ProviderOpError(
      "INVALID_INPUT",
      "`alarms` must be an array of up to 5 integers (minutes before start)",
    );
  }
  const dedup: number[] = [];
  for (const m of raw) {
    if (!Number.isInteger(m) || m < 0 || m > 40_320) {
      throw new ProviderOpError(
        "INVALID_INPUT",
        "`alarms` items must be minutes before start (0..40320)",
      );
    }
    if (!dedup.includes(m)) dedup.push(m);
  }
  return dedup;
}

function validateAvailability(raw: unknown): EventAvailability {
  if (raw === "busy" || raw === "free") return raw;
  throw new ProviderOpError("INVALID_INPUT", '`availability` must be "busy" or "free"');
}

function parseScope(raw: unknown): RecurrenceScope {
  if (raw === undefined || raw === null || raw === "series") return "series";
  if (raw === "occurrence") return "occurrence";
  throw new ProviderOpError("INVALID_INPUT", '`scope` must be "series" or "occurrence"');
}

async function runBounded<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIdx = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const idx = nextIdx++;
      if (idx >= items.length) return;
      results[idx] = await worker(items[idx]);
    }
  });
  await Promise.all(runners);
  return results;
}

export function createCalendarHandlers(opts?: GoogleCalendarFactoryOptions) {
  // Bounded cache mapping native Google eventId -> native Google calendarId
  // so `update`/`delete` on secondary calendars avoid unnecessary lookups.
  const eventCalendarCache = new Map<string, string>();

  function rememberEventCalendar(eventId: string, calendarId: string): void {
    if (eventCalendarCache.size >= MAX_CACHE_ENTRIES) {
      const firstKey = eventCalendarCache.keys().next().value;
      if (firstKey !== undefined) eventCalendarCache.delete(firstKey);
    }
    eventCalendarCache.set(eventId, calendarId);
  }

  async function listAllCalendars(
    client: calendar_v3.Calendar,
    signal: AbortSignal,
  ): Promise<CalendarInfo[]> {
    const calendars: CalendarInfo[] = [];
    let pageToken: string | undefined;
    try {
      do {
        const res = await client.calendarList.list(
          { maxResults: 250, pageToken },
          { signal },
        );
        for (const item of res.data.items ?? []) {
          const mapped = mapCalendarEntry(item);
          if (mapped) calendars.push(mapped);
        }
        pageToken = res.data.nextPageToken ?? undefined;
      } while (pageToken);
    } catch (err) {
      throw mapGoogleError(err, "list calendars");
    }
    return calendars;
  }

  async function findEventAndCalendar(
    client: calendar_v3.Calendar,
    eventId: string,
    signal: AbortSignal,
  ): Promise<{ calendar: CalendarInfo; event: calendar_v3.Schema$Event }> {
    const calendars = await listAllCalendars(client, signal);
    const byId = new Map(calendars.map((c) => [c.id, c]));

    const tryOrder: string[] = [];
    const cached = eventCalendarCache.get(eventId);
    if (cached && byId.has(cached)) tryOrder.push(cached);
    if (byId.has("primary") && !tryOrder.includes("primary")) tryOrder.push("primary");
    for (const c of calendars) {
      if (!tryOrder.includes(c.id)) tryOrder.push(c.id);
    }

    for (const calId of tryOrder) {
      try {
        const res = await client.events.get({ calendarId: calId, eventId }, { signal });
        const cal = byId.get(calId)!;
        rememberEventCalendar(eventId, calId);
        return { calendar: cal, event: res.data };
      } catch (err) {
        const mapped = mapGoogleError(err, "get event");
        if (mapped.code === "NOT_FOUND") {
          continue;
        }
        throw mapped;
      }
    }
    throw new ProviderOpError("NOT_FOUND", "Calendar event not found");
  }

  async function findOccurrenceInstanceId(
    client: calendar_v3.Calendar,
    calendarId: string,
    masterId: string,
    occurrenceStartRaw: string,
    timeZone: string | undefined,
    signal: AbortSignal,
  ): Promise<string> {
    const parsed = parseUserEventTime(occurrenceStartRaw, undefined, timeZone);
    const windowStart = new Date(parsed.utcMs - 24 * 60 * 60 * 1000).toISOString();
    const windowEnd = new Date(parsed.utcMs + 24 * 60 * 60 * 1000).toISOString();
    let instances: calendar_v3.Schema$Event[];
    try {
      const res = await client.events.instances(
        {
          calendarId,
          eventId: masterId,
          timeMin: windowStart,
          timeMax: windowEnd,
          maxResults: 25,
        },
        { signal },
      );
      instances = res.data.items ?? [];
    } catch (err) {
      throw mapGoogleError(err, "list recurring event instances");
    }

    const matched = instances.find((inst) => {
      const orig = inst.originalStartTime ?? inst.start;
      if (!orig) return false;
      if (parsed.allDay && orig.date) {
        return orig.date === parsed.date;
      }
      if (!parsed.allDay && orig.dateTime) {
        return Math.abs(Date.parse(orig.dateTime) - parsed.utcMs) < 60_000;
      }
      return false;
    });

    if (!matched?.id) {
      throw new ProviderOpError("NOT_FOUND", "Recurring event occurrence not found");
    }
    rememberEventCalendar(matched.id, calendarId);
    return matched.id;
  }

  function mapGoogleEvent(
    ev: calendar_v3.Schema$Event,
    cal: CalendarInfo,
    displayZone: string | undefined,
    parentRrule?: string,
  ): CalendarEvent | null {
    const id = ev.id?.trim();
    if (!id) return null;
    if (ev.status === "cancelled") return null;

    const isAllDay = Boolean(ev.start?.date && !ev.start?.dateTime);
    let start: string;
    let end: string;
    let sortStartUtc: string;
    let timeZone: string | undefined;

    if (isAllDay) {
      start = ev.start!.date!;
      end = ev.end?.date ?? addDaysToDateOnly(start, 1);
      sortStartUtc = parseWindowBound(start, false, displayZone).toISOString();
    } else if (ev.start?.dateTime) {
      const startDate = new Date(ev.start.dateTime);
      const endDate = ev.end?.dateTime
        ? new Date(ev.end.dateTime)
        : new Date(startDate.getTime() + 60 * 60 * 1000);
      const effectiveZone = displayZone ?? ev.start.timeZone ?? undefined;
      start = effectiveZone ? formatInstantInZone(startDate, effectiveZone) : ev.start.dateTime;
      end = effectiveZone ? formatInstantInZone(endDate, effectiveZone) : (ev.end?.dateTime ?? endDate.toISOString());
      sortStartUtc = startDate.toISOString();
      timeZone = ev.start.timeZone ?? undefined;
    } else {
      return null;
    }

    const out: CalendarEvent = {
      id,
      calendarId: cal.id,
      calendar: cal.name,
      title: (ev.summary ?? "").trim() || "(No title)",
      start,
      end,
      sortStartUtc,
    };

    if (isAllDay) out.allDay = true;
    if (timeZone) out.timeZone = timeZone;
    if (ev.location?.trim()) out.location = ev.location.trim();
    if (ev.description?.trim()) out.notes = ev.description.trim();
    if (ev.source?.url?.trim()) out.url = ev.source.url.trim();

    const alarms: number[] = [];
    if (ev.reminders && ev.reminders.useDefault === false && Array.isArray(ev.reminders.overrides)) {
      for (const ov of ev.reminders.overrides) {
        if (typeof ov.minutes === "number" && Number.isInteger(ov.minutes) && ov.minutes >= 0) {
          if (!alarms.includes(ov.minutes)) alarms.push(ov.minutes);
        }
      }
    }
    if (alarms.length > 0) out.alarms = alarms;

    const rawRrule = parentRrule ??
      ev.recurrence?.find((line) => line.toUpperCase().startsWith("RRULE:"));
    if (ev.recurringEventId || rawRrule) {
      out.recurring = true;
    }
    if (rawRrule) {
      out.rrule = stripRrulePrefix(rawRrule);
    }

    out.availability = ev.transparency === "transparent" ? "free" : "busy";

    if (Array.isArray(ev.attendees) && ev.attendees.length > 0) {
      const attendees: CalendarAttendee[] = [];
      for (const att of ev.attendees) {
        if (!att.email?.trim()) continue;
        const entry: CalendarAttendee = { email: att.email.trim() };
        if (att.displayName?.trim()) entry.name = att.displayName.trim();
        const st = mapAttendeeStatus(att.responseStatus);
        if (st) entry.status = st;
        attendees.push(entry);
      }
      if (attendees.length > 0) out.attendees = attendees;
    }

    rememberEventCalendar(id, cal.id);
    return out;
  }

  return {
    clearCache(): void {
      eventCalendarCache.clear();
    },

    handlers: {
      "calendar.calendars": async (
        _req: CalendarListCalendarsRequest,
        ctx: CallContext,
      ): Promise<CalendarListCalendarsResponse> => {
        const client = makeClient(ctx, opts);
        const calendars = await listAllCalendars(client, ctx.signal);
        return { calendars };
      },

      "calendar.events": async (
        req: CalendarEventsRequest,
        ctx: CallContext,
      ): Promise<CalendarEventsResponse> => {
        const fromRaw = req?.from?.trim();
        const toRaw = req?.to?.trim();
        if (!fromRaw) throw new ProviderOpError("INVALID_INPUT", "`from` (ISO 8601) is required");
        if (!toRaw) throw new ProviderOpError("INVALID_INPUT", "`to` (ISO 8601) is required");

        const displayZone = req.timeZone?.trim()
          ? validateTimeZone(req.timeZone)
          : (extractIsoOffset(fromRaw) ?? extractIsoOffset(toRaw));

        const fromDate = parseWindowBound(fromRaw, false, displayZone);
        const toDate = parseWindowBound(toRaw, true, displayZone);
        if (toDate.getTime() <= fromDate.getTime()) {
          throw new ProviderOpError("INVALID_INPUT", "`to` must be after `from`");
        }
        if (toDate.getTime() - fromDate.getTime() > MAX_WINDOW_MS) {
          throw new ProviderOpError("INVALID_INPUT", "Date window must not exceed 366 days");
        }

        const limit = req.limit ?? 50;
        if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
          throw new ProviderOpError("INVALID_INPUT", "`limit` must be 1..200");
        }

        const query = req.query?.trim() ?? "";
        if (query.length > 200) {
          throw new ProviderOpError("INVALID_INPUT", "`query` must be text up to 200 characters");
        }

        const client = makeClient(ctx, opts);
        const allCals = await listAllCalendars(client, ctx.signal);
        const calById = new Map(allCals.map((c) => [c.id, c]));

        let targetCals: CalendarInfo[];
        if (req.calendarIds && req.calendarIds.length > 0) {
          targetCals = [];
          for (const rawId of req.calendarIds) {
            const cid = rawId.trim();
            const found = calById.get(cid);
            if (!found) {
              throw new ProviderOpError("NOT_FOUND", `Calendar not found: ${cid}`);
            }
            if (!targetCals.some((c) => c.id === found.id)) {
              targetCals.push(found);
            }
          }
        } else {
          targetCals = allCals;
        }

        const timeMin = fromDate.toISOString();
        const timeMax = toDate.toISOString();
        const ianaForGoogle = req.timeZone?.trim() ? validateTimeZone(req.timeZone) : undefined;

        const perCalEvents = await runBounded(targetCals, MAX_CONCURRENT_CALENDARS, async (cal) => {
          const rawItems: calendar_v3.Schema$Event[] = [];
          let pageToken: string | undefined;
          try {
            do {
              const res = await client.events.list(
                {
                  calendarId: cal.id,
                  timeMin,
                  timeMax,
                  singleEvents: true,
                  orderBy: "startTime",
                  timeZone: ianaForGoogle,
                  maxResults: 250,
                  pageToken,
                },
                { signal: ctx.signal },
              );
              rawItems.push(...(res.data.items ?? []));
              pageToken = res.data.nextPageToken ?? undefined;
            } while (pageToken);
          } catch (err) {
            throw mapGoogleError(err, `list events for calendar ${cal.id}`);
          }

          // Fetch RRULE once per unique recurring parent series in this calendar.
          const parentIds = new Set<string>();
          for (const item of rawItems) {
            if (item.recurringEventId && !item.recurrence?.length) {
              parentIds.add(item.recurringEventId);
            }
          }
          const parentRrules = new Map<string, string>();
          await runBounded([...parentIds], MAX_CONCURRENT_CALENDARS, async (pid) => {
            try {
              const parentRes = await client.events.get(
                { calendarId: cal.id, eventId: pid },
                { signal: ctx.signal },
              );
              const line = parentRes.data.recurrence?.find((r) =>
                r.toUpperCase().startsWith("RRULE:")
              );
              if (line) parentRrules.set(pid, line);
            } catch {
              // Best-effort RRULE enrichment; never fail events list if parent is inaccessible.
            }
          });

          const mapped: CalendarEvent[] = [];
          for (const item of rawItems) {
            const parentRrule = item.recurringEventId
              ? parentRrules.get(item.recurringEventId)
              : undefined;
            const ev = mapGoogleEvent(item, cal, displayZone, parentRrule);
            if (!ev) continue;
            if (query && !matchesQuery(ev, query)) continue;
            mapped.push(ev);
          }
          return mapped;
        });

        const collected = perCalEvents.flat();
        collected.sort((a, b) =>
          (a.sortStartUtc ?? a.start).localeCompare(b.sortStartUtc ?? b.start)
        );
        const truncated = collected.length > limit;
        const events = collected.slice(0, limit);
        const out: CalendarEventsResponse = { events };
        if (truncated) out.truncated = true;
        return out;
      },

      "calendar.create": async (
        req: CalendarCreateRequest,
        ctx: CallContext,
      ): Promise<CalendarCreateResponse> => {
        const title = req?.title?.trim() ?? "";
        if (!title || title.length > 500) {
          throw new ProviderOpError("INVALID_INPUT", "`title` (1..500 chars) is required");
        }
        const startRaw = req?.start?.trim() ?? "";
        if (!startRaw) {
          throw new ProviderOpError("INVALID_INPUT", "`start` is required");
        }
        const timeZone = req.timeZone?.trim() ? validateTimeZone(req.timeZone) : undefined;
        const startParsed = parseUserEventTime(startRaw, req.allDay, timeZone);

        let endParsed: ReturnType<typeof parseUserEventTime>;
        if (req.end?.trim()) {
          endParsed = parseUserEventTime(req.end.trim(), startParsed.allDay, timeZone);
        } else if (startParsed.allDay) {
          const nextDate = addDaysToDateOnly(startParsed.date!, 1);
          endParsed = {
            allDay: true,
            date: nextDate,
            utcMs: startParsed.utcMs + 24 * 60 * 60 * 1000,
          };
        } else {
          const endMs = startParsed.utcMs + 60 * 60 * 1000;
          const displayZone = timeZone ?? extractIsoOffset(startRaw);
          endParsed = {
            allDay: false,
            dateTime: formatInstantInZone(new Date(endMs), displayZone),
            timeZone,
            utcMs: endMs,
          };
        }
        if (endParsed.utcMs <= startParsed.utcMs) {
          throw new ProviderOpError("INVALID_INPUT", "`end` must be after `start`");
        }

        const requestBody: calendar_v3.Schema$Event = {
          summary: title,
          start: startParsed.allDay
            ? { date: startParsed.date }
            : { dateTime: startParsed.dateTime, ...(timeZone ? { timeZone } : {}) },
          end: endParsed.allDay
            ? { date: endParsed.date }
            : { dateTime: endParsed.dateTime, ...(timeZone ? { timeZone } : {}) },
        };

        if (req.location !== undefined && req.location !== null) {
          const loc = req.location.trim();
          if (loc.length > 500) {
            throw new ProviderOpError("INVALID_INPUT", "`location` must be text up to 500 chars");
          }
          if (loc) requestBody.location = loc;
        }
        if (req.notes !== undefined && req.notes !== null) {
          const notes = req.notes.trim();
          if (notes.length > 4000) {
            throw new ProviderOpError("INVALID_INPUT", "`notes` must be text up to 4000 chars");
          }
          if (notes) requestBody.description = notes;
        }
        if (req.url !== undefined && req.url !== null) {
          const url = validateUrlField(req.url);
          if (url) requestBody.source = { title, url };
        }
        if (req.alarms !== undefined && req.alarms !== null) {
          const mins = validateAlarms(req.alarms);
          requestBody.reminders = {
            useDefault: false,
            overrides: mins.map((minutes) => ({ method: "popup", minutes })),
          };
        }
        if (req.rrule !== undefined && req.rrule !== null) {
          const rrule = normalizeRrule(req.rrule);
          if (rrule) requestBody.recurrence = [rrule];
        }
        if (req.availability !== undefined && req.availability !== null) {
          const avail = validateAvailability(req.availability);
          requestBody.transparency = avail === "free" ? "transparent" : "opaque";
        }

        const client = makeClient(ctx, opts);
        const calendars = await listAllCalendars(client, ctx.signal);

        let targetCal: CalendarInfo;
        if (req.calendarId?.trim()) {
          const found = calendars.find((c) => c.id === req.calendarId!.trim());
          if (!found) {
            throw new ProviderOpError("NOT_FOUND", "Calendar not found");
          }
          if (found.readOnly) {
            throw new ProviderOpError("FORBIDDEN", `Calendar "${found.name}" is read-only`);
          }
          targetCal = found;
        } else {
          const writable = calendars.filter((c) => !c.readOnly);
          if (writable.length === 1) {
            targetCal = writable[0];
          } else {
            throw new ProviderOpError(
              "INVALID_INPUT",
              '`calendarId` is required (call action="calendars" first)',
            );
          }
        }

        let created: calendar_v3.Schema$Event;
        try {
          const res = await client.events.insert(
            { calendarId: targetCal.id, requestBody },
            { signal: ctx.signal },
          );
          created = res.data;
        } catch (err) {
          throw mapGoogleError(err, "create event");
        }

        const createdId = created.id?.trim();
        if (!createdId) {
          throw new ProviderOpError("UNAVAILABLE", "Google Calendar did not return created event id");
        }
        rememberEventCalendar(createdId, targetCal.id);

        const displayZone = timeZone ?? extractIsoOffset(startRaw);
        const outStart = startParsed.allDay
          ? startParsed.date!
          : (created.start?.dateTime ??
            formatInstantInZone(new Date(startParsed.utcMs), displayZone));
        const outEnd = endParsed.allDay
          ? endParsed.date!
          : (created.end?.dateTime ?? formatInstantInZone(new Date(endParsed.utcMs), displayZone));

        return {
          created: true,
          id: createdId,
          calendarId: targetCal.id,
          calendar: targetCal.name,
          title: created.summary ?? title,
          start: outStart,
          end: outEnd,
          allDay: startParsed.allDay,
        };
      },

      "calendar.update": async (
        req: CalendarUpdateRequest,
        ctx: CallContext,
      ): Promise<CalendarUpdateResponse> => {
        const eventId = req?.eventId?.trim();
        if (!eventId) {
          throw new ProviderOpError("INVALID_INPUT", "`eventId` is required");
        }
        const scope = parseScope(req.scope);
        const timeZone = req.timeZone?.trim() ? validateTimeZone(req.timeZone) : undefined;

        const client = makeClient(ctx, opts);
        const { calendar: cal, event: current } = await findEventAndCalendar(
          client,
          eventId,
          ctx.signal,
        );
        if (cal.readOnly) {
          throw new ProviderOpError("FORBIDDEN", `Calendar "${cal.name}" is read-only`);
        }

        let targetEventId = eventId;
        if (scope === "series" && current.recurringEventId) {
          targetEventId = current.recurringEventId;
        } else if (scope === "occurrence") {
          if (current.recurringEventId) {
            targetEventId = eventId;
          } else if (current.recurrence && current.recurrence.length > 0) {
            const occRaw = req.occurrenceStart?.trim();
            if (!occRaw) {
              throw new ProviderOpError(
                "INVALID_INPUT",
                '`occurrenceStart` is required when scope="occurrence"',
              );
            }
            targetEventId = await findOccurrenceInstanceId(
              client,
              cal.id,
              eventId,
              occRaw,
              timeZone ?? current.start?.timeZone ?? undefined,
              ctx.signal,
            );
          } else {
            throw new ProviderOpError(
              "INVALID_INPUT",
              'Event is not recurring; cannot use scope="occurrence"',
            );
          }
        }

        const patch: calendar_v3.Schema$Event = {};
        if (req.title !== undefined && req.title !== null) {
          const title = req.title.trim();
          if (!title || title.length > 500) {
            throw new ProviderOpError("INVALID_INPUT", "`title` must be 1..500 chars");
          }
          patch.summary = title;
        }

        const inheritedTz = timeZone ?? current.start?.timeZone ?? undefined;
        let parsedStart: ReturnType<typeof parseUserEventTime> | undefined;
        if (req.start !== undefined && req.start !== null && req.start.trim()) {
          parsedStart = parseUserEventTime(req.start.trim(), req.allDay, inheritedTz);
          patch.start = parsedStart.allDay
            ? { date: parsedStart.date, dateTime: null }
            : {
              dateTime: parsedStart.dateTime,
              date: null,
              ...(inheritedTz ? { timeZone: inheritedTz } : {}),
            };
        }
        if (req.end !== undefined && req.end !== null && req.end.trim()) {
          const inferredAllDay = req.allDay ?? parsedStart?.allDay;
          const parsedEnd = parseUserEventTime(req.end.trim(), inferredAllDay, inheritedTz);
          patch.end = parsedEnd.allDay
            ? { date: parsedEnd.date, dateTime: null }
            : {
              dateTime: parsedEnd.dateTime,
              date: null,
              ...(inheritedTz ? { timeZone: inheritedTz } : {}),
            };
        }

        if (req.location !== undefined && req.location !== null) {
          const loc = req.location.trim();
          if (loc.length > 500) {
            throw new ProviderOpError("INVALID_INPUT", "`location` must be text up to 500 chars");
          }
          patch.location = loc;
        }
        if (req.notes !== undefined && req.notes !== null) {
          const notes = req.notes.trim();
          if (notes.length > 4000) {
            throw new ProviderOpError("INVALID_INPUT", "`notes` must be text up to 4000 chars");
          }
          patch.description = notes;
        }
        if (req.url !== undefined && req.url !== null) {
          const url = validateUrlField(req.url);
          patch.source = url
            ? { title: patch.summary ?? current.summary ?? url, url }
            : null;
        }
        if (req.alarms !== undefined && req.alarms !== null) {
          const mins = validateAlarms(req.alarms);
          patch.reminders = {
            useDefault: false,
            overrides: mins.map((minutes) => ({ method: "popup", minutes })),
          };
        }
        if (req.rrule !== undefined && req.rrule !== null) {
          if (scope === "occurrence") {
            throw new ProviderOpError(
              "INVALID_INPUT",
              '`rrule` cannot be modified with scope="occurrence"',
            );
          }
          const rrule = normalizeRrule(req.rrule);
          patch.recurrence = rrule ? [rrule] : [];
        }
        if (req.availability !== undefined && req.availability !== null) {
          const avail = validateAvailability(req.availability);
          patch.transparency = avail === "free" ? "transparent" : "opaque";
        }

        try {
          await client.events.patch(
            { calendarId: cal.id, eventId: targetEventId, requestBody: patch },
            { signal: ctx.signal },
          );
        } catch (err) {
          throw mapGoogleError(err, "update event");
        }
        rememberEventCalendar(targetEventId, cal.id);

        return { updated: true, id: targetEventId, scope };
      },

      "calendar.delete": async (
        req: CalendarDeleteRequest,
        ctx: CallContext,
      ): Promise<CalendarDeleteResponse> => {
        const eventId = req?.eventId?.trim();
        if (!eventId) {
          throw new ProviderOpError("INVALID_INPUT", "`eventId` is required");
        }
        const scope = parseScope(req.scope);
        const timeZone = req.timeZone?.trim() ? validateTimeZone(req.timeZone) : undefined;

        const client = makeClient(ctx, opts);
        const { calendar: cal, event: current } = await findEventAndCalendar(
          client,
          eventId,
          ctx.signal,
        );
        if (cal.readOnly) {
          throw new ProviderOpError("FORBIDDEN", `Calendar "${cal.name}" is read-only`);
        }

        let targetEventId = eventId;
        if (scope === "series" && current.recurringEventId) {
          targetEventId = current.recurringEventId;
        } else if (scope === "occurrence") {
          if (current.recurringEventId) {
            targetEventId = eventId;
          } else if (current.recurrence && current.recurrence.length > 0) {
            const occRaw = req.occurrenceStart?.trim();
            if (!occRaw) {
              throw new ProviderOpError(
                "INVALID_INPUT",
                '`occurrenceStart` is required when scope="occurrence"',
              );
            }
            targetEventId = await findOccurrenceInstanceId(
              client,
              cal.id,
              eventId,
              occRaw,
              timeZone ?? current.start?.timeZone ?? undefined,
              ctx.signal,
            );
          } else {
            throw new ProviderOpError(
              "INVALID_INPUT",
              'Event is not recurring; cannot use scope="occurrence"',
            );
          }
        }

        try {
          await client.events.delete(
            { calendarId: cal.id, eventId: targetEventId },
            { signal: ctx.signal },
          );
        } catch (err) {
          throw mapGoogleError(err, "delete event");
        }
        eventCalendarCache.delete(targetEventId);

        return { deleted: true, id: targetEventId, scope };
      },
    },
  };
}

const defaultInstance = createCalendarHandlers();

const provider = {
  name: "google-calendar",
  capabilities: ["calendar@1"],
  calendarCapabilities: CALENDAR_CAPABILITIES,
  handlers: defaultInstance.handlers,
  shutdown(): void {
    defaultInstance.clearCache();
  },
};

export default provider;
