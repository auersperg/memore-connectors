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

// ../shared/dav-mail/encoding.ts
var textEncoder = new TextEncoder();
var textDecoder = new TextDecoder("utf-8", { fatal: false });
var strictUtf8Decoder = new TextDecoder("utf-8", { fatal: true });
function bytesToBase64(bytes) {
  let bin = "";
  const chunk = 8192;
  for (let i = 0; i < bytes.byteLength; i += chunk) {
    const slice = bytes.subarray(i, Math.min(i + chunk, bytes.byteLength));
    bin += String.fromCharCode(...slice);
  }
  return btoa(bin);
}
function base64UrlEncode(bytes) {
  return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function base64UrlDecode(str) {
  if (!/^[A-Za-z0-9_-]*$/.test(str)) {
    throw new ModuleError("INVALID_INPUT", "Invalid base64url handle.");
  }
  let padded = str.replace(/-/g, "+").replace(/_/g, "/");
  const mod = padded.length % 4;
  if (mod === 1) throw new ModuleError("INVALID_INPUT", "Invalid base64url handle.");
  if (mod === 2) padded += "==";
  else if (mod === 3) padded += "=";
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function ensureTrailingSlash(url) {
  return url.endsWith("/") ? url : `${url}/`;
}
function digitsOnly(s) {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 48 && c <= 57) out += s[i];
  }
  return out;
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
        const cp = ch.codePointAt(0);
        if (prevAsciiLatin && cp >= 768 && cp <= 879) continue;
        if (cp < 128) {
          out += ch;
          prevAsciiLatin = cp >= 97 && cp <= 122 || cp >= 65 && cp <= 90;
        } else {
          const nfd = Array.from(ch.normalize("NFD"));
          if (nfd.length > 0) {
            const first = nfd[0];
            const fcp = first.codePointAt(0);
            const firstLatin = fcp >= 97 && fcp <= 122 || fcp >= 65 && fcp <= 90;
            out += first;
            prevAsciiLatin = firstLatin;
            for (let i = 1; i < nfd.length; i++) {
              const mcp = nfd[i].codePointAt(0);
              if (prevAsciiLatin && mcp >= 768 && mcp <= 879) continue;
              out += nfd[i];
            }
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
  tokens;
  fullBase;
  fullGerman;
  constructor(tokens, fullBase, fullGerman) {
    this.tokens = tokens;
    this.fullBase = fullBase;
    this.fullGerman = fullGerman;
  }
  static parse(query) {
    const trimmed = query.trim();
    if (!trimmed) return null;
    const tokens = [];
    for (const tok of trimmed.split(/\s+/)) {
      const b = foldBase(tok);
      const g = foldGerman(tok);
      if (b.length > 0) tokens.push([b, g]);
    }
    if (tokens.length === 0) return null;
    const joined = trimmed.split(/\s+/).join(" ");
    return new _FoldedQuery(tokens, foldBase(joined), foldGerman(joined));
  }
  matchesFields(fields) {
    const folded = fields.filter((s) => s.length > 0).map((s) => [foldBase(s), foldGerman(s)]);
    return this.matchesFoldedFields(folded);
  }
  matchesFoldedFields(folded) {
    return this.tokens.every(
      ([tb, tg]) => folded.some(([hb, hg]) => hb.includes(tb) || hg.includes(tg) || hb.includes(tg) || hg.includes(tb))
    );
  }
  matchTierFolded(hayBase, hayGerman) {
    if (hayBase === this.fullBase || hayGerman === this.fullGerman || hayBase === this.fullGerman || hayGerman === this.fullBase) {
      return 0;
    }
    if (hayBase.startsWith(this.fullBase) || hayGerman.startsWith(this.fullGerman) || hayBase.startsWith(this.fullGerman) || hayGerman.startsWith(this.fullBase)) {
      return 1;
    }
    return 2;
  }
};
function xmlEscape(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function localName(rawTag) {
  const idx = rawTag.lastIndexOf(":");
  return (idx >= 0 ? rawTag.slice(idx + 1) : rawTag).toLowerCase();
}
function decodeXmlEntities(text) {
  if (!text.includes("&")) return text;
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (m2, body) => {
    switch (body) {
      case "amp":
        return "&";
      case "lt":
        return "<";
      case "gt":
        return ">";
      case "quot":
        return '"';
      case "apos":
        return "'";
      default: {
        const isHex = body.startsWith("#x") || body.startsWith("#X");
        const cp = Number.parseInt(body.slice(isHex ? 2 : 1), isHex ? 16 : 10);
        if (Number.isFinite(cp) && cp >= 0 && cp <= 1114111 && !(cp >= 55296 && cp <= 57343)) {
          try {
            return String.fromCodePoint(cp);
          } catch {
            return m2;
          }
        }
        return m2;
      }
    }
  });
}
function parseAttributes(rawAttrStr) {
  const attrs = {};
  const re = /([A-Za-z_][A-Za-z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m2;
  while ((m2 = re.exec(rawAttrStr)) !== null) {
    attrs[localName(m2[1])] = decodeXmlEntities(m2[2] ?? m2[3] ?? "");
  }
  return attrs;
}
function is200Status(statusText) {
  const parts = statusText.trim().split(/\s+/);
  return parts.length >= 2 && parts[1] === "200";
}
function scanXml(xml, cb, malformedMsg = "Malformed WebDAV XML") {
  const len = xml.length;
  let pos = 0;
  let sawAnyTag = false;
  while (pos < len) {
    const lt = xml.indexOf("<", pos);
    if (lt < 0) {
      if (pos < len && cb.onText) cb.onText(decodeXmlEntities(xml.slice(pos)));
      break;
    }
    if (lt > pos && cb.onText) cb.onText(decodeXmlEntities(xml.slice(pos, lt)));
    if (xml.startsWith("<![CDATA[", lt)) {
      const end = xml.indexOf("]]>", lt + 9);
      if (end < 0) throw new ModuleError("UNAVAILABLE", malformedMsg);
      if (cb.onText) cb.onText(xml.slice(lt + 9, end));
      pos = end + 3;
      continue;
    }
    if (xml.startsWith("<!--", lt)) {
      const end = xml.indexOf("-->", lt + 4);
      if (end < 0) throw new ModuleError("UNAVAILABLE", malformedMsg);
      pos = end + 3;
      continue;
    }
    if (xml.startsWith("<?", lt)) {
      const end = xml.indexOf("?>", lt + 2);
      if (end < 0) throw new ModuleError("UNAVAILABLE", malformedMsg);
      pos = end + 2;
      continue;
    }
    if (xml.startsWith("<!", lt)) {
      const end = xml.indexOf(">", lt + 2);
      if (end < 0) throw new ModuleError("UNAVAILABLE", malformedMsg);
      pos = end + 1;
      continue;
    }
    let quote = null;
    let gt = -1;
    for (let i = lt + 1; i < len; i++) {
      const ch = xml[i];
      if (quote !== null) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ">") {
        gt = i;
        break;
      }
    }
    if (gt < 0) throw new ModuleError("UNAVAILABLE", malformedMsg);
    const inner = xml.slice(lt + 1, gt).trim();
    pos = gt + 1;
    if (!inner) throw new ModuleError("UNAVAILABLE", malformedMsg);
    sawAnyTag = true;
    if (inner.startsWith("/")) {
      const tagRaw = inner.slice(1).trim().split(/\s+/)[0];
      if (!tagRaw) throw new ModuleError("UNAVAILABLE", malformedMsg);
      cb.onEnd?.(localName(tagRaw));
    } else if (inner.endsWith("/")) {
      const body = inner.slice(0, -1).trim();
      const sp = body.search(/\s/);
      const tagRaw = sp === -1 ? body : body.slice(0, sp);
      const attrs = sp === -1 ? {} : parseAttributes(body.slice(sp + 1));
      if (!tagRaw) throw new ModuleError("UNAVAILABLE", malformedMsg);
      cb.onEmpty?.(localName(tagRaw), attrs);
    } else {
      const sp = inner.search(/\s/);
      const tagRaw = sp === -1 ? inner : inner.slice(0, sp);
      const attrs = sp === -1 ? {} : parseAttributes(inner.slice(sp + 1));
      if (!tagRaw) throw new ModuleError("UNAVAILABLE", malformedMsg);
      cb.onStart?.(localName(tagRaw), attrs);
    }
  }
  if (!sawAnyTag && xml.trim().length > 0) {
    throw new ModuleError("UNAVAILABLE", malformedMsg);
  }
}
function parseSingleHrefProp(xml, targetProp) {
  const stack = [];
  let inPropstat = false;
  let propstatHref = null;
  let propstatStatus = "";
  let textBuf = "";
  let found = null;
  const target = targetProp.toLowerCase();
  try {
    scanXml(xml, {
      onStart(name) {
        if (found !== null) return;
        if (name === "propstat") {
          inPropstat = true;
          propstatHref = null;
          propstatStatus = "";
        }
        textBuf = "";
        stack.push(name);
      },
      onText(t) {
        if (found !== null) return;
        textBuf += t;
      },
      onEnd(name) {
        if (found !== null) return;
        if (inPropstat) {
          if (name === "href" && stack.length >= 2 && stack[stack.length - 2] === target) {
            const trimmed = textBuf.trim();
            if (trimmed) propstatHref = trimmed;
          } else if (name === "status" && stack.length >= 2 && stack[stack.length - 2] === "propstat") {
            propstatStatus = textBuf.trim();
          } else if (name === "propstat") {
            if (propstatHref !== null && (!propstatStatus || is200Status(propstatStatus))) {
              found = propstatHref;
            }
            inPropstat = false;
          }
        }
        textBuf = "";
        stack.pop();
      }
    });
  } catch {
    return null;
  }
  return found;
}

// ../shared/dav-mail/dav.ts
var MAX_REDIRECTS = 5;
var MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
function effectivePort(u) {
  if (u.port) return u.port;
  return u.protocol === "https:" ? "443" : u.protocol === "http:" ? "80" : "";
}
function validateDavTargetUrl(cfg, target) {
  if (target.username || target.password) {
    throw new ModuleError("UNAVAILABLE", `Unexpected credentials in ${cfg.serviceLabel} URL.`);
  }
  if (target.protocol !== "https:" || effectivePort(target) !== "443") {
    throw new ModuleError("UNAVAILABLE", `Unexpected non-HTTPS redirect in ${cfg.serviceLabel}.`);
  }
  const baseHost = cfg.baseUrl.hostname.toLowerCase();
  const targetHost = target.hostname.toLowerCase();
  if (cfg.allowIcloudSubdomains && (baseHost === "icloud.com" || baseHost.endsWith(".icloud.com"))) {
    if (targetHost === "icloud.com" || targetHost.endsWith(".icloud.com")) return;
    throw new ModuleError("UNAVAILABLE", `Unexpected redirect outside iCloud in ${cfg.serviceLabel}.`);
  }
  if (targetHost !== baseHost) {
    throw new ModuleError("UNAVAILABLE", `Unexpected redirect outside configured ${cfg.serviceLabel} host.`);
  }
}
function resolveDavHref(cfg, base, href) {
  let joined;
  try {
    joined = new URL(href.trim(), base);
  } catch {
    throw new ModuleError("UNAVAILABLE", `Invalid URL in ${cfg.serviceLabel} response.`);
  }
  validateDavTargetUrl(cfg, joined);
  return joined;
}
function checkDavReadStatus(status, serviceLabel, resourceLabel) {
  if (status >= 200 && status < 300 || status === 207) return;
  if (status === 401 || status === 403) {
    throw new ModuleError("UNAUTHORIZED", `${serviceLabel} credentials were rejected.`);
  }
  if (status === 404) {
    throw new ModuleError("NOT_FOUND", `${resourceLabel} not found.`);
  }
  if (status === 412) {
    throw new ModuleError("CONFLICT", `${resourceLabel} changed elsewhere; re-read and try again.`);
  }
  if (status === 429) {
    throw new ModuleError("RATE_LIMITED", `${serviceLabel} rate limit exceeded.`);
  }
  throw new ModuleError("UNAVAILABLE", `${serviceLabel} returned HTTP ${status}.`);
}
function checkDavWriteStatus(status, serviceLabel, resourceLabel) {
  if (status >= 200 && status < 300) return;
  if (status === 412) {
    throw new ModuleError("CONFLICT", `${resourceLabel} changed elsewhere; re-read and try again.`);
  }
  if (status === 401) {
    throw new ModuleError("UNAUTHORIZED", `${serviceLabel} credentials were rejected.`);
  }
  if (status === 403) {
    throw new ModuleError("FORBIDDEN", `${serviceLabel} collection is read-only or write permission was denied.`);
  }
  if (status === 404) {
    throw new ModuleError("NOT_FOUND", `${resourceLabel} not found.`);
  }
  if (status === 429) {
    throw new ModuleError("RATE_LIMITED", `${serviceLabel} rate limit exceeded.`);
  }
  throw new ModuleError("UNAVAILABLE", `${serviceLabel} write failed with HTTP ${status}.`);
}
async function readBoundedText(resp, serviceLabel) {
  const cl = resp.headers.get("content-length");
  if (cl !== null) {
    const parsed = Number(cl);
    if (Number.isFinite(parsed) && parsed > MAX_RESPONSE_BYTES) {
      await resp.body?.cancel().catch(() => {
      });
      throw new ModuleError("PAYLOAD_TOO_LARGE", `${serviceLabel} response exceeded 8 MiB limit.`);
    }
  }
  if (!resp.body) return "";
  const reader = resp.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (; ; ) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > MAX_RESPONSE_BYTES) {
          await reader.cancel().catch(() => {
          });
          throw new ModuleError("PAYLOAD_TOO_LARGE", `${serviceLabel} response exceeded 8 MiB limit.`);
        }
        chunks.push(value);
      }
    }
  } catch (err) {
    if (err instanceof ModuleError) throw err;
    throw new ModuleError("UNAVAILABLE", `Failed to read ${serviceLabel} response.`);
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
    return strictUtf8Decoder.decode(merged);
  } catch {
    return new TextDecoder("utf-8", { fatal: false }).decode(merged);
  }
}
async function davSend(cfg, auth, method, url, opts = {}) {
  let currentUrl = new URL(url.href);
  validateDavTargetUrl(cfg, currentUrl);
  const authHeader = auth.basic("username", "password");
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const headers = {
      authorization: authHeader
    };
    if (opts.depth !== void 0) headers.depth = opts.depth;
    if (opts.contentType !== void 0) headers["content-type"] = opts.contentType;
    if (opts.ifMatch !== void 0) headers["if-match"] = opts.ifMatch;
    if (opts.ifNoneMatch !== void 0) headers["if-none-match"] = opts.ifNoneMatch;
    let resp;
    try {
      resp = await fetch(currentUrl.href, {
        method,
        headers,
        ...opts.body !== void 0 ? { body: opts.body } : {},
        redirect: "manual"
      });
    } catch (err) {
      if (err instanceof ModuleError) throw err;
      throw new ModuleError("UNAVAILABLE", `Could not reach ${cfg.serviceLabel}.`);
    }
    const status = resp.status;
    if (status === 301 || status === 302 || status === 307 || status === 308) {
      const loc = resp.headers.get("location");
      if (loc) {
        await resp.body?.cancel().catch(() => {
        });
        currentUrl = resolveDavHref(cfg, currentUrl, loc);
        continue;
      }
    }
    const body = await readBoundedText(resp, cfg.serviceLabel);
    return { status, finalUrl: currentUrl, headers: resp.headers, body };
  }
  throw new ModuleError("UNAVAILABLE", `Too many redirects from ${cfg.serviceLabel}.`);
}
function davPropfind(cfg, auth, url, depth, body) {
  return davSend(cfg, auth, "PROPFIND", url, {
    depth,
    contentType: "application/xml; charset=utf-8",
    body
  });
}
function davReport(cfg, auth, url, depth, body) {
  return davSend(cfg, auth, "REPORT", url, {
    depth,
    contentType: "application/xml; charset=utf-8",
    body
  });
}

