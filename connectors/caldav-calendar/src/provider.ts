// `calendar@1` category provider implementing exact parity with
// `backend/src/connectors/icloud/calendar/actions.rs` and `api/mcp/calendar.rs`.
import {
  type CaldavCalendar,
  CaldavClient,
  type CaldavCredentials,
  type CaldavEventResource,
} from "./caldav_client.ts";
import {
  decodeCalendarId,
  decodeEventId,
  encodeCalendarId,
  encodeEventId,
  extractResourceName,
  FoldedQuery,
  ProviderError,
} from "./handles.ts";
import {
  addDurationMs,
  buildNewCalendar,
  deleteOccurrence,
  type DisplayZone,
  displayZoneFromIsoOffset,
  displayZoneFromTzName,
  type EditScope,
  type EventFields,
  expandCalendarIn,
  type ExpandedCalendarEvent,
  formatEventTimeIso,
  formatUtcIso,
  isAllDay,
  normalizeRrule,
  parseUserTime,
  parseWindowBound,
  patchCalendarWithHandle,
  validateIcsUrl,
} from "./ical_engine.ts";
import type {
  CalendarCreateRequest,
  CalendarCreateResponse,
  CalendarDeleteRequest,
  CalendarDeleteResponse,
  CalendarEvent,
  CalendarEventsRequest,
  CalendarEventsResponse,
  CalendarInfo,
  CalendarListCalendarsResponse,
  CalendarUpdateRequest,
  CalendarUpdateResponse,
} from "./types.ts";

const MAX_CONCURRENT_CALENDAR_QUERIES = 4;

function checkWritable(cal: CaldavCalendar): CaldavCalendar {
  if (cal.readOnly) {
    throw new ProviderError("FORBIDDEN", `Calendar "${cal.name}" is read-only`);
  }
  return cal;
}

function parseOptionalFields(
  args: CalendarCreateRequest | CalendarUpdateRequest,
): EventFields {
  const fields: EventFields = {};
  if (args.location !== undefined && args.location !== null) {
    if (typeof args.location !== "string" || Array.from(args.location).length > 500) {
      throw new ProviderError("INVALID_INPUT", "`location` must be text up to 500 chars");
    }
    const t = args.location.trim();
    fields.location = t.length === 0 ? null : t;
  }
  if (args.notes !== undefined && args.notes !== null) {
    if (typeof args.notes !== "string" || Array.from(args.notes).length > 4000) {
      throw new ProviderError("INVALID_INPUT", "`notes` must be text up to 4000 chars");
    }
    const t = args.notes.trim();
    fields.notes = t.length === 0 ? null : t;
  }
  if (args.url !== undefined && args.url !== null) {
    if (typeof args.url !== "string" || args.url.length > 1000) {
      throw new ProviderError("INVALID_INPUT", "`url` must be a valid URL");
    }
    const t = args.url.trim();
    fields.url = t.length === 0 ? null : validateIcsUrl(t);
  }
  if (args.alarms !== undefined && args.alarms !== null) {
    if (!Array.isArray(args.alarms) || args.alarms.length > 5) {
      throw new ProviderError(
        "INVALID_INPUT",
        "`alarms` must be an array of up to 5 integers (minutes before start)",
      );
    }
    const mins: number[] = [];
    for (const item of args.alarms) {
      if (typeof item !== "number" || !Number.isInteger(item) || item < 0 || item > 40_320) {
        throw new ProviderError(
          "INVALID_INPUT",
          "`alarms` items must be minutes before start (0..40320)",
        );
      }
      if (!mins.includes(item)) mins.push(item);
    }
    fields.alarms = mins;
  }
  if (args.rrule !== undefined && args.rrule !== null) {
    if (typeof args.rrule === "string" && args.rrule.trim() === "") {
      fields.rrule = null;
    } else {
      fields.rrule = normalizeRrule(args.rrule);
    }
  }
  if (args.availability !== undefined && args.availability !== null) {
    if (args.availability !== "busy" && args.availability !== "free") {
      throw new ProviderError("INVALID_INPUT", '`availability` must be "busy" or "free"');
    }
    fields.availability = args.availability;
  }
  return fields;
}

function eventMatchesQuery(ev: ExpandedCalendarEvent, fq: FoldedQuery): boolean {
  const fields: string[] = [ev.title];
  if (ev.location) fields.push(ev.location);
  if (ev.notes) fields.push(ev.notes);
  for (const att of ev.attendees) {
    fields.push(att.email);
    if (att.name) fields.push(att.name);
  }
  return fq.matchesFields(fields);
}

