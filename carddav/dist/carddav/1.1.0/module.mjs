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

// ../shared/dav-mail/vcard.ts
var MAX_FOLD_OCTETS = 75;
var APPLE_OMIT_YEAR = "1604";
function isControlCode(cp) {
  return cp <= 31 || cp >= 127 && cp <= 159;
}
function rejectSingleLineInjection(value, field) {
  for (const ch of value) {
    const cp = ch.codePointAt(0);
    if (ch === "\r" || ch === "\n" || isControlCode(cp)) {
      throw new ModuleError("INVALID_INPUT", `"${field}" must not contain control characters or line breaks.`);
    }
  }
}
function rejectMultilineInjection(value, field) {
  for (const ch of value) {
    const cp = ch.codePointAt(0);
    if (ch === "\r" || isControlCode(cp) && ch !== "\n" && ch !== "	") {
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
function extractResourceName(cardHref, bookHref) {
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
      const id = encodeContactId(book.href, extractResourceName(card.href, book.href));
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
    id: encodeContactId(bookHref, extractResourceName(res.finalUrl.href, bookHref)),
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
    id: encodeContactId(bookHref, extractResourceName(res.finalUrl.href, bookHref)),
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
        id: encodeContactId(book.href, extractResourceName(card.href, book.href)),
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
      memberIds.push(encodeContactId(bookHref, extractResourceName(card.href, bookHref)));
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
    id: encodeContactId(bookHref, extractResourceName(res.finalUrl.href, bookHref)),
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

// module.ts
var m = defineModule({
  id: "carddav",
  version: "1.1.0",
  api: 1,
  name: "CardDAV Contacts",
  summary: "Generic CardDAV contacts connector with lossless vCard 3.0 round-trip and groups.",
  license: "Apache-2.0",
  repository: "https://github.com/auersperg/memore-connectors",
  scopeKinds: ["person"],
  provides: {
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
    }
  },
  settings: {
    type: "object",
    properties: {
      carddavHost: {
        type: "string",
        format: "hostname",
        title: "CardDAV server host"
      },
      basePath: {
        type: "string",
        default: "/",
        maxLength: 256,
        title: "Base path (optional)"
      }
    },
    required: ["carddavHost"],
    additionalProperties: false
  },
  secrets: {
    username: {
      label: "Username",
      kind: "text",
      use: [{ host: "@carddavHost", in: "header", name: "authorization" }]
    },
    password: {
      label: "Password",
      kind: "password",
      use: [{ host: "@carddavHost", in: "header", name: "authorization" }]
    }
  },
  egress: [{ host: "@carddavHost", reads: ["PROPFIND /*", "REPORT /*"] }],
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
      "carddavHost": {
        "type": "text",
        "label": {
          "en": "CardDAV server host",
          "ru": "\u0421\u0435\u0440\u0432\u0435\u0440 CardDAV",
          "de": "CardDAV-Server"
        },
        "placeholder": "carddav.example.com",
        "help": {
          "en": "Host name only, without https:// (for example carddav.example.com).",
          "ru": "\u0422\u043E\u043B\u044C\u043A\u043E \u0438\u043C\u044F \u0445\u043E\u0441\u0442\u0430, \u0431\u0435\u0437 https:// (\u043D\u0430\u043F\u0440\u0438\u043C\u0435\u0440, carddav.example.com).",
          "de": "Nur der Hostname, ohne https:// (zum Beispiel carddav.example.com)."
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
    baseUrl: buildDavBaseUrl(settings.carddavHost, settings.basePath),
    allowIcloudSubdomains: false,
    serviceLabel: "CardDAV"
  };
}
var module_default = m.implement({
  ops: {
    "contacts@1": {
      books: (_input, ctx) => carddavBooks(makeConfig(ctx.instance.settings), ctx),
      search: (input, ctx) => carddavSearch(makeConfig(ctx.instance.settings), input, ctx),
      get: (input, ctx) => carddavGet(makeConfig(ctx.instance.settings), input, ctx),
      groups_list: (input, ctx) => carddavGroupsList(makeConfig(ctx.instance.settings), input, ctx),
      groups_members: (input, ctx) => carddavGroupsMembers(makeConfig(ctx.instance.settings), input, ctx),
      create: (input, ctx) => carddavCreate(makeConfig(ctx.instance.settings), input, ctx),
      update: (input, ctx) => carddavUpdate(makeConfig(ctx.instance.settings), input, ctx),
      batch_update: (input, ctx) => carddavBatchUpdate(makeConfig(ctx.instance.settings), input, ctx),
      groups_create: (input, ctx) => carddavGroupsCreate(makeConfig(ctx.instance.settings), input, ctx),
      groups_rename: (input, ctx) => carddavGroupsRename(makeConfig(ctx.instance.settings), input, ctx),
      groups_delete: (input, ctx) => carddavGroupsDelete(makeConfig(ctx.instance.settings), input, ctx),
      groups_add_members: (input, ctx) => carddavGroupsMutateMembers(makeConfig(ctx.instance.settings), input, "add", ctx),
      groups_remove_members: (input, ctx) => carddavGroupsMutateMembers(makeConfig(ctx.instance.settings), input, "remove", ctx),
      delete: (input, ctx) => carddavDelete(makeConfig(ctx.instance.settings), input, ctx),
      restore: (input, ctx) => carddavRestore(makeConfig(ctx.instance.settings), input, ctx)
    }
  },
  hooks: {
    verify: (_input, ctx) => verifyCarddav(makeConfig(ctx.instance.settings), ctx)
  }
});
export {
  module_default as default
};
