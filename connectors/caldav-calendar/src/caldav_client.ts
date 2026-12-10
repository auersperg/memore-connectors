// Generic CalDAV client with Apple iCloud preset (`caldav.icloud.com`), built on `tsdav@2.5.2`.
// Reuses P0 T5 hardened guarded fetch, iCloud shard-host allowlisting, bounded 8 MiB response
// reading, ETag concurrency, and single-PROPFIND calendar listing — upgraded with per-request
// fetch state (race-free under concurrent calendar queries) and cooperative AbortSignal support.
import {
  createCalendarObject,
  deleteCalendarObject,
  fetchCalendarObjects,
  getBasicAuthHeaders,
  propfind,
  updateCalendarObject,
} from "tsdav";
import { ensureTrailingSlash, ProviderError } from "./handles.ts";
import type { CaldavProviderConfig } from "./types.ts";

export const DEFAULT_ICLOUD_BASE_URL = "https://caldav.icloud.com";

export interface CaldavCredentials {
  username: string;
  password: string;
}

export interface CaldavCalendar {
  href: string;
  name: string;
  color?: string;
  ctag?: string;
  readOnly: boolean;
}

export interface CaldavEventResource {
  href: string;
  etag?: string;
  ics: string;
}

export interface DiscoveryResult {
  principalUrl: string;
  calendarHomeUrl: string;
  calendars: CaldavCalendar[];
}

const MAX_REDIRECTS = 5;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 10_000;

export function resolveBaseUrlFromConfig(rawConfig: unknown): string {
  if (!rawConfig || typeof rawConfig !== "object") {
    return DEFAULT_ICLOUD_BASE_URL;
  }
  const cfg = rawConfig as CaldavProviderConfig;
  if (typeof cfg.baseUrl === "string" && cfg.baseUrl.trim().length > 0) {
    return cfg.baseUrl.trim();
  }
  if (cfg.preset === "icloud" || (!cfg.host && !cfg.baseUrl)) {
    return DEFAULT_ICLOUD_BASE_URL;
  }
  const host = typeof cfg.host === "string" ? cfg.host.trim() : "";
  if (!host) {
    throw new ProviderError("NOT_CONFIGURED", "CalDAV server host or baseUrl is required");
  }
  const scheme = cfg.scheme === "http" ? "http" : "https";
  const defaultPort = scheme === "https" ? 443 : 80;
  const port = typeof cfg.port === "number" && Number.isInteger(cfg.port) && cfg.port > 0
    ? cfg.port
    : defaultPort;
  const portPart = port === defaultPort ? "" : `:${port}`;
  let basePath = typeof cfg.basePath === "string" ? cfg.basePath.trim() : "/";
  if (!basePath.startsWith("/")) basePath = `/${basePath}`;
  return `${scheme}://${host}${portPart}${basePath}`;
}

function effectivePort(u: URL): string {
  if (u.port) return u.port;
  return u.protocol === "https:" ? "443" : u.protocol === "http:" ? "80" : "";
}

function normalizeColor(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  const m = /^#([0-9a-fA-F]{6})([0-9a-fA-F]{2})?$/.exec(trimmed);
  if (!m) return undefined;
  return `#${m[1].toUpperCase()}`;
}

function extractText(v: unknown): string | undefined {
  if (typeof v === "string") {
    const t = v.trim();
    return t.length > 0 ? t : undefined;
  }
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (typeof o._cdata === "string" && o._cdata.trim()) return o._cdata.trim();
    if (typeof o._text === "string" && o._text.trim()) return o._text.trim();
  }
  return undefined;
}

function extractHrefFromProp(prop: unknown): string | undefined {
  if (!prop) return undefined;
  if (typeof prop === "string") return prop.trim() || undefined;
  if (Array.isArray(prop)) {
    for (const item of prop) {
      const h = extractHrefFromProp(item);
      if (h) return h;
    }
    return undefined;
  }
  if (typeof prop === "object") {
    const o = prop as Record<string, unknown>;
    if ("href" in o) return extractHrefFromProp(o.href);
    return extractText(o);
  }
  return undefined;
}

