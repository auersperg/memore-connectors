// 1Password Connect REST API v1 client, value-stripped mapping, password & TOTP helpers.

import { ModuleError } from '@memore/module';
import { FoldedQuery } from './fold.ts';

// ---- Connect REST v1 wire types ----

export interface ConnectVault {
  id?: string;
  name?: string;
}

export interface ConnectUrl {
  label?: string;
  primary?: boolean;
  href?: string;
}

export interface ConnectSection {
  id?: string;
  label?: string;
}

export interface ConnectField {
  id?: string;
  type?: string;
  purpose?: string;
  label?: string;
  value?: string;
  totp?: string;
  section?: { id?: string };
  generate?: boolean;
  recipe?: { length?: number; characterSets?: string[] };
}

export interface ConnectItem {
  id?: string;
  title?: string;
  vault?: { id?: string };
  category?: string;
  urls?: ConnectUrl[];
  tags?: string[];
  sections?: ConnectSection[];
  fields?: ConnectField[];
  state?: string;
  version?: number;
}

// ---- Validation ----

const NATIVE_ID_RE = /^[A-Za-z0-9._-]{1,512}$/;

function hasControlChar(s: string): boolean {
  return /\p{Cc}/u.test(s);
}

export function validateNativeId(raw: string, fieldName: string): string {
  const trimmed = raw.trim();
  if (!NATIVE_ID_RE.test(trimmed) || trimmed === '.' || trimmed === '..') {
    throw new ModuleError('INVALID_INPUT', `Invalid ${fieldName} identifier.`);
  }
  return trimmed;
}

export function normalizeBearerToken(raw: string): string {
  const trimmed = raw.trim();
  const bare = trimmed.toLowerCase().startsWith('bearer ') ? trimmed.slice(7).trim() : trimmed;
  if (bare.length < 8 || bare.length > 8192 || /\s/.test(bare) || hasControlChar(bare)) {
    throw new ModuleError('UNAUTHORIZED', '1Password Connect access token is missing or malformed.');
  }
  return bare;
}

// ---- HTTP client ----

function mapHttpStatus(status: number, retryAfterHeader: string | null): ModuleError {
  if (status === 400 || status === 422) {
    return new ModuleError('INVALID_INPUT', '1Password Connect rejected the request parameters.');
  }
  if (status === 401) {
    return new ModuleError('UNAUTHORIZED', 'Invalid or expired 1Password Connect access token.');
  }
  if (status === 403) {
    return new ModuleError('FORBIDDEN', '1Password Connect token lacks permission for this vault or action.');
  }
  if (status === 404) {
    return new ModuleError('NOT_FOUND', 'Requested 1Password vault, item, or field was not found.');
  }
  if (status === 409) {
    return new ModuleError('CONFLICT', '1Password item conflict; retry with the latest item state.');
  }
  if (status === 429) {
    const sec = retryAfterHeader ? Number.parseInt(retryAfterHeader, 10) : Number.NaN;
    const retryAfterMs = Number.isFinite(sec) && sec > 0 ? sec * 1000 : undefined;
    return new ModuleError(
      'RATE_LIMITED',
      '1Password Connect rate limit reached. Try again later.',
      retryAfterMs !== undefined ? { retryAfterMs } : undefined,
    );
  }
  return new ModuleError('UNAVAILABLE', `1Password Connect is unavailable (HTTP ${status}).`);
}

export async function connectRequest<T>(
  connectHost: string,
  rawToken: string,
  opts: {
    readonly method: 'GET' | 'POST' | 'PUT' | 'DELETE';
    readonly path: string;
    readonly body?: unknown;
  },
): Promise<T> {
  const token = normalizeBearerToken(rawToken);
  const url = `https://${connectHost}${opts.path}`;
  const headers: Record<string, string> = {
    authorization: `Bearer ${token}`,
    accept: 'application/json',
  };
  let bodyStr: string | undefined;
  if (opts.body !== undefined) {
    headers['content-type'] = 'application/json';
    bodyStr = JSON.stringify(opts.body);
  }

  let res: Response;
  try {
    res = await fetch(url, {
      method: opts.method,
      headers,
      ...(bodyStr !== undefined ? { body: bodyStr } : {}),
    });
  } catch {
    throw new ModuleError('UNAVAILABLE', 'Could not reach the configured 1Password Connect server.');
  }

  if (!res.ok) {
    throw mapHttpStatus(res.status, res.headers.get('retry-after'));
  }

  if (res.status === 204) {
    return undefined as T;
  }

  const text = await res.text();
  if (!text.trim()) {
    return undefined as T;
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ModuleError('UNAVAILABLE', '1Password Connect returned malformed JSON.');
  }
}

