// Full MMP/1 `calendar@1` CalDAV implementation shared by `caldav` and `icloud` modules.

import { ModuleError } from '@memore/module';
import type {
  Calendar1Calendar,
  Calendar1CreateInput,
  Calendar1CreateOutput,
  Calendar1DeleteInput,
  Calendar1DeleteOutput,
  Calendar1Event,
  Calendar1EventInput,
  Calendar1EventOutput,
  Calendar1EventsInput,
  Calendar1EventsOutput,
  Calendar1UpdateInput,
  Calendar1UpdateOutput,
} from '@memore/module/contracts/calendar@1';
import {
  checkDavReadStatus,
  checkDavWriteStatus,
  type DavAuthProvider,
  type DavClientConfig,
  davPropfind,
  davReport,
  davSend,
  resolveDavHref,
  validateDavTargetUrl,
} from './dav.js';
import {
  base64UrlDecode,
  base64UrlEncode,
  ensureTrailingSlash,
  FoldedQuery,
  is200Status,
  parseSingleHrefProp,
  scanXml,
  strictUtf8Decoder,
  textEncoder,
} from './encoding.js';
import {
  addDurationMs,
  buildNewCalendar,
  deleteCalendarOccurrence,
  type DisplayZone,
  displayZoneFromIsoOffset,
  displayZoneFromTzName,
  type EventFields,
  expandCalendarIn,
  type ExpandedEvent,
  extractSingleEvent,
  isAllDay,
  normalizeRrule,
  parseUserTime,
  parseWindowBound,
  patchCalendar,
  validateIcsUrl,
} from './ical.js';

interface CaldavCalendarMeta {
  readonly href: string;
  readonly name: string;
  readonly color: string | null;
  readonly readOnly: boolean;
  readonly shared: boolean;
  readonly timeZone: string | null;
}

interface CaldavEventResource {
  readonly href: string;
  readonly etag: string | null;
  readonly ics: string;
}

/* ---- Handle Codec ---- */

export function encodeCalendarId(calHref: string): string {
  return base64UrlEncode(textEncoder.encode(calHref));
}

function decodeCalendarId(cfg: DavClientConfig, id: string, homeUrl: string): string {
  let href: string;
  try {
    href = strictUtf8Decoder.decode(base64UrlDecode(id));
  } catch {
    throw new ModuleError('INVALID_INPUT', 'Invalid calendarId.');
  }
  let parsed: URL;
  try {
    parsed = new URL(href);
  } catch {
    throw new ModuleError('INVALID_INPUT', 'Invalid calendarId.');
  }
  validateDavTargetUrl(cfg, parsed);
  const home = new URL(homeUrl);
  if (parsed.origin !== home.origin || !parsed.pathname.startsWith(ensureTrailingSlash(home.pathname))) {
    throw new ModuleError('INVALID_INPUT', 'Calendar does not belong to account.');
  }
  return href;
}

export function encodeEventId(calHref: string, resourceName: string, recurrenceId: string | null): string {
  return base64UrlEncode(textEncoder.encode(JSON.stringify([calHref, resourceName, recurrenceId])));
}

function decodeEventId(
  cfg: DavClientConfig,
  id: string,
  homeUrl: string,
): { readonly eventUrl: string; readonly calHref: string; readonly embeddedRecId: string | null } {
  let tuple: unknown;
  try {
    tuple = JSON.parse(strictUtf8Decoder.decode(base64UrlDecode(id)));
  } catch {
    throw new ModuleError('INVALID_INPUT', 'Invalid eventId.');
  }
  if (
    !Array.isArray(tuple) ||
    tuple.length !== 3 ||
    typeof tuple[0] !== 'string' ||
    typeof tuple[1] !== 'string' ||
    (tuple[2] !== null && typeof tuple[2] !== 'string')
  ) {
    throw new ModuleError('INVALID_INPUT', 'Invalid eventId.');
  }
  const [calHref, resourceName, recId] = tuple as [string, string, string | null];
  const validatedCal = decodeCalendarId(cfg, encodeCalendarId(calHref), homeUrl);
  if (
    !resourceName ||
    resourceName.length > 256 ||
    resourceName.includes('/') ||
    resourceName.includes('\\') ||
    resourceName.includes('..') ||
    resourceName.includes('?') ||
    resourceName.includes('#')
  ) {
    throw new ModuleError('INVALID_INPUT', 'Invalid eventId.');
  }
  const eventUrl = `${ensureTrailingSlash(validatedCal)}${resourceName}`;
  validateDavTargetUrl(cfg, new URL(eventUrl));
  return { eventUrl, calHref: validatedCal, embeddedRecId: recId };
}