function extractComponents(compSet: unknown): string[] {
  if (!compSet || typeof compSet !== "object") return [];
  const raw = (compSet as Record<string, unknown>).comp;
  const arr = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const out: string[] = [];
  for (const item of arr) {
    if (item && typeof item === "object") {
      const attrs = (item as Record<string, unknown>)._attributes as
        | Record<string, unknown>
        | undefined;
      if (attrs && typeof attrs.name === "string") {
        out.push(attrs.name.toUpperCase());
      }
    }
  }
  return out;
}

function parsePrivilegeCanWrite(privSet: unknown): { hasPriv: boolean; canWrite: boolean } {
  if (!privSet || typeof privSet !== "object") return { hasPriv: false, canWrite: false };
  const raw = (privSet as Record<string, unknown>).privilege;
  const arr = Array.isArray(raw) ? raw : raw ? [raw] : [];
  let canWrite = false;
  for (const p of arr) {
    if (p && typeof p === "object") {
      const keys = Object.keys(p as Record<string, unknown>).map((k) => k.toLowerCase());
      if (
        keys.includes("write") ||
        keys.includes("writecontent") ||
        keys.includes("write-content") ||
        keys.includes("all")
      ) {
        canWrite = true;
      }
    }
  }
  return { hasPriv: true, canWrite };
}

function checkAuthStatus(status: number, connecting: boolean): void {
  if ((status >= 200 && status < 300) || status === 207) return;
  if (status === 401 || status === 403) {
    throw new ProviderError(
      "UNAUTHORIZED",
      connecting
        ? "Invalid Apple ID or app-specific password"
        : "Calendar credentials were rejected; reconnect in Memore Connectors",
    );
  }
  if (status === 404) throw new ProviderError("NOT_FOUND", "Calendar resource not found");
  if (status === 412) {
    throw new ProviderError("CONFLICT", "Event changed elsewhere; re-read and try again");
  }
  if (status === 429) {
    throw new ProviderError("RATE_LIMITED", "CalDAV server rate limit exceeded");
  }
  throw new ProviderError("UNAVAILABLE", `CalDAV server returned HTTP ${status}`);
}

function checkWriteStatus(status: number, body?: string): void {
  if (status >= 200 && status < 300) return;
  if (status === 412) {
    throw new ProviderError("CONFLICT", "Event changed elsewhere; re-read and try again");
  }
  if (status === 401) {
    throw new ProviderError(
      "UNAUTHORIZED",
      "Calendar credentials were rejected; reconnect in Memore Connectors",
    );
  }
  if (status === 403) {
    throw new ProviderError("FORBIDDEN", "Calendar is read-only or write permission was denied");
  }
  if (status === 404) throw new ProviderError("NOT_FOUND", "Calendar or event not found");
  if (status === 429) {
    throw new ProviderError("RATE_LIMITED", "CalDAV server rate limit exceeded");
  }
  const detail = body ? ` (${body.slice(0, 200).trim()})` : "";
  throw new ProviderError("UNAVAILABLE", `CalDAV write failed with HTTP ${status}${detail}`);
}

interface ScopedRequestFetch {
  fetch: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  getFinalUrl: () => URL;
  getLastStatus: () => number | undefined;
}

export class CaldavClient {
  readonly baseUrl: URL;

  constructor(baseUrlStr: string) {
    try {
      this.baseUrl = new URL(baseUrlStr);
    } catch {
      throw new ProviderError("INVALID_INPUT", "Invalid CalDAV base URL");
    }
  }

