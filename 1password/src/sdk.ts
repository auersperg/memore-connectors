// 1Password service-account client on top of the @1password/sdk-core 0.6.0 wasm (src/opcore.js).
// One fresh wasm instance and one SDK client per call: nothing caller-specific survives a call.

import { ModuleError } from '@memore/module';
import { FoldedQuery } from './fold.ts';
import { instantiateOpCore } from './opcore.js';

// ---- SDK wire types (subset of @1password/sdk 0.6.0 types.d.ts) ----

export interface SdkVaultOverview {
  readonly id?: string;
  readonly title?: string;
}

export interface SdkWebsite {
  url: string;
  label: string;
  autofillBehavior: string;
}

export interface SdkSection {
  id: string;
  title: string;
}

export interface SdkField {
  id: string;
  title: string;
  sectionId?: string;
  fieldType: string;
  value: string;
  details?: { type?: string; content?: { code?: string; errorMessage?: string } | null } | null;
}

export interface SdkItemOverview {
  readonly id?: string;
  readonly title?: string;
  readonly category?: string;
  readonly vaultId?: string;
  readonly websites?: readonly SdkWebsite[];
  readonly tags?: readonly string[];
  readonly state?: string;
}

export interface SdkItem {
  id: string;
  title: string;
  category: string;
  vaultId: string;
  fields: SdkField[];
  sections: SdkSection[];
  notes: string;
  tags: string[];
  websites: SdkWebsite[];
  version?: number;
  [k: string]: unknown;
}

// ---- Client lifecycle ----

const SDK_BUILD = '0060001';

const TOKEN_RE = /^ops_[A-Za-z0-9_\-+/=]{16,8192}$/;

/** Trace of the requests of one call: method + path only (never query, headers or bodies). */
export interface CallTrace {
  readonly requests: string[];
  /** Set when a fetch itself rejected (egress gate refusal or network failure), not an HTTP status. */
  fetchFailure?: 'gate' | 'network';
}

export interface Sdk {
  call<T>(name: string, parameters: Record<string, unknown>): Promise<T>;
}

function decodeSdkError(err: unknown): { name: string; message: string } {
  if (err && typeof err === 'object' && !(err instanceof Error)) {
    const o = err as { name?: unknown; message?: unknown };
    return { name: typeof o.name === 'string' ? o.name : '', message: typeof o.message === 'string' ? o.message : '' };
  }
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const trimmed = raw.trim();
  if (trimmed.startsWith('{')) {
    try {
      const o = JSON.parse(trimmed) as { name?: unknown; message?: unknown };
      return {
        name: typeof o.name === 'string' ? o.name : '',
        message: typeof o.message === 'string' ? o.message : '',
      };
    } catch {
      /* fall through */
    }
  }
  return { name: err instanceof Error ? err.name : '', message: raw };
}

