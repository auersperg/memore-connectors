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

// src/html.ts
var NAMED_ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "\u2013",
  mdash: "\u2014",
  hellip: "\u2026",
  bull: "\u2022",
  euro: "\u20AC",
  copy: "\xA9",
  auml: "\xE4",
  ouml: "\xF6",
  uuml: "\xFC",
  Auml: "\xC4",
  Ouml: "\xD6",
  Uuml: "\xDC",
  szlig: "\xDF"
};
function decodeEntities(raw) {
  return raw.replace(/&(?:#x([0-9a-fA-F]{1,6})|#([0-9]{1,7})|([a-zA-Z]{2,10}));/g, (full, hex, dec, name) => {
    if (hex) {
      const cp = Number.parseInt(hex, 16);
      if (cp >= 0 && cp <= 1114111 && (cp < 55296 || cp > 57343)) return String.fromCodePoint(cp);
      return full;
    }
    if (dec) {
      const cp = Number.parseInt(dec, 10);
      if (cp >= 0 && cp <= 1114111 && (cp < 55296 || cp > 57343)) return String.fromCodePoint(cp);
      return full;
    }
    if (name && Object.hasOwn(NAMED_ENTITIES, name)) {
      return NAMED_ENTITIES[name];
    }
    return full;
  });
}
function htmlToText(raw) {
  if (!raw) return "";
  let text = raw.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "").replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "").replace(/<br\s*\/?>/gi, "\n").replace(/<\/(?:p|div|li|tr|h[1-6]|blockquote)>/gi, "\n").replace(/<li\b[^>]*>/gi, "- ").replace(/<[^>]+>/g, "");
  text = decodeEntities(text);
  return text.replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").replace(/[ \t]{2,}/g, " ").trim();
}

// src/client.ts
var ZUMO_API_VERSION = "2.0.0";
var INVENTORY_TTL_MS = 5 * 60 * 1e3;
var WATCH_INVENTORY_TTL_MS = 24 * 60 * 60 * 1e3;
var DEFAULT_LIMIT = 25;
var MAX_LIMIT = 100;
var SNIPPET_CHARS = 240;
var MAX_BODY_CHARS = 16e3;
var MAX_BODY_BYTES = 26e3;
var MAX_CHAT_MSG_CHARS = 4e3;
var MAX_PUPILS = 32;
var MAX_ORGS = 32;
var MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
var MAX_SEEN_WATCH_IDS = 500;
var MAX_NOTIFY_PER_CALL = 50;
var MAX_OUTPUT_BYTES = 28e3;
var ITEM_NOTIFY_ID_RE = /^[A-Za-z0-9:_-]{1,64}$/;
var PLATFORMS = ["schoolfox", "wibi"];
function nowIso() {
  return (/* @__PURE__ */ new Date()).toISOString().replace(/\.\d{3}Z$/, "Z");
}
function applicationType(platform) {
  return platform === "wibi" ? "Wibi" : "SchoolFox";
}
function platformDisplayName(platform) {
  return platform === "wibi" ? "WiBi" : "SchoolFox";
}
function platformSecretKeys(platform) {
  return platform === "wibi" ? { user: "wibi_username", pass: "wibi_password", totp: "wibi_totp" } : { user: "schoolfox_username", pass: "schoolfox_password", totp: "schoolfox_totp" };
}
function validateSchoolId(raw, field) {
  if (typeof raw !== "string") {
    throw new ModuleError("INVALID_INPUT", `Invalid ${field} identifier.`);
  }
  const s = raw.trim();
  if (!s || s.length > 128 || !/^[A-Za-z0-9_-]+$/.test(s)) {
    throw new ModuleError("INVALID_INPUT", `Invalid ${field} identifier.`);
  }
  return s;
}
function validateAttachmentName(raw) {
  if (typeof raw !== "string") {
    throw new ModuleError("INVALID_INPUT", "Invalid attachment filename.");
  }
  if (!raw || raw === "." || raw === ".." || raw.length > 255 || raw.includes("/") || raw.includes("\\") || /[\x00-\x1f\x7f]/.test(raw)) {
    throw new ModuleError("INVALID_INPUT", "Invalid attachment filename.");
  }
  return raw;
}
function parseLimit(raw) {
  if (raw === void 0 || raw === null) return DEFAULT_LIMIT;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1 || raw > MAX_LIMIT) {
    throw new ModuleError("INVALID_INPUT", `limit must be an integer between 1 and ${MAX_LIMIT}.`);
  }
  return raw;
}
function parseSinceMs(raw) {
  if (raw === void 0 || raw === null) return null;
  if (typeof raw !== "string") {
    throw new ModuleError("INVALID_INPUT", "since must be YYYY-MM-DD or an ISO 8601 timestamp.");
  }
  const t = raw.trim();
  if (!t) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) {
    const ms2 = Date.parse(`${t}T00:00:00Z`);
    if (Number.isNaN(ms2)) throw new ModuleError("INVALID_INPUT", "Invalid since date.");
    return ms2;
  }
  if (!/^\d{4}-\d{2}-\d{2}T/.test(t)) {
    throw new ModuleError("INVALID_INPUT", "since must be YYYY-MM-DD or an ISO 8601 timestamp.");
  }
  const ms = Date.parse(t);
  if (Number.isNaN(ms)) throw new ModuleError("INVALID_INPUT", "Invalid since timestamp.");
  return ms;
}
var utf8Encoder = new TextEncoder();
function utf8ByteLen(str) {
  return utf8Encoder.encode(str).byteLength;
}
function clipText(str, maxChars, maxBytes = Number.POSITIVE_INFINITY) {
  const s = str || "";
  const chars = Array.from(s);
  if (chars.length <= maxChars && utf8ByteLen(s) <= maxBytes) return s;
  if (maxChars <= 1 || maxBytes <= 3) return "\u2026";
  let out = "";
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
  const lastSpace = out.lastIndexOf(" ");
  const cut = lastSpace > Math.floor(out.length * 0.6) ? out.slice(0, lastSpace) : out;
  return `${cut.trimEnd()}\u2026`;
}
function foldForSearch(raw) {
  return String(raw || "").replace(/ß/g, "ss").replace(/Ä/g, "Ae").replace(/Ö/g, "Oe").replace(/Ü/g, "Ue").replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}
function foldSimple(raw) {
  return String(raw || "").replace(/ß/g, "ss").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}
