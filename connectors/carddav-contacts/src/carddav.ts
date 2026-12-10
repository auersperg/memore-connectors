/**
 * Generic CardDAV client (with Apple iCloud preset), CTag / `sync-token` cache,
 * legacy handle codec, and full `contacts@1` contract operation implementations.
 *
 * Ports `backend/src/connectors/icloud/dav.rs` and
 * `backend/src/connectors/icloud/contacts/{carddav,carddav_cache,handles,actions}.rs` 1:1.
 */
import { ProviderError, toProviderError } from "./error.ts";
import { digitsOnly, foldBase, FoldedQuery, foldGerman } from "./fold.ts";
import type {
  AddressBookInfo,
  ContactFieldDiff,
  ContactGroup,
  ContactGroupMember,
  ContactPatch,
  ContactPhoneWarning,
  ContactRecord,
  ContactsBatchUpdateItem,
  ContactsBatchUpdateItemResult,
  ContactsBatchUpdateRequest,
  ContactsBatchUpdateResponse,
  ContactsBooksResponse,
  ContactsCreateRequest,
  ContactsCreateResponse,
  ContactsDeleteRequest,
  ContactsDeleteResponse,
  ContactsGetRequest,
  ContactsGetResponse,
  ContactsGroupCreateRequest,
  ContactsGroupCreateResponse,
  ContactsGroupDeleteRequest,
  ContactsGroupDeleteResponse,
  ContactsGroupMembershipRequest,
  ContactsGroupMembershipResponse,
  ContactsGroupMembersRequest,
  ContactsGroupMembersResponse,
  ContactsGroupRenameRequest,
  ContactsGroupRenameResponse,
  ContactsGroupsListRequest,
  ContactsGroupsListResponse,
  ContactsRestoreRequest,
  ContactsRestoreResponse,
  ContactsSearchRequest,
  ContactsSearchResponse,
  ContactsUpdateRequest,
  ContactsUpdateResponse,
  JsonValue,
  RawContactSnapshot,
} from "./types.ts";
import {
  bytesToBase64,
  type ContactFields,
  type ContactView,
  contactViewToJsonMap,
  type GroupView,
  parseContactPatch,
  validateGroupName,
  VCard,
} from "./vcard.ts";
import {
  type BookSyncState,
  type CarddavAddressBook,
  type CarddavResource,
  parseAddressBooks,
  parseBookSyncState,
  parseCardQuery,
  parseMemberHrefs,
  parseSingleHrefProp,
  parseSyncCollection,
  type SyncCollectionDelta,
  xmlEscape,
} from "./xml.ts";

export const DEFAULT_ICLOUD_CONTACTS_BASE_URL = "https://contacts.icloud.com";

const REQUEST_TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 5;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const MULTIGET_BATCH = 100;
const CONTACTS_CACHE_FRESH_TTL_MS = 60_000;
const CONTACTS_CACHE_MAX_AGE_MS = 1_800_000;
const MAX_CACHED_ADDRESSBOOKS = 32;
const MAX_DELTA_MULTIGET = 200;
const MAX_BATCH_UPDATES = 50;
const MAX_GROUP_MEMBER_REFS = 100;
const MAX_GROUP_MEMBERS_LISTED = 500;
const MAX_FULL_SEARCH_RESULTS = 25;

const textEnc = new TextEncoder();
const textDec = new TextDecoder("utf-8", { fatal: true });

export interface CarddavCredentials {
  username: string;
  password: string;
}

export interface CarddavConfig {
  preset?: string;
  baseUrl?: string;
  serverUrl?: string;
  host?: string;
  port?: number;
  basePath?: string;
  scheme?: string;
  userAgent?: string;
}

export function resolveBaseUrlFromConfig(rawConfig: unknown): {
  baseUrl: URL;
  userAgent: string;
} {
  const cfg = (rawConfig && typeof rawConfig === "object" ? rawConfig : {}) as CarddavConfig;
  const userAgent = typeof cfg.userAgent === "string" && cfg.userAgent.trim()
    ? cfg.userAgent.trim()
    : "Memore/0.1.0";

  const explicit = (typeof cfg.baseUrl === "string" && cfg.baseUrl.trim()) ||
    (typeof cfg.serverUrl === "string" && cfg.serverUrl.trim()) ||
    undefined;

  let urlStr: string;
  if (explicit) {
    urlStr = explicit;
  } else if (typeof cfg.host === "string" && cfg.host.trim()) {
    const scheme = typeof cfg.scheme === "string" && cfg.scheme.trim()
      ? cfg.scheme.trim().toLowerCase()
      : "https";
    if (scheme !== "https" && scheme !== "http") {
      throw new ProviderError("INVALID_INPUT", "Invalid CardDAV scheme");
    }
    const host = cfg.host.trim();
    const portPart = typeof cfg.port === "number" && Number.isInteger(cfg.port) && cfg.port > 0
      ? `:${cfg.port}`
      : "";
    let basePath = typeof cfg.basePath === "string" && cfg.basePath.trim()
      ? cfg.basePath.trim()
      : "/";
    if (!basePath.startsWith("/")) basePath = `/${basePath}`;
    urlStr = `${scheme}://${host}${portPart}${basePath}`;
  } else {
    urlStr = DEFAULT_ICLOUD_CONTACTS_BASE_URL;
  }

  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    throw new ProviderError("INVALID_INPUT", "Invalid CardDAV base URL");
  }
  return { baseUrl: parsed, userAgent };
}

function base64UrlEncode(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlDecode(str: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(str)) {
    throw new Error("invalid base64url");
  }
  const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((str.length + 3) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function encodeAddressBookId(bookHref: string): string {
  return base64UrlEncode(textEnc.encode(bookHref));
}

export function encodeContactId(bookHref: string, resourceName: string): string {
  return base64UrlEncode(textEnc.encode(JSON.stringify([bookHref, resourceName])));
}

function ensureTrailingSlash(url: string): string {
  return url.endsWith("/") ? url : `${url}/`;
}

function effectivePort(url: URL): number | null {
  if (url.port) return Number(url.port);
  if (url.protocol === "https:") return 443;
  if (url.protocol === "http:") return 80;
  return null;
}

export function extractResourceName(cardHref: string, bookHref: string): string {
  const prefix = ensureTrailingSlash(bookHref);
  const segment = cardHref.startsWith(prefix)
    ? cardHref.slice(prefix.length)
    : cardHref.split("/").pop() ?? "";
  if (!segment || segment.includes("/") || segment.includes("..")) {
    throw new ProviderError("UNAVAILABLE", "Unexpected contact resource href from iCloud Contacts");
  }
  return segment;
}

async function credentialFingerprint(creds: CarddavCredentials): Promise<string> {
  const payload = textEnc.encode(`${creds.username}\0${creds.password}`);
  const copy = new Uint8Array(payload.byteLength);
  copy.set(payload);
  const digest = await crypto.subtle.digest("SHA-256", copy);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function checkAuthStatus(status: number): void {
  if ((status >= 200 && status < 300) || status === 207) return;
  if (status === 401 || status === 403) {
    throw new ProviderError(
      "UNAUTHORIZED",
      "iCloud Contacts credentials were rejected; reconnect in Memore Connectors",
    );
  }
  if (status === 404) {
    throw new ProviderError("NOT_FOUND", "iCloud Contacts resource not found");
  }
  if (status === 412) {
    throw new ProviderError("CONFLICT", "Contact changed elsewhere; re-read and try again");
  }
  throw new ProviderError("UNAVAILABLE", `iCloud Contacts returned HTTP ${status}`);
}

function checkWriteStatus(status: number): void {
  if (status >= 200 && status < 300) return;
  if (status === 412) {
    throw new ProviderError("CONFLICT", "Contact changed elsewhere; re-read and try again");
  }
  if (status === 401) {
    throw new ProviderError(
      "UNAUTHORIZED",
      "iCloud Contacts credentials were rejected; reconnect in Memore Connectors",
    );
  }
  if (status === 403) {
    throw new ProviderError(
      "FORBIDDEN",
      "Address book is read-only or write permission was denied",
    );
  }
  if (status === 404) {
    throw new ProviderError("NOT_FOUND", "Address book or contact not found");
  }
  throw new ProviderError("UNAVAILABLE", `iCloud Contacts write failed with HTTP ${status}`);
}

function parseEtag(raw: string | null | undefined): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  for (const ch of trimmed) {
    const cp = ch.codePointAt(0)!;
    if (cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f)) {
      throw new ProviderError("INVALID_INPUT", "Invalid `etag`");
    }
  }
  return trimmed;
}

function optFilter(raw: string | null | undefined, key: string): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string") {
    throw new ProviderError("INVALID_INPUT", `\`${key}\` must be text up to 200 characters`);
  }
  let count = 0;
  for (const _ of raw) count++;
  if (count > 200) {
    throw new ProviderError("INVALID_INPUT", `\`${key}\` must be text up to 200 characters`);
  }
  const trimmed = raw.trim().toLowerCase();
  return trimmed ? trimmed : undefined;
}

interface PreFoldedContact {
  fullNameBase: string;
  fullNameGerman: string;
  nameFolded: Array<[string, string]>;
  primaryFolded: Array<[string, string]>;
  allFolded: Array<[string, string]>;
  phoneDigits: string[];
  orgFolded: [string, string];
  emailsLower: string[];
  phonesLower: string[];
}