// ../shared/dav-mail/ical.ts
var pad2 = (n) => String(n).padStart(2, "0");
var pad4 = (n) => String(n).padStart(4, "0");
function isControlCode(c) {
  return c >= 0 && c <= 31 || c === 127;
}
function sanitizeText(s) {
  const norm = s.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  let out = "";
  for (let i = 0; i < norm.length; i++) {
    const c = norm.charCodeAt(i);
    if (isControlCode(c) && c !== 9 && c !== 10) continue;
    out += norm[i];
  }
  return out;
}
function escapeIcalText(s) {
  return sanitizeText(s).replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\n/g, "\\n");
}
function unescapeIcalText(s) {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "\\" && i + 1 < s.length) {
      const n = s[++i];
      if (n === "n" || n === "N") out += "\n";
      else if (n === "\\" || n === ";" || n === ",") out += n;
      else out += `\\${n}`;
    } else {
      out += s[i];
    }
  }
  return out;
}
function formatDateIso(d) {
  return `${pad4(d.year)}-${pad2(d.month)}-${pad2(d.day)}`;
}
function formatDateBasic(d) {
  return `${pad4(d.year)}${pad2(d.month)}${pad2(d.day)}`;
}
function formatLocalIso(l) {
  return `${pad4(l.year)}-${pad2(l.month)}-${pad2(l.day)}T${pad2(l.hour)}:${pad2(l.minute)}:${pad2(l.second)}`;
}
function formatLocalBasic(l) {
  return `${pad4(l.year)}${pad2(l.month)}${pad2(l.day)}T${pad2(l.hour)}${pad2(l.minute)}${pad2(l.second)}`;
}
function formatOffset(offsetSec) {
  const sign = offsetSec >= 0 ? "+" : "-";
  const abs = Math.abs(offsetSec);
  return `${sign}${pad2(Math.floor(abs / 3600))}:${pad2(Math.floor(abs % 3600 / 60))}`;
}
function formatUtcIso(utcMs) {
  const d = new Date(utcMs);
  return `${pad4(d.getUTCFullYear())}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}T${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}Z`;
}
function formatUtcBasic(utcMs) {
  const d = new Date(utcMs);
  return `${pad4(d.getUTCFullYear())}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}T${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}${pad2(d.getUTCSeconds())}Z`;
}
function addDaysToDate(d, days) {
  const dt = new Date(Date.UTC(d.year, d.month - 1, d.day + days));
  return { year: dt.getUTCFullYear(), month: dt.getUTCMonth() + 1, day: dt.getUTCDate() };
}
function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}
function dayOfWeek(d) {
  return new Date(Date.UTC(d.year, d.month - 1, d.day)).getUTCDay();
}
function localToNaiveMs(l) {
  return Date.UTC(l.year, l.month - 1, l.day, l.hour, l.minute, l.second);
}
function naiveMsToLocal(ms) {
  const d = new Date(ms);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds()
  };
}
function isValidYmd(y, m2, d) {
  if (m2 < 1 || m2 > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m2 - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m2 - 1 && dt.getUTCDate() === d;
}
function isValidHms(h, mi, s) {
  return h >= 0 && h <= 23 && mi >= 0 && mi <= 59 && s >= 0 && s <= 59;
}
var WINDOWS_TZ_ALIASES = {
  "W. Europe Standard Time": "Europe/Berlin",
  "Central European Standard Time": "Europe/Berlin",
  "Central Europe Standard Time": "Europe/Berlin",
  "Romance Standard Time": "Europe/Paris",
  "GMT Standard Time": "Europe/London",
  "FLE Standard Time": "Europe/Helsinki",
  "GTB Standard Time": "Europe/Bucharest",
  "Russian Standard Time": "Europe/Moscow",
  "Turkey Standard Time": "Europe/Istanbul",
  "Israel Standard Time": "Asia/Jerusalem",
  "Arabian Standard Time": "Asia/Dubai",
  "India Standard Time": "Asia/Kolkata",
  "China Standard Time": "Asia/Shanghai",
  "Singapore Standard Time": "Asia/Singapore",
  "Tokyo Standard Time": "Asia/Tokyo",
  "AUS Eastern Standard Time": "Australia/Sydney",
  "Eastern Standard Time": "America/New_York",
  "US Eastern Standard Time": "America/New_York",
  "Central Standard Time": "America/Chicago",
  "Mountain Standard Time": "America/Denver",
  "Pacific Standard Time": "America/Los_Angeles",
  UTC: "UTC",
  GMT: "UTC",
  "Etc/UTC": "UTC",
  "Etc/GMT": "UTC"
};
function isValidIanaTz(tz) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
function resolveTz(name) {
  const trimmed = name.trim().replace(/^"+|"+$/g, "");
  if (!trimmed) return null;
  if (isValidIanaTz(trimmed)) return trimmed;
  if (trimmed.startsWith("/")) {
    const segs = trimmed.split("/").filter(Boolean);
    for (const take of [3, 2]) {
      if (segs.length >= take) {
        const cand = segs.slice(segs.length - take).join("/");
        if (isValidIanaTz(cand)) return cand;
      }
    }
  }
  const alias = WINDOWS_TZ_ALIASES[trimmed];
  return alias && isValidIanaTz(alias) ? alias : null;
}
function utcMsToLocalInTz(utcMs, ianaTz) {
  const dtf = new Intl.DateTimeFormat("en-CA", {
    timeZone: ianaTz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  });
  let year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0;
  for (const p of dtf.formatToParts(new Date(utcMs))) {
    if (p.type === "year") year = Number(p.value);
    else if (p.type === "month") month = Number(p.value);
    else if (p.type === "day") day = Number(p.value);
    else if (p.type === "hour") hour = Number(p.value) === 24 ? 0 : Number(p.value);
    else if (p.type === "minute") minute = Number(p.value);
    else if (p.type === "second") second = Number(p.value);
  }
  return { year, month, day, hour, minute, second };
}
function tzOffsetSecAtUtcMs(utcMs, ianaTz) {
  const local = utcMsToLocalInTz(utcMs, ianaTz);
  return Math.round((localToNaiveMs(local) - utcMs) / 1e3);
}
function localEq(a, b) {
  return a.year === b.year && a.month === b.month && a.day === b.day && a.hour === b.hour && a.minute === b.minute && a.second === b.second;
}
function localInTzToUtc(local, ianaTz) {
  const naiveMs = localToNaiveMs(local);
  const offBefore = tzOffsetSecAtUtcMs(naiveMs - 18 * 3600 * 1e3, ianaTz);
  const offAfter = tzOffsetSecAtUtcMs(naiveMs + 18 * 3600 * 1e3, ianaTz);
  const candidates = [];
  const tried = /* @__PURE__ */ new Set();
  for (const off of [offBefore, offAfter]) {
    if (tried.has(off)) continue;
    tried.add(off);
    const u = naiveMs - off * 1e3;
    if (localEq(utcMsToLocalInTz(u, ianaTz), local)) candidates.push({ utcMs: u, offsetSec: off });
  }
  if (candidates.length > 0) {
    candidates.sort((a, b) => a.utcMs - b.utcMs);
    return { ...candidates[0], effectiveLocal: local };
  }
  const shifted = naiveMsToLocal(naiveMs + 3600 * 1e3);
  const shiftedNaive = localToNaiveMs(shifted);
  const offShifted = tzOffsetSecAtUtcMs(shiftedNaive - offAfter * 1e3, ianaTz);
  return { utcMs: shiftedNaive - offShifted * 1e3, offsetSec: offShifted, effectiveLocal: shifted };
}
var ISO_DT_RE = /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?([Zz]|([+-])(\d{2}):?(\d{2}))$/;
var NAIVE_DT_RE = /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2})(?::(\d{2}))?$/;
var DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
function parseIsoDatetime(raw) {
  const m2 = ISO_DT_RE.exec(raw.trim());
  if (!m2) return null;
  const [y, mo, d, h, mi, s] = [
    Number(m2[1]),
    Number(m2[2]),
    Number(m2[3]),
    Number(m2[4]),
    Number(m2[5]),
    m2[6] ? Number(m2[6]) : 0
  ];
  if (!isValidYmd(y, mo, d) || !isValidHms(h, mi, s)) return null;
  const isZulu = m2[7].toUpperCase() === "Z";
  let offsetSec = 0;
  if (!isZulu) {
    const sign = m2[8] === "-" ? -1 : 1;
    const [oh, om] = [Number(m2[9]), Number(m2[10])];
    if (oh > 23 || om > 59) return null;
    offsetSec = sign * (oh * 3600 + om * 60);
  }
  return { utcMs: Date.UTC(y, mo - 1, d, h, mi, s) - offsetSec * 1e3, offsetSec, isZulu };
}
function displayZoneFromTzName(name) {
  if (!isValidIanaTz(name)) throw new ModuleError("INVALID_INPUT", `Unknown IANA timeZone "${name}".`);
  return { kind: "tz", tz: name };
}
function displayZoneFromIsoOffset(raw) {
  const t = raw.trim();
  if (t.endsWith("Z") || t.endsWith("z")) return void 0;
  const p = parseIsoDatetime(t);
  return p ? { kind: "offset", offsetSec: p.offsetSec } : void 0;
}
function displayZoneLocalToUtcMs(zone, local) {
  return zone.kind === "tz" ? localInTzToUtc(local, zone.tz).utcMs : localToNaiveMs(local) - zone.offsetSec * 1e3;
}
function displayZoneFormatUtc(zone, utcMs) {
  if (zone.kind === "tz") {
    const local = utcMsToLocalInTz(utcMs, zone.tz);
    return `${formatLocalIso(local)}${formatOffset(tzOffsetSecAtUtcMs(utcMs, zone.tz))}`;
  }
  return `${formatLocalIso(naiveMsToLocal(utcMs + zone.offsetSec * 1e3))}${formatOffset(zone.offsetSec)}`;
}
function isAllDay(t) {
  return t.kind === "date";
}
function eventTimeToUtcMs(t, zone) {
  switch (t.kind) {
    case "date": {
      const local = { ...t.date, hour: 0, minute: 0, second: 0 };
      return zone ? displayZoneLocalToUtcMs(zone, local) : localToNaiveMs(local);
    }
    case "utc":
      return t.utcMs;
    case "zoned": {
      const iana = resolveTz(t.tz);
      return iana ? localInTzToUtc(t.local, iana).utcMs : localToNaiveMs(t.local);
    }
    case "floating":
      return zone ? displayZoneLocalToUtcMs(zone, t.local) : localToNaiveMs(t.local);
  }
}
function formatEventTimeIso(t, zone) {
  switch (t.kind) {
    case "date":
      return formatDateIso(t.date);
    case "utc":
      return zone ? displayZoneFormatUtc(zone, t.utcMs) : formatUtcIso(t.utcMs);
    case "zoned": {
      const iana = resolveTz(t.tz);
      if (iana) {
        const res = localInTzToUtc(t.local, iana);
        return `${formatLocalIso(res.effectiveLocal)}${formatOffset(res.offsetSec)}`;
      }
      return formatLocalIso(t.local);
    }
    case "floating":
      return zone ? displayZoneFormatUtc(zone, displayZoneLocalToUtcMs(zone, t.local)) : formatLocalIso(t.local);
  }
}
function recurrenceKey(t) {
  return t.kind === "date" ? formatDateBasic(t.date) : formatUtcBasic(eventTimeToUtcMs(t));
}
function recurrenceHandleKey(t) {
  return t.kind === "date" ? formatDateIso(t.date) : formatUtcIso(eventTimeToUtcMs(t));
}
function addDurationMs(t, durMs) {
  switch (t.kind) {
    case "date":
      return { kind: "date", date: addDaysToDate(t.date, Math.max(1, Math.trunc(durMs / 864e5))) };
    case "utc":
      return { kind: "utc", utcMs: t.utcMs + durMs };
    case "zoned": {
      const iana = resolveTz(t.tz);
      if (iana) {
        const endUtc = localInTzToUtc(t.local, iana).utcMs + durMs;
        return { kind: "zoned", local: utcMsToLocalInTz(endUtc, iana), tz: t.tz };
      }
      return { kind: "zoned", local: naiveMsToLocal(localToNaiveMs(t.local) + durMs), tz: t.tz };
    }
    case "floating":
      return { kind: "floating", local: naiveMsToLocal(localToNaiveMs(t.local) + durMs) };
  }
}
function matchTemplate(t, template) {
  switch (template.kind) {
    case "date": {
      if (t.kind === "date") return t;
      const d = new Date(eventTimeToUtcMs(t));
      return { kind: "date", date: { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() } };
    }
    case "utc":
      return { kind: "utc", utcMs: eventTimeToUtcMs(t) };
    case "zoned": {
      const iana = resolveTz(template.tz);
      return iana ? { kind: "zoned", local: utcMsToLocalInTz(eventTimeToUtcMs(t), iana), tz: template.tz } : { kind: "utc", utcMs: eventTimeToUtcMs(t) };
    }
    case "floating":
      if (t.kind === "floating") return t;
      if (t.kind === "zoned") return { kind: "floating", local: t.local };
      return { kind: "floating", local: naiveMsToLocal(eventTimeToUtcMs(t)) };
  }
}
function parseUserTime(value, allDay, timeZone) {
  const v = value.trim();
  if (!v) throw new ModuleError("INVALID_INPUT", "Time value is required.");
  if (allDay === true || DATE_RE.test(v)) {
    const m2 = DATE_RE.exec(v.slice(0, 10));
    if (!m2) throw new ModuleError("INVALID_INPUT", "All-day date must be YYYY-MM-DD.");
    const [year2, month2, day2] = [Number(m2[1]), Number(m2[2]), Number(m2[3])];
    if (!isValidYmd(year2, month2, day2)) throw new ModuleError("INVALID_INPUT", "Invalid calendar date.");
    return { kind: "date", date: { year: year2, month: month2, day: day2 } };
  }
  if (timeZone !== void 0 && !isValidIanaTz(timeZone)) {
    throw new ModuleError("INVALID_INPUT", `Unknown IANA timeZone "${timeZone}".`);
  }
  const iso = parseIsoDatetime(v);
  if (iso) {
    return timeZone ? { kind: "zoned", local: utcMsToLocalInTz(iso.utcMs, timeZone), tz: timeZone } : { kind: "utc", utcMs: iso.utcMs };
  }
  const nm = NAIVE_DT_RE.exec(v);
  if (!nm) {
    throw new ModuleError(
      "INVALID_INPUT",
      "Timestamp must be ISO 8601 with offset, local ISO with timeZone, or YYYY-MM-DD."
    );
  }
  const [year, month, day, hour, minute, second] = [
    Number(nm[1]),
    Number(nm[2]),
    Number(nm[3]),
    Number(nm[4]),
    Number(nm[5]),
    nm[6] ? Number(nm[6]) : 0
  ];
  if (!isValidYmd(year, month, day) || !isValidHms(hour, minute, second)) {
    throw new ModuleError("INVALID_INPUT", "Invalid timestamp.");
  }
  if (!timeZone) {
    throw new ModuleError("INVALID_INPUT", "Local datetime without offset requires timeZone.");
  }
  return { kind: "zoned", local: { year, month, day, hour, minute, second }, tz: timeZone };
}
function parseWindowBound(raw, isEnd, zone) {
  const iso = parseIsoDatetime(raw);
  if (iso) return iso.utcMs;
  const dm = DATE_RE.exec(raw.trim());
  if (dm) {
    const [year, month, day] = [Number(dm[1]), Number(dm[2]), Number(dm[3])];
    if (isValidYmd(year, month, day)) {
      const local = isEnd ? { year, month, day, hour: 23, minute: 59, second: 59 } : { year, month, day, hour: 0, minute: 0, second: 0 };
      return zone ? displayZoneLocalToUtcMs(zone, local) : localToNaiveMs(local);
    }
  }
  throw new ModuleError("INVALID_INPUT", "Date bounds must be ISO 8601.");
}
function validateIcsUrl(raw) {
  const t = raw.trim();
  if (!t || t.length > 2e3 || /[\r\n\s]/.test(t)) {
    throw new ModuleError("INVALID_INPUT", "Invalid event URL.");
  }
  try {
    const u = new URL(t);
    if (u.protocol !== "http:" && u.protocol !== "https:") {
      throw new ModuleError("INVALID_INPUT", "Event URL must use http:// or https://.");
    }
    return u.href;
  } catch (err) {
    if (err instanceof ModuleError) throw err;
    throw new ModuleError("INVALID_INPUT", "Invalid event URL.");
  }
}
var ALLOWED_RRULE_KEYS = /* @__PURE__ */ new Set([
  "FREQ",
  "INTERVAL",
  "COUNT",
  "UNTIL",
  "BYDAY",
  "BYMONTHDAY",
  "BYMONTH",
  "WKST",
  "BYSETPOS"
]);
var ALLOWED_FREQS = /* @__PURE__ */ new Set(["DAILY", "WEEKLY", "MONTHLY", "YEARLY"]);
var WEEKDAY_MAP = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
function normalizeRrule(raw) {
  let s = raw.trim();
  if (s.toUpperCase().startsWith("RRULE:")) s = s.slice(6).trim();
  if (!s || s.length > 500 || /[\r\n\s:"]/.test(s)) {
    throw new ModuleError("INVALID_INPUT", "Invalid RRULE.");
  }
  const parts = [];
  const seen = /* @__PURE__ */ new Set();
  let freq = "";
  for (const seg of s.split(";")) {
    if (!seg) continue;
    const eq = seg.indexOf("=");
    if (eq <= 0 || eq === seg.length - 1) throw new ModuleError("INVALID_INPUT", "Invalid RRULE segment.");
    const k = seg.slice(0, eq).toUpperCase();
    const v = seg.slice(eq + 1).toUpperCase();
    if (!ALLOWED_RRULE_KEYS.has(k) || seen.has(k)) {
      throw new ModuleError("INVALID_INPUT", `Unsupported or duplicate RRULE part "${k}".`);
    }
    seen.add(k);
    if (k === "FREQ") {
      if (!ALLOWED_FREQS.has(v)) throw new ModuleError("INVALID_INPUT", `Unsupported RRULE FREQ "${v}".`);
      freq = v;
    } else if (k === "INTERVAL" || k === "COUNT") {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1 || n > 1e4) {
        throw new ModuleError("INVALID_INPUT", `Invalid RRULE ${k}.`);
      }
    }
    parts.push(`${k}=${v}`);
  }
  if (!freq) throw new ModuleError("INVALID_INPUT", "RRULE requires FREQ.");
  if (seen.has("COUNT") && seen.has("UNTIL")) {
    throw new ModuleError("INVALID_INPUT", "RRULE cannot combine COUNT and UNTIL.");
  }
  return parts.join(";");
}
function unfoldIcal(ics) {
  const lines = ics.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const out = [];
  for (const line of lines) {
    if ((line.startsWith(" ") || line.startsWith("	")) && out.length > 0) {
      out[out.length - 1] += line.slice(1);
    } else if (line.length > 0) {
      out.push(line);
    }
  }
  return out;
}
function foldIcalLine(line) {
  if (textEncoder.encode(line).byteLength <= 75) return `${line}\r
`;
  let out = "";
  let first = true;
  let chunk = "";
  let chunkBytes = 0;
  for (const ch of line) {
    const chBytes = textEncoder.encode(ch).byteLength;
    const limit = first ? 75 : 74;
    if (chunkBytes + chBytes > limit && chunkBytes > 0) {
      out += `${first ? "" : " "}${chunk}\r
`;
      first = false;
      chunk = ch;
      chunkBytes = chBytes;
    } else {
      chunk += ch;
      chunkBytes += chBytes;
    }
  }
  if (chunk.length > 0) out += `${first ? "" : " "}${chunk}\r
`;
  return out;
}
function parseIcalProp(line) {
  let inQuote = false;
  let colon = -1;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') inQuote = !inQuote;
    else if (ch === ":" && !inQuote) {
      colon = i;
      break;
    }
  }
  if (colon <= 0) return null;
  const head = line.slice(0, colon);
  const value = line.slice(colon + 1);
  const segs = [];
  let start = 0;
  inQuote = false;
  for (let i = 0; i < head.length; i++) {
    if (head[i] === '"') inQuote = !inQuote;
    else if (head[i] === ";" && !inQuote) {
      segs.push(head.slice(start, i));
      start = i + 1;
    }
  }
  segs.push(head.slice(start));
  const name = segs[0].trim().toUpperCase();
  const params = {};
  for (let i = 1; i < segs.length; i++) {
    const seg = segs[i].trim();
    const eq = seg.indexOf("=");
    if (eq <= 0) continue;
    const pk = seg.slice(0, eq).trim().toUpperCase();
    const pvRaw = seg.slice(eq + 1);
    const vals = [];
    let vs = 0;
    let iq = false;
    for (let j = 0; j < pvRaw.length; j++) {
      if (pvRaw[j] === '"') iq = !iq;
      else if (pvRaw[j] === "," && !iq) {
        vals.push(pvRaw.slice(vs, j).trim().replace(/^"(.*)"$/, "$1"));
        vs = j + 1;
      }
    }
    vals.push(pvRaw.slice(vs).trim().replace(/^"(.*)"$/, "$1"));
    params[pk] = vals;
  }
  return { name, params, value };
}
function parseIcal(ics) {
  const lines = unfoldIcal(ics);
  const stack = [];
  let root = null;
  for (const line of lines) {
    const prop = parseIcalProp(line);
    if (!prop) continue;
    if (prop.name === "BEGIN") {
      const comp = { name: prop.value.trim().toUpperCase(), props: [], children: [] };
      if (stack.length > 0) stack[stack.length - 1].children.push(comp);
      else root = comp;
      stack.push(comp);
    } else if (prop.name === "END") {
      stack.pop();
    } else if (stack.length > 0) {
      stack[stack.length - 1].props.push(prop);
    }
  }
  if (!root || root.name !== "VCALENDAR") {
    throw new ModuleError("UNAVAILABLE", "Invalid iCalendar data.");
  }
  return root;
}
function serializeIcalComp(comp) {
  let out = `BEGIN:${comp.name}\r
`;
  for (const p of comp.props) {
    let line = p.name;
    for (const [k, vals] of Object.entries(p.params)) {
      if (vals.length === 0) continue;
      const formatted = vals.map((v) => /[:;,]/.test(v) ? `"${v.replace(/"/g, "")}"` : v).join(",");
      line += `;${k}=${formatted}`;
    }
    line += `:${p.value}`;
    out += foldIcalLine(line);
  }
  for (const child of comp.children) {
    out += serializeIcalComp(child);
  }
  out += `END:${comp.name}\r
`;
  return out;
}
function getProp(comp, name) {
  return comp.props.find((p) => p.name === name);
}
function setProp(comp, prop) {
  comp.props = comp.props.filter((p) => p.name !== prop.name);
  comp.props.push(prop);
}
function removeProps(comp, name) {
  comp.props = comp.props.filter((p) => p.name !== name);
}
function parseIcalTimeValue(raw, tzid, valueType) {
  const v = raw.trim();
  if (valueType === "DATE" || /^\d{8}$/.test(v)) {
    const m3 = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
    if (!m3) return null;
    const [year2, month2, day2] = [Number(m3[1]), Number(m3[2]), Number(m3[3])];
    return isValidYmd(year2, month2, day2) ? { kind: "date", date: { year: year2, month: month2, day: day2 } } : null;
  }
  const m2 = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/.exec(v);
  if (!m2) return null;
  const [year, month, day, hour, minute, second] = [
    Number(m2[1]),
    Number(m2[2]),
    Number(m2[3]),
    Number(m2[4]),
    Number(m2[5]),
    Number(m2[6])
  ];
  if (!isValidYmd(year, month, day) || !isValidHms(hour, minute, second)) return null;
  if (m2[7] === "Z") {
    return { kind: "utc", utcMs: Date.UTC(year, month - 1, day, hour, minute, second) };
  }
  if (tzid) return { kind: "zoned", local: { year, month, day, hour, minute, second }, tz: tzid };
  return { kind: "floating", local: { year, month, day, hour, minute, second } };
}
function propToEventTime(prop) {
  if (!prop) return null;
  return parseIcalTimeValue(prop.value, prop.params.TZID?.[0], prop.params.VALUE?.[0]?.toUpperCase());
}
function eventTimeToProp(name, t) {
  switch (t.kind) {
    case "date":
      return { name, params: { VALUE: ["DATE"] }, value: formatDateBasic(t.date) };
    case "utc":
      return { name, params: {}, value: formatUtcBasic(t.utcMs) };
    case "zoned":
      return { name, params: { TZID: [t.tz] }, value: formatLocalBasic(t.local) };
    case "floating":
      return { name, params: {}, value: formatLocalBasic(t.local) };
  }
}
function parseDurationMs(raw) {
  const m2 = /^([+-])?P(?:(\d+)W|(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?)$/.exec(raw.trim());
  if (!m2) return null;
  const sign = m2[1] === "-" ? -1 : 1;
  const weeks = m2[2] ? Number(m2[2]) : 0;
  const days = m2[3] ? Number(m2[3]) : 0;
  const hours = m2[4] ? Number(m2[4]) : 0;
  const mins = m2[5] ? Number(m2[5]) : 0;
  const secs = m2[6] ? Number(m2[6]) : 0;
  return sign * ((((weeks * 7 + days) * 24 + hours) * 60 + mins) * 60 + secs) * 1e3;
}
function parseRruleForExpand(raw) {
  const map = {};
  for (const seg of raw.replace(/^RRULE:/i, "").split(";")) {
    const eq = seg.indexOf("=");
    if (eq > 0) map[seg.slice(0, eq).toUpperCase()] = seg.slice(eq + 1).toUpperCase();
  }
  const freq = map.FREQ;
  if (!freq || !ALLOWED_FREQS.has(freq)) return null;
  const interval = Math.max(1, Number(map.INTERVAL ?? 1) || 1);
  const count = map.COUNT ? Number(map.COUNT) : void 0;
  let untilMs;
  if (map.UNTIL) {
    const ut = parseIcalTimeValue(map.UNTIL);
    if (ut) {
      untilMs = ut.kind === "date" ? Date.UTC(ut.date.year, ut.date.month - 1, ut.date.day, 23, 59, 59) : eventTimeToUtcMs(ut);
    }
  }
  const byDay = map.BYDAY ? map.BYDAY.split(",").map((tok) => {
    const m2 = /^([+-]?\d+)?(SU|MO|TU|WE|TH|FR|SA)$/.exec(tok);
    if (!m2) return null;
    return { ord: m2[1] ? Number(m2[1]) : void 0, day: WEEKDAY_MAP[m2[2]] };
  }).filter((x) => x !== null) : void 0;
  const byMonthDay = map.BYMONTHDAY ? map.BYMONTHDAY.split(",").map(Number).filter((n) => Number.isInteger(n) && n !== 0) : void 0;
  const byMonth = map.BYMONTH ? map.BYMONTH.split(",").map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 12) : void 0;
  const bySetPos = map.BYSETPOS ? map.BYSETPOS.split(",").map(Number).filter((n) => Number.isInteger(n) && n !== 0) : void 0;
  const wkst = map.WKST && map.WKST in WEEKDAY_MAP ? WEEKDAY_MAP[map.WKST] : 1;
  return { freq, interval, count, untilMs, byDay, byMonthDay, byMonth, bySetPos, wkst };
}
function makeOccurrenceTime(template, date) {
  switch (template.kind) {
    case "date":
      return { kind: "date", date };
    case "utc": {
      const d = new Date(template.utcMs);
      return {
        kind: "utc",
        utcMs: Date.UTC(date.year, date.month - 1, date.day, d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds())
      };
    }
    case "zoned":
      return {
        kind: "zoned",
        local: { ...date, hour: template.local.hour, minute: template.local.minute, second: template.local.second },
        tz: template.tz
      };
    case "floating":
      return {
        kind: "floating",
        local: { ...date, hour: template.local.hour, minute: template.local.minute, second: template.local.second }
      };
  }
}
function startLocalDate(t) {
  if (t.kind === "date") return t.date;
  if (t.kind === "utc") {
    const d = new Date(t.utcMs);
    return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
  }
  return { year: t.local.year, month: t.local.month, day: t.local.day };
}
function compareDate(a, b) {
  return a.year - b.year || a.month - b.month || a.day - b.day;
}
function applySetPos(dates, bySetPos) {
  if (!bySetPos || bySetPos.length === 0) return dates;
  const out = [];
  for (const pos of bySetPos) {
    const idx = pos > 0 ? pos - 1 : dates.length + pos;
    if (idx >= 0 && idx < dates.length) out.push(dates[idx]);
  }
  return out;
}
function expandRruleStarts(dtstart, rruleRaw, windowEndMs, displayZone) {
  const rule = parseRruleForExpand(rruleRaw);
  if (!rule) return [dtstart];
  const baseDate = startLocalDate(dtstart);
  const maxUtcMs = rule.untilMs !== void 0 ? Math.min(windowEndMs, rule.untilMs) : windowEndMs;
  const results = [];
  let emitted = 0;
  const MAX_ITER = 5e3;
  const pushCandidate = (d) => {
    if (compareDate(d, baseDate) < 0) return "ok";
    const evTime = makeOccurrenceTime(dtstart, d);
    const utcMs = eventTimeToUtcMs(evTime, displayZone);
    if (utcMs > maxUtcMs) return "stop";
    emitted++;
    results.push(evTime);
    if (rule.count !== void 0 && emitted >= rule.count) return "stop";
    return "ok";
  };
  if (rule.freq === "DAILY") {
    let cur = baseDate;
    for (let i = 0; i < MAX_ITER; i++) {
      const okMonth = !rule.byMonth || rule.byMonth.includes(cur.month);
      const okDay = !rule.byDay || rule.byDay.some((b) => b.day === dayOfWeek(cur));
      const okMday = !rule.byMonthDay || rule.byMonthDay.some((md) => md > 0 ? cur.day === md : cur.day === daysInMonth(cur.year, cur.month) + 1 + md);
      if (okMonth && okDay && okMday && pushCandidate(cur) === "stop") break;
      if (eventTimeToUtcMs(makeOccurrenceTime(dtstart, cur), displayZone) > maxUtcMs) break;
      cur = addDaysToDate(cur, rule.interval);
    }
  } else if (rule.freq === "WEEKLY") {
    const startDow = dayOfWeek(baseDate);
    const back = (startDow - rule.wkst + 7) % 7;
    let weekStart = addDaysToDate(baseDate, -back);
    const targetDays = rule.byDay ? rule.byDay.map((b) => b.day) : [startDow];
    for (let w = 0; w < MAX_ITER; w++) {
      const batch = [];
      for (let offset = 0; offset < 7; offset++) {
        const d = addDaysToDate(weekStart, offset);
        if (targetDays.includes(dayOfWeek(d)) && (!rule.byMonth || rule.byMonth.includes(d.month))) {
          batch.push(d);
        }
      }
      for (const d of applySetPos(batch, rule.bySetPos)) {
        if (pushCandidate(d) === "stop") return results;
      }
      if (eventTimeToUtcMs(makeOccurrenceTime(dtstart, weekStart), displayZone) > maxUtcMs) break;
      weekStart = addDaysToDate(weekStart, 7 * rule.interval);
    }
  } else if (rule.freq === "MONTHLY") {
    let year = baseDate.year;
    let month = baseDate.month;
    for (let iter = 0; iter < MAX_ITER; iter++) {
      if (!rule.byMonth || rule.byMonth.includes(month)) {
        const dim = daysInMonth(year, month);
        let batch = [];
        if (rule.byDay && rule.byDay.length > 0) {
          for (const spec of rule.byDay) {
            const matching = [];
            for (let day = 1; day <= dim; day++) {
              const d = { year, month, day };
              if (dayOfWeek(d) === spec.day) matching.push(d);
            }
            if (spec.ord !== void 0) {
              const idx = spec.ord > 0 ? spec.ord - 1 : matching.length + spec.ord;
              if (idx >= 0 && idx < matching.length) batch.push(matching[idx]);
            } else {
              batch.push(...matching);
            }
          }
          batch.sort(compareDate);
        } else {
          const mds = rule.byMonthDay ?? [baseDate.day];
          for (const md of mds) {
            const day = md > 0 ? md : dim + 1 + md;
            if (day >= 1 && day <= dim) batch.push({ year, month, day });
          }
          batch.sort(compareDate);
        }
        batch = applySetPos(batch, rule.bySetPos);
        for (const d of batch) {
          if (pushCandidate(d) === "stop") return results;
        }
      }
      if (eventTimeToUtcMs(makeOccurrenceTime(dtstart, { year, month, day: 1 }), displayZone) > maxUtcMs) break;
      const totalMonths = year * 12 + (month - 1) + rule.interval;
      year = Math.floor(totalMonths / 12);
      month = totalMonths % 12 + 1;
    }
  } else if (rule.freq === "YEARLY") {
    let year = baseDate.year;
    for (let iter = 0; iter < MAX_ITER; iter++) {
      const months = rule.byMonth ?? [baseDate.month];
      const batch = [];
      for (const month of months) {
        const dim = daysInMonth(year, month);
        if (rule.byDay && rule.byDay.length > 0) {
          for (const spec of rule.byDay) {
            const matching = [];
            for (let day = 1; day <= dim; day++) {
              const d = { year, month, day };
              if (dayOfWeek(d) === spec.day) matching.push(d);
            }
            if (spec.ord !== void 0) {
              const idx = spec.ord > 0 ? spec.ord - 1 : matching.length + spec.ord;
              if (idx >= 0 && idx < matching.length) batch.push(matching[idx]);
            } else {
              batch.push(...matching);
            }
          }
        } else {
          const mds = rule.byMonthDay ?? [baseDate.day];
          for (const md of mds) {
            const day = md > 0 ? md : dim + 1 + md;
            if (day >= 1 && day <= dim) batch.push({ year, month, day });
          }
        }
      }
      batch.sort(compareDate);
      for (const d of applySetPos(batch, rule.bySetPos)) {
        if (pushCandidate(d) === "stop") return results;
      }
      if (eventTimeToUtcMs(makeOccurrenceTime(dtstart, { year, month: 1, day: 1 }), displayZone) > maxUtcMs) break;
      year += rule.interval;
    }
  }
  return results;
}
function parseAttendees(vevent) {
  const out = [];
  for (const p of vevent.props) {
    if (p.name !== "ATTENDEE") continue;
    const raw = p.value.trim();
    const email = raw.toLowerCase().startsWith("mailto:") ? raw.slice(7).trim() : raw;
    if (!email) continue;
    const cn = p.params.CN?.[0]?.trim() || null;
    const ps = p.params.PARTSTAT?.[0]?.toUpperCase();
    const status = ps === "ACCEPTED" ? "accepted" : ps === "DECLINED" ? "declined" : ps === "TENTATIVE" ? "tentative" : ps === "NEEDS-ACTION" ? "needs_action" : null;
    out.push({ email, ...cn ? { name: cn } : {}, ...status ? { status } : {} });
  }
  return out;
}
function extractVeventFields(vevent, start, end, displayZone, recurrenceHandle, rrule) {
  const uid = getProp(vevent, "UID")?.value.trim() ?? "";
  const summary = getProp(vevent, "SUMMARY")?.value;
  const title = summary ? unescapeIcalText(summary) : "(No title)";
  const loc = getProp(vevent, "LOCATION")?.value;
  const desc = getProp(vevent, "DESCRIPTION")?.value;
  const url = getProp(vevent, "URL")?.value?.trim() || null;
  const statusRaw = getProp(vevent, "STATUS")?.value?.trim().toUpperCase();
  const status = statusRaw === "CONFIRMED" ? "confirmed" : statusRaw === "TENTATIVE" ? "tentative" : statusRaw === "CANCELLED" ? "cancelled" : null;
  const transp = getProp(vevent, "TRANSP")?.value?.trim().toUpperCase();
  const availability = transp === "TRANSPARENT" ? "free" : transp === "OPAQUE" ? "busy" : null;
  const tz = start.kind === "zoned" ? resolveTz(start.tz) ?? start.tz : null;
  const sortStartUtcMs = eventTimeToUtcMs(start, displayZone);
  return {
    uid,
    title: title.slice(0, 500),
    start: formatEventTimeIso(start, displayZone),
    end: formatEventTimeIso(end, displayZone),
    allDay: isAllDay(start),
    timeZone: tz,
    location: loc ? unescapeIcalText(loc).slice(0, 500) : null,
    description: desc ? unescapeIcalText(desc).slice(0, 1e4) : null,
    url: url ? url.slice(0, 2e3) : null,
    rrule,
    status,
    availability,
    attendees: parseAttendees(vevent),
    recurrenceHandle,
    sortStartUtcMs
  };
}
function computeVeventEnd(vevent, start) {
  const dtend = propToEventTime(getProp(vevent, "DTEND"));
  if (dtend) return dtend;
  const durRaw = getProp(vevent, "DURATION")?.value;
  if (durRaw) {
    const ms = parseDurationMs(durRaw);
    if (ms !== null && ms > 0) return addDurationMs(start, ms);
  }
  return addDurationMs(start, isAllDay(start) ? 864e5 : 36e5);
}
function expandCalendarIn(ics, fromMs, toMs, displayZone) {
  const cal = parseIcal(ics);
  const vevents = cal.children.filter((c) => c.name === "VEVENT");
  if (vevents.length === 0) return [];
  let master;
  const overrides = /* @__PURE__ */ new Map();
  for (const v of vevents) {
    const recProp = getProp(v, "RECURRENCE-ID");
    if (recProp) {
      const rt = propToEventTime(recProp);
      if (rt) overrides.set(recurrenceKey(rt), v);
    } else if (!master) {
      master = v;
    }
  }
  const out = [];
  const emittedOverrideKeys = /* @__PURE__ */ new Set();
  if (master) {
    const dtstart = propToEventTime(getProp(master, "DTSTART"));
    if (dtstart) {
      const dtend = computeVeventEnd(master, dtstart);
      const durMs = Math.max(
        isAllDay(dtstart) ? 864e5 : 0,
        eventTimeToUtcMs(dtend, displayZone) - eventTimeToUtcMs(dtstart, displayZone)
      );
      const rruleRaw = getProp(master, "RRULE")?.value?.trim() || null;
      if (!rruleRaw) {
        const sMs = eventTimeToUtcMs(dtstart, displayZone);
        const eMs = eventTimeToUtcMs(dtend, displayZone);
        if (eMs >= fromMs && sMs <= toMs) {
          out.push(extractVeventFields(master, dtstart, dtend, displayZone, null, null));
        }
      } else {
        const exdates = /* @__PURE__ */ new Set();
        for (const p of master.props) {
          if (p.name !== "EXDATE") continue;
          const tzid = p.params.TZID?.[0];
          const vt = p.params.VALUE?.[0]?.toUpperCase();
          for (const part of p.value.split(",")) {
            const et = parseIcalTimeValue(part, tzid, vt);
            if (et) exdates.add(recurrenceKey(et));
          }
        }
        const starts = expandRruleStarts(dtstart, rruleRaw, toMs, displayZone);
        for (const p of master.props) {
          if (p.name !== "RDATE") continue;
          const tzid = p.params.TZID?.[0];
          const vt = p.params.VALUE?.[0]?.toUpperCase();
          for (const part of p.value.split(",")) {
            const rt = parseIcalTimeValue(part, tzid, vt);
            if (rt) starts.push(rt);
          }
        }
        const seenStarts = /* @__PURE__ */ new Set();
        for (const occStart of starts) {
          const key = recurrenceKey(occStart);
          if (seenStarts.has(key) || exdates.has(key)) continue;
          seenStarts.add(key);
          const ov = overrides.get(key);
          if (ov) {
            emittedOverrideKeys.add(key);
            const ovStart = propToEventTime(getProp(ov, "DTSTART")) ?? occStart;
            const ovEnd = computeVeventEnd(ov, ovStart);
            const sMs = eventTimeToUtcMs(ovStart, displayZone);
            const eMs = eventTimeToUtcMs(ovEnd, displayZone);
            if (eMs >= fromMs && sMs <= toMs) {
              out.push(
                extractVeventFields(ov, ovStart, ovEnd, displayZone, recurrenceHandleKey(occStart), rruleRaw)
              );
            }
          } else {
            const occEnd = addDurationMs(occStart, durMs);
            const sMs = eventTimeToUtcMs(occStart, displayZone);
            const eMs = eventTimeToUtcMs(occEnd, displayZone);
            if (eMs >= fromMs && sMs <= toMs) {
              out.push(
                extractVeventFields(master, occStart, occEnd, displayZone, recurrenceHandleKey(occStart), rruleRaw)
              );
            }
          }
        }
      }
    }
  }
  for (const [key, ov] of overrides) {
    if (emittedOverrideKeys.has(key)) continue;
    const ovStart = propToEventTime(getProp(ov, "DTSTART"));
    if (!ovStart) continue;
    const ovEnd = computeVeventEnd(ov, ovStart);
    const sMs = eventTimeToUtcMs(ovStart, displayZone);
    const eMs = eventTimeToUtcMs(ovEnd, displayZone);
    if (eMs >= fromMs && sMs <= toMs) {
      const recT = propToEventTime(getProp(ov, "RECURRENCE-ID"));
      out.push(
        extractVeventFields(ov, ovStart, ovEnd, displayZone, recT ? recurrenceHandleKey(recT) : null, null)
      );
    }
  }
  return out;
}
function extractSingleEvent(ics, recurrenceHandle, displayZone) {
  const cal = parseIcal(ics);
  const vevents = cal.children.filter((c) => c.name === "VEVENT");
  if (vevents.length === 0) throw new ModuleError("NOT_FOUND", "Calendar event has no VEVENT.");
  let target = vevents.find((v) => !getProp(v, "RECURRENCE-ID")) ?? vevents[0];
  if (recurrenceHandle) {
    const recTime = parseUserTime(recurrenceHandle);
    const recKey = recurrenceKey(recTime);
    const ov = vevents.find((v) => {
      const rp = propToEventTime(getProp(v, "RECURRENCE-ID"));
      return rp && recurrenceKey(rp) === recKey;
    });
    if (ov) target = ov;
  }
  const start = propToEventTime(getProp(target, "DTSTART"));
  if (!start) throw new ModuleError("UNAVAILABLE", "Event is missing DTSTART.");
  const end = computeVeventEnd(target, start);
  const rrule = getProp(target, "RRULE")?.value?.trim() || null;
  return extractVeventFields(target, start, end, displayZone, recurrenceHandle, rrule);
}
function applyFieldsToVevent(vevent, fields) {
  if (fields.title !== void 0) {
    setProp(vevent, { name: "SUMMARY", params: {}, value: escapeIcalText(fields.title) });
  }
  if (fields.start !== void 0) {
    setProp(vevent, eventTimeToProp("DTSTART", fields.start));
  }
  if (fields.end !== void 0) {
    removeProps(vevent, "DURATION");
    setProp(vevent, eventTimeToProp("DTEND", fields.end));
  }
  if (fields.location !== void 0) {
    if (fields.location === null) removeProps(vevent, "LOCATION");
    else setProp(vevent, { name: "LOCATION", params: {}, value: escapeIcalText(fields.location) });
  }
  if (fields.description !== void 0) {
    if (fields.description === null) removeProps(vevent, "DESCRIPTION");
    else setProp(vevent, { name: "DESCRIPTION", params: {}, value: escapeIcalText(fields.description) });
  }
  if (fields.url !== void 0) {
    if (fields.url === null) removeProps(vevent, "URL");
    else setProp(vevent, { name: "URL", params: {}, value: fields.url });
  }
  if (fields.rrule !== void 0) {
    if (fields.rrule === null) removeProps(vevent, "RRULE");
    else setProp(vevent, { name: "RRULE", params: {}, value: fields.rrule });
  }
  if (fields.availability !== void 0) {
    setProp(vevent, {
      name: "TRANSP",
      params: {},
      value: fields.availability === "free" ? "TRANSPARENT" : "OPAQUE"
    });
  }
  if (fields.attendees !== void 0) {
    removeProps(vevent, "ATTENDEE");
    for (const email of fields.attendees) {
      vevent.props.push({
        name: "ATTENDEE",
        params: { PARTSTAT: ["NEEDS-ACTION"], RSVP: ["TRUE"] },
        value: `mailto:${email}`
      });
    }
  }
  if (fields.alarms !== void 0) {
    vevent.children = vevent.children.filter((c) => c.name !== "VALARM");
    for (const mins of fields.alarms) {
      vevent.children.push({
        name: "VALARM",
        props: [
          { name: "ACTION", params: {}, value: "DISPLAY" },
          { name: "DESCRIPTION", params: {}, value: "Reminder" },
          { name: "TRIGGER", params: {}, value: mins === 0 ? "PT0S" : `-PT${mins}M` }
        ],
        children: []
      });
    }
  }
  setProp(vevent, { name: "DTSTAMP", params: {}, value: formatUtcBasic(Date.now()) });
  const seq = Number(getProp(vevent, "SEQUENCE")?.value ?? 0);
  setProp(vevent, { name: "SEQUENCE", params: {}, value: String(Number.isFinite(seq) ? seq + 1 : 1) });
}
function buildNewCalendar(uid, fields) {
  const vevent = {
    name: "VEVENT",
    props: [{ name: "UID", params: {}, value: uid }],
    children: []
  };
  applyFieldsToVevent(vevent, fields);
  const cal = {
    name: "VCALENDAR",
    props: [
      { name: "VERSION", params: {}, value: "2.0" },
      { name: "PRODID", params: {}, value: "-//Memore//CalDAV Module 1.0//EN" },
      { name: "CALSCALE", params: {}, value: "GREGORIAN" }
    ],
    children: [vevent]
  };
  return serializeIcalComp(cal);
}
function patchCalendar(ics, scope, occStart, fields) {
  const cal = parseIcal(ics);
  const vevents = cal.children.filter((c) => c.name === "VEVENT");
  const master = vevents.find((v) => !getProp(v, "RECURRENCE-ID"));
  if (!master) throw new ModuleError("NOT_FOUND", "Calendar event has no master VEVENT.");
  const masterStart = propToEventTime(getProp(master, "DTSTART"));
  if (!masterStart) throw new ModuleError("UNAVAILABLE", "Master VEVENT missing DTSTART.");
  const masterEnd = computeVeventEnd(master, masterStart);
  if (scope === "series") {
    const f = { ...fields };
    if (f.inheritTz && f.start && masterStart.kind === "zoned" && f.start.kind === "utc") {
      f.start = matchTemplate(f.start, masterStart);
    }
    if (f.inheritTz && f.end && masterStart.kind === "zoned" && f.end.kind === "utc") {
      f.end = matchTemplate(f.end, masterStart);
    }
    applyFieldsToVevent(master, f);
    return { ics: serializeIcalComp(cal), occurrenceHandle: null };
  }
  if (!occStart) {
    throw new ModuleError("INVALID_INPUT", `occurrenceStart is required when scope="${scope}".`);
  }
  const matchedOcc = matchTemplate(occStart, masterStart);
  const recKey = recurrenceKey(matchedOcc);
  const occHandle = recurrenceHandleKey(matchedOcc);
  if (scope === "occurrence") {
    let ov = vevents.find((v) => {
      const rp = propToEventTime(getProp(v, "RECURRENCE-ID"));
      return rp && recurrenceKey(rp) === recKey;
    });
    if (!ov) {
      const durMs2 = Math.max(
        isAllDay(masterStart) ? 864e5 : 0,
        eventTimeToUtcMs(masterEnd) - eventTimeToUtcMs(masterStart)
      );
      ov = {
        name: "VEVENT",
        props: master.props.filter((p) => !["RRULE", "EXDATE", "RDATE", "RECURRENCE-ID", "DTSTART", "DTEND", "DURATION"].includes(p.name)).map((p) => ({ name: p.name, params: { ...p.params }, value: p.value })),
        children: master.children.map((c) => ({
          name: c.name,
          props: c.props.map((p) => ({ name: p.name, params: { ...p.params }, value: p.value })),
          children: []
        }))
      };
      ov.props.push(eventTimeToProp("RECURRENCE-ID", matchedOcc));
      ov.props.push(eventTimeToProp("DTSTART", matchedOcc));
      ov.props.push(eventTimeToProp("DTEND", addDurationMs(matchedOcc, durMs2)));
      cal.children.push(ov);
    }
    const f = { ...fields, rrule: void 0 };
    applyFieldsToVevent(ov, f);
    return { ics: serializeIcalComp(cal), occurrenceHandle: occHandle };
  }
  const untilPropVal = matchedOcc.kind === "date" ? formatDateBasic(addDaysToDate(matchedOcc.date, -1)) : formatUtcBasic(eventTimeToUtcMs(matchedOcc) - 1e3);
  const existingRrule = getProp(master, "RRULE")?.value?.trim();
  if (existingRrule) {
    const filteredParts = existingRrule.split(";").filter((seg) => !seg.toUpperCase().startsWith("COUNT=") && !seg.toUpperCase().startsWith("UNTIL="));
    filteredParts.push(`UNTIL=${untilPropVal}`);
    setProp(master, { name: "RRULE", params: {}, value: filteredParts.join(";") });
  }
  const cutoffMs = eventTimeToUtcMs(matchedOcc);
  cal.children = cal.children.filter((c) => {
    if (c.name !== "VEVENT" || c === master) return true;
    const rp = propToEventTime(getProp(c, "RECURRENCE-ID"));
    return !rp || eventTimeToUtcMs(rp) < cutoffMs;
  });
  const durMs = Math.max(
    isAllDay(masterStart) ? 864e5 : 0,
    eventTimeToUtcMs(masterEnd) - eventTimeToUtcMs(masterStart)
  );
  const newUid = crypto.randomUUID();
  const newVevent = {
    name: "VEVENT",
    props: master.props.filter((p) => !["UID", "EXDATE", "RDATE", "RECURRENCE-ID", "DTSTART", "DTEND", "DURATION", "RRULE"].includes(p.name)).map((p) => ({ name: p.name, params: { ...p.params }, value: p.value })),
    children: master.children.map((c) => ({
      name: c.name,
      props: c.props.map((p) => ({ name: p.name, params: { ...p.params }, value: p.value })),
      children: []
    }))
  };
  newVevent.props.push({ name: "UID", params: {}, value: newUid });
  newVevent.props.push(eventTimeToProp("DTSTART", fields.start ?? matchedOcc));
  newVevent.props.push(eventTimeToProp("DTEND", fields.end ?? addDurationMs(fields.start ?? matchedOcc, durMs)));
  if (fields.rrule !== void 0) {
    if (fields.rrule !== null) newVevent.props.push({ name: "RRULE", params: {}, value: fields.rrule });
  } else if (existingRrule) {
    newVevent.props.push({ name: "RRULE", params: {}, value: existingRrule });
  }
  applyFieldsToVevent(newVevent, { ...fields, start: void 0, end: void 0, rrule: void 0 });
  const splitCal = {
    name: "VCALENDAR",
    props: [
      { name: "VERSION", params: {}, value: "2.0" },
      { name: "PRODID", params: {}, value: "-//Memore//CalDAV Module 1.0//EN" },
      { name: "CALSCALE", params: {}, value: "GREGORIAN" }
    ],
    children: [newVevent]
  };
  return { ics: serializeIcalComp(cal), splitNewIcs: serializeIcalComp(splitCal), occurrenceHandle: null };
}
function deleteCalendarOccurrence(ics, occStart, scope) {
  const cal = parseIcal(ics);
  const vevents = cal.children.filter((c) => c.name === "VEVENT");
  const master = vevents.find((v) => !getProp(v, "RECURRENCE-ID"));
  if (!master) throw new ModuleError("NOT_FOUND", "Calendar event has no master VEVENT.");
  const masterStart = propToEventTime(getProp(master, "DTSTART"));
  if (!masterStart) throw new ModuleError("UNAVAILABLE", "Master VEVENT missing DTSTART.");
  const matchedOcc = matchTemplate(occStart, masterStart);
  const recKey = recurrenceKey(matchedOcc);
  if (scope === "occurrence") {
    cal.children = cal.children.filter((c) => {
      if (c.name !== "VEVENT" || c === master) return true;
      const rp = propToEventTime(getProp(c, "RECURRENCE-ID"));
      return !rp || recurrenceKey(rp) !== recKey;
    });
    master.props.push(eventTimeToProp("EXDATE", matchedOcc));
    setProp(master, { name: "DTSTAMP", params: {}, value: formatUtcBasic(Date.now()) });
    return serializeIcalComp(cal);
  }
  const untilPropVal = matchedOcc.kind === "date" ? formatDateBasic(addDaysToDate(matchedOcc.date, -1)) : formatUtcBasic(eventTimeToUtcMs(matchedOcc) - 1e3);
  const existingRrule = getProp(master, "RRULE")?.value?.trim();
  if (!existingRrule) {
    throw new ModuleError("INVALID_INPUT", 'Cannot delete "following" on a non-recurring event.');
  }
  const filteredParts = existingRrule.split(";").filter((seg) => !seg.toUpperCase().startsWith("COUNT=") && !seg.toUpperCase().startsWith("UNTIL="));
  filteredParts.push(`UNTIL=${untilPropVal}`);
  setProp(master, { name: "RRULE", params: {}, value: filteredParts.join(";") });
  const cutoffMs = eventTimeToUtcMs(matchedOcc);
  cal.children = cal.children.filter((c) => {
    if (c.name !== "VEVENT" || c === master) return true;
    const rp = propToEventTime(getProp(c, "RECURRENCE-ID"));
    return !rp || eventTimeToUtcMs(rp) < cutoffMs;
  });
  setProp(master, { name: "DTSTAMP", params: {}, value: formatUtcBasic(Date.now()) });
  return serializeIcalComp(cal);
}