function extractResourceName(eventHref: string, calHref: string): string {
  const prefix = ensureTrailingSlash(calHref);
  const seg = eventHref.startsWith(prefix) ? eventHref.slice(prefix.length) : (eventHref.split('/').pop() ?? '');
  if (!seg || seg.includes('/') || seg.includes('..')) {
    throw new ModuleError('UNAVAILABLE', 'Unexpected event resource href from CalDAV server.');
  }
  return seg;
}

/* ---- XML Parsers ---- */

function normalizeColor(raw: string | undefined): string | null {
  if (!raw) return null;
  const m = /^#([0-9a-fA-F]{6})([0-9a-fA-F]{2})?$/.exec(raw.trim());
  return m ? `#${m[1]!.toUpperCase()}` : null;
}

function extractTimezoneFromCalendarTz(raw: string | undefined): string | null {
  if (!raw) return null;
  const m = /^TZID:(.+)$/m.exec(raw);
  return m ? m[1]!.trim().slice(0, 100) : null;
}

function parseCalendarsXml(xml: string, homeUrl: URL, cfg: DavClientConfig): CaldavCalendarMeta[] {
  const stack: string[] = [];
  const out: CaldavCalendarMeta[] = [];
  let cur: {
    href: string;
    isCalendar: boolean;
    isScheduleBox: boolean;
    isSubscribed: boolean;
    isShared: boolean;
    displayName?: string;
    color?: string;
    calTz?: string;
    components: string[];
    hasPriv: boolean;
    canWrite: boolean;
  } | null = null;
  let inPropstat = false;
  let psStatus = '';
  let ps: {
    isCalendar: boolean;
    isScheduleBox: boolean;
    isSubscribed: boolean;
    isShared: boolean;
    displayName?: string;
    color?: string;
    calTz?: string;
    components: string[];
    hasPriv: boolean;
    canWrite: boolean;
  } = {
    isCalendar: false,
    isScheduleBox: false,
    isSubscribed: false,
    isShared: false,
    components: [],
    hasPriv: false,
    canWrite: false,
  };
  let textBuf = '';

  const onTag = (name: string, attrs: Record<string, string>) => {
    if (stack.includes('resourcetype')) {
      if (name === 'calendar') ps.isCalendar = true;
      if (name === 'schedule-inbox' || name === 'schedule-outbox') ps.isScheduleBox = true;
      if (name === 'subscribed') ps.isSubscribed = true;
      if (name === 'shared' || name === 'shared-owner') ps.isShared = true;
    }
    if (name === 'comp' && stack.includes('supported-calendar-component-set') && attrs.name) {
      ps.components.push(attrs.name.toUpperCase());
    }
    if (name === 'current-user-privilege-set') ps.hasPriv = true;
    if (
      (name === 'write' || name === 'write-content' || name === 'all') &&
      stack.includes('current-user-privilege-set')
    ) {
      ps.canWrite = true;
    }
  };

  scanXml(
    xml,
    {
      onStart(name, attrs) {
        if (name === 'response') {
          cur = {
            href: '',
            isCalendar: false,
            isScheduleBox: false,
            isSubscribed: false,
            isShared: false,
            components: [],
            hasPriv: false,
            canWrite: false,
          };
        } else if (name === 'propstat') {
          inPropstat = true;
          psStatus = '';
          ps = {
            isCalendar: false,
            isScheduleBox: false,
            isSubscribed: false,
            isShared: false,
            components: [],
            hasPriv: false,
            canWrite: false,
          };
        } else if (inPropstat) {
          onTag(name, attrs);
        }
        textBuf = '';
        stack.push(name);
      },
      onEmpty(name, attrs) {
        if (inPropstat) onTag(name, attrs);
      },
      onText(t) {
        textBuf += t;
      },
      onEnd(name) {
        if (cur) {
          if (name === 'href' && stack.length >= 2 && stack[stack.length - 2] === 'response') {
            cur.href = textBuf.trim();
          } else if (inPropstat) {
            if (name === 'status' && stack.length >= 2 && stack[stack.length - 2] === 'propstat') {
              psStatus = textBuf.trim();
            } else if (name === 'displayname') {
              const t = textBuf.trim();
              if (t) ps.displayName = t;
            } else if (name === 'calendar-color') {
              const t = textBuf.trim();
              if (t) ps.color = t;
            } else if (name === 'calendar-timezone') {
              const t = textBuf.trim();
              if (t) ps.calTz = t;
            } else if (name === 'propstat') {
              if (!psStatus || is200Status(psStatus)) {
                if (ps.isCalendar) cur.isCalendar = true;
                if (ps.isScheduleBox) cur.isScheduleBox = true;
                if (ps.isSubscribed) cur.isSubscribed = true;
                if (ps.isShared) cur.isShared = true;
                if (ps.displayName !== undefined) cur.displayName = ps.displayName;
                if (ps.color !== undefined) cur.color = ps.color;
                if (ps.calTz !== undefined) cur.calTz = ps.calTz;
                if (ps.components.length > 0) cur.components.push(...ps.components);
                if (ps.hasPriv) {
                  cur.hasPriv = true;
                  if (ps.canWrite) cur.canWrite = true;
                }
              }
              inPropstat = false;
            }
          }
          if (name === 'response') {
            const done = cur;
            cur = null;
            if (
              done.isCalendar &&
              !done.isScheduleBox &&
              done.href &&
              (done.components.length === 0 || done.components.includes('VEVENT'))
            ) {
              try {
                const resolved = resolveDavHref(cfg, homeUrl, done.href);
                out.push({
                  href: resolved.href,
                  name: (done.displayName ?? 'Calendar').slice(0, 200),
                  color: normalizeColor(done.color),
                  readOnly: done.isSubscribed || (done.hasPriv && !done.canWrite),
                  shared: done.isSubscribed || done.isShared,
                  timeZone: extractTimezoneFromCalendarTz(done.calTz),
                });
              } catch {
                // ignore out-of-origin hrefs
              }
            }
          }
        }
        textBuf = '';
        stack.pop();
      },
    },
    'Malformed XML from CalDAV server.',
  );

  out.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.href.localeCompare(b.href));
  return out;
}