// ---- Category & field normalization ----

const CREATE_CATEGORY_MAP: Readonly<Record<string, string>> = {
  login: 'LOGIN',
  password: 'PASSWORD',
  'secure note': 'SECURE_NOTE',
  'api credential': 'API_CREDENTIAL',
  'credit card': 'CREDIT_CARD',
  identity: 'IDENTITY',
  'bank account': 'BANK_ACCOUNT',
  database: 'DATABASE',
  'email account': 'EMAIL_ACCOUNT',
  membership: 'MEMBERSHIP',
  passport: 'PASSPORT',
  server: 'SERVER',
  'software license': 'SOFTWARE_LICENSE',
  'ssh key': 'SSH_KEY',
  'wireless router': 'WIRELESS_ROUTER',
};

function normalizeCategoryKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[-_]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .join(' ');
}

export function normalizeCategoryForWrite(raw: string): string {
  const key = normalizeCategoryKey(raw);
  if (key.includes('passkey')) {
    throw new ModuleError('UNSUPPORTED', 'Passkey writes are not supported by this 1Password connector.');
  }
  const hit = CREATE_CATEGORY_MAP[key];
  if (!hit) {
    throw new ModuleError(
      'INVALID_INPUT',
      'Unsupported 1Password item category; use login, password, secure_note, or api_credential.',
    );
  }
  return hit;
}

export function canonicalCategory(raw?: string): string {
  if (!raw) return 'LOGIN';
  const trimmed = raw.trim();
  if (!trimmed) return 'LOGIN';
  return trimmed.toUpperCase();
}

const WRITE_KIND_TO_CONNECT_TYPE: Readonly<Record<string, string>> = {
  text: 'STRING',
  string: 'STRING',
  notes: 'STRING',
  password: 'CONCEALED',
  concealed: 'CONCEALED',
  url: 'URL',
  email: 'EMAIL',
  otp: 'OTP',
  totp: 'OTP',
  phone: 'PHONE',
  date: 'DATE',
  menu: 'MENU',
  address: 'ADDRESS',
  month_year: 'MONTH_YEAR',
  sshkey: 'SSHKEY',
  reference: 'REFERENCE',
};

export function normalizeFieldKindToConnectType(kind?: string, concealed?: boolean): string {
  if (kind) {
    const key = kind.trim().toLowerCase();
    if (key.includes('passkey')) {
      throw new ModuleError('UNSUPPORTED', 'Passkey fields are not supported by this 1Password connector.');
    }
    if (Object.hasOwn(WRITE_KIND_TO_CONNECT_TYPE, key)) {
      return WRITE_KIND_TO_CONNECT_TYPE[key]!;
    }
  }
  return concealed ? 'CONCEALED' : 'STRING';
}

export function isConcealedFieldType(type: string): boolean {
  const u = type.toUpperCase();
  return u === 'CONCEALED' || u === 'OTP' || u === 'SSHKEY' || u === 'CREDIT_CARD_NUMBER';
}

export function hasPasskeyOrUnsupportedField(item: ConnectItem): boolean {
  if (typeof item.category === 'string' && item.category.toLowerCase().includes('passkey')) {
    return true;
  }
  return (item.fields ?? []).some((f) => {
    const t = (f.type ?? '').toUpperCase();
    return t === 'UNSUPPORTED' || t === 'PASSKEY';
  });
}

// ---- Strictly value-stripped metadata mappers ----

export function mapConnectVaults(raw: unknown): Array<{ readonly id: string; readonly name: string }> {
  if (!Array.isArray(raw)) {
    throw new ModuleError('UNAVAILABLE', '1Password Connect returned an unexpected vault list.');
  }
  const out: Array<{ readonly id: string; readonly name: string }> = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const v = entry as ConnectVault;
    if (typeof v.id !== 'string' || !v.id.trim()) continue;
    const id = v.id.trim();
    const name = (typeof v.name === 'string' && v.name.trim() ? v.name.trim() : id).slice(0, 200);
    out.push({ id, name });
  }
  return out;
}