function formatContractEvent(
  eventId: string,
  calendarId: string,
  calendarName: string,
  ev: ExpandedCalendarEvent,
): CalendarEvent {
  const out: CalendarEvent = {
    id: eventId,
    calendarId,
    calendar: calendarName,
    title: ev.title,
    start: ev.start,
    end: ev.end,
  };
  if (ev.allDay) out.allDay = true;
  if (ev.timeZone) out.timeZone = ev.timeZone;
  if (ev.location) out.location = ev.location;
  if (ev.notes) out.notes = ev.notes;
  if (ev.url) out.url = ev.url;
  if (ev.alarms.length > 0) out.alarms = ev.alarms;
  if (ev.recurring) out.recurring = true;
  if (ev.rrule) out.rrule = ev.rrule;
  if (ev.availability) out.availability = ev.availability;
  if (ev.attendees.length > 0) out.attendees = ev.attendees;
  out.sortStartUtc = formatUtcIso(ev.sortStartUtcMs);
  return out;
}

async function mapBounded<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let idx = 0;
  async function worker() {
    while (idx < items.length) {
      const i = idx++;
      results[i] = await fn(items[i]);
    }
  }
  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

export class CalendarProvider {
  readonly client: CaldavClient;
  calendarHomeUrl?: string;
  cachedCalendars: CaldavCalendar[] = [];

  constructor(baseUrl: string) {
    this.client = new CaldavClient(baseUrl);
  }

  clearCache(): void {
    this.calendarHomeUrl = undefined;
    this.cachedCalendars = [];
  }

  private async ensureHomeUrl(
    creds: CaldavCredentials,
    signal?: AbortSignal,
  ): Promise<{ homeUrl: string; discoveredNow: boolean }> {
    if (this.calendarHomeUrl) {
      return { homeUrl: this.calendarHomeUrl, discoveredNow: false };
    }
    const disc = await this.client.discover(creds, signal);
    this.calendarHomeUrl = disc.calendarHomeUrl;
    this.cachedCalendars = disc.calendars;
    return { homeUrl: disc.calendarHomeUrl, discoveredNow: true };
  }

  private async refreshCalendars(
    creds: CaldavCredentials,
    homeUrl: string,
    signal?: AbortSignal,
  ): Promise<CaldavCalendar[]> {
    const cals = await this.client.listCalendars(creds, homeUrl, signal);
    this.cachedCalendars = cals;
    return cals;
  }

  private async resolveCalendarForWrite(
    creds: CaldavCredentials,
    homeUrl: string,
    calHref: string,
    refreshed: { value: boolean },
    signal?: AbortSignal,
  ): Promise<CaldavCalendar> {
    if (this.cachedCalendars.length === 0 && !refreshed.value) {
      await this.refreshCalendars(creds, homeUrl, signal);
      refreshed.value = true;
    }
    let found = this.cachedCalendars.find((c) => c.href === calHref);
    if (found) return checkWritable(found);
    if (!refreshed.value) {
      await this.refreshCalendars(creds, homeUrl, signal);
      refreshed.value = true;
      found = this.cachedCalendars.find((c) => c.href === calHref);
      if (found) return checkWritable(found);
    }
    throw new ProviderError("NOT_FOUND", "Calendar not found");
  }

  async calendars(
    creds: CaldavCredentials,
    signal?: AbortSignal,
  ): Promise<CalendarListCalendarsResponse> {
    const { homeUrl, discoveredNow } = await this.ensureHomeUrl(creds, signal);
    const cals = discoveredNow
      ? this.cachedCalendars
      : await this.refreshCalendars(creds, homeUrl, signal);
    const items: CalendarInfo[] = cals.map((c) => {
      const m: CalendarInfo = {
        id: encodeCalendarId(c.href),
        name: c.name,
        readOnly: c.readOnly,
      };
      if (c.color) m.color = c.color;
      return m;
    });
    return { calendars: items };
  }

