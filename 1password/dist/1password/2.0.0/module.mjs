// ../../engine/module/dist/src/index.js
var ModuleError = class extends Error {
  code;
  retryAfterMs;
  rule;
  constructor(code, message, options) {
    super(message);
    this.name = "ModuleError";
    this.code = code;
    if (options?.retryAfterMs !== void 0)
      this.retryAfterMs = options.retryAfterMs;
    if (options?.rule !== void 0)
      this.rule = options.rule;
  }
};
function defineModule(spec) {
  return {
    spec,
    implement: (handlers) => ({ ...handlers, spec })
  };
}

// src/fold.ts
function isAscii(code) {
  return code <= 127;
}
function isAsciiAlpha(code) {
  return code >= 65 && code <= 90 || code >= 97 && code <= 122;
}
function isCombiningDiacritic(code) {
  return code >= 768 && code <= 879;
}
function foldBase(input) {
  let out = "";
  let prevAsciiLatin = false;
  for (const ch of input.toLowerCase()) {
    switch (ch) {
      case "\xDF":
        out += "ss";
        prevAsciiLatin = true;
        break;
      case "\xE6":
        out += "ae";
        prevAsciiLatin = true;
        break;
      case "\u0153":
        out += "oe";
        prevAsciiLatin = true;
        break;
      case "\xF8":
        out += "o";
        prevAsciiLatin = true;
        break;
      case "\u0142":
        out += "l";
        prevAsciiLatin = true;
        break;
      case "\u0451":
        out += "\u0435";
        prevAsciiLatin = false;
        break;
      default: {
        const code = ch.codePointAt(0);
        if (prevAsciiLatin && isCombiningDiacritic(code)) {
          break;
        }
        if (isAscii(code)) {
          out += ch;
          prevAsciiLatin = isAsciiAlpha(code);
          break;
        }
        const nfd = ch.normalize("NFD");
        let firstDone = false;
        for (const piece of nfd) {
          const pCode = piece.codePointAt(0);
          if (!firstDone) {
            firstDone = true;
            out += piece;
            prevAsciiLatin = isAsciiAlpha(pCode);
          } else {
            if (prevAsciiLatin && isCombiningDiacritic(pCode)) continue;
            out += piece;
          }
        }
      }
    }
  }
  return out;
}
function foldGerman(input) {
  let expanded = "";
  for (const ch of input.toLowerCase()) {
    if (ch === "\xE4") expanded += "ae";
    else if (ch === "\xF6") expanded += "oe";
    else if (ch === "\xFC") expanded += "ue";
    else expanded += ch;
  }
  return foldBase(expanded);
}
var FoldedQuery = class _FoldedQuery {
  rawBase;
  rawGerman;
  tokens;
  constructor(rawBase, rawGerman, tokens) {
    this.rawBase = rawBase;
    this.rawGerman = rawGerman;
    this.tokens = tokens;
  }
  static parse(query) {
    const trimmed = query.trim();
    if (trimmed.length === 0) return null;
    const tokens = [];
    for (const tok of trimmed.split(/\s+/)) {
      if (!tok) continue;
      const b = foldBase(tok);
      const g = foldGerman(tok);
      if (b.length > 0) tokens.push([b, g]);
    }
    if (tokens.length === 0) return null;
    return new _FoldedQuery(foldBase(trimmed), foldGerman(trimmed), tokens);
  }
  matchesText(haystack) {
    const hb = foldBase(haystack);
    const hg = foldGerman(haystack);
    return this.tokens.every(
      ([tb, tg]) => hb.includes(tb) || hg.includes(tg) || hb.includes(tg) || hg.includes(tb)
    );
  }
  matchesFields(fields) {
    const folded = [];
    for (const s of fields) {
      if (s.length > 0) folded.push([foldBase(s), foldGerman(s)]);
    }
    return this.tokens.every(
      ([tb, tg]) => folded.some(
        ([hb, hg]) => hb.includes(tb) || hg.includes(tg) || hb.includes(tg) || hg.includes(tb)
      )
    );
  }
  matchTier(text) {
    const fb = foldBase(text);
    const fg = foldGerman(text);
    if (fb === this.rawBase || fg === this.rawGerman) return 0;
    if (fb.startsWith(this.rawBase) || fg.startsWith(this.rawGerman)) return 1;
    return 2;
  }
};