export interface MappedItemSummary {
  readonly id: string;
  readonly vaultId: string;
  readonly title: string;
  readonly category: string;
  readonly urls?: readonly string[];
  readonly tags?: readonly string[];
}

export function mapConnectItemSummary(item: ConnectItem, fallbackVaultId: string): MappedItemSummary | null {
  if (typeof item.id !== 'string' || !item.id.trim()) return null;
  const state = (item.state ?? '').toUpperCase();
  if (state === 'ARCHIVED' || state === 'DELETED') return null;

  const vaultId =
    typeof item.vault?.id === 'string' && item.vault.id.trim() ? item.vault.id.trim() : fallbackVaultId;
  const urls = (item.urls ?? [])
    .map((u) => (typeof u?.href === 'string' ? u.href.trim() : ''))
    .filter((u) => u.length > 0)
    .map((u) => u.slice(0, 500));
  const tags = (item.tags ?? [])
    .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
    .map((t) => t.trim().slice(0, 64));

  return {
    id: item.id.trim(),
    vaultId,
    title: (typeof item.title === 'string' ? item.title : '').slice(0, 200),
    category: canonicalCategory(item.category).slice(0, 64),
    ...(urls.length > 0 ? { urls } : {}),
    ...(tags.length > 0 ? { tags } : {}),
  };
}

export function filterAndRankItems(
  items: readonly MappedItemSummary[],
  query: string | undefined,
  limit: number,
): { readonly items: readonly MappedItemSummary[]; readonly truncated: boolean } {
  const fq = query ? FoldedQuery.parse(query) : null;
  if (!fq) {
    return { items: items.slice(0, limit), truncated: items.length > limit };
  }
  const ranked: Array<{ tier: number; idx: number; item: MappedItemSummary }> = [];
  for (let idx = 0; idx < items.length; idx++) {
    const item = items[idx]!;
    let tier: number;
    if (fq.matchesText(item.title)) {
      tier = fq.matchTier(item.title);
    } else {
      const fields = [item.title, item.category, ...(item.tags ?? []), ...(item.urls ?? [])];
      if (fq.matchesFields(fields)) tier = 3;
      else continue;
    }
    ranked.push({ tier, idx, item });
  }
  ranked.sort((a, b) => a.tier - b.tier || a.idx - b.idx);
  return {
    items: ranked.slice(0, limit).map((r) => r.item),
    truncated: ranked.length > limit,
  };
}

function buildSectionLabelMap(sections?: readonly ConnectSection[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const s of sections ?? []) {
    if (typeof s?.id === 'string' && s.id.trim()) {
      const id = s.id.trim();
      const label = typeof s.label === 'string' && s.label.trim() ? s.label.trim() : id;
      map.set(id, label);
    }
  }
  return map;
}

/**
 * Maps a Connect Item to metadata-only `Vault1ItemOutput`.
 * Security invariant: NO field `value`, `totp`, `code`, or `notes` text is ever copied.
 */