  /**
   * Matches Rust `DavClient::validate_target_url`:
   * - Rejects embedded userinfo
   * - For iCloud, allows `https://icloud.com:443` and `https://*.icloud.com:443` (`pNN-caldav.icloud.com`)
   * - For generic/local servers, enforces exact scheme + host + port match
   */
  validateTargetUrl = (target: URL): void => {
    if (target.username || target.password) {
      throw new ProviderError("UNAVAILABLE", "Unexpected credentials in CalDAV URL");
    }
    const baseHost = this.baseUrl.hostname.toLowerCase();
    const targetHost = target.hostname.toLowerCase();
    if (baseHost === "caldav.icloud.com" || baseHost.endsWith(".icloud.com")) {
      const okHost = targetHost === "icloud.com" || targetHost.endsWith(".icloud.com");
      if (target.protocol !== "https:" || !okHost || effectivePort(target) !== "443") {
        throw new ProviderError("UNAVAILABLE", "Unexpected redirect outside iCloud CalDAV");
      }
      return;
    }
    if (
      target.protocol !== this.baseUrl.protocol ||
      targetHost !== baseHost ||
      effectivePort(target) !== effectivePort(this.baseUrl)
    ) {
      throw new ProviderError(
        "UNAVAILABLE",
        "Unexpected redirect outside configured CalDAV host",
      );
    }
  };

  resolveHref(base: URL, href: string): URL {
    let joined: URL;
    try {
      joined = new URL(href.trim(), base);
    } catch {
      throw new ProviderError("UNAVAILABLE", "Invalid URL in CalDAV response");
    }
    this.validateTargetUrl(joined);
    return joined;
  }