function buildSearchIndex(view: ContactView): PreFoldedContact {
  const pushPair = (arr: Array<[string, string]>, s: string | undefined) => {
    if (s) arr.push([foldBase(s), foldGerman(s)]);
  };

  const fullNameBase = foldBase(view.fullName);
  const fullNameGerman = foldGerman(view.fullName);
  const nameFolded: Array<[string, string]> = [];
  if (view.fullName) nameFolded.push([fullNameBase, fullNameGerman]);
  pushPair(nameFolded, view.firstName);
  pushPair(nameFolded, view.lastName);
  pushPair(nameFolded, view.nickname);

  const primaryFolded: Array<[string, string]> = [...nameFolded];
  pushPair(primaryFolded, view.organization);
  pushPair(primaryFolded, view.title);
  const emailsLower: string[] = [];
  for (const e of view.emails) {
    pushPair(primaryFolded, e.value);
    emailsLower.push(e.value.toLowerCase());
  }
  const phonesLower: string[] = [];
  const phoneDigits: string[] = [];
  for (const p of view.phones) {
    pushPair(primaryFolded, p.value);
    phonesLower.push(p.value.toLowerCase());
    phoneDigits.push(digitsOnly(p.value));
  }

  const allFolded: Array<[string, string]> = [...primaryFolded];
  pushPair(allFolded, view.notes);
  for (const u of view.urls) pushPair(allFolded, u.value);
  for (const a of view.addresses) {
    pushPair(allFolded, a.street);
    pushPair(allFolded, a.city);
    pushPair(allFolded, a.region);
    pushPair(allFolded, a.postalCode);
    pushPair(allFolded, a.country);
  }

  const orgStr = view.organization ?? "";
  return {
    fullNameBase,
    fullNameGerman,
    nameFolded,
    primaryFolded,
    allFolded,
    phoneDigits,
    orgFolded: [foldBase(orgStr), foldGerman(orgStr)],
    emailsLower,
    phonesLower,
  };
}

function contactQueryTier(
  idx: PreFoldedContact,
  fq: FoldedQuery,
  qDigits: string | null,
): number | null {
  if (fq.matchesFoldedFields(idx.nameFolded)) {
    return fq.matchTierFolded(idx.fullNameBase, idx.fullNameGerman);
  }
  if (
    fq.matchesFoldedFields(idx.primaryFolded) ||
    (qDigits !== null && idx.phoneDigits.some((d) => d.includes(qDigits)))
  ) {
    return 3;
  }
  return fq.matchesFoldedFields(idx.allFolded) ? 4 : null;
}

interface CachedCard {
  href: string;
  etag?: string;
  kind: "contact" | "group";
  contact?: ContactView;
  searchIndex?: PreFoldedContact;
  group?: GroupView;
}

interface CachedBook {
  credFingerprint: string;
  ctag?: string;
  syncToken?: string;
  cards: Map<string, CachedCard>;
  checkedAt: number;
  lastTouched: number;
}

function groupNamesByUid(cards: CachedCard[]): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const res of cards) {
    if (res.kind === "group" && res.group) {
      for (const uid of res.group.memberUids) {
        const key = uid.toLowerCase();
        let list = map.get(key);
        if (!list) {
          list = [];
          map.set(key, list);
        }
        list.push(res.group.name);
      }
    }
  }
  for (const [k, names] of map.entries()) {
    names.sort();
    const deduped: string[] = [];
    for (const n of names) {
      if (deduped.length === 0 || deduped[deduped.length - 1] !== n) deduped.push(n);
    }
    map.set(k, deduped);
  }
  return map;
}

function viewChanges(before: ContactView, after: ContactView): Record<string, ContactFieldDiff> {
  const b = contactViewToJsonMap(before);
  const a = contactViewToJsonMap(after);
  const keys = Array.from(new Set([...Object.keys(a), ...Object.keys(b)])).sort();
  const out: Record<string, ContactFieldDiff> = {};
  for (const key of keys) {
    if (key === "uid") continue;
    const bv: JsonValue = Object.hasOwn(b, key) ? b[key] : null;
    const av: JsonValue = Object.hasOwn(a, key) ? a[key] : null;
    if (JSON.stringify(bv) !== JSON.stringify(av)) {
      out[key] = { before: bv, after: av };
    }
  }
  return out;
}

function contactViewToRecord(
  view: ContactView,
  id: string,
  addressBookId: string,
  etag: string | undefined,
  full: boolean,
  groups?: string[],
  rankTier?: number,
): ContactRecord {
  if (!full) {
    const rec: ContactRecord = {
      id,
      addressBookId,
      uid: view.uid,
      fullName: view.fullName,
    };
    if (etag !== undefined) rec.etag = etag;
    if (view.firstName !== undefined) rec.firstName = view.firstName;
    if (view.lastName !== undefined) rec.lastName = view.lastName;
    if (view.organization !== undefined) rec.organization = view.organization;
    if (view.title !== undefined) rec.title = view.title;
    if (view.emails.length > 0) rec.emails = view.emails;
    if (view.phones.length > 0) rec.phones = view.phones;
    if (rankTier !== undefined) rec.rankTier = rankTier;
    return rec;
  }

  const rec: ContactRecord = {
    id,
    addressBookId,
    uid: view.uid,
    fullName: view.fullName,
    isCompany: view.isCompany,
    hasPhoto: view.hasPhoto,
  };
  if (etag !== undefined) rec.etag = etag;
  if (view.firstName !== undefined) rec.firstName = view.firstName;
  if (view.lastName !== undefined) rec.lastName = view.lastName;
  if (view.middleName !== undefined) rec.middleName = view.middleName;
  if (view.prefix !== undefined) rec.prefix = view.prefix;
  if (view.suffix !== undefined) rec.suffix = view.suffix;
  if (view.nickname !== undefined) rec.nickname = view.nickname;
  if (view.maidenName !== undefined) rec.maidenName = view.maidenName;
  if (view.organization !== undefined) rec.organization = view.organization;
  if (view.department !== undefined) rec.department = view.department;
  if (view.title !== undefined) rec.title = view.title;
  if (view.birthday !== undefined) rec.birthday = view.birthday;
  if (view.emails.length > 0) rec.emails = view.emails;
  if (view.phones.length > 0) rec.phones = view.phones;
  if (view.addresses.length > 0) rec.addresses = view.addresses;
  if (view.urls.length > 0) rec.urls = view.urls;
  if (view.relatedNames.length > 0) rec.relatedNames = view.relatedNames;
  if (view.dates.length > 0) rec.dates = view.dates;
  if (view.socialProfiles.length > 0) rec.socialProfiles = view.socialProfiles;
  if (view.instantMessages.length > 0) rec.instantMessages = view.instantMessages;
  if (view.phoneticFirstName !== undefined) rec.phoneticFirstName = view.phoneticFirstName;
  if (view.phoneticMiddleName !== undefined) rec.phoneticMiddleName = view.phoneticMiddleName;
  if (view.phoneticLastName !== undefined) rec.phoneticLastName = view.phoneticLastName;
  if (view.phoneticOrganization !== undefined) {
    rec.phoneticOrganization = view.phoneticOrganization;
  }
  if (view.notes !== undefined) rec.notes = view.notes;
  if (groups && groups.length > 0) rec.groups = groups;
  if (rankTier !== undefined) rec.rankTier = rankTier;
  return rec;
}

function applyContactPatch(
  card: VCard,
  fields: ContactFields,
  isNew: boolean,
): ContactPhoneWarning[] {
  card.applyPatch(fields, isNew);
  if (fields.normalizePhones) {
    return card.normalizePhoneNumbers(fields.phoneRegion);
  }
  return [];
}

async function readBoundedText(resp: Response, maxBytes: number): Promise<string> {
  const cl = resp.headers.get("content-length");
  if (cl !== null) {
    const parsed = Number(cl);
    if (Number.isFinite(parsed) && parsed > maxBytes) {
      await resp.body?.cancel();
      throw new ProviderError("UNAVAILABLE", "iCloud Contacts response exceeded 8 MiB limit");
    }
  }
  if (!resp.body) return "";
  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          throw new ProviderError("UNAVAILABLE", "iCloud Contacts response exceeded 8 MiB limit");
        }
        chunks.push(value);
      }
    }
  } catch (err) {
    if (err instanceof ProviderError) throw err;
    throw new ProviderError("UNAVAILABLE", "Failed to read iCloud Contacts response");
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    merged.set(c, off);
    off += c.byteLength;
  }
  try {
    return textDec.decode(merged);
  } catch {
    throw new ProviderError("UNAVAILABLE", "iCloud Contacts returned non-UTF-8 response");
  }
}

export class CarddavContactsService {
  readonly baseUrl: URL;
  readonly userAgent: string;
  private discoveryCredFp: string | null = null;
  private principalUrl: string | null = null;
  private homeUrl: string | null = null;
  private addressBooks: CarddavAddressBook[] = [];
  private readonly bookCache = new Map<string, CachedBook>();

  constructor(baseUrl: URL, userAgent = "Memore/0.1.0") {
    this.baseUrl = baseUrl;
    this.userAgent = userAgent;
  }