function parseCalendarQueryXml(xml: string, calUrl: URL, cfg: DavClientConfig): CaldavEventResource[] {
  const stack: string[] = [];
  const out: CaldavEventResource[] = [];
  let href = '';
  let etag: string | null = null;
  let data: string | null = null;
  let inPropstat = false;
  let psStatus = '';
  let psEtag: string | null = null;
  let psData: string | null = null;
  let textBuf = '';

  scanXml(
    xml,
    {
      onStart(name) {
        if (name === 'response') {
          href = '';
          etag = null;
          data = null;
        } else if (name === 'propstat') {
          inPropstat = true;
          psStatus = '';
          psEtag = null;
          psData = null;
        }
        textBuf = '';
        stack.push(name);
      },
      onText(t) {
        textBuf += t;
      },
      onEnd(name) {
        if (name === 'href' && stack.length >= 2 && stack[stack.length - 2] === 'response') {
          href = textBuf.trim();
        } else if (inPropstat) {
          if (name === 'status' && stack.length >= 2 && stack[stack.length - 2] === 'propstat') {
            psStatus = textBuf.trim();
          } else if (name === 'getetag') {
            const t = textBuf.trim();
            if (t) psEtag = t;
          } else if (name === 'calendar-data') {
            if (textBuf.trim()) psData = textBuf;
          } else if (name === 'propstat') {
            if (!psStatus || is200Status(psStatus)) {
              if (psEtag !== null) etag = psEtag;
              if (psData !== null) data = psData;
            }
            inPropstat = false;
          }
        } else if (name === 'response' && data && href) {
          try {
            const resolved = resolveDavHref(cfg, calUrl, href);
            out.push({ href: resolved.href, etag, ics: data });
          } catch {
            // skip invalid
          }
        }
        textBuf = '';
        stack.pop();
      },
    },
    'Malformed calendar-query XML from CalDAV server.',
  );

  return out;
}

/* ---- CalDAV Protocol Operations ---- */