// ../shared/dav-mail/caldav.ts
function encodeCalendarId(calHref) {
  return base64UrlEncode(textEncoder.encode(calHref));
}
function decodeCalendarId(cfg, id, homeUrl) {
  let href;
  try {
    href = strictUtf8Decoder.decode(base64UrlDecode(id));
  } catch {
    throw new ModuleError("INVALID_INPUT", "Invalid calendarId.");
  }
  let parsed;
  try {
    parsed = new URL(href);
  } catch {
    throw new ModuleError("INVALID_INPUT", "Invalid calendarId.");
  }
  validateDavTargetUrl(cfg, parsed);
  const home = new URL(homeUrl);
  if (parsed.origin !== home.origin || !parsed.pathname.startsWith(ensureTrailingSlash(home.pathname))) {
    throw new ModuleError("INVALID_INPUT", "Calendar does not belong to account.");
  }
  return href;
}
function encodeEventId(calHref, resourceName, recurrenceId) {
  return base64UrlEncode(textEncoder.encode(JSON.stringify([calHref, resourceName, recurrenceId])));
}
function decodeEventId(cfg, id, homeUrl) {
  let tuple;
  try {
    tuple = JSON.parse(strictUtf8Decoder.decode(base64UrlDecode(id)));
  } catch {
    throw new ModuleError("INVALID_INPUT", "Invalid eventId.");
  }
  if (!Array.isArray(tuple) || tuple.length !== 3 || typeof tuple[0] !== "string" || typeof tuple[1] !== "string" || tuple[2] !== null && typeof tuple[2] !== "string") {
    throw new ModuleError("INVALID_INPUT", "Invalid eventId.");
  }
  const [calHref, resourceName, recId] = tuple;
  const validatedCal = decodeCalendarId(cfg, encodeCalendarId(calHref), homeUrl);
  if (!resourceName || resourceName.length > 256 || resourceName.includes("/") || resourceName.includes("\\") || resourceName.includes("..") || resourceName.includes("?") || resourceName.includes("#")) {
    throw new ModuleError("INVALID_INPUT", "Invalid eventId.");
  }
  const eventUrl = `${ensureTrailingSlash(validatedCal)}${resourceName}`;
  validateDavTargetUrl(cfg, new URL(eventUrl));
  return { eventUrl, calHref: validatedCal, embeddedRecId: recId };
}
function extractResourceName(eventHref, calHref) {
  const prefix = ensureTrailingSlash(calHref);
  const seg = eventHref.startsWith(prefix) ? eventHref.slice(prefix.length) : eventHref.split("/").pop() ?? "";
  if (!seg || seg.includes("/") || seg.includes("..")) {
    throw new ModuleError("UNAVAILABLE", "Unexpected event resource href from CalDAV server.");
  }
  return seg;
}
function normalizeColor(raw) {
  if (!raw) return null;
  const m2 = /^#([0-9a-fA-F]{6})([0-9a-fA-F]{2})?$/.exec(raw.trim());
  return m2 ? `#${m2[1].toUpperCase()}` : null;
}
function extractTimezoneFromCalendarTz(raw) {
  if (!raw) return null;
  const m2 = /^TZID:(.+)$/m.exec(raw);
  return m2 ? m2[1].trim().slice(0, 100) : null;
}
function parseCalendarsXml(xml, homeUrl, cfg) {
  const stack = [];
  const out = [];
  let cur = null;
  let inPropstat = false;
  let psStatus = "";
  let ps = {
    isCalendar: false,
    isScheduleBox: false,
    isSubscribed: false,
    isShared: false,
    components: [],
    hasPriv: false,
    canWrite: false
  };
  let textBuf = "";
  const onTag = (name, attrs) => {
    if (stack.includes("resourcetype")) {
      if (name === "calendar") ps.isCalendar = true;
      if (name === "schedule-inbox" || name === "schedule-outbox") ps.isScheduleBox = true;
      if (name === "subscribed") ps.isSubscribed = true;
      if (name === "shared" || name === "shared-owner") ps.isShared = true;
    }
    if (name === "comp" && stack.includes("supported-calendar-component-set") && attrs.name) {
      ps.components.push(attrs.name.toUpperCase());
    }
    if (name === "current-user-privilege-set") ps.hasPriv = true;
    if ((name === "write" || name === "write-content" || name === "all") && stack.includes("current-user-privilege-set")) {
      ps.canWrite = true;
    }
  };
  scanXml(
    xml,
    {
      onStart(name, attrs) {
        if (name === "response") {
          cur = {
            href: "",
            isCalendar: false,
            isScheduleBox: false,
            isSubscribed: false,
            isShared: false,
            components: [],
            hasPriv: false,
            canWrite: false
          };
        } else if (name === "propstat") {
          inPropstat = true;
          psStatus = "";
          ps = {
            isCalendar: false,
            isScheduleBox: false,
            isSubscribed: false,
            isShared: false,
            components: [],
            hasPriv: false,
            canWrite: false
          };
        } else if (inPropstat) {
          onTag(name, attrs);
        }
        textBuf = "";
        stack.push(name);
      },
      onEmpty(name, attrs) {
        if (inPropstat) onTag(name, attrs);
      },
      onText(t) {
        textBuf += t;
      },
      onEnd(name) {
        if (cur) {
          if (name === "href" && stack.length >= 2 && stack[stack.length - 2] === "response") {
            cur.href = textBuf.trim();
          } else if (inPropstat) {
            if (name === "status" && stack.length >= 2 && stack[stack.length - 2] === "propstat") {
              psStatus = textBuf.trim();
            } else if (name === "displayname") {
              const t = textBuf.trim();
              if (t) ps.displayName = t;
            } else if (name === "calendar-color") {
              const t = textBuf.trim();
              if (t) ps.color = t;
            } else if (name === "calendar-timezone") {
              const t = textBuf.trim();
              if (t) ps.calTz = t;
            } else if (name === "propstat") {
              if (!psStatus || is200Status(psStatus)) {
                if (ps.isCalendar) cur.isCalendar = true;
                if (ps.isScheduleBox) cur.isScheduleBox = true;
                if (ps.isSubscribed) cur.isSubscribed = true;
                if (ps.isShared) cur.isShared = true;
                if (ps.displayName !== void 0) cur.displayName = ps.displayName;
                if (ps.color !== void 0) cur.color = ps.color;
                if (ps.calTz !== void 0) cur.calTz = ps.calTz;
                if (ps.components.length > 0) cur.components.push(...ps.components);
                if (ps.hasPriv) {
                  cur.hasPriv = true;
                  if (ps.canWrite) cur.canWrite = true;
                }
              }
              inPropstat = false;
            }
          }
          if (name === "response") {
            const done = cur;
            cur = null;
            if (done.isCalendar && !done.isScheduleBox && done.href && (done.components.length === 0 || done.components.includes("VEVENT"))) {
              try {
                const resolved = resolveDavHref(cfg, homeUrl, done.href);
                out.push({
                  href: resolved.href,
                  name: (done.displayName ?? "Calendar").slice(0, 200),
                  color: normalizeColor(done.color),
                  readOnly: done.isSubscribed || done.hasPriv && !done.canWrite,
                  shared: done.isSubscribed || done.isShared,
                  timeZone: extractTimezoneFromCalendarTz(done.calTz)
                });
              } catch {
              }
            }
          }
        }
        textBuf = "";
        stack.pop();
      }
    },
    "Malformed XML from CalDAV server."
  );
  out.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.href.localeCompare(b.href));
  return out;
}
function parseCalendarQueryXml(xml, calUrl, cfg) {
  const stack = [];
  const out = [];
  let href = "";
  let etag = null;
  let data = null;
  let inPropstat = false;
  let psStatus = "";
  let psEtag = null;
  let psData = null;
  let textBuf = "";
  scanXml(
    xml,
    {
      onStart(name) {
        if (name === "response") {
          href = "";
          etag = null;
          data = null;
        } else if (name === "propstat") {
          inPropstat = true;
          psStatus = "";
          psEtag = null;
          psData = null;
        }
        textBuf = "";
        stack.push(name);
      },
      onText(t) {
        textBuf += t;
      },
      onEnd(name) {
        if (name === "href" && stack.length >= 2 && stack[stack.length - 2] === "response") {
          href = textBuf.trim();
        } else if (inPropstat) {
          if (name === "status" && stack.length >= 2 && stack[stack.length - 2] === "propstat") {
            psStatus = textBuf.trim();
          } else if (name === "getetag") {
            const t = textBuf.trim();
            if (t) psEtag = t;
          } else if (name === "calendar-data") {
            if (textBuf.trim()) psData = textBuf;
          } else if (name === "propstat") {
            if (!psStatus || is200Status(psStatus)) {
              if (psEtag !== null) etag = psEtag;
              if (psData !== null) data = psData;
            }
            inPropstat = false;
          }
        } else if (name === "response" && data && href) {
          try {
            const resolved = resolveDavHref(cfg, calUrl, href);
            out.push({ href: resolved.href, etag, ics: data });
          } catch {
          }
        }
        textBuf = "";
        stack.pop();
      }
    },
    "Malformed calendar-query XML from CalDAV server."
  );
  return out;
}
async function discoverCaldav(cfg, auth) {
  const principalXml = `<?xml version="1.0" encoding="utf-8"?>
<D:propfind xmlns:D="DAV:">
  <D:prop><D:current-user-principal/></D:prop>
</D:propfind>`;
  const p1 = await davPropfind(cfg, auth, cfg.baseUrl, "0", principalXml);
  checkDavReadStatus(p1.status, cfg.serviceLabel, "Calendar principal");
  const principalHref = parseSingleHrefProp(p1.body, "current-user-principal");
  if (!principalHref) {
    throw new ModuleError("UNAVAILABLE", `${cfg.serviceLabel} did not return a user principal.`);
  }
  const principalUrl = resolveDavHref(cfg, p1.finalUrl, principalHref);
  const homeXml = `<?xml version="1.0" encoding="utf-8"?>
<D:propfind xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
  <D:prop><C:calendar-home-set/></D:prop>
</D:propfind>`;
  const p2 = await davPropfind(cfg, auth, principalUrl, "0", homeXml);
  checkDavReadStatus(p2.status, cfg.serviceLabel, "Calendar home");
  const homeHref = parseSingleHrefProp(p2.body, "calendar-home-set");
  if (!homeHref) {
    throw new ModuleError("UNAVAILABLE", `${cfg.serviceLabel} did not return a calendar home.`);
  }
  const homeUrl = resolveDavHref(cfg, p2.finalUrl, homeHref);
  const listXml = `<?xml version="1.0" encoding="utf-8"?>
<D:propfind xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:CS="http://calendarserver.org/ns/" xmlns:CA="http://apple.com/ns/ical/">
  <D:prop>
    <D:resourcetype/>
    <D:displayname/>
    <CA:calendar-color/>
    <C:calendar-timezone/>
    <C:supported-calendar-component-set/>
    <CS:getctag/>
    <D:current-user-privilege-set/>
  </D:prop>
</D:propfind>`;
  const p3 = await davPropfind(cfg, auth, homeUrl, "1", listXml);
  checkDavReadStatus(p3.status, cfg.serviceLabel, "Calendars");
  const calendars = parseCalendarsXml(p3.body, p3.finalUrl, cfg);
  return { homeUrl: homeUrl.href, calendars };
}
function formatUtcCompact(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}T${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
}
async function queryCalendarEvents(cfg, auth, calHref, fromMs, toMs) {
  const padMs = 864e5;
  const startStr = formatUtcCompact(fromMs - padMs);
  const endStr = formatUtcCompact(toMs + padMs);
  const body = `<?xml version="1.0" encoding="utf-8"?>
<C:calendar-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
  <D:prop>
    <D:getetag/>
    <C:calendar-data/>
  </D:prop>
  <C:filter>
    <C:comp-filter name="VCALENDAR">
      <C:comp-filter name="VEVENT">
        <C:time-range start="${startStr}" end="${endStr}"/>
      </C:comp-filter>
    </C:comp-filter>
  </C:filter>
</C:calendar-query>`;
  const calUrl = new URL(calHref);
  const res = await davReport(cfg, auth, calUrl, "1", body);
  checkDavReadStatus(res.status, cfg.serviceLabel, "Calendar");
  return parseCalendarQueryXml(res.body, res.finalUrl, cfg);
}
function toContractEvent(eventId, calendarId, ev, etag) {
  return {
    id: eventId,
    calendarId,
    title: ev.title,
    start: ev.start,
    end: ev.end,
    allDay: ev.allDay,
    ...ev.timeZone !== null ? { timeZone: ev.timeZone } : {},
    ...ev.location !== null ? { location: ev.location } : {},
    ...ev.description !== null ? { description: ev.description } : {},
    ...ev.rrule !== null ? { rrule: ev.rrule } : {},
    ...ev.status !== null ? { status: ev.status } : {},
    ...ev.availability !== null ? { availability: ev.availability } : {},
    ...ev.url !== null ? { url: ev.url } : {},
    ...ev.attendees.length > 0 ? { attendees: ev.attendees } : {},
    ...etag !== null ? { etag } : {}
  };
}
function eventMatchesQuery(ev, fq) {
  const fields = [ev.title];
  if (ev.location) fields.push(ev.location);
  if (ev.description) fields.push(ev.description);
  for (const a of ev.attendees) {
    fields.push(a.email);
    if (a.name) fields.push(a.name);
  }
  return fq.matchesFields(fields);
}
function parseOptionalFields(input) {
  const fields = {};
  if (input.location !== void 0) {
    const t = input.location.trim();
    fields.location = t.length === 0 ? null : t;
  }
  if (input.description !== void 0) {
    const t = input.description.trim();
    fields.description = t.length === 0 ? null : t;
  }
  if (input.url !== void 0) {
    const t = input.url.trim();
    fields.url = t.length === 0 ? null : validateIcsUrl(t);
  }
  if (input.rrule !== void 0) {
    fields.rrule = input.rrule.trim() === "" ? null : normalizeRrule(input.rrule);
  }
  if (input.availability !== void 0) fields.availability = input.availability;
  if (input.attendees !== void 0) fields.attendees = input.attendees;
  if (input.alarms !== void 0) fields.alarms = [...new Set(input.alarms)];
  return fields;
}
async function verifyCaldav(cfg, ctx) {
  await discoverCaldav(cfg, ctx);
}
async function caldavCalendars(cfg, ctx) {
  const { calendars } = await discoverCaldav(cfg, ctx);
  let primaryIdx = calendars.findIndex((c) => !c.readOnly && !c.shared);
  if (primaryIdx === -1) primaryIdx = calendars.findIndex((c) => !c.readOnly);
  if (primaryIdx === -1 && calendars.length > 0) primaryIdx = 0;
  return {
    calendars: calendars.map((c, idx) => ({
      id: encodeCalendarId(c.href),
      name: c.name,
      primary: idx === primaryIdx,
      readOnly: c.readOnly,
      shared: c.shared,
      timeZone: c.timeZone,
      color: c.color
    }))
  };
}
async function caldavEvents(cfg, input, ctx) {
  const displayZone = displayZoneFromIsoOffset(input.from) ?? displayZoneFromIsoOffset(input.to) ?? (ctx.timeZone ? displayZoneFromTzName(ctx.timeZone) : void 0);
  const fromMs = parseWindowBound(input.from, false, displayZone);
  const toMs = parseWindowBound(input.to, true, displayZone);
  if (toMs < fromMs) throw new ModuleError("INVALID_INPUT", '"to" must be after "from".');
  if (toMs - fromMs > 366 * 864e5) {
    throw new ModuleError("INVALID_INPUT", "Date window must not exceed 366 days.");
  }
  const limit = Math.min(200, Math.max(1, input.limit ?? 50));
  const fq = input.query ? FoldedQuery.parse(input.query) : null;
  const { homeUrl, calendars } = await discoverCaldav(cfg, ctx);
  const requestedIds = [];
  if (input.calendarId) requestedIds.push(input.calendarId);
  if (input.calendarIds) {
    for (const id of input.calendarIds) if (!requestedIds.includes(id)) requestedIds.push(id);
  }
  const targetCals = requestedIds.length > 0 ? requestedIds.map((id) => {
    const href = decodeCalendarId(cfg, id, homeUrl);
    const found = calendars.find((c) => c.href === href);
    if (!found) throw new ModuleError("NOT_FOUND", "Calendar not found.");
    return found;
  }) : [...calendars];
  const collected = [];
  for (const cal of targetCals) {
    const resources = await queryCalendarEvents(cfg, ctx, cal.href, fromMs, toMs);
    const calId = encodeCalendarId(cal.href);
    for (const res of resources) {
      let expanded;
      try {
        expanded = expandCalendarIn(res.ics, fromMs, toMs, displayZone);
      } catch {
        continue;
      }
      const resourceName = extractResourceName(res.href, cal.href);
      for (const ev of expanded) {
        if (fq && !eventMatchesQuery(ev, fq)) continue;
        const eventId = encodeEventId(cal.href, resourceName, ev.recurrenceHandle);
        collected.push({ sortMs: ev.sortStartUtcMs, event: toContractEvent(eventId, calId, ev, res.etag) });
      }
    }
  }
  collected.sort((a, b) => a.sortMs - b.sortMs);
  const truncated = collected.length > limit;
  return { events: collected.slice(0, limit).map((x) => x.event), truncated };
}
async function caldavEvent(cfg, input, ctx) {
  const { homeUrl } = await discoverCaldav(cfg, ctx);
  const { eventUrl, calHref, embeddedRecId } = decodeEventId(cfg, input.eventId, homeUrl);
  const res = await davSend(cfg, ctx, "GET", new URL(eventUrl));
  checkDavReadStatus(res.status, cfg.serviceLabel, "Calendar event");
  const displayZone = ctx.timeZone ? displayZoneFromTzName(ctx.timeZone) : void 0;
  const ev = extractSingleEvent(res.body, embeddedRecId, displayZone);
  return toContractEvent(input.eventId, encodeCalendarId(calHref), ev, res.headers.get("etag"));
}
async function caldavCreate(cfg, input, ctx) {
  const title = input.title.trim();
  if (!title) throw new ModuleError("INVALID_INPUT", "Event title is required.");
  const { homeUrl, calendars } = await discoverCaldav(cfg, ctx);
  const calHref = decodeCalendarId(cfg, input.calendarId, homeUrl);
  const cal = calendars.find((c) => c.href === calHref);
  if (!cal) throw new ModuleError("NOT_FOUND", "Calendar not found.");
  if (cal.readOnly) throw new ModuleError("FORBIDDEN", `Calendar "${cal.name}" is read-only.`);
  const tz = input.timeZone?.trim() || void 0;
  const start = parseUserTime(input.start, input.allDay, tz);
  const end = parseUserTime(input.end, isAllDay(start), tz);
  const fields = parseOptionalFields(input);
  fields.title = title;
  fields.start = start;
  fields.end = end;
  const uid = `memore-${ctx.call.id}`;
  const ics = buildNewCalendar(uid, fields);
  const eventUrl = new URL(`${ensureTrailingSlash(calHref)}${uid}.ics`);
  const res = await davSend(cfg, ctx, "PUT", eventUrl, {
    contentType: "text/calendar; charset=utf-8",
    ifNoneMatch: "*",
    body: ics
  });
  checkDavWriteStatus(res.status, cfg.serviceLabel, "Calendar event");
  const resourceName = extractResourceName(res.finalUrl.href, calHref);
  return {
    id: encodeEventId(calHref, resourceName, null),
    calendarId: encodeCalendarId(calHref),
    etag: res.headers.get("etag")
  };
}
async function caldavUpdate(cfg, input, ctx) {
  const { homeUrl, calendars } = await discoverCaldav(cfg, ctx);
  const { eventUrl, calHref, embeddedRecId } = decodeEventId(cfg, input.eventId, homeUrl);
  const cal = calendars.find((c) => c.href === calHref);
  if (!cal) throw new ModuleError("NOT_FOUND", "Calendar not found.");
  if (cal.readOnly) throw new ModuleError("FORBIDDEN", `Calendar "${cal.name}" is read-only.`);
  const getRes = await davSend(cfg, ctx, "GET", new URL(eventUrl));
  checkDavReadStatus(getRes.status, cfg.serviceLabel, "Calendar event");
  const etag = input.etag ?? getRes.headers.get("etag") ?? void 0;
  const tz = input.timeZone?.trim() || void 0;
  const fields = parseOptionalFields(input);
  fields.inheritTz = !tz;
  if (input.title !== void 0) {
    const t = input.title.trim();
    if (!t) throw new ModuleError("INVALID_INPUT", "Event title cannot be empty.");
    fields.title = t;
  }
  if (input.start !== void 0) fields.start = parseUserTime(input.start, input.allDay, tz);
  if (input.end !== void 0) {
    const inferredAllDay = input.allDay ?? (fields.start ? isAllDay(fields.start) : void 0);
    fields.end = parseUserTime(input.end, inferredAllDay, tz);
  }
  const scope = input.scope ?? "series";
  let occStart;
  if (scope !== "series") {
    const raw = input.occurrenceStart?.trim() || embeddedRecId;
    if (!raw) throw new ModuleError("INVALID_INPUT", `occurrenceStart is required when scope="${scope}".`);
    occStart = parseUserTime(raw, void 0, tz);
  }
  const patched = patchCalendar(getRes.body, scope, occStart, fields);
  const putRes = await davSend(cfg, ctx, "PUT", new URL(eventUrl), {
    contentType: "text/calendar; charset=utf-8",
    ...etag ? { ifMatch: etag } : {},
    body: patched.ics
  });
  checkDavWriteStatus(putRes.status, cfg.serviceLabel, "Calendar event");
  if (patched.splitNewIcs) {
    const uidMatch = /^UID:(.+)$/m.exec(patched.splitNewIcs);
    const newUid = uidMatch?.[1]?.trim() || crypto.randomUUID();
    const newUrl = new URL(`${ensureTrailingSlash(calHref)}${newUid}.ics`);
    const newRes = await davSend(cfg, ctx, "PUT", newUrl, {
      contentType: "text/calendar; charset=utf-8",
      ifNoneMatch: "*",
      body: patched.splitNewIcs
    });
    checkDavWriteStatus(newRes.status, cfg.serviceLabel, "Calendar event");
    const newName = extractResourceName(newRes.finalUrl.href, calHref);
    return {
      id: encodeEventId(calHref, newName, null),
      calendarId: encodeCalendarId(calHref),
      etag: newRes.headers.get("etag")
    };
  }
  const resourceName = extractResourceName(eventUrl, calHref);
  return {
    id: encodeEventId(calHref, resourceName, scope === "series" ? null : patched.occurrenceHandle),
    calendarId: encodeCalendarId(calHref),
    etag: putRes.headers.get("etag")
  };
}
async function caldavDelete(cfg, input, ctx) {
  const { homeUrl, calendars } = await discoverCaldav(cfg, ctx);
  const { eventUrl, calHref, embeddedRecId } = decodeEventId(cfg, input.eventId, homeUrl);
  const cal = calendars.find((c) => c.href === calHref);
  if (!cal) throw new ModuleError("NOT_FOUND", "Calendar not found.");
  if (cal.readOnly) throw new ModuleError("FORBIDDEN", `Calendar "${cal.name}" is read-only.`);
  const scope = input.scope ?? "series";
  if (scope === "series") {
    const delRes = await davSend(cfg, ctx, "DELETE", new URL(eventUrl), {
      ...input.etag ? { ifMatch: input.etag } : {}
    });
    checkDavWriteStatus(delRes.status, cfg.serviceLabel, "Calendar event");
    return { deleted: true };
  }
  const raw = input.occurrenceStart?.trim() || embeddedRecId;
  if (!raw) throw new ModuleError("INVALID_INPUT", `occurrenceStart is required when scope="${scope}".`);
  const occTime = parseUserTime(raw);
  const getRes = await davSend(cfg, ctx, "GET", new URL(eventUrl));
  checkDavReadStatus(getRes.status, cfg.serviceLabel, "Calendar event");
  const etag = input.etag ?? getRes.headers.get("etag") ?? void 0;
  const updatedIcs = deleteCalendarOccurrence(getRes.body, occTime, scope);
  const putRes = await davSend(cfg, ctx, "PUT", new URL(eventUrl), {
    contentType: "text/calendar; charset=utf-8",
    ...etag ? { ifMatch: etag } : {},
    body: updatedIcs
  });
  checkDavWriteStatus(putRes.status, cfg.serviceLabel, "Calendar event");
  return { deleted: true };
}

