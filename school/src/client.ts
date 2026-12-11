// SchoolFox & WiBi (Wiener Bildungspost) MMP/1 client, confirmation guards, and actions.
// Ported from v2 memore-connectors/connectors/school/connector.js (ZUMO-API-VERSION: 2.0.0).

import { ModuleError } from '@memore/module';
import { htmlToText } from './html.ts';

const ZUMO_API_VERSION = '2.0.0';
const INVENTORY_TTL_MS = 5 * 60 * 1000;
const WATCH_INVENTORY_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 100;
const SNIPPET_CHARS = 240;
const MAX_BODY_CHARS = 16_000;
const MAX_BODY_BYTES = 26_000;
const MAX_CHAT_MSG_CHARS = 4_000;
const MAX_PUPILS = 32;
const MAX_ORGS = 32;
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const MAX_SEEN_WATCH_IDS = 500;
const MAX_NOTIFY_PER_CALL = 50;
const MAX_OUTPUT_BYTES = 28_000;
const ITEM_NOTIFY_ID_RE = /^[A-Za-z0-9:_-]{1,64}$/;

export type Platform = 'schoolfox' | 'wibi';
export const PLATFORMS: readonly Platform[] = ['schoolfox', 'wibi'];

export type SecretKey =
  | 'schoolfox_username'
  | 'schoolfox_password'
  | 'schoolfox_totp'
  | 'wibi_username'
  | 'wibi_password'
  | 'wibi_totp';

export interface SchoolCtx {
  readonly apiHost: string;
  secret(key: SecretKey): string;
  readonly state: {
    get(): Promise<unknown>;
    set(value: SchoolState): Promise<void>;
  };
  notify?: (id: string) => Promise<void>;
}

export interface PupilRecord {
  readonly pupilId: string;
  readonly pupilName: string;
  readonly classId: string;
  readonly className: string;
  readonly schoolId: string;
  readonly schoolName: string;
}

export interface AccountState {
  configured: boolean | null;
  token: string | null;
  userId: string | null;
  pupils: PupilRecord[];
  pupilsAt: number;
  status: string;
  lastCheckedAt: string | null;
  lastError: string | null;
}

export interface SchoolState {
  accounts: {
    schoolfox: AccountState;
    wibi: AccountState;
  };
  watch: {
    baselined: boolean;
    seen: string[];
  };
}

function nowIso(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function applicationType(platform: Platform): string {
  return platform === 'wibi' ? 'Wibi' : 'SchoolFox';
}

function platformDisplayName(platform: Platform): string {
  return platform === 'wibi' ? 'WiBi' : 'SchoolFox';
}

function platformSecretKeys(platform: Platform): {
  readonly user: SecretKey;
  readonly pass: SecretKey;
  readonly totp: SecretKey;
} {
  return platform === 'wibi'
    ? { user: 'wibi_username', pass: 'wibi_password', totp: 'wibi_totp' }
    : { user: 'schoolfox_username', pass: 'schoolfox_password', totp: 'schoolfox_totp' };
}

export function validateSchoolId(raw: unknown, field: string): string {
  if (typeof raw !== 'string') {
    throw new ModuleError('INVALID_INPUT', `Invalid ${field} identifier.`);
  }
  const s = raw.trim();
  if (!s || s.length > 128 || !/^[A-Za-z0-9_-]+$/.test(s)) {
    throw new ModuleError('INVALID_INPUT', `Invalid ${field} identifier.`);
  }
  return s;
}

export function validateAttachmentName(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new ModuleError('INVALID_INPUT', 'Invalid attachment filename.');
  }
  if (
    !raw ||
    raw === '.' ||
    raw === '..' ||
    raw.length > 255 ||
    raw.includes('/') ||
    raw.includes('\\') ||
    /[\x00-\x1f\x7f]/.test(raw)
  ) {
    throw new ModuleError('INVALID_INPUT', 'Invalid attachment filename.');
  }
  return raw;
}

function parseLimit(raw: unknown): number {
  if (raw === undefined || raw === null) return DEFAULT_LIMIT;
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1 || raw > MAX_LIMIT) {
    throw new ModuleError('INVALID_INPUT', `limit must be an integer between 1 and ${MAX_LIMIT}.`);
  }
  return raw;
}

function parseSinceMs(raw: unknown): number | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') {
    throw new ModuleError('INVALID_INPUT', 'since must be YYYY-MM-DD or an ISO 8601 timestamp.');
  }
  const t = raw.trim();
  if (!t) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) {
    const ms = Date.parse(`${t}T00:00:00Z`);
    if (Number.isNaN(ms)) throw new ModuleError('INVALID_INPUT', 'Invalid since date.');
    return ms;
  }
  if (!/^\d{4}-\d{2}-\d{2}T/.test(t)) {
    throw new ModuleError('INVALID_INPUT', 'since must be YYYY-MM-DD or an ISO 8601 timestamp.');
  }
  const ms = Date.parse(t);
  if (Number.isNaN(ms)) throw new ModuleError('INVALID_INPUT', 'Invalid since timestamp.');
  return ms;
}

const utf8Encoder = new TextEncoder();

function utf8ByteLen(str: string): number {
  return utf8Encoder.encode(str).byteLength;
}

function clipText(str: string, maxChars: number, maxBytes = Number.POSITIVE_INFINITY): string {
  const s = str || '';
  const chars = Array.from(s);
  if (chars.length <= maxChars && utf8ByteLen(s) <= maxBytes) return s;
  if (maxChars <= 1 || maxBytes <= 3) return '…';
  let out = '';
  let usedChars = 0;
  let usedBytes = 0;
  const charBudget = maxChars - 1;
  const byteBudget = Number.isFinite(maxBytes) ? maxBytes - 3 : Number.POSITIVE_INFINITY;
  for (const ch of chars) {
    const chBytes = utf8ByteLen(ch);
    if (usedChars + 1 > charBudget || usedBytes + chBytes > byteBudget) break;
    out += ch;
    usedChars += 1;
    usedBytes += chBytes;
  }
  const lastSpace = out.lastIndexOf(' ');
  const cut = lastSpace > Math.floor(out.length * 0.6) ? out.slice(0, lastSpace) : out;
  return `${cut.trimEnd()}…`;
}

