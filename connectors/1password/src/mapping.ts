/**
 * Validation, category/field mapping, metadata value stripping, filtering,
 * single-field reveal selection, and create/update item builders matching
 * `backend/src/connectors/onepassword/cli/{args,parse}.rs` 1:1.
 */

import type {
  SdkItem,
  SdkItemCreateParams,
  SdkItemField,
  SdkItemOverview,
  SdkItemSection,
  SdkVaultOverview,
} from "./client.ts";
import { VaultProviderError } from "./errors.ts";
import { FoldedQuery } from "./fold.ts";
import type {
  VaultFieldMeta,
  VaultFieldWrite,
  VaultItemMetadata,
  VaultItemSummary,
  VaultRef,
  VaultRevealResponse,
} from "./types.ts";

// ---------------------------------------------------------------------------
// Validation helpers (matching cli/args.rs)
// ---------------------------------------------------------------------------

function hasControlChar(s: string): boolean {
  return /\p{Cc}/u.test(s);
}

function charCount(s: string): number {
  return [...s].length;
}

export function validateServiceAccountToken(raw: string): string {
  const token = raw.trim();
  if (
    token.length < 16 ||
    token.length > 4096 ||
    !token.startsWith("ops_") ||
    /\s/.test(token) ||
    hasControlChar(token)
  ) {
    throw new VaultProviderError(
      "INVALID_INPUT",
      "Enter a valid 1Password service account token starting with ops_",
    );
  }
  return token;
}

export function validateText(raw: unknown, name: string, max: number): string {
  if (typeof raw !== "string") {
    throw new VaultProviderError(
      "INVALID_INPUT",
      `\`${name}\` must be non-empty text up to ${max} characters`,
    );
  }
  const trimmed = raw.trim();
  if (
    trimmed.length === 0 ||
    charCount(trimmed) > max ||
    hasControlChar(trimmed)
  ) {
    throw new VaultProviderError(
      "INVALID_INPUT",
      `\`${name}\` must be non-empty text up to ${max} characters`,
    );
  }
  return trimmed;
}

export function validateObjectSpecifier(raw: unknown, name: string): string {
  const val = validateText(raw, name, 200);
  if (val === "-") {
    throw new VaultProviderError("INVALID_INPUT", `\`${name}\` cannot be \`-\``);
  }
  return val;
}

export function validateUrl(raw: string): string {
  const trimmed = validateText(raw, "url", 1000);
  if (/\s/.test(trimmed)) {
    throw new VaultProviderError("INVALID_INPUT", "`url` must not contain whitespace");
  }
  return trimmed;
}

export function cleanTags(tags: readonly unknown[]): string[] {
  if (tags.length > 20) {
    throw new VaultProviderError("INVALID_INPUT", "At most 20 tags allowed");
  }
  const cleaned: string[] = [];
  for (const tag of tags) {
    if (typeof tag !== "string") {
      throw new VaultProviderError("INVALID_INPUT", "`tags` items must be strings");
    }
    const t = validateText(tag, "tags", 64);
    if (t.includes(",")) {
      throw new VaultProviderError("INVALID_INPUT", "Tags must not contain commas");
    }
    cleaned.push(t);
  }
  return cleaned;
}

// ---------------------------------------------------------------------------
// Category normalization (matching cli/args.rs)
// ---------------------------------------------------------------------------

function normalizeCategoryKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[-_]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .join(" ");
}

const CREATE_CATEGORY_MAP: Record<string, { sdk: string; canonical: string }> = {
  "login": { sdk: "Login", canonical: "LOGIN" },
  "password": { sdk: "Password", canonical: "PASSWORD" },
  "secure note": { sdk: "SecureNote", canonical: "SECURE_NOTE" },
  "api credential": { sdk: "ApiCredentials", canonical: "API_CREDENTIAL" },
};

const LIST_CATEGORY_MAP: Record<string, string> = {
  "api credential": "API_CREDENTIAL",
  "bank account": "BANK_ACCOUNT",
  "credit card": "CREDIT_CARD",
  "database": "DATABASE",
  "document": "DOCUMENT",
  "driver license": "DRIVER_LICENSE",
  "email account": "EMAIL_ACCOUNT",
  "identity": "IDENTITY",
  "login": "LOGIN",
  "membership": "MEMBERSHIP",
  "outdoor license": "OUTDOOR_LICENSE",
  "passport": "PASSPORT",
  "password": "PASSWORD",
  "reward program": "REWARD_PROGRAM",
  "secure note": "SECURE_NOTE",
  "server": "SERVER",
  "social security number": "SOCIAL_SECURITY_NUMBER",
  "software license": "SOFTWARE_LICENSE",
  "ssh key": "SSH_KEY",
  "wireless router": "WIRELESS_ROUTER",
};