/** Maps any SDK/wasm/gate failure to a static ModuleError (never echoes SDK text, which may hold item data). */
export function classifySdkError(err: unknown, trace?: CallTrace): ModuleError {
  if (err instanceof ModuleError) return err;
  const { name, message } = decodeSdkError(err);

  const n = name.toLowerCase();
  const m = message.toLowerCase();
  const last = trace?.requests.at(-1);
  const where = last ? ` (last request: ${last})` : '';
  // A rejected fetch surfaces from the SDK as a generic "Auth"/request error; never report it as
  // UNAUTHORIZED (that would put the instance into re-authentication).
  if (trace?.fetchFailure === 'gate') {
    return new ModuleError('FORBIDDEN', `The egress gate refused a 1Password request${where}.`);
  }
  if (trace?.fetchFailure === 'network') {
    return new ModuleError('UNAVAILABLE', `1Password could not be reached${where}.`);
  }
  if (n.includes('ratelimit') || m.includes('rate limit') || m.includes('too many requests')) {
    return new ModuleError('RATE_LIMITED', '1Password rate limit reached. Try again later.');
  }
  if (m.includes('mmp-e0') || m.includes('not permitted in read access') || m.includes('egress')) {
    return new ModuleError('FORBIDDEN', `The egress gate refused a 1Password request${where}.`);
  }
  if (
    m.includes('internal server error') ||
    m.includes('service unavailable') ||
    m.includes('bad gateway') ||
    m.includes('gateway timeout') ||
    m.includes('timed out') ||
    m.includes('request timeout')
  ) {
    return new ModuleError('UNAVAILABLE', `1Password is temporarily unavailable${where}.`);
  }
  if (
    n.includes('serviceaccounttoken') ||
    n.includes('authexpired') ||
    m.includes('invalid service account token') ||
    m.includes('not authenticated') ||
    m.includes('unauthorized')
  ) {
    return new ModuleError('UNAUTHORIZED', 'Invalid, revoked or expired 1Password service account token.');
  }
  if (m.includes('forbidden') || m.includes('permission') || m.includes('(403)') || m.includes('status 403')) {
    return new ModuleError('FORBIDDEN', 'The service account lacks permission for this vault or action.');
  }
  if (m.includes('not found') || m.includes("couldn't be found") || m.includes('could not find') || m.includes('no item matched')) {
    return new ModuleError('NOT_FOUND', 'Requested 1Password vault, item or field was not found.');
  }
  if (m.includes('conflict') || m.includes('(409)')) {
    return new ModuleError('CONFLICT', '1Password item conflict; retry with the latest item state.');
  }
  return new ModuleError('UNAVAILABLE', `1Password is unavailable${where}.`);
}

export function validateServiceAccountToken(raw: string): string {
  const t = raw.trim();
  if (!TOKEN_RE.test(t)) {
    throw new ModuleError('UNAUTHORIZED', 'The 1Password service account token is missing or malformed (expected ops_…).');
  }
  return t;
}

/**
 * Runs `fn` with an authenticated SDK client. The wasm is instantiated per call (≈4 MiB initial
 * memory) and the client is released afterwards, so no session or key material outlives the call.
 */
export async function withSdk<T>(
  loadWasm: () => WebAssembly.Module,
  token: string,
  fn: (sdk: Sdk) => Promise<T>,
): Promise<T> {
  const serviceAccountToken = validateServiceAccountToken(token);
  const wasmModule = loadWasm();
  const trace: CallTrace = { requests: [] };
  const hostFetch = (req: Request): Promise<Response> => {
    try {
      if (trace.requests.length < 64) trace.requests.push(`${req.method} ${new URL(req.url).pathname}`);
    } catch {
      /* ignore */
    }
    return fetch(req).catch((e: unknown) => {
      const text = `${(e as { name?: string })?.name ?? ''} ${(e as { message?: string })?.message ?? e}`;
      trace.fetchFailure = /MMP-|FORBIDDEN|not permitted|not declared|refused/i.test(text) ? 'gate' : 'network';
      throw e;
    });
  };
  let core: Awaited<ReturnType<typeof instantiateOpCore>>;
  try {
    core = await instantiateOpCore(wasmModule, hostFetch);
  } catch {
    throw new ModuleError('UNAVAILABLE', '1Password SDK core failed to load.');
  }
  let clientId: string;
  try {
    clientId = await core.init_client(
      JSON.stringify({
        serviceAccountToken,
        programmingLanguage: 'JS',
        sdkVersion: SDK_BUILD,
        integrationName: 'Memore',
        integrationVersion: '3',
        requestLibraryName: 'Fetch API',
        requestLibraryVersion: 'Fetch API',
        os: 'linux',
        osVersion: '0.0.0',
        architecture: 'wasm32',
      }),
    );
  } catch (err) {
    throw classifySdkError(err, trace);
  }
  const id = Number.parseInt(String(clientId), 10);
  const sdk: Sdk = {
    async call<R>(name: string, parameters: Record<string, unknown>): Promise<R> {
      let raw: string;
      try {
        raw = await core.invoke(JSON.stringify({ invocation: { clientId: id, parameters: { name, parameters } } }));
      } catch (err) {
        throw classifySdkError(err, trace);
      }
      try {
        return (raw === '' || raw === undefined ? undefined : JSON.parse(raw)) as R;
      } catch {
        throw new ModuleError('UNAVAILABLE', '1Password SDK returned an unreadable response.');
      }
    },
  };
  try {
    return await fn(sdk);
  } finally {
    try {
      core.release_client(JSON.stringify(id));
    } catch {
      /* the instance is discarded anyway */
    }
  }
}