  /**
   * Creates a per-request guarded fetch closure for `tsdav@2.5.2`:
   * - Manual redirect loop (max 5) with host allowlist validation before resending Basic Auth
   * - Per-request final URL & HTTP status tracking (race-free under concurrent queries)
   * - 10s timeout composed with optional caller `AbortSignal`
   * - Bounded 8 MiB streaming response cap
   * - Uses Deno's `HTTPS_PROXY`/`HTTP_PROXY` egress proxy automatically
   */
  createRequestFetch(callerSignal?: AbortSignal): ScopedRequestFetch {
    let finalUrl: URL = this.baseUrl;
    let lastStatus: number | undefined = undefined;

    const guardedFetch = async (
      input: string | URL | Request,
      init?: RequestInit,
    ): Promise<Response> => {
      let currentUrl = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      );
      this.validateTargetUrl(currentUrl);

      const timeoutSig = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
      const signals: AbortSignal[] = [timeoutSig];
      if (callerSignal) signals.push(callerSignal);
      if (init?.signal) signals.push(init.signal);
      const combinedSignal = signals.length === 1 ? signals[0] : AbortSignal.any(signals);

      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        let resp: Response;
        try {
          resp = await fetch(currentUrl.href, {
            ...init,
            redirect: "manual",
            signal: combinedSignal,
          });
        } catch (err) {
          if (callerSignal?.aborted) {
            throw err;
          }
          const msg = err instanceof Error && err.name === "TimeoutError"
            ? "Timed out connecting to CalDAV server"
            : "Could not reach CalDAV server";
          throw new ProviderError("UNAVAILABLE", msg);
        }

        if (
          (resp.status === 301 ||
            resp.status === 302 ||
            resp.status === 307 ||
            resp.status === 308) &&
          resp.headers.get("location")
        ) {
          await resp.body?.cancel();
          currentUrl = this.resolveHref(currentUrl, resp.headers.get("location")!);
          continue;
        }

        finalUrl = currentUrl;
        lastStatus = resp.status;

        const cl = resp.headers.get("content-length");
        if (cl !== null && Number(cl) > MAX_RESPONSE_BYTES) {
          await resp.body?.cancel();
          throw new ProviderError("UNAVAILABLE", "CalDAV response exceeded 8 MiB limit");
        }

        if (!resp.body) return resp;
        const reader = resp.body.getReader();
        const chunks: Uint8Array[] = [];
        let total = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
              total += value.byteLength;
              if (total > MAX_RESPONSE_BYTES) {
                await reader.cancel();
                throw new ProviderError("UNAVAILABLE", "CalDAV response exceeded 8 MiB limit");
              }
              chunks.push(value);
            }
          }
        } finally {
          reader.releaseLock();
        }
        const merged = new Uint8Array(total);
        let offset = 0;
        for (const c of chunks) {
          merged.set(c, offset);
          offset += c.byteLength;
        }
        const respHeaders = new Headers(resp.headers);
        if (
          resp.status === 207 &&
          !(respHeaders.get("content-type")?.toLowerCase().includes("xml"))
        ) {
          // Some CalDAV servers/fakes return 207 Multi-Status without an `xml` Content-Type;
          // Rust's `quick-xml` parses 207 bodies unconditionally, whereas `tsdav` checks this header.
          respHeaders.set("content-type", "application/xml; charset=utf-8");
        }
        return new Response(merged, {
          status: resp.status,
          statusText: resp.statusText,
          headers: respHeaders,
        });
      }

      throw new ProviderError("UNAVAILABLE", "Too many redirects from CalDAV server");
    };

    return {
      fetch: guardedFetch,
      getFinalUrl: () => finalUrl,
      getLastStatus: () => lastStatus,
    };
  }

  private authHeaders(creds: CaldavCredentials): Record<string, string> {
    return getBasicAuthHeaders({ username: creds.username, password: creds.password });
  }

  async discover(creds: CaldavCredentials, signal?: AbortSignal): Promise<DiscoveryResult> {
    const headers = this.authHeaders(creds);
    const rootUrl = this.baseUrl.pathname && this.baseUrl.pathname !== "/"
      ? this.baseUrl.href
      : new URL("/", this.baseUrl).href;

    const pFetch = this.createRequestFetch(signal);
    const pRes = await propfind({
      url: rootUrl,
      props: { "d:current-user-principal": {} },
      depth: "0",
      headers,
      fetch: pFetch.fetch,
    });
    const pStatus = pFetch.getLastStatus();
    if (pStatus !== undefined) checkAuthStatus(pStatus, true);
    const firstP = pRes[0];
    if (!firstP) throw new ProviderError("UNAVAILABLE", "Empty principal discovery response");
    checkAuthStatus(firstP.status, true);
    const principalHref = extractHrefFromProp(firstP.props?.currentUserPrincipal);
    if (!principalHref) {
      throw new ProviderError("UNAVAILABLE", "CalDAV server did not return a user principal");
    }
    const principalUrl = this.resolveHref(pFetch.getFinalUrl(), principalHref);

    const hFetch = this.createRequestFetch(signal);
    const hRes = await propfind({
      url: principalUrl.href,
      props: { "c:calendar-home-set": {} },
      depth: "0",
      headers,
      fetch: hFetch.fetch,
    });
    const hStatus = hFetch.getLastStatus();
    if (hStatus !== undefined) checkAuthStatus(hStatus, true);
    const firstH = hRes.find((r) => r.ok && extractHrefFromProp(r.props?.calendarHomeSet)) ??
      hRes[0];
    if (!firstH) throw new ProviderError("UNAVAILABLE", "Empty calendar-home-set response");
    checkAuthStatus(firstH.status, true);
    const homeHref = extractHrefFromProp(firstH.props?.calendarHomeSet);
    if (!homeHref) {
      throw new ProviderError("UNAVAILABLE", "CalDAV server did not return a calendar home");
    }
    const homeUrl = this.resolveHref(hFetch.getFinalUrl(), homeHref);

    const calendars = await this.listCalendars(creds, homeUrl.href, signal);
    return {
      principalUrl: principalUrl.href,
      calendarHomeUrl: homeUrl.href,
      calendars,
    };
  }

  /**
   * Lists calendars in a single Depth:1 PROPFIND via `tsdav.propfind` (no N+1 calls),
   * requesting `current-user-privilege-set`, `calendar-color`, `getctag`, `resourcetype`,
   * and `supported-calendar-component-set` — exact parity with Rust `caldav_xml.rs`.
   */
  async listCalendars(
    creds: CaldavCredentials,
    calendarHomeUrl: string,
    signal?: AbortSignal,
  ): Promise<CaldavCalendar[]> {
    const homeUrl = new URL(calendarHomeUrl);
    this.validateTargetUrl(homeUrl);
    const headers = this.authHeaders(creds);
    const reqFetch = this.createRequestFetch(signal);

    const responses = await propfind({
      url: homeUrl.href,
      props: {
        "d:resourcetype": {},
        "d:displayname": {},
        "ca:calendar-color": {},
        "c:supported-calendar-component-set": {},
        "cs:getctag": {},
        "d:current-user-privilege-set": {},
      },
      depth: "1",
      headers,
      fetch: reqFetch.fetch,
    });

    const httpStatus = reqFetch.getLastStatus();
    if (httpStatus !== undefined) checkAuthStatus(httpStatus, false);
    if (responses.length > 0 && !responses.some((r) => r.ok)) {
      checkAuthStatus(responses[0].status, false);
    }

    const finalHomeUrl = reqFetch.getFinalUrl();
    const out: CaldavCalendar[] = [];
    for (const r of responses) {
      if (!r.ok || !r.href) continue;
      const rt = (r.props?.resourcetype ?? {}) as Record<string, unknown>;
      const rtKeys = Object.keys(rt).map((k) => k.toLowerCase());
      const isCalendar = rtKeys.includes("calendar");
      const isScheduleBox =
        rtKeys.includes("scheduleinbox") ||
        rtKeys.includes("schedule-inbox") ||
        rtKeys.includes("scheduleoutbox") ||
        rtKeys.includes("schedule-outbox");
      const isSubscribed = rtKeys.includes("subscribed");
      if (!isCalendar || isScheduleBox) continue;

      const components = extractComponents(r.props?.supportedCalendarComponentSet);
      if (components.length > 0 && !components.includes("VEVENT")) continue;

      let resolved: URL;
      try {
        resolved = this.resolveHref(finalHomeUrl, r.href);
      } catch {
        continue;
      }

      const name = extractText(r.props?.displayname) ?? "Calendar";
      const color = normalizeColor(extractText(r.props?.calendarColor));
      const ctag = extractText(r.props?.getctag);
      const { hasPriv, canWrite } = parsePrivilegeCanWrite(r.props?.currentUserPrivilegeSet);
      const readOnly = isSubscribed || (hasPriv && !canWrite);

      out.push({
        href: resolved.href,
        name,
        color,
        ctag,
        readOnly,
      });
    }

    // Match Rust `caldav_xml.rs` codepoint ordering (`name.to_lowercase()`, then `href`).
    out.sort((a, b) => {
      const an = a.name.toLowerCase();
      const bn = b.name.toLowerCase();
      if (an !== bn) return an < bn ? -1 : 1;
      if (a.href !== b.href) return a.href < b.href ? -1 : 1;
      return 0;
    });
    return out;
  }

  /**
   * Query events via `tsdav.fetchCalendarObjects` with client-side expansion only:
   * `expand: false`, `useMultiGet: false`, `urlFilter: () => true`, ±1-day UTC pad.
   */
  async queryEvents(
    creds: CaldavCredentials,
    calendarUrl: string,
    fromMs: number,
    toMs: number,
    signal?: AbortSignal,
  ): Promise<CaldavEventResource[]> {
    const calUrl = new URL(calendarUrl);
    this.validateTargetUrl(calUrl);
    const headers = this.authHeaders(creds);
    const reqFetch = this.createRequestFetch(signal);

    const padMs = 86_400_000;
    const startIso = new Date(fromMs - padMs).toISOString();
    const endIso = new Date(toMs + padMs).toISOString();

    let objs;
    try {
      objs = await fetchCalendarObjects({
        calendar: { url: calUrl.href },
        timeRange: { start: startIso, end: endIso },
        expand: false,
        useMultiGet: false,
        urlFilter: () => true,
        headers,
        fetch: reqFetch.fetch,
      });
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      const status = reqFetch.getLastStatus();
      if (status !== undefined) checkAuthStatus(status, false);
      const msg = err instanceof Error ? err.message : String(err);
      throw new ProviderError("UNAVAILABLE", `CalDAV query failed: ${msg}`);
    }

    const status = reqFetch.getLastStatus();
    if (status !== undefined) checkAuthStatus(status, false);

    const finalUrl = reqFetch.getFinalUrl();
    const out: CaldavEventResource[] = [];
    for (const o of objs) {
      if (!o.url || typeof o.data !== "string" || !o.data.trim()) continue;
      const resolved = this.resolveHref(finalUrl, o.url);
      out.push({
        href: resolved.href,
        etag: typeof o.etag === "string" && o.etag.trim() ? o.etag.trim() : undefined,
        ics: o.data,
      });
    }
    return out;
  }

  async getEvent(
    creds: CaldavCredentials,
    eventUrl: string,
    signal?: AbortSignal,
  ): Promise<{ ics: string; etag?: string }> {
    const url = new URL(eventUrl);
    this.validateTargetUrl(url);
    const reqFetch = this.createRequestFetch(signal);
    const resp = await reqFetch.fetch(url.href, {
      method: "GET",
      headers: this.authHeaders(creds),
    });
    if (resp.status === 404) {
      throw new ProviderError("NOT_FOUND", "Calendar event not found");
    }
    checkAuthStatus(resp.status, false);
    const ics = await resp.text();
    const etag = resp.headers.get("etag") ?? undefined;
    return { ics, etag };
  }

  async createEvent(
    creds: CaldavCredentials,
    calendarUrl: string,
    uid: string,
    ics: string,
    signal?: AbortSignal,
  ): Promise<{ eventUrl: string; etag?: string }> {
    const calUrl = new URL(ensureTrailingSlash(calendarUrl));
    this.validateTargetUrl(calUrl);
    const reqFetch = this.createRequestFetch(signal);
    const resp = await createCalendarObject({
      calendar: { url: calUrl.href },
      filename: `${uid}.ics`,
      iCalString: ics,
      headers: this.authHeaders(creds),
      fetch: reqFetch.fetch,
    });
    if (resp.status >= 400) {
      checkWriteStatus(resp.status, await resp.text());
    }
    const etag = resp.headers.get("etag") ?? undefined;
    return { eventUrl: reqFetch.getFinalUrl().href, etag };
  }

  async updateEvent(
    creds: CaldavCredentials,
    eventUrl: string,
    etag: string | undefined,
    ics: string,
    signal?: AbortSignal,
  ): Promise<string | undefined> {
    const url = new URL(eventUrl);
    this.validateTargetUrl(url);
    const reqFetch = this.createRequestFetch(signal);
    const resp = await updateCalendarObject({
      calendarObject: {
        url: url.href,
        data: ics,
        etag,
      },
      headers: this.authHeaders(creds),
      fetch: reqFetch.fetch,
    });
    if (resp.status >= 400) {
      checkWriteStatus(resp.status, await resp.text());
    }
    return resp.headers.get("etag") ?? undefined;
  }

  async deleteEvent(
    creds: CaldavCredentials,
    eventUrl: string,
    etag: string | undefined,
    signal?: AbortSignal,
  ): Promise<void> {
    const url = new URL(eventUrl);
    this.validateTargetUrl(url);
    const reqFetch = this.createRequestFetch(signal);
    const resp = await deleteCalendarObject({
      calendarObject: {
        url: url.href,
        etag,
      },
      headers: this.authHeaders(creds),
      fetch: reqFetch.fetch,
    });
    if (resp.status === 404) {
      throw new ProviderError("NOT_FOUND", "Calendar event not found");
    }
    checkWriteStatus(resp.status);
  }
}