// ../shared/dav-mail/vcard.ts
var MAX_FOLD_OCTETS = 75;
var APPLE_OMIT_YEAR = "1604";
function isControlCode2(cp) {
  return cp <= 31 || cp >= 127 && cp <= 159;
}
function rejectSingleLineInjection(value, field) {
  for (const ch of value) {
    const cp = ch.codePointAt(0);
    if (ch === "\r" || ch === "\n" || isControlCode2(cp)) {
      throw new ModuleError("INVALID_INPUT", `"${field}" must not contain control characters or line breaks.`);
    }
  }
}
function rejectMultilineInjection(value, field) {
  for (const ch of value) {
    const cp = ch.codePointAt(0);
    if (ch === "\r" || isControlCode2(cp) && ch !== "\n" && ch !== "	") {
      throw new ModuleError("INVALID_INPUT", `"${field}" must not contain CR or control characters.`);
    }
  }
}
function validateContactDate(value, field) {
  let full;
  if (value.startsWith("--")) {
    const md = value.slice(2);
    if (!/^\d{2}-\d{2}$/.test(md)) {
      throw new ModuleError("INVALID_INPUT", `"${field}" must be YYYY-MM-DD or --MM-DD.`);
    }
    full = `2000-${md}`;
  } else if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    full = value;
  } else {
    throw new ModuleError("INVALID_INPUT", `"${field}" must be YYYY-MM-DD or --MM-DD.`);
  }
  const [y, m2, d] = full.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m2 - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m2 - 1 || dt.getUTCDate() !== d) {
    throw new ModuleError("INVALID_INPUT", `Invalid date in "${field}".`);
  }
}
function escapeVcardText(s) {
  let out = "";
  for (const ch of s) {
    if (ch === "\\") out += "\\\\";
    else if (ch === ";") out += "\\;";
    else if (ch === ",") out += "\\,";
    else if (ch === "\n") out += "\\n";
    else out += ch;
  }
  return out;
}
function unescapeVcardText(s) {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "\\" && i + 1 < s.length) {
      const next = s[++i];
      if (next === "n" || next === "N") out += "\n";
      else if (next === "\\" || next === "," || next === ";" || next === ":") out += next;
      else out += `\\${next}`;
    } else {
      out += s[i];
    }
  }
  return out;
}
function splitStructured(raw) {
  const parts = [];
  let cur = "";
  let escaped = false;
  for (const ch of raw) {
    if (escaped) {
      if (ch === "n" || ch === "N") cur += "\n";
      else if (ch === "\\" || ch === ";" || ch === "," || ch === ":") cur += ch;
      else cur += `\\${ch}`;
      escaped = false;
    } else if (ch === "\\") {
      escaped = true;
    } else if (ch === ";") {
      parts.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (escaped) cur += "\\";
  parts.push(cur);
  return parts;
}
function unfoldVcard(input) {
  const out = [];
  const normalized = input.replace(/\r\n/g, "\n");
  let qpCont = false;
  for (const rawLine of normalized.split("\n")) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (qpCont && out.length > 0) {
      let last = out[out.length - 1] + line;
      if (last.endsWith("=")) last = last.slice(0, -1);
      else qpCont = false;
      out[out.length - 1] = last;
      continue;
    }
    qpCont = false;
    if ((line.startsWith(" ") || line.startsWith("	")) && out.length > 0) {
      out[out.length - 1] += line.slice(1);
    } else if (line.length > 0) {
      const colon = line.indexOf(":");
      if (line.endsWith("=") && colon !== -1 && line.slice(0, colon).toUpperCase().includes("QUOTED-PRINTABLE")) {
        out.push(line.slice(0, -1));
        qpCont = true;
      } else {
        out.push(line);
      }
    }
  }
  return out;
}
function foldVcardLine(line) {
  if (textEncoder.encode(line).byteLength <= MAX_FOLD_OCTETS) return `${line}\r
`;
  let out = "";
  let first = true;
  let chunk = "";
  let chunkBytes = 0;
  for (const ch of line) {
    const chBytes = textEncoder.encode(ch).byteLength;
    const limit = first ? MAX_FOLD_OCTETS : MAX_FOLD_OCTETS - 1;
    if (chunkBytes + chBytes > limit && chunkBytes > 0) {
      out += `${first ? "" : " "}${chunk}\r
`;
      first = false;
      chunk = ch;
      chunkBytes = chBytes;
    } else {
      chunk += ch;
      chunkBytes += chBytes;
    }
  }
  if (chunk.length > 0) out += `${first ? "" : " "}${chunk}\r
`;
  return out;
}
function findUnquotedColon(line) {
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '"') inQ = !inQ;
    else if (line[i] === ":" && !inQ) return i;
  }
  return -1;
}
function splitUnquoted(input, delim) {
  const out = [];
  let inQ = false;
  let start = 0;
  for (let i = 0; i < input.length; i++) {
    if (input[i] === '"') inQ = !inQ;
    else if (input[i] === delim && !inQ) {
      out.push(input.slice(start, i));
      start = i + 1;
    }
  }
  out.push(input.slice(start));
  return out;
}
function parseVcardLine(line) {
  const colon = findUnquotedColon(line);
  if (colon < 0) return null;
  const head = line.slice(0, colon);
  const value = line.slice(colon + 1);
  const segs = splitUnquoted(head, ";");
  const rawName = (segs.shift() ?? "").trim();
  if (!rawName) return null;
  let group = null;
  let name;
  const dot = rawName.indexOf(".");
  if (dot > 0 && dot < rawName.length - 1) {
    group = rawName.slice(0, dot);
    name = rawName.slice(dot + 1).toUpperCase();
  } else {
    name = rawName.toUpperCase();
  }
  const params = [];
  for (const rawSeg of segs) {
    const seg = rawSeg.trim();
    if (!seg) continue;
    const eq = seg.indexOf("=");
    if (eq >= 0) {
      const k = seg.slice(0, eq).trim().toUpperCase();
      const vals = splitUnquoted(seg.slice(eq + 1), ",").map((p) => {
        const t = p.trim();
        return t.startsWith('"') && t.endsWith('"') && t.length >= 2 ? t.slice(1, -1) : t;
      }).filter(Boolean);
      params.push([k, vals]);
    } else {
      params.push(["TYPE", [seg]]);
    }
  }
  return { group, name, params, value };
}
function decodeQp(raw) {
  const bytes = textEncoder.encode(raw);
  const out = [];
  const hex = (b) => b >= 48 && b <= 57 ? b - 48 : b >= 97 && b <= 102 ? b - 87 : b >= 65 && b <= 70 ? b - 55 : -1;
  for (let i = 0; i < bytes.length; ) {
    if (bytes[i] === 61 && i + 2 < bytes.length) {
      const hi = hex(bytes[i + 1]);
      const lo = hex(bytes[i + 2]);
      if (hi >= 0 && lo >= 0) {
        out.push(hi << 4 | lo);
        i += 3;
        continue;
      }
    }
    out.push(bytes[i++]);
  }
  return new Uint8Array(out);
}
function decodeVal(line) {
  const isQp = line.params.some(
    ([k, vals]) => (k === "ENCODING" || k === "TYPE") && vals.some((v) => v.toUpperCase() === "QUOTED-PRINTABLE")
  );
  if (!isQp) return line.value;
  const decoded = decodeQp(line.value);
  const charset = line.params.find(([k]) => k === "CHARSET")?.[1]?.[0]?.trim() || "utf-8";
  try {
    return new TextDecoder(charset).decode(decoded);
  } catch {
    return textDecoder.decode(decoded);
  }
}
function serializeVcardLine(line) {
  let raw = line.group ? `${line.group}.${line.name}` : line.name;
  for (const [k, vals] of line.params) {
    raw += `;${k}`;
    if (vals.length > 0) {
      raw += `=${vals.map((v) => /[:;,]/.test(v) ? `"${v.replace(/"/g, "")}"` : v).join(",")}`;
    }
  }
  raw += `:${line.value}`;
  return foldVcardLine(raw);
}
function revNow() {
  return (/* @__PURE__ */ new Date()).toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
}
function normalizeMemberUid(raw) {
  const trimmed = raw.trim();
  const lower = trimmed.toLowerCase();
  if (lower.startsWith("urn:uuid:")) return trimmed.slice(9).trim();
  return trimmed;
}
var VCardDoc = class _VCardDoc {
  lines;
  constructor(lines) {
    this.lines = lines;
  }
  static parse(raw) {
    const unfolded = unfoldVcard(raw);
    const lines = [];
    let inCard = false;
    for (const u of unfolded) {
      const parsed = parseVcardLine(u);
      if (!parsed) continue;
      if (parsed.name === "BEGIN" && parsed.value.trim().toUpperCase() === "VCARD") {
        inCard = true;
        continue;
      }
      if (parsed.name === "END" && parsed.value.trim().toUpperCase() === "VCARD") {
        break;
      }
      if (inCard) lines.push(parsed);
    }
    if (!inCard) throw new ModuleError("UNAVAILABLE", "Invalid vCard payload.");
    return new _VCardDoc(lines);
  }
  static createContact(uid, fields) {
    const doc = new _VCardDoc([
      { group: null, name: "VERSION", params: [], value: "3.0" },
      { group: null, name: "PRODID", params: [], value: "-//Memore//CardDAV Module 1.0//EN" },
      { group: null, name: "UID", params: [], value: uid }
    ]);
    doc.applyPatch(fields);
    return doc;
  }
  static createGroup(uid, name, memberUids = []) {
    rejectSingleLineInjection(name, "name");
    const lines = [
      { group: null, name: "VERSION", params: [], value: "3.0" },
      { group: null, name: "PRODID", params: [], value: "-//Memore//CardDAV Module 1.0//EN" },
      { group: null, name: "UID", params: [], value: uid },
      { group: null, name: "FN", params: [], value: escapeVcardText(name) },
      { group: null, name: "N", params: [], value: `${escapeVcardText(name)};;;;` },
      { group: null, name: "X-ADDRESSBOOKSERVER-KIND", params: [], value: "group" },
      { group: null, name: "KIND", params: [], value: "group" }
    ];
    for (const m2 of memberUids) {
      lines.push({ group: null, name: "X-ADDRESSBOOKSERVER-MEMBER", params: [], value: `urn:uuid:${m2}` });
    }
    lines.push({ group: null, name: "REV", params: [], value: revNow() });
    return new _VCardDoc(lines);
  }
  uid() {
    return this.lines.find((l) => l.name === "UID")?.value.trim() ?? "";
  }
  isGroup() {
    const appleKind = this.lines.find((l) => l.name === "X-ADDRESSBOOKSERVER-KIND")?.value.trim().toLowerCase();
    const kind = this.lines.find((l) => l.name === "KIND")?.value.trim().toLowerCase();
    return appleKind === "group" || kind === "group";
  }
  memberUids() {
    const out = [];
    const seen = /* @__PURE__ */ new Set();
    for (const l of this.lines) {
      if (l.name === "X-ADDRESSBOOKSERVER-MEMBER" || l.name === "MEMBER") {
        const uid = normalizeMemberUid(decodeVal(l));
        const key = uid.toLowerCase();
        if (uid && !seen.has(key)) {
          seen.add(key);
          out.push(uid);
        }
      }
    }
    return out;
  }
  setMemberUids(uids) {
    const useRfcMember = this.lines.some((l) => l.name === "MEMBER") && !this.lines.some((l) => l.name === "X-ADDRESSBOOKSERVER-MEMBER");
    this.lines = this.lines.filter((l) => l.name !== "X-ADDRESSBOOKSERVER-MEMBER" && l.name !== "MEMBER");
    const propName = useRfcMember ? "MEMBER" : "X-ADDRESSBOOKSERVER-MEMBER";
    for (const u of uids) {
      this.lines.push({ group: null, name: propName, params: [], value: `urn:uuid:${u}` });
    }
    this.touchRev();
  }
  renameGroup(name) {
    rejectSingleLineInjection(name, "name");
    this.setSingle("FN", escapeVcardText(name));
    this.setSingle("N", `${escapeVcardText(name)};;;;`);
    this.touchRev();
  }
  toView() {
    const uid = this.uid();
    const fnLine = this.lines.find((l) => l.name === "FN");
    const nLine = this.lines.find((l) => l.name === "N");
    const orgLine = this.lines.find((l) => l.name === "ORG");
    const noteLine = this.lines.find((l) => l.name === "NOTE");
    const bdayLine = this.lines.find((l) => l.name === "BDAY");
    let familyName = null;
    let givenName = null;
    if (nLine) {
      const parts = splitStructured(decodeVal(nLine));
      familyName = parts[0]?.trim() || null;
      givenName = parts[1]?.trim() || null;
    }
    const fn = fnLine ? unescapeVcardText(decodeVal(fnLine)).trim() : "";
    const organization = orgLine ? splitStructured(decodeVal(orgLine))[0]?.trim() || null : null;
    const displayName = fn || [givenName, familyName].filter(Boolean).join(" ").trim() || organization || "(Unnamed)";
    const emails = [];
    const phones = [];
    for (const l of this.lines) {
      if (l.name === "EMAIL") {
        const v = unescapeVcardText(decodeVal(l)).trim();
        if (v) emails.push(v.slice(0, 254));
      } else if (l.name === "TEL") {
        const v = unescapeVcardText(decodeVal(l)).trim();
        if (v) phones.push(v.slice(0, 64));
      }
    }
    let birthday = null;
    if (bdayLine) {
      const raw = decodeVal(bdayLine).trim();
      const omitYear = bdayLine.params.find(([k]) => k === "X-APPLE-OMIT-YEAR")?.[1]?.[0]?.trim();
      if (omitYear && raw.startsWith(`${omitYear}-`)) birthday = `--${raw.slice(omitYear.length + 1, omitYear.length + 6)}`;
      else if (raw) birthday = raw.slice(0, 32);
    }
    const note = noteLine ? unescapeVcardText(decodeVal(noteLine)).slice(0, 1e4) : null;
    return {
      uid,
      displayName: displayName.slice(0, 200),
      givenName: givenName ? givenName.slice(0, 100) : null,
      familyName: familyName ? familyName.slice(0, 100) : null,
      organization: organization ? organization.slice(0, 200) : null,
      emails,
      phones,
      note,
      birthday,
      isGroup: this.isGroup(),
      memberUids: this.isGroup() ? this.memberUids() : []
    };
  }
  setSingle(name, value, params = []) {
    const idx = this.lines.findIndex((l) => l.name === name);
    const next = { group: null, name, params, value };
    if (idx >= 0) {
      this.lines[idx] = next;
      this.lines = this.lines.filter((l, i) => i === idx || l.name !== name);
    } else {
      this.lines.push(next);
    }
  }
  removePropAndGroupLabels(name) {
    const removedGroups = /* @__PURE__ */ new Set();
    for (const l of this.lines) {
      if (l.name === name && l.group) removedGroups.add(l.group);
    }
    this.lines = this.lines.filter(
      (l) => l.name !== name && !(l.name === "X-ABLABEL" && l.group && removedGroups.has(l.group))
    );
  }
  touchRev() {
    this.setSingle("REV", revNow());
  }
  applyPatch(fields) {
    if (fields.displayName !== void 0) {
      rejectSingleLineInjection(fields.displayName, "displayName");
      this.setSingle("FN", escapeVcardText(fields.displayName.trim()));
    }
    if (fields.givenName !== void 0 || fields.familyName !== void 0) {
      const existingN = this.lines.find((l) => l.name === "N");
      const parts = existingN ? splitStructured(decodeVal(existingN)) : ["", "", "", "", ""];
      while (parts.length < 5) parts.push("");
      if (fields.familyName !== void 0) {
        rejectSingleLineInjection(fields.familyName, "familyName");
        parts[0] = fields.familyName.trim();
      }
      if (fields.givenName !== void 0) {
        rejectSingleLineInjection(fields.givenName, "givenName");
        parts[1] = fields.givenName.trim();
      }
      this.setSingle("N", parts.map(escapeVcardText).join(";"));
    } else if (!this.lines.some((l) => l.name === "N")) {
      const fn = this.lines.find((l) => l.name === "FN")?.value ?? "";
      const words = unescapeVcardText(fn).trim().split(/\s+/);
      const first = words.length > 1 ? words.slice(0, -1).join(" ") : words[0] ?? "";
      const last = words.length > 1 ? words[words.length - 1] : "";
      this.setSingle("N", `${escapeVcardText(last)};${escapeVcardText(first)};;;`);
    }
    if (fields.organization !== void 0) {
      rejectSingleLineInjection(fields.organization, "organization");
      const t = fields.organization.trim();
      if (!t) this.lines = this.lines.filter((l) => l.name !== "ORG");
      else this.setSingle("ORG", `${escapeVcardText(t)};`);
    }
    if (fields.emails !== void 0) {
      this.removePropAndGroupLabels("EMAIL");
      for (const email of fields.emails) {
        rejectSingleLineInjection(email, "emails");
        const t = email.trim();
        if (!t) continue;
        this.lines.push({ group: null, name: "EMAIL", params: [["TYPE", ["INTERNET"]]], value: t });
      }
    }
    if (fields.phones !== void 0) {
      this.removePropAndGroupLabels("TEL");
      for (const phone of fields.phones) {
        rejectSingleLineInjection(phone, "phones");
        const t = phone.trim();
        if (!t) continue;
        this.lines.push({ group: null, name: "TEL", params: [["TYPE", ["CELL", "VOICE"]]], value: t });
      }
    }
    if (fields.note !== void 0) {
      rejectMultilineInjection(fields.note, "note");
      const t = fields.note.trim();
      if (!t) this.lines = this.lines.filter((l) => l.name !== "NOTE");
      else this.setSingle("NOTE", escapeVcardText(t));
    }
    if (fields.birthday !== void 0) {
      const t = fields.birthday.trim();
      if (!t) {
        this.lines = this.lines.filter((l) => l.name !== "BDAY");
      } else {
        rejectSingleLineInjection(t, "birthday");
        validateContactDate(t, "birthday");
        if (t.startsWith("--")) {
          this.setSingle("BDAY", `${APPLE_OMIT_YEAR}-${t.slice(2)}`, [["X-APPLE-OMIT-YEAR", [APPLE_OMIT_YEAR]]]);
        } else {
          this.setSingle("BDAY", t);
        }
      }
    }
    if (fields.photoClear) {
      this.lines = this.lines.filter((l) => l.name !== "PHOTO");
    } else if (fields.photo) {
      const photoType = fields.photo.mimeType === "image/png" ? "PNG" : "JPEG";
      this.setSingle("PHOTO", bytesToBase64(fields.photo.bytes), [
        ["ENCODING", ["b"]],
        ["TYPE", [photoType]]
      ]);
    }
    if (!this.lines.some((l) => l.name === "FN")) {
      this.setSingle("FN", "(Unnamed)");
    }
    this.touchRev();
  }
  serialize() {
    let out = "BEGIN:VCARD\r\n";
    for (const l of this.lines) out += serializeVcardLine(l);
    out += "END:VCARD\r\n";
    return out;
  }
};