// ---- Validation ----

const NATIVE_ID_RE = /^[A-Za-z0-9._-]{1,512}$/;

export function validateNativeId(raw: string, fieldName: string): string {
  const trimmed = raw.trim();
  if (!NATIVE_ID_RE.test(trimmed) || trimmed === '.' || trimmed === '..') {
    throw new ModuleError('INVALID_INPUT', `Invalid ${fieldName} identifier.`);
  }
  return trimmed;
}

// ---- Categories and field kinds ----

const SDK_TO_CANONICAL_CATEGORY: Readonly<Record<string, string>> = {
  Login: 'LOGIN',
  SecureNote: 'SECURE_NOTE',
  CreditCard: 'CREDIT_CARD',
  CryptoWallet: 'CRYPTO_WALLET',
  Identity: 'IDENTITY',
  Password: 'PASSWORD',
  Document: 'DOCUMENT',
  ApiCredentials: 'API_CREDENTIAL',
  BankAccount: 'BANK_ACCOUNT',
  Database: 'DATABASE',
  DriverLicense: 'DRIVER_LICENSE',
  Email: 'EMAIL_ACCOUNT',
  MedicalRecord: 'MEDICAL_RECORD',
  Membership: 'MEMBERSHIP',
  OutdoorLicense: 'OUTDOOR_LICENSE',
  Passport: 'PASSPORT',
  Rewards: 'REWARD_PROGRAM',
  Router: 'WIRELESS_ROUTER',
  Server: 'SERVER',
  SshKey: 'SSH_KEY',
  SocialSecurityNumber: 'SOCIAL_SECURITY_NUMBER',
  SoftwareLicense: 'SOFTWARE_LICENSE',
  Person: 'PERSON',
  Unsupported: 'UNSUPPORTED',
};

export function canonicalCategory(sdkCat?: string): string {
  if (!sdkCat) return 'UNSUPPORTED';
  if (Object.hasOwn(SDK_TO_CANONICAL_CATEGORY, sdkCat)) return SDK_TO_CANONICAL_CATEGORY[sdkCat]!;
  return sdkCat.toUpperCase().slice(0, 64);
}

const WRITE_CATEGORY: Readonly<Record<string, string>> = {
  login: 'Login',
  password: 'Password',
  'secure note': 'SecureNote',
  'api credential': 'ApiCredentials',
  'api credentials': 'ApiCredentials',
  server: 'Server',
  database: 'Database',
  'software license': 'SoftwareLicense',
  'wireless router': 'Router',
  router: 'Router',
  membership: 'Membership',
  identity: 'Identity',
  'bank account': 'BankAccount',
  'credit card': 'CreditCard',
  'email account': 'Email',
};

export function categoryForWrite(raw: string): string {
  const key = raw.trim().toLowerCase().replace(/[-_]/g, ' ').split(/\s+/).filter(Boolean).join(' ');
  if (key.includes('passkey')) {
    throw new ModuleError('UNSUPPORTED', 'Passkey writes are not supported by this 1Password module.');
  }
  const hit = WRITE_CATEGORY[key];
  if (!hit) {
    throw new ModuleError(
      'INVALID_INPUT',
      'Unsupported 1Password item category; use login, password, secure_note, api_credential, server, database or similar.',
    );
  }
  return hit;
}

const SDK_FIELD_KIND: Readonly<Record<string, string>> = {
  Text: 'STRING',
  Concealed: 'CONCEALED',
  Totp: 'OTP',
  Url: 'URL',
  Email: 'EMAIL',
  Phone: 'PHONE',
  CreditCardType: 'CREDIT_CARD_TYPE',
  CreditCardNumber: 'CREDIT_CARD_NUMBER',
  Reference: 'REFERENCE',
  SshKey: 'SSHKEY',
  Menu: 'MENU',
  MonthYear: 'MONTH_YEAR',
  Address: 'ADDRESS',
  Date: 'DATE',
  Unsupported: 'UNSUPPORTED',
};