  clearCaches(): void {
    this.discoveryCredFp = null;
    this.principalUrl = null;
    this.homeUrl = null;
    this.addressBooks = [];
    this.bookCache.clear();
  }

  validateTargetUrl(target: URL): void {
    if (target.username || target.password) {
      throw new ProviderError("UNAVAILABLE", "Unexpected credentials in CardDAV URL");
    }
    const baseHost = this.baseUrl.hostname.toLowerCase();
    const targetHost = target.hostname.toLowerCase();
    if (baseHost === "contacts.icloud.com" || baseHost.endsWith(".icloud.com")) {
      const okHost = targetHost === "icloud.com" || targetHost.endsWith(".icloud.com");
      if (target.protocol !== "https:" || !okHost || effectivePort(target) !== 443) {
        throw new ProviderError("UNAVAILABLE", "Unexpected redirect outside iCloud CardDAV");
      }
      return;
    }
    if (
      target.protocol !== this.baseUrl.protocol ||
      targetHost !== baseHost ||
      effectivePort(target) !== effectivePort(this.baseUrl)
    ) {
      throw new ProviderError("UNAVAILABLE", "Unexpected redirect outside configured CardDAV host");
    }
  }

  resolveHref(base: URL, href: string): URL {
    let joined: URL;
    try {
      joined = new URL(href.trim(), base);
    } catch {
      throw new ProviderError("UNAVAILABLE", "Invalid URL in CardDAV response");
    }
    this.validateTargetUrl(joined);
    return joined;
  }

  decodeAddressBookId(id: string, homeUrl: string): string {
    let href: string;
    try {
      href = textDec.decode(base64UrlDecode(id));
    } catch {
      throw new ProviderError("INVALID_INPUT", "Invalid addressBookId");
    }
    let parsed: URL;
    try {
      parsed = new URL(href);
    } catch {
      throw new ProviderError("INVALID_INPUT", "Invalid addressBookId");
    }
    this.validateTargetUrl(parsed);
    let home: URL;
    try {
      home = new URL(homeUrl);
    } catch {
      throw new ProviderError("INTERNAL", "Invalid addressbook home URL");
    }
    if (
      parsed.origin !== home.origin ||
      !parsed.pathname.startsWith(ensureTrailingSlash(home.pathname))
    ) {
      throw new ProviderError("INVALID_INPUT", "Address book does not belong to account");
    }
    return href;
  }

  decodeContactId(id: string, homeUrl: string): { cardUrl: string; bookHref: string } {
    let pair: unknown;
    try {
      pair = JSON.parse(textDec.decode(base64UrlDecode(id)));
    } catch {
      throw new ProviderError("INVALID_INPUT", "Invalid contactId");
    }
    if (
      !Array.isArray(pair) ||
      pair.length !== 2 ||
      typeof pair[0] !== "string" ||
      typeof pair[1] !== "string"
    ) {
      throw new ProviderError("INVALID_INPUT", "Invalid contactId");
    }
    const [bookHref, resourceName] = pair;
    const bookId = encodeAddressBookId(bookHref);
    const validatedBook = this.decodeAddressBookId(bookId, homeUrl);
    if (
      !resourceName ||
      resourceName.length > 256 ||
      resourceName.includes("/") ||
      resourceName.includes("\\") ||
      resourceName.includes("..") ||
      resourceName.includes("?") ||
      resourceName.includes("#")
    ) {
      throw new ProviderError("INVALID_INPUT", "Invalid contactId");
    }
    const cardUrl = `${ensureTrailingSlash(validatedBook)}${resourceName}`;
    let parsed: URL;
    try {
      parsed = new URL(cardUrl);
    } catch {
      throw new ProviderError("INVALID_INPUT", "Invalid contactId");
    }
    this.validateTargetUrl(parsed);
    return { cardUrl, bookHref: validatedBook };
  }

  private async davSend(
    method: string,
    url: URL,
    creds: CarddavCredentials,
    opts: {
      depth?: string;
      contentType?: string;
      ifMatch?: string;
      ifNoneMatch?: string;
      body?: string;
      signal?: AbortSignal;
    } = {},
  ): Promise<{ status: number; finalUrl: URL; headers: Headers; body: string }> {
    let currentUrl = new URL(url.toString());
    this.validateTargetUrl(currentUrl);

    const authHeader = `Basic ${bytesToBase64(textEnc.encode(`${creds.username}:${creds.password}`))}`;

    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const headers = new Headers();
      headers.set("Authorization", authHeader);
      headers.set("User-Agent", this.userAgent);
      if (opts.depth !== undefined) headers.set("Depth", opts.depth);
      if (opts.contentType !== undefined) headers.set("Content-Type", opts.contentType);
      if (opts.ifMatch !== undefined) headers.set("If-Match", opts.ifMatch);
      if (opts.ifNoneMatch !== undefined) headers.set("If-None-Match", opts.ifNoneMatch);

      const timeoutSignal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
      const combinedSignal = opts.signal
        ? AbortSignal.any([opts.signal, timeoutSignal])
        : timeoutSignal;

      let resp: Response;
      try {
        resp = await fetch(currentUrl.toString(), {
          method,
          headers,
          body: opts.body,
          redirect: "manual",
          signal: combinedSignal,
        });
      } catch (err) {
        if (opts.signal?.aborted) {
          throw err;
        }
        if (timeoutSignal.aborted) {
          throw new ProviderError("UNAVAILABLE", "Timed out connecting to iCloud Contacts");
        }
        throw new ProviderError("UNAVAILABLE", "Could not reach iCloud Contacts");
      }

      const status = resp.status;
      if (status === 301 || status === 302 || status === 307 || status === 308) {
        const loc = resp.headers.get("location");
        if (loc) {
          await resp.body?.cancel();
          currentUrl = this.resolveHref(currentUrl, loc);
          continue;
        }
      }

      const text = await readBoundedText(resp, MAX_RESPONSE_BYTES);
      return { status, finalUrl: currentUrl, headers: resp.headers, body: text };
    }