export function mapConnectItemMetadata(item: ConnectItem, fallbackVaultId: string) {
  if (typeof item.id !== 'string' || !item.id.trim()) {
    throw new ModuleError('UNAVAILABLE', '1Password Connect item response is missing id.');
  }
  const vaultId =
    typeof item.vault?.id === 'string' && item.vault.id.trim() ? item.vault.id.trim() : fallbackVaultId;
  const sectionLabels = buildSectionLabelMap(item.sections);
  const fields: Array<{
    readonly id: string;
    readonly label: string;
    readonly section: string | null;
    readonly kind: string;
    readonly concealed: boolean;
  }> = [];

  for (let idx = 0; idx < (item.fields ?? []).length; idx++) {
    const f = item.fields![idx]!;
    const id = (typeof f.id === 'string' && f.id.trim() ? f.id.trim() : `field_${idx + 1}`).slice(0, 128);
    const label = (typeof f.label === 'string' && f.label.trim() ? f.label.trim() : id).slice(0, 200);
    const kind = (typeof f.type === 'string' && f.type.trim() ? f.type.trim().toUpperCase() : 'STRING').slice(
      0,
      64,
    );
    const secId = typeof f.section?.id === 'string' && f.section.id.trim() ? f.section.id.trim() : null;
    const section = secId ? (sectionLabels.get(secId) ?? secId).slice(0, 200) : null;
    fields.push({
      id,
      label,
      section,
      kind,
      concealed: isConcealedFieldType(kind),
    });
  }

  const urls = (item.urls ?? [])
    .map((u) => (typeof u?.href === 'string' ? u.href.trim() : ''))
    .filter((u) => u.length > 0)
    .map((u) => u.slice(0, 500));
  const tags = (item.tags ?? [])
    .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
    .map((t) => t.trim().slice(0, 64));

  return {
    id: item.id.trim(),
    vaultId,
    title: (typeof item.title === 'string' ? item.title : '').slice(0, 200),
    category: canonicalCategory(item.category).slice(0, 64),
    fields,
    ...(urls.length > 0 ? { urls } : {}),
    ...(tags.length > 0 ? { tags } : {}),
  };
}

// ---- Single-field reveal ----

export function selectRevealedConnectField(
  item: ConnectItem,
  wantedField: string,
  wantedSection?: string,
): { readonly field: string; readonly value: string } {
  const sectionLabels = buildSectionLabelMap(item.sections);
  const wanted = wantedField.trim();
  const wantedLower = wanted.toLowerCase();
  const secFilter = wantedSection?.trim() || undefined;
  const secFilterLower = secFilter?.toLowerCase();

  const candidates = (item.fields ?? []).map((f, idx) => {
    const id = typeof f.id === 'string' && f.id.trim() ? f.id.trim() : `field_${idx + 1}`;
    const label = typeof f.label === 'string' && f.label.trim() ? f.label.trim() : id;
    const purpose = typeof f.purpose === 'string' && f.purpose.trim() ? f.purpose.trim() : undefined;
    const sectionId = typeof f.section?.id === 'string' && f.section.id.trim() ? f.section.id.trim() : undefined;
    const sectionLabel = sectionId ? (sectionLabels.get(sectionId) ?? sectionId) : undefined;
    const value = typeof f.value === 'string' ? f.value : '';
    return { id, label, purpose, sectionId, sectionLabel, value };
  });

  const scoped = secFilter
    ? candidates.filter(
        (c) =>
          (c.sectionLabel !== undefined && c.sectionLabel.toLowerCase() === secFilterLower) ||
          (c.sectionId !== undefined && c.sectionId === secFilter),
      )
    : candidates;

  const byId = scoped.filter((c) => c.id === wanted);
  let matched = byId.length === 1 ? byId[0] : undefined;
  if (byId.length > 1) {
    throw new ModuleError('CONFLICT', 'Multiple fields match that id; specify section as well.');
  }

  if (!matched) {
    const byLabel = scoped.filter(
      (c) =>
        c.label.toLowerCase() === wantedLower ||
        (c.purpose !== undefined && c.purpose.toLowerCase() === wantedLower),
    );
    if (byLabel.length === 0) {
      throw new ModuleError('NOT_FOUND', 'Requested field was not found on this item.');
    }
    if (byLabel.length > 1) {
      throw new ModuleError('CONFLICT', 'Multiple fields share that label; specify field id or section.');
    }
    matched = byLabel[0]!;
  }

  return {
    field: (matched.label || wanted).slice(0, 200),
    value: matched.value.slice(0, 10_000),
  };
}

// ---- OTP extraction & RFC 6238 WebCrypto fallback ----

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function decodeBase32(raw: string): Uint8Array | null {
  const clean = raw.toUpperCase().replace(/[\s=-]+/g, '');
  if (!clean) return null;
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (let i = 0; i < clean.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(clean[i]!);
    if (idx === -1) return null;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >>> bits) & 0xff);
    }
  }
  return new Uint8Array(out);
}