export function canonicalFieldKind(sdkType?: string): string {
  if (!sdkType) return 'STRING';
  if (Object.hasOwn(SDK_FIELD_KIND, sdkType)) return SDK_FIELD_KIND[sdkType]!;
  return sdkType.toUpperCase().slice(0, 64);
}

export function isConcealedKind(kind: string): boolean {
  return kind === 'CONCEALED' || kind === 'OTP' || kind === 'SSHKEY' || kind === 'CREDIT_CARD_NUMBER';
}

const WRITE_KIND: Readonly<Record<string, string>> = {
  text: 'Text',
  string: 'Text',
  notes: 'Text',
  password: 'Concealed',
  concealed: 'Concealed',
  url: 'Url',
  email: 'Email',
  otp: 'Totp',
  totp: 'Totp',
  phone: 'Phone',
};

export function fieldTypeForWrite(kind?: string, concealed?: boolean): string {
  if (kind) {
    const key = kind.trim().toLowerCase();
    if (key.includes('passkey')) {
      throw new ModuleError('UNSUPPORTED', 'Passkey fields are not supported by this 1Password module.');
    }
    if (Object.hasOwn(WRITE_KIND, key)) return WRITE_KIND[key]!;
  }
  return concealed ? 'Concealed' : 'Text';
}

// ---- Value-stripped mappers ----

export function mapVaults(raw: unknown): Array<{ readonly id: string; readonly name: string }> {
  if (!Array.isArray(raw)) throw new ModuleError('UNAVAILABLE', '1Password returned an unexpected vault list.');
  const out: Array<{ readonly id: string; readonly name: string }> = [];
  for (const v of raw as SdkVaultOverview[]) {
    if (!v || typeof v.id !== 'string' || !v.id.trim()) continue;
    const id = v.id.trim();
    out.push({ id, name: (typeof v.title === 'string' && v.title.trim() ? v.title.trim() : id).slice(0, 200) });
  }
  return out;
}

export interface ItemSummary {
  readonly id: string;
  readonly vaultId: string;
  readonly title: string;
  readonly category: string;
  readonly urls?: readonly string[];
  readonly tags?: readonly string[];
}

function cleanUrls(websites?: readonly SdkWebsite[]): string[] {
  return (websites ?? [])
    .map((w) => (typeof w?.url === 'string' ? w.url.trim() : ''))
    .filter((u) => u.length > 0)
    .map((u) => u.slice(0, 500));
}

function cleanTags(tags?: readonly unknown[]): string[] {
  return (tags ?? [])
    .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
    .map((t) => t.trim().slice(0, 64));
}

export function mapItemSummary(o: SdkItemOverview, fallbackVaultId: string): ItemSummary | null {
  if (!o || typeof o.id !== 'string' || !o.id.trim()) return null;
  const state = (o.state ?? '').toLowerCase();
  if (state === 'archived' || state === 'deleted') return null;
  const urls = cleanUrls(o.websites);
  const tags = cleanTags(o.tags);
  return {
    id: o.id.trim(),
    vaultId: typeof o.vaultId === 'string' && o.vaultId.trim() ? o.vaultId.trim() : fallbackVaultId,
    title: (typeof o.title === 'string' ? o.title : '').slice(0, 200),
    category: canonicalCategory(o.category),
    ...(urls.length > 0 ? { urls } : {}),
    ...(tags.length > 0 ? { tags } : {}),
  };
}