const SDK_TO_CANONICAL_CATEGORY: Record<string, string> = {
  Login: "LOGIN",
  SecureNote: "SECURE_NOTE",
  CreditCard: "CREDIT_CARD",
  CryptoWallet: "CRYPTO_WALLET",
  Identity: "IDENTITY",
  Password: "PASSWORD",
  Document: "DOCUMENT",
  ApiCredentials: "API_CREDENTIAL",
  BankAccount: "BANK_ACCOUNT",
  Database: "DATABASE",
  DriverLicense: "DRIVER_LICENSE",
  Email: "EMAIL_ACCOUNT",
  MedicalRecord: "MEDICAL_RECORD",
  Membership: "MEMBERSHIP",
  OutdoorLicense: "OUTDOOR_LICENSE",
  Passport: "PASSPORT",
  Rewards: "REWARD_PROGRAM",
  Router: "WIRELESS_ROUTER",
  Server: "SERVER",
  SshKey: "SSH_KEY",
  SocialSecurityNumber: "SOCIAL_SECURITY_NUMBER",
  SoftwareLicense: "SOFTWARE_LICENSE",
  Person: "PERSON",
  Unsupported: "UNSUPPORTED",
};

export function normalizeCreateCategory(raw: unknown): { sdk: string; canonical: string } {
  if (typeof raw !== "string") {
    throw new VaultProviderError(
      "INVALID_INPUT",
      "`category` must be login, password, secure_note, or api_credential",
    );
  }
  const hit = CREATE_CATEGORY_MAP[normalizeCategoryKey(raw)];
  if (!hit) {
    throw new VaultProviderError(
      "INVALID_INPUT",
      "`category` must be login, password, secure_note, or api_credential",
    );
  }
  return hit;
}

export function normalizeListCategory(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new VaultProviderError("INVALID_INPUT", "`category` must be text");
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new VaultProviderError("INVALID_INPUT", "Unsupported 1Password item category");
  }
  const hit = LIST_CATEGORY_MAP[normalizeCategoryKey(trimmed)];
  if (!hit) {
    throw new VaultProviderError("INVALID_INPUT", "Unsupported 1Password item category");
  }
  return hit;
}

export function sdkCategoryToCanonical(sdkCat: string): string {
  if (Object.hasOwn(SDK_TO_CANONICAL_CATEGORY, sdkCat)) {
    return SDK_TO_CANONICAL_CATEGORY[sdkCat];
  }
  // If already canonical SCREAMING_SNAKE_CASE, keep as-is.
  return sdkCat;
}

// ---------------------------------------------------------------------------
// Field types, validation, and purpose mapping
// ---------------------------------------------------------------------------

const WRITE_FIELD_TYPE_TO_SDK: Record<string, string> = {
  text: "Text",
  string: "Text",
  notes: "Text",
  password: "Concealed",
  concealed: "Concealed",
  url: "Url",
  email: "Email",
  otp: "Totp",
};

const SDK_FIELD_TYPE_TO_CANONICAL: Record<string, string> = {
  Text: "STRING",
  STRING: "STRING",
  Concealed: "CONCEALED",
  CONCEALED: "CONCEALED",
  Totp: "OTP",
  OTP: "OTP",
  Url: "URL",
  URL: "URL",
  Email: "EMAIL",
  EMAIL: "EMAIL",
  Phone: "PHONE",
  PHONE: "PHONE",
  CreditCardType: "CREDIT_CARD_TYPE",
  CREDIT_CARD_TYPE: "CREDIT_CARD_TYPE",
  CreditCardNumber: "CREDIT_CARD_NUMBER",
  CREDIT_CARD_NUMBER: "CREDIT_CARD_NUMBER",
  Reference: "REFERENCE",
  REFERENCE: "REFERENCE",
  SshKey: "SSHKEY",
  SSHKEY: "SSHKEY",
  Menu: "MENU",
  MENU: "MENU",
  MonthYear: "MONTH_YEAR",
  MONTH_YEAR: "MONTH_YEAR",
  Address: "ADDRESS",
  ADDRESS: "ADDRESS",
  Date: "DATE",
  DATE: "DATE",
  Unsupported: "UNSUPPORTED",
  UNSUPPORTED: "UNSUPPORTED",
  Passkey: "PASSKEY",
  PASSKEY: "PASSKEY",
};