function parseQueryTokens(raw) {
  if (raw === void 0 || raw === null) return null;
  if (typeof raw !== "string" || Array.from(raw).length > 200) {
    throw new ModuleError("INVALID_INPUT", "query must be text up to 200 characters.");
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  return tokens.length ? { raw: trimmed, tokens } : null;
}
function matchesQuery(queryObj, fields) {
  if (!queryObj) return true;
  const haystackSimple = fields.map(foldSimple).join("\n");
  const haystackUmlaut = fields.map(foldForSearch).join("\n");
  for (const tok of queryObj.tokens) {
    const tSimple = foldSimple(tok);
    const tUmlaut = foldForSearch(tok);
    if (!haystackSimple.includes(tSimple) && !haystackUmlaut.includes(tUmlaut)) {
      return false;
    }
  }
  return true;
}
function buildSnippet(plain, queryObj, maxChars) {
  if (!plain) return "";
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
  return `\u2026${clipText(plain.slice(start), maxChars - 1)}`;
}
var utf8Decoder = new TextDecoder();
function decodeBase64UrlUtf8(input) {
  const clean = String(input || "").replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
  if (!clean || clean.length % 4 === 1) return null;
  const padded = clean + "=".repeat((4 - clean.length % 4) % 4);
  try {
    const bin = atob(padded);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return utf8Decoder.decode(bytes);
  } catch {
    return null;
  }
}
function extractUserIdFromJwt(token) {
  if (typeof token !== "string" || token.includes("{{")) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const payloadStr = decodeBase64UrlUtf8(parts[1]);
  if (!payloadStr) return null;
  let claims;
  try {
    const parsed = JSON.parse(payloadStr);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    claims = parsed;
  } catch {
    return null;
  }
  const keys = [
    "uid",
    "sub",
    "userId",
    "id",
    "nameid",
    "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/nameidentifier"
  ];
  for (const k of keys) {
    const raw = claims[k];
    if (typeof raw === "string") {
      const s = raw.trim();
      if (s && s.length <= 128 && /^[A-Za-z0-9_-]+$/.test(s)) return s;
    }
  }
  return null;
}
function mapHttpError(status, op) {
  if (status === 401) {
    return new ModuleError("UNAUTHORIZED", "School session expired or credentials were rejected.");
  }
  if (status === 403) {
    return new ModuleError("FORBIDDEN", "School platform denied access to this resource.");
  }
  if (status === 404) {
    return new ModuleError("NOT_FOUND", "Requested school item was not found.");
  }
  if (status === 429) {
    return new ModuleError("RATE_LIMITED", "School platform rate-limited the request; try again shortly.");
  }
  return new ModuleError(
    "UNAVAILABLE",
    `School platform returned HTTP ${status} for ${op}; the unofficial API may have changed.`
  );
}
function buildApiUrl(apiHost, path, query) {
  const cleanPath = path.replace(/^\/+/, "");
  const base = `https://${apiHost}/${cleanPath}`;
  if (!query || Object.keys(query).length === 0) return base;
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    params.set(k, v);
  }
  return `${base}?${params.toString()}`;
}
async function apiJson(ctx, opts) {
  const method = opts.method ?? "GET";
  const headers = {
    "zumo-api-version": ZUMO_API_VERSION,
    accept: "application/json"
  };
  if (opts.token) headers["x-zumo-auth"] = opts.token;
  let body;
  if (opts.json !== void 0) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(opts.json);
  }
  let res;
  try {
    res = await fetch(buildApiUrl(ctx.apiHost, opts.path, opts.query), {
      method,
      headers,
      ...body !== void 0 ? { body } : {}
    });
  } catch {
    throw new ModuleError("UNAVAILABLE", `Failed to reach school platform for ${opts.op}.`);
  }
  if (res.status < 200 || res.status >= 300) {
    throw mapHttpError(res.status, opts.op);
  }
  const text = await res.text();
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new ModuleError("UNAVAILABLE", `Unexpected JSON format from school platform for ${opts.op}.`);
  }
}
function parseLoginOutcome(data, final2fa) {
  const rec = data && typeof data === "object" ? data : {};
  const token = typeof rec.token === "string" ? rec.token.trim() : "";
  if (!token) {
    throw new ModuleError("UNAUTHORIZED", "School platform did not return a session token.");
  }
  const userObj = rec.user && typeof rec.user === "object" && !Array.isArray(rec.user) ? rec.user : null;
  let userId = typeof userObj?.id === "string" && userObj.id.trim() ? userObj.id.trim() : null;
  if (!userId) userId = extractUserIdFromJwt(token);
  if (!final2fa && userObj) {
    if (userObj.twoFactorAuthActive === true) {
      return { kind: "2fa_required", pendingToken: token, userId };
    }
    if (typeof userObj.twoFactorAuthStatus === "string" && userObj.twoFactorAuthStatus.toLowerCase() === "required") {
      return { kind: "2fa_setup_required" };
    }
  }
  return { kind: "authenticated", token, userId };
}
function parsePage(data, op) {
  if (Array.isArray(data)) {
    return {
      results: data.filter((r) => Boolean(r) && typeof r === "object"),
      count: data.length
    };
  }
  if (!data || typeof data !== "object" || !Array.isArray(data.results)) {
    throw new ModuleError("UNAVAILABLE", `Unexpected paged response from school platform for ${op}.`);
  }
  const rec = data;
  const results = rec.results.filter((r) => Boolean(r) && typeof r === "object");
  const count = typeof rec.count === "number" ? rec.count : results.length;
  return { results, count };
}
function parseInventoryPupils(rows, platform) {
  if (!Array.isArray(rows)) {
    throw new ModuleError("UNAVAILABLE", "Unexpected inventory format from school platform.");
  }
  const matchesPlatform = (row) => {
    const app = typeof row.applicationType === "string" ? row.applicationType.toLowerCase() : null;
    if (!app) return true;
    if (platform === "wibi") return app === "wibi";
    return app !== "wibi" && app !== "theresianum";
  };
  const extract = (filterPlatform) => {
    const out = [];
    const seenPairs = /* @__PURE__ */ new Set();
    for (const entry of rows) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const row = entry;
      if (filterPlatform && !matchesPlatform(row)) continue;
      const itemType = typeof row.itemType === "string" ? row.itemType : "";
      if (itemType && itemType.toLowerCase() !== "pupil") continue;
      if (row.isActive === false) continue;
      const pupilId = typeof row.pupilId === "string" && row.pupilId.trim() || typeof row.id === "string" && row.id.trim() || "";
      const classId = typeof row.schoolClassId === "string" ? row.schoolClassId.trim() : "";
      if (!pupilId || !classId) continue;
      const pairKey = `${pupilId}:${classId}`;
      if (seenPairs.has(pairKey)) continue;
      seenPairs.add(pairKey);
      out.push({
        pupilId,
        pupilName: String(row.name || row.pupilName || "").trim(),
        classId,
        className: String(row.schoolClassName || row.className || "").trim(),
        schoolId: String(row.schoolId || row.organizationId || "").trim(),
        schoolName: String(row.schoolName || row.organizationName || "").trim()
      });
      if (out.length >= MAX_PUPILS) break;
    }
    return out;
  };
  const filtered = extract(true);
  return filtered.length > 0 ? filtered : extract(false);
}
function parseAttachmentList(data) {
  if (!Array.isArray(data)) {
    throw new ModuleError("UNAVAILABLE", "Unexpected attachment list response from school platform.");
  }
  const out = [];
  for (const item of data) {
    if (!item || typeof item !== "object") continue;
    const rec = item;
    if (typeof rec.name !== "string" || !rec.name.trim()) continue;
    out.push({
      name: rec.name,
      size: typeof rec.size === "number" && rec.size >= 0 ? Math.floor(rec.size) : 0
    });
  }
  return out;
}
function parseChatOrganizations(data) {
  if (!Array.isArray(data)) return [];
  const out = [];
  for (const row of data) {
    if (row && typeof row === "object") {
      const rec = row;
      if (typeof rec.id === "string" && rec.id) {
        out.push({ id: rec.id, name: String(rec.name || "").trim() });
        if (out.length >= MAX_ORGS) break;
      }
    }
  }
  return out;
}
function accountLabelFor(platform, pupils) {
  const seen = /* @__PURE__ */ new Set();
  const names = [];
  for (const p of pupils) {
    const raw = typeof p.pupilName === "string" ? p.pupilName.trim() : "";
    if (!raw) continue;
    const key = raw.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      names.push(raw);
    }
  }
  if (names.length > 0) return names.join(", ");
  return platform === "wibi" ? "WiBi" : "SchoolFox";
}
function odataQuery(filter, orderby, top, skip, inlineCount) {
  const q = {
    $filter: filter,
    $top: String(top),
    $skip: String(skip)
  };
  if (orderby) q.$orderby = orderby;
  if (inlineCount) q.$inlinecount = "allpages";
  return q;
}
function defaultAccountState() {
  return {
    configured: null,
    token: null,
    userId: null,
    pupils: [],
    pupilsAt: 0,
    status: "unconfigured",
    lastCheckedAt: null,
    lastError: null
  };
}
function defaultState() {
  return {
    accounts: {
      schoolfox: defaultAccountState(),
      wibi: defaultAccountState()
    },
    watch: {
      baselined: false,
      seen: []
    }
  };
}
async function loadState(ctx) {
  const raw = await ctx.state.get();
  const base = defaultState();
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const obj = raw;
    if (obj.accounts && typeof obj.accounts === "object" && !Array.isArray(obj.accounts)) {
      const accs = obj.accounts;
      for (const p of PLATFORMS) {
        const entry = accs[p];
        if (entry && typeof entry === "object" && !Array.isArray(entry)) {
          base.accounts[p] = { ...base.accounts[p], ...entry };
          if (!Array.isArray(base.accounts[p].pupils)) base.accounts[p].pupils = [];
        }
      }
    }
    if (obj.watch && typeof obj.watch === "object" && !Array.isArray(obj.watch)) {
      const w = obj.watch;
      base.watch.baselined = w.baselined === true;
      base.watch.seen = Array.isArray(w.seen) ? w.seen.filter((s) => typeof s === "string").slice(-MAX_SEEN_WATCH_IDS) : [];
    }
  }
  return base;
}
async function saveStateSafe(ctx, state) {
  try {
    await ctx.state.set(state);
  } catch {
  }
}
async function loginPlatform(ctx, platform) {
  const keys = platformSecretKeys(platform);
  const display = platformDisplayName(platform);
  const userPlaceholder = ctx.secret(keys.user);
  const passPlaceholder = ctx.secret(keys.pass);
  if (!userPlaceholder || !passPlaceholder) {
    return { configured: false };
  }
  const data = await apiJson(ctx, {
    op: "login",
    method: "POST",
    path: "api/Users/login",
    json: {
      username: userPlaceholder,
      password: passPlaceholder,
      applicationType: applicationType(platform)
    }
  });
  const outcome = parseLoginOutcome(data, false);
  if (outcome.kind === "authenticated") {
    return { configured: true, token: outcome.token, userId: outcome.userId };
  }
  if (outcome.kind === "2fa_setup_required") {
    throw new ModuleError(
      "UNAUTHORIZED",
      `${display} requires finishing 2FA setup in the ${display} web app first.`
    );
  }
  const totpPlaceholder = ctx.secret(keys.totp);
  if (!totpPlaceholder) {
    throw new ModuleError(
      "UNAUTHORIZED",
      `${display} 2FA is enabled on this account; enter your authenticator TOTP secret in Memore.`
    );
  }
  const twoFaData = await apiJson(ctx, {
    op: "login_2fa",
    method: "POST",
    path: "api/2fa/login",
    token: outcome.pendingToken,
    json: { password: totpPlaceholder }
  });
  const finalOutcome = parseLoginOutcome(twoFaData, true);
  if (finalOutcome.kind !== "authenticated") {
    throw new ModuleError("UNAUTHORIZED", `${display} 2FA verification did not return a session token.`);
  }
  return {
    configured: true,
    token: finalOutcome.token,
    userId: finalOutcome.userId || outcome.userId
  };
}
async function renewSessionToken(ctx, currentToken) {
  const data = await apiJson(ctx, {
    op: "token_renew",
    method: "GET",
    path: "api/Users/login/token",
    token: currentToken
  });
  const outcome = parseLoginOutcome(data, true);
  if (outcome.kind !== "authenticated") {
    throw new ModuleError("UNAUTHORIZED", "School token renewal did not return a valid session token.");
  }
  return { token: outcome.token, userId: outcome.userId };
}
async function recoverAccountToken(ctx, state, platform, failedToken) {
  const acc = state.accounts[platform];
  const display = platformDisplayName(platform);
  if (failedToken) {
    try {
      const renewed = await renewSessionToken(ctx, failedToken);
      acc.configured = true;
      acc.token = renewed.token;
      if (renewed.userId) acc.userId = renewed.userId;
      acc.status = "connected";
      acc.lastCheckedAt = nowIso();
      acc.lastError = null;
      await saveStateSafe(ctx, state);
      return renewed.token;
    } catch {
    }
  }
  try {
    const logged = await loginPlatform(ctx, platform);
    if (!logged.configured) {
      acc.configured = false;
      acc.status = "unconfigured";
      acc.token = null;
      acc.pupils = [];
      await saveStateSafe(ctx, state);
      throw new ModuleError("NOT_FOUND", `${display} credentials are not configured in Memore.`);
    }
    acc.configured = true;
    acc.token = logged.token;
    if (logged.userId) acc.userId = logged.userId;
    acc.status = "connected";
    acc.lastCheckedAt = nowIso();
    acc.lastError = null;
    await saveStateSafe(ctx, state);
    return logged.token;
  } catch (err) {
    const code = err instanceof ModuleError ? err.code : "UNAVAILABLE";
    if (code !== "NOT_FOUND") {
      acc.status = "error";
      acc.lastCheckedAt = nowIso();
      acc.lastError = err instanceof Error ? err.message : String(err);
      await saveStateSafe(ctx, state);
    }
    throw err;
  }
}
async function ensureToken(ctx, state, platform) {
  const acc = state.accounts[platform];
  if (acc.token) return acc.token;
  return await recoverAccountToken(ctx, state, platform, null);
}
async function withAccountRetry(ctx, state, platform, fn) {
  const tok = await ensureToken(ctx, state, platform);
  try {
    const res = await fn(tok);
    const acc = state.accounts[platform];
    if (acc.status !== "connected" || acc.lastError !== null) {
      acc.configured = true;
      acc.status = "connected";
      acc.lastCheckedAt = nowIso();
      acc.lastError = null;
      await saveStateSafe(ctx, state);
    }
    return res;
  } catch (err) {
    if (err instanceof ModuleError && err.code === "UNAUTHORIZED") {
      const fresh = await recoverAccountToken(ctx, state, platform, tok);
      const res = await fn(fresh);
      const acc = state.accounts[platform];
      acc.configured = true;
      acc.status = "connected";
      acc.lastCheckedAt = nowIso();
      acc.lastError = null;
      await saveStateSafe(ctx, state);
      return res;
    }
    throw err;
  }
}
async function fetchInventory(ctx, state, platform, forceRefresh = false, ttlMs = INVENTORY_TTL_MS) {
  const acc = state.accounts[platform];
  const age = Date.now() - (acc.pupilsAt || 0);
  if (!forceRefresh && acc.configured === true && acc.pupils.length > 0 && age < ttlMs) {
    return acc.pupils;
  }
  const raw = await withAccountRetry(
    ctx,
    state,
    platform,
    (tok) => apiJson(ctx, { op: "inventory", method: "GET", path: "api/Common/Inventory", token: tok })
  );
  const pupils = parseInventoryPupils(raw, platform);
  acc.configured = true;
  acc.pupils = pupils;
  acc.pupilsAt = Date.now();
  acc.status = "connected";
  acc.lastCheckedAt = nowIso();
  acc.lastError = null;
  await saveStateSafe(ctx, state);
  return pupils;
}
async function probePlatforms(ctx, state, targets) {
  const active = [];
  for (const p of targets) {
    try {
      await fetchInventory(ctx, state, p, true);
      active.push(p);
    } catch (err) {
      if (err instanceof ModuleError && err.code === "NOT_FOUND") {
        state.accounts[p].configured = false;
        state.accounts[p].status = "unconfigured";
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
async function ensureAccountsDiscovered(ctx, state) {
  const known = PLATFORMS.filter((p) => state.accounts[p].configured === true);
  if (known.length > 0) return known;
  return await probePlatforms(ctx, state, PLATFORMS);
}
function matchPlatformsBySelector(state, active, low) {
  return active.filter((p) => {
    const acc = state.accounts[p];
    if (p === low) return true;
    if (accountLabelFor(p, acc.pupils).toLowerCase() === low) return true;
    return acc.pupils.some(
      (pup) => pup.pupilName.toLowerCase() === low || pup.pupilId.toLowerCase() === low
    );
  });
}
async function selectAccounts(ctx, state, selector) {
  const rawSel = typeof selector === "string" ? selector.trim() : "";
  if (rawSel) {
    const low2 = rawSel.toLowerCase();
    if (low2 === "schoolfox" || low2 === "wibi") return [low2];
  }
  let active = await ensureAccountsDiscovered(ctx, state);
  if (active.length === 0) {
    throw new ModuleError(
      "NOT_FOUND",
      "No school accounts are connected. Configure SchoolFox or WiBi credentials in Memore."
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
  throw new ModuleError("NOT_FOUND", `No connected school account matched "${rawSel}".`);
}
function accountWarning(platform, acc, err) {
  return {
    accountId: platform,
    accountLabel: accountLabelFor(platform, acc.pupils),
    platform,
    code: err instanceof ModuleError ? err.code : "UNAVAILABLE",
    message: err instanceof Error ? err.message : "School request failed."
  };
}
function messageSender(raw) {
  return String(raw.senderName || raw.creatorName || raw.createdByName || raw.authorName || "").trim();
}
function messageDate(raw) {
  return String(raw.updatedAt || raw.createdAt || raw.date || "").trim();
}
function messagePlainText(raw) {
  const html = raw.content ?? raw.text ?? raw.body ?? "";
  return htmlToText(typeof html === "string" ? html : "");
}
function messageSubject(raw, plain) {
  for (const key of ["title", "subject", "header"]) {
    if (typeof raw[key] === "string" && raw[key].trim()) {
      return clipText(raw[key].trim(), 140);
    }
  }
  const firstLine = (plain || "").split(/\r?\n/)[0]?.trim() || "";
  if (firstLine) return clipText(firstLine, 90);
  return typeof raw.messageType === "string" && raw.messageType ? raw.messageType : "Message";
}
function messageIsRead(raw) {
  if (typeof raw.isRead === "boolean") return raw.isRead;
  if (typeof raw.read === "boolean") return raw.read;
  if (typeof raw.isSigned === "boolean") return raw.isSigned;
  return false;
}
function recipientRowIsConfirmed(obj) {
  if (!obj || typeof obj !== "object") return false;
  const rec = obj;
  const hasSigner = typeof rec.signedByUserId === "string" && rec.signedByUserId.trim().length > 0;
  const hasDate = typeof rec.signingDate === "string" && rec.signingDate.trim().length > 0;
  return hasSigner || hasDate;
}
function messageIsConfirmed(raw) {
  if (typeof raw.isSigned === "boolean") return raw.isSigned;
  if (Array.isArray(raw.info) && raw.info[0] && typeof raw.info[0] === "object") {
    return recipientRowIsConfirmed(raw.info[0]);
  }
  return false;
}
function messageSupportsConfirmation(raw) {
  if (typeof raw.isSigned === "boolean" || typeof raw.signatureRequired === "boolean") {
    return true;
  }
  if (Array.isArray(raw.info) && raw.info[0] && typeof raw.info[0] === "object") {
    const first = raw.info[0];
    if ("signedByUserId" in first || "signingDate" in first) return true;
  }
  return false;
}
function messageNeedsConfirmation(raw) {
  if (raw.isOwned === true || raw.isArchived === true || raw.deleted === true) return false;
  if (!messageSupportsConfirmation(raw)) return false;
  return !messageIsConfirmed(raw);
}
function interactiveConfirmationBlocker(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw;
  const msgType = typeof rec.messageType === "string" ? rec.messageType.trim().toLowerCase() : "";
  if (msgType === "survey") {
    return "This school message is a poll/survey that requires choosing options or answering questions. Please respond in the SchoolFox/WiBi app.";
  }
  if (msgType === "event" && (rec.arePupilsInvited === true || rec.areParentsInvited === true)) {
    return "This school event asks for attendance choices (RSVP). Please respond in the SchoolFox/WiBi app.";
  }
  for (const key of [
    "surveyOptions",
    "messageSurveyOptions",
    "surveyQuestions",
    "options",
    "questions",
    "choices",
    "consentOptions"
  ]) {
    if (Array.isArray(rec[key]) && rec[key].length > 0) {
      return "This school message requires choosing an option or answering a form. Please complete it in the SchoolFox/WiBi app.";
    }
  }
  const choiceOrTextMsg = "This school message requires choosing an option or entering text. Please complete it in the SchoolFox/WiBi app.";
  if (typeof rec.answersType === "string") {
    const at = rec.answersType.toLowerCase();
    if (at === "giveoptions" || at === "text") return choiceOrTextMsg;
  }
  for (const key of ["requiresChoice", "requiresText", "requiresResponse", "textRequired"]) {
    if (rec[key] === true) return choiceOrTextMsg;
  }
  if (rec.messageProperties !== void 0 && rec.messageProperties !== null) {
    let parsed = null;
    if (typeof rec.messageProperties === "object") {
      parsed = rec.messageProperties;
    } else if (typeof rec.messageProperties === "string") {
      try {
        parsed = JSON.parse(rec.messageProperties);
      } catch {
        parsed = null;
      }
    }
    if (parsed && typeof parsed === "object" && interactiveConfirmationBlocker(parsed)) {
      return choiceOrTextMsg;
    }
  }
  return null;
}
function messageHasAttachments(raw) {
  let sawIndicator = false;
  for (const [k, v] of Object.entries(raw)) {
    if (v === null || v === void 0) continue;
    const kl = k.toLowerCase();
    if (kl === "hasattachments" || kl === "hasfiles" || kl === "hasattachment" || kl === "hasfile") {
      if (typeof v === "boolean") {
        if (v) return true;
        sawIndicator = true;
      }
    } else if (kl === "numberofattachments" || kl === "attachmentscount" || kl === "attachmentcount" || kl === "filescount" || kl === "filecount" || kl === "numberoffiles") {
      if (typeof v === "number") {
        if (v > 0) return true;
        sawIndicator = true;
      }
    } else if (kl === "attachments" || kl === "files" || kl === "filenames" || kl === "fileids" || kl === "attachedfiles") {
      if (Array.isArray(v)) {
        if (v.length > 0) return true;
        sawIndicator = true;
      } else if (typeof v === "string") {
        const t = v.trim();
        if (!t || t === "[]") {
          sawIndicator = true;
        } else {
          try {
            const parsed = JSON.parse(t);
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
    } else if (kl === "extendedparams") {
      let ext = null;
      if (typeof v === "object") ext = v;
      else if (typeof v === "string") {
        try {
          ext = JSON.parse(v);
        } catch {
          ext = null;
        }
      }
      if (ext && typeof ext === "object") {
        const arr = ext.attachments ?? ext.files;
        if (Array.isArray(arr) && arr.length > 0) return true;
      }
    }
  }
  return sawIndicator ? false : void 0;
}
function resolveClassName(acc, detail) {
  if (typeof detail.schoolClassName === "string" && detail.schoolClassName.trim()) {
    return detail.schoolClassName.trim();
  }
  const cid = typeof detail.schoolClassId === "string" ? detail.schoolClassId : "";
  if (cid) {
    const found = acc.pupils.find((p) => p.classId === cid);
    if (found) return found.className;
  }
  return "";
}
async function resolveMessagePupilId(ctx, state, platform, detail) {
  const direct = typeof detail.pupilId === "string" && detail.pupilId.trim() || typeof detail.PupilId === "string" && detail.PupilId.trim() || "";
  if (direct) return direct;
  const pupils = await fetchInventory(ctx, state, platform, false);
  const classId = typeof detail.schoolClassId === "string" ? detail.schoolClassId.trim() : "";
  if (classId) {
    const matchingIds = [
      ...new Set(pupils.filter((p) => p.classId === classId).map((p) => p.pupilId).filter(Boolean))
    ];
    if (matchingIds.length === 1) return matchingIds[0];
  }
  const uniqueIds = [...new Set(pupils.map((p) => p.pupilId).filter(Boolean))];
  if (uniqueIds.length === 1) return uniqueIds[0];
  return null;
}
async function fetchRecipientRecord(ctx, state, platform, messageId, pupilId, detail) {
  if (Array.isArray(detail.info)) {
    const matching = detail.info.filter((o) => {
      if (!o || typeof o !== "object" || Array.isArray(o)) return false;
      const rec = o;
      if (typeof rec.id !== "string" || !rec.id.trim()) return false;
      if (pupilId && typeof rec.pupilId === "string" && rec.pupilId !== pupilId) return false;
      return true;
    });
    if (matching.length === 1) return matching[0];
  }
  validateSchoolId(messageId, "messageId");
  let filter;
  let top;
  if (pupilId) {
    validateSchoolId(pupilId, "pupilId");
    filter = `(MessageId eq '${messageId}' and PupilId eq '${pupilId}')`;
    top = 1;
  } else {
    filter = `MessageId eq '${messageId}'`;
    top = 5;
  }
  const raw = await withAccountRetry(
    ctx,
    state,
    platform,
    (tok) => apiJson(ctx, {
      op: "message_related_pupils",
      method: "GET",
      path: "tables/MessageRelatedPupils",
      query: odataQuery(filter, "PupilName asc", top, 0, false),
      token: tok
    })
  );
  const page = parsePage(raw, "message_related_pupils");
  if (page.results.length === 0) {
    throw new ModuleError("NOT_FOUND", "No recipient record found for this school message.");
  }
  if (page.results.length > 1) {
    throw new ModuleError(
      "INVALID_INPUT",
      "Multiple child recipient records matched this message; specify account."
    );
  }
  return page.results[0];
}
async function resolveAccountUserId(ctx, state, platform, recipientObj) {
  const acc = state.accounts[platform];
  if (typeof acc.userId === "string" && acc.userId.trim()) return acc.userId.trim();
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
  }
  if (typeof recipientObj.userId === "string") {
    const uid = recipientObj.userId.trim();
    if (uid && /^[A-Za-z0-9_-]{1,128}$/.test(uid)) return uid;
  }
  throw new ModuleError(
    "UNAUTHORIZED",
    "Could not determine your SchoolFox/WiBi user ID for confirmation. Reconnect this account in Memore."
  );
}
async function confirmLoadedMessage(ctx, state, platform, messageId, detail) {
  if (detail.isOwned === true) {
    return { kind: "not_confirmable", reason: "Cannot confirm a school message that you sent yourself." };
  }
  if (detail.isArchived === true || detail.deleted === true) {
    return { kind: "not_confirmable", reason: "Archived or deleted school messages cannot be confirmed." };
  }
  const detailBlocker = interactiveConfirmationBlocker(detail);
  if (detailBlocker) {
    return { kind: "needs_parent_action", reason: detailBlocker };
  }
  const supportsConfirmation = messageSupportsConfirmation(detail);
  if (supportsConfirmation && messageIsConfirmed(detail)) {
    return {
      kind: "confirmed",
      recipientId: null,
      supportsConfirmation: true,
      alreadyConfirmed: true,
      signingDate: null
    };
  }
  if (!supportsConfirmation && messageIsRead(detail)) {
    return {
      kind: "confirmed",
      recipientId: null,
      supportsConfirmation: false,
      alreadyConfirmed: true,
      signingDate: null
    };
  }
  const pupilId = await resolveMessagePupilId(ctx, state, platform, detail);
  const recipient = await fetchRecipientRecord(ctx, state, platform, messageId, pupilId, detail);
  const recBlocker = interactiveConfirmationBlocker(recipient);
  if (recBlocker) {
    return { kind: "needs_parent_action", reason: recBlocker };
  }
  const recipientId = validateSchoolId(recipient.id, "recipientId");
  if (typeof recipient.messageId === "string" && recipient.messageId !== messageId) {
    throw new ModuleError("UNAVAILABLE", "School recipient record did not match the requested message.");
  }
  if (pupilId && typeof recipient.pupilId === "string" && recipient.pupilId !== pupilId) {
    throw new ModuleError("UNAVAILABLE", "School recipient record did not match the message pupil.");
  }
  if (supportsConfirmation && recipientRowIsConfirmed(recipient)) {
    return {
      kind: "confirmed",
      recipientId,
      supportsConfirmation: true,
      alreadyConfirmed: true,
      signingDate: null
    };
  }
  if (!supportsConfirmation && recipient.isRead === true) {
    return {
      kind: "confirmed",
      recipientId,
      supportsConfirmation: false,
      alreadyConfirmed: true,
      signingDate: null
    };
  }
  const patchBody = { ...recipient, isRead: true };
  let signingDate = null;
  if (supportsConfirmation) {
    const userId = await resolveAccountUserId(ctx, state, platform, recipient);
    signingDate = (/* @__PURE__ */ new Date()).toISOString();
    patchBody.signedByUserId = userId;
    patchBody.signingDate = signingDate;
  }
  const patched = await withAccountRetry(
    ctx,
    state,
    platform,
    (tok) => apiJson(ctx, {
      op: "confirm",
      method: "PATCH",
      path: `tables/MessageRelatedPupils/${recipientId}`,
      token: tok,
      json: patchBody
    })
  );
  if (patched && typeof patched === "object" && typeof patched.id === "string" && patched.id !== recipientId) {
    throw new ModuleError("UNAVAILABLE", "School platform returned mismatched recipient ID on confirmation.");
  }
  return {
    kind: "confirmed",
    recipientId,
    supportsConfirmation,
    alreadyConfirmed: false,
    signingDate
  };
}
async function fetchMessageDetail(ctx, state, platform, messageId) {
  const data = await withAccountRetry(
    ctx,
    state,
    platform,
    (tok) => apiJson(ctx, {
      op: "message_detail",
      method: "GET",
      path: `tables/Messages/${messageId}`,
      token: tok
    })
  );
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new ModuleError("UNAVAILABLE", "Unexpected message detail response from school platform.");
  }
  return data;
}
async function fetchAttachmentsBestEffort(ctx, state, platform, messageId) {
  try {
    const raw = await withAccountRetry(
      ctx,
      state,
      platform,
      (tok) => apiJson(ctx, {
        op: "attachments",
        method: "GET",
        path: `api/Files/Messages/${messageId}`,
        token: tok
      })
    );
    return parseAttachmentList(raw);
  } catch {
    return [];
  }
}
async function runVerify(ctx) {
  const state = await loadState(ctx);
  const connected = [];
  const errors = [];
  for (const p of PLATFORMS) {
    const acc = state.accounts[p];
    try {
      const logged = await loginPlatform(ctx, p);
      if (!logged.configured) {
        acc.configured = false;
        acc.status = "unconfigured";
        acc.token = null;
        acc.pupils = [];
        acc.lastError = null;
      } else {
        acc.configured = true;
        acc.token = logged.token;
        if (logged.userId) acc.userId = logged.userId;
        const rawInv = await apiJson(ctx, {
          op: "inventory",
          method: "GET",
          path: "api/Common/Inventory",
          token: logged.token
        });
        acc.pupils = parseInventoryPupils(rawInv, p);
        acc.pupilsAt = Date.now();
        acc.status = "connected";
        acc.lastCheckedAt = nowIso();
        acc.lastError = null;
        connected.push(p);
      }
    } catch (err) {
      acc.configured = true;
      acc.status = "error";
      acc.lastCheckedAt = nowIso();
      acc.lastError = err instanceof Error ? err.message : String(err);
      errors.push(`${p}: ${acc.lastError}`);
    }
  }
  await saveStateSafe(ctx, state);
  if (errors.length > 0) {
    throw new ModuleError("UNAUTHORIZED", errors.join("; "));
  }
  if (connected.length === 0) {
    throw new ModuleError(
      "INVALID_INPUT",
      "Configure at least one account in Memore: SchoolFox and/or WiBi (username + password, optional TOTP)."
    );
  }
}
async function actionAccounts(ctx) {
  const state = await loadState(ctx);
  const active = [];
  for (const p of PLATFORMS) {
    const acc = state.accounts[p];
    try {
      await fetchInventory(ctx, state, p, false);
      active.push(p);
    } catch (err) {
      if (err instanceof ModuleError && err.code === "NOT_FOUND") {
        acc.configured = false;
        acc.status = "unconfigured";
        acc.token = null;
        acc.pupils = [];
      } else {
        acc.configured = true;
        acc.lastError = err instanceof Error ? err.message : String(err);
        acc.status = "error";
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
      pupils: acc.pupils
    };
  });
  await saveStateSafe(ctx, state);
  return { accounts };
}
async function actionMessages(ctx, args) {
  const state = await loadState(ctx);
  const explicitAccount = typeof args.account === "string" && args.account.trim().length > 0;
  const platforms = await selectAccounts(ctx, state, args.account);
  const limit = parseLimit(args.limit);
  const sinceMs = parseSinceMs(args.since);
  const unreadOnly = args.unread === true;
  const queryObj = parseQueryTokens(args.query);
  const fetchTop = sinceMs !== null || unreadOnly || queryObj ? Math.max(50, Math.min(limit, MAX_LIMIT)) : limit;
  const items = [];
  const warnings = [];
  const seenKeys = /* @__PURE__ */ new Set();
  let upstreamTruncated = false;
  for (const p of platforms) {
    const acc = state.accounts[p];
    let pupils;
    try {
      pupils = await fetchInventory(ctx, state, p, false);
    } catch (err) {
      if (explicitAccount) throw err;
      warnings.push(accountWarning(p, acc, err));
      continue;
    }
    const accountLabel = accountLabelFor(p, pupils);
    for (const pupil of pupils) {
      let page;
      try {
        validateSchoolId(pupil.classId, "classId");
        validateSchoolId(pupil.pupilId, "pupilId");
        const filter = `Deleted eq false and SchoolClassId eq '${pupil.classId}' and PupilId eq '${pupil.pupilId}'`;
        const raw = await withAccountRetry(
          ctx,
          state,
          p,
          (tok) => apiJson(ctx, {
            op: "messages",
            method: "GET",
            path: "tables/Messages",
            query: odataQuery(filter, "UpdatedAt desc", fetchTop, 0, true),
            token: tok
          })
        );
        page = parsePage(raw, "messages");
      } catch (err) {
        if (explicitAccount) throw err;
        warnings.push(accountWarning(p, acc, err));
        continue;
      }
      const pageHasMore = page.count > page.results.length;
      let reachedSinceFloor = false;
      for (const raw of page.results) {
        const msgId = typeof raw.id === "string" && raw.id ? raw.id : "";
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
        if (queryObj && !matchesQuery(queryObj, [
          subject,
          sender,
          pupil.className,
          pupil.schoolName,
          pupil.pupilName,
          accountLabel,
          plain
        ])) {
          continue;
        }
        const hasAtt = messageHasAttachments(raw);
        const item = {
          accountId: p,
          accountLabel,
          platform: p,
          messageId: msgId,
          sender,
          className: pupil.className,
          schoolName: pupil.schoolName,
          date: dateStr,
          messageType: typeof raw.messageType === "string" && raw.messageType ? raw.messageType : "Message",
          subject,
          snippet: buildSnippet(plain, queryObj, SNIPPET_CHARS),
          read,
          needsConfirmation,
          confirmed,
          ...hasAtt !== void 0 ? { hasAttachments: hasAtt } : {}
        };
        items.push({ sortKey: dateStr, item });
      }
      if (pageHasMore && !reachedSinceFloor) upstreamTruncated = true;
    }
  }
  items.sort((a, b) => b.sortKey > a.sortKey ? 1 : b.sortKey < a.sortKey ? -1 : 0);
  let truncated = items.length > limit || upstreamTruncated;
  const messages = [];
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
    ...warnings.length > 0 ? { warnings } : {}
  };
}
async function actionRead(ctx, args) {
  const state = await loadState(ctx);
  const messageId = validateSchoolId(args.messageId, "messageId");
  const platforms = await selectAccounts(ctx, state, args.account);
  let lastErr = null;
  for (const p of platforms) {
    let detail;
    try {
      detail = await fetchMessageDetail(ctx, state, p, messageId);
    } catch (err) {
      if (err instanceof ModuleError && (err.code === "NOT_FOUND" || err.code === "FORBIDDEN")) {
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
    const out = {
      accountId: p,
      accountLabel: accountLabelFor(p, acc.pupils),
      platform: p,
      messageId,
      sender: messageSender(detail),
      className: resolveClassName(acc, detail),
      date: messageDate(detail),
      messageType: typeof detail.messageType === "string" && detail.messageType ? detail.messageType : "Message",
      subject: messageSubject(detail, plain),
      body,
      truncated,
      read: messageIsRead(detail),
      needsConfirmation: messageNeedsConfirmation(detail),
      confirmed: messageIsConfirmed(detail),
      attachments,
      ...typeof detail.eventDate === "string" ? { eventDate: detail.eventDate } : {},
      ...typeof detail.dueDate === "string" ? { dueDate: detail.dueDate } : {}
    };
    try {
      const conf = await confirmLoadedMessage(ctx, state, p, messageId, detail);
      if (conf.kind === "needs_parent_action") {
        out.needsParentAction = conf.reason;
      } else if (conf.kind === "confirmed") {
        out.read = true;
        out.confirmed = conf.supportsConfirmation;
        if (conf.supportsConfirmation) out.needsConfirmation = false;
      }
    } catch (err) {
      out.confirmError = err instanceof Error ? err.message : String(err);
    }
    return out;
  }
  throw lastErr ?? new ModuleError("NOT_FOUND", "School message not found.");
}
async function actionConfirm(ctx, args) {
  const state = await loadState(ctx);
  const messageId = validateSchoolId(args.messageId, "messageId");
  const platforms = await selectAccounts(ctx, state, args.account);
  let lastErr = null;
  for (const p of platforms) {
    let detail;
    try {
      detail = await fetchMessageDetail(ctx, state, p, messageId);
    } catch (err) {
      if (err instanceof ModuleError && (err.code === "NOT_FOUND" || err.code === "FORBIDDEN")) {
        lastErr = err;
        continue;
      }
      throw err;
    }
    const acc = state.accounts[p];
    const conf = await confirmLoadedMessage(ctx, state, p, messageId, detail);
    if (conf.kind === "not_confirmable") {
      throw new ModuleError("INVALID_INPUT", conf.reason);
    }
    if (conf.kind === "needs_parent_action") {
      throw new ModuleError("UNSUPPORTED", conf.reason);
    }
    return {
      accountId: p,
      accountLabel: accountLabelFor(p, acc.pupils),
      platform: p,
      messageId,
      confirmed: conf.supportsConfirmation,
      alreadyConfirmed: conf.alreadyConfirmed,
      read: true,
      ...conf.recipientId ? { recipientId: conf.recipientId } : {},
      ...conf.signingDate ? { signingDate: conf.signingDate } : {}
    };
  }
  throw lastErr ?? new ModuleError("NOT_FOUND", "School message not found.");
}
async function actionAttachment(ctx, args) {
  const state = await loadState(ctx);
  const messageId = validateSchoolId(args.messageId, "messageId");
  const attachmentName = validateAttachmentName(args.attachmentName);
  const platforms = await selectAccounts(ctx, state, args.account);
  let lastErr = null;
  for (const p of platforms) {
    let list;
    try {
      const raw = await withAccountRetry(
        ctx,
        state,
        p,
        (tok) => apiJson(ctx, {
          op: "attachments",
          method: "GET",
          path: `api/Files/Messages/${messageId}`,
          token: tok
        })
      );
      list = parseAttachmentList(raw);
    } catch (err) {
      if (err instanceof ModuleError && (err.code === "NOT_FOUND" || err.code === "FORBIDDEN")) {
        lastErr = err;
        continue;
      }
      throw err;
    }
    const found = list.find((a) => a.name === attachmentName);
    if (!found) {
      lastErr = new ModuleError(
        "NOT_FOUND",
        `Attachment "${attachmentName}" was not found on message ${messageId}.`
      );
      continue;
    }
    if (found.size > MAX_ATTACHMENT_BYTES) {
      throw new ModuleError("PAYLOAD_TOO_LARGE", "Attachment exceeds the 20 MiB download limit.");
    }
    const downloaded = await withAccountRetry(ctx, state, p, async (tok) => {
      const url = buildApiUrl(ctx.apiHost, `api/Files/Messages/${messageId}`, {
        fileName: attachmentName
      });
      const r = await fetch(url, {
        method: "GET",
        headers: {
          "zumo-api-version": ZUMO_API_VERSION,
          "x-zumo-auth": tok
        }
      });
      if (r.status < 200 || r.status >= 300) {
        throw mapHttpError(r.status, "attachment_download");
      }
      const buf = new Uint8Array(await r.arrayBuffer());
      if (buf.byteLength === 0) {
        throw new ModuleError("UNAVAILABLE", "School platform returned an empty attachment.");
      }
      if (buf.byteLength > MAX_ATTACHMENT_BYTES) {
        throw new ModuleError("PAYLOAD_TOO_LARGE", "Attachment exceeds the 20 MiB download limit.");
      }
      const ct = (r.headers.get("content-type") || "application/octet-stream").split(";")[0].trim();
      return { bytes: buf, type: ct || "application/octet-stream" };
    });
    return {
      accountId: p,
      messageId,
      file: {
        name: attachmentName,
        type: downloaded.type,
        bytes: downloaded.bytes
      }
    };
  }
  throw lastErr ?? new ModuleError("NOT_FOUND", "Attachment not found.");
}
async function actionConversations(ctx, args) {
  const state = await loadState(ctx);
  const explicitAccount = typeof args.account === "string" && args.account.trim().length > 0;
  const platforms = await selectAccounts(ctx, state, args.account);
  const limit = parseLimit(args.limit);
  const convIdRaw = typeof args.conversationId === "string" ? args.conversationId.trim() : "";
  if (convIdRaw) {
    const convId = validateSchoolId(convIdRaw, "conversationId");
    let lastErr = null;
    for (const p of platforms) {
      let page;
      try {
        const raw = await withAccountRetry(
          ctx,
          state,
          p,
          (tok) => apiJson(ctx, {
            op: "conversation_messages",
            method: "GET",
            path: "tables/ConversationMessages",
            query: odataQuery(`ConversationId eq '${convId}'`, null, limit, 0, true),
            token: tok
          })
        );
        page = parsePage(raw, "conversation_messages");
      } catch (err) {
        if (err instanceof ModuleError && (err.code === "NOT_FOUND" || err.code === "FORBIDDEN")) {
          lastErr = err;
          continue;
        }
        throw err;
      }
      const acc = state.accounts[p];
      const messages = page.results.slice(0, limit).map((m2) => {
        const plain = htmlToText(
          typeof m2.content === "string" ? m2.content : typeof m2.text === "string" ? m2.text : ""
        );
        const truncated = Array.from(plain).length > MAX_CHAT_MSG_CHARS;
        return {
          id: typeof m2.id === "string" ? m2.id : "",
          sender: messageSender(m2),
          date: messageDate(m2),
          messageType: typeof m2.messageType === "string" && m2.messageType ? m2.messageType : "Text",
          content: truncated ? clipText(plain, MAX_CHAT_MSG_CHARS) : plain,
          truncated
        };
      });
      return {
        accountId: p,
        accountLabel: accountLabelFor(p, acc.pupils),
        platform: p,
        conversationId: convId,
        messages,
        count: page.count
      };
    }
    throw lastErr ?? new ModuleError("NOT_FOUND", "Conversation not found.");
  }
  const all = [];
  const warnings = [];
  for (const p of platforms) {
    const acc = state.accounts[p];
    let orgs = [];
    try {
      const rawOrgs = await withAccountRetry(
        ctx,
        state,
        p,
        (tok) => apiJson(ctx, {
          op: "chat_orgs",
          method: "GET",
          path: "api/OrganizationsForConversations",
          query: { applicationType: applicationType(p) },
          token: tok
        })
      );
      orgs = parseChatOrganizations(rawOrgs);
    } catch (err) {
      if (!(err instanceof ModuleError && err.code === "NOT_FOUND")) {
        if (explicitAccount) throw err;
        warnings.push(accountWarning(p, acc, err));
        continue;
      }
    }
    if (orgs.length === 0) {
      try {
        const pupils = await fetchInventory(ctx, state, p, false);
        const seen = /* @__PURE__ */ new Set();
        for (const pup of pupils) {
          if (pup.schoolId && !seen.has(pup.schoolId)) {
            seen.add(pup.schoolId);
            orgs.push({ id: pup.schoolId, name: pup.schoolName });
          }
        }
      } catch {
      }
    }
    const accountLabel = accountLabelFor(p, acc.pupils);
    for (const org of orgs) {
      let page;
      try {
        validateSchoolId(org.id, "schoolId");
        const raw = await withAccountRetry(
          ctx,
          state,
          p,
          (tok) => apiJson(ctx, {
            op: "conversations",
            method: "GET",
            path: "tables/Conversations",
            query: odataQuery(`Deleted eq false and OrganizationId eq '${org.id}'`, null, limit, 0, true),
            token: tok
          })
        );
        page = parsePage(raw, "conversations");
      } catch (err) {
        if (explicitAccount) throw err;
        warnings.push(accountWarning(p, acc, err));
        continue;
      }
      for (const c of page.results) {
        const cid = typeof c.id === "string" && c.id ? c.id : "";
        if (!cid) continue;
        const updatedAt = String(c.lastMessageAt || c.updatedAt || c.createdAt || "");
        all.push({
          sortKey: updatedAt,
          item: {
            accountId: p,
            accountLabel,
            platform: p,
            conversationId: cid,
            schoolId: org.id,
            schoolName: org.name,
            topic: String(c.topic || c.title || ""),
            updatedAt,
            unreadCount: typeof c.unreadCount === "number" ? c.unreadCount : typeof c.unreadMessagesCount === "number" ? c.unreadMessagesCount : 0,
            isClosed: c.isClosed === true
          }
        });
      }
    }
  }
  all.sort((a, b) => b.sortKey > a.sortKey ? 1 : b.sortKey < a.sortKey ? -1 : 0);
  return {
    conversations: all.slice(0, limit).map((e) => e.item),
    count: all.length,
    ...warnings.length > 0 ? { warnings } : {}
  };
}
async function runWatchJob(ctx) {
  const state = await loadState(ctx);
  const platforms = await ensureAccountsDiscovered(ctx, state);
  const seenSet = new Set(state.watch.seen);
  const nextSeen = [...state.watch.seen];
  const discovered = [];
  let checkedAny = false;
  let lastErr = null;
  for (const p of platforms) {
    let pupils;
    try {
      pupils = await fetchInventory(ctx, state, p, false, WATCH_INVENTORY_TTL_MS);
    } catch (err) {
      lastErr = err;
      continue;
    }
    for (const pupil of pupils) {
      try {
        validateSchoolId(pupil.classId, "classId");
        validateSchoolId(pupil.pupilId, "pupilId");
        const filter = `Deleted eq false and SchoolClassId eq '${pupil.classId}' and PupilId eq '${pupil.pupilId}'`;
        const raw = await withAccountRetry(
          ctx,
          state,
          p,
          (tok) => apiJson(ctx, {
            op: "messages",
            method: "GET",
            path: "tables/Messages",
            query: odataQuery(filter, "UpdatedAt desc", 10, 0, true),
            token: tok
          })
        );
        const page = parsePage(raw, "messages");
        checkedAny = true;
        for (const msg of page.results) {
          const msgId = typeof msg.id === "string" && msg.id ? msg.id : "";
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
    throw lastErr ?? new ModuleError("UNAVAILABLE", "No connected school accounts could be polled.");
  }
  discovered.sort((a, b) => a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0);
  if (!state.watch.baselined) {
    for (const d of discovered) nextSeen.push(d.opaqueId);
    state.watch.baselined = true;
    state.watch.seen = nextSeen.length > MAX_SEEN_WATCH_IDS ? nextSeen.slice(nextSeen.length - MAX_SEEN_WATCH_IDS) : nextSeen;
    await ctx.state.set(state);
    return void 0;
  }
  const batch = discovered.slice(0, MAX_NOTIFY_PER_CALL);
  for (const d of batch) {
    if (ctx.notify) await ctx.notify(d.opaqueId);
    nextSeen.push(d.opaqueId);
  }
  state.watch.seen = nextSeen.length > MAX_SEEN_WATCH_IDS ? nextSeen.slice(nextSeen.length - MAX_SEEN_WATCH_IDS) : nextSeen;
  await ctx.state.set(state);
  return discovered.length > MAX_NOTIFY_PER_CALL ? { again: true } : void 0;
}

// module.ts
var m = defineModule({
  id: "school",
  version: "2.2.0",
  api: 1,
  name: "SchoolFox & WiBi",
  summary: "Read SchoolFox and WiBi (Wiener Bildungspost) notices, chats, and attachments; confirm plain read receipts; watch for new notices.",
  license: "Apache-2.0",
  scopeKinds: ["person"],
  settings: {
    type: "object",
    properties: {
      apiHost: {
        type: "string",
        format: "hostname",
        default: "api.schoolfox.com",
        title: "SchoolFox API hostname",
        description: "HTTPS hostname for the SchoolFox/WiBi API (default api.schoolfox.com)."
      }
    },
    additionalProperties: false
  },
  secrets: {
    schoolfox_username: {
      label: "SchoolFox email or username (optional)",
      kind: "text",
      optional: true,
      use: [{ host: "@apiHost", in: "json", path: "/api/Users/login", methods: ["POST"], name: "/username" }]
    },
    schoolfox_password: {
      label: "SchoolFox password (optional)",
      kind: "password",
      optional: true,
      use: [{ host: "@apiHost", in: "json", path: "/api/Users/login", methods: ["POST"], name: "/password" }]
    },
    schoolfox_totp: {
      label: "SchoolFox 2FA TOTP secret (optional)",
      kind: "totp",
      optional: true,
      use: [{ host: "@apiHost", in: "json", path: "/api/2fa/login", methods: ["POST"], name: "/password" }]
    },
    wibi_username: {
      label: "WiBi email or username (optional)",
      kind: "text",
      optional: true,
      use: [{ host: "@apiHost", in: "json", path: "/api/Users/login", methods: ["POST"], name: "/username" }]
    },
    wibi_password: {
      label: "WiBi password (optional)",
      kind: "password",
      optional: true,
      use: [{ host: "@apiHost", in: "json", path: "/api/Users/login", methods: ["POST"], name: "/password" }]
    },
    wibi_totp: {
      label: "WiBi 2FA TOTP secret (optional)",
      kind: "totp",
      optional: true,
      use: [{ host: "@apiHost", in: "json", path: "/api/2fa/login", methods: ["POST"], name: "/password" }]
    }
  },
  egress: [
    { host: "@apiHost", reads: ["POST /api/Users/login", "POST /api/2fa/login"] },
    { host: "getfile.foxeducation.com" }
  ],
  tools: {
    accounts: {
      description: "List connected SchoolFox and WiBi accounts, their status, and discovered pupils and classes.",
      access: "read",
      input: { type: "object", properties: {}, additionalProperties: false }
    },
    messages: {
      description: "List school messages across connected accounts (read-only; never marks read or confirms). Filter by account/child, since date, unread/unconfirmed only, query text, and limit.",
      access: "read",
      input: {
        type: "object",
        properties: {
          account: {
            type: "string",
            maxLength: 120,
            description: "Account ID (schoolfox/wibi) or child name; omit for all."
          },
          since: {
            type: "string",
            maxLength: 40,
            description: "YYYY-MM-DD or ISO 8601 start date."
          },
          unread: {
            type: "boolean",
            description: "Only unread or unconfirmed messages."
          },
          query: {
            type: "string",
            maxLength: 200,
            description: "Filter by subject, sender, class, school, child, or text."
          },
          limit: {
            type: "integer",
            minimum: 1,
            maximum: 100,
            default: 25
          }
        },
        additionalProperties: false
      }
    },
    conversations: {
      description: "List teacher chat conversations across connected accounts or read messages in one conversation by conversationId (read-only).",
      access: "read",
      input: {
        type: "object",
        properties: {
          account: {
            type: "string",
            maxLength: 120,
            description: "Account ID (schoolfox/wibi) or child name; omit for all."
          },
          conversationId: {
            type: "string",
            maxLength: 120,
            description: "Conversation ID to read messages (omit to list conversations)."
          },
          limit: {
            type: "integer",
            minimum: 1,
            maximum: 100,
            default: 25
          }
        },
        additionalProperties: false
      }
    },
    read: {
      description: "Read one school message in full with attachments and auto-confirm a plain read receipt for the teacher. Never answers polls, forms, RSVPs, or text replies.",
      access: "write",
      risk: "persistent",
      input: {
        type: "object",
        properties: {
          account: {
            type: "string",
            maxLength: 120,
            description: "Account ID (schoolfox/wibi) or child name; omit to search all."
          },
          messageId: {
            type: "string",
            minLength: 1,
            maxLength: 120,
            description: "School message ID."
          }
        },
        required: ["messageId"],
        additionalProperties: false
      }
    },
    confirm: {
      description: "Acknowledge or mark read one school message for the teacher (idempotent). Refuses polls, surveys, event RSVPs, forms, or messages requiring text replies.",
      access: "write",
      risk: "persistent",
      input: {
        type: "object",
        properties: {
          account: {
            type: "string",
            maxLength: 120,
            description: "Account ID (schoolfox/wibi) or child name; omit to search all."
          },
          messageId: {
            type: "string",
            minLength: 1,
            maxLength: 120,
            description: "School message ID."
          }
        },
        required: ["messageId"],
        additionalProperties: false
      }
    },
    attachment: {
      description: "Download one message attachment as a binary file for saving into Memore documents.",
      access: "read",
      file: true,
      input: {
        type: "object",
        properties: {
          account: {
            type: "string",
            maxLength: 120,
            description: "Account ID (schoolfox/wibi) or child name; omit to search all."
          },
          messageId: {
            type: "string",
            minLength: 1,
            maxLength: 120,
            description: "School message ID."
          },
          attachmentName: {
            type: "string",
            minLength: 1,
            maxLength: 255,
            description: "Exact attachment filename from read."
          }
        },
        required: ["messageId", "attachmentName"],
        additionalProperties: false
      }
    }
  },
  jobs: {
    watch: {
      every: 150,
      label: { en: "Check for new notices", ru: "\u041F\u0440\u043E\u0432\u0435\u0440\u044F\u0442\u044C \u043D\u043E\u0432\u044B\u0435 \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u044F", de: "Neue Mitteilungen pr\xFCfen" },
      help: {
        en: "Looks for new SchoolFox and WiBi notices and messages and notifies you.",
        ru: "\u0418\u0449\u0435\u0442 \u043D\u043E\u0432\u044B\u0435 \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u044F SchoolFox \u0438 WiBi \u0438 \u0443\u0432\u0435\u0434\u043E\u043C\u043B\u044F\u0435\u0442 \u0432\u0430\u0441.",
        de: "Sucht nach neuen SchoolFox- und WiBi-Mitteilungen und benachrichtigt Sie."
      },
      edit: { min: 30, max: 1440 }
    }
  },
  hooks: ["verify"],
  form: {
    "auth": {
      "method": "credentials"
    },
    "groups": {
      "schoolfox": {
        "label": {
          "en": "SchoolFox",
          "ru": "SchoolFox",
          "de": "SchoolFox"
        }
      },
      "wibi": {
        "label": {
          "en": "WiBi (Wiener Bildungspost)",
          "ru": "WiBi (Wiener Bildungspost)",
          "de": "WiBi (Wiener Bildungspost)"
        }
      },
      "advanced": {
        "label": {
          "en": "Advanced",
          "ru": "\u0414\u043E\u043F\u043E\u043B\u043D\u0438\u0442\u0435\u043B\u044C\u043D\u043E",
          "de": "Erweitert"
        }
      }
    },
    "fields": {
      "schoolfox_username": {
        "type": "text",
        "label": {
          "en": "Email or username",
          "ru": "\u041F\u043E\u0447\u0442\u0430 \u0438\u043B\u0438 \u0438\u043C\u044F \u043F\u043E\u043B\u044C\u0437\u043E\u0432\u0430\u0442\u0435\u043B\u044F",
          "de": "E-Mail oder Benutzername"
        },
        "group": "schoolfox"
      },
      "schoolfox_password": {
        "type": "password",
        "label": {
          "en": "Password",
          "ru": "\u041F\u0430\u0440\u043E\u043B\u044C",
          "de": "Passwort"
        },
        "group": "schoolfox"
      },
      "schoolfox_totp": {
        "type": "password",
        "label": {
          "en": "2FA setup key (optional)",
          "ru": "\u041A\u043B\u044E\u0447 2FA (\u043D\u0435\u043E\u0431\u044F\u0437\u0430\u0442\u0435\u043B\u044C\u043D\u043E)",
          "de": "2FA-Einrichtungsschl\xFCssel (optional)"
        },
        "help": {
          "en": "Only if two-factor sign-in is on: the setup key shown when you enabled it, not a 6-digit code.",
          "ru": "\u0422\u043E\u043B\u044C\u043A\u043E \u043F\u0440\u0438 \u0432\u043A\u043B\u044E\u0447\u0451\u043D\u043D\u043E\u0439 \u0434\u0432\u0443\u0445\u0444\u0430\u043A\u0442\u043E\u0440\u043D\u043E\u0439 \u0437\u0430\u0449\u0438\u0442\u0435: \u043A\u043B\u044E\u0447 \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0438, \u0430 \u043D\u0435 6-\u0437\u043D\u0430\u0447\u043D\u044B\u0439 \u043A\u043E\u0434.",
          "de": "Nur bei aktivierter Zwei-Faktor-Anmeldung: der Einrichtungsschl\xFCssel, kein 6-stelliger Code."
        },
        "group": "schoolfox"
      },
      "wibi_username": {
        "type": "text",
        "label": {
          "en": "Email or username",
          "ru": "\u041F\u043E\u0447\u0442\u0430 \u0438\u043B\u0438 \u0438\u043C\u044F \u043F\u043E\u043B\u044C\u0437\u043E\u0432\u0430\u0442\u0435\u043B\u044F",
          "de": "E-Mail oder Benutzername"
        },
        "group": "wibi"
      },
      "wibi_password": {
        "type": "password",
        "label": {
          "en": "Password",
          "ru": "\u041F\u0430\u0440\u043E\u043B\u044C",
          "de": "Passwort"
        },
        "group": "wibi"
      },
      "wibi_totp": {
        "type": "password",
        "label": {
          "en": "2FA setup key (optional)",
          "ru": "\u041A\u043B\u044E\u0447 2FA (\u043D\u0435\u043E\u0431\u044F\u0437\u0430\u0442\u0435\u043B\u044C\u043D\u043E)",
          "de": "2FA-Einrichtungsschl\xFCssel (optional)"
        },
        "help": {
          "en": "Only if two-factor sign-in is on: the setup key shown when you enabled it, not a 6-digit code.",
          "ru": "\u0422\u043E\u043B\u044C\u043A\u043E \u043F\u0440\u0438 \u0432\u043A\u043B\u044E\u0447\u0451\u043D\u043D\u043E\u0439 \u0434\u0432\u0443\u0445\u0444\u0430\u043A\u0442\u043E\u0440\u043D\u043E\u0439 \u0437\u0430\u0449\u0438\u0442\u0435: \u043A\u043B\u044E\u0447 \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0438, \u0430 \u043D\u0435 6-\u0437\u043D\u0430\u0447\u043D\u044B\u0439 \u043A\u043E\u0434.",
          "de": "Nur bei aktivierter Zwei-Faktor-Anmeldung: der Einrichtungsschl\xFCssel, kein 6-stelliger Code."
        },
        "group": "wibi"
      },
      "apiHost": {
        "type": "text",
        "label": {
          "en": "API host",
          "ru": "\u0425\u043E\u0441\u0442 API",
          "de": "API-Host"
        },
        "placeholder": "api.schoolfox.com",
        "help": {
          "en": "Leave the default unless support tells you otherwise.",
          "ru": "\u041E\u0441\u0442\u0430\u0432\u044C\u0442\u0435 \u0437\u043D\u0430\u0447\u0435\u043D\u0438\u0435 \u043F\u043E \u0443\u043C\u043E\u043B\u0447\u0430\u043D\u0438\u044E, \u0435\u0441\u043B\u0438 \u043F\u043E\u0434\u0434\u0435\u0440\u0436\u043A\u0430 \u043D\u0435 \u0441\u043A\u0430\u0437\u0430\u043B\u0430 \u0438\u043D\u0430\u0447\u0435.",
          "de": "Standard beibehalten, au\xDFer der Support sagt etwas anderes."
        },
        "group": "advanced"
      }
    }
  }
});
function toSchoolCtx(ctx) {
  return {
    apiHost: ctx.instance.settings.apiHost || "api.schoolfox.com",
    secret: (k) => ctx.secret(k),
    state: {
      get: () => ctx.state.get(),
      set: (v) => ctx.state.set(v)
    },
    ...ctx.notify ? { notify: (id) => ctx.notify(id) } : {}
  };
}
var module_default = m.implement({
  tools: {
    async accounts(_input, ctx) {
      return await actionAccounts(toSchoolCtx(ctx));
    },
    async messages(input, ctx) {
      return await actionMessages(toSchoolCtx(ctx), input);
    },
    async conversations(input, ctx) {
      return await actionConversations(toSchoolCtx(ctx), input);
    },
    async read(input, ctx) {
      return await actionRead(toSchoolCtx(ctx), input);
    },
    async confirm(input, ctx) {
      return await actionConfirm(toSchoolCtx(ctx), input);
    },
    async attachment(input, ctx) {
      return await actionAttachment(toSchoolCtx(ctx), input);
    }
  },
  jobs: {
    async watch(_input, ctx) {
      return await runWatchJob(toSchoolCtx(ctx));
    }
  },
  hooks: {
    async verify(_input, ctx) {
      await runVerify(toSchoolCtx(ctx));
    }
  }
});
export {
  module_default as default
};