function foldForSearch(raw: string): string {
  return String(raw || '')
    .replace(/ß/g, 'ss')
    .replace(/Ä/g, 'Ae')
    .replace(/Ö/g, 'Oe')
    .replace(/Ü/g, 'Ue')
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function foldSimple(raw: string): string {
  return String(raw || '')
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

interface ParsedQuery {
  readonly raw: string;
  readonly tokens: readonly string[];
}

function parseQueryTokens(raw: unknown): ParsedQuery | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string' || Array.from(raw).length > 200) {
    throw new ModuleError('INVALID_INPUT', 'query must be text up to 200 characters.');
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  return tokens.length ? { raw: trimmed, tokens } : null;
}

function matchesQuery(queryObj: ParsedQuery | null, fields: readonly string[]): boolean {
  if (!queryObj) return true;
  const haystackSimple = fields.map(foldSimple).join('\n');
  const haystackUmlaut = fields.map(foldForSearch).join('\n');
  for (const tok of queryObj.tokens) {
    const tSimple = foldSimple(tok);
    const tUmlaut = foldForSearch(tok);
    if (!haystackSimple.includes(tSimple) && !haystackUmlaut.includes(tUmlaut)) {
      return false;
    }
  }
  return true;
}

function buildSnippet(plain: string, queryObj: ParsedQuery | null, maxChars: number): string {
  if (!plain) return '';
  if (!queryObj || Array.from(plain).length <= maxChars) {
    return clipText(plain, maxChars);
  }
  const foldedPlain = foldSimple(plain);
  let idx = -1;
  for (const tok of queryObj.tokens) {
    const pos = foldedPlain.indexOf(foldSimple(tok));
    if (pos !== -1 && (idx === -1 || pos < idx)) idx = pos;
  }
  if (idx === -1 || idx < Math.floor(maxChars * 0.4)) {
    return clipText(plain, maxChars);
  }
  const start = Math.max(0, idx - Math.floor(maxChars * 0.3));
  return `…${clipText(plain.slice(start), maxChars - 1)}`;
}

const utf8Decoder = new TextDecoder();

function decodeBase64UrlUtf8(input: string): string | null {
  const clean = String(input || '').replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
  if (!clean || clean.length % 4 === 1) return null;
  const padded = clean + '='.repeat((4 - (clean.length % 4)) % 4);
  try {
    const bin = atob(padded);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return utf8Decoder.decode(bytes);
  } catch {
    return null;
  }
}

function extractUserIdFromJwt(token: string): string | null {
  if (typeof token !== 'string' || token.includes('{{')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const payloadStr = decodeBase64UrlUtf8(parts[1]!);
  if (!payloadStr) return null;
  let claims: Record<string, unknown>;
  try {
    const parsed = JSON.parse(payloadStr) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    claims = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  const keys = [
    'uid',
    'sub',
    'userId',
    'id',
    'nameid',
    'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/nameidentifier',
  ];
  for (const k of keys) {
    const raw = claims[k];
    if (typeof raw === 'string') {
      const s = raw.trim();
      if (s && s.length <= 128 && /^[A-Za-z0-9_-]+$/.test(s)) return s;
    }
  }
  return null;
}

function mapHttpError(status: number, op: string): ModuleError {
  if (status === 401) {
    return new ModuleError('UNAUTHORIZED', 'School session expired or credentials were rejected.');
  }
  if (status === 403) {
    return new ModuleError('FORBIDDEN', 'School platform denied access to this resource.');
  }
  if (status === 404) {
    return new ModuleError('NOT_FOUND', 'Requested school item was not found.');
  }
  if (status === 429) {
    return new ModuleError('RATE_LIMITED', 'School platform rate-limited the request; try again shortly.');
  }
  return new ModuleError(
    'UNAVAILABLE',
    `School platform returned HTTP ${status} for ${op}; the unofficial API may have changed.`,
  );
}

function buildApiUrl(apiHost: string, path: string, query?: Record<string, string>): string {
  const cleanPath = path.replace(/^\/+/, '');
  const base = `https://${apiHost}/${cleanPath}`;
  if (!query || Object.keys(query).length === 0) return base;
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    params.set(k, v);
  }
  return `${base}?${params.toString()}`;
}

async function apiJson(
  ctx: SchoolCtx,
  opts: {
    readonly op: string;
    readonly method?: 'GET' | 'POST' | 'PATCH';
    readonly path: string;
    readonly query?: Record<string, string>;
    readonly token?: string;
    readonly json?: unknown;
  },
): Promise<unknown> {
  const method = opts.method ?? 'GET';
  const headers: Record<string, string> = {
    'zumo-api-version': ZUMO_API_VERSION,
    accept: 'application/json',
  };
  if (opts.token) headers['x-zumo-auth'] = opts.token;
  let body: string | undefined;
  if (opts.json !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(opts.json);
  }

  let res: Response;
  try {
    res = await fetch(buildApiUrl(ctx.apiHost, opts.path, opts.query), {
      method,
      headers,
      ...(body !== undefined ? { body } : {}),
    });
  } catch {
    throw new ModuleError('UNAVAILABLE', `Failed to reach school platform for ${opts.op}.`);
  }

  if (res.status < 200 || res.status >= 300) {
    throw mapHttpError(res.status, opts.op);
  }
  const text = await res.text();
  if (!text.trim()) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ModuleError('UNAVAILABLE', `Unexpected JSON format from school platform for ${opts.op}.`);
  }
}

type LoginOutcome =
  | { readonly kind: 'authenticated'; readonly token: string; readonly userId: string | null }
  | { readonly kind: '2fa_required'; readonly pendingToken: string; readonly userId: string | null }
  | { readonly kind: '2fa_setup_required' };

function parseLoginOutcome(data: unknown, final2fa: boolean): LoginOutcome {
  const rec = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
  const token = typeof rec.token === 'string' ? rec.token.trim() : '';
  if (!token) {
    throw new ModuleError('UNAUTHORIZED', 'School platform did not return a session token.');
  }
  const userObj =
    rec.user && typeof rec.user === 'object' && !Array.isArray(rec.user)
      ? (rec.user as Record<string, unknown>)
      : null;
  let userId = typeof userObj?.id === 'string' && userObj.id.trim() ? userObj.id.trim() : null;
  if (!userId) userId = extractUserIdFromJwt(token);
  if (!final2fa && userObj) {
    if (userObj.twoFactorAuthActive === true) {
      return { kind: '2fa_required', pendingToken: token, userId };
    }
    if (
      typeof userObj.twoFactorAuthStatus === 'string' &&
      userObj.twoFactorAuthStatus.toLowerCase() === 'required'
    ) {
      return { kind: '2fa_setup_required' };
    }
  }
  return { kind: 'authenticated', token, userId };
}

function parsePage(data: unknown, op: string): { readonly results: Record<string, unknown>[]; readonly count: number } {
  if (Array.isArray(data)) {
    return {
      results: data.filter((r): r is Record<string, unknown> => Boolean(r) && typeof r === 'object'),
      count: data.length,
    };
  }
  if (!data || typeof data !== 'object' || !Array.isArray((data as { results?: unknown }).results)) {
    throw new ModuleError('UNAVAILABLE', `Unexpected paged response from school platform for ${op}.`);
  }
  const rec = data as { results: unknown[]; count?: unknown };
  const results = rec.results.filter((r): r is Record<string, unknown> => Boolean(r) && typeof r === 'object');
  const count = typeof rec.count === 'number' ? rec.count : results.length;
  return { results, count };
}

function parseInventoryPupils(rows: unknown, platform: Platform): PupilRecord[] {
  if (!Array.isArray(rows)) {
    throw new ModuleError('UNAVAILABLE', 'Unexpected inventory format from school platform.');
  }
  const matchesPlatform = (row: Record<string, unknown>): boolean => {
    const app = typeof row.applicationType === 'string' ? row.applicationType.toLowerCase() : null;
    if (!app) return true;
    if (platform === 'wibi') return app === 'wibi';
    return app !== 'wibi' && app !== 'theresianum';
  };
  const extract = (filterPlatform: boolean): PupilRecord[] => {
    const out: PupilRecord[] = [];
    const seenPairs = new Set<string>();
    for (const entry of rows) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const row = entry as Record<string, unknown>;
      if (filterPlatform && !matchesPlatform(row)) continue;
      const itemType = typeof row.itemType === 'string' ? row.itemType : '';
      if (itemType && itemType.toLowerCase() !== 'pupil') continue;
      if (row.isActive === false) continue;
      const pupilId =
        (typeof row.pupilId === 'string' && row.pupilId.trim()) ||
        (typeof row.id === 'string' && row.id.trim()) ||
        '';
      const classId = typeof row.schoolClassId === 'string' ? row.schoolClassId.trim() : '';
      if (!pupilId || !classId) continue;
      const pairKey = `${pupilId}:${classId}`;
      if (seenPairs.has(pairKey)) continue;
      seenPairs.add(pairKey);
      out.push({
        pupilId,
        pupilName: String(row.name || row.pupilName || '').trim(),
        classId,
        className: String(row.schoolClassName || row.className || '').trim(),
        schoolId: String(row.schoolId || row.organizationId || '').trim(),
        schoolName: String(row.schoolName || row.organizationName || '').trim(),
      });
      if (out.length >= MAX_PUPILS) break;
    }
    return out;
  };
  const filtered = extract(true);
  return filtered.length > 0 ? filtered : extract(false);
}

function parseAttachmentList(data: unknown): Array<{ readonly name: string; readonly size: number }> {
  if (!Array.isArray(data)) {
    throw new ModuleError('UNAVAILABLE', 'Unexpected attachment list response from school platform.');
  }
  const out: Array<{ readonly name: string; readonly size: number }> = [];
  for (const item of data) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.name !== 'string' || !rec.name.trim()) continue;
    out.push({
      name: rec.name,
      size: typeof rec.size === 'number' && rec.size >= 0 ? Math.floor(rec.size) : 0,
    });
  }
  return out;
}

function parseChatOrganizations(data: unknown): Array<{ readonly id: string; readonly name: string }> {
  if (!Array.isArray(data)) return [];
  const out: Array<{ readonly id: string; readonly name: string }> = [];
  for (const row of data) {
    if (row && typeof row === 'object') {
      const rec = row as Record<string, unknown>;
      if (typeof rec.id === 'string' && rec.id) {
        out.push({ id: rec.id, name: String(rec.name || '').trim() });
        if (out.length >= MAX_ORGS) break;
      }
    }
  }
  return out;
}

function accountLabelFor(platform: Platform, pupils: readonly PupilRecord[]): string {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const p of pupils) {
    const raw = typeof p.pupilName === 'string' ? p.pupilName.trim() : '';
    if (!raw) continue;
    const key = raw.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      names.push(raw);
    }
  }
  if (names.length > 0) return names.join(', ');
  return platform === 'wibi' ? 'WiBi' : 'SchoolFox';
}

