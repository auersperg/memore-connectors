/** Local contract and harness types matching `providers/sdk/contracts.ts` (`calendar@1`). */

export type NativeId = string;
export type EventAvailability = "busy" | "free";
export type RecurrenceScope = "series" | "occurrence";
export type RruleFreq = "daily" | "weekly" | "monthly" | "yearly";

export type ProviderErrorCode =
  | "INVALID_INPUT"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "RATE_LIMITED"
  | "UNSUPPORTED"
  | "PAYLOAD_TOO_LARGE"
  | "NOT_CONFIGURED"
  | "MISSING_SECRET"
  | "SOURCE_UNAVAILABLE"
  | "UNAVAILABLE"
  | "INTERNAL";

export interface CalendarCapabilities {
  supportsWrite: boolean;
  supportsRecurrenceEdit: boolean;
  supportsAlarms: boolean;
  supportsAvailability: boolean;
  supportsAttendeesRead: boolean;
  supportsTimeZones: boolean;
  supportsWatch: boolean;
}

export interface RruleSpec {
  freq: RruleFreq;
  interval?: number | null;
  count?: number | null;
  until?: string | null;
  byDay?: string[];
  byMonthDay?: number[];
  byMonth?: number[];
  bySetPos?: number[];
}

export type RruleInput = string | RruleSpec;

export interface CalendarInfo {
  id: NativeId;
  name: string;
  color?: string | null;
  readOnly: boolean;
}

export interface CalendarAttendee {
  email: string;
  name?: string | null;
  status?: string | null;
}

export interface CalendarEvent {
  id: NativeId;
  calendarId: NativeId;
  calendar: string;
  title: string;
  start: string;
  end: string;
  allDay?: boolean | null;
  timeZone?: string | null;
  location?: string | null;
  notes?: string | null;
  url?: string | null;
  alarms?: number[];
  recurring?: boolean | null;
  rrule?: string | null;
  availability?: EventAvailability | null;
  attendees?: CalendarAttendee[];
  sortStartUtc?: string | null;
}

export type CalendarListCalendarsRequest = Record<string, never>;

export interface CalendarListCalendarsResponse {
  calendars: CalendarInfo[];
}

export interface CalendarEventsRequest {
  from: string;
  to: string;
  calendarIds?: NativeId[];
  query?: string | null;
  timeZone?: string | null;
  limit?: number | null;
}

export interface CalendarEventsResponse {
  events: CalendarEvent[];
  truncated?: boolean | null;
}

export interface CalendarCreateRequest {
  calendarId?: NativeId | null;
  title: string;
  start: string;
  end?: string | null;
  allDay?: boolean | null;
  timeZone?: string | null;
  location?: string | null;
  notes?: string | null;
  url?: string | null;
  alarms?: number[] | null;
  rrule?: RruleInput | null;
  availability?: EventAvailability | null;
}

export interface CalendarCreateResponse {
  created: boolean;
  id: NativeId;
  calendarId: NativeId;
  calendar: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
}

export interface CalendarUpdateRequest {
  eventId: NativeId;
  scope?: RecurrenceScope | null;
  occurrenceStart?: string | null;
  title?: string | null;
  start?: string | null;
  end?: string | null;
  allDay?: boolean | null;
  timeZone?: string | null;
  location?: string | null;
  notes?: string | null;
  url?: string | null;
  alarms?: number[] | null;
  rrule?: RruleInput | null;
  availability?: EventAvailability | null;
}

export interface CalendarUpdateResponse {
  updated: boolean;
  id: NativeId;
  scope: RecurrenceScope;
}

export interface CalendarDeleteRequest {
  eventId: NativeId;
  scope?: RecurrenceScope | null;
  occurrenceStart?: string | null;
  timeZone?: string | null;
}

export interface CalendarDeleteResponse {
  deleted: boolean;
  id: NativeId;
  scope: RecurrenceScope;
}

export interface SecretAccessor {
  readonly mode: "sealed" | "process";
  get(key: string): string | undefined;
  require(key: string): string;
  keys(): string[];
}

export interface CallContext {
  signal: AbortSignal;
  access: "read" | "write";
  secretMode: "sealed" | "process";
  secrets: SecretAccessor;
}