export function filterAndRankItems(
  items: readonly ItemSummary[],
  query: string | undefined,
  limit: number,
): { readonly items: readonly ItemSummary[]; readonly truncated: boolean } {
  const fq = query ? FoldedQuery.parse(query) : null;
  if (!fq) return { items: items.slice(0, limit), truncated: items.length > limit };
  const ranked: Array<{ tier: number; idx: number; item: ItemSummary }> = [];
  for (let idx = 0; idx < items.length; idx++) {
    const item = items[idx]!;
    let tier: number;
    if (fq.matchesText(item.title)) tier = fq.matchTier(item.title);
    else if (fq.matchesFields([item.title, item.category, ...(item.tags ?? []), ...(item.urls ?? [])])) tier = 3;
    else continue;
    ranked.push({ tier, idx, item });
  }
  ranked.sort((a, b) => a.tier - b.tier || a.idx - b.idx);
  return { items: ranked.slice(0, limit).map((r) => r.item), truncated: ranked.length > limit };
}

function sectionLabels(sections?: readonly SdkSection[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const s of sections ?? []) {
    if (typeof s?.id === 'string' && s.id) map.set(s.id, typeof s.title === 'string' && s.title.trim() ? s.title.trim() : s.id);
  }
  return map;
}

/** Metadata only. Security invariant: no field value, OTP code or notes text is ever copied. */
export function mapItemMetadata(item: SdkItem, fallbackVaultId: string) {
  if (!item || typeof item.id !== 'string' || !item.id) {
    throw new ModuleError('UNAVAILABLE', '1Password item response is missing an id.');
  }
  const labels = sectionLabels(item.sections);
  const fields: Array<{ id: string; label: string; section: string | null; kind: string; concealed: boolean }> = [];
  let hasNotesField = false;
  (item.fields ?? []).forEach((f, idx) => {
    const id = (typeof f.id === 'string' && f.id ? f.id : `field_${idx + 1}`).slice(0, 128);
    if (id === 'notesPlain') hasNotesField = true;
    const kind = f.details?.type === 'Otp' ? 'OTP' : canonicalFieldKind(f.fieldType);
    fields.push({
      id,
      label: (typeof f.title === 'string' && f.title.trim() ? f.title.trim() : id).slice(0, 200),
      section: f.sectionId ? (labels.get(f.sectionId) ?? f.sectionId).slice(0, 200) : null,
      kind,
      concealed: isConcealedKind(kind),
    });
  });
  if (!hasNotesField && typeof item.notes === 'string' && item.notes.length > 0) {
    fields.push({ id: 'notesPlain', label: 'notesPlain', section: null, kind: 'STRING', concealed: false });
  }
  const urls = cleanUrls(item.websites);
  const tags = cleanTags(item.tags);
  return {
    id: item.id,
    vaultId: typeof item.vaultId === 'string' && item.vaultId ? item.vaultId : fallbackVaultId,
    title: (typeof item.title === 'string' ? item.title : '').slice(0, 200),
    category: canonicalCategory(item.category),
    fields,
    ...(urls.length > 0 ? { urls } : {}),
    ...(tags.length > 0 ? { tags } : {}),
  };
}

// ---- Single-field reveal and OTP ----

function purposeOf(f: SdkField): string | undefined {
  if (f.sectionId) return undefined;
  if (f.id === 'username') return 'username';
  if (f.id === 'password') return 'password';
  if (f.id === 'notesPlain') return 'notes';
  return undefined;
}