export function sdkFieldTypeToCanonical(sdkType: string): string {
  if (Object.hasOwn(SDK_FIELD_TYPE_TO_CANONICAL, sdkType)) {
    return SDK_FIELD_TYPE_TO_CANONICAL[sdkType];
  }
  return sdkType ? sdkType.toUpperCase() : "STRING";
}

export function isConcealedType(canonicalType: string): boolean {
  const upper = canonicalType.toUpperCase();
  return upper === "CONCEALED" || upper === "OTP" || upper === "SSHKEY";
}

export function inferFieldPurpose(field: SdkItemField): string | undefined {
  if (field.sectionId) return undefined;
  if (field.id === "username") return "USERNAME";
  if (field.id === "password") return "PASSWORD";
  if (field.id === "notesPlain") return "NOTES";
  return undefined;
}

export interface ValidatedFieldWrite {
  label: string;
  value: string;
  explicitSdkType?: string;
  isNotes: boolean;
  section?: string;
}

export function validateFieldsArray(raw: unknown): ValidatedFieldWrite[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new VaultProviderError("INVALID_INPUT", "`fields` must be an array of objects");
  }
  if (raw.length > 30) {
    throw new VaultProviderError("INVALID_INPUT", "At most 30 fields allowed");
  }
  const out: ValidatedFieldWrite[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw new VaultProviderError("INVALID_INPUT", "Each field must be an object");
    }
    const obj = entry as Record<string, unknown>;
    for (const k of Object.keys(obj)) {
      if (k !== "label" && k !== "value" && k !== "type" && k !== "section") {
        throw new VaultProviderError("INVALID_INPUT", `Unknown field property \`${k}\``);
      }
    }
    if (typeof obj.label !== "string") {
      throw new VaultProviderError("INVALID_INPUT", "`fields.label` is required");
    }
    if (typeof obj.value !== "string") {
      throw new VaultProviderError("INVALID_INPUT", "`fields.value` is required");
    }
    const label = validateText(obj.label, "fields.label", 120);
    if (charCount(obj.value) > 8000 || obj.value.includes("\0")) {
      throw new VaultProviderError(
        "INVALID_INPUT",
        "`fields.value` must be valid text up to 8000 characters",
      );
    }

    let section: string | undefined;
    if (obj.section !== undefined && obj.section !== null) {
      if (typeof obj.section !== "string") {
        throw new VaultProviderError("INVALID_INPUT", "`fields.section` must be text");
      }
      if (obj.section.trim().length > 0) {
        section = validateText(obj.section, "fields.section", 120);
      }
    }

    let isNotes = false;
    let explicitSdkType: string | undefined;
    if (obj.type !== undefined && obj.type !== null) {
      if (typeof obj.type !== "string") {
        throw new VaultProviderError("INVALID_INPUT", "`fields.type` must be text");
      }
      const t = obj.type.trim().toLowerCase();
      if (t.length > 0) {
        isNotes = t === "notes";
        const mapped = WRITE_FIELD_TYPE_TO_SDK[t];
        if (!mapped) {
          throw new VaultProviderError(
            "INVALID_INPUT",
            "Field `type` must be text, password, concealed, url, email, otp, or notes",
          );
        }
        explicitSdkType = mapped;
      }
    }

    out.push({
      label,
      value: obj.value,
      explicitSdkType,
      isNotes,
      section,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Timestamp formatting
// ---------------------------------------------------------------------------

export function formatTimestamp(ts?: Date | string): string | undefined {
  if (ts === undefined || ts === null) return undefined;
  if (ts instanceof Date) {
    if (Number.isNaN(ts.getTime())) return undefined;
    return ts.toISOString().replace(/\.000Z$/, "Z");
  }
  if (typeof ts === "string" && ts.length > 0) {
    return ts.replace(/\.000Z$/, "Z");
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// SDK -> Contract metadata mappers (strictly value-stripped!)
// ---------------------------------------------------------------------------

export function mapVaults(vaults: readonly SdkVaultOverview[]): VaultRef[] {
  const out: VaultRef[] = [];
  for (const v of vaults) {
    if (!v.id) continue;
    out.push({ id: v.id, name: v.title || v.id });
  }
  return out;
}

export function mapItemOverviewToSummary(
  item: SdkItemOverview,
  vaultRef: VaultRef,
): VaultItemSummary {
  const summary: VaultItemSummary = {
    id: item.id,
    title: item.title ?? "",
    category: sdkCategoryToCanonical(item.category ?? ""),
    vault: { id: vaultRef.id, name: vaultRef.name },
  };
  if (Array.isArray(item.tags) && item.tags.length > 0) {
    summary.tags = item.tags.filter((t): t is string => typeof t === "string");
    if (summary.tags.length === 0) delete summary.tags;
  }
  const urls = (item.websites ?? [])
    .map((w) => w.url)
    .filter((u): u is string => typeof u === "string" && u.length > 0);
  if (urls.length > 0) {
    summary.urls = urls;
  }
  const updatedAt = formatTimestamp(item.updatedAt);
  if (updatedAt !== undefined) {
    summary.updatedAt = updatedAt;
  }
  return summary;
}

/**
 * Exact equivalent of `backend/src/connectors/onepassword/cli/parse.rs::filter_items`.
 */
export function filterItems(
  items: VaultItemSummary[],
  query: string | undefined,
  limit: number,
): { items: VaultItemSummary[]; total: number; truncated: boolean } {
  const fq = query ? FoldedQuery.parse(query) : null;
  if (!fq) {
    const total = items.length;
    const truncated = total > limit;
    return { items: items.slice(0, limit), total, truncated };
  }

  const ranked: Array<{ tier: number; idx: number; item: VaultItemSummary }> = [];
  for (let idx = 0; idx < items.length; idx++) {
    const item = items[idx];
    const title = item.title ?? "";
    const vaultName = item.vault?.name ?? "";
    const category = item.category ?? "";
    const tags = item.tags ?? [];
    const urls = item.urls ?? [];

    let tier: number;
    if (fq.matchesText(title)) {
      tier = fq.matchTier(title);
    } else {
      const fields = [title, vaultName, category, ...tags, ...urls];
      if (fq.matchesFields(fields)) {
        tier = 3;
      } else {
        continue;
      }
    }
    ranked.push({ tier, idx, item });
  }

  ranked.sort((a, b) => (a.tier - b.tier) || (a.idx - b.idx));
  const total = ranked.length;
  const truncated = total > limit;
  return {
    items: ranked.slice(0, limit).map((r) => r.item),
    total,
    truncated,
  };
}

function buildSectionLabelMap(sections: readonly SdkItemSection[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const s of sections ?? []) {
    if (s.id) {
      map.set(s.id, s.title || s.id);
    }
  }
  return map;
}

/**
 * Maps an SDK `Item` into metadata-only `VaultItemMetadata`.
 *
 * Security invariant: NO field `value`, `totp`, `code`, or `notes` text is ever
 * copied into the returned object.
 */
export function mapItemToMetadata(item: SdkItem, vaultRef: VaultRef): VaultItemMetadata {
  if (!item.id) {
    throw new VaultProviderError("UNAVAILABLE", "1Password item missing id");
  }
  const sectionLabels = buildSectionLabelMap(item.sections ?? []);
  let hasOtp = false;
  let hasNotesField = false;
  const fieldsOut: VaultFieldMeta[] = [];

  for (const f of item.fields ?? []) {
    const fid = f.id ?? "";
    if (fid === "notesPlain") hasNotesField = true;
    const label = f.title || fid;
    const canonicalType = sdkFieldTypeToCanonical(f.fieldType ?? "Text");
    if (canonicalType === "OTP" || f.details?.type === "Otp") {
      hasOtp = true;
    }
    const purpose = inferFieldPurpose(f);
    const secLabel = f.sectionId ? (sectionLabels.get(f.sectionId) ?? f.sectionId) : undefined;
    const hasValue = typeof f.value === "string" && f.value.length > 0;

    const meta: VaultFieldMeta = {
      label,
      type: canonicalType,
      concealed: isConcealedType(canonicalType),
      hasValue,
    };
    if (fid.length > 0) meta.id = fid;
    if (purpose !== undefined) meta.purpose = purpose;
    if (secLabel && secLabel.length > 0) meta.section = secLabel;
    fieldsOut.push(meta);
  }

  // Synthesize `notesPlain` metadata entry when SDK `item.notes` is populated
  // and not already represented in `item.fields`. Value is NEVER included.
  if (!hasNotesField && typeof item.notes === "string" && item.notes.length > 0) {
    fieldsOut.push({
      id: "notesPlain",
      label: "notesPlain",
      type: "STRING",
      purpose: "NOTES",
      concealed: false,
      hasValue: true,
    });
  }

  const out: VaultItemMetadata = {
    id: item.id,
    title: item.title ?? "",
    category: sdkCategoryToCanonical(item.category ?? ""),
    vault: { id: vaultRef.id, name: vaultRef.name },
    hasOtp,
    fields: fieldsOut,
  };

  if (Array.isArray(item.tags) && item.tags.length > 0) {
    const tags = item.tags.filter((t): t is string => typeof t === "string");
    if (tags.length > 0) out.tags = tags;
  }
  const urls = (item.websites ?? [])
    .map((w) => w.url)
    .filter((u): u is string => typeof u === "string" && u.length > 0);
  if (urls.length > 0) out.urls = urls;

  const createdAt = formatTimestamp(item.createdAt);
  if (createdAt !== undefined) out.createdAt = createdAt;
  const updatedAt = formatTimestamp(item.updatedAt);
  if (updatedAt !== undefined) out.updatedAt = updatedAt;

  return out;
}

// ---------------------------------------------------------------------------
// Single-field reveal & OTP extraction (matching cli/parse.rs)
// ---------------------------------------------------------------------------

interface RevealCandidate {
  id: string;
  label: string;
  canonicalType: string;
  purpose?: string;
  sectionId?: string;
  sectionLabel?: string;
  value: string;
}

export function selectRevealedField(
  item: SdkItem,
  wantedField: string,
  wantedSection?: string,
): VaultRevealResponse {
  if (!item.id) {
    throw new VaultProviderError("UNAVAILABLE", "1Password item missing id");
  }
  const sectionLabels = buildSectionLabelMap(item.sections ?? []);
  const wanted = wantedField.trim();
  const wantedLower = wanted.toLowerCase();
  const secFilter = wantedSection?.trim() || undefined;
  const secFilterLower = secFilter?.toLowerCase();

  let hasNotesField = false;
  const candidates: RevealCandidate[] = [];
  for (const f of item.fields ?? []) {
    const fid = f.id ?? "";
    if (fid === "notesPlain") hasNotesField = true;
    const secLabel = f.sectionId ? (sectionLabels.get(f.sectionId) ?? f.sectionId) : undefined;
    candidates.push({
      id: fid,
      label: f.title || fid,
      canonicalType: sdkFieldTypeToCanonical(f.fieldType ?? "Text"),
      purpose: inferFieldPurpose(f),
      sectionId: f.sectionId,
      sectionLabel: secLabel,
      value: typeof f.value === "string" ? f.value : "",
    });
  }

  if (!hasNotesField && typeof item.notes === "string" && item.notes.length > 0) {
    candidates.push({
      id: "notesPlain",
      label: "notesPlain",
      canonicalType: "STRING",
      purpose: "NOTES",
      value: item.notes,
    });
  }

  const scoped = secFilter
    ? candidates.filter(
      (c) =>
        (c.sectionLabel !== undefined && c.sectionLabel.toLowerCase() === secFilterLower) ||
        (c.sectionId !== undefined && c.sectionId === secFilter),
    )
    : candidates;

  // 1. Exact field id match.
  const byId = scoped.filter((c) => c.id === wanted);
  let matched: RevealCandidate;
  if (byId.length === 1) {
    matched = byId[0];
  } else if (byId.length > 1) {
    throw new VaultProviderError(
      "CONFLICT",
      "Multiple fields match; specify `section` as well",
    );
  } else {
    // 2. Case-insensitive label or purpose match.
    const byLabel = scoped.filter(
      (c) =>
        c.label.toLowerCase() === wantedLower ||
        (c.purpose !== undefined && c.purpose.toLowerCase() === wantedLower),
    );
    if (byLabel.length === 0) {
      throw new VaultProviderError(
        "NOT_FOUND",
        "Requested field was not found on this item",
      );
    }
    if (byLabel.length > 1) {
      throw new VaultProviderError(
        "CONFLICT",
        "Multiple fields share that label; specify the field `id` or `section`",
      );
    }
    matched = byLabel[0];
  }

  const fieldOut: VaultRevealResponse["field"] = {
    label: matched.label || wanted,
    type: matched.canonicalType,
    value: matched.value,
  };
  if (matched.id.length > 0) fieldOut.id = matched.id;
  if (matched.sectionLabel && matched.sectionLabel.length > 0) {
    fieldOut.section = matched.sectionLabel;
  }

  return {
    itemId: item.id,
    vaultId: item.vaultId ?? "",
    field: fieldOut,
  };
}

export function extractOtpCode(item: SdkItem): string {
  for (const f of item.fields ?? []) {
    if (f.details?.type === "Otp") {
      const code = f.details.content?.code?.trim();
      if (code && code.length > 0) {
        return code;
      }
    }
  }
  throw new VaultProviderError(
    "NOT_FOUND",
    "No one-time password available for this item",
  );
}

// ---------------------------------------------------------------------------
// Create & Update SDK item builders (matching cli/args.rs)
// ---------------------------------------------------------------------------

function ensureSectionId(sections: SdkItemSection[], wanted: string): string {
  const lower = wanted.toLowerCase();
  for (const sec of sections) {
    if (
      (sec.title && sec.title.toLowerCase() === lower) ||
      sec.id === wanted
    ) {
      if (sec.id) return sec.id;
    }
  }
  const id = `section_${sections.length + 1}`;
  sections.push({ id, title: wanted });
  return id;
}

function buildNewSdkField(
  vf: ValidatedFieldWrite,
  canonicalCategory: string,
  sectionId: string | undefined,
  seqRef: { value: number },
): SdkItemField {
  const lower = vf.label.toLowerCase();
  let id: string;
  let fieldType: string;

  if (!sectionId && lower === "username") {
    id = "username";
    fieldType = vf.explicitSdkType ?? "Text";
  } else if (!sectionId && lower === "password") {
    id = "password";
    fieldType = vf.explicitSdkType ?? "Concealed";
  } else if (!sectionId && canonicalCategory === "API_CREDENTIAL" && lower === "credential") {
    id = "credential";
    fieldType = vf.explicitSdkType ?? "Concealed";
  } else {
    seqRef.value += 1;
    id = `field_${seqRef.value}`;
    fieldType = vf.explicitSdkType ?? "Text";
  }

  const out: SdkItemField = {
    id,
    title: vf.label,
    fieldType,
    value: vf.value,
  };
  if (sectionId) out.sectionId = sectionId;
  return out;
}

export function buildCreateParams(input: {
  vaultId: string;
  category: { sdk: string; canonical: string };
  title: string;
  url?: string;
  tags: string[];
  fields: ValidatedFieldWrite[];
  generatedPassword?: string;
}): SdkItemCreateParams {
  const sections: SdkItemSection[] = [];
  const fieldsOut: SdkItemField[] = [];
  const seqRef = { value: 0 };
  let notes = "";

  for (const vf of input.fields) {
    const lower = vf.label.toLowerCase();
    if (!vf.section && (vf.isNotes || lower === "notes" || lower === "notesplain")) {
      notes = vf.value;
      continue;
    }
    const secId = vf.section ? ensureSectionId(sections, vf.section) : undefined;
    fieldsOut.push(buildNewSdkField(vf, input.category.canonical, secId, seqRef));
  }

  if (input.generatedPassword !== undefined) {
    const existingPw = fieldsOut.find(
      (f) => !f.sectionId && (f.id === "password" || f.title.toLowerCase() === "password"),
    );
    if (existingPw) {
      existingPw.value = input.generatedPassword;
    } else {
      fieldsOut.push({
        id: "password",
        title: "password",
        fieldType: "Concealed",
        value: input.generatedPassword,
      });
    }
  }

  const params: SdkItemCreateParams = {
    vaultId: input.vaultId,
    category: input.category.sdk,
    title: input.title,
    fields: fieldsOut,
  };
  if (sections.length > 0) params.sections = sections;
  if (notes.length > 0) params.notes = notes;
  if (input.tags.length > 0) params.tags = input.tags;
  if (input.url) {
    params.websites = [
      {
        url: input.url,
        label: "website",
        autofillBehavior: "AnywhereOnWebsite",
      },
    ];
  }
  return params;
}

export function hasPasskeyOrUnsupportedField(item: SdkItem): boolean {
  return (item.fields ?? []).some((f) => {
    const t = (f.fieldType ?? "").toUpperCase();
    return t === "UNSUPPORTED" || t === "PASSKEY";
  });
}

export function patchSdkItem(
  existing: SdkItem,
  patch: {
    title?: string;
    url?: string;
    tags?: string[];
    fields: ValidatedFieldWrite[];
    generatedPassword?: string;
  },
): SdkItem {
  // Refuse `items.put()` on items with Passkeys / Unsupported fields (P0 T7 finding #4).
  if (hasPasskeyOrUnsupportedField(existing)) {
    throw new VaultProviderError(
      "CONFLICT",
      "Cannot update fields on an item containing a passkey",
    );
  }

  const next: SdkItem = {
    ...existing,
    fields: (existing.fields ?? []).map((f) => ({ ...f })),
    sections: (existing.sections ?? []).map((s) => ({ ...s })),
    tags: [...(existing.tags ?? [])],
    websites: (existing.websites ?? []).map((w) => ({ ...w })),
    notes: existing.notes ?? "",
  };

  if (patch.title !== undefined) {
    next.title = patch.title;
  }

  if (patch.url !== undefined) {
    if (patch.url.trim().length === 0) {
      next.websites = [];
    } else if (next.websites.length > 0) {
      next.websites[0] = { ...next.websites[0], url: patch.url };
    } else {
      next.websites.push({
        url: patch.url,
        label: "website",
        autofillBehavior: "AnywhereOnWebsite",
      });
    }
  }

  if (patch.tags !== undefined) {
    next.tags = [...patch.tags];
  }

  const canonicalCategory = sdkCategoryToCanonical(next.category ?? "");
  const hasSeparateNotes = next.notes.length > 0 &&
    !next.fields.some((f) => f.id === "notesPlain");
  const seqRef = { value: next.fields.length + (hasSeparateNotes ? 1 : 0) };

  for (const vf of patch.fields) {
    const labelLower = vf.label.toLowerCase();
    if (!vf.section && (vf.isNotes || labelLower === "notes" || labelLower === "notesplain")) {
      next.notes = vf.value;
      const existingNotesField = next.fields.find(
        (ef) => !ef.sectionId && ef.id === "notesPlain",
      );
      if (existingNotesField) {
        existingNotesField.value = vf.value;
      }
      continue;
    }

    const sectionLabels = buildSectionLabelMap(next.sections);
    const wantedSecLower = vf.section?.toLowerCase();
    const matchedIdx = next.fields.findIndex((ef) => {
      const secMatches = !vf.section
        ? !ef.sectionId
        : (
          (ef.sectionId !== undefined && ef.sectionId === vf.section) ||
          (ef.sectionId !== undefined &&
            (sectionLabels.get(ef.sectionId) ?? "").toLowerCase() === wantedSecLower)
        );
      if (!secMatches) return false;
      const purpose = inferFieldPurpose(ef);
      return (
        ef.id === vf.label ||
        (ef.title && ef.title.toLowerCase() === labelLower) ||
        (purpose !== undefined && purpose.toLowerCase() === labelLower)
      );
    });

    if (matchedIdx >= 0) {
      next.fields[matchedIdx].value = vf.value;
      if (vf.explicitSdkType) {
        next.fields[matchedIdx].fieldType = vf.explicitSdkType;
      }
    } else {
      const secId = vf.section ? ensureSectionId(next.sections, vf.section) : undefined;
      next.fields.push(buildNewSdkField(vf, canonicalCategory, secId, seqRef));
    }
  }

  if (patch.generatedPassword !== undefined) {
    const existingPw = next.fields.find(
      (ef) => !ef.sectionId && (ef.id === "password" || ef.title.toLowerCase() === "password"),
    );
    if (existingPw) {
      existingPw.value = patch.generatedPassword;
    } else {
      next.fields.push({
        id: "password",
        title: "password",
        fieldType: "Concealed",
        value: patch.generatedPassword,
      });
    }
  }

  return next;
}

export type { VaultFieldWrite };