// src/connect.ts
var NATIVE_ID_RE = /^[A-Za-z0-9._-]{1,512}$/;
function hasControlChar(s) {
  return /\p{Cc}/u.test(s);
}
function validateNativeId(raw, fieldName) {
  const trimmed = raw.trim();
  if (!NATIVE_ID_RE.test(trimmed) || trimmed === "." || trimmed === "..") {
    throw new ModuleError("INVALID_INPUT", `Invalid ${fieldName} identifier.`);
  }
  return trimmed;
}
function normalizeBearerToken(raw) {
  const trimmed = raw.trim();
  const bare = trimmed.toLowerCase().startsWith("bearer ") ? trimmed.slice(7).trim() : trimmed;
  if (bare.length < 8 || bare.length > 8192 || /\s/.test(bare) || hasControlChar(bare)) {
    throw new ModuleError("UNAUTHORIZED", "1Password Connect access token is missing or malformed.");
  }
  return bare;
}
function mapHttpStatus(status, retryAfterHeader) {
  if (status === 400 || status === 422) {
    return new ModuleError("INVALID_INPUT", "1Password Connect rejected the request parameters.");
  }
  if (status === 401) {
    return new ModuleError("UNAUTHORIZED", "Invalid or expired 1Password Connect access token.");
  }
  if (status === 403) {
    return new ModuleError("FORBIDDEN", "1Password Connect token lacks permission for this vault or action.");
  }
  if (status === 404) {
    return new ModuleError("NOT_FOUND", "Requested 1Password vault, item, or field was not found.");
  }
  if (status === 409) {
    return new ModuleError("CONFLICT", "1Password item conflict; retry with the latest item state.");
  }
  if (status === 429) {
    const sec = retryAfterHeader ? Number.parseInt(retryAfterHeader, 10) : Number.NaN;
    const retryAfterMs = Number.isFinite(sec) && sec > 0 ? sec * 1e3 : void 0;
    return new ModuleError(
      "RATE_LIMITED",
      "1Password Connect rate limit reached. Try again later.",
      retryAfterMs !== void 0 ? { retryAfterMs } : void 0
    );
  }
  return new ModuleError("UNAVAILABLE", `1Password Connect is unavailable (HTTP ${status}).`);
}
async function connectRequest(connectHost, rawToken, opts) {
  const token = normalizeBearerToken(rawToken);
  const url = `https://${connectHost}${opts.path}`;
  const headers = {
    authorization: `Bearer ${token}`,
    accept: "application/json"
  };
  let bodyStr;
  if (opts.body !== void 0) {
    headers["content-type"] = "application/json";
    bodyStr = JSON.stringify(opts.body);
  }
  let res;
  try {
    res = await fetch(url, {
      method: opts.method,
      headers,
      ...bodyStr !== void 0 ? { body: bodyStr } : {}
    });
  } catch {
    throw new ModuleError("UNAVAILABLE", "Could not reach the configured 1Password Connect server.");
  }
  if (!res.ok) {
    throw mapHttpStatus(res.status, res.headers.get("retry-after"));
  }
  if (res.status === 204) {
    return void 0;
  }
  const text = await res.text();
  if (!text.trim()) {
    return void 0;
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new ModuleError("UNAVAILABLE", "1Password Connect returned malformed JSON.");
  }
}
var CREATE_CATEGORY_MAP = {
  login: "LOGIN",
  password: "PASSWORD",
  "secure note": "SECURE_NOTE",
  "api credential": "API_CREDENTIAL",
  "credit card": "CREDIT_CARD",
  identity: "IDENTITY",
  "bank account": "BANK_ACCOUNT",
  database: "DATABASE",
  "email account": "EMAIL_ACCOUNT",
  membership: "MEMBERSHIP",
  passport: "PASSPORT",
  server: "SERVER",
  "software license": "SOFTWARE_LICENSE",
  "ssh key": "SSH_KEY",
  "wireless router": "WIRELESS_ROUTER"
};
function normalizeCategoryKey(raw) {
  return raw.trim().toLowerCase().replace(/[-_]/g, " ").split(/\s+/).filter(Boolean).join(" ");
}
function normalizeCategoryForWrite(raw) {
  const key = normalizeCategoryKey(raw);
  if (key.includes("passkey")) {
    throw new ModuleError("UNSUPPORTED", "Passkey writes are not supported by this 1Password connector.");
  }
  const hit = CREATE_CATEGORY_MAP[key];
  if (!hit) {
    throw new ModuleError(
      "INVALID_INPUT",
      "Unsupported 1Password item category; use login, password, secure_note, or api_credential."
    );
  }
  return hit;
}
function canonicalCategory(raw) {
  if (!raw) return "LOGIN";
  const trimmed = raw.trim();
  if (!trimmed) return "LOGIN";
  return trimmed.toUpperCase();
}
var WRITE_KIND_TO_CONNECT_TYPE = {
  text: "STRING",
  string: "STRING",
  notes: "STRING",
  password: "CONCEALED",
  concealed: "CONCEALED",
  url: "URL",
  email: "EMAIL",
  otp: "OTP",
  totp: "OTP",
  phone: "PHONE",
  date: "DATE",
  menu: "MENU",
  address: "ADDRESS",
  month_year: "MONTH_YEAR",
  sshkey: "SSHKEY",
  reference: "REFERENCE"
};
function normalizeFieldKindToConnectType(kind, concealed) {
  if (kind) {
    const key = kind.trim().toLowerCase();
    if (key.includes("passkey")) {
      throw new ModuleError("UNSUPPORTED", "Passkey fields are not supported by this 1Password connector.");
    }
    if (Object.hasOwn(WRITE_KIND_TO_CONNECT_TYPE, key)) {
      return WRITE_KIND_TO_CONNECT_TYPE[key];
    }
  }
  return concealed ? "CONCEALED" : "STRING";
}
function isConcealedFieldType(type) {
  const u = type.toUpperCase();
  return u === "CONCEALED" || u === "OTP" || u === "SSHKEY" || u === "CREDIT_CARD_NUMBER";
}
function hasPasskeyOrUnsupportedField(item) {
  if (typeof item.category === "string" && item.category.toLowerCase().includes("passkey")) {
    return true;
  }
  return (item.fields ?? []).some((f) => {
    const t = (f.type ?? "").toUpperCase();
    return t === "UNSUPPORTED" || t === "PASSKEY";
  });
}
function mapConnectVaults(raw) {
  if (!Array.isArray(raw)) {
    throw new ModuleError("UNAVAILABLE", "1Password Connect returned an unexpected vault list.");
  }
  const out = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const v = entry;
    if (typeof v.id !== "string" || !v.id.trim()) continue;
    const id = v.id.trim();
    const name = (typeof v.name === "string" && v.name.trim() ? v.name.trim() : id).slice(0, 200);
    out.push({ id, name });
  }
  return out;
}
function mapConnectItemSummary(item, fallbackVaultId) {
  if (typeof item.id !== "string" || !item.id.trim()) return null;
  const state = (item.state ?? "").toUpperCase();
  if (state === "ARCHIVED" || state === "DELETED") return null;
  const vaultId = typeof item.vault?.id === "string" && item.vault.id.trim() ? item.vault.id.trim() : fallbackVaultId;
  const urls = (item.urls ?? []).map((u) => typeof u?.href === "string" ? u.href.trim() : "").filter((u) => u.length > 0).map((u) => u.slice(0, 500));
  const tags = (item.tags ?? []).filter((t) => typeof t === "string" && t.trim().length > 0).map((t) => t.trim().slice(0, 64));
  return {
    id: item.id.trim(),
    vaultId,
    title: (typeof item.title === "string" ? item.title : "").slice(0, 200),
    category: canonicalCategory(item.category).slice(0, 64),
    ...urls.length > 0 ? { urls } : {},
    ...tags.length > 0 ? { tags } : {}
  };
}
function filterAndRankItems(items, query, limit) {
  const fq = query ? FoldedQuery.parse(query) : null;
  if (!fq) {
    return { items: items.slice(0, limit), truncated: items.length > limit };
  }
  const ranked = [];
  for (let idx = 0; idx < items.length; idx++) {
    const item = items[idx];
    let tier;
    if (fq.matchesText(item.title)) {
      tier = fq.matchTier(item.title);
    } else {
      const fields = [item.title, item.category, ...item.tags ?? [], ...item.urls ?? []];
      if (fq.matchesFields(fields)) tier = 3;
      else continue;
    }
    ranked.push({ tier, idx, item });
  }
  ranked.sort((a, b) => a.tier - b.tier || a.idx - b.idx);
  return {
    items: ranked.slice(0, limit).map((r) => r.item),
    truncated: ranked.length > limit
  };
}
function buildSectionLabelMap(sections) {
  const map = /* @__PURE__ */ new Map();
  for (const s of sections ?? []) {
    if (typeof s?.id === "string" && s.id.trim()) {
      const id = s.id.trim();
      const label = typeof s.label === "string" && s.label.trim() ? s.label.trim() : id;
      map.set(id, label);
    }
  }
  return map;
}
function mapConnectItemMetadata(item, fallbackVaultId) {
  if (typeof item.id !== "string" || !item.id.trim()) {
    throw new ModuleError("UNAVAILABLE", "1Password Connect item response is missing id.");
  }
  const vaultId = typeof item.vault?.id === "string" && item.vault.id.trim() ? item.vault.id.trim() : fallbackVaultId;
  const sectionLabels = buildSectionLabelMap(item.sections);
  const fields = [];
  for (let idx = 0; idx < (item.fields ?? []).length; idx++) {
    const f = item.fields[idx];
    const id = (typeof f.id === "string" && f.id.trim() ? f.id.trim() : `field_${idx + 1}`).slice(0, 128);
    const label = (typeof f.label === "string" && f.label.trim() ? f.label.trim() : id).slice(0, 200);
    const kind = (typeof f.type === "string" && f.type.trim() ? f.type.trim().toUpperCase() : "STRING").slice(
      0,
      64
    );
    const secId = typeof f.section?.id === "string" && f.section.id.trim() ? f.section.id.trim() : null;
    const section = secId ? (sectionLabels.get(secId) ?? secId).slice(0, 200) : null;
    fields.push({
      id,
      label,
      section,
      kind,
      concealed: isConcealedFieldType(kind)
    });
  }
  const urls = (item.urls ?? []).map((u) => typeof u?.href === "string" ? u.href.trim() : "").filter((u) => u.length > 0).map((u) => u.slice(0, 500));
  const tags = (item.tags ?? []).filter((t) => typeof t === "string" && t.trim().length > 0).map((t) => t.trim().slice(0, 64));
  return {
    id: item.id.trim(),
    vaultId,
    title: (typeof item.title === "string" ? item.title : "").slice(0, 200),
    category: canonicalCategory(item.category).slice(0, 64),
    fields,
    ...urls.length > 0 ? { urls } : {},
    ...tags.length > 0 ? { tags } : {}
  };
}
function selectRevealedConnectField(item, wantedField, wantedSection) {
  const sectionLabels = buildSectionLabelMap(item.sections);
  const wanted = wantedField.trim();
  const wantedLower = wanted.toLowerCase();
  const secFilter = wantedSection?.trim() || void 0;
  const secFilterLower = secFilter?.toLowerCase();
  const candidates = (item.fields ?? []).map((f, idx) => {
    const id = typeof f.id === "string" && f.id.trim() ? f.id.trim() : `field_${idx + 1}`;
    const label = typeof f.label === "string" && f.label.trim() ? f.label.trim() : id;
    const purpose = typeof f.purpose === "string" && f.purpose.trim() ? f.purpose.trim() : void 0;
    const sectionId = typeof f.section?.id === "string" && f.section.id.trim() ? f.section.id.trim() : void 0;
    const sectionLabel = sectionId ? sectionLabels.get(sectionId) ?? sectionId : void 0;
    const value = typeof f.value === "string" ? f.value : "";
    return { id, label, purpose, sectionId, sectionLabel, value };
  });
  const scoped = secFilter ? candidates.filter(
    (c) => c.sectionLabel !== void 0 && c.sectionLabel.toLowerCase() === secFilterLower || c.sectionId !== void 0 && c.sectionId === secFilter
  ) : candidates;
  const byId = scoped.filter((c) => c.id === wanted);
  let matched = byId.length === 1 ? byId[0] : void 0;
  if (byId.length > 1) {
    throw new ModuleError("CONFLICT", "Multiple fields match that id; specify section as well.");
  }
  if (!matched) {
    const byLabel = scoped.filter(
      (c) => c.label.toLowerCase() === wantedLower || c.purpose !== void 0 && c.purpose.toLowerCase() === wantedLower
    );
    if (byLabel.length === 0) {
      throw new ModuleError("NOT_FOUND", "Requested field was not found on this item.");
    }
    if (byLabel.length > 1) {
      throw new ModuleError("CONFLICT", "Multiple fields share that label; specify field id or section.");
    }
    matched = byLabel[0];
  }
  return {
    field: (matched.label || wanted).slice(0, 200),
    value: matched.value.slice(0, 1e4)
  };
}
var BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function decodeBase32(raw) {
  const clean = raw.toUpperCase().replace(/[\s=-]+/g, "");
  if (!clean) return null;
  let bits = 0;
  let value = 0;
  const out = [];
  for (let i = 0; i < clean.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(clean[i]);
    if (idx === -1) return null;
    value = value << 5 | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push(value >>> bits & 255);
    }
  }
  return new Uint8Array(out);
}
async function computeTotpFromUri(uri, nowMs) {
  let secretB32 = uri.trim();
  let digits = 6;
  let period = 30;
  let algorithm = "SHA-1";
  if (secretB32.toLowerCase().startsWith("otpauth://")) {
    let parsed;
    try {
      parsed = new URL(secretB32);
    } catch {
      return null;
    }
    const s = parsed.searchParams.get("secret");
    if (!s) return null;
    secretB32 = s;
    const d = Number.parseInt(parsed.searchParams.get("digits") ?? "6", 10);
    if (d === 6 || d === 8) digits = d;
    const p = Number.parseInt(parsed.searchParams.get("period") ?? "30", 10);
    if (Number.isInteger(p) && p >= 10 && p <= 300) period = p;
    const alg = (parsed.searchParams.get("algorithm") ?? "SHA1").toUpperCase();
    if (alg === "SHA256" || alg === "SHA-256") algorithm = "SHA-256";
    else if (alg === "SHA512" || alg === "SHA-512") algorithm = "SHA-512";
  }
  const keyBytes = decodeBase32(secretB32);
  if (!keyBytes || keyBytes.byteLength === 0) return null;
  const periodMs = period * 1e3;
  const counter = Math.floor(nowMs / periodMs);
  const msg = new Uint8Array(8);
  let c = counter;
  for (let i = 7; i >= 0; i--) {
    msg[i] = c & 255;
    c = Math.floor(c / 256);
  }
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: algorithm }, false, ["sign"]);
  const hmac = new Uint8Array(await crypto.subtle.sign("HMAC", key, msg));
  const offset = hmac[hmac.length - 1] & 15;
  const bin = (hmac[offset] & 127) << 24 | (hmac[offset + 1] & 255) << 16 | (hmac[offset + 2] & 255) << 8 | hmac[offset + 3] & 255;
  const code = String(bin % 10 ** digits).padStart(digits, "0");
  const expiresAt = new Date((counter + 1) * periodMs).toISOString().replace(/\.000Z$/, "Z");
  return { code, expiresAt };
}
async function extractConnectOtp(item, wantedField) {
  const otpFields = (item.fields ?? []).filter((f) => (f.type ?? "").toUpperCase() === "OTP");
  if (otpFields.length === 0) {
    throw new ModuleError("NOT_FOUND", "No one-time password available for this item.");
  }
  let target = otpFields[0];
  if (wantedField?.trim()) {
    const w = wantedField.trim();
    const wl = w.toLowerCase();
    const hit = otpFields.find((f) => f.id === w || (f.label ?? "").toLowerCase() === wl);
    if (!hit) {
      throw new ModuleError("NOT_FOUND", "Requested OTP field was not found on this item.");
    }
    target = hit;
  }
  const nowMs = Date.now();
  if (typeof target.totp === "string" && target.totp.trim().length > 0) {
    const nextSlotMs = (Math.floor(nowMs / 3e4) + 1) * 3e4;
    return {
      code: target.totp.trim().slice(0, 32),
      expiresAt: new Date(nextSlotMs).toISOString().replace(/\.000Z$/, "Z")
    };
  }
  if (typeof target.value === "string" && target.value.trim().length > 0) {
    const computed = await computeTotpFromUri(target.value, nowMs);
    if (computed) return computed;
  }
  throw new ModuleError("NOT_FOUND", "No valid one-time password code available for this item.");
}
var LETTERS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
var DIGITS = "0123456789";
var SYMBOLS = "!@#$%^&*()-_=+[]{}|;:,.<>?";
function randomIndex(maxExclusive) {
  const limit = Math.floor(4294967296 / maxExclusive) * maxExclusive;
  const buf = new Uint32Array(1);
  for (; ; ) {
    crypto.getRandomValues(buf);
    if (buf[0] < limit) return buf[0] % maxExclusive;
  }
}
function generateRandomPassword(opts) {
  const length = Math.min(128, Math.max(8, opts.length ?? 24));
  const includeSymbols = opts.symbols !== false;
  const sets = includeSymbols ? [LETTERS, DIGITS, SYMBOLS] : [LETTERS, DIGITS];
  const alphabet = sets.join("");
  const chars = [];
  for (const s of sets) chars.push(s[randomIndex(s.length)]);
  while (chars.length < length) chars.push(alphabet[randomIndex(alphabet.length)]);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomIndex(i + 1);
    const tmp = chars[i];
    chars[i] = chars[j];
    chars[j] = tmp;
  }
  return chars.join("");
}
function ensureConnectSectionId(sections, wanted) {
  const lower = wanted.toLowerCase();
  for (const s of sections) {
    if (s.id && (s.id === wanted || (s.label ?? "").toLowerCase() === lower)) {
      return s.id;
    }
  }
  const id = `section_${sections.length + 1}`;
  sections.push({ id, label: wanted });
  return id;
}
function buildCreateConnectItem(input) {
  const category = normalizeCategoryForWrite(input.category);
  const sections = [];
  const fields = [];
  let seq = 0;
  if (input.username !== void 0) {
    fields.push({
      id: "username",
      type: "STRING",
      purpose: "USERNAME",
      label: "username",
      value: input.username
    });
  }
  const effectivePassword = input.generatedPassword ?? input.password;
  if (effectivePassword !== void 0) {
    fields.push({
      id: "password",
      type: "CONCEALED",
      purpose: "PASSWORD",
      label: "password",
      value: effectivePassword
    });
  }
  if (input.notes !== void 0) {
    fields.push({
      id: "notesPlain",
      type: "STRING",
      purpose: "NOTES",
      label: "notesPlain",
      value: input.notes
    });
  }
  for (const fw of input.fields ?? []) {
    const secId = fw.section?.trim() ? ensureConnectSectionId(sections, fw.section.trim()) : void 0;
    const type = normalizeFieldKindToConnectType(fw.kind, fw.concealed);
    const labelLower = fw.label.trim().toLowerCase();
    const purpose = !secId && labelLower === "username" ? "USERNAME" : !secId && labelLower === "password" ? "PASSWORD" : !secId && (labelLower === "notes" || labelLower === "notesplain") ? "NOTES" : void 0;
    const id = fw.id?.trim() || (purpose === "USERNAME" ? "username" : purpose === "PASSWORD" ? "password" : purpose === "NOTES" ? "notesPlain" : `field_${++seq}`);
    const existingIdx = fields.findIndex((ef) => ef.id === id && (ef.section?.id ?? void 0) === secId);
    const nextField = {
      id,
      type,
      label: fw.label.trim(),
      value: fw.value,
      ...purpose ? { purpose } : {},
      ...secId ? { section: { id: secId } } : {}
    };
    if (existingIdx >= 0) fields[existingIdx] = nextField;
    else fields.push(nextField);
  }
  const urls = input.urls && input.urls.length > 0 ? input.urls.map((href, i) => ({
    label: i === 0 ? "website" : `website_${i + 1}`,
    primary: i === 0,
    href
  })) : void 0;
  return {
    vault: { id: input.vaultId },
    title: input.title.trim(),
    category,
    fields,
    ...sections.length > 0 ? { sections } : {},
    ...urls ? { urls } : {},
    ...input.tags && input.tags.length > 0 ? { tags: [...input.tags] } : {}
  };
}
function patchConnectItem(existing, patch) {
  if (hasPasskeyOrUnsupportedField(existing)) {
    throw new ModuleError("CONFLICT", "Cannot update an item containing a passkey or unsupported field.");
  }
  if (patch.category !== void 0) {
    normalizeCategoryForWrite(patch.category);
  }
  const sections = (existing.sections ?? []).map((s) => ({ ...s }));
  const fields = (existing.fields ?? []).map((f) => ({
    ...f,
    ...f.section ? { section: { ...f.section } } : {}
  }));
  let seq = fields.length;
  const upsertField = (fw, forcedPurpose) => {
    const secName = fw.section?.trim() || void 0;
    const secId = secName ? ensureConnectSectionId(sections, secName) : void 0;
    const sectionLabels = buildSectionLabelMap(sections);
    const labelLower = fw.label.trim().toLowerCase();
    const matchedIdx = fields.findIndex((ef) => {
      const efSecId = ef.section?.id;
      const secMatch = !secName ? !efSecId : efSecId === secId || efSecId === secName || efSecId !== void 0 && (sectionLabels.get(efSecId) ?? "").toLowerCase() === secName.toLowerCase();
      if (!secMatch) return false;
      if (fw.id && ef.id === fw.id) return true;
      if (forcedPurpose && ef.purpose === forcedPurpose) return true;
      return ef.id === fw.label.trim() || (ef.label ?? "").toLowerCase() === labelLower || ef.purpose !== void 0 && ef.purpose.toLowerCase() === labelLower;
    });
    if (matchedIdx >= 0) {
      const prev = fields[matchedIdx];
      fields[matchedIdx] = {
        ...prev,
        value: fw.value,
        ...fw.kind !== void 0 || fw.concealed !== void 0 ? { type: normalizeFieldKindToConnectType(fw.kind, fw.concealed) } : {}
      };
    } else {
      const id = fw.id?.trim() || (forcedPurpose === "USERNAME" ? "username" : forcedPurpose === "PASSWORD" ? "password" : forcedPurpose === "NOTES" ? "notesPlain" : `field_${++seq}`);
      fields.push({
        id,
        type: normalizeFieldKindToConnectType(fw.kind, fw.concealed),
        label: fw.label.trim(),
        value: fw.value,
        ...forcedPurpose ? { purpose: forcedPurpose } : {},
        ...secId ? { section: { id: secId } } : {}
      });
    }
  };
  if (patch.username !== void 0) {
    upsertField({ id: "username", label: "username", value: patch.username, kind: "text" }, "USERNAME");
  }
  const effectivePassword = patch.generatedPassword ?? patch.password;
  if (effectivePassword !== void 0) {
    upsertField({ id: "password", label: "password", value: effectivePassword, kind: "concealed" }, "PASSWORD");
  }
  if (patch.notes !== void 0) {
    upsertField({ id: "notesPlain", label: "notesPlain", value: patch.notes, kind: "text" }, "NOTES");
  }
  for (const fw of patch.fields ?? []) {
    upsertField(fw);
  }
  return {
    ...existing,
    ...patch.title !== void 0 ? { title: patch.title.trim() } : {},
    ...patch.category !== void 0 ? { category: normalizeCategoryForWrite(patch.category) } : {},
    ...patch.urls !== void 0 ? {
      urls: patch.urls.map((href, i) => ({
        label: i === 0 ? "website" : `website_${i + 1}`,
        primary: i === 0,
        href
      }))
    } : {},
    ...patch.tags !== void 0 ? { tags: [...patch.tags] } : {},
    sections,
    fields
  };
}

