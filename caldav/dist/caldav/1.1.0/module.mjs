// ../../engine-wt-modforms/module/dist/src/index.js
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
function buildDavBaseUrl(host, basePath) {
  const cleanHost = host.trim().toLowerCase().replace(/\.$/, "");
  if (!cleanHost) {
    throw new ModuleError("INVALID_INPUT", "Server hostname is required.");
  }
  let p = (basePath ?? "/").trim() || "/";
  if (!p.startsWith("/")) p = `/${p}`;
  try {
    return new URL(`https://${cleanHost}${p}`);
  } catch {
    throw new ModuleError("INVALID_INPUT", "Invalid server hostname or basePath.");
  }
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

// module.ts
var m = defineModule({
  id: "caldav",
  version: "1.1.0",
  api: 1,
  name: "CalDAV Calendar",
  summary: "Generic CalDAV calendar connector supporting events, recurrence, alarms, and time zones.",
  license: "Apache-2.0",
  repository: "https://github.com/auersperg/memore-connectors",
  scopeKinds: ["person"],
  provides: {
    "calendar@1": {
      ops: ["calendars", "events", "event", "create", "update", "delete"],
      features: ["recurrence_edit", "alarms", "attendees_read", "availability", "time_zones"]
    }
  },
  settings: {
    type: "object",
    properties: {
      caldavHost: {
        type: "string",
        format: "hostname",
        title: "CalDAV server host"
      },
      basePath: {
        type: "string",
        default: "/",
        maxLength: 256,
        title: "Base path (optional)"
      }
    },
    required: ["caldavHost"],
    additionalProperties: false
  },
  secrets: {
    username: {
      label: "Username",
      kind: "text",
      use: [{ host: "@caldavHost", in: "header", name: "authorization" }]
    },
    password: {
      label: "Password",
      kind: "password",
      use: [{ host: "@caldavHost", in: "header", name: "authorization" }]
    }
  },
  egress: [{ host: "@caldavHost", reads: ["PROPFIND /*", "REPORT /*"] }],
  hooks: ["verify"],
  form: {
    "auth": {
      "method": "credentials"
    },
    "groups": {
      "server": {
        "label": {
          "en": "Server",
          "ru": "\u0421\u0435\u0440\u0432\u0435\u0440",
          "de": "Server"
        }
      },
      "account": {
        "label": {
          "en": "Account",
          "ru": "\u0410\u043A\u043A\u0430\u0443\u043D\u0442",
          "de": "Konto"
        }
      }
    },
    "fields": {
      "caldavHost": {
        "type": "text",
        "label": {
          "en": "CalDAV server host",
          "ru": "\u0421\u0435\u0440\u0432\u0435\u0440 CalDAV",
          "de": "CalDAV-Server"
        },
        "placeholder": "caldav.example.com",
        "help": {
          "en": "Host name only, without https:// (for example caldav.example.com).",
          "ru": "\u0422\u043E\u043B\u044C\u043A\u043E \u0438\u043C\u044F \u0445\u043E\u0441\u0442\u0430, \u0431\u0435\u0437 https:// (\u043D\u0430\u043F\u0440\u0438\u043C\u0435\u0440, caldav.example.com).",
          "de": "Nur der Hostname, ohne https:// (zum Beispiel caldav.example.com)."
        },
        "group": "server"
      },
      "basePath": {
        "type": "text",
        "label": {
          "en": "Base path",
          "ru": "\u0411\u0430\u0437\u043E\u0432\u044B\u0439 \u043F\u0443\u0442\u044C",
          "de": "Basispfad"
        },
        "placeholder": "/",
        "help": {
          "en": "Leave / unless your provider documents a path.",
          "ru": "\u041E\u0441\u0442\u0430\u0432\u044C\u0442\u0435 /, \u0435\u0441\u043B\u0438 \u043F\u0440\u043E\u0432\u0430\u0439\u0434\u0435\u0440 \u043D\u0435 \u0443\u043A\u0430\u0437\u0430\u043B \u0434\u0440\u0443\u0433\u043E\u0439 \u043F\u0443\u0442\u044C.",
          "de": "Bei / lassen, au\xDFer Ihr Anbieter nennt einen Pfad."
        },
        "group": "server"
      },
      "username": {
        "type": "text",
        "label": {
          "en": "Username",
          "ru": "\u0418\u043C\u044F \u043F\u043E\u043B\u044C\u0437\u043E\u0432\u0430\u0442\u0435\u043B\u044F",
          "de": "Benutzername"
        },
        "group": "account"
      },
      "password": {
        "type": "password",
        "label": {
          "en": "Password",
          "ru": "\u041F\u0430\u0440\u043E\u043B\u044C",
          "de": "Passwort"
        },
        "help": {
          "en": "If your provider uses two-factor sign-in, use an app password.",
          "ru": "\u0415\u0441\u043B\u0438 \u0443 \u043F\u0440\u043E\u0432\u0430\u0439\u0434\u0435\u0440\u0430 \u0434\u0432\u0443\u0445\u0444\u0430\u043A\u0442\u043E\u0440\u043D\u044B\u0439 \u0432\u0445\u043E\u0434, \u0438\u0441\u043F\u043E\u043B\u044C\u0437\u0443\u0439\u0442\u0435 \u043F\u0430\u0440\u043E\u043B\u044C \u043F\u0440\u0438\u043B\u043E\u0436\u0435\u043D\u0438\u044F.",
          "de": "Bei Zwei-Faktor-Anmeldung ein App-Passwort verwenden."
        },
        "group": "account"
      }
    }
  }
});
function makeConfig(settings) {
  return {
    baseUrl: buildDavBaseUrl(settings.caldavHost, settings.basePath),
    allowIcloudSubdomains: false,
    serviceLabel: "CalDAV"
  };
}
var module_default = m.implement({
  ops: {
    "calendar@1": {
      calendars: (_input, ctx) => caldavCalendars(makeConfig(ctx.instance.settings), ctx),
      events: (input, ctx) => caldavEvents(makeConfig(ctx.instance.settings), input, ctx),
      event: (input, ctx) => caldavEvent(makeConfig(ctx.instance.settings), input, ctx),
      create: (input, ctx) => caldavCreate(makeConfig(ctx.instance.settings), input, ctx),
      update: (input, ctx) => caldavUpdate(makeConfig(ctx.instance.settings), input, ctx),
      delete: (input, ctx) => caldavDelete(makeConfig(ctx.instance.settings), input, ctx)
    }
  },
  hooks: {
    verify: (_input, ctx) => verifyCaldav(makeConfig(ctx.instance.settings), ctx)
  }
});
export {
  module_default as default
};
