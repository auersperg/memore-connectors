// Self-contained types matching `providers/sdk/contracts.ts` (`calendar@1`)
// and `providers/runtime/harness.ts` (`memore-provider/1`).
// Kept inside the package directory so `validate_source_imports` stays strictly
// self-contained without `../../` escapes.

export type NativeId = string;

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

export type EventAvailability = "busy" | "free";
export type RecurrenceScope = "series" | "occurrence";
export type RruleFreq = "daily" | "weekly" | "monthly" | "yearly";

export type RruleSpec = {
  freq: RruleFreq;
  interval?: number | null;
  count?: number | null;
  until?: string | null;
  byDay?: Array<string>;
  byMonthDay?: Array<number>;
  byMonth?: Array<number>;
  bySetPos?: Array<number>;
};

export type RruleInput = string | RruleSpec;

export type CalendarInfo = {
  id: NativeId;
  name: string;
  color?: string | null;
  readOnly: boolean;
};

export type CalendarAttendee = {
  email: string;
  name?: string | null;
  status?: string | null;
};

export type CalendarEvent = {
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
  alarms?: Array<number>;
  recurring?: boolean | null;
  rrule?: string | null;
  availability?: EventAvailability | null;
  attendees?: Array<CalendarAttendee>;
  sortStartUtc?: string | null;
};

export type CalendarListCalendarsRequest = Record<string, never>;
export type CalendarListCalendarsResponse = {
  calendars: Array<CalendarInfo>;
};

export type CalendarEventsRequest = {
  from: string;
  to: string;
  calendarIds?: Array<NativeId>;
  query?: string | null;
  timeZone?: string | null;
  limit?: number | null;
};

export type CalendarEventsResponse = {
  events: Array<CalendarEvent>;
  truncated?: boolean | null;
};

export type CalendarCreateRequest = {
  calendarId?: NativeId | null;
  title: string;
  start: string;
  end?: string | null;
  allDay?: boolean | null;
  timeZone?: string | null;
  location?: string | null;
  notes?: string | null;
  url?: string | null;
  alarms?: Array<number> | null;
  rrule?: RruleInput | null;
  availability?: EventAvailability | null;
};

export type CalendarCreateResponse = {
  created: boolean;
  id: NativeId;
  calendarId: NativeId;
  calendar: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
};

export type CalendarUpdateRequest = {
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
  alarms?: Array<number> | null;
  rrule?: RruleInput | null;
  availability?: EventAvailability | null;
};

export type CalendarUpdateResponse = {
  updated: boolean;
  id: NativeId;
  scope: RecurrenceScope;
};

export type CalendarDeleteRequest = {
  eventId: NativeId;
  scope?: RecurrenceScope | null;
  occurrenceStart?: string | null;
  timeZone?: string | null;
};

export type CalendarDeleteResponse = {
  deleted: boolean;
  id: NativeId;
  scope: RecurrenceScope;
};

// Instance configuration accepted in `init(ctx.config)`.
export type CaldavProviderConfig = {
  preset?: "icloud" | "generic";
  baseUrl?: string;
  scheme?: "https" | "http";
  host?: string;
  port?: number;
  basePath?: string;
};

// Runtime types matching `providers/runtime/harness.ts`.
export type SecretMode = "sealed" | "process";
export type AccessKind = "read" | "write";
export type LogLevel = "debug" | "info" | "warn" | "error";

export interface SecretAccessor {
  readonly mode: SecretMode;
  get(key: string): string | undefined;
  require(key: string): string;
  keys(): string[];
}

export interface HostApi {
  fetch(req: {
    method: string;
    url: string;
    headers?: Record<string, string>;
    body?: string;
  }): Promise<{
    status: number;
    headers: Record<string, string>;
    body: string;
  }>;
  log(level: LogLevel, message: string, fields?: Record<string, unknown>): Promise<void>;
}

export interface InitContext {
  accountId: string;
  instanceId: string;
  packageHash: string;
  secretMode: SecretMode;
  secrets: SecretAccessor;
  config: unknown;
  host: HostApi;
}

export interface CallContext {
  signal: AbortSignal;
  access: AccessKind;
  secretMode: SecretMode;
  secrets: SecretAccessor;
  binaryIn?: ReadableStream<Uint8Array>;
  downloadStreamId?: number;
  readBinaryIn(): Promise<Uint8Array>;
  writeBinaryOut(
    chunks: AsyncIterable<Uint8Array> | Iterable<Uint8Array> | Uint8Array,
  ): Promise<number>;
  host: HostApi;
}

export type ProviderHandler = (args: unknown, ctx: CallContext) => Promise<unknown> | unknown;

export interface ProviderModule {
  name?: string;
  capabilities?: string[];
  init?(ctx: InitContext): Promise<void> | void;
  call?(method: string, args: unknown, ctx: CallContext): Promise<unknown> | unknown;
  handlers?: Record<string, ProviderHandler>;
  watch?(cursor: string | null, ctx: CallContext): Promise<unknown> | unknown;
  shutdown?(): Promise<void> | void;
}