function odataQuery(
  filter: string,
  orderby: string | null,
  top: number,
  skip: number,
  inlineCount: boolean,
): Record<string, string> {
  const q: Record<string, string> = {
    $filter: filter,
    $top: String(top),
    $skip: String(skip),
  };
  if (orderby) q.$orderby = orderby;
  if (inlineCount) q.$inlinecount = 'allpages';
  return q;
}

// ---- State management ----

function defaultAccountState(): AccountState {
  return {
    configured: null,
    token: null,
    userId: null,
    pupils: [],
    pupilsAt: 0,
    status: 'unconfigured',
    lastCheckedAt: null,
    lastError: null,
  };
}

function defaultState(): SchoolState {
  return {
    accounts: {
      schoolfox: defaultAccountState(),
      wibi: defaultAccountState(),
    },
    watch: {
      baselined: false,
      seen: [],
    },
  };
}

export async function loadState(ctx: SchoolCtx): Promise<SchoolState> {
  const raw = await ctx.state.get();
  const base = defaultState();
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    if (obj.accounts && typeof obj.accounts === 'object' && !Array.isArray(obj.accounts)) {
      const accs = obj.accounts as Record<string, unknown>;
      for (const p of PLATFORMS) {
        const entry = accs[p];
        if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
          base.accounts[p] = { ...base.accounts[p], ...(entry as Partial<AccountState>) };
          if (!Array.isArray(base.accounts[p].pupils)) base.accounts[p].pupils = [];
        }
      }
    }
    if (obj.watch && typeof obj.watch === 'object' && !Array.isArray(obj.watch)) {
      const w = obj.watch as Record<string, unknown>;
      base.watch.baselined = w.baselined === true;
      base.watch.seen = Array.isArray(w.seen)
        ? w.seen.filter((s): s is string => typeof s === 'string').slice(-MAX_SEEN_WATCH_IDS)
        : [];
    }
  }
  return base;
}

async function saveStateSafe(ctx: SchoolCtx, state: SchoolState): Promise<void> {
  try {
    await ctx.state.set(state);
  } catch {
    // Ignore cache persistence errors so calls still complete cleanly.
  }
}

// ---- Authentication & session recovery ----

async function loginPlatform(
  ctx: SchoolCtx,
  platform: Platform,
): Promise<{ readonly configured: false } | { readonly configured: true; readonly token: string; readonly userId: string | null }> {
  const keys = platformSecretKeys(platform);
  const display = platformDisplayName(platform);
  const userPlaceholder = ctx.secret(keys.user);
  const passPlaceholder = ctx.secret(keys.pass);
  if (!userPlaceholder || !passPlaceholder) {
    return { configured: false };
  }

  const data = await apiJson(ctx, {
    op: 'login',
    method: 'POST',
    path: 'api/Users/login',
    json: {
      username: userPlaceholder,
      password: passPlaceholder,
      applicationType: applicationType(platform),
    },
  });

  const outcome = parseLoginOutcome(data, false);
  if (outcome.kind === 'authenticated') {
    return { configured: true, token: outcome.token, userId: outcome.userId };
  }
  if (outcome.kind === '2fa_setup_required') {
    throw new ModuleError(
      'UNAUTHORIZED',
      `${display} requires finishing 2FA setup in the ${display} web app first.`,
    );
  }

  const totpPlaceholder = ctx.secret(keys.totp);
  if (!totpPlaceholder) {
    throw new ModuleError(
      'UNAUTHORIZED',
      `${display} 2FA is enabled on this account; enter your authenticator TOTP secret in Memore.`,
    );
  }

  const twoFaData = await apiJson(ctx, {
    op: 'login_2fa',
    method: 'POST',
    path: 'api/2fa/login',
    token: outcome.pendingToken,
    json: { password: totpPlaceholder },
  });

  const finalOutcome = parseLoginOutcome(twoFaData, true);
  if (finalOutcome.kind !== 'authenticated') {
    throw new ModuleError('UNAUTHORIZED', `${display} 2FA verification did not return a session token.`);
  }
  return {
    configured: true,
    token: finalOutcome.token,
    userId: finalOutcome.userId || outcome.userId,
  };
}

async function renewSessionToken(
  ctx: SchoolCtx,
  currentToken: string,
): Promise<{ readonly token: string; readonly userId: string | null }> {
  const data = await apiJson(ctx, {
    op: 'token_renew',
    method: 'GET',
    path: 'api/Users/login/token',
    token: currentToken,
  });
  const outcome = parseLoginOutcome(data, true);
  if (outcome.kind !== 'authenticated') {
    throw new ModuleError('UNAUTHORIZED', 'School token renewal did not return a valid session token.');
  }
  return { token: outcome.token, userId: outcome.userId };
}

async function recoverAccountToken(
  ctx: SchoolCtx,
  state: SchoolState,
  platform: Platform,
  failedToken: string | null,
): Promise<string> {
  const acc = state.accounts[platform];
  const display = platformDisplayName(platform);

  if (failedToken) {
    try {
      const renewed = await renewSessionToken(ctx, failedToken);
      acc.configured = true;
      acc.token = renewed.token;
      if (renewed.userId) acc.userId = renewed.userId;
      acc.status = 'connected';
      acc.lastCheckedAt = nowIso();
      acc.lastError = null;
      await saveStateSafe(ctx, state);
      return renewed.token;
    } catch {
      // Fall through to password (+ optional TOTP) login.
    }
  }

  try {
    const logged = await loginPlatform(ctx, platform);
    if (!logged.configured) {
      acc.configured = false;
      acc.status = 'unconfigured';
      acc.token = null;
      acc.pupils = [];
      await saveStateSafe(ctx, state);
      throw new ModuleError('NOT_FOUND', `${display} credentials are not configured in Memore.`);
    }
    acc.configured = true;
    acc.token = logged.token;
    if (logged.userId) acc.userId = logged.userId;
    acc.status = 'connected';
    acc.lastCheckedAt = nowIso();
    acc.lastError = null;
    await saveStateSafe(ctx, state);
    return logged.token;
  } catch (err) {
    const code = err instanceof ModuleError ? err.code : 'UNAVAILABLE';
    if (code !== 'NOT_FOUND') {
      acc.status = 'error';
      acc.lastCheckedAt = nowIso();
      acc.lastError = err instanceof Error ? err.message : String(err);
      await saveStateSafe(ctx, state);
    }
    throw err;
  }
}

async function ensureToken(ctx: SchoolCtx, state: SchoolState, platform: Platform): Promise<string> {
  const acc = state.accounts[platform];
  if (acc.token) return acc.token;
  return await recoverAccountToken(ctx, state, platform, null);
}

async function withAccountRetry<T>(
  ctx: SchoolCtx,
  state: SchoolState,
  platform: Platform,
  fn: (token: string) => Promise<T>,
): Promise<T> {
  const tok = await ensureToken(ctx, state, platform);
  try {
    const res = await fn(tok);
    const acc = state.accounts[platform];
    if (acc.status !== 'connected' || acc.lastError !== null) {
      acc.configured = true;
      acc.status = 'connected';
      acc.lastCheckedAt = nowIso();
      acc.lastError = null;
      await saveStateSafe(ctx, state);
    }
    return res;
  } catch (err) {
    if (err instanceof ModuleError && err.code === 'UNAUTHORIZED') {
      const fresh = await recoverAccountToken(ctx, state, platform, tok);
      const res = await fn(fresh);
      const acc = state.accounts[platform];
      acc.configured = true;
      acc.status = 'connected';
      acc.lastCheckedAt = nowIso();
      acc.lastError = null;
      await saveStateSafe(ctx, state);
      return res;
    }
    throw err;
  }
}

async function fetchInventory(
  ctx: SchoolCtx,
  state: SchoolState,
  platform: Platform,
  forceRefresh = false,
  ttlMs = INVENTORY_TTL_MS,
): Promise<PupilRecord[]> {
  const acc = state.accounts[platform];
  const age = Date.now() - (acc.pupilsAt || 0);
  if (!forceRefresh && acc.configured === true && acc.pupils.length > 0 && age < ttlMs) {
    return acc.pupils;
  }
  const raw = await withAccountRetry(ctx, state, platform, (tok) =>
    apiJson(ctx, { op: 'inventory', method: 'GET', path: 'api/Common/Inventory', token: tok }),
  );
  const pupils = parseInventoryPupils(raw, platform);
  acc.configured = true;
  acc.pupils = pupils;
  acc.pupilsAt = Date.now();
  acc.status = 'connected';
  acc.lastCheckedAt = nowIso();
  acc.lastError = null;
  await saveStateSafe(ctx, state);
  return pupils;
}