// module.ts
var m = defineModule({
  id: "1password",
  version: "2.0.0",
  api: 1,
  name: "1Password",
  summary: "1Password vault via Connect REST API: metadata reads (values stripped), single-field reveal/OTP, create, update, archive.",
  license: "Apache-2.0",
  scopeKinds: ["person"],
  provides: {
    "vault@1": {
      ops: ["vaults", "items", "item", "create", "update", "archive", "reveal", "otp"],
      features: ["generate_password", "sections", "tags"]
    }
  },
  settings: {
    type: "object",
    properties: {
      connectHost: {
        type: "string",
        format: "hostname",
        title: "1Password Connect server hostname",
        description: "HTTPS hostname of your 1Password Connect server (port 443)."
      }
    },
    required: ["connectHost"],
    additionalProperties: false
  },
  secrets: {
    token: {
      label: "1Password Connect access token",
      kind: "password",
      exposed: true
    }
  },
  egress: [{ host: "@connectHost" }],
  hooks: ["verify"]
});
var module_default = m.implement({
  ops: {
    "vault@1": {
      async vaults(_input, ctx) {
        const raw = await connectRequest(ctx.instance.settings.connectHost, ctx.secret("token"), {
          method: "GET",
          path: "/v1/vaults"
        });
        return { vaults: mapConnectVaults(raw) };
      },
      async items(input, ctx) {
        const vaultId = validateNativeId(input.vaultId, "vaultId");
        const raw = await connectRequest(ctx.instance.settings.connectHost, ctx.secret("token"), {
          method: "GET",
          path: `/v1/vaults/${encodeURIComponent(vaultId)}/items`
        });
        if (!Array.isArray(raw)) {
          throw new ModuleError("UNAVAILABLE", "1Password Connect returned an unexpected item list.");
        }
        const summaries = [];
        for (const entry of raw) {
          if (!entry || typeof entry !== "object") continue;
          const mapped = mapConnectItemSummary(entry, vaultId);
          if (mapped) summaries.push(mapped);
        }
        return filterAndRankItems(summaries, input.query, input.limit);
      },
      async item(input, ctx) {
        const vaultId = validateNativeId(input.vaultId, "vaultId");
        const itemId = validateNativeId(input.itemId, "itemId");
        const raw = await connectRequest(ctx.instance.settings.connectHost, ctx.secret("token"), {
          method: "GET",
          path: `/v1/vaults/${encodeURIComponent(vaultId)}/items/${encodeURIComponent(itemId)}`
        });
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          throw new ModuleError("UNAVAILABLE", "1Password Connect returned an unexpected item payload.");
        }
        return mapConnectItemMetadata(raw, vaultId);
      },
      async create(input, ctx) {
        const vaultId = validateNativeId(input.vaultId, "vaultId");
        const generatedPassword = input.generatePassword ? generateRandomPassword(input.generatePassword) : void 0;
        const payload = buildCreateConnectItem({
          vaultId,
          title: input.title,
          category: input.category,
          username: input.username,
          password: input.password,
          generatedPassword,
          notes: input.notes,
          fields: input.fields,
          urls: input.urls,
          tags: input.tags
        });
        const created = await connectRequest(
          ctx.instance.settings.connectHost,
          ctx.secret("token"),
          {
            method: "POST",
            path: `/v1/vaults/${encodeURIComponent(vaultId)}/items`,
            body: payload
          }
        );
        if (!created || typeof created.id !== "string" || !created.id.trim()) {
          throw new ModuleError("UNAVAILABLE", "1Password Connect did not return an id for the created item.");
        }
        return {
          id: created.id.trim(),
          vaultId: typeof created.vault?.id === "string" && created.vault.id.trim() ? created.vault.id.trim() : vaultId
        };
      },
      async update(input, ctx) {
        const vaultId = validateNativeId(input.vaultId, "vaultId");
        const itemId = validateNativeId(input.itemId, "itemId");
        if (input.title === void 0 && input.category === void 0 && input.username === void 0 && input.password === void 0 && input.generatePassword === void 0 && input.notes === void 0 && input.fields === void 0 && input.urls === void 0 && input.tags === void 0) {
          throw new ModuleError(
            "INVALID_INPUT",
            "Provide at least one change: title, category, username, password, generatePassword, notes, fields, urls, or tags."
          );
        }
        const existing = await connectRequest(
          ctx.instance.settings.connectHost,
          ctx.secret("token"),
          {
            method: "GET",
            path: `/v1/vaults/${encodeURIComponent(vaultId)}/items/${encodeURIComponent(itemId)}`
          }
        );
        if (!existing || typeof existing !== "object" || Array.isArray(existing)) {
          throw new ModuleError("UNAVAILABLE", "1Password Connect returned an unexpected item payload.");
        }
        const generatedPassword = input.generatePassword ? generateRandomPassword(input.generatePassword) : void 0;
        const patched = patchConnectItem(existing, {
          title: input.title,
          category: input.category,
          username: input.username,
          password: input.password,
          generatedPassword,
          notes: input.notes,
          fields: input.fields,
          urls: input.urls,
          tags: input.tags
        });
        const updated = await connectRequest(
          ctx.instance.settings.connectHost,
          ctx.secret("token"),
          {
            method: "PUT",
            path: `/v1/vaults/${encodeURIComponent(vaultId)}/items/${encodeURIComponent(itemId)}`,
            body: patched
          }
        );
        return {
          id: typeof updated?.id === "string" && updated.id.trim() ? updated.id.trim() : itemId,
          vaultId: typeof updated?.vault?.id === "string" && updated.vault.id.trim() ? updated.vault.id.trim() : vaultId
        };
      },
      async archive(input, ctx) {
        const vaultId = validateNativeId(input.vaultId, "vaultId");
        const itemId = validateNativeId(input.itemId, "itemId");
        await connectRequest(ctx.instance.settings.connectHost, ctx.secret("token"), {
          method: "DELETE",
          path: `/v1/vaults/${encodeURIComponent(vaultId)}/items/${encodeURIComponent(itemId)}`
        });
        return { archived: true };
      },
      async reveal(input, ctx) {
        const vaultId = validateNativeId(input.vaultId, "vaultId");
        const itemId = validateNativeId(input.itemId, "itemId");
        const raw = await connectRequest(ctx.instance.settings.connectHost, ctx.secret("token"), {
          method: "GET",
          path: `/v1/vaults/${encodeURIComponent(vaultId)}/items/${encodeURIComponent(itemId)}`
        });
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          throw new ModuleError("UNAVAILABLE", "1Password Connect returned an unexpected item payload.");
        }
        return selectRevealedConnectField(raw, input.field, input.section);
      },
      async otp(input, ctx) {
        const vaultId = validateNativeId(input.vaultId, "vaultId");
        const itemId = validateNativeId(input.itemId, "itemId");
        const raw = await connectRequest(ctx.instance.settings.connectHost, ctx.secret("token"), {
          method: "GET",
          path: `/v1/vaults/${encodeURIComponent(vaultId)}/items/${encodeURIComponent(itemId)}`
        });
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          throw new ModuleError("UNAVAILABLE", "1Password Connect returned an unexpected item payload.");
        }
        return await extractConnectOtp(raw, input.field);
      }
    }
  },
  hooks: {
    async verify(_input, ctx) {
      const raw = await connectRequest(ctx.instance.settings.connectHost, ctx.secret("token"), {
        method: "GET",
        path: "/v1/vaults"
      });
      mapConnectVaults(raw);
    }
  }
});
export {
  module_default as default
};