  async events(
    creds: CaldavCredentials,
    args: CalendarEventsRequest,
    signal?: AbortSignal,
  ): Promise<CalendarEventsResponse> {
    const fromRaw = typeof args.from === "string" ? args.from.trim() : "";
    if (!fromRaw) throw new ProviderError("INVALID_INPUT", "`from` (ISO 8601) is required");
    const toRaw = typeof args.to === "string" ? args.to.trim() : "";
    if (!toRaw) throw new ProviderError("INVALID_INPUT", "`to` (ISO 8601) is required");

    const tz = typeof args.timeZone === "string" && args.timeZone.trim()
      ? args.timeZone.trim()
      : undefined;
    const displayZone: DisplayZone | undefined = tz
      ? displayZoneFromTzName(tz)
      : displayZoneFromIsoOffset(fromRaw) ?? displayZoneFromIsoOffset(toRaw);

    const fromMs = parseWindowBound(fromRaw, false, displayZone);
    const toMs = parseWindowBound(toRaw, true, displayZone);
    if (toMs <= fromMs) throw new ProviderError("INVALID_INPUT", "`to` must be after `from`");
    if (toMs - fromMs > 366 * 86_400_000) {
      throw new ProviderError("INVALID_INPUT", "Date window must not exceed 366 days");
    }

    const limit = args.limit ?? 50;
    if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 200) {
      throw new ProviderError("INVALID_INPUT", "`limit` must be 1..200");
    }

    let queryFilter: FoldedQuery | null = null;
    if (args.query !== undefined && args.query !== null) {
      if (typeof args.query !== "string" || Array.from(args.query).length > 200) {
        throw new ProviderError("INVALID_INPUT", "`query` must be text up to 200 characters");
      }
      queryFilter = FoldedQuery.parse(args.query);
    }

    const reqIds: string[] = [];
    if (args.calendarIds !== undefined && args.calendarIds !== null) {
      if (!Array.isArray(args.calendarIds)) {
        throw new ProviderError("INVALID_INPUT", "`calendarIds` must be strings");
      }
      for (const s of args.calendarIds) {
        if (typeof s !== "string" || !s.trim()) {
          throw new ProviderError("INVALID_INPUT", "`calendarIds` must be strings");
        }
        const trimmed = s.trim();
        if (!reqIds.includes(trimmed)) reqIds.push(trimmed);
      }
    }

    const { homeUrl, discoveredNow } = await this.ensureHomeUrl(creds, signal);
    let refreshed = discoveredNow;
    if (this.cachedCalendars.length === 0 && !refreshed) {
      await this.refreshCalendars(creds, homeUrl, signal);
      refreshed = true;
    }

    const reqHrefs = reqIds.map((cid) =>
      decodeCalendarId(cid, homeUrl, this.client.validateTargetUrl)
    );
    if (
      reqHrefs.length > 0 &&
      !refreshed &&
      reqHrefs.some((h) => !this.cachedCalendars.some((c) => c.href === h))
    ) {
      await this.refreshCalendars(creds, homeUrl, signal);
      refreshed = true;
    }

    const resolveTargets = (cals: CaldavCalendar[]): CaldavCalendar[] => {
      if (reqHrefs.length === 0) return cals;
      return reqHrefs.map((href) => {
        const found = cals.find((c) => c.href === href);
        if (!found) throw new ProviderError("NOT_FOUND", "Calendar not found");
        return found;
      });
    };

    const queryBounded = (cals: CaldavCalendar[]) =>
      mapBounded(
        cals,
        MAX_CONCURRENT_CALENDAR_QUERIES,
        async (
          cal,
        ): Promise<
          { cal: CaldavCalendar; ok: true; resources: CaldavEventResource[] } | {
            cal: CaldavCalendar;
            ok: false;
            err: unknown;
          }
        > => {
          try {
            const resources = await this.client.queryEvents(
              creds,
              cal.href,
              fromMs,
              toMs,
              signal,
            );
            return { cal, ok: true, resources };
          } catch (err) {
            return { cal, ok: false, err };
          }
        },
      );

    let targetCals = resolveTargets(this.cachedCalendars);
    const fetched = new Map<string, CaldavEventResource[]>();
    let sawNotFound = false;

    for (const r of await queryBounded(targetCals)) {
      if (r.ok) {
        fetched.set(r.cal.href, r.resources);
      } else if (r.err instanceof ProviderError && r.err.code === "NOT_FOUND") {
        sawNotFound = true;
      } else {
        throw r.err;
      }
    }

    if (sawNotFound) {
      if (refreshed) {
        throw new ProviderError("NOT_FOUND", "Calendar not found");
      }
      await this.refreshCalendars(creds, homeUrl, signal);
      targetCals = resolveTargets(this.cachedCalendars);
      const missingCals = targetCals.filter((c) => !fetched.has(c.href));
      for (const r of await queryBounded(missingCals)) {
        if (r.ok) {
          fetched.set(r.cal.href, r.resources);
        } else {
          throw r.err;
        }
      }
    }