// ---- Account discovery & selection ----

async function probePlatforms(
  ctx: SchoolCtx,
  state: SchoolState,
  targets: readonly Platform[],
): Promise<Platform[]> {
  const active: Platform[] = [];
  for (const p of targets) {
    try {
      await fetchInventory(ctx, state, p, true);
      active.push(p);
    } catch (err) {
      if (err instanceof ModuleError && err.code === 'NOT_FOUND') {
        state.accounts[p].configured = false;
        state.accounts[p].status = 'unconfigured';
        state.accounts[p].token = null;
        state.accounts[p].pupils = [];
      } else {
        state.accounts[p].configured = true;
        active.push(p);
      }
    }
  }
  await saveStateSafe(ctx, state);
  return active;
}

async function ensureAccountsDiscovered(ctx: SchoolCtx, state: SchoolState): Promise<Platform[]> {
  const known = PLATFORMS.filter((p) => state.accounts[p].configured === true);
  if (known.length > 0) return known;
  return await probePlatforms(ctx, state, PLATFORMS);
}

function matchPlatformsBySelector(
  state: SchoolState,
  active: readonly Platform[],
  low: string,
): Platform[] {
  return active.filter((p) => {
    const acc = state.accounts[p];
    if (p === low) return true;
    if (accountLabelFor(p, acc.pupils).toLowerCase() === low) return true;
    return acc.pupils.some(
      (pup) => pup.pupilName.toLowerCase() === low || pup.pupilId.toLowerCase() === low,
    );
  });
}

async function selectAccounts(
  ctx: SchoolCtx,
  state: SchoolState,
  selector: string | undefined,
): Promise<Platform[]> {
  const rawSel = typeof selector === 'string' ? selector.trim() : '';
  if (rawSel) {
    const low = rawSel.toLowerCase();
    if (low === 'schoolfox' || low === 'wibi') return [low];
  }
  let active = await ensureAccountsDiscovered(ctx, state);
  if (active.length === 0) {
    throw new ModuleError(
      'NOT_FOUND',
      'No school accounts are connected. Configure SchoolFox or WiBi credentials in Memore.',
    );
  }
  if (!rawSel) return active;
  const low = rawSel.toLowerCase();
  let matched = matchPlatformsBySelector(state, active, low);
  if (matched.length === 0) {
    const unprobed = PLATFORMS.filter((p) => !active.includes(p));
    if (unprobed.length > 0) {
      const newlyActive = await probePlatforms(ctx, state, unprobed);
      active = [...active, ...newlyActive];
      matched = matchPlatformsBySelector(state, active, low);
    }
  }
  if (matched.length > 0) return matched;
  throw new ModuleError('NOT_FOUND', `No connected school account matched "${rawSel}".`);
}

function accountWarning(platform: Platform, acc: AccountState, err: unknown) {
  return {
    accountId: platform,
    accountLabel: accountLabelFor(platform, acc.pupils),
    platform,
    code: err instanceof ModuleError ? err.code : 'UNAVAILABLE',
    message: err instanceof Error ? err.message : 'School request failed.',
  };
}

// ---- Message field extractors & interactive confirmation guards ----

function messageSender(raw: Record<string, unknown>): string {
  return String(raw.senderName || raw.creatorName || raw.createdByName || raw.authorName || '').trim();
}

function messageDate(raw: Record<string, unknown>): string {
  return String(raw.updatedAt || raw.createdAt || raw.date || '').trim();
}

function messagePlainText(raw: Record<string, unknown>): string {
  const html = raw.content ?? raw.text ?? raw.body ?? '';
  return htmlToText(typeof html === 'string' ? html : '');
}

function messageSubject(raw: Record<string, unknown>, plain: string): string {
  for (const key of ['title', 'subject', 'header'] as const) {
    if (typeof raw[key] === 'string' && raw[key].trim()) {
      return clipText(raw[key].trim(), 140);
    }
  }
  const firstLine = (plain || '').split(/\r?\n/)[0]?.trim() || '';
  if (firstLine) return clipText(firstLine, 90);
  return typeof raw.messageType === 'string' && raw.messageType ? raw.messageType : 'Message';
}

function messageIsRead(raw: Record<string, unknown>): boolean {
  if (typeof raw.isRead === 'boolean') return raw.isRead;
  if (typeof raw.read === 'boolean') return raw.read;
  if (typeof raw.isSigned === 'boolean') return raw.isSigned;
  return false;
}

function recipientRowIsConfirmed(obj: unknown): boolean {
  if (!obj || typeof obj !== 'object') return false;
  const rec = obj as Record<string, unknown>;
  const hasSigner = typeof rec.signedByUserId === 'string' && rec.signedByUserId.trim().length > 0;
  const hasDate = typeof rec.signingDate === 'string' && rec.signingDate.trim().length > 0;
  return hasSigner || hasDate;
}

function messageIsConfirmed(raw: Record<string, unknown>): boolean {
  if (typeof raw.isSigned === 'boolean') return raw.isSigned;
  if (Array.isArray(raw.info) && raw.info[0] && typeof raw.info[0] === 'object') {
    return recipientRowIsConfirmed(raw.info[0]);
  }
  return false;
}

function messageSupportsConfirmation(raw: Record<string, unknown>): boolean {
  if (typeof raw.isSigned === 'boolean' || typeof raw.signatureRequired === 'boolean') {
    return true;
  }
  if (Array.isArray(raw.info) && raw.info[0] && typeof raw.info[0] === 'object') {
    const first = raw.info[0] as Record<string, unknown>;
    if ('signedByUserId' in first || 'signingDate' in first) return true;
  }
  return false;
}

function messageNeedsConfirmation(raw: Record<string, unknown>): boolean {
  if (raw.isOwned === true || raw.isArchived === true || raw.deleted === true) return false;
  if (!messageSupportsConfirmation(raw)) return false;
  return !messageIsConfirmed(raw);
}

/**
 * Safety guard (owner's 2026-12-03 decision):
 * Refuses polls, surveys, event RSVPs, forms, or messages requiring choices or text replies.
 */
export function interactiveConfirmationBlocker(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const msgType = typeof rec.messageType === 'string' ? rec.messageType.trim().toLowerCase() : '';
  if (msgType === 'survey') {
    return 'This school message is a poll/survey that requires choosing options or answering questions. Please respond in the SchoolFox/WiBi app.';
  }
  if (msgType === 'event' && (rec.arePupilsInvited === true || rec.areParentsInvited === true)) {
    return 'This school event asks for attendance choices (RSVP). Please respond in the SchoolFox/WiBi app.';
  }
  for (const key of [
    'surveyOptions',
    'messageSurveyOptions',
    'surveyQuestions',
    'options',
    'questions',
    'choices',
    'consentOptions',
  ] as const) {
    if (Array.isArray(rec[key]) && rec[key].length > 0) {
      return 'This school message requires choosing an option or answering a form. Please complete it in the SchoolFox/WiBi app.';
    }
  }
  const choiceOrTextMsg =
    'This school message requires choosing an option or entering text. Please complete it in the SchoolFox/WiBi app.';
  if (typeof rec.answersType === 'string') {
    const at = rec.answersType.toLowerCase();
    if (at === 'giveoptions' || at === 'text') return choiceOrTextMsg;
  }
  for (const key of ['requiresChoice', 'requiresText', 'requiresResponse', 'textRequired'] as const) {
    if (rec[key] === true) return choiceOrTextMsg;
  }
  if (rec.messageProperties !== undefined && rec.messageProperties !== null) {
    let parsed: unknown = null;
    if (typeof rec.messageProperties === 'object') {
      parsed = rec.messageProperties;
    } else if (typeof rec.messageProperties === 'string') {
      try {
        parsed = JSON.parse(rec.messageProperties);
      } catch {
        parsed = null;
      }
    }
    if (parsed && typeof parsed === 'object' && interactiveConfirmationBlocker(parsed)) {
      return choiceOrTextMsg;
    }
  }
  return null;
}