async function discoverCaldav(
  cfg: DavClientConfig,
  auth: DavAuthProvider,
): Promise<{ readonly homeUrl: string; readonly calendars: readonly CaldavCalendarMeta[] }> {
  const principalXml = `<?xml version="1.0" encoding="utf-8"?>
<D:propfind xmlns:D="DAV:">
  <D:prop><D:current-user-principal/></D:prop>
</D:propfind>`;
  const p1 = await davPropfind(cfg, auth, cfg.baseUrl, '0', principalXml);
  checkDavReadStatus(p1.status, cfg.serviceLabel, 'Calendar principal');
  const principalHref = parseSingleHrefProp(p1.body, 'current-user-principal');
  if (!principalHref) {
    throw new ModuleError('UNAVAILABLE', `${cfg.serviceLabel} did not return a user principal.`);
  }
  const principalUrl = resolveDavHref(cfg, p1.finalUrl, principalHref);

  const homeXml = `<?xml version="1.0" encoding="utf-8"?>
<D:propfind xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
  <D:prop><C:calendar-home-set/></D:prop>
</D:propfind>`;
  const p2 = await davPropfind(cfg, auth, principalUrl, '0', homeXml);
  checkDavReadStatus(p2.status, cfg.serviceLabel, 'Calendar home');
  const homeHref = parseSingleHrefProp(p2.body, 'calendar-home-set');
  if (!homeHref) {
    throw new ModuleError('UNAVAILABLE', `${cfg.serviceLabel} did not return a calendar home.`);
  }
  const homeUrl = resolveDavHref(cfg, p2.finalUrl, homeHref);

  const listXml = `<?xml version="1.0" encoding="utf-8"?>
<D:propfind xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:CS="http://calendarserver.org/ns/" xmlns:CA="http://apple.com/ns/ical/">
  <D:prop>
    <D:resourcetype/>
    <D:displayname/>
    <CA:calendar-color/>
    <C:calendar-timezone/>
    <C:supported-calendar-component-set/>
    <CS:getctag/>
    <D:current-user-privilege-set/>
  </D:prop>
</D:propfind>`;
  const p3 = await davPropfind(cfg, auth, homeUrl, '1', listXml);
  checkDavReadStatus(p3.status, cfg.serviceLabel, 'Calendars');
  const calendars = parseCalendarsXml(p3.body, p3.finalUrl, cfg);
  return { homeUrl: homeUrl.href, calendars };
}

function formatUtcCompact(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}T${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
}

async function queryCalendarEvents(
  cfg: DavClientConfig,
  auth: DavAuthProvider,
  calHref: string,
  fromMs: number,
  toMs: number,
): Promise<CaldavEventResource[]> {
  const padMs = 86_400_000;
  const startStr = formatUtcCompact(fromMs - padMs);
  const endStr = formatUtcCompact(toMs + padMs);
  const body = `<?xml version="1.0" encoding="utf-8"?>
<C:calendar-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
  <D:prop>
    <D:getetag/>
    <C:calendar-data/>
  </D:prop>
  <C:filter>
    <C:comp-filter name="VCALENDAR">
      <C:comp-filter name="VEVENT">
        <C:time-range start="${startStr}" end="${endStr}"/>
      </C:comp-filter>
    </C:comp-filter>
  </C:filter>
</C:calendar-query>`;
  const calUrl = new URL(calHref);
  const res = await davReport(cfg, auth, calUrl, '1', body);
  checkDavReadStatus(res.status, cfg.serviceLabel, 'Calendar');
  return parseCalendarQueryXml(res.body, res.finalUrl, cfg);
}

function toContractEvent(
  eventId: string,
  calendarId: string,
  ev: ExpandedEvent,
  etag: string | null,
): Calendar1Event {
  return {
    id: eventId,
    calendarId,
    title: ev.title,
    start: ev.start,
    end: ev.end,
    allDay: ev.allDay,
    ...(ev.timeZone !== null ? { timeZone: ev.timeZone } : {}),
    ...(ev.location !== null ? { location: ev.location } : {}),
    ...(ev.description !== null ? { description: ev.description } : {}),
    ...(ev.rrule !== null ? { rrule: ev.rrule } : {}),
    ...(ev.status !== null ? { status: ev.status } : {}),
    ...(ev.availability !== null ? { availability: ev.availability } : {}),
    ...(ev.url !== null ? { url: ev.url } : {}),
    ...(ev.attendees.length > 0 ? { attendees: ev.attendees } : {}),
    ...(etag !== null ? { etag } : {}),
  };
}

function eventMatchesQuery(ev: ExpandedEvent, fq: FoldedQuery): boolean {
  const fields: string[] = [ev.title];
  if (ev.location) fields.push(ev.location);
  if (ev.description) fields.push(ev.description);
  for (const a of ev.attendees) {
    fields.push(a.email);
    if (a.name) fields.push(a.name);
  }
  return fq.matchesFields(fields);
}