    throw new ProviderError("UNAVAILABLE", "Too many redirects from iCloud Contacts");
  }

  private async propfind(
    url: URL,
    creds: CarddavCredentials,
    depth: string,
    body: string,
    signal?: AbortSignal,
  ): Promise<{ status: number; finalUrl: URL; headers: Headers; body: string }> {
    return await this.davSend("PROPFIND", url, creds, {
      depth,
      contentType: "application/xml; charset=utf-8",
      body,
      signal,
    });
  }

  private async report(
    url: URL,
    creds: CarddavCredentials,
    depth: string | undefined,
    body: string,
    signal?: AbortSignal,
  ): Promise<{ status: number; finalUrl: URL; headers: Headers; body: string }> {
    return await this.davSend("REPORT", url, creds, {
      depth,
      contentType: "application/xml; charset=utf-8",
      body,
      signal,
    });
  }

  async discover(
    creds: CarddavCredentials,
    signal?: AbortSignal,
  ): Promise<{
    principalUrl: string;
    addressbookHomeUrl: string;
    addressBooks: CarddavAddressBook[];
  }> {
    const principalBody = `<?xml version="1.0" encoding="utf-8"?>
<D:propfind xmlns:D="DAV:">
  <D:prop>
    <D:current-user-principal/>
  </D:prop>
</D:propfind>`;
    const rootUrl = new URL("/", this.baseUrl);
    const p1 = await this.propfind(rootUrl, creds, "0", principalBody, signal);
    checkAuthStatus(p1.status);
    const principalHref = parseSingleHrefProp(p1.body, "current-user-principal");
    if (!principalHref) {
      throw new ProviderError("UNAVAILABLE", "iCloud CardDAV did not return a user principal");
    }
    const principalUrl = this.resolveHref(p1.finalUrl, principalHref);

    const homeBody = `<?xml version="1.0" encoding="utf-8"?>
<D:propfind xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:carddav">
  <D:prop>
    <C:addressbook-home-set/>
  </D:prop>
</D:propfind>`;
    const p2 = await this.propfind(principalUrl, creds, "0", homeBody, signal);
    checkAuthStatus(p2.status);
    const homeHref = parseSingleHrefProp(p2.body, "addressbook-home-set");
    if (!homeHref) {
      throw new ProviderError("UNAVAILABLE", "iCloud CardDAV did not return an addressbook home");
    }
    const homeUrl = this.resolveHref(p2.finalUrl, homeHref);

    const addressBooks = await this.listAddressBooks(creds, homeUrl.toString(), signal);
    for (const book of addressBooks) {
      try {
        book.cardCount = await this.countResources(creds, book.href, signal);
      } catch {
        // Best-effort count, matching Rust `discover`.
      }
    }
    return {
      principalUrl: principalUrl.toString(),
      addressbookHomeUrl: homeUrl.toString(),
      addressBooks,
    };
  }

  async listAddressBooks(
    creds: CarddavCredentials,
    homeUrl: string,
    signal?: AbortSignal,
  ): Promise<CarddavAddressBook[]> {
    let url: URL;
    try {
      url = new URL(homeUrl);
    } catch {
      throw new ProviderError("INTERNAL", "Invalid cached addressbook home URL");
    }
    this.validateTargetUrl(url);
    const body = `<?xml version="1.0" encoding="utf-8"?>
<D:propfind xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:carddav" xmlns:CS="http://calendarserver.org/ns/">
  <D:prop>
    <D:resourcetype/>
    <D:displayname/>
    <CS:getctag/>
    <D:current-user-privilege-set/>
  </D:prop>
</D:propfind>`;
    const res = await this.propfind(url, creds, "1", body, signal);
    checkAuthStatus(res.status);
    return parseAddressBooks(res.body, res.finalUrl, (b, h) => this.resolveHref(b, h));
  }

  private async countResources(
    creds: CarddavCredentials,
    bookUrl: string,
    signal?: AbortSignal,
  ): Promise<number> {
    const hrefs = await this.listCardHrefs(creds, bookUrl, signal);
    return hrefs.length;
  }

  private async listCardHrefs(
    creds: CarddavCredentials,
    bookUrl: string,
    signal?: AbortSignal,
  ): Promise<string[]> {
    let url: URL;
    try {
      url = new URL(bookUrl);
    } catch {
      throw new ProviderError("INVALID_INPUT", "Invalid address book URL");
    }
    this.validateTargetUrl(url);
    const body = `<?xml version="1.0" encoding="utf-8"?>
<D:propfind xmlns:D="DAV:">
  <D:prop>
    <D:resourcetype/>
    <D:getetag/>
  </D:prop>
</D:propfind>`;
    const res = await this.propfind(url, creds, "1", body, signal);
    checkAuthStatus(res.status);
    return parseMemberHrefs(res.body, res.finalUrl, (b, h) => this.resolveHref(b, h));
  }

  async getBookSyncState(
    creds: CarddavCredentials,
    bookUrl: string,
    signal?: AbortSignal,
  ): Promise<BookSyncState> {
    let url: URL;
    try {
      url = new URL(bookUrl);
    } catch {
      throw new ProviderError("INVALID_INPUT", "Invalid address book URL");
    }
    this.validateTargetUrl(url);
    const body = `<?xml version="1.0" encoding="utf-8"?>
<D:propfind xmlns:D="DAV:" xmlns:CS="http://calendarserver.org/ns/">
  <D:prop>
    <CS:getctag/>
    <D:sync-token/>
  </D:prop>
</D:propfind>`;
    const res = await this.propfind(url, creds, "0", body, signal);
    checkAuthStatus(res.status);
    return parseBookSyncState(res.body, res.finalUrl, (b, h) => this.resolveHref(b, h));
  }

  async syncCollectionDelta(
    creds: CarddavCredentials,
    bookUrl: string,
    syncToken: string,
    signal?: AbortSignal,
  ): Promise<SyncCollectionDelta | null> {
    let url: URL;
    try {
      url = new URL(bookUrl);
    } catch {
      throw new ProviderError("INVALID_INPUT", "Invalid address book URL");
    }
    this.validateTargetUrl(url);
    const body = `<?xml version="1.0" encoding="utf-8"?>
<D:sync-collection xmlns:D="DAV:">
  <D:sync-token>${xmlEscape(syncToken)}</D:sync-token>
  <D:sync-level>1</D:sync-level>
  <D:prop>
    <D:getetag/>
  </D:prop>
</D:sync-collection>`;
    const res = await this.report(url, creds, undefined, body, signal);
    if ((res.status >= 200 && res.status < 300) || res.status === 207) {
      try {
        return parseSyncCollection(res.body, res.finalUrl, (b, h) => this.resolveHref(b, h));
      } catch {
        return null;
      }
    }
    if ([400, 403, 405, 412, 501].includes(res.status)) {
      return null;
    }
    checkAuthStatus(res.status);
    return null;
  }

  async queryCards(
    creds: CarddavCredentials,
    bookUrl: string,
    signal?: AbortSignal,
  ): Promise<CarddavResource[]> {
    let url: URL;
    try {
      url = new URL(bookUrl);
    } catch {
      throw new ProviderError("INVALID_INPUT", "Invalid address book URL");
    }
    this.validateTargetUrl(url);
    const body = `<?xml version="1.0" encoding="utf-8"?>
<C:addressbook-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:carddav">
  <D:prop>
    <D:getetag/>
    <C:address-data/>
  </D:prop>
</C:addressbook-query>`;
    const res = await this.report(url, creds, "1", body, signal);
    if ((res.status >= 200 && res.status < 300) || res.status === 207) {
      return parseCardQuery(res.body, res.finalUrl, (b, h) => this.resolveHref(b, h));
    }
    if ([400, 501, 403].includes(res.status)) {
      const hrefs = await this.listCardHrefs(creds, bookUrl, signal);
      return await this.multigetCards(creds, bookUrl, hrefs, signal);
    }
    checkAuthStatus(res.status);
    return [];
  }

  async multigetCards(
    creds: CarddavCredentials,
    bookUrl: string,
    hrefs: string[],
    signal?: AbortSignal,
  ): Promise<CarddavResource[]> {
    let url: URL;
    try {
      url = new URL(bookUrl);
    } catch {
      throw new ProviderError("INVALID_INPUT", "Invalid address book URL");
    }
    this.validateTargetUrl(url);
    const all: CarddavResource[] = [];
    for (let i = 0; i < hrefs.length; i += MULTIGET_BATCH) {
      const batch = hrefs.slice(i, i + MULTIGET_BATCH);
      let hrefXml = "";
      for (const h of batch) {
        let path: string;
        try {
          path = new URL(h).pathname;
        } catch {
          path = h;
        }
        hrefXml += `<D:href>${xmlEscape(path)}</D:href>`;
      }
      const body = `<?xml version="1.0" encoding="utf-8"?>
<C:addressbook-multiget xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:carddav">
  <D:prop>
    <D:getetag/>
    <C:address-data/>
  </D:prop>
  ${hrefXml}
</C:addressbook-multiget>`;
      const res = await this.report(url, creds, "1", body, signal);
      checkAuthStatus(res.status);
      all.push(...parseCardQuery(res.body, res.finalUrl, (b, h) => this.resolveHref(b, h)));
    }
    return all;
  }

  async getCard(
    creds: CarddavCredentials,
    cardUrl: string,
    signal?: AbortSignal,
  ): Promise<{ raw: string; etag?: string }> {
    let url: URL;
    try {
      url = new URL(cardUrl);
    } catch {
      throw new ProviderError("INVALID_INPUT", "Invalid contact URL");
    }
    this.validateTargetUrl(url);
    const res = await this.davSend("GET", url, creds, { signal });
    if (res.status === 404) {
      throw new ProviderError("NOT_FOUND", "Contact not found");
    }
    checkAuthStatus(res.status);
    const etag = res.headers.get("etag") ?? undefined;
    return { raw: res.body, etag };
  }

  async createCard(
    creds: CarddavCredentials,
    bookUrl: string,
    uid: string,
    vcard: string,
    signal?: AbortSignal,
  ): Promise<{ finalUrl: string; etag?: string }> {
    return await this.createCardAt(
      creds,
      `${ensureTrailingSlash(bookUrl)}${uid}.vcf`,
      vcard,
      signal,
    );
  }

  async createCardAt(
    creds: CarddavCredentials,
    cardUrl: string,
    vcard: string,
    signal?: AbortSignal,
  ): Promise<{ finalUrl: string; etag?: string }> {
    let url: URL;
    try {
      url = new URL(cardUrl);
    } catch {
      throw new ProviderError("INVALID_INPUT", "Invalid address book URL");
    }
    this.validateTargetUrl(url);
    const res = await this.davSend("PUT", url, creds, {
      contentType: "text/vcard; charset=utf-8",
      ifNoneMatch: "*",
      body: vcard,
      signal,
    });
    checkWriteStatus(res.status);
    const etag = res.headers.get("etag") ?? undefined;
    return { finalUrl: res.finalUrl.toString(), etag };
  }

  async updateCard(
    creds: CarddavCredentials,
    cardUrl: string,
    etag: string | undefined,
    vcard: string,
    signal?: AbortSignal,
  ): Promise<string | undefined> {
    let url: URL;
    try {
      url = new URL(cardUrl);
    } catch {
      throw new ProviderError("INVALID_INPUT", "Invalid contact URL");
    }
    this.validateTargetUrl(url);
    const res = await this.davSend("PUT", url, creds, {
      contentType: "text/vcard; charset=utf-8",
      ifMatch: etag,
      body: vcard,
      signal,
    });
    checkWriteStatus(res.status);
    return res.headers.get("etag") ?? undefined;
  }

  async deleteCard(
    creds: CarddavCredentials,
    cardUrl: string,
    etag: string | undefined,
    signal?: AbortSignal,
  ): Promise<void> {
    let url: URL;
    try {
      url = new URL(cardUrl);
    } catch {
      throw new ProviderError("INVALID_INPUT", "Invalid contact URL");
    }
    this.validateTargetUrl(url);
    const res = await this.davSend("DELETE", url, creds, { ifMatch: etag, signal });
    if (res.status === 404) {
      throw new ProviderError("NOT_FOUND", "Contact not found");
    }
    checkWriteStatus(res.status);
  }

  private parseCachedCard(res: CarddavResource): CachedCard | null {
    try {
      const card = VCard.parse(res.vcard);
      const gv = card.toGroupView();
      if (gv) {
        return { href: res.href, etag: res.etag, kind: "group", group: gv };
      }
      const contact = card.toContactView();
      return {
        href: res.href,
        etag: res.etag,
        kind: "contact",
        contact,
        searchIndex: buildSearchIndex(contact),
      };
    } catch {
      return null;
    }
  }

  invalidateBook(bookUrl: string): void {
    this.bookCache.delete(bookUrl);
  }

  private async ensureHome(
    creds: CarddavCredentials,
    signal?: AbortSignal,
  ): Promise<{ homeUrl: string; refreshed: boolean }> {
    const fp = await credentialFingerprint(creds);
    if (this.discoveryCredFp !== fp) {
      this.clearCaches();
    }
    if (this.homeUrl !== null) {
      return { homeUrl: this.homeUrl, refreshed: false };
    }
    const discovered = await this.discover(creds, signal);
    this.discoveryCredFp = fp;
    this.principalUrl = discovered.principalUrl;
    this.homeUrl = discovered.addressbookHomeUrl;
    this.addressBooks = discovered.addressBooks;
    return { homeUrl: this.homeUrl, refreshed: true };
  }

  private async resolveBooks(
    creds: CarddavCredentials,
    requestedBookId: string | undefined,
    signal?: AbortSignal,
  ): Promise<{ homeUrl: string; books: CarddavAddressBook[] }> {
    const { homeUrl, refreshed: didDiscover } = await this.ensureHome(creds, signal);
    let refreshed = didDiscover;
    if (this.addressBooks.length === 0 && !refreshed) {
      this.addressBooks = await this.listAddressBooks(creds, homeUrl, signal);
      refreshed = true;
    }
    if (requestedBookId) {
      const href = this.decodeAddressBookId(requestedBookId, homeUrl);
      if (!this.addressBooks.some((b) => b.href === href) && !refreshed) {
        this.addressBooks = await this.listAddressBooks(creds, homeUrl, signal);
      }
      const book = this.addressBooks.find((b) => b.href === href);
      if (!book) {
        throw new ProviderError("NOT_FOUND", "Address book not found");
      }
      return { homeUrl, books: [book] };
    }
    return { homeUrl, books: [...this.addressBooks] };
  }

  async listCachedCards(
    creds: CarddavCredentials,
    bookUrl: string,
    signal?: AbortSignal,
  ): Promise<CachedCard[]> {
    const credFp = await credentialFingerprint(creds);
    const now = Date.now();
    const cached = this.bookCache.get(bookUrl);

    if (cached) {
      if (cached.credFingerprint !== credFp) {
        this.bookCache.delete(bookUrl);
      } else {
        cached.lastTouched = now;
        const age = now - cached.checkedAt;
        if (age < CONTACTS_CACHE_FRESH_TTL_MS) {
          return Array.from(cached.cards.values());
        }
        if (age < CONTACTS_CACHE_MAX_AGE_MS) {
          let state: BookSyncState | null = null;
          try {
            state = await this.getBookSyncState(creds, bookUrl, signal);
          } catch {
            state = null;
          }
          if (state) {
            const ctagSame = cached.ctag !== undefined && state.ctag === cached.ctag;
            const tokenSame = cached.syncToken !== undefined &&
              state.syncToken === cached.syncToken;
            if (ctagSame || (state.ctag === undefined && tokenSame)) {
              if (state.syncToken !== undefined) cached.syncToken = state.syncToken;
              cached.checkedAt = Date.now();
              return Array.from(cached.cards.values());
            }
          }
          if (cached.syncToken) {
            const delta = await this.syncCollectionDelta(creds, bookUrl, cached.syncToken, signal)
              .catch(() => null);
            if (delta && delta.changed.length <= MAX_DELTA_MULTIGET) {
              for (const del of delta.deleted) cached.cards.delete(del);
              const toFetch = delta.changed
                .filter(({ href, etag }) => !etag || cached.cards.get(href)?.etag !== etag)
                .map(({ href }) => href);
              if (toFetch.length > 0) {
                const fetched = await this.multigetCards(creds, bookUrl, toFetch, signal);
                for (const res of fetched) {
                  const parsed = this.parseCachedCard(res);
                  if (parsed) cached.cards.set(parsed.href, parsed);
                }
              }
              cached.syncToken = delta.nextSyncToken ?? state?.syncToken;
              if (state?.ctag !== undefined) cached.ctag = state.ctag;
              cached.checkedAt = Date.now();
              return Array.from(cached.cards.values());
            }
          }
        }
      }
    }

    // Cold load or full reload: fetch sync metadata before query to avoid server lock contention.
    const state = await this.getBookSyncState(creds, bookUrl, signal).catch(
      (): BookSyncState => ({}),
    );
    const resources = await this.queryCards(creds, bookUrl, signal);
    const cards = new Map<string, CachedCard>();
    for (const res of resources) {
      const parsed = this.parseCachedCard(res);
      if (parsed) cards.set(parsed.href, parsed);
    }

    // Evict stale/oldest entries when cache cap is reached.
    if (this.bookCache.size >= MAX_CACHED_ADDRESSBOOKS) {
      for (const [k, v] of this.bookCache.entries()) {
        if (now - v.lastTouched >= CONTACTS_CACHE_MAX_AGE_MS) {
          this.bookCache.delete(k);
        }
      }
      if (this.bookCache.size >= MAX_CACHED_ADDRESSBOOKS) {
        let oldestKey: string | null = null;
        let oldestTouch = Infinity;
        for (const [k, v] of this.bookCache.entries()) {
          if (v.lastTouched < oldestTouch) {
            oldestTouch = v.lastTouched;
            oldestKey = k;
          }
        }
        if (oldestKey !== null) this.bookCache.delete(oldestKey);
      }
    }

    const touched = Date.now();
    this.bookCache.set(bookUrl, {
      credFingerprint: credFp,
      ctag: state.ctag,
      syncToken: state.syncToken,
      cards,
      checkedAt: touched,
      lastTouched: touched,
    });
    return Array.from(cards.values());
  }

  // ---------------------------------------------------------------------------
  // `contacts@1` contract operations
  // ---------------------------------------------------------------------------

  async books(creds: CarddavCredentials, signal?: AbortSignal): Promise<ContactsBooksResponse> {
    const { books } = await this.resolveBooks(creds, undefined, signal);
    const out: AddressBookInfo[] = books.map((b) => {
      const item: AddressBookInfo = {
        id: encodeAddressBookId(b.href),
        name: b.name,
        readOnly: b.readOnly,
      };
      if (b.cardCount !== undefined) item.cardCount = b.cardCount;
      return item;
    });
    return { books: out };
  }

  async search(
    creds: CarddavCredentials,
    req: ContactsSearchRequest,
    signal?: AbortSignal,
  ): Promise<ContactsSearchResponse> {
    let limit = 25;
    if (req.limit !== undefined && req.limit !== null) {
      if (
        typeof req.limit !== "number" ||
        !Number.isInteger(req.limit) ||
        req.limit < 1 ||
        req.limit > 100
      ) {
        throw new ProviderError("INVALID_INPUT", "`limit` must be 1..100");
      }
      limit = req.limit;
    }

    const queryStr = optFilter(req.query, "query");
    const query = queryStr ? FoldedQuery.parse(queryStr) : null;
    const rawQueryDigits = typeof req.query === "string" ? digitsOnly(req.query) : "";
    const queryDigits = rawQueryDigits.length >= 3 ? rawQueryDigits : null;

    const nameStr = optFilter(req.name, "name");
    const nameFilter = nameStr ? FoldedQuery.parse(nameStr) : null;
    const emailFilter = optFilter(req.email, "email");
    const phoneFilter = optFilter(req.phone, "phone");
    const phoneDigits = phoneFilter ? digitsOnly(phoneFilter) || null : null;
    const orgStr = optFilter(req.org, "org");
    const orgFilter = orgStr ? FoldedQuery.parse(orgStr) : null;

    let full = false;
    if (req.fields !== undefined && req.fields !== null) {
      if (req.fields === "compact") full = false;
      else if (req.fields === "all") full = true;
      else throw new ProviderError("INVALID_INPUT", "`fields` must be compact or all");
    }
    if (full) limit = Math.min(limit, MAX_FULL_SEARCH_RESULTS);

    const bookId = typeof req.addressBookId === "string" && req.addressBookId.trim()
      ? req.addressBookId.trim()
      : undefined;

    const { books } = await this.resolveBooks(creds, bookId, signal);

    const matches: Array<{ tier: number; sortName: string; id: string; record: ContactRecord }> =
      [];

    for (const book of books) {
      const abId = encodeAddressBookId(book.href);
      const cards = await this.listCachedCards(creds, book.href, signal);
      const memberships = full ? groupNamesByUid(cards) : new Map<string, string[]>();

      for (const res of cards) {
        if (res.kind !== "contact" || !res.contact || !res.searchIndex) continue;
        const view = res.contact;
        const idx = res.searchIndex;

        if (nameFilter && !nameFilter.matchesFoldedFields(idx.nameFolded)) continue;
        if (emailFilter && !idx.emailsLower.some((e) => e.includes(emailFilter))) continue;
        if (phoneFilter) {
          const ok = idx.phonesLower.some((p) => p.includes(phoneFilter)) ||
            (phoneDigits !== null && idx.phoneDigits.some((d) => d.includes(phoneDigits)));
          if (!ok) continue;
        }
        if (orgFilter && !orgFilter.matchesFoldedFields([idx.orgFolded])) continue;

        let rankTier = 4;
        if (query) {
          const tier = contactQueryTier(idx, query, queryDigits);
          if (tier === null) continue;
          rankTier = tier;
        } else if (nameFilter) {
          rankTier = nameFilter.matchTierFolded(idx.fullNameBase, idx.fullNameGerman);
        }

        let resourceName: string;
        try {
          resourceName = extractResourceName(res.href, book.href);
        } catch {
          continue;
        }
        const contactId = encodeContactId(book.href, resourceName);
        const groups = full ? memberships.get(view.uid.toLowerCase()) : undefined;
        const record = contactViewToRecord(
          view,
          contactId,
          abId,
          res.etag,
          full,
          groups,
          rankTier,
        );
        matches.push({
          tier: rankTier,
          sortName: view.fullName.toLowerCase(),
          id: contactId,
          record,
        });
      }
    }

    matches.sort((a, b) => {
      if (a.tier !== b.tier) return a.tier - b.tier;
      if (a.sortName < b.sortName) return -1;
      if (a.sortName > b.sortName) return 1;
      if (a.id < b.id) return -1;
      if (a.id > b.id) return 1;
      return 0;
    });

    const truncated = matches.length > limit;
    const contacts = matches.slice(0, limit).map((m) => m.record);
    const out: ContactsSearchResponse = { contacts };
    if (truncated) out.truncated = true;
    return out;
  }

  async get(
    creds: CarddavCredentials,
    req: ContactsGetRequest,
    signal?: AbortSignal,
  ): Promise<ContactsGetResponse> {
    const contactId = typeof req.contactId === "string" ? req.contactId.trim() : "";
    if (!contactId) {
      throw new ProviderError("INVALID_INPUT", "`contactId` is required");
    }
    const { homeUrl } = await this.ensureHome(creds, signal);
    const { cardUrl, bookHref } = this.decodeContactId(contactId, homeUrl);
    const { raw, etag } = await this.getCard(creds, cardUrl, signal);
    const card = VCard.parse(raw);
    const view = card.toContactView();

    let groups: string[] | undefined;
    try {
      const cards = await this.listCachedCards(creds, bookHref, signal);
      groups = groupNamesByUid(cards).get(view.uid.toLowerCase());
    } catch {
      // Best-effort group names, matching Rust `mcp_contacts_get`.
    }

    const contact = contactViewToRecord(
      view,
      contactId,
      encodeAddressBookId(bookHref),
      etag,
      true,
      groups,
    );
    const out: ContactsGetResponse = { contact };
    if (req.includeRaw === true) {
      out.raw = { format: card.rawFormat(), data: raw };
    }
    return out;
  }

  async create(
    creds: CarddavCredentials,
    req: ContactsCreateRequest,
    readStream?: () => Promise<Uint8Array>,
    signal?: AbortSignal,
  ): Promise<ContactsCreateResponse> {
    const fields = await parseContactPatch(req.patch ?? {}, readStream);
    const bookId = typeof req.addressBookId === "string" && req.addressBookId.trim()
      ? req.addressBookId.trim()
      : undefined;

    const { books } = await this.resolveBooks(creds, bookId, signal);
    const targetBook = books.find((b) => !b.readOnly);
    if (!targetBook) {
      throw new ProviderError("FORBIDDEN", "No writable address book available");
    }

    const uid = crypto.randomUUID();
    const card = VCard.buildNew(uid, fields);
    const warnings = fields.normalizePhones ? card.normalizePhoneNumbers(fields.phoneRegion) : [];
    const view = card.toContactView();
    const serialized = card.serialize();

    const { finalUrl, etag } = await this.createCard(creds, targetBook.href, uid, serialized, signal);
    this.invalidateBook(targetBook.href);

    const resourceName = extractResourceName(finalUrl, targetBook.href);
    const out: ContactsCreateResponse = {
      created: true,
      id: encodeContactId(targetBook.href, resourceName),
      addressBookId: encodeAddressBookId(targetBook.href),
      uid,
      fullName: view.fullName,
    };
    if (etag !== undefined) out.etag = etag;
    if (warnings.length > 0) out.phoneWarnings = warnings;
    return out;
  }

  private async fetchAndPatch(
    creds: CarddavCredentials,
    homeUrl: string,
    contactId: string,
    fields: ContactFields,
    signal?: AbortSignal,
  ): Promise<{
    cardUrl: string;
    bookHref: string;
    rawBefore: string;
    rawBeforeFormat: RawContactSnapshot["format"];
    fetchedEtag?: string;
    card: VCard;
    warnings: ContactPhoneWarning[];
  }> {
    const { cardUrl, bookHref } = this.decodeContactId(contactId, homeUrl);
    const { raw: rawBefore, etag: fetchedEtag } = await this.getCard(creds, cardUrl, signal);
    const card = VCard.parse(rawBefore);
    const rawBeforeFormat = card.rawFormat();
    if (card.isGroup()) {
      throw new ProviderError("INVALID_INPUT", 'Use action="groups" to modify contact groups');
    }
    const warnings = applyContactPatch(card, fields, false);
    return { cardUrl, bookHref, rawBefore, rawBeforeFormat, fetchedEtag, card, warnings };
  }

  async update(
    creds: CarddavCredentials,
    req: ContactsUpdateRequest,
    readStream?: () => Promise<Uint8Array>,
    signal?: AbortSignal,
  ): Promise<ContactsUpdateResponse> {
    const contactId = typeof req.contactId === "string" ? req.contactId.trim() : "";
    if (!contactId) {
      throw new ProviderError("INVALID_INPUT", "`contactId` is required");
    }
    const explicitEtag = parseEtag(req.etag);
    const fields = await parseContactPatch(req.patch ?? {}, readStream);

    const { homeUrl } = await this.ensureHome(creds, signal);
    const patched = await this.fetchAndPatch(creds, homeUrl, contactId, fields, signal);
    const view = patched.card.toContactView();
    const ifMatch = explicitEtag ?? patched.fetchedEtag;
    const newEtag = await this.updateCard(
      creds,
      patched.cardUrl,
      ifMatch,
      patched.card.serialize(),
      signal,
    );
    this.invalidateBook(patched.bookHref);

    const out: ContactsUpdateResponse = {
      updated: true,
      id: contactId,
      uid: view.uid,
      fullName: view.fullName,
      rawBefore: { format: patched.rawBeforeFormat, data: patched.rawBefore },
    };
    if (newEtag !== undefined) out.etag = newEtag;
    if (patched.warnings.length > 0) out.phoneWarnings = patched.warnings;
    return out;
  }

  async batchUpdate(
    creds: CarddavCredentials,
    req: ContactsBatchUpdateRequest,
    signal?: AbortSignal,
  ): Promise<ContactsBatchUpdateResponse> {
    const dryRun = req.dryRun === true;
    if (req.dryRun !== undefined && req.dryRun !== null && typeof req.dryRun !== "boolean") {
      throw new ProviderError("INVALID_INPUT", "`dryRun` must be a boolean");
    }
    if (
      !Array.isArray(req.updates) ||
      req.updates.length < 1 ||
      req.updates.length > MAX_BATCH_UPDATES
    ) {
      throw new ProviderError(
        "INVALID_INPUT",
        "`updates` must be an array of 1..50 {contactId, etag?, ...fields}",
      );
    }

    const { homeUrl } = await this.ensureHome(creds, signal);

    const results: ContactsBatchUpdateItemResult[] = [];
    let okCount = 0;

    for (const item of req.updates) {
      const contactId = typeof item?.contactId === "string" ? item.contactId.trim() : "";
      try {
        const res = await this.runBatchItem(creds, homeUrl, req, item, dryRun, signal);
        okCount++;
        results.push(res);
      } catch (err) {
        const pe = toProviderError(err);
        results.push({
          contactId,
          ok: false,
          error: pe.toPayload(),
        });
      }
    }

    return {
      dryRun,
      results,
      okCount,
      errorCount: req.updates.length - okCount,
    };
  }

  private async runBatchItem(
    creds: CarddavCredentials,
    homeUrl: string,
    req: ContactsBatchUpdateRequest,
    item: ContactsBatchUpdateItem,
    dryRun: boolean,
    signal?: AbortSignal,
  ): Promise<ContactsBatchUpdateItemResult> {
    if (!item || typeof item !== "object") {
      throw new ProviderError("INVALID_INPUT", "`updates` items must be objects");
    }
    const contactId = typeof item.contactId === "string" ? item.contactId.trim() : "";
    if (!contactId) {
      throw new ProviderError("INVALID_INPUT", "`contactId` is required");
    }
    const explicitEtag = parseEtag(item.etag);

    const mergedPatch: ContactPatch = { ...(item.patch ?? {}) };
    if (
      mergedPatch.normalizePhones === undefined &&
      req.normalizePhones !== undefined &&
      req.normalizePhones !== null
    ) {
      mergedPatch.normalizePhones = req.normalizePhones;
    }
    if (
      mergedPatch.phoneRegion === undefined &&
      req.phoneRegion !== undefined &&
      req.phoneRegion !== null
    ) {
      mergedPatch.phoneRegion = req.phoneRegion;
    }

    const fields = await parseContactPatch(mergedPatch);
    const patched = await this.fetchAndPatch(creds, homeUrl, contactId, fields, signal);

    if (dryRun) {
      const before = VCard.parse(patched.rawBefore).toContactView();
      const after = patched.card.toContactView();
      const out: ContactsBatchUpdateItemResult = {
        contactId,
        ok: true,
        fullName: after.fullName,
        changes: viewChanges(before, after),
      };
      if (patched.warnings.length > 0) out.phoneWarnings = patched.warnings;
      return out;
    }

    const ifMatch = explicitEtag ?? patched.fetchedEtag;
    const newEtag = await this.updateCard(
      creds,
      patched.cardUrl,
      ifMatch,
      patched.card.serialize(),
      signal,
    );
    this.invalidateBook(patched.bookHref);

    const out: ContactsBatchUpdateItemResult = {
      contactId,
      ok: true,
      rawBefore: { format: patched.rawBeforeFormat, data: patched.rawBefore },
    };
    if (newEtag !== undefined) out.etag = newEtag;
    if (patched.warnings.length > 0) out.phoneWarnings = patched.warnings;
    return out;
  }

  async deleteContact(
    creds: CarddavCredentials,
    req: ContactsDeleteRequest,
    signal?: AbortSignal,
  ): Promise<ContactsDeleteResponse> {
    const contactId = typeof req.contactId === "string" ? req.contactId.trim() : "";
    if (!contactId) {
      throw new ProviderError("INVALID_INPUT", "`contactId` is required");
    }
    const explicitEtag = parseEtag(req.etag);

    const { homeUrl } = await this.ensureHome(creds, signal);
    const { cardUrl, bookHref } = this.decodeContactId(contactId, homeUrl);
    const { raw, etag: fetchedEtag } = await this.getCard(creds, cardUrl, signal);
    const format = (() => {
      try {
        return VCard.parse(raw).rawFormat();
      } catch {
        return "vcard3" as const;
      }
    })();

    const ifMatch = explicitEtag ?? fetchedEtag;
    await this.deleteCard(creds, cardUrl, ifMatch, signal);
    this.invalidateBook(bookHref);

    return {
      deleted: true,
      id: contactId,
      rawBefore: { format, data: raw },
    };
  }

  async groupsList(
    creds: CarddavCredentials,
    req: ContactsGroupsListRequest,
    signal?: AbortSignal,
  ): Promise<ContactsGroupsListResponse> {
    const bookId = typeof req.addressBookId === "string" && req.addressBookId.trim()
      ? req.addressBookId.trim()
      : undefined;
    const { books } = await this.resolveBooks(creds, bookId, signal);
    const groups: ContactGroup[] = [];

    for (const book of books) {
      const abId = encodeAddressBookId(book.href);
      const cards = await this.listCachedCards(creds, book.href, signal);
      for (const res of cards) {
        if (res.kind !== "group" || !res.group) continue;
        let resourceName: string;
        try {
          resourceName = extractResourceName(res.href, book.href);
        } catch {
          continue;
        }
        const item: ContactGroup = {
          id: encodeContactId(book.href, resourceName),
          addressBookId: abId,
          uid: res.group.uid,
          name: res.group.name,
          memberCount: res.group.memberUids.length,
          memberUids: res.group.memberUids,
        };
        if (res.etag !== undefined) item.etag = res.etag;
        groups.push(item);
      }
    }

    groups.sort((a, b) => {
      const al = a.name.toLowerCase();
      const bl = b.name.toLowerCase();
      if (al < bl) return -1;
      if (al > bl) return 1;
      if (a.id < b.id) return -1;
      if (a.id > b.id) return 1;
      return 0;
    });

    return { groups };
  }

  async groupsMembers(
    creds: CarddavCredentials,
    req: ContactsGroupMembersRequest,
    signal?: AbortSignal,
  ): Promise<ContactsGroupMembersResponse> {
    const groupId = typeof req.groupId === "string" ? req.groupId.trim() : "";
    if (!groupId) {
      throw new ProviderError("INVALID_INPUT", "`groupId` is required");
    }
    const { homeUrl } = await this.ensureHome(creds, signal);
    const { cardUrl: groupUrl, bookHref } = this.decodeContactId(groupId, homeUrl);
    const { raw: rawGroup } = await this.getCard(creds, groupUrl, signal);
    const view = VCard.parse(rawGroup).toGroupView();
    if (!view) {
      throw new ProviderError("INVALID_INPUT", "Target vCard is not a contact group");
    }

    const cards = await this.listCachedCards(creds, bookHref, signal);
    const byUid = new Map<string, { id: string; fullName: string }>();
    for (const res of cards) {
      if (res.kind === "contact" && res.contact) {
        try {
          const rn = extractResourceName(res.href, bookHref);
          byUid.set(res.contact.uid.toLowerCase(), {
            id: encodeContactId(bookHref, rn),
            fullName: res.contact.fullName,
          });
        } catch {
          // Ignore malformed hrefs.
        }
      }
    }

    const members: ContactGroupMember[] = [];
    const unresolvedUids: string[] = [];
    for (const uid of view.memberUids) {
      const found = byUid.get(uid.toLowerCase());
      if (found) {
        members.push({ id: found.id, uid, fullName: found.fullName });
      } else {
        unresolvedUids.push(uid);
      }
    }

    members.sort((a, b) => {
      const al = a.fullName.toLowerCase();
      const bl = b.fullName.toLowerCase();
      if (al < bl) return -1;
      if (al > bl) return 1;
      if (a.uid < b.uid) return -1;
      if (a.uid > b.uid) return 1;
      return 0;
    });

    const truncated = members.length > MAX_GROUP_MEMBERS_LISTED;
    const sliced = truncated ? members.slice(0, MAX_GROUP_MEMBERS_LISTED) : members;
    const out: ContactsGroupMembersResponse = {
      groupId,
      name: view.name,
      memberCount: view.memberUids.length,
      members: sliced,
    };
    if (unresolvedUids.length > 0) out.unresolvedUids = unresolvedUids;
    if (truncated) out.truncated = true;
    return out;
  }

  async groupsCreate(
    creds: CarddavCredentials,
    req: ContactsGroupCreateRequest,
    signal?: AbortSignal,
  ): Promise<ContactsGroupCreateResponse> {
    const groupName = typeof req.groupName === "string" ? req.groupName : "";
    const bookId = typeof req.addressBookId === "string" && req.addressBookId.trim()
      ? req.addressBookId.trim()
      : undefined;
    const uid = crypto.randomUUID();
    // Validate name before any network call.
    const card = VCard.buildGroup(uid, groupName);
    const view = card.toGroupView();
    if (!view) throw new ProviderError("INTERNAL", "Invalid group card");

    const { books } = await this.resolveBooks(creds, bookId, signal);
    const targetBook = books.find((b) => !b.readOnly);
    if (!targetBook) {
      throw new ProviderError("FORBIDDEN", "No writable address book available");
    }

    const { finalUrl, etag } = await this.createCard(
      creds,
      targetBook.href,
      uid,
      card.serialize(),
      signal,
    );
    this.invalidateBook(targetBook.href);
    const resourceName = extractResourceName(finalUrl, targetBook.href);

    const out: ContactsGroupCreateResponse = {
      created: true,
      groupId: encodeContactId(targetBook.href, resourceName),
      addressBookId: encodeAddressBookId(targetBook.href),
      uid,
      name: view.name,
    };
    if (etag !== undefined) out.etag = etag;
    return out;
  }

  async groupsRename(
    creds: CarddavCredentials,
    req: ContactsGroupRenameRequest,
    signal?: AbortSignal,
  ): Promise<ContactsGroupRenameResponse> {
    const groupId = typeof req.groupId === "string" ? req.groupId.trim() : "";
    if (!groupId) {
      throw new ProviderError("INVALID_INPUT", "`groupId` is required for groupAction rename");
    }
    const groupName = typeof req.groupName === "string" ? req.groupName : "";
    validateGroupName(groupName);
    const explicitEtag = parseEtag(req.etag);

    const { homeUrl } = await this.ensureHome(creds, signal);
    const { cardUrl: groupUrl, bookHref } = this.decodeContactId(groupId, homeUrl);
    const { raw: rawGroup, etag: fetchedEtag } = await this.getCard(creds, groupUrl, signal);
    const groupCard = VCard.parse(rawGroup);
    const rawFormat = groupCard.rawFormat();
    const changed = groupCard.renameGroup(groupName);

    let etag = fetchedEtag;
    let rawBefore: RawContactSnapshot | undefined;
    if (changed) {
      const ifMatch = explicitEtag ?? fetchedEtag;
      etag = await this.updateCard(creds, groupUrl, ifMatch, groupCard.serialize(), signal);
      this.invalidateBook(bookHref);
      rawBefore = { format: rawFormat, data: rawGroup };
    }

    const view = groupCard.toGroupView();
    const out: ContactsGroupRenameResponse = {
      updated: true,
      changed,
      groupId,
    };
    if (view) out.name = view.name;
    if (etag !== undefined) out.etag = etag;
    if (rawBefore !== undefined) out.rawBefore = rawBefore;
    return out;
  }

  async groupsDelete(
    creds: CarddavCredentials,
    req: ContactsGroupDeleteRequest,
    signal?: AbortSignal,
  ): Promise<ContactsGroupDeleteResponse> {
    const groupId = typeof req.groupId === "string" ? req.groupId.trim() : "";
    if (!groupId) {
      throw new ProviderError("INVALID_INPUT", "`groupId` is required");
    }
    const explicitEtag = parseEtag(req.etag);

    const { homeUrl } = await this.ensureHome(creds, signal);
    const { cardUrl: groupUrl, bookHref } = this.decodeContactId(groupId, homeUrl);
    const { raw: rawGroup, etag: fetchedEtag } = await this.getCard(creds, groupUrl, signal);
    const card = VCard.parse(rawGroup);
    const view = card.toGroupView();
    if (!view) {
      throw new ProviderError("INVALID_INPUT", "Target vCard is not a contact group");
    }

    const ifMatch = explicitEtag ?? fetchedEtag;
    await this.deleteCard(creds, groupUrl, ifMatch, signal);
    this.invalidateBook(bookHref);

    return {
      deleted: true,
      groupId,
      name: view.name,
      memberCount: view.memberUids.length,
      rawBefore: { format: card.rawFormat(), data: rawGroup },
    };
  }

  private async resolveMemberUids(
    creds: CarddavCredentials,
    homeUrl: string,
    groupBookHref: string,
    refs: string[],
    signal?: AbortSignal,
  ): Promise<string[]> {
    let cached: Map<string, string> | null = null;
    const uids: string[] = [];

    for (const memberRef of refs) {
      let decoded: { cardUrl: string; bookHref: string } | null = null;
      try {
        decoded = this.decodeContactId(memberRef, homeUrl);
      } catch {
        decoded = null;
      }

      let uid: string;
      if (decoded) {
        if (cached === null) {
          const cards = await this.listCachedCards(creds, groupBookHref, signal);
          cached = new Map();
          for (const res of cards) {
            if (res.kind === "contact" && res.contact && res.contact.uid) {
              try {
                const rn = extractResourceName(res.href, groupBookHref);
                cached.set(rn, res.contact.uid);
              } catch {
                // Ignore malformed hrefs.
              }
            }
          }
        }
        let fromCache: string | undefined;
        if (decoded.bookHref === groupBookHref) {
          try {
            const rn = extractResourceName(decoded.cardUrl, decoded.bookHref);
            fromCache = cached.get(rn);
          } catch {
            fromCache = undefined;
          }
        }
        if (fromCache !== undefined) {
          uid = fromCache;
        } else {
          const { raw: memberRaw } = await this.getCard(creds, decoded.cardUrl, signal);
          const parsedUid = VCard.parse(memberRaw).uid();
          if (!parsedUid) {
            throw new ProviderError("UNAVAILABLE", "Member contact is missing a UID");
          }
          uid = parsedUid;
        }
      } else {
        let hasCtrl = false;
        for (const ch of memberRef) {
          const cp = ch.codePointAt(0)!;
          if (cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f)) {
            hasCtrl = true;
            break;
          }
        }
        if (memberRef.length > 256 || hasCtrl) {
          throw new ProviderError("INVALID_INPUT", "Invalid `contactId`");
        }
        uid = memberRef;
      }

      if (!uids.includes(uid)) uids.push(uid);
    }

    return uids;
  }

  async groupsMutateMembers(
    creds: CarddavCredentials,
    req: ContactsGroupMembershipRequest,
    mode: "add" | "remove",
    signal?: AbortSignal,
  ): Promise<ContactsGroupMembershipResponse> {
    const groupId = typeof req.groupId === "string" ? req.groupId.trim() : "";
    if (!groupId) {
      throw new ProviderError("INVALID_INPUT", "`groupId` is required");
    }
    if (!Array.isArray(req.contactIds) || req.contactIds.length > MAX_GROUP_MEMBER_REFS) {
      throw new ProviderError("INVALID_INPUT", "`contactIds` must be an array of up to 100 ids");
    }
    const refs: string[] = [];
    for (const v of req.contactIds) {
      if (typeof v !== "string" || !v.trim()) {
        throw new ProviderError("INVALID_INPUT", "`contactIds` must be strings");
      }
      const t = v.trim();
      if (!refs.includes(t)) refs.push(t);
    }
    if (refs.length === 0 || refs.length > MAX_GROUP_MEMBER_REFS) {
      throw new ProviderError(
        "INVALID_INPUT",
        "`contactId` or `contactIds` (up to 100) is required for add_member/remove_member",
      );
    }
    const explicitEtag = parseEtag(req.etag);

    const { homeUrl } = await this.ensureHome(creds, signal);
    const { cardUrl: groupUrl, bookHref: groupBookHref } = this.decodeContactId(groupId, homeUrl);
    const memberUids = await this.resolveMemberUids(creds, homeUrl, groupBookHref, refs, signal);

    const { raw: rawGroup, etag: fetchedEtag } = await this.getCard(creds, groupUrl, signal);
    const groupCard = VCard.parse(rawGroup);
    const rawFormat = groupCard.rawFormat();

    let changedCount = 0;
    for (const uid of memberUids) {
      const didChange = mode === "add"
        ? groupCard.addGroupMember(uid)
        : groupCard.removeGroupMember(uid);
      if (didChange) changedCount++;
    }

    const changed = changedCount > 0;
    const ifMatch = explicitEtag ?? fetchedEtag;
    let newEtag = fetchedEtag;
    let rawBefore: RawContactSnapshot | undefined;

    if (changed) {
      newEtag = await this.updateCard(creds, groupUrl, ifMatch, groupCard.serialize(), signal);
      this.invalidateBook(groupBookHref);
      rawBefore = { format: rawFormat, data: rawGroup };
    }

    const view = groupCard.toGroupView();
    if (!view) {
      throw new ProviderError("INVALID_INPUT", "Target vCard is not a contact group");
    }

    const out: ContactsGroupMembershipResponse = {
      updated: true,
      changed,
      changedCount,
      groupId,
      name: view.name,
      memberCount: view.memberUids.length,
    };
    if (memberUids.length === 1) {
      out.memberUid = memberUids[0];
    } else {
      out.memberUids = memberUids;
    }
    if (newEtag !== undefined) out.etag = newEtag;
    if (rawBefore !== undefined) out.rawBefore = rawBefore;
    return out;
  }

  async restore(
    creds: CarddavCredentials,
    req: ContactsRestoreRequest,
    signal?: AbortSignal,
  ): Promise<ContactsRestoreResponse> {
    const contactId = typeof req.contactId === "string" ? req.contactId.trim() : "";
    if (!contactId) {
      throw new ProviderError("INVALID_INPUT", "`contactId` is required");
    }
    if (!req.snapshot || typeof req.snapshot.data !== "string") {
      throw new ProviderError("INVALID_INPUT", "`snapshot` is required");
    }
    if (req.snapshot.format !== "vcard3" && req.snapshot.format !== "vcard4") {
      throw new ProviderError(
        "UNSUPPORTED",
        `CardDAV restore does not support snapshot format \`${req.snapshot.format}\``,
      );
    }

    const raw = req.snapshot.data;
    const card = VCard.parse(raw);
    const gv = card.toGroupView();
    const fullName = gv ? gv.name : card.toContactView().fullName;
    const uid = card.uid();

    const { homeUrl } = await this.ensureHome(creds, signal);
    const { cardUrl, bookHref } = this.decodeContactId(contactId, homeUrl);

    let current: { raw: string; etag?: string } | null = null;
    try {
      current = await this.getCard(creds, cardUrl, signal);
    } catch (err) {
      if (err instanceof ProviderError && err.code === "NOT_FOUND") {
        current = null;
      } else {
        throw err;
      }
    }

    let out: ContactsRestoreResponse;
    if (current !== null) {
      const currentFormat = (() => {
        try {
          return VCard.parse(current.raw).rawFormat();
        } catch {
          return "vcard3" as const;
        }
      })();
      const etag = await this.updateCard(creds, cardUrl, current.etag, raw, signal);
      out = {
        restored: true,
        recreated: false,
        id: contactId,
        fullName,
        rawBefore: { format: currentFormat, data: current.raw },
      };
      if (uid !== undefined) out.uid = uid;
      if (etag !== undefined) out.etag = etag;
    } else {
      let created: { finalUrl: string; etag?: string };
      try {
        created = await this.createCardAt(creds, cardUrl, raw, signal);
      } catch (err) {
        if (err instanceof ProviderError && err.code === "CONFLICT") {
          created = await this.createCard(creds, bookHref, crypto.randomUUID(), raw, signal);
        } else {
          throw err;
        }
      }
      const resourceName = extractResourceName(created.finalUrl, bookHref);
      out = {
        restored: true,
        recreated: true,
        id: encodeContactId(bookHref, resourceName),
        fullName,
      };
      if (uid !== undefined) out.uid = uid;
      if (created.etag !== undefined) out.etag = created.etag;
    }

    this.invalidateBook(bookHref);
    return out;
  }
}