export function selectRevealedField(
  item: SdkItem,
  wantedField: string,
  wantedSection?: string,
): { readonly field: string; readonly value: string } {
  const labels = sectionLabels(item.sections);
  const wanted = wantedField.trim();
  const wantedLower = wanted.toLowerCase();
  const sec = wantedSection?.trim() || undefined;
  const secLower = sec?.toLowerCase();
  const candidates = (item.fields ?? []).map((f, idx) => ({
    id: typeof f.id === 'string' && f.id ? f.id : `field_${idx + 1}`,
    label: typeof f.title === 'string' && f.title.trim() ? f.title.trim() : f.id,
    purpose: purposeOf(f),
    sectionId: f.sectionId,
    sectionLabel: f.sectionId ? (labels.get(f.sectionId) ?? f.sectionId) : undefined,
    value: typeof f.value === 'string' ? f.value : '',
  }));
  if (!candidates.some((c) => c.id === 'notesPlain') && typeof item.notes === 'string' && item.notes.length > 0) {
    candidates.push({
      id: 'notesPlain',
      label: 'notesPlain',
      purpose: 'notes',
      sectionId: undefined,
      sectionLabel: undefined,
      value: item.notes,
    });
  }
  const scoped = sec
    ? candidates.filter((c) => c.sectionId === sec || (c.sectionLabel ?? '').toLowerCase() === secLower)
    : candidates;
  const byId = scoped.filter((c) => c.id === wanted);
  if (byId.length > 1) throw new ModuleError('CONFLICT', 'Multiple fields match that id; specify section as well.');
  let matched = byId[0];
  if (!matched) {
    const byLabel = scoped.filter(
      (c) => (c.label ?? '').toLowerCase() === wantedLower || (c.purpose !== undefined && c.purpose === wantedLower),
    );
    if (byLabel.length === 0) throw new ModuleError('NOT_FOUND', 'Requested field was not found on this item.');
    if (byLabel.length > 1) {
      throw new ModuleError('CONFLICT', 'Multiple fields share that label; specify field id or section.');
    }
    matched = byLabel[0]!;
  }
  return { field: (matched.label || wanted).slice(0, 200), value: matched.value.slice(0, 10_000) };
}

export function extractOtp(item: SdkItem, wantedField?: string, nowMs = Date.now()): { code: string; expiresAt: string } {
  const wanted = wantedField?.trim().toLowerCase();
  const otpFields = (item.fields ?? []).filter((f) => f.details?.type === 'Otp' || f.fieldType === 'Totp');
  const scoped = wanted
    ? otpFields.filter((f) => f.id === wantedField?.trim() || (f.title ?? '').toLowerCase() === wanted)
    : otpFields;
  if (scoped.length > 1 && wanted) throw new ModuleError('CONFLICT', 'Multiple one-time password fields match.');
  for (const f of scoped) {
    const code = f.details?.type === 'Otp' ? f.details.content?.code?.trim() : undefined;
    if (code) {
      // 1Password TOTPs use a 30 s period; the code is valid until the end of the current window.
      const expires = (Math.floor(nowMs / 30_000) + 1) * 30_000;
      return { code, expiresAt: new Date(expires).toISOString().replace(/\.\d{3}Z$/, 'Z') };
    }
  }
  throw new ModuleError('NOT_FOUND', 'No one-time password is available for this item.');
}

// ---- Password generation (WebCrypto, unbiased) ----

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
  const sets = opts.symbols !== false ? [LETTERS, DIGITS, SYMBOLS] : [LETTERS, DIGITS];
  const alphabet = sets.join('');
  const chars: string[] = [];
  for (const s of sets) chars.push(s[randomIndex(s.length)]!);
  while (chars.length < length) chars.push(alphabet[randomIndex(alphabet.length)]!);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomIndex(i + 1);
    [chars[i], chars[j]] = [chars[j]!, chars[i]!];
  }
  return chars.join('');
}

// ---- Create and update builders ----

export interface FieldWriteInput {
  readonly id?: string;
  readonly label: string;
  readonly section?: string;
  readonly kind?: string;
  readonly value: string;
  readonly concealed?: boolean;
}

export interface WriteInput {
  readonly title?: string;
  readonly category?: string;
  readonly username?: string;
  readonly password?: string;
  readonly generatedPassword?: string;
  readonly notes?: string;
  readonly fields?: readonly FieldWriteInput[];
  readonly urls?: readonly string[];
  readonly tags?: readonly string[];
}

function ensureSection(sections: SdkSection[], wanted: string): string {
  const lower = wanted.toLowerCase();
  const hit = sections.find((s) => s.id === wanted || (s.title ?? '').toLowerCase() === lower);
  if (hit) return hit.id;
  const id = `section_${sections.length + 1}`;
  sections.push({ id, title: wanted });
  return id;
}

function websites(urls: readonly string[]): SdkWebsite[] {
  return urls.map((url, i) => ({ url, label: i === 0 ? 'website' : `website ${i + 1}`, autofillBehavior: 'AnywhereOnWebsite' }));
}