function parseOptionalFields(input: {
  readonly location?: string;
  readonly description?: string;
  readonly url?: string;
  readonly rrule?: string;
  readonly availability?: 'busy' | 'free';
  readonly attendees?: readonly string[];
  readonly alarms?: readonly number[];
}): EventFields {
  const fields: EventFields = {};
  if (input.location !== undefined) {
    const t = input.location.trim();
    fields.location = t.length === 0 ? null : t;
  }
  if (input.description !== undefined) {
    const t = input.description.trim();
    fields.description = t.length === 0 ? null : t;
  }
  if (input.url !== undefined) {
    const t = input.url.trim();
    fields.url = t.length === 0 ? null : validateIcsUrl(t);
  }
  if (input.rrule !== undefined) {
    fields.rrule = input.rrule.trim() === '' ? null : normalizeRrule(input.rrule);
  }
  if (input.availability !== undefined) fields.availability = input.availability;
  if (input.attendees !== undefined) fields.attendees = input.attendees;
  if (input.alarms !== undefined) fields.alarms = [...new Set(input.alarms)];
  return fields;
}

/* ---- Exported Contract Handlers ---- */

export interface CaldavCallCtx extends DavAuthProvider {
  readonly call: { readonly id: string };
  readonly timeZone: string;
}

export async function verifyCaldav(cfg: DavClientConfig, ctx: CaldavCallCtx): Promise<void> {
  await discoverCaldav(cfg, ctx);
}

export async function caldavCalendars(
  cfg: DavClientConfig,
  ctx: CaldavCallCtx,
): Promise<{ readonly calendars: readonly Calendar1Calendar[] }> {
  const { calendars } = await discoverCaldav(cfg, ctx);
  let primaryIdx = calendars.findIndex((c) => !c.readOnly && !c.shared);
  if (primaryIdx === -1) primaryIdx = calendars.findIndex((c) => !c.readOnly);
  if (primaryIdx === -1 && calendars.length > 0) primaryIdx = 0;

  return {
    calendars: calendars.map((c, idx) => ({
      id: encodeCalendarId(c.href),
      name: c.name,
      primary: idx === primaryIdx,
      readOnly: c.readOnly,
      shared: c.shared,
      timeZone: c.timeZone,
      color: c.color,
    })),
  };
}

export async function caldavEvents(
  cfg: DavClientConfig,
  input: Calendar1EventsInput,
  ctx: CaldavCallCtx,
): Promise<Calendar1EventsOutput> {
  const displayZone: DisplayZone | undefined =
    displayZoneFromIsoOffset(input.from) ??
    displayZoneFromIsoOffset(input.to) ??
    (ctx.timeZone ? displayZoneFromTzName(ctx.timeZone) : undefined);

  const fromMs = parseWindowBound(input.from, false, displayZone);
  const toMs = parseWindowBound(input.to, true, displayZone);
  if (toMs < fromMs) throw new ModuleError('INVALID_INPUT', '"to" must be after "from".');
  if (toMs - fromMs > 366 * 86_400_000) {
    throw new ModuleError('INVALID_INPUT', 'Date window must not exceed 366 days.');
  }
  const limit = Math.min(200, Math.max(1, input.limit ?? 50));
  const fq = input.query ? FoldedQuery.parse(input.query) : null;

  const { homeUrl, calendars } = await discoverCaldav(cfg, ctx);
  const requestedIds: string[] = [];
  if (input.calendarId) requestedIds.push(input.calendarId);
  if (input.calendarIds) {
    for (const id of input.calendarIds) if (!requestedIds.includes(id)) requestedIds.push(id);
  }
  const targetCals =
    requestedIds.length > 0
      ? requestedIds.map((id) => {
          const href = decodeCalendarId(cfg, id, homeUrl);
          const found = calendars.find((c) => c.href === href);
          if (!found) throw new ModuleError('NOT_FOUND', 'Calendar not found.');
          return found;
        })
      : [...calendars];

  const collected: { sortMs: number; event: Calendar1Event }[] = [];
  for (const cal of targetCals) {
    const resources = await queryCalendarEvents(cfg, ctx, cal.href, fromMs, toMs);
    const calId = encodeCalendarId(cal.href);
    for (const res of resources) {
      let expanded: ExpandedEvent[];
      try {
        expanded = expandCalendarIn(res.ics, fromMs, toMs, displayZone);
      } catch {
        continue;
      }
      const resourceName = extractResourceName(res.href, cal.href);
      for (const ev of expanded) {
        if (fq && !eventMatchesQuery(ev, fq)) continue;
        const eventId = encodeEventId(cal.href, resourceName, ev.recurrenceHandle);
        collected.push({ sortMs: ev.sortStartUtcMs, event: toContractEvent(eventId, calId, ev, res.etag) });
      }
    }
  }

  collected.sort((a, b) => a.sortMs - b.sortMs);
  const truncated = collected.length > limit;
  return { events: collected.slice(0, limit).map((x) => x.event), truncated };
}