function messageHasAttachments(raw: Record<string, unknown>): boolean | undefined {
  let sawIndicator = false;
  for (const [k, v] of Object.entries(raw)) {
    if (v === null || v === undefined) continue;
    const kl = k.toLowerCase();
    if (kl === 'hasattachments' || kl === 'hasfiles' || kl === 'hasattachment' || kl === 'hasfile') {
      if (typeof v === 'boolean') {
        if (v) return true;
        sawIndicator = true;
      }
    } else if (
      kl === 'numberofattachments' ||
      kl === 'attachmentscount' ||
      kl === 'attachmentcount' ||
      kl === 'filescount' ||
      kl === 'filecount' ||
      kl === 'numberoffiles'
    ) {
      if (typeof v === 'number') {
        if (v > 0) return true;
        sawIndicator = true;
      }
    } else if (
      kl === 'attachments' ||
      kl === 'files' ||
      kl === 'filenames' ||
      kl === 'fileids' ||
      kl === 'attachedfiles'
    ) {
      if (Array.isArray(v)) {
        if (v.length > 0) return true;
        sawIndicator = true;
      } else if (typeof v === 'string') {
        const t = v.trim();
        if (!t || t === '[]') {
          sawIndicator = true;
        } else {
          try {
            const parsed = JSON.parse(t) as unknown;
            if (Array.isArray(parsed)) {
              if (parsed.length > 0) return true;
              sawIndicator = true;
            } else {
              return true;
            }
          } catch {
            return true;
          }
        }
      }
    } else if (kl === 'extendedparams') {
      let ext: unknown = null;
      if (typeof v === 'object') ext = v;
      else if (typeof v === 'string') {
        try {
          ext = JSON.parse(v);
        } catch {
          ext = null;
        }
      }
      if (ext && typeof ext === 'object') {
        const arr = (ext as Record<string, unknown>).attachments ?? (ext as Record<string, unknown>).files;
        if (Array.isArray(arr) && arr.length > 0) return true;
      }
    }
  }
  return sawIndicator ? false : undefined;
}

function resolveClassName(acc: AccountState, detail: Record<string, unknown>): string {
  if (typeof detail.schoolClassName === 'string' && detail.schoolClassName.trim()) {
    return detail.schoolClassName.trim();
  }
  const cid = typeof detail.schoolClassId === 'string' ? detail.schoolClassId : '';
  if (cid) {
    const found = acc.pupils.find((p) => p.classId === cid);
    if (found) return found.className;
  }
  return '';
}

// ---- Confirmation helpers ----

async function resolveMessagePupilId(
  ctx: SchoolCtx,
  state: SchoolState,
  platform: Platform,
  detail: Record<string, unknown>,
): Promise<string | null> {
  const direct =
    (typeof detail.pupilId === 'string' && detail.pupilId.trim()) ||
    (typeof detail.PupilId === 'string' && detail.PupilId.trim()) ||
    '';
  if (direct) return direct;
  const pupils = await fetchInventory(ctx, state, platform, false);
  const classId = typeof detail.schoolClassId === 'string' ? detail.schoolClassId.trim() : '';
  if (classId) {
    const matchingIds = [
      ...new Set(pupils.filter((p) => p.classId === classId).map((p) => p.pupilId).filter(Boolean)),
    ];
    if (matchingIds.length === 1) return matchingIds[0]!;
  }
  const uniqueIds = [...new Set(pupils.map((p) => p.pupilId).filter(Boolean))];
  if (uniqueIds.length === 1) return uniqueIds[0]!;
  return null;
}

async function fetchRecipientRecord(
  ctx: SchoolCtx,
  state: SchoolState,
  platform: Platform,
  messageId: string,
  pupilId: string | null,
  detail: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (Array.isArray(detail.info)) {
    const matching = detail.info.filter((o): o is Record<string, unknown> => {
      if (!o || typeof o !== 'object' || Array.isArray(o)) return false;
      const rec = o as Record<string, unknown>;
      if (typeof rec.id !== 'string' || !rec.id.trim()) return false;
      if (pupilId && typeof rec.pupilId === 'string' && rec.pupilId !== pupilId) return false;
      return true;
    });
    if (matching.length === 1) return matching[0]!;
  }
  validateSchoolId(messageId, 'messageId');
  let filter: string;
  let top: number;
  if (pupilId) {
    validateSchoolId(pupilId, 'pupilId');
    filter = `(MessageId eq '${messageId}' and PupilId eq '${pupilId}')`;
    top = 1;
  } else {
    filter = `MessageId eq '${messageId}'`;
    top = 5;
  }
  const raw = await withAccountRetry(ctx, state, platform, (tok) =>
    apiJson(ctx, {
      op: 'message_related_pupils',
      method: 'GET',
      path: 'tables/MessageRelatedPupils',
      query: odataQuery(filter, 'PupilName asc', top, 0, false),
      token: tok,
    }),
  );
  const page = parsePage(raw, 'message_related_pupils');
  if (page.results.length === 0) {
    throw new ModuleError('NOT_FOUND', 'No recipient record found for this school message.');
  }
  if (page.results.length > 1) {
    throw new ModuleError(
      'INVALID_INPUT',
      'Multiple child recipient records matched this message; specify account.',
    );
  }
  return page.results[0]!;
}

async function resolveAccountUserId(
  ctx: SchoolCtx,
  state: SchoolState,
  platform: Platform,
  recipientObj: Record<string, unknown>,
): Promise<string> {
  const acc = state.accounts[platform];
  if (typeof acc.userId === 'string' && acc.userId.trim()) return acc.userId.trim();
  if (acc.token) {
    const fromJwt = extractUserIdFromJwt(acc.token);
    if (fromJwt) {
      acc.userId = fromJwt;
      await saveStateSafe(ctx, state);
      return fromJwt;
    }
  }
  try {
    const tok = await ensureToken(ctx, state, platform);
    const renewed = await renewSessionToken(ctx, tok);
    acc.token = renewed.token;
    if (renewed.userId) {
      acc.userId = renewed.userId;
      await saveStateSafe(ctx, state);
      return renewed.userId;
    }
    await saveStateSafe(ctx, state);
  } catch {
    // Fall through to recipientObj.userId check.
  }
  if (typeof recipientObj.userId === 'string') {
    const uid = recipientObj.userId.trim();
    if (uid && /^[A-Za-z0-9_-]{1,128}$/.test(uid)) return uid;
  }
  throw new ModuleError(
    'UNAUTHORIZED',
    'Could not determine your SchoolFox/WiBi user ID for confirmation. Reconnect this account in Memore.',
  );
}

type ConfirmOutcome =
  | { readonly kind: 'not_confirmable'; readonly reason: string }
  | { readonly kind: 'needs_parent_action'; readonly reason: string }
  | {
      readonly kind: 'confirmed';
      readonly recipientId: string | null;
      readonly supportsConfirmation: boolean;
      readonly alreadyConfirmed: boolean;
      readonly signingDate: string | null;
    };

async function confirmLoadedMessage(
  ctx: SchoolCtx,
  state: SchoolState,
  platform: Platform,
  messageId: string,
  detail: Record<string, unknown>,
): Promise<ConfirmOutcome> {
  if (detail.isOwned === true) {
    return { kind: 'not_confirmable', reason: 'Cannot confirm a school message that you sent yourself.' };
  }
  if (detail.isArchived === true || detail.deleted === true) {
    return { kind: 'not_confirmable', reason: 'Archived or deleted school messages cannot be confirmed.' };
  }
  const detailBlocker = interactiveConfirmationBlocker(detail);
  if (detailBlocker) {
    return { kind: 'needs_parent_action', reason: detailBlocker };
  }

  const supportsConfirmation = messageSupportsConfirmation(detail);
  if (supportsConfirmation && messageIsConfirmed(detail)) {
    return {
      kind: 'confirmed',
      recipientId: null,
      supportsConfirmation: true,
      alreadyConfirmed: true,
      signingDate: null,
    };
  }
  if (!supportsConfirmation && messageIsRead(detail)) {
    return {
      kind: 'confirmed',
      recipientId: null,
      supportsConfirmation: false,
      alreadyConfirmed: true,
      signingDate: null,
    };
  }

  const pupilId = await resolveMessagePupilId(ctx, state, platform, detail);
  const recipient = await fetchRecipientRecord(ctx, state, platform, messageId, pupilId, detail);

  const recBlocker = interactiveConfirmationBlocker(recipient);
  if (recBlocker) {
    return { kind: 'needs_parent_action', reason: recBlocker };
  }

  const recipientId = validateSchoolId(recipient.id, 'recipientId');
  if (typeof recipient.messageId === 'string' && recipient.messageId !== messageId) {
    throw new ModuleError('UNAVAILABLE', 'School recipient record did not match the requested message.');
  }
  if (pupilId && typeof recipient.pupilId === 'string' && recipient.pupilId !== pupilId) {
    throw new ModuleError('UNAVAILABLE', 'School recipient record did not match the message pupil.');
  }

  if (supportsConfirmation && recipientRowIsConfirmed(recipient)) {
    return {
      kind: 'confirmed',
      recipientId,
      supportsConfirmation: true,
      alreadyConfirmed: true,
      signingDate: null,
    };
  }
  if (!supportsConfirmation && recipient.isRead === true) {
    return {
      kind: 'confirmed',
      recipientId,
      supportsConfirmation: false,
      alreadyConfirmed: true,
      signingDate: null,
    };
  }

  const patchBody: Record<string, unknown> = { ...recipient, isRead: true };
  let signingDate: string | null = null;
  if (supportsConfirmation) {
    const userId = await resolveAccountUserId(ctx, state, platform, recipient);
    signingDate = new Date().toISOString();
    patchBody.signedByUserId = userId;
    patchBody.signingDate = signingDate;
  }

  const patched = await withAccountRetry(ctx, state, platform, (tok) =>
    apiJson(ctx, {
      op: 'confirm',
      method: 'PATCH',
      path: `tables/MessageRelatedPupils/${recipientId}`,
      token: tok,
      json: patchBody,
    }),
  );
  if (
    patched &&
    typeof patched === 'object' &&
    typeof (patched as Record<string, unknown>).id === 'string' &&
    (patched as Record<string, unknown>).id !== recipientId
  ) {
    throw new ModuleError('UNAVAILABLE', 'School platform returned mismatched recipient ID on confirmation.');
  }

  return {
    kind: 'confirmed',
    recipientId,
    supportsConfirmation,
    alreadyConfirmed: false,
    signingDate,
  };
}