// ../shared/dav-mail/carddav.ts
function encodeBookId(bookHref) {
  return base64UrlEncode(textEncoder.encode(bookHref));
}
function decodeBookId(cfg, id, homeUrl) {
  let href;
  try {
    href = strictUtf8Decoder.decode(base64UrlDecode(id));
  } catch {
    throw new ModuleError("INVALID_INPUT", "Invalid bookId.");
  }
  let parsed;
  try {
    parsed = new URL(href);
  } catch {
    throw new ModuleError("INVALID_INPUT", "Invalid bookId.");
  }
  validateDavTargetUrl(cfg, parsed);
  const home = new URL(homeUrl);
  if (parsed.origin !== home.origin || !parsed.pathname.startsWith(ensureTrailingSlash(home.pathname))) {
    throw new ModuleError("INVALID_INPUT", "Address book does not belong to account.");
  }
  return href;
}
function encodeContactId(bookHref, resourceName) {
  return base64UrlEncode(textEncoder.encode(JSON.stringify([bookHref, resourceName])));
}
function decodeContactId(cfg, id, homeUrl) {
  let pair;
  try {
    pair = JSON.parse(strictUtf8Decoder.decode(base64UrlDecode(id)));
  } catch {
    throw new ModuleError("INVALID_INPUT", "Invalid contactId.");
  }
  if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== "string" || typeof pair[1] !== "string") {
    throw new ModuleError("INVALID_INPUT", "Invalid contactId.");
  }
  const [bookHref, resourceName] = pair;
  const validatedBook = decodeBookId(cfg, encodeBookId(bookHref), homeUrl);
  if (!resourceName || resourceName.length > 256 || resourceName.includes("/") || resourceName.includes("\\") || resourceName.includes("..") || resourceName.includes("?") || resourceName.includes("#")) {
    throw new ModuleError("INVALID_INPUT", "Invalid contactId.");
  }
  const cardUrl = `${ensureTrailingSlash(validatedBook)}${resourceName}`;
  validateDavTargetUrl(cfg, new URL(cardUrl));
  return { cardUrl, bookHref: validatedBook, resourceName };
}
function extractResourceName2(cardHref, bookHref) {
  const prefix = ensureTrailingSlash(bookHref);
  const seg = cardHref.startsWith(prefix) ? cardHref.slice(prefix.length) : cardHref.split("/").pop() ?? "";
  if (!seg || seg.includes("/") || seg.includes("..")) {
    throw new ModuleError("UNAVAILABLE", "Unexpected contact resource href from CardDAV server.");
  }
  return seg;
}
function parseAddressBooksXml(xml, homeUrl, cfg) {
  const stack = [];
  const out = [];
  let cur = null;
  let inPropstat = false;
  let psStatus = "";
  let ps = { isAddressbook: false, displayName: void 0, hasPriv: false, canWrite: false };
  let textBuf = "";
  const onTag = (name) => {
    if (name === "addressbook" && stack.includes("resourcetype")) ps.isAddressbook = true;
    if (name === "current-user-privilege-set") ps.hasPriv = true;
    if ((name === "write" || name === "write-content" || name === "all") && stack.includes("current-user-privilege-set")) {
      ps.canWrite = true;
    }
  };
  scanXml(
    xml,
    {
      onStart(name) {
        if (name === "response") {
          cur = { href: "", isAddressbook: false, hasPriv: false, canWrite: false };
        } else if (name === "propstat") {
          inPropstat = true;
          psStatus = "";
          ps = { isAddressbook: false, displayName: void 0, hasPriv: false, canWrite: false };
        } else if (inPropstat) {
          onTag(name);
        }
        textBuf = "";
        stack.push(name);
      },
      onEmpty(name) {
        if (inPropstat) onTag(name);
      },
      onText(t) {
        textBuf += t;
      },
      onEnd(name) {
        if (cur) {
          if (name === "href" && stack.length >= 2 && stack[stack.length - 2] === "response") {
            cur.href = textBuf.trim();
          } else if (inPropstat) {
            if (name === "status" && stack.length >= 2 && stack[stack.length - 2] === "propstat") {
              psStatus = textBuf.trim();
            } else if (name === "displayname") {
              const t = textBuf.trim();
              if (t) ps.displayName = t;
            } else if (name === "propstat") {
              if (!psStatus || is200Status(psStatus)) {
                if (ps.isAddressbook) cur.isAddressbook = true;
                if (ps.displayName !== void 0) cur.displayName = ps.displayName;
                if (ps.hasPriv) {
                  cur.hasPriv = true;
                  if (ps.canWrite) cur.canWrite = true;
                }
              }
              inPropstat = false;
            }
          }
          if (name === "response") {
            const done = cur;
            cur = null;
            if (done.isAddressbook && done.href) {
              try {
                const resolved = resolveDavHref(cfg, homeUrl, done.href);
                out.push({
                  href: resolved.href,
                  name: (done.displayName ?? "Contacts").slice(0, 200),
                  readOnly: done.hasPriv && !done.canWrite
                });
              } catch {
              }
            }
          }
        }
        textBuf = "";
        stack.pop();
      }
    },
    "Malformed XML from CardDAV server."
  );
  out.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.href.localeCompare(b.href));
  return out;
}
function parseCardQueryXml(xml, bookUrl, cfg) {
  const stack = [];
  const out = [];
  let href = "";
  let etag = null;
  let data = null;
  let inPropstat = false;
  let psStatus = "";
  let psEtag = null;
  let psData = null;
  let textBuf = "";
  scanXml(
    xml,
    {
      onStart(name) {
        if (name === "response") {
          href = "";
          etag = null;
          data = null;
        } else if (name === "propstat") {
          inPropstat = true;
          psStatus = "";
          psEtag = null;
          psData = null;
        }
        textBuf = "";
        stack.push(name);
      },
      onText(t) {
        textBuf += t;
      },
      onEnd(name) {
        if (name === "href" && stack.length >= 2 && stack[stack.length - 2] === "response") {
          href = textBuf.trim();
        } else if (inPropstat) {
          if (name === "status" && stack.length >= 2 && stack[stack.length - 2] === "propstat") {
            psStatus = textBuf.trim();
          } else if (name === "getetag") {
            const t = textBuf.trim();
            if (t) psEtag = t;
          } else if (name === "address-data") {
            if (textBuf.trim()) psData = textBuf;
          } else if (name === "propstat") {
            if (!psStatus || is200Status(psStatus)) {
              if (psEtag !== null) etag = psEtag;
              if (psData !== null) data = psData;
            }
            inPropstat = false;
          }
        } else if (name === "response" && data && href) {
          try {
            const resolved = resolveDavHref(cfg, bookUrl, href);
            out.push({ href: resolved.href, etag, vcard: data });
          } catch {
          }
        }
        textBuf = "";
        stack.pop();
      }
    },
    "Malformed CardDAV XML."
  );
  return out;
}
function parseMemberHrefsXml(xml, bookUrl, cfg) {
  const stack = [];
  const out = [];
  const bookPath = bookUrl.pathname.replace(/\/+$/, "");
  let href = "";
  let isCollection = false;
  let textBuf = "";
  scanXml(
    xml,
    {
      onStart(name) {
        if (name === "response") {
          href = "";
          isCollection = false;
        } else if (name === "collection" && stack.includes("resourcetype")) {
          isCollection = true;
        }
        textBuf = "";
        stack.push(name);
      },
      onEmpty(name) {
        if (name === "collection" && stack.includes("resourcetype")) isCollection = true;
      },
      onText(t) {
        textBuf += t;
      },
      onEnd(name) {
        if (name === "href" && stack.length >= 2 && stack[stack.length - 2] === "response") {
          href = textBuf.trim();
        } else if (name === "response" && !isCollection && href) {
          try {
            const resolved = resolveDavHref(cfg, bookUrl, href);
            if (resolved.pathname.replace(/\/+$/, "") !== bookPath) out.push(resolved.href);
          } catch {
          }
        }
        textBuf = "";
        stack.pop();
      }
    },
    "Malformed XML from CardDAV server."
  );
  return out;
}
async function discoverCarddav(cfg, auth) {
  const pXml = `<?xml version="1.0" encoding="utf-8"?>
<D:propfind xmlns:D="DAV:">
  <D:prop><D:current-user-principal/></D:prop>
</D:propfind>`;
  const p1 = await davPropfind(cfg, auth, cfg.baseUrl, "0", pXml);
  checkDavReadStatus(p1.status, cfg.serviceLabel, "CardDAV principal");
  const principalHref = parseSingleHrefProp(p1.body, "current-user-principal");
  if (!principalHref) {
    throw new ModuleError("UNAVAILABLE", `${cfg.serviceLabel} did not return a user principal.`);
  }
  const principalUrl = resolveDavHref(cfg, p1.finalUrl, principalHref);
  const hXml = `<?xml version="1.0" encoding="utf-8"?>
<D:propfind xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:carddav">
  <D:prop><C:addressbook-home-set/></D:prop>
</D:propfind>`;
  const p2 = await davPropfind(cfg, auth, principalUrl, "0", hXml);
  checkDavReadStatus(p2.status, cfg.serviceLabel, "Address book home");
  const homeHref = parseSingleHrefProp(p2.body, "addressbook-home-set");
  if (!homeHref) {
    throw new ModuleError("UNAVAILABLE", `${cfg.serviceLabel} did not return an addressbook home.`);
  }
  const homeUrl = resolveDavHref(cfg, p2.finalUrl, homeHref);
  const listXml = `<?xml version="1.0" encoding="utf-8"?>
<D:propfind xmlns:D="DAV:" xmlns:CS="http://calendarserver.org/ns/">
  <D:prop>
    <D:resourcetype/>
    <D:displayname/>
    <CS:getctag/>
    <D:current-user-privilege-set/>
  </D:prop>
</D:propfind>`;
  const p3 = await davPropfind(cfg, auth, homeUrl, "1", listXml);
  checkDavReadStatus(p3.status, cfg.serviceLabel, "Address books");
  const books = parseAddressBooksXml(p3.body, p3.finalUrl, cfg);
  return { homeUrl: homeUrl.href, books };
}
async function fetchAllCards(cfg, auth, bookHref) {
  const bookUrl = new URL(bookHref);
  const queryXml = `<?xml version="1.0" encoding="utf-8"?>
<C:addressbook-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:carddav">
  <D:prop>
    <D:getetag/>
    <C:address-data/>
  </D:prop>
</C:addressbook-query>`;
  const rep = await davReport(cfg, auth, bookUrl, "1", queryXml);
  if (rep.status === 207 || rep.status >= 200 && rep.status < 300) {
    const cards = parseCardQueryXml(rep.body, rep.finalUrl, cfg);
    if (cards.length > 0) return cards;
  }
  const pfXml = `<?xml version="1.0" encoding="utf-8"?>
<D:propfind xmlns:D="DAV:">
  <D:prop><D:resourcetype/><D:getetag/></D:prop>
</D:propfind>`;
  const pf = await davPropfind(cfg, auth, bookUrl, "1", pfXml);
  checkDavReadStatus(pf.status, cfg.serviceLabel, "Address book");
  const hrefs = parseMemberHrefsXml(pf.body, pf.finalUrl, cfg);
  if (hrefs.length === 0) return [];
  const all = [];
  for (let i = 0; i < hrefs.length; i += 100) {
    const batch = hrefs.slice(i, i + 100);
    const hrefTags = batch.map((h) => `  <D:href>${xmlEscape(new URL(h).pathname)}</D:href>`).join("\n");
    const mgXml = `<?xml version="1.0" encoding="utf-8"?>
<C:addressbook-multiget xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:carddav">
  <D:prop>
    <D:getetag/>
    <C:address-data/>
  </D:prop>
${hrefTags}
</C:addressbook-multiget>`;
    const mg = await davReport(cfg, auth, bookUrl, "1", mgXml);
    checkDavReadStatus(mg.status, cfg.serviceLabel, "Contacts");
    all.push(...parseCardQueryXml(mg.body, mg.finalUrl, cfg));
  }
  return all;
}
function toContactSummary(id, bookId, view, etag) {
  return {
    id,
    bookId,
    displayName: view.displayName,
    ...view.givenName !== null ? { givenName: view.givenName } : {},
    ...view.familyName !== null ? { familyName: view.familyName } : {},
    ...view.organization !== null ? { organization: view.organization } : {},
    emails: view.emails,
    phones: view.phones,
    ...etag !== null ? { etag } : {}
  };
}
function toFullContact(id, bookId, view, etag, rawVcard) {
  return {
    ...toContactSummary(id, bookId, view, etag),
    ...view.note !== null ? { note: view.note } : {},
    ...view.birthday !== null ? { birthday: view.birthday } : {},
    raw: rawVcard.length <= 1e5 ? rawVcard : null
  };
}
function matchContactTier(view, fq, qDigits) {
  const foldPair = (s) => s ? [foldBase(s), foldGerman(s)] : null;
  const nameFields = [view.displayName, view.givenName, view.familyName].map(foldPair).filter((x) => x !== null);
  if (fq.matchesFoldedFields(nameFields)) {
    return fq.matchTierFolded(foldBase(view.displayName), foldGerman(view.displayName));
  }
  const primary = [
    ...nameFields,
    ...[view.organization, ...view.emails, ...view.phones].map(foldPair).filter((x) => x !== null)
  ];
  if (fq.matchesFoldedFields(primary) || qDigits !== null && view.phones.some((p) => digitsOnly(p).includes(qDigits))) {
    return 3;
  }
  if (view.note) {
    const all = [...primary, [foldBase(view.note), foldGerman(view.note)]];
    if (fq.matchesFoldedFields(all)) return 4;
  }
  return null;
}
async function verifyCarddav(cfg, auth) {
  await discoverCarddav(cfg, auth);
}
async function carddavBooks(cfg, auth) {
  const { books } = await discoverCarddav(cfg, auth);
  let primaryIdx = books.findIndex((b) => !b.readOnly);
  if (primaryIdx === -1 && books.length > 0) primaryIdx = 0;
  const out = books.map((b, idx) => ({
    id: encodeBookId(b.href),
    name: b.name,
    primary: idx === primaryIdx,
    readOnly: b.readOnly
  }));
  return { books: out };
}
async function carddavSearch(cfg, input, auth) {
  const limit = Math.min(100, Math.max(1, input.limit ?? 25));
  const fq = input.query ? FoldedQuery.parse(input.query) : null;
  const qDigits = input.query ? digitsOnly(input.query).length >= 3 ? digitsOnly(input.query) : null : null;
  const { homeUrl, books } = await discoverCarddav(cfg, auth);
  const targetBooks = input.bookId ? [
    (() => {
      const href = decodeBookId(cfg, input.bookId, homeUrl);
      const found = books.find((b) => b.href === href);
      if (!found) throw new ModuleError("NOT_FOUND", "Address book not found.");
      return found;
    })()
  ] : [...books];
  const scored = [];
  for (const book of targetBooks) {
    const cards = await fetchAllCards(cfg, auth, book.href);
    const bookId = encodeBookId(book.href);
    for (const card of cards) {
      let view;
      try {
        view = VCardDoc.parse(card.vcard).toView();
      } catch {
        continue;
      }
      if (view.isGroup) continue;
      let tier = 0;
      if (fq) {
        const t = matchContactTier(view, fq, qDigits);
        if (t === null) continue;
        tier = t;
      }
      const id = encodeContactId(book.href, extractResourceName2(card.href, book.href));
      scored.push({
        tier,
        sortKey: view.displayName.toLowerCase(),
        item: toContactSummary(id, bookId, view, card.etag)
      });
    }
  }
  scored.sort((a, b) => a.tier - b.tier || a.sortKey.localeCompare(b.sortKey));
  const truncated = scored.length > limit;
  return { contacts: scored.slice(0, limit).map((s) => s.item), truncated };
}
async function carddavGet(cfg, input, auth) {
  const { homeUrl } = await discoverCarddav(cfg, auth);
  const { cardUrl, bookHref } = decodeContactId(cfg, input.contactId, homeUrl);
  const res = await davSend(cfg, auth, "GET", new URL(cardUrl));
  checkDavReadStatus(res.status, cfg.serviceLabel, "Contact");
  const view = VCardDoc.parse(res.body).toView();
  if (view.isGroup) throw new ModuleError("NOT_FOUND", "Contact not found.");
  return toFullContact(input.contactId, encodeBookId(bookHref), view, res.headers.get("etag"), res.body);
}
async function carddavCreate(cfg, input, ctx) {
  const { homeUrl, books } = await discoverCarddav(cfg, ctx);
  const bookHref = decodeBookId(cfg, input.bookId, homeUrl);
  const book = books.find((b) => b.href === bookHref);
  if (!book) throw new ModuleError("NOT_FOUND", "Address book not found.");
  if (book.readOnly) throw new ModuleError("FORBIDDEN", `Address book "${book.name}" is read-only.`);
  const uid = `memore-${ctx.call.id}`;
  const doc = VCardDoc.createContact(uid, input);
  const resourceName = `${uid}.vcf`;
  const cardUrl = new URL(`${ensureTrailingSlash(bookHref)}${resourceName}`);
  const res = await davSend(cfg, ctx, "PUT", cardUrl, {
    contentType: "text/vcard; charset=utf-8",
    ifNoneMatch: "*",
    body: doc.serialize()
  });
  checkDavWriteStatus(res.status, cfg.serviceLabel, "Contact");
  return {
    id: encodeContactId(bookHref, extractResourceName2(res.finalUrl.href, bookHref)),
    bookId: encodeBookId(bookHref),
    etag: res.headers.get("etag")
  };
}
async function carddavUpdate(cfg, input, auth) {
  const { homeUrl, books } = await discoverCarddav(cfg, auth);
  const { cardUrl, bookHref } = decodeContactId(cfg, input.contactId, homeUrl);
  const book = books.find((b) => b.href === bookHref);
  if (!book) throw new ModuleError("NOT_FOUND", "Address book not found.");
  if (book.readOnly) throw new ModuleError("FORBIDDEN", `Address book "${book.name}" is read-only.`);
  const getRes = await davSend(cfg, auth, "GET", new URL(cardUrl));
  checkDavReadStatus(getRes.status, cfg.serviceLabel, "Contact");
  const etag = input.etag ?? getRes.headers.get("etag") ?? void 0;
  const doc = VCardDoc.parse(getRes.body);
  if (doc.isGroup()) throw new ModuleError("INVALID_INPUT", "Target resource is a contact group, not a contact.");
  doc.applyPatch(input);
  const putRes = await davSend(cfg, auth, "PUT", new URL(cardUrl), {
    contentType: "text/vcard; charset=utf-8",
    ...etag ? { ifMatch: etag } : {},
    body: doc.serialize()
  });
  checkDavWriteStatus(putRes.status, cfg.serviceLabel, "Contact");
  return {
    id: input.contactId,
    bookId: encodeBookId(bookHref),
    etag: putRes.headers.get("etag")
  };
}
async function carddavBatchUpdate(cfg, input, auth) {
  const { homeUrl, books } = await discoverCarddav(cfg, auth);
  const bookHref = decodeBookId(cfg, input.bookId, homeUrl);
  const book = books.find((b) => b.href === bookHref);
  if (!book) throw new ModuleError("NOT_FOUND", "Address book not found.");
  if (book.readOnly) throw new ModuleError("FORBIDDEN", `Address book "${book.name}" is read-only.`);
  const results = [];
  for (const item of input.updates) {
    try {
      const { cardUrl } = decodeContactId(cfg, item.contactId, homeUrl);
      const getRes = await davSend(cfg, auth, "GET", new URL(cardUrl));
      checkDavReadStatus(getRes.status, cfg.serviceLabel, "Contact");
      const etag = item.etag ?? getRes.headers.get("etag") ?? void 0;
      const doc = VCardDoc.parse(getRes.body);
      doc.applyPatch({
        displayName: item.displayName,
        emails: item.emails,
        phones: item.phones
      });
      const putRes = await davSend(cfg, auth, "PUT", new URL(cardUrl), {
        contentType: "text/vcard; charset=utf-8",
        ...etag ? { ifMatch: etag } : {},
        body: doc.serialize()
      });
      checkDavWriteStatus(putRes.status, cfg.serviceLabel, "Contact");
      results.push({ contactId: item.contactId, ok: true, etag: putRes.headers.get("etag") });
    } catch (err) {
      const code = err instanceof ModuleError ? err.code : "UNAVAILABLE";
      const message = (err instanceof Error ? err.message : "Update failed").slice(0, 200);
      results.push({ contactId: item.contactId, ok: false, error: { code, message } });
    }
  }
  return { results };
}
async function carddavDelete(cfg, input, auth) {
  const { homeUrl, books } = await discoverCarddav(cfg, auth);
  const { cardUrl, bookHref } = decodeContactId(cfg, input.contactId, homeUrl);
  const book = books.find((b) => b.href === bookHref);
  if (!book) throw new ModuleError("NOT_FOUND", "Address book not found.");
  if (book.readOnly) throw new ModuleError("FORBIDDEN", `Address book "${book.name}" is read-only.`);
  const res = await davSend(cfg, auth, "DELETE", new URL(cardUrl), {
    ...input.etag ? { ifMatch: input.etag } : {}
  });
  checkDavWriteStatus(res.status, cfg.serviceLabel, "Contact");
  return { deleted: true };
}
async function carddavRestore(cfg, input, auth) {
  if (input.format !== "vcard3") {
    throw new ModuleError("UNSUPPORTED", `Restore format "${input.format}" is not supported; use "vcard3".`);
  }
  const { homeUrl, books } = await discoverCarddav(cfg, auth);
  const bookHref = decodeBookId(cfg, input.bookId, homeUrl);
  const book = books.find((b) => b.href === bookHref);
  if (!book) throw new ModuleError("NOT_FOUND", "Address book not found.");
  if (book.readOnly) throw new ModuleError("FORBIDDEN", `Address book "${book.name}" is read-only.`);
  const doc = VCardDoc.parse(input.raw);
  const uid = doc.uid() || crypto.randomUUID();
  const resourceName = `${uid}.vcf`;
  const cardUrl = new URL(`${ensureTrailingSlash(bookHref)}${resourceName}`);
  const res = await davSend(cfg, auth, "PUT", cardUrl, {
    contentType: "text/vcard; charset=utf-8",
    body: input.raw
  });
  checkDavWriteStatus(res.status, cfg.serviceLabel, "Contact");
  return {
    id: encodeContactId(bookHref, extractResourceName2(res.finalUrl.href, bookHref)),
    bookId: encodeBookId(bookHref)
  };
}
async function carddavGroupsList(cfg, input, auth) {
  const { homeUrl, books } = await discoverCarddav(cfg, auth);
  const targetBooks = input.bookId ? [
    (() => {
      const href = decodeBookId(cfg, input.bookId, homeUrl);
      const found = books.find((b) => b.href === href);
      if (!found) throw new ModuleError("NOT_FOUND", "Address book not found.");
      return found;
    })()
  ] : [...books];
  const groups = [];
  for (const book of targetBooks) {
    const cards = await fetchAllCards(cfg, auth, book.href);
    const bookId = encodeBookId(book.href);
    for (const card of cards) {
      let view;
      try {
        view = VCardDoc.parse(card.vcard).toView();
      } catch {
        continue;
      }
      if (!view.isGroup) continue;
      groups.push({
        id: encodeContactId(book.href, extractResourceName2(card.href, book.href)),
        bookId,
        name: view.displayName,
        memberCount: view.memberUids.length
      });
    }
  }
  groups.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
  return { groups };
}
async function carddavGroupsMembers(cfg, input, auth) {
  const { homeUrl } = await discoverCarddav(cfg, auth);
  const { cardUrl, bookHref } = decodeContactId(cfg, input.groupId, homeUrl);
  const grpRes = await davSend(cfg, auth, "GET", new URL(cardUrl));
  checkDavReadStatus(grpRes.status, cfg.serviceLabel, "Contact group");
  const grpDoc = VCardDoc.parse(grpRes.body);
  if (!grpDoc.isGroup()) throw new ModuleError("NOT_FOUND", "Contact group not found.");
  const wanted = new Set(grpDoc.memberUids().map((u) => u.toLowerCase()));
  if (wanted.size === 0) return { memberIds: [] };
  const cards = await fetchAllCards(cfg, auth, bookHref);
  const memberIds = [];
  for (const card of cards) {
    let view;
    try {
      view = VCardDoc.parse(card.vcard).toView();
    } catch {
      continue;
    }
    if (!view.isGroup && view.uid && wanted.has(view.uid.toLowerCase())) {
      memberIds.push(encodeContactId(bookHref, extractResourceName2(card.href, bookHref)));
    }
  }
  return { memberIds };
}
async function carddavGroupsCreate(cfg, input, ctx) {
  const name = input.name.trim();
  if (!name) throw new ModuleError("INVALID_INPUT", "Group name is required.");
  const { homeUrl, books } = await discoverCarddav(cfg, ctx);
  const bookHref = decodeBookId(cfg, input.bookId, homeUrl);
  const book = books.find((b) => b.href === bookHref);
  if (!book) throw new ModuleError("NOT_FOUND", "Address book not found.");
  if (book.readOnly) throw new ModuleError("FORBIDDEN", `Address book "${book.name}" is read-only.`);
  const uid = `memore-grp-${ctx.call.id}`;
  const doc = VCardDoc.createGroup(uid, name);
  const cardUrl = new URL(`${ensureTrailingSlash(bookHref)}${uid}.vcf`);
  const res = await davSend(cfg, ctx, "PUT", cardUrl, {
    contentType: "text/vcard; charset=utf-8",
    ifNoneMatch: "*",
    body: doc.serialize()
  });
  checkDavWriteStatus(res.status, cfg.serviceLabel, "Contact group");
  return {
    id: encodeContactId(bookHref, extractResourceName2(res.finalUrl.href, bookHref)),
    bookId: encodeBookId(bookHref),
    name
  };
}
async function carddavGroupsRename(cfg, input, auth) {
  const name = input.name.trim();
  if (!name) throw new ModuleError("INVALID_INPUT", "Group name is required.");
  const { homeUrl, books } = await discoverCarddav(cfg, auth);
  const { cardUrl, bookHref } = decodeContactId(cfg, input.groupId, homeUrl);
  const book = books.find((b) => b.href === bookHref);
  if (!book) throw new ModuleError("NOT_FOUND", "Address book not found.");
  if (book.readOnly) throw new ModuleError("FORBIDDEN", `Address book "${book.name}" is read-only.`);
  const getRes = await davSend(cfg, auth, "GET", new URL(cardUrl));
  checkDavReadStatus(getRes.status, cfg.serviceLabel, "Contact group");
  const doc = VCardDoc.parse(getRes.body);
  if (!doc.isGroup()) throw new ModuleError("NOT_FOUND", "Contact group not found.");
  doc.renameGroup(name);
  const putRes = await davSend(cfg, auth, "PUT", new URL(cardUrl), {
    contentType: "text/vcard; charset=utf-8",
    ...getRes.headers.get("etag") ? { ifMatch: getRes.headers.get("etag") } : {},
    body: doc.serialize()
  });
  checkDavWriteStatus(putRes.status, cfg.serviceLabel, "Contact group");
  return { changed: true };
}
async function carddavGroupsDelete(cfg, input, auth) {
  const { homeUrl, books } = await discoverCarddav(cfg, auth);
  const { cardUrl, bookHref } = decodeContactId(cfg, input.groupId, homeUrl);
  const book = books.find((b) => b.href === bookHref);
  if (!book) throw new ModuleError("NOT_FOUND", "Address book not found.");
  if (book.readOnly) throw new ModuleError("FORBIDDEN", `Address book "${book.name}" is read-only.`);
  const delRes = await davSend(cfg, auth, "DELETE", new URL(cardUrl));
  checkDavWriteStatus(delRes.status, cfg.serviceLabel, "Contact group");
  return { deleted: true };
}
async function carddavGroupsMutateMembers(cfg, input, mode, auth) {
  const { homeUrl, books } = await discoverCarddav(cfg, auth);
  const { cardUrl: groupUrl, bookHref } = decodeContactId(cfg, input.groupId, homeUrl);
  const book = books.find((b) => b.href === bookHref);
  if (!book) throw new ModuleError("NOT_FOUND", "Address book not found.");
  if (book.readOnly) throw new ModuleError("FORBIDDEN", `Address book "${book.name}" is read-only.`);
  const grpRes = await davSend(cfg, auth, "GET", new URL(groupUrl));
  checkDavReadStatus(grpRes.status, cfg.serviceLabel, "Contact group");
  const grpDoc = VCardDoc.parse(grpRes.body);
  if (!grpDoc.isGroup()) throw new ModuleError("NOT_FOUND", "Contact group not found.");
  const targetUids = [];
  for (const mid of input.memberIds) {
    const { cardUrl: mUrl } = decodeContactId(cfg, mid, homeUrl);
    const mRes = await davSend(cfg, auth, "GET", new URL(mUrl));
    checkDavReadStatus(mRes.status, cfg.serviceLabel, "Contact");
    const uid = VCardDoc.parse(mRes.body).uid();
    if (uid) targetUids.push(uid);
  }
  const current = grpDoc.memberUids();
  const currentLower = new Set(current.map((u) => u.toLowerCase()));
  let next;
  let changed = false;
  if (mode === "add") {
    next = [...current];
    for (const u of targetUids) {
      if (!currentLower.has(u.toLowerCase())) {
        currentLower.add(u.toLowerCase());
        next.push(u);
        changed = true;
      }
    }
  } else {
    const toRemove = new Set(targetUids.map((u) => u.toLowerCase()));
    next = current.filter((u) => !toRemove.has(u.toLowerCase()));
    changed = next.length !== current.length;
  }
  if (changed) {
    grpDoc.setMemberUids(next);
    const putRes = await davSend(cfg, auth, "PUT", new URL(groupUrl), {
      contentType: "text/vcard; charset=utf-8",
      ...grpRes.headers.get("etag") ? { ifMatch: grpRes.headers.get("etag") } : {},
      body: grpDoc.serialize()
    });
    checkDavWriteStatus(putRes.status, cfg.serviceLabel, "Contact group");
  }
  return { changed };
}