export async function caldavEvent(
  cfg: DavClientConfig,
  input: Calendar1EventInput,
  ctx: CaldavCallCtx,
): Promise<Calendar1EventOutput> {
  const { homeUrl } = await discoverCaldav(cfg, ctx);
  const { eventUrl, calHref, embeddedRecId } = decodeEventId(cfg, input.eventId, homeUrl);
  const res = await davSend(cfg, ctx, 'GET', new URL(eventUrl));
  checkDavReadStatus(res.status, cfg.serviceLabel, 'Calendar event');
  const displayZone = ctx.timeZone ? displayZoneFromTzName(ctx.timeZone) : undefined;
  const ev = extractSingleEvent(res.body, embeddedRecId, displayZone);
  return toContractEvent(input.eventId, encodeCalendarId(calHref), ev, res.headers.get('etag'));
}

export async function caldavCreate(
  cfg: DavClientConfig,
  input: Calendar1CreateInput,
  ctx: CaldavCallCtx,
): Promise<Calendar1CreateOutput> {
  const title = input.title.trim();
  if (!title) throw new ModuleError('INVALID_INPUT', 'Event title is required.');
  const { homeUrl, calendars } = await discoverCaldav(cfg, ctx);
  const calHref = decodeCalendarId(cfg, input.calendarId, homeUrl);
  const cal = calendars.find((c) => c.href === calHref);
  if (!cal) throw new ModuleError('NOT_FOUND', 'Calendar not found.');
  if (cal.readOnly) throw new ModuleError('FORBIDDEN', `Calendar "${cal.name}" is read-only.`);

  const tz = input.timeZone?.trim() || undefined;
  const start = parseUserTime(input.start, input.allDay, tz);
  const end = parseUserTime(input.end, isAllDay(start), tz);
  const fields = parseOptionalFields(input);
  fields.title = title;
  fields.start = start;
  fields.end = end;

  const uid = `memore-${ctx.call.id}`;
  const ics = buildNewCalendar(uid, fields);
  const eventUrl = new URL(`${ensureTrailingSlash(calHref)}${uid}.ics`);
  const res = await davSend(cfg, ctx, 'PUT', eventUrl, {
    contentType: 'text/calendar; charset=utf-8',
    ifNoneMatch: '*',
    body: ics,
  });
  checkDavWriteStatus(res.status, cfg.serviceLabel, 'Calendar event');
  const resourceName = extractResourceName(res.finalUrl.href, calHref);
  return {
    id: encodeEventId(calHref, resourceName, null),
    calendarId: encodeCalendarId(calHref),
    etag: res.headers.get('etag'),
  };
}