async function fetchMessageDetail(
  ctx: SchoolCtx,
  state: SchoolState,
  platform: Platform,
  messageId: string,
): Promise<Record<string, unknown>> {
  const data = await withAccountRetry(ctx, state, platform, (tok) =>
    apiJson(ctx, {
      op: 'message_detail',
      method: 'GET',
      path: `tables/Messages/${messageId}`,
      token: tok,
    }),
  );
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new ModuleError('UNAVAILABLE', 'Unexpected message detail response from school platform.');
  }
  return data as Record<string, unknown>;
}

async function fetchAttachmentsBestEffort(
  ctx: SchoolCtx,
  state: SchoolState,
  platform: Platform,
  messageId: string,
): Promise<Array<{ readonly name: string; readonly size: number }>> {
  try {
    const raw = await withAccountRetry(ctx, state, platform, (tok) =>
      apiJson(ctx, {
        op: 'attachments',
        method: 'GET',
        path: `api/Files/Messages/${messageId}`,
        token: tok,
      }),
    );
    return parseAttachmentList(raw);
  } catch {
    return [];
  }
}

// ---- Actions & Hooks & Watch Job ----

export async function runVerify(ctx: SchoolCtx): Promise<void> {
  const state = await loadState(ctx);
  const connected: Platform[] = [];
  const errors: string[] = [];

  for (const p of PLATFORMS) {
    const acc = state.accounts[p];
    try {
      const logged = await loginPlatform(ctx, p);
      if (!logged.configured) {
        acc.configured = false;
        acc.status = 'unconfigured';
        acc.token = null;
        acc.pupils = [];
        acc.lastError = null;
      } else {
        acc.configured = true;
        acc.token = logged.token;
        if (logged.userId) acc.userId = logged.userId;
        const rawInv = await apiJson(ctx, {
          op: 'inventory',
          method: 'GET',
          path: 'api/Common/Inventory',
          token: logged.token,
        });
        acc.pupils = parseInventoryPupils(rawInv, p);
        acc.pupilsAt = Date.now();
        acc.status = 'connected';
        acc.lastCheckedAt = nowIso();
        acc.lastError = null;
        connected.push(p);
      }
    } catch (err) {
      acc.configured = true;
      acc.status = 'error';
      acc.lastCheckedAt = nowIso();
      acc.lastError = err instanceof Error ? err.message : String(err);
      errors.push(`${p}: ${acc.lastError}`);
    }
  }

  await saveStateSafe(ctx, state);

  if (errors.length > 0) {
    throw new ModuleError('UNAUTHORIZED', errors.join('; '));
  }
  if (connected.length === 0) {
    throw new ModuleError(
      'INVALID_INPUT',
      'Configure at least one account in Memore: SchoolFox and/or WiBi (username + password, optional TOTP).',
    );
  }
}

export async function actionAccounts(ctx: SchoolCtx) {
  const state = await loadState(ctx);
  const active: Platform[] = [];
  for (const p of PLATFORMS) {
    const acc = state.accounts[p];
    try {
      await fetchInventory(ctx, state, p, false);
      active.push(p);
    } catch (err) {
      if (err instanceof ModuleError && err.code === 'NOT_FOUND') {
        acc.configured = false;
        acc.status = 'unconfigured';
        acc.token = null;
        acc.pupils = [];
      } else {
        acc.configured = true;
        acc.lastError = err instanceof Error ? err.message : String(err);
        acc.status = 'error';
        active.push(p);
      }
    }
  }
  const accounts = active.map((p) => {
    const acc = state.accounts[p];
    return {
      id: p,
      label: accountLabelFor(p, acc.pupils),
      platform: p,
      status: acc.status,
      lastCheckedAt: acc.lastCheckedAt,
      lastError: acc.lastError,
      pupils: acc.pupils,
    };
  });
  await saveStateSafe(ctx, state);
  return { accounts };
}