// ../shared/dav-mail/mime.ts
function isControlCodePoint(cp) {
  return cp >= 0 && cp <= 31 || cp >= 127 && cp <= 159;
}
function hasControlChar(s) {
  for (let i = 0; i < s.length; i++) {
    if (isControlCodePoint(s.charCodeAt(i))) return true;
  }
  return false;
}
function isInvisibleCodePoint(cp) {
  if (cp === 173 || cp === 847 || cp === 1564 || cp === 4447 || cp === 4448 || cp === 6068 || cp === 6069 || cp === 6158 || cp >= 8203 && cp <= 8207 || cp >= 8234 && cp <= 8238 || cp >= 8288 && cp <= 8303 || cp === 65279 || cp === 65532) {
    return true;
  }
  if (isControlCodePoint(cp)) {
    return !(cp >= 9 && cp <= 13) && cp !== 133;
  }
  return false;
}
var HTML_SKIP_TAGS = /* @__PURE__ */ new Set(["script", "style", "noscript", "template", "svg", "head"]);
var HTML_BLOCK_TAGS = /* @__PURE__ */ new Set([
  "p",
  "div",
  "br",
  "li",
  "ul",
  "ol",
  "tr",
  "td",
  "th",
  "table",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "section",
  "article",
  "header",
  "footer",
  "title",
  "blockquote"
]);
var HTML_ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  "#39": "'",
  nbsp: " ",
  ensp: " ",
  emsp: " ",
  thinsp: " ",
  shy: null,
  zwnj: null,
  zwj: null,
  zwsp: null,
  auml: "\xE4",
  ouml: "\xF6",
  uuml: "\xFC",
  Auml: "\xC4",
  Ouml: "\xD6",
  Uuml: "\xDC",
  szlig: "\xDF",
  euro: "\u20AC",
  ndash: "\u2013",
  mdash: "\u2014",
  hellip: "\u2026",
  copy: "\xA9",
  reg: "\xAE",
  trade: "\u2122"
};
function decodeHtmlEntity(entity) {
  if (Object.hasOwn(HTML_ENTITIES, entity)) return HTML_ENTITIES[entity];
  if (entity.startsWith("#x") || entity.startsWith("#X")) {
    const cp = Number.parseInt(entity.slice(2), 16);
    if (Number.isFinite(cp) && cp >= 0 && cp <= 1114111 && !(cp >= 55296 && cp <= 57343)) {
      return String.fromCodePoint(cp);
    }
  } else if (entity.startsWith("#")) {
    const cp = Number.parseInt(entity.slice(1), 10);
    if (Number.isFinite(cp) && cp >= 0 && cp <= 1114111 && !(cp >= 55296 && cp <= 57343)) {
      return String.fromCodePoint(cp);
    }
  }
  return void 0;
}
function htmlToPlainText(html) {
  const lower = html.toLowerCase();
  let out = "";
  let i = 0;
  const len = html.length;
  while (i < len) {
    const ch = html[i];
    if (ch === "<") {
      if (lower.startsWith("<!--", i)) {
        const end = lower.indexOf("-->", i + 4);
        i = end === -1 ? len : end + 3;
        continue;
      }
      if (lower.startsWith("<!", i)) {
        const end = lower.indexOf(">", i + 2);
        i = end === -1 ? len : end + 1;
        continue;
      }
      let quote = null;
      let gt = -1;
      for (let j = i + 1; j < len; j++) {
        const c = html[j];
        if (quote !== null) {
          if (c === quote) quote = null;
        } else if (c === '"' || c === "'") {
          quote = c;
        } else if (c === ">") {
          gt = j;
          break;
        }
      }
      if (gt === -1) break;
      const inner = lower.slice(i + 1, gt);
      const isClosing = inner.startsWith("/");
      const isSelfClosing = inner.trimEnd().endsWith("/");
      const tag = inner.replace(/^\/+/, "").match(/^[^\s/>]*/)?.[0] ?? "";
      if (HTML_SKIP_TAGS.has(tag) && !isClosing) {
        if (isSelfClosing) {
          i = gt + 1;
        } else {
          const close = `</${tag}`;
          const pos = lower.indexOf(close, gt + 1);
          if (pos === -1) {
            i = len;
          } else {
            const closeGt = lower.indexOf(">", pos + close.length);
            i = closeGt === -1 ? len : closeGt + 1;
          }
        }
        continue;
      }
      out += HTML_BLOCK_TAGS.has(tag) ? "\n" : " ";
      i = gt + 1;
      continue;
    }
    if (ch === "&") {
      const semi = html.indexOf(";", i + 1);
      if (semi !== -1 && semi - i <= 10) {
        const decoded = decodeHtmlEntity(html.slice(i + 1, semi));
        if (decoded !== void 0) {
          if (decoded !== null && !isInvisibleCodePoint(decoded.codePointAt(0))) out += decoded;
          i = semi + 1;
          continue;
        }
      }
    }
    const cp = html.codePointAt(i);
    const step = cp > 65535 ? 2 : 1;
    if (!isInvisibleCodePoint(cp)) out += html.slice(i, i + step);
    i += step;
  }
  return cleanMessageBody(out);
}
function cleanMessageBody(raw) {
  const withoutComments = raw.replace(/<!--[\s\S]*?-->/g, "");
  const lines = withoutComments.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  let out = "";
  let blankRun = 0;
  for (const rawLine of lines) {
    let cleaned = "";
    for (const ch of rawLine) {
      if (!isInvisibleCodePoint(ch.codePointAt(0))) cleaned += ch;
    }
    const trimmed = cleaned.trimEnd();
    if (trimmed.trim().length === 0) {
      if (out.length > 0 && blankRun === 0) {
        out += "\n";
        blankRun = 1;
      }
    } else {
      if (out.length > 0) out += "\n";
      out += trimmed;
      blankRun = 0;
    }
  }
  return out.trim();
}
function makeSnippet(raw, maxChars = 240) {
  const collapsed = raw.replace(/\s+/g, " ").trim();
  const chars = Array.from(collapsed);
  return chars.length <= maxChars ? collapsed : `${chars.slice(0, maxChars).join("").trimEnd()}\u2026`;
}
function clipText(text, maxChars) {
  const chars = Array.from(text);
  if (chars.length <= maxChars) return { text, truncated: false };
  return { text: `${chars.slice(0, maxChars - 1).join("").trimEnd()}\u2026`, truncated: true };
}
function hexNibble(b) {
  if (b >= 48 && b <= 57) return b - 48;
  if (b >= 97 && b <= 102) return b - 87;
  if (b >= 65 && b <= 70) return b - 55;
  return -1;
}
function decodeQuotedPrintable(bytes) {
  const out = [];
  for (let i = 0; i < bytes.byteLength; ) {
    if (bytes[i] === 61) {
      let j = i + 1;
      while (j < bytes.byteLength && (bytes[j] === 32 || bytes[j] === 9)) j++;
      if (j < bytes.byteLength && bytes[j] === 13 && bytes[j + 1] === 10) {
        i = j + 2;
        continue;
      }
      if (j < bytes.byteLength && bytes[j] === 10) {
        i = j + 1;
        continue;
      }
      if (i + 2 < bytes.byteLength) {
        const hi = hexNibble(bytes[i + 1]);
        const lo = hexNibble(bytes[i + 2]);
        if (hi >= 0 && lo >= 0) {
          out.push(hi << 4 | lo);
          i += 3;
          continue;
        }
      }
      out.push(61);
      i++;
    } else {
      out.push(bytes[i++]);
    }
  }
  return new Uint8Array(out);
}
function decodeBase64Tolerant(bytes) {
  let ascii = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    const b = bytes[i];
    if (b >= 65 && b <= 90 || b >= 97 && b <= 122 || b >= 48 && b <= 57 || b === 43 || b === 47 || b === 61) {
      ascii += String.fromCharCode(b);
    }
  }
  const usable = ascii.length - ascii.length % 4;
  if (usable <= 0) return new Uint8Array(0);
  try {
    const bin = atob(ascii.slice(0, usable));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return new Uint8Array(0);
  }
}
function decodeCharset(charset, bytes) {
  const label = (charset ?? "").trim().replace(/^["']|["']$/g, "");
  if (label) {
    try {
      return new TextDecoder(label, { fatal: false }).decode(bytes);
    } catch {
    }
  }
  return textDecoder.decode(bytes);
}
function decodeRfc2047(raw) {
  const collapsed = raw.replace(/(\?=\s+)(=\?)/g, "?=$2");
  return collapsed.replace(/=\?([^?\s]+)\?([QqBb])\?([^?]*)\?=/g, (match, charset, enc, payload) => {
    try {
      let bytes;
      if (enc.toUpperCase() === "B") {
        bytes = decodeBase64Tolerant(textEncoder.encode(payload));
      } else {
        const q = payload.replace(/_/g, " ");
        bytes = decodeQuotedPrintable(textEncoder.encode(q));
      }
      return decodeCharset(charset, bytes);
    } catch {
      return match;
    }
  });
}
function findHeaderBodySplit(raw) {
  for (let i = 0; i < raw.byteLength; i++) {
    if (raw[i] === 13 && raw[i + 1] === 10 && raw[i + 2] === 13 && raw[i + 3] === 10) {
      return { headerEnd: i, bodyStart: i + 4 };
    }
    if (raw[i] === 10 && raw[i + 1] === 10) {
      return { headerEnd: i, bodyStart: i + 2 };
    }
  }
  return { headerEnd: raw.byteLength, bodyStart: raw.byteLength };
}
function parseHeaderBlock(rawText) {
  const map = /* @__PURE__ */ new Map();
  const unfolded = [];
  for (const line of rawText.split(/\r?\n/)) {
    if ((line.startsWith(" ") || line.startsWith("	")) && unfolded.length > 0) {
      unfolded[unfolded.length - 1] += ` ${line.trim()}`;
    } else if (line.trim().length > 0) {
      unfolded.push(line);
    }
  }
  for (const line of unfolded) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();
    const list = map.get(key) ?? [];
    list.push(val);
    map.set(key, list);
  }
  return map;
}
function isBulkHeaderMap(headers) {
  if (headers.has("list-id")) return true;
  const prec = (headers.get("precedence")?.[0] ?? "").toLowerCase();
  if (prec === "bulk" || prec === "list" || prec === "junk") return true;
  const auto = (headers.get("auto-submitted")?.[0] ?? "").toLowerCase();
  if (auto.startsWith("auto-replied")) return true;
  return false;
}
function parseHeaderParams(raw) {
  if (!raw) return { value: "", params: {} };
  const parts = [];
  let inQ = false;
  let start = 0;
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '"') inQ = !inQ;
    else if (raw[i] === ";" && !inQ) {
      parts.push(raw.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(raw.slice(start));
  const value = (parts.shift() ?? "").trim().toLowerCase();
  const params = {};
  for (const seg of parts) {
    const eq = seg.indexOf("=");
    if (eq <= 0) continue;
    const k = seg.slice(0, eq).trim().toLowerCase();
    let v = seg.slice(eq + 1).trim();
    if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) v = v.slice(1, -1);
    params[k] = v;
  }
  return { value, params };
}
function decodeRfc2231Filename(params) {
  if (params["filename*"]) {
    const v = params["filename*"];
    const parts = v.split("'");
    if (parts.length >= 3) {
      const charset = parts[0] || "utf-8";
      const encoded = parts.slice(2).join("'");
      try {
        const bytes = [];
        for (let i = 0; i < encoded.length; i++) {
          if (encoded[i] === "%" && i + 2 < encoded.length) {
            bytes.push(Number.parseInt(encoded.slice(i + 1, i + 3), 16));
            i += 2;
          } else {
            bytes.push(encoded.charCodeAt(i));
          }
        }
        return decodeCharset(charset, new Uint8Array(bytes));
      } catch {
      }
    }
  }
  const raw = params.filename ?? params.name;
  return raw ? decodeRfc2047(raw) : void 0;
}
function splitAddresses(rawList) {
  if (!rawList || rawList.length === 0) return [];
  const joined = rawList.join(", ");
  const out = [];
  let inQ = false;
  let inAngle = false;
  let start = 0;
  for (let i = 0; i < joined.length; i++) {
    const ch = joined[i];
    if (ch === '"' && !inAngle) inQ = !inQ;
    else if (ch === "<" && !inQ) inAngle = true;
    else if (ch === ">" && !inQ) inAngle = false;
    else if (ch === "," && !inQ && !inAngle) {
      const seg = decodeRfc2047(joined.slice(start, i).trim());
      if (seg) out.push(seg.slice(0, 320));
      start = i + 1;
    }
  }
  const tail = decodeRfc2047(joined.slice(start).trim());
  if (tail) out.push(tail.slice(0, 320));
  return out;
}
function normalizeIsoDate(raw) {
  if (raw) {
    const ms = Date.parse(raw.trim());
    if (Number.isFinite(ms)) return new Date(ms).toISOString();
  }
  return (/* @__PURE__ */ new Date(0)).toISOString();
}
function indexOfBytes(haystack, needle, start = 0) {
  outer: for (let i = start; i <= haystack.byteLength - needle.byteLength; i++) {
    for (let j = 0; j < needle.byteLength; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}
function splitMultipart(body, boundary) {
  const delim = textEncoder.encode(`--${boundary}`);
  const parts = [];
  let pos = indexOfBytes(body, delim, 0);
  while (pos !== -1) {
    pos += delim.byteLength;
    if (body[pos] === 45 && body[pos + 1] === 45) break;
    if (body[pos] === 13 && body[pos + 1] === 10) pos += 2;
    else if (body[pos] === 10) pos += 1;
    const next = indexOfBytes(body, delim, pos);
    if (next === -1) break;
    let end = next;
    if (end >= 2 && body[end - 2] === 13 && body[end - 1] === 10) end -= 2;
    else if (end >= 1 && body[end - 1] === 10) end -= 1;
    if (end >= pos) parts.push(body.subarray(pos, end));
    pos = next;
  }
  return parts;
}
function parseMimeMessage(raw) {
  const { headerEnd, bodyStart } = findHeaderBodySplit(raw);
  const headers = parseHeaderBlock(textDecoder.decode(raw.subarray(0, headerEnd)));
  const bodyBytes = raw.subarray(bodyStart);
  const plainParts = [];
  const htmlParts = [];
  const attachments = [];
  const walkPart = (partHeaders, partBody, pathId, depth) => {
    if (depth > 8) return;
    const ct = parseHeaderParams(partHeaders.get("content-type")?.[0]);
    const mime = ct.value || "text/plain";
    const cd = parseHeaderParams(partHeaders.get("content-disposition")?.[0]);
    const enc = (partHeaders.get("content-transfer-encoding")?.[0] ?? "7bit").trim().toLowerCase();
    if (mime.startsWith("multipart/") && ct.params.boundary) {
      const children = splitMultipart(partBody, ct.params.boundary);
      for (let i = 0; i < children.length; i++) {
        const child = children[i];
        const split = findHeaderBodySplit(child);
        const childHdrs = parseHeaderBlock(textDecoder.decode(child.subarray(0, split.headerEnd)));
        walkPart(childHdrs, child.subarray(split.bodyStart), `${pathId}.${i + 1}`, depth + 1);
      }
      return;
    }
    const decodedBytes = enc === "base64" ? decodeBase64Tolerant(partBody) : enc === "quoted-printable" ? decodeQuotedPrintable(partBody) : partBody;
    const filename = decodeRfc2231Filename(cd.params) ?? decodeRfc2231Filename(ct.params);
    const isAttachment = cd.value === "attachment" || Boolean(filename) && mime !== "text/plain" && mime !== "text/html" || mime !== "text/plain" && mime !== "text/html" && !mime.startsWith("multipart/") && Boolean(filename);
    if (isAttachment) {
      const idx = attachments.length;
      attachments.push({
        id: `att-${idx}`,
        name: (filename || `attachment-${idx + 1}`).slice(0, 255),
        type: mime.slice(0, 128) || "application/octet-stream",
        size: decodedBytes.byteLength,
        bytes: new Uint8Array(decodedBytes)
      });
      return;
    }
    if (mime === "text/plain") {
      plainParts.push(decodeCharset(ct.params.charset, decodedBytes));
    } else if (mime === "text/html") {
      htmlParts.push(decodeCharset(ct.params.charset, decodedBytes));
    }
  };
  walkPart(headers, bodyBytes, "1", 0);
  let bestPlain = "";
  for (const p of plainParts) {
    const c = cleanMessageBody(p);
    if (c.length > 0) {
      bestPlain = c;
      break;
    }
  }
  const visibleLen = (s) => s.replace(/\s+/g, "").length;
  let text = bestPlain;
  if (visibleLen(bestPlain) < 32 && htmlParts.length > 0) {
    for (const h of htmlParts) {
      const rendered = htmlToPlainText(h);
      if (visibleLen(rendered) > visibleLen(bestPlain)) {
        text = rendered;
        break;
      }
    }
  }
  const subject = decodeRfc2047(headers.get("subject")?.[0] ?? "").slice(0, 500);
  const from = splitAddresses(headers.get("from"))[0] ?? "";
  const to = splitAddresses(headers.get("to"));
  const cc = splitAddresses(headers.get("cc"));
  const date = normalizeIsoDate(headers.get("date")?.[0]);
  const messageId = headers.get("message-id")?.[0]?.trim() || null;
  const inReplyTo = headers.get("in-reply-to")?.[0]?.trim() || null;
  const references = (headers.get("references")?.[0] ?? "").split(/\s+/).filter(Boolean);
  return {
    subject,
    from,
    to,
    cc,
    date,
    messageId,
    inReplyTo,
    references,
    text,
    snippet: makeSnippet(text),
    attachments,
    isBulk: isBulkHeaderMap(headers)
  };
}
function rejectHeaderInjection(value, field) {
  if (hasControlChar(value)) {
    throw new ModuleError("INVALID_INPUT", `"${field}" must not contain control characters or line breaks.`);
  }
}
function extractBareEmail(raw, field) {
  rejectHeaderInjection(raw, field);
  const t = raw.trim();
  const angle = /^[^<>]*<([^<>\s]+)>$/.exec(t);
  const email = angle ? angle[1] : t;
  const at = email.indexOf("@");
  if (at <= 0 || at !== email.lastIndexOf("@") || at === email.length - 1 || /\s/.test(email)) {
    throw new ModuleError("INVALID_INPUT", `Invalid email address in "${field}".`);
  }
  return email;
}
function encodeRfc2047IfNeeded(s) {
  if (/^[\x20-\x7e]*$/.test(s)) return s;
  return `=?UTF-8?B?${bytesToBase64(textEncoder.encode(s))}?=`;
}
function wrapBase6476(b64) {
  let out = "";
  for (let i = 0; i < b64.length; i += 76) {
    out += `${b64.slice(i, i + 76)}\r
`;
  }
  return out;
}
function composeRfc5322Message(args) {
  const envelopeFrom = extractBareEmail(args.fromAddress, "fromAddress");
  const domain = envelopeFrom.slice(envelopeFrom.indexOf("@") + 1);
  rejectHeaderInjection(args.subject, "subject");
  if (args.inReplyTo) rejectHeaderInjection(args.inReplyTo, "inReplyTo");
  if (args.fromName) rejectHeaderInjection(args.fromName, "fromName");
  const envelopeTo = [];
  for (const a of args.to) envelopeTo.push(extractBareEmail(a, "to"));
  for (const a of args.cc ?? []) envelopeTo.push(extractBareEmail(a, "cc"));
  for (const a of args.bcc ?? []) envelopeTo.push(extractBareEmail(a, "bcc"));
  const messageId = `<${args.callId}@${domain}>`;
  const fromHeader = args.fromName ? `${encodeRfc2047IfNeeded(args.fromName)} <${envelopeFrom}>` : envelopeFrom;
  const headers = [
    `Date: ${(/* @__PURE__ */ new Date()).toUTCString()}`,
    `From: ${fromHeader}`,
    `To: ${args.to.join(", ")}`
  ];
  if (args.cc && args.cc.length > 0) headers.push(`Cc: ${args.cc.join(", ")}`);
  if (args.keepBcc && args.bcc && args.bcc.length > 0) headers.push(`Bcc: ${args.bcc.join(", ")}`);
  headers.push(`Subject: ${encodeRfc2047IfNeeded(args.subject)}`);
  headers.push(`Message-ID: ${messageId}`);
  if (args.inReplyTo) {
    const norm = args.inReplyTo.trim().replace(/^<+|>+$/g, "");
    if (norm) {
      headers.push(`In-Reply-To: <${norm}>`);
      headers.push(`References: <${norm}>`);
    }
  }
  headers.push("MIME-Version: 1.0");
  const normText = args.text.replace(/\r\n|\r|\n/g, "\r\n");
  let rawStr;
  if (args.attachments && args.attachments.length > 0) {
    const boundary = `memore_${args.callId.replace(/[^A-Za-z0-9]/g, "")}`;
    headers.push(`Content-Type: multipart/mixed; boundary="${boundary}"`);
    const parts = [
      `--${boundary}\r
Content-Type: text/plain; charset="utf-8"\r
Content-Transfer-Encoding: base64\r
\r
${wrapBase6476(bytesToBase64(textEncoder.encode(normText)))}`
    ];
    for (const att of args.attachments) {
      rejectHeaderInjection(att.name, "attachment.name");
      rejectHeaderInjection(att.mimeType, "attachment.mimeType");
      const safeName = encodeRfc2047IfNeeded(att.name).replace(/"/g, "");
      parts.push(
        `--${boundary}\r
Content-Type: ${att.mimeType}; name="${safeName}"\r
Content-Disposition: attachment; filename="${safeName}"\r
Content-Transfer-Encoding: base64\r
\r
${wrapBase6476(bytesToBase64(att.bytes))}`
      );
    }
    rawStr = `${headers.join("\r\n")}\r
\r
${parts.join("")}--${boundary}--\r
`;
  } else {
    headers.push('Content-Type: text/plain; charset="utf-8"');
    headers.push("Content-Transfer-Encoding: base64");
    rawStr = `${headers.join("\r\n")}\r
\r
${wrapBase6476(bytesToBase64(textEncoder.encode(normText)))}`;
  }
  return { raw: textEncoder.encode(rawStr), messageId, envelopeFrom, envelopeTo };
}

// ../shared/dav-mail/mail.ts
function rejectImapControl(value, field) {
  if (!value.trim() || hasControlChar(value)) {
    throw new ModuleError("INVALID_INPUT", `Invalid "${field}" value.`);
  }
}
function encodeMessageId(mailbox, uid) {
  return base64UrlEncode(textEncoder.encode(JSON.stringify([mailbox, uid])));
}
function decodeMessageId(id) {
  const t = id.trim();
  if (!t) throw new ModuleError("INVALID_INPUT", "Invalid messageId.");
  if (t.includes(":")) {
    const idx = t.lastIndexOf(":");
    const mb = t.slice(0, idx);
    const uid = Number(t.slice(idx + 1));
    if (mb && Number.isInteger(uid) && uid > 0) {
      rejectImapControl(mb, "mailbox");
      return [mb, uid];
    }
  }
  let parsed;
  try {
    parsed = JSON.parse(strictUtf8Decoder.decode(base64UrlDecode(t)));
  } catch {
    throw new ModuleError("INVALID_INPUT", "Invalid messageId.");
  }
  if (!Array.isArray(parsed) || parsed.length !== 2 || typeof parsed[0] !== "string" || typeof parsed[1] !== "number" || !Number.isInteger(parsed[1]) || parsed[1] <= 0) {
    throw new ModuleError("INVALID_INPUT", "Invalid messageId.");
  }
  rejectImapControl(parsed[0], "mailbox");
  return [parsed[0], parsed[1]];
}
function encodeSearchCursor(beforeUid) {
  return base64UrlEncode(textEncoder.encode(JSON.stringify({ beforeUid })));
}
function decodeSearchCursor(cursor) {
  try {
    const obj = JSON.parse(strictUtf8Decoder.decode(base64UrlDecode(cursor.trim())));
    if (typeof obj?.beforeUid === "number" && Number.isInteger(obj.beforeUid) && obj.beforeUid > 0) {
      return obj.beforeUid;
    }
  } catch {
  }
  throw new ModuleError("INVALID_INPUT", "Invalid search cursor.");
}
function imapQuote(s) {
  return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}
function concatBytes(a, b) {
  if (a.byteLength === 0) return b;
  if (b.byteLength === 0) return a;
  const out = new Uint8Array(a.byteLength + b.byteLength);
  out.set(a, 0);
  out.set(b, a.byteLength);
  return out;
}
function findCrlf(buf) {
  for (let i = 0; i + 1 < buf.byteLength; i++) {
    if (buf[i] === 13 && buf[i + 1] === 10) return i;
  }
  return -1;
}
function findBytes(haystack, needle) {
  outer: for (let i = 0; i <= haystack.byteLength - needle.byteLength; i++) {
    for (let j = 0; j < needle.byteLength; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}
var ImapClient = class {
  sock;
  reader;
  writer;
  buf = new Uint8Array(0);
  tagSeq = 0;
  eof = false;
  constructor(sock) {
    this.sock = sock;
    this.reader = sock.readable.getReader();
    this.writer = sock.writable.getWriter();
  }
  nextTag() {
    return `A${++this.tagSeq}`;
  }
  async ensureBytes(minLen) {
    while (this.buf.byteLength < minLen && !this.eof) {
      const step = await this.reader.read();
      if (step.done) {
        this.eof = true;
        break;
      }
      if (step.value && step.value.byteLength > 0) {
        this.buf = concatBytes(this.buf, step.value);
      }
    }
    return this.buf.byteLength >= minLen;
  }
  async readLineRaw() {
    for (; ; ) {
      const idx = findCrlf(this.buf);
      if (idx !== -1) {
        const line = textDecoder.decode(this.buf.subarray(0, idx));
        this.buf = this.buf.subarray(idx + 2);
        return line;
      }
      if (this.eof) {
        if (this.buf.byteLength === 0) return null;
        const tail = textDecoder.decode(this.buf);
        this.buf = new Uint8Array(0);
        return tail;
      }
      const step = await this.reader.read();
      if (step.done) {
        this.eof = true;
      } else if (step.value && step.value.byteLength > 0) {
        this.buf = concatBytes(this.buf, step.value);
      }
    }
  }
  async readExactOrRedacted(n, activeTag) {
    const redactedToken = textEncoder.encode("[redacted]");
    const tagNeedle = activeTag ? textEncoder.encode(`\r
${activeTag} `) : null;
    while (this.buf.byteLength < n && !this.eof) {
      if (tagNeedle && findBytes(this.buf, redactedToken) !== -1 && findBytes(this.buf, tagNeedle) !== -1) {
        break;
      }
      const step = await this.reader.read();
      if (step.done) {
        this.eof = true;
        break;
      }
      if (step.value && step.value.byteLength > 0) {
        this.buf = concatBytes(this.buf, step.value);
      }
    }
    if (tagNeedle) {
      const checkLen = Math.min(this.buf.byteLength, n + 64);
      const preview = this.buf.subarray(0, checkLen);
      const redIdx = findBytes(preview, redactedToken);
      const tagPos = findBytes(preview, tagNeedle);
      if (redIdx !== -1 && tagPos !== -1 && tagPos < n) {
        let end = tagPos;
        if (end >= 1 && this.buf[end - 1] === 41) end -= 1;
        const slice2 = new Uint8Array(this.buf.subarray(0, end));
        this.buf = this.buf.subarray(tagPos + 2);
        return { bytes: slice2, consumedCloser: true };
      }
    }
    if (this.buf.byteLength < n) {
      throw new ModuleError("UNAVAILABLE", "IMAP connection closed mid-literal.");
    }
    const slice = new Uint8Array(this.buf.subarray(0, n));
    this.buf = this.buf.subarray(n);
    return { bytes: slice, consumedCloser: false };
  }
  async readImapLogicalLine(activeTag) {
    const first = await this.readLineRaw();
    if (first === null) return null;
    let combined = first;
    const literals = [];
    for (; ; ) {
      const m2 = /\{(\d+)\}$/.exec(combined);
      if (!m2) break;
      const len = Number(m2[1]);
      if (!Number.isSafeInteger(len) || len < 0 || len > 32 * 1024 * 1024) break;
      const lit = await this.readExactOrRedacted(len, activeTag);
      literals.push(lit.bytes);
      if (lit.consumedCloser) {
        combined = `${combined}
)`;
        break;
      }
      const cont = await this.readLineRaw();
      if (cont === null) break;
      combined = `${combined}
${cont}`;
    }
    return { line: combined, literals };
  }
  async command(cmd) {
    const tag = this.nextTag();
    await this.sock.opened;
    await this.writer.write(textEncoder.encode(`${tag} ${cmd}\r
`));
    const untagged = [];
    for (; ; ) {
      const item = await this.readImapLogicalLine(tag);
      if (item === null) throw new ModuleError("UNAVAILABLE", "IMAP server closed connection.");
      if (item.line.startsWith(`${tag} `)) {
        const rest = item.line.slice(tag.length + 1).trim();
        const status = rest.split(/\s+/, 1)[0]?.toUpperCase();
        if (status === "OK") return { okLine: item.line, untagged };
        if (status === "NO") {
          if (/NONEXISTENT|TRYCREATE|doesn't exist|not found/i.test(rest)) {
            throw new ModuleError("NOT_FOUND", "IMAP mailbox or message not found.");
          }
          throw new ModuleError("UNAVAILABLE", "IMAP command rejected by server.");
        }
        throw new ModuleError("UNAVAILABLE", "IMAP protocol error.");
      }
      untagged.push(item);
    }
  }
  async append(mailbox, flags, payload) {
    const tag = this.nextTag();
    await this.sock.opened;
    const flagStr = flags.length > 0 ? ` (${flags.join(" ")})` : "";
    await this.writer.write(
      textEncoder.encode(`${tag} APPEND ${imapQuote(mailbox)}${flagStr} {${payload.byteLength}}\r
`)
    );
    for (; ; ) {
      const line = await this.readLineRaw();
      if (line === null) throw new ModuleError("UNAVAILABLE", "IMAP connection closed during APPEND.");
      if (line.startsWith("+")) break;
      if (line.startsWith(`${tag} `)) {
        throw new ModuleError("NOT_FOUND", "IMAP APPEND rejected before literal.");
      }
    }
    await this.writer.write(payload);
    await this.writer.write(textEncoder.encode("\r\n"));
    for (; ; ) {
      const item = await this.readImapLogicalLine();
      if (item === null) throw new ModuleError("UNAVAILABLE", "IMAP connection closed after APPEND.");
      if (item.line.startsWith(`${tag} `)) {
        const rest = item.line.slice(tag.length + 1).trim();
        if (!rest.toUpperCase().startsWith("OK")) {
          throw new ModuleError("UNAVAILABLE", "IMAP APPEND failed.");
        }
        const m2 = /\[APPENDUID\s+\d+\s+(\d+)\]/i.exec(rest);
        return { okLine: item.line, uid: m2 ? Number(m2[1]) : null };
      }
    }
  }
  async logoutAndClose() {
    try {
      await this.command("LOGOUT");
    } catch {
    } finally {
      try {
        this.reader.releaseLock();
      } catch {
      }
      try {
        this.writer.releaseLock();
      } catch {
      }
      await this.sock.close().catch(() => {
      });
    }
  }
};
var SmtpClient = class {
  sock;
  reader;
  writer;
  buf = new Uint8Array(0);
  eof = false;
  constructor(sock) {
    this.sock = sock;
    this.reader = sock.readable.getReader();
    this.writer = sock.writable.getWriter();
  }
  async readLine() {
    for (; ; ) {
      const idx = findCrlf(this.buf);
      if (idx !== -1) {
        const line = textDecoder.decode(this.buf.subarray(0, idx));
        this.buf = this.buf.subarray(idx + 2);
        return line;
      }
      if (this.eof) return null;
      const step = await this.reader.read();
      if (step.done) this.eof = true;
      else if (step.value && step.value.byteLength > 0) this.buf = concatBytes(this.buf, step.value);
    }
  }
  async readReply(skipLeading220 = false) {
    for (; ; ) {
      const lines = [];
      let code = 0;
      for (; ; ) {
        const line = await this.readLine();
        if (line === null) throw new ModuleError("UNAVAILABLE", "SMTP server closed connection.");
        lines.push(line);
        const m2 = /^(\d{3})([ -])/.exec(line);
        if (m2) {
          code = Number(m2[1]);
          if (m2[2] === " ") break;
        } else if (/^\d{3}$/.test(line)) {
          code = Number(line);
          break;
        }
      }
      if (skipLeading220 && code === 220) continue;
      return { code, lines };
    }
  }
  async cmd(line, opts = {}) {
    await this.sock.opened;
    await this.writer.write(textEncoder.encode(`${line}\r
`));
    const reply = await this.readReply(opts.skip220 === true);
    if (opts.expectCode !== void 0 && reply.code !== opts.expectCode) {
      throw new ModuleError("UNAVAILABLE", `SMTP command rejected (code ${reply.code}).`);
    }
    if (reply.code >= 400) {
      throw new ModuleError("UNAVAILABLE", `SMTP command failed (code ${reply.code}).`);
    }
    return reply.code;
  }
  async sendData(raw) {
    await this.cmd("DATA", { expectCode: 354 });
    const rawStr = textDecoder.decode(raw).replace(/\r\n|\r|\n/g, "\r\n");
    const dotStuffed = rawStr.replace(/(^|\r\n)\./g, "$1..");
    const payload = dotStuffed.endsWith("\r\n") ? `${dotStuffed}.\r
` : `${dotStuffed}\r
.\r
`;
    await this.writer.write(textEncoder.encode(payload));
    const reply = await this.readReply(false);
    if (reply.code < 200 || reply.code >= 300) {
      throw new ModuleError("UNAVAILABLE", `SMTP DATA rejected (code ${reply.code}).`);
    }
  }
  async quitAndClose() {
    try {
      await this.cmd("QUIT");
    } catch {
    } finally {
      try {
        this.reader.releaseLock();
      } catch {
      }
      try {
        this.writer.releaseLock();
      } catch {
      }
      await this.sock.close().catch(() => {
      });
    }
  }
};
function resolveSpecialUse(flagsRaw, name) {
  const lower = flagsRaw.toLowerCase();
  if (lower.includes("\\sent")) return "sent";
  if (lower.includes("\\drafts")) return "drafts";
  if (lower.includes("\\archive") || lower.includes("\\all")) return "archive";
  if (lower.includes("\\trash")) return "trash";
  if (lower.includes("\\junk")) return "junk";
  const n = name.trim().toLowerCase();
  if (n === "inbox") return "inbox";
  if (n === "sent" || n === "sent messages" || n === "sent items") return "sent";
  if (n === "drafts") return "drafts";
  if (n === "archive" || n === "archived") return "archive";
  if (n === "trash" || n === "deleted messages" || n === "deleted items") return "trash";
  if (n === "junk" || n === "spam") return "junk";
  return null;
}
function parseListResponses(untagged) {
  const out = [];
  for (const item of untagged) {
    const m2 = /^\*\s+LIST\s+\(([^)]*)\)\s+(?:"([^"]*)"|NIL)\s+(.+)$/i.exec(item.line);
    if (!m2) continue;
    const flags = m2[1];
    if (/\\noselect\b/i.test(flags)) continue;
    let rawName = m2[3].trim();
    if (rawName.startsWith("{") && item.literals.length > 0) {
      rawName = textDecoder.decode(item.literals[0]);
    } else if (rawName.startsWith('"') && rawName.endsWith('"') && rawName.length >= 2) {
      rawName = rawName.slice(1, -1).replace(/\\(["\\])/g, "$1");
    }
    if (!rawName) continue;
    out.push({
      id: rawName.slice(0, 512),
      name: rawName.slice(0, 200),
      specialUse: resolveSpecialUse(flags, rawName)
    });
  }
  return out;
}
function parseSearchUids(untagged) {
  const uids = [];
  for (const item of untagged) {
    if (!/^\*\s+SEARCH(?:\s|$)/i.test(item.line)) continue;
    const rest = item.line.replace(/^\*\s+SEARCH\s*/i, "").trim();
    if (!rest) continue;
    for (const tok of rest.split(/\s+/)) {
      const n = Number(tok);
      if (Number.isInteger(n) && n > 0) uids.push(n);
    }
  }
  return uids;
}
function formatImapDate(iso) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) throw new ModuleError("INVALID_INPUT", "Invalid date filter.");
  const d = new Date(ms);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${d.getUTCDate()}-${months[d.getUTCMonth()]}-${d.getUTCFullYear()}`;
}
function parseFetchUid(line) {
  const m2 = /\bUID\s+(\d+)\b/i.exec(line);
  return m2 ? Number(m2[1]) : null;
}
function parseFetchFlags(line) {
  const m2 = /\bFLAGS\s+\(([^)]*)\)/i.exec(line);
  const raw = m2 ? m2[1].toLowerCase() : "";
  return {
    seen: raw.includes("\\seen"),
    flagged: raw.includes("\\flagged")
  };
}
function extractLargestLiteral(item) {
  let best = new Uint8Array(0);
  for (const lit of item.literals) {
    if (lit.byteLength > best.byteLength) best = lit;
  }
  return best;
}
function hasAttachmentsFromBodyStructure(line) {
  return /"ATTACHMENT"/i.test(line);
}
function openImap(cfg, ctx) {
  return new ImapClient(
    ctx.connect({ hostname: cfg.imapHost, port: 993 }, { login: { user: "username", password: "password" } })
  );
}
function openSmtp(cfg, ctx) {
  return new SmtpClient(
    ctx.connect({ hostname: cfg.smtpHost, port: 587 }, { login: { user: "username", password: "password" } })
  );
}
async function listMailboxesOnClient(c) {
  const res = await c.command('LIST "" "*"');
  return parseListResponses(res.untagged);
}
function findSpecialMailboxName(boxes, role, fallback) {
  const hit = boxes.find((b) => b.specialUse === role);
  return hit ? hit.id : fallback;
}
async function verifyMail(cfg, ctx) {
  const imap = openImap(cfg, ctx);
  try {
    await imap.command("NOOP");
  } finally {
    await imap.logoutAndClose();
  }
  const smtp = ctx.connect(
    { hostname: cfg.smtpHost, port: 587 },
    { login: { user: "username", password: "password" } }
  );
  await smtp.opened;
  await smtp.closed;
}
async function mailMailboxes(cfg, ctx) {
  const c = openImap(cfg, ctx);
  try {
    const mailboxes = await listMailboxesOnClient(c);
    return { mailboxes };
  } finally {
    await c.logoutAndClose();
  }
}
async function mailSearch(cfg, input, ctx) {
  const mailbox = (input.mailboxId ?? "INBOX").trim() || "INBOX";
  rejectImapControl(mailbox, "mailboxId");
  const limit = Math.min(100, Math.max(1, input.limit ?? 25));
  const beforeUid = input.cursor ? decodeSearchCursor(input.cursor) : void 0;
  const terms = [];
  if (input.from) {
    rejectImapControl(input.from, "from");
    terms.push(`FROM ${imapQuote(input.from.trim())}`);
  }
  if (input.to) {
    rejectImapControl(input.to, "to");
    terms.push(`TO ${imapQuote(input.to.trim())}`);
  }
  if (input.subject) {
    rejectImapControl(input.subject, "subject");
    terms.push(`SUBJECT ${imapQuote(input.subject.trim())}`);
  }
  if (input.text) {
    rejectImapControl(input.text, "text");
    terms.push(`TEXT ${imapQuote(input.text.trim())}`);
  }
  if (input.since) terms.push(`SINCE ${formatImapDate(input.since)}`);
  if (input.before) terms.push(`BEFORE ${formatImapDate(input.before)}`);
  if (input.unseen === true) terms.push("UNSEEN");
  else if (input.unseen === false) terms.push("SEEN");
  if (input.flagged === true) terms.push("FLAGGED");
  else if (input.flagged === false) terms.push("UNFLAGGED");
  if (terms.length === 0) terms.push("ALL");
  const c = openImap(cfg, ctx);
  try {
    await c.command(`EXAMINE ${imapQuote(mailbox)}`);
    const srch = await c.command(`UID SEARCH ${terms.join(" ")}`);
    let uids = parseSearchUids(srch.untagged).sort((a, b) => b - a);
    if (beforeUid !== void 0) uids = uids.filter((u) => u < beforeUid);
    const truncated = uids.length > limit;
    const pageUids = uids.slice(0, limit);
    if (pageUids.length === 0) return { messages: [], cursor: null, truncated: false };
    const fetched = await c.command(
      `UID FETCH ${pageUids.join(",")} (UID FLAGS BODYSTRUCTURE BODY.PEEK[HEADER.FIELDS (FROM TO SUBJECT DATE MESSAGE-ID)])`
    );
    const byUid = /* @__PURE__ */ new Map();
    for (const item of fetched.untagged) {
      if (!/^\*\s+\d+\s+FETCH\b/i.test(item.line)) continue;
      const uid = parseFetchUid(item.line);
      if (uid === null) continue;
      const flags = parseFetchFlags(item.line);
      const rawHdrs = extractLargestLiteral(item);
      const parsed = parseMimeMessage(rawHdrs);
      byUid.set(uid, {
        id: encodeMessageId(mailbox, uid),
        mailboxId: mailbox,
        threadId: parsed.messageId ? parsed.messageId.slice(0, 512) : null,
        subject: parsed.subject,
        from: parsed.from,
        to: parsed.to,
        date: parsed.date,
        seen: flags.seen,
        flagged: flags.flagged,
        hasAttachments: hasAttachmentsFromBodyStructure(item.line)
      });
    }
    const messages = [];
    for (const uid of pageUids) {
      const m2 = byUid.get(uid);
      if (m2) messages.push(m2);
    }
    const lastUid = pageUids[pageUids.length - 1];
    return {
      messages,
      cursor: truncated ? encodeSearchCursor(lastUid) : null,
      truncated
    };
  } finally {
    await c.logoutAndClose();
  }
}
async function mailRead(cfg, input, ctx) {
  const [mailbox, uid] = decodeMessageId(input.messageId);
  const maxChars = Math.min(24e3, Math.max(200, input.maxChars ?? 8e3));
  const c = openImap(cfg, ctx);
  try {
    await c.command(`EXAMINE ${imapQuote(mailbox)}`);
    const res = await c.command(`UID FETCH ${uid} (UID FLAGS BODY.PEEK[])`);
    const fetchItem = res.untagged.find((u) => /^\*\s+\d+\s+FETCH\b/i.test(u.line) && u.literals.length > 0);
    if (!fetchItem) throw new ModuleError("NOT_FOUND", "Message not found.");
    const flags = parseFetchFlags(fetchItem.line);
    const rawMsg = extractLargestLiteral(fetchItem);
    const parsed = parseMimeMessage(rawMsg);
    const clipped = clipText(parsed.text, maxChars);
    return {
      id: encodeMessageId(mailbox, uid),
      mailboxId: mailbox,
      threadId: parsed.messageId ? parsed.messageId.slice(0, 512) : null,
      subject: parsed.subject,
      from: parsed.from,
      to: parsed.to,
      ...parsed.cc.length > 0 ? { cc: parsed.cc } : {},
      date: parsed.date,
      seen: flags.seen,
      flagged: flags.flagged,
      text: clipped.text,
      truncated: clipped.truncated,
      attachments: parsed.attachments.map((a) => ({
        id: a.id,
        name: a.name,
        type: a.type,
        size: a.size
      }))
    };
  } finally {
    await c.logoutAndClose();
  }
}
async function mailAttachment(cfg, input, ctx) {
  const [mailbox, uid] = decodeMessageId(input.messageId);
  const c = openImap(cfg, ctx);
  try {
    await c.command(`EXAMINE ${imapQuote(mailbox)}`);
    const res = await c.command(`UID FETCH ${uid} (UID BODY.PEEK[])`);
    const fetchItem = res.untagged.find((u) => /^\*\s+\d+\s+FETCH\b/i.test(u.line) && u.literals.length > 0);
    if (!fetchItem) throw new ModuleError("NOT_FOUND", "Message not found.");
    const parsed = parseMimeMessage(extractLargestLiteral(fetchItem));
    const att = parsed.attachments.find((a) => a.id === input.attachmentId) ?? parsed.attachments.find((a) => a.name.toLowerCase() === input.attachmentId.toLowerCase());
    if (!att) throw new ModuleError("NOT_FOUND", "Attachment not found.");
    return {
      id: att.id,
      file: {
        name: att.name,
        type: att.type,
        bytes: att.bytes
      }
    };
  } finally {
    await c.logoutAndClose();
  }
}
async function mailDraft(cfg, input, ctx) {
  const fromAddress = cfg.fromAddress?.trim() || "draft@localhost.invalid";
  const composed = composeRfc5322Message({
    fromAddress,
    fromName: cfg.fromName,
    to: input.to,
    cc: input.cc,
    bcc: input.bcc,
    subject: input.subject,
    text: input.text,
    inReplyTo: input.inReplyTo,
    keepBcc: true,
    callId: ctx.call.id
  });
  const c = openImap(cfg, ctx);
  try {
    const boxes = await listMailboxesOnClient(c);
    const draftsBox = findSpecialMailboxName(boxes, "drafts", "Drafts");
    const appended = await c.append(draftsBox, ["\\Draft", "\\Seen"], composed.raw);
    const draftId = appended.uid ? encodeMessageId(draftsBox, appended.uid) : `${draftsBox}:${ctx.call.id}`;
    return { draftId };
  } finally {
    await c.logoutAndClose();
  }
}
async function mailMove(cfg, input, ctx) {
  const [mailbox, uid] = decodeMessageId(input.messageId);
  const target = input.targetMailboxId.trim();
  rejectImapControl(target, "targetMailboxId");
  const c = openImap(cfg, ctx);
  try {
    await c.command(`SELECT ${imapQuote(mailbox)}`);
    const res = await c.command(`UID MOVE ${uid} ${imapQuote(target)}`);
    let newUid = uid;
    for (const u of [...res.untagged, { line: res.okLine, literals: [] }]) {
      const m2 = /\[COPYUID\s+\d+\s+\d+\s+(\d+)\]/i.exec(u.line);
      if (m2) {
        newUid = Number(m2[1]);
        break;
      }
    }
    return { messageId: encodeMessageId(target, newUid), mailboxId: target };
  } finally {
    await c.logoutAndClose();
  }
}
async function mailFlag(cfg, input, ctx) {
  const [mailbox, uid] = decodeMessageId(input.messageId);
  const c = openImap(cfg, ctx);
  try {
    await c.command(`SELECT ${imapQuote(mailbox)}`);
    if (typeof input.seen === "boolean") {
      await c.command(`UID STORE ${uid} ${input.seen ? "+FLAGS.SILENT" : "-FLAGS.SILENT"} (\\Seen)`);
    }
    if (typeof input.flagged === "boolean") {
      await c.command(`UID STORE ${uid} ${input.flagged ? "+FLAGS.SILENT" : "-FLAGS.SILENT"} (\\Flagged)`);
    }
    return { updated: true };
  } finally {
    await c.logoutAndClose();
  }
}
async function mailArchive(cfg, input, ctx) {
  const [mailbox, uid] = decodeMessageId(input.messageId);
  const c = openImap(cfg, ctx);
  try {
    const boxes = await listMailboxesOnClient(c);
    const archiveBox = findSpecialMailboxName(boxes, "archive", "Archive");
    if (mailbox.toLowerCase() === archiveBox.toLowerCase()) {
      return { archived: true };
    }
    await c.command(`SELECT ${imapQuote(mailbox)}`);
    await c.command(`UID MOVE ${uid} ${imapQuote(archiveBox)}`);
    return { archived: true };
  } finally {
    await c.logoutAndClose();
  }
}
async function mailSend(cfg, input, ctx) {
  const fromAddress = cfg.fromAddress?.trim();
  if (!fromAddress) {
    throw new ModuleError(
      "INVALID_INPUT",
      "Sender email address (fromAddress) must be configured in module settings before sending mail."
    );
  }
  const composed = composeRfc5322Message({
    fromAddress,
    fromName: cfg.fromName,
    to: input.to,
    cc: input.cc,
    bcc: input.bcc,
    subject: input.subject,
    text: input.text,
    inReplyTo: input.inReplyTo,
    attachments: input.attachments,
    keepBcc: false,
    callId: ctx.call.id
  });
  const smtp = openSmtp(cfg, ctx);
  try {
    await smtp.cmd(`MAIL FROM:<${composed.envelopeFrom}>`, { skip220: true });
    for (const rcpt of composed.envelopeTo) {
      await smtp.cmd(`RCPT TO:<${rcpt}>`);
    }
    await smtp.sendData(composed.raw);
  } finally {
    await smtp.quitAndClose();
  }
  if (cfg.saveSentCopy !== false) {
    try {
      const imap = openImap(cfg, ctx);
      try {
        const boxes = await listMailboxesOnClient(imap);
        const sentBox = findSpecialMailboxName(boxes, "sent", "Sent Messages");
        await imap.append(sentBox, ["\\Seen"], composed.raw);
      } finally {
        await imap.logoutAndClose();
      }
    } catch {
    }
  }
  return { sent: true, messageId: composed.messageId };
}
var MAX_WATCHED_MAILBOXES = 10;
var MAX_WATCH_NOTIFICATIONS = 50;
function parseWatchedMailboxes(raw) {
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  const text = typeof raw === "string" ? raw : "";
  for (const part of text.split(/[,\n]/)) {
    let name = part.trim();
    if (!name || name.length > 200 || /[\u0000-\u001f\u007f]/.test(name)) continue;
    if (name.toUpperCase() === "INBOX") name = "INBOX";
    if (seen.has(name)) continue;
    seen.add(name);
    out.push(name);
    if (out.length >= MAX_WATCHED_MAILBOXES) break;
  }
  return out.length > 0 ? out : ["INBOX"];
}
async function mailWatch(cfg, ctx, opts = {}) {
  const prevState = await ctx.state.get() ?? {};
  const mailboxes = parseWatchedMailboxes(opts.mailboxes ?? "INBOX");
  const skipBulk = opts.skipBulk !== false;
  const prevBoxes = prevState.mailBoxes && typeof prevState.mailBoxes === "object" ? prevState.mailBoxes : {};
  const readBox = (name) => {
    if (name === "INBOX")
      return {
        uid: typeof prevState.mailLastUid === "number" ? prevState.mailLastUid : 0,
        uv: typeof prevState.mailUidValidity === "number" ? prevState.mailUidValidity : null
      };
    const b = Object.hasOwn(prevBoxes, name) ? prevBoxes[name] : void 0;
    return { uid: typeof b?.uid === "number" ? b.uid : 0, uv: typeof b?.uv === "number" ? b.uv : null };
  };
  const next = /* @__PURE__ */ new Map();
  let notified = 0;
  const c = openImap(cfg, ctx);
  try {
    for (const mailbox of mailboxes) {
      const prev = readBox(mailbox);
      let lastUid = prev.uid;
      let ex;
      try {
        ex = await c.command(`EXAMINE ${imapQuote(mailbox)}`);
      } catch (err) {
        if (mailbox === "INBOX") throw err;
        if (prev.uid > 0) next.set(mailbox, prev);
        continue;
      }
      let uidValidity = null;
      for (const u of ex.untagged) {
        const m2 = /\[UIDVALIDITY\s+(\d+)\]/i.exec(u.line);
        if (m2) {
          uidValidity = Number(m2[1]);
          break;
        }
      }
      const srch = await c.command("UID SEARCH ALL");
      const uids = parseSearchUids(srch.untagged).sort((a, b) => a - b);
      const maxUid = uids.length > 0 ? uids[uids.length - 1] : 0;
      if (lastUid === 0 || prev.uv !== null && uidValidity !== null && prev.uv !== uidValidity) {
        next.set(mailbox, { uid: maxUid, uv: uidValidity ?? prev.uv });
        continue;
      }
      const room = MAX_WATCH_NOTIFICATIONS - notified;
      const newUids = uids.filter((u) => u > lastUid).slice(0, Math.max(0, room));
      if (newUids.length > 0) {
        const bulkByUid = /* @__PURE__ */ new Map();
        if (skipBulk) {
          const hdrRes = await c.command(
            `UID FETCH ${newUids.join(",")} (UID BODY.PEEK[HEADER.FIELDS (LIST-ID PRECEDENCE AUTO-SUBMITTED)])`
          );
          for (const item of hdrRes.untagged) {
            if (!/^\*\s+\d+\s+FETCH\b/i.test(item.line)) continue;
            const uid = parseFetchUid(item.line);
            if (uid === null) continue;
            const hdrs = parseHeaderBlock(textDecoder.decode(extractLargestLiteral(item)));
            bulkByUid.set(uid, isBulkHeaderMap(hdrs));
          }
        }
        for (const uid of newUids) {
          if (!bulkByUid.get(uid)) {
            await ctx.notify(encodeMessageId(mailbox, uid), { kind: "mail@1" });
            notified += 1;
          }
          if (uid > lastUid) lastUid = uid;
        }
      }
      next.set(mailbox, { uid: lastUid, uv: uidValidity ?? prev.uv });
    }
    const inbox = next.get("INBOX");
    const { mailLastUid: _u, mailUidValidity: _v, mailBoxes: _b, ...rest } = prevState;
    const others = {};
    for (const [name, st] of next) if (name !== "INBOX") others[name] = { uid: st.uid, uv: st.uv };
    await ctx.state.set({
      ...rest,
      ...inbox ? { mailLastUid: inbox.uid, ...inbox.uv ? { mailUidValidity: inbox.uv } : {} } : {},
      ...Object.keys(others).length > 0 ? { mailBoxes: others } : {}
    });
  } finally {
    await c.logoutAndClose();
  }
}

// module.ts
var ICLOUD_CALDAV_CFG = {
  baseUrl: new URL("https://caldav.icloud.com/"),
  allowIcloudSubdomains: true,
  serviceLabel: "iCloud Calendar"
};
var ICLOUD_CARDDAV_CFG = {
  baseUrl: new URL("https://contacts.icloud.com/"),
  allowIcloudSubdomains: true,
  serviceLabel: "iCloud Contacts"
};
var m = defineModule({
  id: "icloud",
  version: "1.2.0",
  api: 1,
  name: "Apple iCloud",
  summary: "Unified Apple iCloud Calendar, Contacts, and Mail using one app-specific password.",
  license: "Apache-2.0",
  repository: "https://github.com/auersperg/memore-connectors",
  scopeKinds: ["person"],
  provides: {
    "calendar@1": {
      ops: ["calendars", "events", "event", "create", "update", "delete"],
      features: ["recurrence_edit", "alarms", "attendees_read", "availability", "time_zones"]
    },
    "contacts@1": {
      ops: [
        "books",
        "search",
        "get",
        "groups_list",
        "groups_members",
        "create",
        "update",
        "batch_update",
        "groups_create",
        "groups_rename",
        "groups_delete",
        "groups_add_members",
        "groups_remove_members",
        "delete",
        "restore"
      ],
      features: ["photos", "etag", "phone_normalization", "raw_vcard3"]
    },
    "mail@1": {
      ops: ["mailboxes", "search", "read", "attachment", "draft", "move", "flag", "archive", "send"],
      features: ["attachments_send", "threading"]
    }
  },
  settings: {
    type: "object",
    properties: {
      fromAddress: {
        type: "string",
        format: "email",
        title: "iCloud email address (for sending mail)"
      },
      fromName: {
        type: "string",
        maxLength: 120,
        title: "Sender display name (optional)"
      },
      saveSentCopy: {
        type: "boolean",
        default: true,
        title: "Save sent copy to Sent Messages"
      },
      calendar: { type: "boolean", default: true, title: "Use iCloud Calendar" },
      contacts: { type: "boolean", default: true, title: "Use iCloud Contacts" },
      mail: { type: "boolean", default: true, title: "Use iCloud Mail" }
    },
    additionalProperties: false
  },
  secrets: {
    username: {
      label: "Apple ID email",
      kind: "text",
      use: [
        { host: "*.icloud.com", in: "header", name: "authorization" },
        { host: "imap.mail.me.com", in: "socket" },
        { host: "smtp.mail.me.com", in: "socket" }
      ]
    },
    password: {
      label: "App-specific password",
      kind: "password",
      use: [
        { host: "*.icloud.com", in: "header", name: "authorization" },
        { host: "imap.mail.me.com", in: "socket" },
        { host: "smtp.mail.me.com", in: "socket" }
      ]
    }
  },
  egress: [
    { host: "*.icloud.com", reads: ["PROPFIND /*", "REPORT /*"] },
    { host: "imap.mail.me.com", ports: [993] },
    { host: "smtp.mail.me.com", ports: [587] }
  ],
  jobs: {
    watch: {
      every: 3,
      optional: true,
      timely: true,
      label: { en: "Watch for new mail", ru: "\u0421\u043B\u0435\u0434\u0438\u0442\u044C \u0437\u0430 \u043D\u043E\u0432\u043E\u0439 \u043F\u043E\u0447\u0442\u043E\u0439", de: "Neue E-Mails beobachten" },
      help: {
        en: "Checks the chosen mailboxes and notifies you about new messages. Only message references are passed on, never content.",
        ru: "\u041F\u0440\u043E\u0432\u0435\u0440\u044F\u0435\u0442 \u0432\u044B\u0431\u0440\u0430\u043D\u043D\u044B\u0435 \u043F\u0430\u043F\u043A\u0438 \u0438 \u0441\u043E\u043E\u0431\u0449\u0430\u0435\u0442 \u043E \u043D\u043E\u0432\u044B\u0445 \u043F\u0438\u0441\u044C\u043C\u0430\u0445. \u041F\u0435\u0440\u0435\u0434\u0430\u044E\u0442\u0441\u044F \u0442\u043E\u043B\u044C\u043A\u043E \u0441\u0441\u044B\u043B\u043A\u0438 \u043D\u0430 \u043F\u0438\u0441\u044C\u043C\u0430, \u043D\u0435 \u0438\u0445 \u0441\u043E\u0434\u0435\u0440\u0436\u0438\u043C\u043E\u0435.",
        de: "Pr\xFCft die gew\xE4hlten Postf\xE4cher und meldet neue Nachrichten. Weitergegeben werden nur Verweise, nie Inhalte."
      },
      edit: { min: 3, max: 1440 },
      fields: {
        mailboxes: {
          type: "text",
          default: "INBOX",
          maxLength: 400,
          placeholder: "INBOX, Work",
          label: { en: "Mailboxes to watch", ru: "\u041F\u0430\u043F\u043A\u0438 \u0434\u043B\u044F \u043D\u0430\u0431\u043B\u044E\u0434\u0435\u043D\u0438\u044F", de: "Zu beobachtende Postf\xE4cher" },
          help: {
            en: "Mailbox names separated by commas, up to 10. Names that do not exist are skipped.",
            ru: "\u041D\u0430\u0437\u0432\u0430\u043D\u0438\u044F \u043F\u0430\u043F\u043E\u043A \u0447\u0435\u0440\u0435\u0437 \u0437\u0430\u043F\u044F\u0442\u0443\u044E, \u043D\u0435 \u0431\u043E\u043B\u044C\u0448\u0435 10. \u041D\u0435\u0441\u0443\u0449\u0435\u0441\u0442\u0432\u0443\u044E\u0449\u0438\u0435 \u043F\u0430\u043F\u043A\u0438 \u043F\u0440\u043E\u043F\u0443\u0441\u043A\u0430\u044E\u0442\u0441\u044F.",
            de: "Postfachnamen durch Kommas getrennt, h\xF6chstens 10. Nicht vorhandene werden \xFCbersprungen."
          }
        },
        skipBulk: {
          type: "toggle",
          default: true,
          label: {
            en: "Skip bulk and mailing-list mail",
            ru: "\u041F\u0440\u043E\u043F\u0443\u0441\u043A\u0430\u0442\u044C \u0440\u0430\u0441\u0441\u044B\u043B\u043A\u0438 \u0438 \u043C\u0430\u0441\u0441\u043E\u0432\u044B\u0435 \u043F\u0438\u0441\u044C\u043C\u0430",
            de: "Massen- und Listen-Mails \xFCberspringen"
          },
          help: {
            en: "Newsletters, mailing lists and automatic messages do not trigger a notification.",
            ru: "\u0420\u0430\u0441\u0441\u044B\u043B\u043A\u0438, \u0441\u043F\u0438\u0441\u043A\u0438 \u0438 \u0430\u0432\u0442\u043E\u043C\u0430\u0442\u0438\u0447\u0435\u0441\u043A\u0438\u0435 \u043F\u0438\u0441\u044C\u043C\u0430 \u043D\u0435 \u0432\u044B\u0437\u044B\u0432\u0430\u044E\u0442 \u0443\u0432\u0435\u0434\u043E\u043C\u043B\u0435\u043D\u0438\u0439.",
            de: "Newsletter, Mailinglisten und automatische Nachrichten l\xF6sen keine Benachrichtigung aus."
          }
        }
      }
    }
  },
  hooks: ["verify"],
  form: {
    "auth": {
      "method": "credentials"
    },
    "groups": {
      "account": {
        "label": {
          "en": "Apple account",
          "ru": "\u0410\u043A\u043A\u0430\u0443\u043D\u0442 Apple",
          "de": "Apple-Account"
        }
      },
      "services": {
        "label": {
          "en": "Services",
          "ru": "\u0421\u0435\u0440\u0432\u0438\u0441\u044B",
          "de": "Dienste"
        }
      },
      "sending": {
        "label": {
          "en": "Sending mail",
          "ru": "\u041E\u0442\u043F\u0440\u0430\u0432\u043A\u0430 \u043F\u043E\u0447\u0442\u044B",
          "de": "E-Mail-Versand"
        }
      }
    },
    "fields": {
      "username": {
        "type": "email",
        "label": {
          "en": "Apple ID email",
          "ru": "\u041F\u043E\u0447\u0442\u0430 Apple ID",
          "de": "Apple-ID (E-Mail)"
        },
        "placeholder": "name@icloud.com",
        "help": {
          "en": "The email address you sign in to Apple with.",
          "ru": "\u0410\u0434\u0440\u0435\u0441, \u0441 \u043A\u043E\u0442\u043E\u0440\u044B\u043C \u0432\u044B \u0432\u0445\u043E\u0434\u0438\u0442\u0435 \u0432 Apple.",
          "de": "Die E-Mail-Adresse, mit der Sie sich bei Apple anmelden."
        },
        "group": "account"
      },
      "password": {
        "type": "password",
        "label": {
          "en": "App-specific password",
          "ru": "\u041F\u0430\u0440\u043E\u043B\u044C \u043F\u0440\u0438\u043B\u043E\u0436\u0435\u043D\u0438\u044F",
          "de": "App-spezifisches Passwort"
        },
        "placeholder": "xxxx-xxxx-xxxx-xxxx",
        "help": {
          "en": "Not your Apple ID password. Create one under Sign-In and Security \u2192 App-Specific Passwords.",
          "ru": "\u041D\u0435 \u043F\u0430\u0440\u043E\u043B\u044C Apple ID. \u0421\u043E\u0437\u0434\u0430\u0439\u0442\u0435 \u0435\u0433\u043E \u0432 \u0440\u0430\u0437\u0434\u0435\u043B\u0435 \xAB\u0412\u0445\u043E\u0434 \u0438 \u0431\u0435\u0437\u043E\u043F\u0430\u0441\u043D\u043E\u0441\u0442\u044C\xBB \u2192 \xAB\u041F\u0430\u0440\u043E\u043B\u0438 \u043F\u0440\u0438\u043B\u043E\u0436\u0435\u043D\u0438\u0439\xBB.",
          "de": "Nicht Ihr Apple-ID-Passwort. Erstellen Sie eines unter \u201EAnmeldung und Sicherheit\u201C \u2192 \u201EApp-spezifische Passw\xF6rter\u201C."
        },
        "link": "https://appleid.apple.com/account/manage",
        "group": "account"
      },
      "calendar": {
        "type": "toggle",
        "label": {
          "en": "Calendar",
          "ru": "\u041A\u0430\u043B\u0435\u043D\u0434\u0430\u0440\u044C",
          "de": "Kalender"
        },
        "group": "services"
      },
      "contacts": {
        "type": "toggle",
        "label": {
          "en": "Contacts",
          "ru": "\u041A\u043E\u043D\u0442\u0430\u043A\u0442\u044B",
          "de": "Kontakte"
        },
        "group": "services"
      },
      "mail": {
        "type": "toggle",
        "label": {
          "en": "Mail",
          "ru": "\u041F\u043E\u0447\u0442\u0430",
          "de": "E-Mail"
        },
        "group": "services"
      },
      "fromAddress": {
        "type": "email",
        "label": {
          "en": "Send from",
          "ru": "\u0410\u0434\u0440\u0435\u0441 \u043E\u0442\u043F\u0440\u0430\u0432\u0438\u0442\u0435\u043B\u044F",
          "de": "Absenderadresse"
        },
        "placeholder": "name@icloud.com",
        "help": {
          "en": "An iCloud address or alias of this Apple ID.",
          "ru": "\u0410\u0434\u0440\u0435\u0441 iCloud \u0438\u043B\u0438 \u043F\u0441\u0435\u0432\u0434\u043E\u043D\u0438\u043C \u044D\u0442\u043E\u0433\u043E Apple ID.",
          "de": "Eine iCloud-Adresse oder ein Alias dieser Apple-ID."
        },
        "group": "sending"
      },
      "fromName": {
        "type": "text",
        "label": {
          "en": "Sender name",
          "ru": "\u0418\u043C\u044F \u043E\u0442\u043F\u0440\u0430\u0432\u0438\u0442\u0435\u043B\u044F",
          "de": "Absendername"
        },
        "group": "sending"
      },
      "saveSentCopy": {
        "type": "toggle",
        "label": {
          "en": "Save a copy in Sent Messages",
          "ru": "\u0421\u043E\u0445\u0440\u0430\u043D\u044F\u0442\u044C \u043A\u043E\u043F\u0438\u044E \u0432 \xAB\u041E\u0442\u043F\u0440\u0430\u0432\u043B\u0435\u043D\u043D\u044B\u0445\xBB",
          "de": "Kopie in \u201EGesendet\u201C speichern"
        },
        "group": "sending"
      }
    }
  }
});
function makeMailConfig(settings) {
  return {
    imapHost: "imap.mail.me.com",
    smtpHost: "smtp.mail.me.com",
    fromAddress: settings.fromAddress,
    fromName: settings.fromName,
    saveSentCopy: settings.saveSentCopy
  };
}
var SERVICE_NAME = {
  calendar: "iCloud Calendar",
  contacts: "iCloud Contacts",
  mail: "iCloud Mail"
};
function serviceOn(settings, service) {
  return settings[service] !== false;
}
function requireService(settings, service) {
  if (!serviceOn(settings, service))
    throw new ModuleError("UNSUPPORTED", `${SERVICE_NAME[service]} is switched off for this iCloud instance.`);
}
function guarded(service, ops) {
  const out = {};
  for (const [name, fn] of Object.entries(ops)) {
    out[name] = (input, ctx) => {
      requireService(ctx.instance.settings, service);
      return fn(input, ctx);
    };
  }
  return out;
}
var module_default = m.implement({
  ops: {
    "calendar@1": guarded("calendar", {
      calendars: (_input, ctx) => caldavCalendars(ICLOUD_CALDAV_CFG, ctx),
      events: (input, ctx) => caldavEvents(ICLOUD_CALDAV_CFG, input, ctx),
      event: (input, ctx) => caldavEvent(ICLOUD_CALDAV_CFG, input, ctx),
      create: (input, ctx) => caldavCreate(ICLOUD_CALDAV_CFG, input, ctx),
      update: (input, ctx) => caldavUpdate(ICLOUD_CALDAV_CFG, input, ctx),
      delete: (input, ctx) => caldavDelete(ICLOUD_CALDAV_CFG, input, ctx)
    }),
    "contacts@1": guarded("contacts", {
      books: (_input, ctx) => carddavBooks(ICLOUD_CARDDAV_CFG, ctx),
      search: (input, ctx) => carddavSearch(ICLOUD_CARDDAV_CFG, input, ctx),
      get: (input, ctx) => carddavGet(ICLOUD_CARDDAV_CFG, input, ctx),
      groups_list: (input, ctx) => carddavGroupsList(ICLOUD_CARDDAV_CFG, input, ctx),
      groups_members: (input, ctx) => carddavGroupsMembers(ICLOUD_CARDDAV_CFG, input, ctx),
      create: (input, ctx) => carddavCreate(ICLOUD_CARDDAV_CFG, input, ctx),
      update: (input, ctx) => carddavUpdate(ICLOUD_CARDDAV_CFG, input, ctx),
      batch_update: (input, ctx) => carddavBatchUpdate(ICLOUD_CARDDAV_CFG, input, ctx),
      groups_create: (input, ctx) => carddavGroupsCreate(ICLOUD_CARDDAV_CFG, input, ctx),
      groups_rename: (input, ctx) => carddavGroupsRename(ICLOUD_CARDDAV_CFG, input, ctx),
      groups_delete: (input, ctx) => carddavGroupsDelete(ICLOUD_CARDDAV_CFG, input, ctx),
      groups_add_members: (input, ctx) => carddavGroupsMutateMembers(ICLOUD_CARDDAV_CFG, input, "add", ctx),
      groups_remove_members: (input, ctx) => carddavGroupsMutateMembers(ICLOUD_CARDDAV_CFG, input, "remove", ctx),
      delete: (input, ctx) => carddavDelete(ICLOUD_CARDDAV_CFG, input, ctx),
      restore: (input, ctx) => carddavRestore(ICLOUD_CARDDAV_CFG, input, ctx)
    }),
    "mail@1": guarded("mail", {
      mailboxes: (_input, ctx) => mailMailboxes(makeMailConfig(ctx.instance.settings), ctx),
      search: (input, ctx) => mailSearch(makeMailConfig(ctx.instance.settings), input, ctx),
      read: (input, ctx) => mailRead(makeMailConfig(ctx.instance.settings), input, ctx),
      attachment: (input, ctx) => mailAttachment(makeMailConfig(ctx.instance.settings), input, ctx),
      draft: (input, ctx) => mailDraft(makeMailConfig(ctx.instance.settings), input, ctx),
      move: (input, ctx) => mailMove(makeMailConfig(ctx.instance.settings), input, ctx),
      flag: (input, ctx) => mailFlag(makeMailConfig(ctx.instance.settings), input, ctx),
      archive: (input, ctx) => mailArchive(makeMailConfig(ctx.instance.settings), input, ctx),
      send: (input, ctx) => mailSend(makeMailConfig(ctx.instance.settings), input, ctx)
    })
  },
  jobs: {
    watch: async (_input, ctx) => serviceOn(ctx.instance.settings, "mail") ? mailWatch(makeMailConfig(ctx.instance.settings), ctx, ctx.job?.fields ?? {}) : void 0
  },
  hooks: {
    async verify(_input, ctx) {
      const st = ctx.instance.settings;
      if (serviceOn(st, "calendar")) await verifyCaldav(ICLOUD_CALDAV_CFG, ctx);
      if (serviceOn(st, "contacts")) await verifyCarddav(ICLOUD_CARDDAV_CFG, ctx);
      if (serviceOn(st, "mail")) await verifyMail(makeMailConfig(st), ctx);
    }
  }
});
export {
  module_default as default
};