async function computeTotpFromUri(
  uri: string,
  nowMs: number,
): Promise<{ readonly code: string; readonly expiresAt: string } | null> {
  let secretB32 = uri.trim();
  let digits = 6;
  let period = 30;
  let algorithm: 'SHA-1' | 'SHA-256' | 'SHA-512' = 'SHA-1';

  if (secretB32.toLowerCase().startsWith('otpauth://')) {
    let parsed: URL;
    try {
      parsed = new URL(secretB32);
    } catch {
      return null;
    }
    const s = parsed.searchParams.get('secret');
    if (!s) return null;
    secretB32 = s;
    const d = Number.parseInt(parsed.searchParams.get('digits') ?? '6', 10);
    if (d === 6 || d === 8) digits = d;
    const p = Number.parseInt(parsed.searchParams.get('period') ?? '30', 10);
    if (Number.isInteger(p) && p >= 10 && p <= 300) period = p;
    const alg = (parsed.searchParams.get('algorithm') ?? 'SHA1').toUpperCase();
    if (alg === 'SHA256' || alg === 'SHA-256') algorithm = 'SHA-256';
    else if (alg === 'SHA512' || alg === 'SHA-512') algorithm = 'SHA-512';
  }

  const keyBytes = decodeBase32(secretB32);
  if (!keyBytes || keyBytes.byteLength === 0) return null;

  const periodMs = period * 1000;
  const counter = Math.floor(nowMs / periodMs);
  const msg = new Uint8Array(8);
  let c = counter;
  for (let i = 7; i >= 0; i--) {
    msg[i] = c & 0xff;
    c = Math.floor(c / 256);
  }

  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: algorithm }, false, ['sign']);
  const hmac = new Uint8Array(await crypto.subtle.sign('HMAC', key, msg));
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const bin =
    ((hmac[offset]! & 0x7f) << 24) |
    ((hmac[offset + 1]! & 0xff) << 16) |
    ((hmac[offset + 2]! & 0xff) << 8) |
    (hmac[offset + 3]! & 0xff);
  const code = String(bin % 10 ** digits).padStart(digits, '0');
  const expiresAt = new Date((counter + 1) * periodMs).toISOString().replace(/\.000Z$/, 'Z');
  return { code, expiresAt };
}

export async function extractConnectOtp(
  item: ConnectItem,
  wantedField?: string,
): Promise<{ readonly code: string; readonly expiresAt: string | null }> {
  const otpFields = (item.fields ?? []).filter((f) => (f.type ?? '').toUpperCase() === 'OTP');
  if (otpFields.length === 0) {
    throw new ModuleError('NOT_FOUND', 'No one-time password available for this item.');
  }
  let target = otpFields[0]!;
  if (wantedField?.trim()) {
    const w = wantedField.trim();
    const wl = w.toLowerCase();
    const hit = otpFields.find((f) => f.id === w || (f.label ?? '').toLowerCase() === wl);
    if (!hit) {
      throw new ModuleError('NOT_FOUND', 'Requested OTP field was not found on this item.');
    }
    target = hit;
  }

  const nowMs = Date.now();
  if (typeof target.totp === 'string' && target.totp.trim().length > 0) {
    const nextSlotMs = (Math.floor(nowMs / 30_000) + 1) * 30_000;
    return {
      code: target.totp.trim().slice(0, 32),
      expiresAt: new Date(nextSlotMs).toISOString().replace(/\.000Z$/, 'Z'),
    };
  }
  if (typeof target.value === 'string' && target.value.trim().length > 0) {
    const computed = await computeTotpFromUri(target.value, nowMs);
    if (computed) return computed;
  }
  throw new ModuleError('NOT_FOUND', 'No valid one-time password code available for this item.');
}

// ---- Password generation (unbiased Web Crypto) ----

const LETTERS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
const DIGITS = '0123456789';
const SYMBOLS = '!@#$%^&*()-_=+[]{}|;:,.<>?';

function randomIndex(maxExclusive: number): number {
  const limit = Math.floor(0x100000000 / maxExclusive) * maxExclusive;
  const buf = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(buf);
    if (buf[0]! < limit) return buf[0]! % maxExclusive;
  }
}