export function hasPasskeyOrUnsupportedField(item: SdkItem): boolean {
  if ((item.category ?? '').toLowerCase().includes('passkey')) return true;
  return (item.fields ?? []).some((f) => {
    const t = (f.fieldType ?? '').toLowerCase();
    return t === 'unsupported' || t === 'passkey';
  });
}

/** Applies `patch` to an item (a copy of `base`), upserting fields by id, label or purpose. */
function applyWrite(base: SdkItem, patch: WriteInput): SdkItem {
  const next: SdkItem = {
    ...base,
    fields: (base.fields ?? []).map((f) => ({ ...f })),
    sections: (base.sections ?? []).map((s) => ({ ...s })),
    tags: [...(base.tags ?? [])],
    websites: (base.websites ?? []).map((w) => ({ ...w })),
    notes: base.notes ?? '',
  };
  let seq = next.fields.length;
  const upsert = (fw: FieldWriteInput, fixedId?: string) => {
    const secName = fw.section?.trim() || undefined;
    const secId = secName ? ensureSection(next.sections, secName) : undefined;
    const labelLower = fw.label.trim().toLowerCase();
    const idx = next.fields.findIndex((ef) => {
      if ((ef.sectionId || undefined) !== secId) return false;
      if (fixedId && ef.id === fixedId) return true;
      if (fw.id && ef.id === fw.id) return true;
      return ef.id === fw.label.trim() || (ef.title ?? '').toLowerCase() === labelLower;
    });
    const typeChange = fw.kind !== undefined || fw.concealed !== undefined;
    if (idx >= 0) {
      const prev = next.fields[idx]!;
      next.fields[idx] = { ...prev, value: fw.value, ...(typeChange ? { fieldType: fieldTypeForWrite(fw.kind, fw.concealed) } : {}) };
      return;
    }
    const field: SdkField = {
      id: fixedId ?? (fw.id?.trim() || `field_${++seq}`),
      title: fw.label.trim(),
      fieldType: fieldTypeForWrite(fw.kind, fw.concealed),
      value: fw.value,
    };
    if (secId) field.sectionId = secId;
    next.fields.push(field);
  };
  if (patch.title !== undefined) next.title = patch.title.trim();
  if (patch.category !== undefined) next.category = categoryForWrite(patch.category);
  if (patch.username !== undefined) upsert({ label: 'username', value: patch.username, kind: 'text' }, 'username');
  const pw = patch.generatedPassword ?? patch.password;
  if (pw !== undefined) upsert({ label: 'password', value: pw, kind: 'concealed' }, 'password');
  if (patch.notes !== undefined) next.notes = patch.notes;
  for (const fw of patch.fields ?? []) {
    const lower = fw.label.trim().toLowerCase();
    if (!fw.section && (lower === 'notes' || lower === 'notesplain' || fw.id === 'notesPlain')) {
      next.notes = fw.value;
      continue;
    }
    upsert(fw);
  }
  if (patch.urls !== undefined) next.websites = websites(patch.urls);
  if (patch.tags !== undefined) next.tags = [...patch.tags];
  return next;
}

export function buildCreateParams(vaultId: string, input: WriteInput & { title: string; category: string }) {
  const empty: SdkItem = {
    id: '',
    title: input.title.trim(),
    category: categoryForWrite(input.category),
    vaultId,
    fields: [],
    sections: [],
    notes: '',
    tags: [],
    websites: [],
  };
  const built = applyWrite(empty, { ...input, title: undefined, category: undefined });
  return {
    category: built.category,
    vaultId,
    title: built.title,
    fields: built.fields,
    ...(built.sections.length > 0 ? { sections: built.sections } : {}),
    ...(built.notes ? { notes: built.notes } : {}),
    ...(built.tags.length > 0 ? { tags: built.tags } : {}),
    ...(built.websites.length > 0 ? { websites: built.websites } : {}),
  };
}

export function patchItem(existing: SdkItem, patch: WriteInput): SdkItem {
  if (hasPasskeyOrUnsupportedField(existing)) {
    throw new ModuleError('CONFLICT', 'Cannot update an item containing a passkey or unsupported field.');
  }
  return applyWrite(existing, patch);
}