export async function caldavUpdate(
  cfg: DavClientConfig,
  input: Calendar1UpdateInput,
  ctx: CaldavCallCtx,
): Promise<Calendar1UpdateOutput> {
  const { homeUrl, calendars } = await discoverCaldav(cfg, ctx);
  const { eventUrl, calHref, embeddedRecId } = decodeEventId(cfg, input.eventId, homeUrl);
  const cal = calendars.find((c) => c.href === calHref);
  if (!cal) throw new ModuleError('NOT_FOUND', 'Calendar not found.');
  if (cal.readOnly) throw new ModuleError('FORBIDDEN', `Calendar "${cal.name}" is read-only.`);

  const getRes = await davSend(cfg, ctx, 'GET', new URL(eventUrl));
  checkDavReadStatus(getRes.status, cfg.serviceLabel, 'Calendar event');
  const etag = input.etag ?? getRes.headers.get('etag') ?? undefined;

  const tz = input.timeZone?.trim() || undefined;
  const fields = parseOptionalFields(input);
  fields.inheritTz = !tz;
  if (input.title !== undefined) {
    const t = input.title.trim();
    if (!t) throw new ModuleError('INVALID_INPUT', 'Event title cannot be empty.');
    fields.title = t;
  }
  if (input.start !== undefined) fields.start = parseUserTime(input.start, input.allDay, tz);
  if (input.end !== undefined) {
    const inferredAllDay = input.allDay ?? (fields.start ? isAllDay(fields.start) : undefined);
    fields.end = parseUserTime(input.end, inferredAllDay, tz);
  }

  const scope = input.scope ?? 'series';
  let occStart;
  if (scope !== 'series') {
    const raw = input.occurrenceStart?.trim() || embeddedRecId;
    if (!raw) throw new ModuleError('INVALID_INPUT', `occurrenceStart is required when scope="${scope}".`);
    occStart = parseUserTime(raw, undefined, tz);
  }

  const patched = patchCalendar(getRes.body, scope, occStart, fields);
  const putRes = await davSend(cfg, ctx, 'PUT', new URL(eventUrl), {
    contentType: 'text/calendar; charset=utf-8',
    ...(etag ? { ifMatch: etag } : {}),
    body: patched.ics,
  });
  checkDavWriteStatus(putRes.status, cfg.serviceLabel, 'Calendar event');

  if (patched.splitNewIcs) {
    const uidMatch = /^UID:(.+)$/m.exec(patched.splitNewIcs);
    const newUid = uidMatch?.[1]?.trim() || crypto.randomUUID();
    const newUrl = new URL(`${ensureTrailingSlash(calHref)}${newUid}.ics`);
    const newRes = await davSend(cfg, ctx, 'PUT', newUrl, {
      contentType: 'text/calendar; charset=utf-8',
      ifNoneMatch: '*',
      body: patched.splitNewIcs,
    });
    checkDavWriteStatus(newRes.status, cfg.serviceLabel, 'Calendar event');
    const newName = extractResourceName(newRes.finalUrl.href, calHref);
    return {
      id: encodeEventId(calHref, newName, null),
      calendarId: encodeCalendarId(calHref),
      etag: newRes.headers.get('etag'),
    };
  }

  const resourceName = extractResourceName(eventUrl, calHref);
  return {
    id: encodeEventId(calHref, resourceName, scope === 'series' ? null : patched.occurrenceHandle),
    calendarId: encodeCalendarId(calHref),
    etag: putRes.headers.get('etag'),
  };
}

export async function caldavDelete(
  cfg: DavClientConfig,
  input: Calendar1DeleteInput,
  ctx: CaldavCallCtx,
): Promise<Calendar1DeleteOutput> {
  const { homeUrl, calendars } = await discoverCaldav(cfg, ctx);
  const { eventUrl, calHref, embeddedRecId } = decodeEventId(cfg, input.eventId, homeUrl);
  const cal = calendars.find((c) => c.href === calHref);
  if (!cal) throw new ModuleError('NOT_FOUND', 'Calendar not found.');
  if (cal.readOnly) throw new ModuleError('FORBIDDEN', `Calendar "${cal.name}" is read-only.`);

  const scope = input.scope ?? 'series';
  if (scope === 'series') {
    const delRes = await davSend(cfg, ctx, 'DELETE', new URL(eventUrl), {
      ...(input.etag ? { ifMatch: input.etag } : {}),
    });
    checkDavWriteStatus(delRes.status, cfg.serviceLabel, 'Calendar event');
    return { deleted: true };
  }

  const raw = input.occurrenceStart?.trim() || embeddedRecId;
  if (!raw) throw new ModuleError('INVALID_INPUT', `occurrenceStart is required when scope="${scope}".`);
  const occTime = parseUserTime(raw);

  const getRes = await davSend(cfg, ctx, 'GET', new URL(eventUrl));
  checkDavReadStatus(getRes.status, cfg.serviceLabel, 'Calendar event');
  const etag = input.etag ?? getRes.headers.get('etag') ?? undefined;
  const updatedIcs = deleteCalendarOccurrence(getRes.body, occTime, scope);
  const putRes = await davSend(cfg, ctx, 'PUT', new URL(eventUrl), {
    contentType: 'text/calendar; charset=utf-8',
    ...(etag ? { ifMatch: etag } : {}),
    body: updatedIcs,
  });
  checkDavWriteStatus(putRes.status, cfg.serviceLabel, 'Calendar event');
  return { deleted: true };
}