export function generateRandomPassword(opts: { readonly length?: number; readonly symbols?: boolean }): string {
  const length = Math.min(128, Math.max(8, opts.length ?? 24));
  const includeSymbols = opts.symbols !== false;
  const sets = includeSymbols ? [LETTERS, DIGITS, SYMBOLS] : [LETTERS, DIGITS];
  const alphabet = sets.join('');
  const chars: string[] = [];
  for (const s of sets) chars.push(s[randomIndex(s.length)]!);
  while (chars.length < length) chars.push(alphabet[randomIndex(alphabet.length)]!);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomIndex(i + 1);
    const tmp = chars[i]!;
    chars[i] = chars[j]!;
    chars[j] = tmp;
  }
  return chars.join('');
}

// ---- Create & Update payload builders ----

export interface FieldWriteInput {
  readonly id?: string;
  readonly label: string;
  readonly section?: string;
  readonly kind?: string;
  readonly value: string;
  readonly concealed?: boolean;
}

function ensureConnectSectionId(sections: ConnectSection[], wanted: string): string {
  const lower = wanted.toLowerCase();
  for (const s of sections) {
    if (s.id && (s.id === wanted || (s.label ?? '').toLowerCase() === lower)) {
      return s.id;
    }
  }
  const id = `section_${sections.length + 1}`;
  sections.push({ id, label: wanted });
  return id;
}

export function buildCreateConnectItem(input: {
  readonly vaultId: string;
  readonly title: string;
  readonly category: string;
  readonly username?: string;
  readonly password?: string;
  readonly generatedPassword?: string;
  readonly notes?: string;
  readonly fields?: readonly FieldWriteInput[];
  readonly urls?: readonly string[];
  readonly tags?: readonly string[];
}): ConnectItem {
  const category = normalizeCategoryForWrite(input.category);
  const sections: ConnectSection[] = [];
  const fields: ConnectField[] = [];
  let seq = 0;

  if (input.username !== undefined) {
    fields.push({
      id: 'username',
      type: 'STRING',
      purpose: 'USERNAME',
      label: 'username',
      value: input.username,
    });
  }
  const effectivePassword = input.generatedPassword ?? input.password;
  if (effectivePassword !== undefined) {
    fields.push({
      id: 'password',
      type: 'CONCEALED',
      purpose: 'PASSWORD',
      label: 'password',
      value: effectivePassword,
    });
  }
  if (input.notes !== undefined) {
    fields.push({
      id: 'notesPlain',
      type: 'STRING',
      purpose: 'NOTES',
      label: 'notesPlain',
      value: input.notes,
    });
  }

  for (const fw of input.fields ?? []) {
    const secId = fw.section?.trim() ? ensureConnectSectionId(sections, fw.section.trim()) : undefined;
    const type = normalizeFieldKindToConnectType(fw.kind, fw.concealed);
    const labelLower = fw.label.trim().toLowerCase();
    const purpose =
      !secId && labelLower === 'username'
        ? 'USERNAME'
        : !secId && labelLower === 'password'
          ? 'PASSWORD'
          : !secId && (labelLower === 'notes' || labelLower === 'notesplain')
            ? 'NOTES'
            : undefined;
    const id =
      fw.id?.trim() ||
      (purpose === 'USERNAME'
        ? 'username'
        : purpose === 'PASSWORD'
          ? 'password'
          : purpose === 'NOTES'
            ? 'notesPlain'
            : `field_${++seq}`);
    const existingIdx = fields.findIndex((ef) => ef.id === id && (ef.section?.id ?? undefined) === secId);
    const nextField: ConnectField = {
      id,
      type,
      label: fw.label.trim(),
      value: fw.value,
      ...(purpose ? { purpose } : {}),
      ...(secId ? { section: { id: secId } } : {}),
    };
    if (existingIdx >= 0) fields[existingIdx] = nextField;
    else fields.push(nextField);
  }

  const urls: ConnectUrl[] | undefined =
    input.urls && input.urls.length > 0
      ? input.urls.map((href, i) => ({
          label: i === 0 ? 'website' : `website_${i + 1}`,
          primary: i === 0,
          href,
        }))
      : undefined;

  return {
    vault: { id: input.vaultId },
    title: input.title.trim(),
    category,
    fields,
    ...(sections.length > 0 ? { sections } : {}),
    ...(urls ? { urls } : {}),
    ...(input.tags && input.tags.length > 0 ? { tags: [...input.tags] } : {}),
  };
}

