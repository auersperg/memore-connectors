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
var m = defineModule({
  id: "imap-mail",
  version: "1.2.0",
  api: 1,
  name: "IMAP/SMTP Mail",
  summary: "Generic IMAP (993 TLS) and SMTP (587 STARTTLS) mail connector with inbox watch.",
  license: "Apache-2.0",
  repository: "https://github.com/auersperg/memore-connectors",
  scopeKinds: ["person"],
  provides: {
    "mail@1": {
      ops: ["mailboxes", "search", "read", "attachment", "draft", "move", "flag", "archive", "send"],
      features: ["attachments_send", "threading"]
    }
  },
  settings: {
    type: "object",
    properties: {
      imapHost: {
        type: "string",
        format: "hostname",
        title: "IMAP server host"
      },
      smtpHost: {
        type: "string",
        format: "hostname",
        title: "SMTP server host"
      },
      fromAddress: {
        type: "string",
        format: "email",
        title: "Sender email address"
      },
      fromName: {
        type: "string",
        maxLength: 120,
        title: "Sender display name (optional)"
      },
      saveSentCopy: {
        type: "boolean",
        default: true,
        title: "Save sent copy to Sent folder"
      }
    },
    required: ["imapHost", "smtpHost", "fromAddress"],
    additionalProperties: false
  },
  secrets: {
    username: {
      label: "Email address or username",
      kind: "text",
      use: [
        { host: "@imapHost", in: "socket" },
        { host: "@smtpHost", in: "socket" }
      ]
    },
    password: {
      label: "Password or app-specific password",
      kind: "password",
      use: [
        { host: "@imapHost", in: "socket" },
        { host: "@smtpHost", in: "socket" }
      ]
    }
  },
  egress: [
    { host: "@imapHost", ports: [993] },
    { host: "@smtpHost", ports: [587] }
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
      },
      "sending": {
        "label": {
          "en": "Sending",
          "ru": "\u041E\u0442\u043F\u0440\u0430\u0432\u043A\u0430",
          "de": "Versand"
        }
      }
    },
    "fields": {
      "imapHost": {
        "type": "text",
        "label": {
          "en": "IMAP server host",
          "ru": "\u0421\u0435\u0440\u0432\u0435\u0440 IMAP",
          "de": "IMAP-Server"
        },
        "placeholder": "imap.example.com",
        "help": {
          "en": "Host name only, without https:// (for example imap.example.com).",
          "ru": "\u0422\u043E\u043B\u044C\u043A\u043E \u0438\u043C\u044F \u0445\u043E\u0441\u0442\u0430, \u0431\u0435\u0437 https:// (\u043D\u0430\u043F\u0440\u0438\u043C\u0435\u0440, imap.example.com).",
          "de": "Nur der Hostname, ohne https:// (zum Beispiel imap.example.com)."
        },
        "group": "server"
      },
      "smtpHost": {
        "type": "text",
        "label": {
          "en": "SMTP server host",
          "ru": "\u0421\u0435\u0440\u0432\u0435\u0440 SMTP",
          "de": "SMTP-Server"
        },
        "placeholder": "smtp.example.com",
        "help": {
          "en": "Host name only, without https:// (for example smtp.example.com).",
          "ru": "\u0422\u043E\u043B\u044C\u043A\u043E \u0438\u043C\u044F \u0445\u043E\u0441\u0442\u0430, \u0431\u0435\u0437 https:// (\u043D\u0430\u043F\u0440\u0438\u043C\u0435\u0440, smtp.example.com).",
          "de": "Nur der Hostname, ohne https:// (zum Beispiel smtp.example.com)."
        },
        "group": "server"
      },
      "username": {
        "type": "text",
        "label": {
          "en": "Email address or username",
          "ru": "\u0410\u0434\u0440\u0435\u0441 \u043F\u043E\u0447\u0442\u044B \u0438\u043B\u0438 \u0438\u043C\u044F \u043F\u043E\u043B\u044C\u0437\u043E\u0432\u0430\u0442\u0435\u043B\u044F",
          "de": "E-Mail-Adresse oder Benutzername"
        },
        "group": "account"
      },
      "password": {
        "type": "password",
        "label": {
          "en": "Password or app password",
          "ru": "\u041F\u0430\u0440\u043E\u043B\u044C \u0438\u043B\u0438 \u043F\u0430\u0440\u043E\u043B\u044C \u043F\u0440\u0438\u043B\u043E\u0436\u0435\u043D\u0438\u044F",
          "de": "Passwort oder App-Passwort"
        },
        "help": {
          "en": "If your provider uses two-factor sign-in, use an app password.",
          "ru": "\u0415\u0441\u043B\u0438 \u0443 \u043F\u0440\u043E\u0432\u0430\u0439\u0434\u0435\u0440\u0430 \u0434\u0432\u0443\u0445\u0444\u0430\u043A\u0442\u043E\u0440\u043D\u044B\u0439 \u0432\u0445\u043E\u0434, \u0438\u0441\u043F\u043E\u043B\u044C\u0437\u0443\u0439\u0442\u0435 \u043F\u0430\u0440\u043E\u043B\u044C \u043F\u0440\u0438\u043B\u043E\u0436\u0435\u043D\u0438\u044F.",
          "de": "Bei Zwei-Faktor-Anmeldung ein App-Passwort verwenden."
        },
        "group": "account"
      },
      "fromAddress": {
        "type": "email",
        "label": {
          "en": "Sender address",
          "ru": "\u0410\u0434\u0440\u0435\u0441 \u043E\u0442\u043F\u0440\u0430\u0432\u0438\u0442\u0435\u043B\u044F",
          "de": "Absenderadresse"
        },
        "placeholder": "you@example.com",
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
          "en": "Save a copy in Sent",
          "ru": "\u0421\u043E\u0445\u0440\u0430\u043D\u044F\u0442\u044C \u043A\u043E\u043F\u0438\u044E \u0432 \xAB\u041E\u0442\u043F\u0440\u0430\u0432\u043B\u0435\u043D\u043D\u044B\u0445\xBB",
          "de": "Kopie in \u201EGesendet\u201C speichern"
        },
        "group": "sending"
      }
    }
  }
});
function makeConfig(settings) {
  return {
    imapHost: settings.imapHost,
    smtpHost: settings.smtpHost,
    fromAddress: settings.fromAddress,
    fromName: settings.fromName,
    saveSentCopy: settings.saveSentCopy
  };
}
var module_default = m.implement({
  ops: {
    "mail@1": {
      mailboxes: (_input, ctx) => mailMailboxes(makeConfig(ctx.instance.settings), ctx),
      search: (input, ctx) => mailSearch(makeConfig(ctx.instance.settings), input, ctx),
      read: (input, ctx) => mailRead(makeConfig(ctx.instance.settings), input, ctx),
      attachment: (input, ctx) => mailAttachment(makeConfig(ctx.instance.settings), input, ctx),
      draft: (input, ctx) => mailDraft(makeConfig(ctx.instance.settings), input, ctx),
      move: (input, ctx) => mailMove(makeConfig(ctx.instance.settings), input, ctx),
      flag: (input, ctx) => mailFlag(makeConfig(ctx.instance.settings), input, ctx),
      archive: (input, ctx) => mailArchive(makeConfig(ctx.instance.settings), input, ctx),
      send: (input, ctx) => mailSend(makeConfig(ctx.instance.settings), input, ctx)
    }
  },
  jobs: {
    watch: (_input, ctx) => mailWatch(makeConfig(ctx.instance.settings), ctx, ctx.job?.fields ?? {})
  },
  hooks: {
    verify: (_input, ctx) => verifyMail(makeConfig(ctx.instance.settings), ctx)
  }
});
export {
  module_default as default
};
