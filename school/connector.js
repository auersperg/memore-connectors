// SchoolFox & WiBi (Wiener Bildungspost) custom connector for Memore (ES2023 / QuickJS-NG).
// Unofficial first-party web client backend (`api.schoolfox.com`, ZUMO-API-VERSION: 2.0.0).
// Supports both a SchoolFox account and a WiBi account (username + password + optional TOTP each)
// in one connector, with multi-child discovery via Inventory and automatic re-login on expiry.

const API_BASE = "https://api.schoolfox.com";
const ZUMO_API_VERSION = "2.0.0";
const INVENTORY_TTL_MS = 5 * 60 * 1000;
const WATCH_INVENTORY_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 100;
const SNIPPET_CHARS = 240;
const MAX_BODY_CHARS = 16000;
const MAX_BODY_BYTES = 26000;
const MAX_CHAT_MSG_CHARS = 4000;
const MAX_PUPILS = 32;
const MAX_ORGS = 32;
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const MAX_SEEN_WATCH_IDS = 500;
const MAX_OUTPUT_BYTES = 28000;
const PLATFORMS = ["schoolfox", "wibi"];

class ConnectorError extends Error {
  constructor(code, message, status = 0) {
    super(`[${code}] ${message}`);
    this.code = code;
    this.rawMessage = message;
    this.status = status;
  }
}

function nowIso() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

function applicationType(platform) {
  return platform === "wibi" ? "Wibi" : "SchoolFox";
}

function validateSchoolId(raw, field) {
  if (typeof raw !== "string") {
    throw new ConnectorError("INVALID_INPUT", `Invalid \`${field}\` identifier`);
  }
  const s = raw.trim();
  if (!s || s.length > 128 || !/^[A-Za-z0-9_-]+$/.test(s)) {
    throw new ConnectorError("INVALID_INPUT", `Invalid \`${field}\` identifier`);
  }
  return s;
}

function validateAttachmentName(raw) {
  if (typeof raw !== "string") {
    throw new ConnectorError("INVALID_INPUT", "Invalid attachment filename");
  }
  if (
    !raw ||
    raw === "." ||
    raw === ".." ||
    raw.length > 255 ||
    raw.includes("/") ||
    raw.includes("\\") ||
    /[\x00-\x1f\x7f]/.test(raw)
  ) {
    throw new ConnectorError("INVALID_INPUT", "Invalid attachment filename");
  }
  return raw;
}

function parseLimit(args) {
  const v = args?.limit;
  if (v === undefined || v === null) return DEFAULT_LIMIT;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > MAX_LIMIT) {
    throw new ConnectorError("INVALID_INPUT", `\`limit\` must be an integer between 1 and ${MAX_LIMIT}`);
  }
  return v;
}

function parseSinceMs(args) {
  const v = args?.since;
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") {
    throw new ConnectorError("INVALID_INPUT", "`since` must be YYYY-MM-DD or an ISO 8601 timestamp");
  }
  const t = v.trim();
  if (!t) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) {
    const ms = Date.parse(`${t}T00:00:00Z`);
    if (Number.isNaN(ms)) {
      throw new ConnectorError("INVALID_INPUT", "`since` must be YYYY-MM-DD or an ISO 8601 timestamp");
    }
    return ms;
  }
  if (!/^\d{4}-\d{2}-\d{2}T/.test(t)) {
    throw new ConnectorError("INVALID_INPUT", "`since` must be YYYY-MM-DD or an ISO 8601 timestamp");
  }
  const ms = Date.parse(t);
  if (Number.isNaN(ms)) {
    throw new ConnectorError("INVALID_INPUT", "`since` must be YYYY-MM-DD or an ISO 8601 timestamp");
  }
  return ms;
}

function utf8ByteLen(str) {
  let bytes = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
}

function clipText(str, maxChars, maxBytes = Infinity) {
  const s = str || "";
  const chars = Array.from(s);
  if (chars.length <= maxChars && utf8ByteLen(s) <= maxBytes) return s;
  if (maxChars <= 1 || maxBytes <= 3) return "…";
  let out = "";
  let usedChars = 0;
  let usedBytes = 0;
  const charBudget = maxChars - 1;
  const byteBudget = Number.isFinite(maxBytes) ? maxBytes - 3 : Infinity;
  for (const ch of chars) {
    const chBytes = utf8ByteLen(ch);
    if (usedChars + 1 > charBudget || usedBytes + chBytes > byteBudget) break;
    out += ch;
    usedChars += 1;
    usedBytes += chBytes;
  }
  const lastSpace = out.lastIndexOf(" ");
  const cut = lastSpace > Math.floor(out.length * 0.6) ? out.slice(0, lastSpace) : out;
  return `${cut.trimEnd()}…`;
}

function foldForSearch(raw) {
  return String(raw || "")
    .replace(/ß/g, "ss")
    .replace(/Ä/g, "Ae")
    .replace(/Ö/g, "Oe")
    .replace(/Ü/g, "Ue")
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function foldSimple(raw) {
  return String(raw || "")
    .replace(/ß/g, "ss")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function parseQueryTokens(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string" || Array.from(raw).length > 200) {
    throw new ConnectorError("INVALID_INPUT", "`query` must be text up to 200 characters");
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
  const sub = plain.slice(start);
  return `…${clipText(sub, maxChars - 1)}`;
}

// Pure ES2023 Base64url -> UTF-8 decoder (no browser `atob` or Node `Buffer` in QuickJS-NG).
const B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function decodeBase64UrlUtf8(input) {
  const clean = String(input || "").replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
  if (!clean || clean.length % 4 === 1) return null;
  const bytes = [];
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < clean.length; i++) {
    const v = B64_ALPHABET.indexOf(clean[i]);
    if (v === -1) return null;
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((acc >> bits) & 0xff);
    }
  }
  // Decode UTF-8 bytes into JS string (JWT claims are mostly ASCII; handle multibyte cleanly).
  let out = "";
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i++];
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
    } else if ((b0 & 0xe0) === 0xc0 && i < bytes.length) {
      const b1 = bytes[i++];
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
    } else if ((b0 & 0xf0) === 0xe0 && i + 1 < bytes.length) {
      const b1 = bytes[i++];
      const b2 = bytes[i++];
      out += String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f));
    } else if ((b0 & 0xf8) === 0xf0 && i + 2 < bytes.length) {
      const b1 = bytes[i++];
      const b2 = bytes[i++];
      const b3 = bytes[i++];
      const cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
      out += String.fromCodePoint(cp);
    } else {
      return null;
    }
  }
  return out;
}