export async function actionMessages(
  ctx: SchoolCtx,
  args: {
    readonly account?: string;
    readonly since?: string;
    readonly unread?: boolean;
    readonly query?: string;
    readonly limit?: number;
  },
) {
  const state = await loadState(ctx);
  const explicitAccount = typeof args.account === 'string' && args.account.trim().length > 0;
  const platforms = await selectAccounts(ctx, state, args.account);
  const limit = parseLimit(args.limit);
  const sinceMs = parseSinceMs(args.since);
  const unreadOnly = args.unread === true;
  const queryObj = parseQueryTokens(args.query);
  const fetchTop = sinceMs !== null || unreadOnly || queryObj ? Math.max(50, Math.min(limit, MAX_LIMIT)) : limit;

  const items: Array<{ readonly sortKey: string; readonly item: Record<string, unknown> }> = [];
  const warnings: Array<ReturnType<typeof accountWarning>> = [];
  const seenKeys = new Set<string>();
  let upstreamTruncated = false;

  for (const p of platforms) {
    const acc = state.accounts[p];
    let pupils: PupilRecord[];
    try {
      pupils = await fetchInventory(ctx, state, p, false);
    } catch (err) {
      if (explicitAccount) throw err;
      warnings.push(accountWarning(p, acc, err));
      continue;
    }

    const accountLabel = accountLabelFor(p, pupils);
    for (const pupil of pupils) {
      let page: { readonly results: Record<string, unknown>[]; readonly count: number };
      try {
        validateSchoolId(pupil.classId, 'classId');
        validateSchoolId(pupil.pupilId, 'pupilId');
        const filter = `Deleted eq false and SchoolClassId eq '${pupil.classId}' and PupilId eq '${pupil.pupilId}'`;
        const raw = await withAccountRetry(ctx, state, p, (tok) =>
          apiJson(ctx, {
            op: 'messages',
            method: 'GET',
            path: 'tables/Messages',
            query: odataQuery(filter, 'UpdatedAt desc', fetchTop, 0, true),
            token: tok,
          }),
        );
        page = parsePage(raw, 'messages');
      } catch (err) {
        if (explicitAccount) throw err;
        warnings.push(accountWarning(p, acc, err));
        continue;
      }

      const pageHasMore = page.count > page.results.length;
      let reachedSinceFloor = false;

      for (const raw of page.results) {
        const msgId = typeof raw.id === 'string' && raw.id ? raw.id : '';
        if (!msgId) continue;
        const dedupeKey = `${p}:${msgId}`;
        if (seenKeys.has(dedupeKey)) continue;
        seenKeys.add(dedupeKey);

        const dateStr = messageDate(raw);
        if (sinceMs !== null && dateStr) {
          const msgMs = Date.parse(dateStr);
          if (!Number.isNaN(msgMs) && msgMs < sinceMs) {
            reachedSinceFloor = true;
            continue;
          }
        }

        const read = messageIsRead(raw);
        const confirmed = messageIsConfirmed(raw);
        const needsConfirmation = messageNeedsConfirmation(raw);
        if (unreadOnly && read && !needsConfirmation) continue;

        const sender = messageSender(raw);
        const plain = messagePlainText(raw);
        const subject = messageSubject(raw, plain);
        if (
          queryObj &&
          !matchesQuery(queryObj, [
            subject,
            sender,
            pupil.className,
            pupil.schoolName,
            pupil.pupilName,
            accountLabel,
            plain,
          ])
        ) {
          continue;
        }

        const hasAtt = messageHasAttachments(raw);
        const item: Record<string, unknown> = {
          accountId: p,
          accountLabel,
          platform: p,
          messageId: msgId,
          sender,
          className: pupil.className,
          schoolName: pupil.schoolName,
          date: dateStr,
          messageType: typeof raw.messageType === 'string' && raw.messageType ? raw.messageType : 'Message',
          subject,
          snippet: buildSnippet(plain, queryObj, SNIPPET_CHARS),
          read,
          needsConfirmation,
          confirmed,
          ...(hasAtt !== undefined ? { hasAttachments: hasAtt } : {}),
        };
        items.push({ sortKey: dateStr, item });
      }

      if (pageHasMore && !reachedSinceFloor) upstreamTruncated = true;
    }
  }

  items.sort((a, b) => (b.sortKey > a.sortKey ? 1 : b.sortKey < a.sortKey ? -1 : 0));
  let truncated = items.length > limit || upstreamTruncated;
  const messages: Record<string, unknown>[] = [];
  let approxBytes = 128;
  for (const entry of items.slice(0, limit)) {
    const serializedBytes = utf8ByteLen(JSON.stringify(entry.item)) + 2;
    if (messages.length > 0 && approxBytes + serializedBytes > MAX_OUTPUT_BYTES) {
      truncated = true;
      break;
    }
    messages.push(entry.item);
    approxBytes += serializedBytes;
  }

  return {
    messages,
    truncated,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

export async function actionRead(
  ctx: SchoolCtx,
  args: { readonly account?: string; readonly messageId: string },
) {
  const state = await loadState(ctx);
  const messageId = validateSchoolId(args.messageId, 'messageId');
  const platforms = await selectAccounts(ctx, state, args.account);

  let lastErr: unknown = null;
  for (const p of platforms) {
    let detail: Record<string, unknown>;
    try {
      detail = await fetchMessageDetail(ctx, state, p, messageId);
    } catch (err) {
      if (err instanceof ModuleError && (err.code === 'NOT_FOUND' || err.code === 'FORBIDDEN')) {
        lastErr = err;
        continue;
      }
      throw err;
    }

    const attachments = await fetchAttachmentsBestEffort(ctx, state, p, messageId);
    const plain = messagePlainText(detail);
    const chars = Array.from(plain);
    const truncated = chars.length > MAX_BODY_CHARS || utf8ByteLen(plain) > MAX_BODY_BYTES;
    const body = truncated ? clipText(plain, MAX_BODY_CHARS, MAX_BODY_BYTES) : plain;
    const acc = state.accounts[p];

    const out: Record<string, unknown> = {
      accountId: p,
      accountLabel: accountLabelFor(p, acc.pupils),
      platform: p,
      messageId,
      sender: messageSender(detail),
      className: resolveClassName(acc, detail),
      date: messageDate(detail),
      messageType: typeof detail.messageType === 'string' && detail.messageType ? detail.messageType : 'Message',
      subject: messageSubject(detail, plain),
      body,
      truncated,
      read: messageIsRead(detail),
      needsConfirmation: messageNeedsConfirmation(detail),
      confirmed: messageIsConfirmed(detail),
      attachments,
      ...(typeof detail.eventDate === 'string' ? { eventDate: detail.eventDate } : {}),
      ...(typeof detail.dueDate === 'string' ? { dueDate: detail.dueDate } : {}),
    };

    // Owner's 2026-12-03 decision: reading a message in full auto-confirms plain read receipts
    // (never answers polls, forms, RSVPs, or text replies; confirm errors never discard the body).
    try {
      const conf = await confirmLoadedMessage(ctx, state, p, messageId, detail);
      if (conf.kind === 'needs_parent_action') {
        out.needsParentAction = conf.reason;
      } else if (conf.kind === 'confirmed') {
        out.read = true;
        out.confirmed = conf.supportsConfirmation;
        if (conf.supportsConfirmation) out.needsConfirmation = false;
      }
    } catch (err) {
      out.confirmError = err instanceof Error ? err.message : String(err);
    }

    return out;
  }

  throw lastErr ?? new ModuleError('NOT_FOUND', 'School message not found.');
}

export async function actionConfirm(
  ctx: SchoolCtx,
  args: { readonly account?: string; readonly messageId: string },
) {
  const state = await loadState(ctx);
  const messageId = validateSchoolId(args.messageId, 'messageId');
  const platforms = await selectAccounts(ctx, state, args.account);

  let lastErr: unknown = null;
  for (const p of platforms) {
    let detail: Record<string, unknown>;
    try {
      detail = await fetchMessageDetail(ctx, state, p, messageId);
    } catch (err) {
      if (err instanceof ModuleError && (err.code === 'NOT_FOUND' || err.code === 'FORBIDDEN')) {
        lastErr = err;
        continue;
      }
      throw err;
    }

    const acc = state.accounts[p];
    const conf = await confirmLoadedMessage(ctx, state, p, messageId, detail);
    if (conf.kind === 'not_confirmable') {
      throw new ModuleError('INVALID_INPUT', conf.reason);
    }
    if (conf.kind === 'needs_parent_action') {
      throw new ModuleError('UNSUPPORTED', conf.reason);
    }
    return {
      accountId: p,
      accountLabel: accountLabelFor(p, acc.pupils),
      platform: p,
      messageId,
      confirmed: conf.supportsConfirmation,
      alreadyConfirmed: conf.alreadyConfirmed,
      read: true,
      ...(conf.recipientId ? { recipientId: conf.recipientId } : {}),
      ...(conf.signingDate ? { signingDate: conf.signingDate } : {}),
    };
  }

  throw lastErr ?? new ModuleError('NOT_FOUND', 'School message not found.');
}

export async function actionAttachment(
  ctx: SchoolCtx,
  args: { readonly account?: string; readonly messageId: string; readonly attachmentName: string },
) {
  const state = await loadState(ctx);
  const messageId = validateSchoolId(args.messageId, 'messageId');
  const attachmentName = validateAttachmentName(args.attachmentName);
  const platforms = await selectAccounts(ctx, state, args.account);

  let lastErr: unknown = null;
  for (const p of platforms) {
    let list: Array<{ readonly name: string; readonly size: number }>;
    try {
      const raw = await withAccountRetry(ctx, state, p, (tok) =>
        apiJson(ctx, {
          op: 'attachments',
          method: 'GET',
          path: `api/Files/Messages/${messageId}`,
          token: tok,
        }),
      );
      list = parseAttachmentList(raw);
    } catch (err) {
      if (err instanceof ModuleError && (err.code === 'NOT_FOUND' || err.code === 'FORBIDDEN')) {
        lastErr = err;
        continue;
      }
      throw err;
    }

    const found = list.find((a) => a.name === attachmentName);
    if (!found) {
      lastErr = new ModuleError(
        'NOT_FOUND',
        `Attachment "${attachmentName}" was not found on message ${messageId}.`,
      );
      continue;
    }
    if (found.size > MAX_ATTACHMENT_BYTES) {
      throw new ModuleError('PAYLOAD_TOO_LARGE', 'Attachment exceeds the 20 MiB download limit.');
    }

    const downloaded = await withAccountRetry(ctx, state, p, async (tok) => {
      const url = buildApiUrl(ctx.apiHost, `api/Files/Messages/${messageId}`, {
        fileName: attachmentName,
      });
      const r = await fetch(url, {
        method: 'GET',
        headers: {
          'zumo-api-version': ZUMO_API_VERSION,
          'x-zumo-auth': tok,
        },
      });
      if (r.status < 200 || r.status >= 300) {
        throw mapHttpError(r.status, 'attachment_download');
      }
      const buf = new Uint8Array(await r.arrayBuffer());
      if (buf.byteLength === 0) {
        throw new ModuleError('UNAVAILABLE', 'School platform returned an empty attachment.');
      }
      if (buf.byteLength > MAX_ATTACHMENT_BYTES) {
        throw new ModuleError('PAYLOAD_TOO_LARGE', 'Attachment exceeds the 20 MiB download limit.');
      }
      const ct = (r.headers.get('content-type') || 'application/octet-stream').split(';')[0]!.trim();
      return { bytes: buf, type: ct || 'application/octet-stream' };
    });

    return {
      accountId: p,
      messageId,
      file: {
        name: attachmentName,
        type: downloaded.type,
        bytes: downloaded.bytes,
      },
    };
  }

  throw lastErr ?? new ModuleError('NOT_FOUND', 'Attachment not found.');
}

export async function actionConversations(
  ctx: SchoolCtx,
  args: { readonly account?: string; readonly conversationId?: string; readonly limit?: number },
) {
  const state = await loadState(ctx);
  const explicitAccount = typeof args.account === 'string' && args.account.trim().length > 0;
  const platforms = await selectAccounts(ctx, state, args.account);
  const limit = parseLimit(args.limit);

  const convIdRaw = typeof args.conversationId === 'string' ? args.conversationId.trim() : '';
  if (convIdRaw) {
    const convId = validateSchoolId(convIdRaw, 'conversationId');
    let lastErr: unknown = null;
    for (const p of platforms) {
      let page: { readonly results: Record<string, unknown>[]; readonly count: number };
      try {
        const raw = await withAccountRetry(ctx, state, p, (tok) =>
          apiJson(ctx, {
            op: 'conversation_messages',
            method: 'GET',
            path: 'tables/ConversationMessages',
            query: odataQuery(`ConversationId eq '${convId}'`, null, limit, 0, true),
            token: tok,
          }),
        );
        page = parsePage(raw, 'conversation_messages');
      } catch (err) {
        if (err instanceof ModuleError && (err.code === 'NOT_FOUND' || err.code === 'FORBIDDEN')) {
          lastErr = err;
          continue;
        }
        throw err;
      }

      const acc = state.accounts[p];
      const messages = page.results.slice(0, limit).map((m) => {
        const plain = htmlToText(
          typeof m.content === 'string' ? m.content : typeof m.text === 'string' ? m.text : '',
        );
        const truncated = Array.from(plain).length > MAX_CHAT_MSG_CHARS;
        return {
          id: typeof m.id === 'string' ? m.id : '',
          sender: messageSender(m),
          date: messageDate(m),
          messageType: typeof m.messageType === 'string' && m.messageType ? m.messageType : 'Text',
          content: truncated ? clipText(plain, MAX_CHAT_MSG_CHARS) : plain,
          truncated,
        };
      });
      return {
        accountId: p,
        accountLabel: accountLabelFor(p, acc.pupils),
        platform: p,
        conversationId: convId,
        messages,
        count: page.count,
      };
    }
    throw lastErr ?? new ModuleError('NOT_FOUND', 'Conversation not found.');
  }

  const all: Array<{ readonly sortKey: string; readonly item: Record<string, unknown> }> = [];
  const warnings: Array<ReturnType<typeof accountWarning>> = [];
  for (const p of platforms) {
    const acc = state.accounts[p];
    let orgs: Array<{ readonly id: string; readonly name: string }> = [];
    try {
      const rawOrgs = await withAccountRetry(ctx, state, p, (tok) =>
        apiJson(ctx, {
          op: 'chat_orgs',
          method: 'GET',
          path: 'api/OrganizationsForConversations',
          query: { applicationType: applicationType(p) },
          token: tok,
        }),
      );
      orgs = parseChatOrganizations(rawOrgs);
    } catch (err) {
      if (!(err instanceof ModuleError && err.code === 'NOT_FOUND')) {
        if (explicitAccount) throw err;
        warnings.push(accountWarning(p, acc, err));
        continue;
      }
    }

    if (orgs.length === 0) {
      try {
        const pupils = await fetchInventory(ctx, state, p, false);
        const seen = new Set<string>();
        for (const pup of pupils) {
          if (pup.schoolId && !seen.has(pup.schoolId)) {
            seen.add(pup.schoolId);
            orgs.push({ id: pup.schoolId, name: pup.schoolName });
          }
        }
      } catch {
        // Ignore fallback failure.
      }
    }

    const accountLabel = accountLabelFor(p, acc.pupils);
    for (const org of orgs) {
      let page: { readonly results: Record<string, unknown>[]; readonly count: number };
      try {
        validateSchoolId(org.id, 'schoolId');
        const raw = await withAccountRetry(ctx, state, p, (tok) =>
          apiJson(ctx, {
            op: 'conversations',
            method: 'GET',
            path: 'tables/Conversations',
            query: odataQuery(`Deleted eq false and OrganizationId eq '${org.id}'`, null, limit, 0, true),
            token: tok,
          }),
        );
        page = parsePage(raw, 'conversations');
      } catch (err) {
        if (explicitAccount) throw err;
        warnings.push(accountWarning(p, acc, err));
        continue;
      }

      for (const c of page.results) {
        const cid = typeof c.id === 'string' && c.id ? c.id : '';
        if (!cid) continue;
        const updatedAt = String(c.lastMessageAt || c.updatedAt || c.createdAt || '');
        all.push({
          sortKey: updatedAt,
          item: {
            accountId: p,
            accountLabel,
            platform: p,
            conversationId: cid,
            schoolId: org.id,
            schoolName: org.name,
            topic: String(c.topic || c.title || ''),
            updatedAt,
            unreadCount:
              typeof c.unreadCount === 'number'
                ? c.unreadCount
                : typeof c.unreadMessagesCount === 'number'
                  ? c.unreadMessagesCount
                  : 0,
            isClosed: c.isClosed === true,
          },
        });
      }
    }
  }

  all.sort((a, b) => (b.sortKey > a.sortKey ? 1 : b.sortKey < a.sortKey ? -1 : 0));
  return {
    conversations: all.slice(0, limit).map((e) => e.item),
    count: all.length,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

export async function runWatchJob(ctx: SchoolCtx): Promise<{ readonly again: true } | undefined> {
  const state = await loadState(ctx);
  const platforms = await ensureAccountsDiscovered(ctx, state);
  const seenSet = new Set(state.watch.seen);
  const nextSeen = [...state.watch.seen];
  const discovered: Array<{ readonly opaqueId: string; readonly sortKey: string }> = [];
  let checkedAny = false;
  let lastErr: unknown = null;

  for (const p of platforms) {
    let pupils: PupilRecord[];
    try {
      pupils = await fetchInventory(ctx, state, p, false, WATCH_INVENTORY_TTL_MS);
    } catch (err) {
      lastErr = err;
      continue;
    }
    for (const pupil of pupils) {
      try {
        validateSchoolId(pupil.classId, 'classId');
        validateSchoolId(pupil.pupilId, 'pupilId');
        const filter = `Deleted eq false and SchoolClassId eq '${pupil.classId}' and PupilId eq '${pupil.pupilId}'`;
        const raw = await withAccountRetry(ctx, state, p, (tok) =>
          apiJson(ctx, {
            op: 'messages',
            method: 'GET',
            path: 'tables/Messages',
            query: odataQuery(filter, 'UpdatedAt desc', 10, 0, true),
            token: tok,
          }),
        );
        const page = parsePage(raw, 'messages');
        checkedAny = true;
        for (const msg of page.results) {
          const msgId = typeof msg.id === 'string' && msg.id ? msg.id : '';
          if (!msgId || !/^[A-Za-z0-9_-]{1,50}$/.test(msgId)) continue;
          const isRead = messageIsRead(msg);
          const needsConf = messageNeedsConfirmation(msg);
          if (!isRead || needsConf) {
            const opaqueId = `${p}:${msgId}`;
            if (!ITEM_NOTIFY_ID_RE.test(opaqueId)) continue;
            if (!seenSet.has(opaqueId)) {
              seenSet.add(opaqueId);
              discovered.push({ opaqueId, sortKey: messageDate(msg) });
            }
          }
        }
      } catch (err) {
        lastErr = err;
      }
    }
  }

  if (!checkedAny) {
    throw lastErr ?? new ModuleError('UNAVAILABLE', 'No connected school accounts could be polled.');
  }

  discovered.sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));

  // Silent baseline on first watch run: record existing unread/unconfirmed IDs without notifying.
  if (!state.watch.baselined) {
    for (const d of discovered) nextSeen.push(d.opaqueId);
    state.watch.baselined = true;
    state.watch.seen =
      nextSeen.length > MAX_SEEN_WATCH_IDS ? nextSeen.slice(nextSeen.length - MAX_SEEN_WATCH_IDS) : nextSeen;
    await ctx.state.set(state);
    return undefined;
  }

  const batch = discovered.slice(0, MAX_NOTIFY_PER_CALL);
  for (const d of batch) {
    if (ctx.notify) await ctx.notify(d.opaqueId);
    nextSeen.push(d.opaqueId);
  }
  state.watch.seen =
    nextSeen.length > MAX_SEEN_WATCH_IDS ? nextSeen.slice(nextSeen.length - MAX_SEEN_WATCH_IDS) : nextSeen;
  await ctx.state.set(state);

  return discovered.length > MAX_NOTIFY_PER_CALL ? { again: true } : undefined;
}