export function patchConnectItem(
  existing: ConnectItem,
  patch: {
    readonly title?: string;
    readonly category?: string;
    readonly username?: string;
    readonly password?: string;
    readonly generatedPassword?: string;
    readonly notes?: string;
    readonly fields?: readonly FieldWriteInput[];
    readonly urls?: readonly string[];
    readonly tags?: readonly string[];
  },
): ConnectItem {
  if (hasPasskeyOrUnsupportedField(existing)) {
    throw new ModuleError('CONFLICT', 'Cannot update an item containing a passkey or unsupported field.');
  }
  if (patch.category !== undefined) {
    normalizeCategoryForWrite(patch.category);
  }

  const sections: ConnectSection[] = (existing.sections ?? []).map((s) => ({ ...s }));
  const fields: ConnectField[] = (existing.fields ?? []).map((f) => ({
    ...f,
    ...(f.section ? { section: { ...f.section } } : {}),
  }));
  let seq = fields.length;

  const upsertField = (fw: FieldWriteInput, forcedPurpose?: string) => {
    const secName = fw.section?.trim() || undefined;
    const secId = secName ? ensureConnectSectionId(sections, secName) : undefined;
    const sectionLabels = buildSectionLabelMap(sections);
    const labelLower = fw.label.trim().toLowerCase();

    const matchedIdx = fields.findIndex((ef) => {
      const efSecId = ef.section?.id;
      const secMatch = !secName
        ? !efSecId
        : efSecId === secId ||
          efSecId === secName ||
          (efSecId !== undefined && (sectionLabels.get(efSecId) ?? '').toLowerCase() === secName.toLowerCase());
      if (!secMatch) return false;
      if (fw.id && ef.id === fw.id) return true;
      if (forcedPurpose && ef.purpose === forcedPurpose) return true;
      return (
        ef.id === fw.label.trim() ||
        (ef.label ?? '').toLowerCase() === labelLower ||
        (ef.purpose !== undefined && ef.purpose.toLowerCase() === labelLower)
      );
    });

    if (matchedIdx >= 0) {
      const prev = fields[matchedIdx]!;
      fields[matchedIdx] = {
        ...prev,
        value: fw.value,
        ...(fw.kind !== undefined || fw.concealed !== undefined
          ? { type: normalizeFieldKindToConnectType(fw.kind, fw.concealed) }
          : {}),
      };
    } else {
      const id =
        fw.id?.trim() ||
        (forcedPurpose === 'USERNAME'
          ? 'username'
          : forcedPurpose === 'PASSWORD'
            ? 'password'
            : forcedPurpose === 'NOTES'
              ? 'notesPlain'
              : `field_${++seq}`);
      fields.push({
        id,
        type: normalizeFieldKindToConnectType(fw.kind, fw.concealed),
        label: fw.label.trim(),
        value: fw.value,
        ...(forcedPurpose ? { purpose: forcedPurpose } : {}),
        ...(secId ? { section: { id: secId } } : {}),
      });
    }
  };

  if (patch.username !== undefined) {
    upsertField({ id: 'username', label: 'username', value: patch.username, kind: 'text' }, 'USERNAME');
  }
  const effectivePassword = patch.generatedPassword ?? patch.password;
  if (effectivePassword !== undefined) {
    upsertField({ id: 'password', label: 'password', value: effectivePassword, kind: 'concealed' }, 'PASSWORD');
  }
  if (patch.notes !== undefined) {
    upsertField({ id: 'notesPlain', label: 'notesPlain', value: patch.notes, kind: 'text' }, 'NOTES');
  }
  for (const fw of patch.fields ?? []) {
    upsertField(fw);
  }

  return {
    ...existing,
    ...(patch.title !== undefined ? { title: patch.title.trim() } : {}),
    ...(patch.category !== undefined ? { category: normalizeCategoryForWrite(patch.category) } : {}),
    ...(patch.urls !== undefined
      ? {
          urls: patch.urls.map((href, i) => ({
            label: i === 0 ? 'website' : `website_${i + 1}`,
            primary: i === 0,
            href,
          })),
        }
      : {}),
    ...(patch.tags !== undefined ? { tags: [...patch.tags] } : {}),
    sections,
    fields,
  };
}