    const collected: Array<{ sortMs: number; event: CalendarEvent }> = [];
    for (const cal of targetCals) {
      const resources = fetched.get(cal.href);
      if (!resources) continue;
      const calId = encodeCalendarId(cal.href);
      for (const res of resources) {
        const resourceName = extractResourceName(res.href, cal.href);
        let expanded: ExpandedCalendarEvent[];
        try {
          expanded = expandCalendarIn(res.ics, fromMs, toMs, displayZone);
        } catch {
          continue;
        }
        for (const ev of expanded) {
          if (queryFilter && !eventMatchesQuery(ev, queryFilter)) continue;
          const eventId = encodeEventId(cal.href, resourceName, ev.recurrenceHandle);
          collected.push({
            sortMs: ev.sortStartUtcMs,
            event: formatContractEvent(eventId, calId, cal.name, ev),
          });
        }
      }
    }

    collected.sort((a, b) => a.sortMs - b.sortMs);
    const truncated = collected.length > limit;
    const events = collected.slice(0, limit).map((x) => x.event);
    const out: CalendarEventsResponse = { events };
    if (truncated) out.truncated = true;
    return out;
  }

  async create(
    creds: CaldavCredentials,
    args: CalendarCreateRequest,
    signal?: AbortSignal,
  ): Promise<CalendarCreateResponse> {
    const title = typeof args.title === "string" ? args.title.trim() : "";
    if (!title || Array.from(title).length > 500) {
      throw new ProviderError("INVALID_INPUT", "`title` (1..500 chars) is required");
    }
    const startStr = typeof args.start === "string" ? args.start.trim() : "";
    if (!startStr) throw new ProviderError("INVALID_INPUT", "`start` is required");
    const endStr = typeof args.end === "string" && args.end.trim() ? args.end.trim() : undefined;
    const tz = typeof args.timeZone === "string" && args.timeZone.trim()
      ? args.timeZone.trim()
      : undefined;
    const allDay = typeof args.allDay === "boolean" ? args.allDay : undefined;
    const displayZone: DisplayZone | undefined = tz
      ? displayZoneFromTzName(tz)
      : displayZoneFromIsoOffset(startStr) ??
        (endStr ? displayZoneFromIsoOffset(endStr) : undefined);

    const start = parseUserTime(startStr, allDay, tz);
    const end = endStr
      ? parseUserTime(endStr, isAllDay(start), tz)
      : addDurationMs(start, isAllDay(start) ? 86_400_000 : 3_600_000);

    const fields = parseOptionalFields(args);
    fields.title = title;
    fields.start = start;
    fields.end = end;

    const { homeUrl, discoveredNow } = await this.ensureHomeUrl(creds, signal);
    const refreshed = { value: discoveredNow };

    let targetCal: CaldavCalendar;
    const calIdArg = typeof args.calendarId === "string" ? args.calendarId.trim() : "";
    if (calIdArg) {
      const href = decodeCalendarId(calIdArg, homeUrl, this.client.validateTargetUrl);
      targetCal = await this.resolveCalendarForWrite(creds, homeUrl, href, refreshed, signal);
    } else {
      if (this.cachedCalendars.length === 0 && !refreshed.value) {
        await this.refreshCalendars(creds, homeUrl, signal);
      }
      const writable = this.cachedCalendars.filter((c) => !c.readOnly);
      if (writable.length === 1) {
        targetCal = writable[0];
      } else {
        throw new ProviderError(
          "INVALID_INPUT",
          '`calendarId` is required (call action="calendars" first)',
        );
      }
    }

    const uid = crypto.randomUUID();
    const ics = buildNewCalendar(uid, fields);
    const { eventUrl } = await this.client.createEvent(creds, targetCal.href, uid, ics, signal);
    const resourceName = extractResourceName(eventUrl, targetCal.href);
    const eventId = encodeEventId(targetCal.href, resourceName, null);
    const calId = encodeCalendarId(targetCal.href);

    return {
      created: true,
      id: eventId,
      calendarId: calId,
      calendar: targetCal.name,
      title,
      start: formatEventTimeIso(start, displayZone),
      end: formatEventTimeIso(end, displayZone),
      allDay: isAllDay(start),
    };
  }

  async update(
    creds: CaldavCredentials,
    args: CalendarUpdateRequest,
    signal?: AbortSignal,
  ): Promise<CalendarUpdateResponse> {
    const eventId = typeof args.eventId === "string" ? args.eventId.trim() : "";
    if (!eventId) throw new ProviderError("INVALID_INPUT", "`eventId` is required");
    const rawScope = args.scope ?? "series";
    if (rawScope !== "series" && rawScope !== "occurrence") {
      throw new ProviderError("INVALID_INPUT", '`scope` must be "series" or "occurrence"');
    }
    const scope: EditScope = rawScope;

    const { homeUrl, discoveredNow } = await this.ensureHomeUrl(creds, signal);
    const refreshed = { value: discoveredNow };
    const { eventUrl, calHref, embeddedRecId } = decodeEventId(
      eventId,
      homeUrl,
      this.client.validateTargetUrl,
    );

    const tz = typeof args.timeZone === "string" && args.timeZone.trim()
      ? args.timeZone.trim()
      : undefined;
    const allDay = typeof args.allDay === "boolean" ? args.allDay : undefined;
    const fields = parseOptionalFields(args);
    fields.inheritTz = !tz;

    if (args.title !== undefined && args.title !== null) {
      if (typeof args.title !== "string") {
        throw new ProviderError("INVALID_INPUT", "`title` must be 1..500 chars");
      }
      const t = args.title.trim();
      if (!t || Array.from(t).length > 500) {
        throw new ProviderError("INVALID_INPUT", "`title` must be 1..500 chars");
      }
      fields.title = t;
    }
    if (typeof args.start === "string" && args.start.trim()) {
      fields.start = parseUserTime(args.start.trim(), allDay, tz);
    }
    if (typeof args.end === "string" && args.end.trim()) {
      const inferredAllDay = allDay ?? (fields.start ? isAllDay(fields.start) : undefined);
      fields.end = parseUserTime(args.end.trim(), inferredAllDay, tz);
    }

    let occStart;
    if (scope === "occurrence") {
      const raw = (typeof args.occurrenceStart === "string" && args.occurrenceStart.trim()) ||
        embeddedRecId;
      if (!raw) {
        throw new ProviderError(
          "INVALID_INPUT",
          '`occurrenceStart` is required when scope="occurrence"',
        );
      }
      occStart = parseUserTime(raw, undefined, tz);
    }

    await this.resolveCalendarForWrite(creds, homeUrl, calHref, refreshed, signal);

    const { ics: currentIcs, etag } = await this.client.getEvent(creds, eventUrl, signal);
    const { ics: patchedIcs, occurrenceHandle } = patchCalendarWithHandle(
      currentIcs,
      scope,
      occStart,
      fields,
    );
    await this.client.updateEvent(creds, eventUrl, etag, patchedIcs, signal);

    const resourceName = extractResourceName(eventUrl, calHref);
    const stableId = scope === "series"
      ? encodeEventId(calHref, resourceName, null)
      : encodeEventId(calHref, resourceName, occurrenceHandle);

    return {
      updated: true,
      id: stableId,
      scope,
    };
  }

  async delete(
    creds: CaldavCredentials,
    args: CalendarDeleteRequest,
    signal?: AbortSignal,
  ): Promise<CalendarDeleteResponse> {
    const eventId = typeof args.eventId === "string" ? args.eventId.trim() : "";
    if (!eventId) throw new ProviderError("INVALID_INPUT", "`eventId` is required");
    const rawScope = args.scope ?? "series";
    if (rawScope !== "series" && rawScope !== "occurrence") {
      throw new ProviderError("INVALID_INPUT", '`scope` must be "series" or "occurrence"');
    }
    const scope: EditScope = rawScope;
    const tz = typeof args.timeZone === "string" && args.timeZone.trim()
      ? args.timeZone.trim()
      : undefined;

    const { homeUrl, discoveredNow } = await this.ensureHomeUrl(creds, signal);
    const refreshed = { value: discoveredNow };
    const { eventUrl, calHref, embeddedRecId } = decodeEventId(
      eventId,
      homeUrl,
      this.client.validateTargetUrl,
    );

    await this.resolveCalendarForWrite(creds, homeUrl, calHref, refreshed, signal);
    const { ics: currentIcs, etag } = await this.client.getEvent(creds, eventUrl, signal);

    if (scope === "series") {
      await this.client.deleteEvent(creds, eventUrl, etag, signal);
    } else {
      const raw = (typeof args.occurrenceStart === "string" && args.occurrenceStart.trim()) ||
        embeddedRecId;
      if (!raw) {
        throw new ProviderError(
          "INVALID_INPUT",
          '`occurrenceStart` is required when scope="occurrence"',
        );
      }
      const occTime = parseUserTime(raw, undefined, tz);
      const updatedIcs = deleteOccurrence(currentIcs, occTime);
      await this.client.updateEvent(creds, eventUrl, etag, updatedIcs, signal);
    }

    return {
      deleted: true,
      id: eventId,
      scope,
    };
  }
}