function extractUserIdFromJwt(token) {
  if (typeof token !== "string" || token.includes("{{")) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const payloadStr = decodeBase64UrlUtf8(parts[1]);
  if (!payloadStr) return null;
  let claims;
  try {
    claims = JSON.parse(payloadStr);
  } catch {
    return null;
  }
  if (!claims || typeof claims !== "object") return null;
  const keys = [
    "uid",
    "sub",
    "userId",
    "id",
    "nameid",
    "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/nameidentifier",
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

function isMissingSecretError(err) {
  const msg = String(err?.message || err || "");
  return msg.includes("[MISSING_SECRET]") || msg.includes("is not configured");
}

function mapHttpError(status, op) {
  if (status === 401) {
    return new ConnectorError("UNAUTHORIZED", "School session expired or credentials were rejected", 401);
  }
  if (status === 403) {
    return new ConnectorError("FORBIDDEN", "School platform denied access to this resource", 403);
  }
  if (status === 404) {
    return new ConnectorError("NOT_FOUND", "Requested school item was not found", 404);
  }
  if (status === 429) {
    return new ConnectorError("RATE_LIMITED", "School platform rate-limited the request; try again shortly", 429);
  }
  return new ConnectorError(
    "UNAVAILABLE",
    `School platform returned HTTP ${status} for ${op}; the unofficial API may have changed`,
    status,
  );
}

async function apiJson(ctx, { op, method = "GET", path, query, token, json }) {
  const headers = {
    "ZUMO-API-VERSION": ZUMO_API_VERSION,
    Accept: "application/json",
  };
  if (token) headers["X-ZUMO-AUTH"] = token;
  const res = await ctx.http({
    method,
    url: `${API_BASE}/${path.replace(/^\/+/, "")}`,
    headers,
    query,
    json,
  });
  if (res.status < 200 || res.status >= 300) {
    throw mapHttpError(res.status, op);
  }
  if (!res.text || !res.text.trim()) return {};
  if (res.json !== null && res.json !== undefined) return res.json;
  try {
    return JSON.parse(res.text);
  } catch {
    throw new ConnectorError("UNAVAILABLE", `Unexpected JSON format from school platform for ${op}`);
  }
}

function parseLoginOutcome(data, final2fa) {
  const token = typeof data?.token === "string" ? data.token.trim() : "";
  if (!token) {
    throw new ConnectorError("UNAUTHORIZED", "School platform did not return a session token", 401);
  }
  const userObj = data?.user && typeof data.user === "object" ? data.user : null;
  let userId = typeof userObj?.id === "string" && userObj.id.trim() ? userObj.id.trim() : null;
  if (!userId) userId = extractUserIdFromJwt(token);
  if (!final2fa && userObj) {
    if (userObj.twoFactorAuthActive === true) {
      return { kind: "2fa_required", pendingToken: token, userId };
    }
    if (
      typeof userObj.twoFactorAuthStatus === "string" &&
      userObj.twoFactorAuthStatus.toLowerCase() === "required"
    ) {
      return { kind: "2fa_setup_required" };
    }
  }
  return { kind: "authenticated", token, userId };
}

function parsePage(data, op) {
  if (Array.isArray(data)) {
    return { results: data, count: data.length };
  }
  if (!data || typeof data !== "object" || !Array.isArray(data.results)) {
    throw new ConnectorError("UNAVAILABLE", `Unexpected paged response from school platform for ${op}`);
  }
  const count = typeof data.count === "number" ? data.count : data.results.length;
  return { results: data.results, count };
}

function parseInventoryPupils(rows, platform) {
  if (!Array.isArray(rows)) {
    throw new ConnectorError("UNAVAILABLE", "Unexpected inventory format from school platform");
  }
  const matchesPlatform = (row) => {
    const app = typeof row?.applicationType === "string" ? row.applicationType.toLowerCase() : null;
    if (!app) return true;
    if (platform === "wibi") return app === "wibi";
    return app !== "wibi" && app !== "theresianum";
  };
  const extract = (filterPlatform) => {
    const out = [];
    const seenPairs = new Set();
    for (const row of rows) {
      if (!row || typeof row !== "object") continue;
      if (filterPlatform && !matchesPlatform(row)) continue;
      const itemType = typeof row.itemType === "string" ? row.itemType : "";
      if (itemType && itemType.toLowerCase() !== "pupil") continue;
      if (row.isActive === false) continue;
      const pupilId = (typeof row.pupilId === "string" && row.pupilId.trim()) ||
        (typeof row.id === "string" && row.id.trim()) || "";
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
        schoolName: String(row.schoolName || row.organizationName || "").trim(),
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
    throw new ConnectorError("UNAVAILABLE", "Unexpected attachment list response from school platform");
  }
  const out = [];
  for (const item of data) {
    if (!item || typeof item !== "object" || typeof item.name !== "string") continue;
    if (!item.name.trim()) continue;
    out.push({
      name: item.name,
      size: typeof item.size === "number" && item.size >= 0 ? Math.floor(item.size) : 0,
    });
  }
  return out;
}

function parseChatOrganizations(data) {
  if (!Array.isArray(data)) return [];
  const out = [];
  for (const row of data) {
    if (row && typeof row === "object" && typeof row.id === "string" && row.id) {
      out.push({ id: row.id, name: String(row.name || "").trim() });
      if (out.length >= MAX_ORGS) break;
    }
  }
  return out;
}

function accountLabelFor(platform, pupils) {
  const seen = new Set();
  const names = [];
  for (const p of pupils || []) {
    const raw = typeof p?.pupilName === "string" ? p.pupilName.trim() : "";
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
    $skip: String(skip),
  };
  if (orderby) q.$orderby = orderby;
  if (inlineCount) q.$inlinecount = "allpages";
  return q;
}

// ---- Encrypted ctx.state management ----

function defaultState() {
  return {
    accounts: {
      schoolfox: { configured: null, token: null, userId: null, pupils: [], pupilsAt: 0, status: "unconfigured", lastCheckedAt: null, lastError: null },
      wibi: { configured: null, token: null, userId: null, pupils: [], pupilsAt: 0, status: "unconfigured", lastCheckedAt: null, lastError: null },
    },
  };
}

async function loadState(ctx) {
  const raw = await ctx.state.get();
  const base = defaultState();
  if (raw && typeof raw === "object" && raw.accounts && typeof raw.accounts === "object") {
    for (const p of PLATFORMS) {
      if (raw.accounts[p] && typeof raw.accounts[p] === "object") {
        base.accounts[p] = { ...base.accounts[p], ...raw.accounts[p] };
        if (!Array.isArray(base.accounts[p].pupils)) base.accounts[p].pupils = [];
      }
    }
  }
  return base;
}

async function saveStateSafe(ctx, state) {
  try {
    await ctx.state.set(state);
  } catch {
    // Ignore cache persistence errors so reads/writes still complete cleanly.
  }
}

// ---- Authentication & session recovery ----

function platformDisplayName(platform) {
  return platform === "wibi" ? "WiBi" : "SchoolFox";
}

function platformSecretKeys(platform) {
  return platform === "wibi"
    ? { user: "wibi_username", pass: "wibi_password", totp: "wibi_totp" }
    : { user: "schoolfox_username", pass: "schoolfox_password", totp: "schoolfox_totp" };
}

async function loginPlatform(ctx, platform) {
  const keys = platformSecretKeys(platform);
  const display = platformDisplayName(platform);
  let data;
  try {
    data = await apiJson(ctx, {
      op: "login",
      method: "POST",
      path: "api/Users/login",
      json: {
        username: `{{secret.${keys.user}}}`,
        password: `{{secret.${keys.pass}}}`,
        applicationType: applicationType(platform),
      },
    });
  } catch (err) {
    if (isMissingSecretError(err)) return { configured: false };
    throw err;
  }

  const outcome = parseLoginOutcome(data, false);
  if (outcome.kind === "authenticated") {
    return { configured: true, token: outcome.token, userId: outcome.userId };
  }
  if (outcome.kind === "2fa_setup_required") {
    throw new ConnectorError(
      "UNAUTHORIZED",
      `${display} requires finishing 2FA setup in the ${display} web app first`,
      401,
    );
  }
  // 2FA required: submit 6-digit TOTP generated by Rust host via `{{totp.<key>}}`.
  let twoFaData;
  try {
    twoFaData = await apiJson(ctx, {
      op: "login_2fa",
      method: "POST",
      path: "api/2fa/login",
      token: outcome.pendingToken,
      json: { password: `{{totp.${keys.totp}}}` },
    });
  } catch (err) {
    if (isMissingSecretError(err)) {
      throw new ConnectorError(
        "UNAUTHORIZED",
        `${display} 2FA is enabled on this account; enter your authenticator TOTP secret in Memore Connectors`,
        401,
      );
    }
    throw err;
  }
  const finalOutcome = parseLoginOutcome(twoFaData, true);
  if (finalOutcome.kind !== "authenticated") {
    throw new ConnectorError("UNAUTHORIZED", `${display} 2FA verification did not return a session token`, 401);
  }
  return {
    configured: true,
    token: finalOutcome.token,
    userId: finalOutcome.userId || outcome.userId,
  };
}

async function renewSessionToken(ctx, currentToken) {
  const data = await apiJson(ctx, {
    op: "token_renew",
    method: "GET",
    path: "api/Users/login/token",
    token: currentToken,
  });
  const outcome = parseLoginOutcome(data, true);
  if (outcome.kind !== "authenticated") {
    throw new ConnectorError("UNAUTHORIZED", "School token renewal did not return a valid session token", 401);
  }
  return { token: outcome.token, userId: outcome.userId };
}

async function ensureToken(ctx, state, platform) {
  const acc = state.accounts[platform];
  if (acc.token) return acc.token;
  return await recoverAccountToken(ctx, state, platform, null);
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
      // Fall through to full password (+ optional TOTP) re-login.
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
      throw new ConnectorError("NOT_FOUND", `${display} credentials are not configured in Memore Connectors`);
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
    if (err.code !== "NOT_FOUND") {
      acc.status = "error";
      acc.lastCheckedAt = nowIso();
      acc.lastError = err.rawMessage || err.message;
      await saveStateSafe(ctx, state);
    }
    throw err;
  }
}

async function withAccountRetry(ctx, state, platform, fn) {
  let tok = await ensureToken(ctx, state, platform);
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
    if (err.code === "UNAUTHORIZED" || err.status === 401) {
      const fresh = await recoverAccountToken(ctx, state, platform, tok);
      const res = await fn(fresh);
      state.accounts[platform].configured = true;
      state.accounts[platform].status = "connected";
      state.accounts[platform].lastCheckedAt = nowIso();
      state.accounts[platform].lastError = null;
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
  const raw = await withAccountRetry(ctx, state, platform, (tok) =>
    apiJson(ctx, { op: "inventory", method: "GET", path: "api/Common/Inventory", token: tok }),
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

// ---- Account discovery & selection ----

async function probePlatforms(ctx, state, targets) {
  const active = [];
  for (const p of targets) {
    try {
      await fetchInventory(ctx, state, p, true);
      active.push(p);
    } catch (err) {
      if (err.code === "NOT_FOUND" || isMissingSecretError(err)) {
        state.accounts[p].configured = false;
        state.accounts[p].status = "unconfigured";
        state.accounts[p].token = null;
        state.accounts[p].pupils = [];
      } else {
        // Configured, but currently failing (e.g. expired WiBi token); keep it visible so errors surface.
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
      (pup) => pup.pupilName.toLowerCase() === low || pup.pupilId.toLowerCase() === low,
    );
  });
}

async function selectAccounts(ctx, state, selector) {
  const rawSel = typeof selector === "string" ? selector.trim() : "";
  if (rawSel) {
    const low = rawSel.toLowerCase();
    if (low === "schoolfox" || low === "wibi") {
      return [low];
    }
  }
  let active = await ensureAccountsDiscovered(ctx, state);
  if (active.length === 0) {
    throw new ConnectorError(
      "NOT_FOUND",
      "No school accounts are connected. Configure SchoolFox or WiBi credentials in Memore Connectors.",
    );
  }
  if (!rawSel) return active;
  const low = rawSel.toLowerCase();
  let matched = matchPlatformsBySelector(state, active, low);
  if (matched.length === 0) {
    // Re-probe any previously unconfigured platform in case credentials were added after initial discovery.
    const unprobed = PLATFORMS.filter((p) => !active.includes(p));
    if (unprobed.length > 0) {
      const newlyActive = await probePlatforms(ctx, state, unprobed);
      active = [...active, ...newlyActive];
      matched = matchPlatformsBySelector(state, active, low);
    }
  }
  if (matched.length > 0) return matched;
  throw new ConnectorError("NOT_FOUND", `No connected school account matched \`${rawSel}\``);
}

function accountWarning(platform, acc, err) {
  return {
    accountId: platform,
    accountLabel: accountLabelFor(platform, acc.pupils),
    platform,
    code: err.code || "UNAVAILABLE",
    message: err.rawMessage || err.message || "School request failed",
  };
}

// ---- Message field extractors & interactive confirmation guards ----

function messageSender(raw) {
  return String(raw?.senderName || raw?.creatorName || raw?.createdByName || raw?.authorName || "").trim();
}

function messageDate(raw) {
  return String(raw?.updatedAt || raw?.createdAt || raw?.date || "").trim();
}

function messagePlainText(ctx, raw) {
  const html = raw?.content ?? raw?.text ?? raw?.body ?? "";
  return ctx.htmlToText(typeof html === "string" ? html : "");
}

function messageSubject(raw, plain) {
  for (const key of ["title", "subject", "header"]) {
    if (typeof raw?.[key] === "string" && raw[key].trim()) {
      return clipText(raw[key].trim(), 140);
    }
  }
  const firstLine = (plain || "").split(/\r?\n/)[0]?.trim() || "";
  if (firstLine) return clipText(firstLine, 90);
  return typeof raw?.messageType === "string" && raw.messageType ? raw.messageType : "Message";
}

function messageIsRead(raw) {
  if (typeof raw?.isRead === "boolean") return raw.isRead;
  if (typeof raw?.read === "boolean") return raw.read;
  if (typeof raw?.isSigned === "boolean") return raw.isSigned;
  return false;
}

function recipientRowIsConfirmed(obj) {
  if (!obj || typeof obj !== "object") return false;
  const hasSigner = typeof obj.signedByUserId === "string" && obj.signedByUserId.trim().length > 0;
  const hasDate = typeof obj.signingDate === "string" && obj.signingDate.trim().length > 0;
  return hasSigner || hasDate;
}

function messageIsConfirmed(raw) {
  if (typeof raw?.isSigned === "boolean") return raw.isSigned;
  if (Array.isArray(raw?.info) && raw.info[0] && typeof raw.info[0] === "object") {
    return recipientRowIsConfirmed(raw.info[0]);
  }
  return false;
}

function messageSupportsConfirmation(raw) {
  if (typeof raw?.isSigned === "boolean" || typeof raw?.signatureRequired === "boolean") {
    return true;
  }
  if (Array.isArray(raw?.info) && raw.info[0] && typeof raw.info[0] === "object") {
    if ("signedByUserId" in raw.info[0] || "signingDate" in raw.info[0]) return true;
  }
  return false;
}

function messageNeedsConfirmation(raw) {
  if (raw?.isOwned === true || raw?.isArchived === true || raw?.deleted === true) return false;
  if (!messageSupportsConfirmation(raw)) return false;
  return !messageIsConfirmed(raw);
}

function interactiveConfirmationBlocker(raw) {
  if (!raw || typeof raw !== "object") return null;
  const msgType = typeof raw.messageType === "string" ? raw.messageType.trim().toLowerCase() : "";
  if (msgType === "survey") {
    return "This school message is a poll/survey that requires choosing options or answering questions. Please respond in the SchoolFox/WiBi app.";
  }
  if (msgType === "event" && (raw.arePupilsInvited === true || raw.areParentsInvited === true)) {
    return "This school event asks for attendance choices (RSVP). Please respond in the SchoolFox/WiBi app.";
  }
  for (const key of [
    "surveyOptions",
    "messageSurveyOptions",
    "surveyQuestions",
    "options",
    "questions",
    "choices",
    "consentOptions",
  ]) {
    if (Array.isArray(raw[key]) && raw[key].length > 0) {
      return "This school message requires choosing an option or answering a form. Please complete it in the SchoolFox/WiBi app.";
    }
  }
  const choiceOrTextMsg =
    "This school message requires choosing an option or entering text. Please complete it in the SchoolFox/WiBi app.";
  if (typeof raw.answersType === "string") {
    const at = raw.answersType.toLowerCase();
    if (at === "giveoptions" || at === "text") return choiceOrTextMsg;
  }
  for (const key of ["requiresChoice", "requiresText", "requiresResponse", "textRequired"]) {
    if (raw[key] === true) return choiceOrTextMsg;
  }
  if (raw.messageProperties !== undefined && raw.messageProperties !== null) {
    let parsed = null;
    if (typeof raw.messageProperties === "object") {
      parsed = raw.messageProperties;
    } else if (typeof raw.messageProperties === "string") {
      try {
        parsed = JSON.parse(raw.messageProperties);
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
  if (!raw || typeof raw !== "object") return undefined;
  let sawIndicator = false;
  for (const [k, v] of Object.entries(raw)) {
    if (v === null || v === undefined) continue;
    const kl = k.toLowerCase();
    if (kl === "hasattachments" || kl === "hasfiles" || kl === "hasattachment" || kl === "hasfile") {
      if (typeof v === "boolean") {
        if (v) return true;
        sawIndicator = true;
      }
    } else if (
      kl === "numberofattachments" ||
      kl === "attachmentscount" ||
      kl === "attachmentcount" ||
      kl === "filescount" ||
      kl === "filecount" ||
      kl === "numberoffiles"
    ) {
      if (typeof v === "number") {
        if (v > 0) return true;
        sawIndicator = true;
      }
    } else if (
      kl === "attachments" ||
      kl === "files" ||
      kl === "filenames" ||
      kl === "fileids" ||
      kl === "attachedfiles"
    ) {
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
        const arr = ext.attachments || ext.files;
        if (Array.isArray(arr) && arr.length > 0) return true;
      }
    }
  }
  return sawIndicator ? false : undefined;
}

function resolveClassName(acc, detail) {
  if (typeof detail?.schoolClassName === "string" && detail.schoolClassName.trim()) {
    return detail.schoolClassName.trim();
  }
  const cid = typeof detail?.schoolClassId === "string" ? detail.schoolClassId : "";
  if (cid) {
    const found = (acc.pupils || []).find((p) => p.classId === cid);
    if (found) return found.className;
  }
  return "";
}

// ---- Confirmation helpers ----

async function resolveMessagePupilId(ctx, state, platform, detail) {
  const direct = (typeof detail?.pupilId === "string" && detail.pupilId.trim()) ||
    (typeof detail?.PupilId === "string" && detail.PupilId.trim()) || "";
  if (direct) return direct;
  const pupils = await fetchInventory(ctx, state, platform, false);
  const classId = typeof detail?.schoolClassId === "string" ? detail.schoolClassId.trim() : "";
  if (classId) {
    const matchingIds = [...new Set(pupils.filter((p) => p.classId === classId).map((p) => p.pupilId).filter(Boolean))];
    if (matchingIds.length === 1) return matchingIds[0];
  }
  const uniqueIds = [...new Set(pupils.map((p) => p.pupilId).filter(Boolean))];
  if (uniqueIds.length === 1) return uniqueIds[0];
  return null;
}

async function fetchRecipientRecord(ctx, state, platform, messageId, pupilId, detail) {
  if (Array.isArray(detail?.info)) {
    const matching = detail.info.filter((o) => {
      if (!o || typeof o !== "object") return false;
      if (typeof o.id !== "string" || !o.id.trim()) return false;
      if (pupilId && typeof o.pupilId === "string" && o.pupilId !== pupilId) return false;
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
  const raw = await withAccountRetry(ctx, state, platform, (tok) =>
    apiJson(ctx, {
      op: "message_related_pupils",
      method: "GET",
      path: "tables/MessageRelatedPupils",
      query: odataQuery(filter, "PupilName asc", top, 0, false),
      token: tok,
    }),
  );
  const page = parsePage(raw, "message_related_pupils");
  if (page.results.length === 0) {
    throw new ConnectorError("NOT_FOUND", "No recipient record found for this school message", 404);
  }
  if (page.results.length > 1) {
    throw new ConnectorError(
      "INVALID_INPUT",
      "Multiple child recipient records matched this message; specify `account`",
    );
  }
  const row = page.results[0];
  if (!row || typeof row !== "object" || Array.isArray(row)) {
    throw new ConnectorError("UNAVAILABLE", "Unexpected recipient record format from school platform");
  }
  return row;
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
  // Try token renewal endpoint, which returns `{ token, user: { id } }`.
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
  if (typeof recipientObj?.userId === "string") {
    const uid = recipientObj.userId.trim();
    if (uid && /^[A-Za-z0-9_-]{1,128}$/.test(uid)) return uid;
  }
  throw new ConnectorError(
    "UNAUTHORIZED",
    "Could not determine your SchoolFox/WiBi user ID for confirmation. Reconnect this account in Memore Connectors.",
    401,
  );
}

async function confirmLoadedMessage(ctx, state, platform, messageId, detail) {
  if (detail?.isOwned === true) {
    return { kind: "not_confirmable", reason: "Cannot confirm a school message that you sent yourself" };
  }
  if (detail?.isArchived === true || detail?.deleted === true) {
    return { kind: "not_confirmable", reason: "Archived or deleted school messages cannot be confirmed" };
  }
  const detailBlocker = interactiveConfirmationBlocker(detail);
  if (detailBlocker) {
    return { kind: "needs_parent_action", reason: detailBlocker };
  }

  const supportsConfirmation = messageSupportsConfirmation(detail);
  if (supportsConfirmation && messageIsConfirmed(detail)) {
    return { kind: "confirmed", recipientId: null, supportsConfirmation: true, alreadyConfirmed: true, signingDate: null };
  }
  if (!supportsConfirmation && messageIsRead(detail)) {
    return { kind: "confirmed", recipientId: null, supportsConfirmation: false, alreadyConfirmed: true, signingDate: null };
  }

  const pupilId = await resolveMessagePupilId(ctx, state, platform, detail);
  const recipient = await fetchRecipientRecord(ctx, state, platform, messageId, pupilId, detail);

  const recBlocker = interactiveConfirmationBlocker(recipient);
  if (recBlocker) {
    return { kind: "needs_parent_action", reason: recBlocker };
  }

  const recipientId = validateSchoolId(recipient.id, "recipientId");
  if (typeof recipient.messageId === "string" && recipient.messageId !== messageId) {
    throw new ConnectorError("UNAVAILABLE", "School recipient record did not match the requested message");
  }
  if (pupilId && typeof recipient.pupilId === "string" && recipient.pupilId !== pupilId) {
    throw new ConnectorError("UNAVAILABLE", "School recipient record did not match the message pupil");
  }

  if (supportsConfirmation && recipientRowIsConfirmed(recipient)) {
    return { kind: "confirmed", recipientId, supportsConfirmation: true, alreadyConfirmed: true, signingDate: null };
  }
  if (!supportsConfirmation && recipient.isRead === true) {
    return { kind: "confirmed", recipientId, supportsConfirmation: false, alreadyConfirmed: true, signingDate: null };
  }

  const patchBody = { ...recipient, isRead: true };
  let signingDate = null;
  if (supportsConfirmation) {
    const userId = await resolveAccountUserId(ctx, state, platform, recipient);
    signingDate = new Date().toISOString();
    patchBody.signedByUserId = userId;
    patchBody.signingDate = signingDate;
  }

  const patched = await withAccountRetry(ctx, state, platform, (tok) =>
    apiJson(ctx, {
      op: "confirm",
      method: "PATCH",
      path: `tables/MessageRelatedPupils/${recipientId}`,
      token: tok,
      json: patchBody,
    }),
  );
  if (typeof patched?.id === "string" && patched.id !== recipientId) {
    throw new ConnectorError("UNAVAILABLE", "School platform returned mismatched recipient ID on confirmation");
  }

  return {
    kind: "confirmed",
    recipientId,
    supportsConfirmation,
    alreadyConfirmed: false,
    signingDate,
  };
}

// ---- Actions ----

async function actionAccounts(ctx, state) {
  // Probe both platforms so newly added SchoolFox or WiBi credentials show up immediately.
  const active = [];
  for (const p of PLATFORMS) {
    const acc = state.accounts[p];
    try {
      await fetchInventory(ctx, state, p, false);
      active.push(p);
    } catch (err) {
      if (err.code === "NOT_FOUND" || isMissingSecretError(err)) {
        acc.configured = false;
        acc.status = "unconfigured";
        acc.token = null;
        acc.pupils = [];
      } else {
        acc.configured = true;
        acc.lastError = err.rawMessage || err.message;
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
      pupils: acc.pupils,
    };
  });
  await saveStateSafe(ctx, state);
  return { accounts };
}

async function actionMessages(ctx, state, args) {
  const explicitAccount = typeof args?.account === "string" && args.account.trim().length > 0;
  const platforms = await selectAccounts(ctx, state, args?.account);
  const limit = parseLimit(args);
  const sinceMs = parseSinceMs(args);
  if (args?.unread !== undefined && args?.unread !== null && typeof args.unread !== "boolean") {
    throw new ConnectorError("INVALID_INPUT", "`unread` must be boolean");
  }
  const unreadOnly = args?.unread === true;
  const queryObj = parseQueryTokens(args?.query);
  const fetchTop = sinceMs !== null || unreadOnly || queryObj ? Math.max(50, Math.min(limit, MAX_LIMIT)) : limit;

  const items = [];
  const warnings = [];
  const seenKeys = new Set();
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
        const raw = await withAccountRetry(ctx, state, p, (tok) =>
          apiJson(ctx, {
            op: "messages",
            method: "GET",
            path: "tables/Messages",
            query: odataQuery(filter, "UpdatedAt desc", fetchTop, 0, true),
            token: tok,
          }),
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
        const msgId = typeof raw?.id === "string" && raw.id ? raw.id : "";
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
        const plain = messagePlainText(ctx, raw);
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

        const item = {
          accountId: p,
          accountLabel,
          platform: p,
          messageId: msgId,
          sender,
          className: pupil.className,
          schoolName: pupil.schoolName,
          date: dateStr,
          messageType: typeof raw?.messageType === "string" && raw.messageType ? raw.messageType : "Message",
          subject,
          snippet: buildSnippet(plain, queryObj, SNIPPET_CHARS),
          read,
          needsConfirmation,
          confirmed,
        };
        const hasAtt = messageHasAttachments(raw);
        if (hasAtt !== undefined) item.hasAttachments = hasAtt;
        items.push({ sortKey: dateStr, item });
      }

      if (pageHasMore && !reachedSinceFloor) upstreamTruncated = true;
    }
  }

  items.sort((a, b) => (b.sortKey > a.sortKey ? 1 : b.sortKey < a.sortKey ? -1 : 0));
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

  const out = { messages, truncated };
  if (warnings.length > 0) out.warnings = warnings;
  return out;
}

async function fetchMessageDetail(ctx, state, platform, messageId) {
  const data = await withAccountRetry(ctx, state, platform, (tok) =>
    apiJson(ctx, {
      op: "message_detail",
      method: "GET",
      path: `tables/Messages/${messageId}`,
      token: tok,
    }),
  );
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new ConnectorError("UNAVAILABLE", "Unexpected message detail response from school platform");
  }
  return data;
}

async function fetchAttachmentsBestEffort(ctx, state, platform, messageId) {
  try {
    const raw = await withAccountRetry(ctx, state, platform, (tok) =>
      apiJson(ctx, {
        op: "attachments",
        method: "GET",
        path: `api/Files/Messages/${messageId}`,
        token: tok,
      }),
    );
    return parseAttachmentList(raw);
  } catch {
    return [];
  }
}

async function actionRead(ctx, state, args) {
  const messageId = validateSchoolId(args?.messageId, "messageId");
  const platforms = await selectAccounts(ctx, state, args?.account);

  let lastErr = null;
  for (const p of platforms) {
    let detail;
    try {
      detail = await fetchMessageDetail(ctx, state, p, messageId);
    } catch (err) {
      if (err.code === "NOT_FOUND" || err.code === "FORBIDDEN") {
        lastErr = err;
        continue;
      }
      throw err;
    }

    const attachments = await fetchAttachmentsBestEffort(ctx, state, p, messageId);
    const plain = messagePlainText(ctx, detail);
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
    };
    if (typeof detail.eventDate === "string") out.eventDate = detail.eventDate;
    if (typeof detail.dueDate === "string") out.dueDate = detail.dueDate;

    // Owner's 2026-12-03 decision: reading a message in full auto-confirms plain read receipts
    // (never answers polls, forms, RSVPs, or text replies; confirm errors never discard the body).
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
      out.confirmError = err.rawMessage || err.message;
    }

    return out;
  }

  throw lastErr || new ConnectorError("NOT_FOUND", "School message not found", 404);
}

async function actionConfirm(ctx, state, args) {
  const messageId = validateSchoolId(args?.messageId, "messageId");
  const platforms = await selectAccounts(ctx, state, args?.account);

  let lastErr = null;
  for (const p of platforms) {
    let detail;
    try {
      detail = await fetchMessageDetail(ctx, state, p, messageId);
    } catch (err) {
      if (err.code === "NOT_FOUND" || err.code === "FORBIDDEN") {
        lastErr = err;
        continue;
      }
      throw err;
    }

    const acc = state.accounts[p];
    const conf = await confirmLoadedMessage(ctx, state, p, messageId, detail);
    if (conf.kind === "not_confirmable") {
      throw new ConnectorError("INVALID_INPUT", conf.reason);
    }
    if (conf.kind === "needs_parent_action") {
      throw new ConnectorError("UNSUPPORTED", conf.reason);
    }
    const out = {
      accountId: p,
      accountLabel: accountLabelFor(p, acc.pupils),
      platform: p,
      messageId,
      confirmed: conf.supportsConfirmation,
      alreadyConfirmed: conf.alreadyConfirmed,
      read: true,
    };
    if (conf.recipientId) out.recipientId = conf.recipientId;
    if (conf.signingDate) out.signingDate = conf.signingDate;
    return out;
  }

  throw lastErr || new ConnectorError("NOT_FOUND", "School message not found", 404);
}

async function actionAttachment(ctx, state, args) {
  const messageId = validateSchoolId(args?.messageId, "messageId");
  const attachmentName = validateAttachmentName(args?.attachmentName);
  const platforms = await selectAccounts(ctx, state, args?.account);

  let lastErr = null;
  for (const p of platforms) {
    let list;
    try {
      const raw = await withAccountRetry(ctx, state, p, (tok) =>
        apiJson(ctx, {
          op: "attachments",
          method: "GET",
          path: `api/Files/Messages/${messageId}`,
          token: tok,
        }),
      );
      list = parseAttachmentList(raw);
    } catch (err) {
      if (err.code === "NOT_FOUND" || err.code === "FORBIDDEN") {
        lastErr = err;
        continue;
      }
      throw err;
    }

    const found = list.find((a) => a.name === attachmentName);
    if (!found) {
      lastErr = new ConnectorError(
        "NOT_FOUND",
        `Attachment \`${attachmentName}\` was not found on message ${messageId}`,
        404,
      );
      continue;
    }
    if (found.size > MAX_ATTACHMENT_BYTES) {
      throw new ConnectorError("PAYLOAD_TOO_LARGE", "Attachment exceeds the 20 MiB download limit");
    }

    const res = await withAccountRetry(ctx, state, p, async (tok) => {
      const r = await ctx.http({
        method: "GET",
        url: `${API_BASE}/api/Files/Messages/${messageId}`,
        headers: {
          "ZUMO-API-VERSION": ZUMO_API_VERSION,
          "X-ZUMO-AUTH": tok,
        },
        query: { fileName: attachmentName },
        binary: true,
      });
      if (r.status < 200 || r.status >= 300) {
        throw mapHttpError(r.status, "attachment_download");
      }
      return r;
    });

    if (!res.bytesRef) {
      throw new ConnectorError("UNAVAILABLE", "School platform returned an empty attachment");
    }
    const contentType = String(res.headers?.["content-type"] || "application/octet-stream")
      .split(";")[0]
      .trim();
    return {
      filename: attachmentName,
      mimeType: contentType || "application/octet-stream",
      bytesRef: res.bytesRef,
    };
  }

  throw lastErr || new ConnectorError("NOT_FOUND", "Attachment not found", 404);
}

async function actionConversations(ctx, state, args) {
  const explicitAccount = typeof args?.account === "string" && args.account.trim().length > 0;
  const platforms = await selectAccounts(ctx, state, args?.account);
  const limit = parseLimit(args);

  const convIdRaw = typeof args?.conversationId === "string" ? args.conversationId.trim() : "";
  if (convIdRaw) {
    const convId = validateSchoolId(convIdRaw, "conversationId");
    let lastErr = null;
    for (const p of platforms) {
      let page;
      try {
        const raw = await withAccountRetry(ctx, state, p, (tok) =>
          apiJson(ctx, {
            op: "conversation_messages",
            method: "GET",
            path: "tables/ConversationMessages",
            query: odataQuery(`ConversationId eq '${convId}'`, null, limit, 0, true),
            token: tok,
          }),
        );
        page = parsePage(raw, "conversation_messages");
      } catch (err) {
        if (err.code === "NOT_FOUND" || err.code === "FORBIDDEN") {
          lastErr = err;
          continue;
        }
        throw err;
      }

      const acc = state.accounts[p];
      const messages = page.results.slice(0, limit).map((m) => {
        const plain = ctx.htmlToText(typeof m?.content === "string" ? m.content : typeof m?.text === "string" ? m.text : "");
        const truncated = Array.from(plain).length > MAX_CHAT_MSG_CHARS;
        return {
          id: typeof m?.id === "string" ? m.id : "",
          sender: messageSender(m),
          date: messageDate(m),
          messageType: typeof m?.messageType === "string" && m.messageType ? m.messageType : "Text",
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
    throw lastErr || new ConnectorError("NOT_FOUND", "Conversation not found", 404);
  }

  // List conversations across selected accounts.
  const all = [];
  const warnings = [];
  for (const p of platforms) {
    const acc = state.accounts[p];
    let orgs = [];
    try {
      const rawOrgs = await withAccountRetry(ctx, state, p, (tok) =>
        apiJson(ctx, {
          op: "chat_orgs",
          method: "GET",
          path: "api/OrganizationsForConversations",
          query: { applicationType: applicationType(p) },
          token: tok,
        }),
      );
      orgs = parseChatOrganizations(rawOrgs);
    } catch (err) {
      if (err.code !== "NOT_FOUND") {
        if (explicitAccount) throw err;
        warnings.push(accountWarning(p, acc, err));
        continue;
      }
    }

    if (orgs.length === 0) {
      try {
        const pupils = await fetchInventory(ctx, state, p, false);
        const seen = new Set();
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
      let page;
      try {
        validateSchoolId(org.id, "schoolId");
        const raw = await withAccountRetry(ctx, state, p, (tok) =>
          apiJson(ctx, {
            op: "conversations",
            method: "GET",
            path: "tables/Conversations",
            query: odataQuery(`Deleted eq false and OrganizationId eq '${org.id}'`, null, limit, 0, true),
            token: tok,
          }),
        );
        page = parsePage(raw, "conversations");
      } catch (err) {
        if (explicitAccount) throw err;
        warnings.push(accountWarning(p, acc, err));
        continue;
      }

      for (const c of page.results) {
        const cid = typeof c?.id === "string" && c.id ? c.id : "";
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
            unreadCount:
              typeof c.unreadCount === "number"
                ? c.unreadCount
                : typeof c.unreadMessagesCount === "number"
                  ? c.unreadMessagesCount
                  : 0,
            isClosed: c.isClosed === true,
          },
        });
      }
    }
  }

  all.sort((a, b) => (b.sortKey > a.sortKey ? 1 : b.sortKey < a.sortKey ? -1 : 0));
  const total = all.length;
  const conversations = all.slice(0, limit).map((e) => e.item);
  const out = { conversations, count: total };
  if (warnings.length > 0) out.warnings = warnings;
  return out;
}

// ---- Exported entry points ----

export async function test(ctx) {
  const state = await loadState(ctx);
  const results = [];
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
          token: logged.token,
        });
        acc.pupils = parseInventoryPupils(rawInv, p);
        acc.pupilsAt = Date.now();
        acc.status = "connected";
        acc.lastCheckedAt = nowIso();
        acc.lastError = null;
        results.push({
          id: p,
          label: accountLabelFor(p, acc.pupils),
          platform: p,
          pupils: acc.pupils.length,
        });
      }
    } catch (err) {
      acc.configured = true;
      acc.status = "error";
      acc.lastCheckedAt = nowIso();
      acc.lastError = err.rawMessage || err.message;
      errors.push(`${p}: ${err.rawMessage || err.message}`);
    }
  }

  await saveStateSafe(ctx, state);

  if (errors.length > 0) {
    throw new ConnectorError("UNAUTHORIZED", errors.join("; "));
  }
  if (results.length === 0) {
    throw new ConnectorError(
      "INVALID_INPUT",
      "Configure at least one account in Memore Connectors: SchoolFox and/or WiBi (username + password, optional TOTP).",
    );
  }
  return { ok: true, accounts: results };
}

export async function run(ctx, action, args) {
  const state = await loadState(ctx);
  switch (action) {
    case "accounts":
      return await actionAccounts(ctx, state);
    case "messages":
      return await actionMessages(ctx, state, args || {});
    case "conversations":
      return await actionConversations(ctx, state, args || {});
    case "read":
      return await actionRead(ctx, state, args || {});
    case "confirm":
      return await actionConfirm(ctx, state, args || {});
    case "attachment":
      return await actionAttachment(ctx, state, args || {});
    default:
      throw new ConnectorError(
        "INVALID_INPUT",
        `Unknown school action \`${action}\`; expected accounts, messages, conversations, read, confirm, or attachment`,
      );
  }
}

export async function watch(ctx, cursor) {
  const state = await loadState(ctx);
  const platforms = await ensureAccountsDiscovered(ctx, state);
  const seenList = Array.isArray(cursor?.seen) ? cursor.seen.filter((s) => typeof s === "string") : [];
  const seenSet = new Set(seenList);
  const nextSeen = [...seenList];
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
        const raw = await withAccountRetry(ctx, state, p, (tok) =>
          apiJson(ctx, {
            op: "messages",
            method: "GET",
            path: "tables/Messages",
            query: odataQuery(filter, "UpdatedAt desc", 10, 0, true),
            token: tok,
          }),
        );
        const page = parsePage(raw, "messages");
        checkedAny = true;
        for (const msg of page.results) {
          const msgId = typeof msg?.id === "string" && msg.id ? msg.id : "";
          if (!msgId || !/^[A-Za-z0-9_-]{1,100}$/.test(msgId)) continue;
          const isRead = messageIsRead(msg);
          const needsConf = messageNeedsConfirmation(msg);
          if (!isRead || needsConf) {
            const opaqueId = `${p}:${msgId}`;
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
    throw lastErr || new ConnectorError("UNAVAILABLE", "No connected school accounts could be polled");
  }
  // Oldest-first order so `nextSeen` drops oldest IDs when capped and Memore's watcher emits newest first.
  discovered.sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
  const newIds = discovered.map((d) => d.opaqueId);
  for (const id of newIds) nextSeen.push(id);
  const trimmedSeen =
    nextSeen.length > MAX_SEEN_WATCH_IDS
      ? nextSeen.slice(nextSeen.length - MAX_SEEN_WATCH_IDS)
      : nextSeen;

  return {
    cursor: { seen: trimmedSeen },
    newIds,
  };
}
