/**
 * Zero-dependency single-pass WebDAV / CardDAV XML scanner and response parsers.
 * Mirrors `backend/src/connectors/icloud/dav.rs` and `carddav_xml.rs` 1:1 without
 * building a DOM tree (eliminating the `xml-js` memory spike on 2,000+ card books).
 */
import { ProviderError } from "./error.ts";

export interface CarddavAddressBook {
  href: string;
  name: string;
  ctag?: string;
  readOnly: boolean;
  cardCount?: number;
}

export interface CarddavResource {
  href: string;
  etag?: string;
  vcard: string;
}

export interface BookSyncState {
  ctag?: string;
  syncToken?: string;
}

export interface SyncCollectionDelta {
  changed: Array<{ href: string; etag?: string }>;
  deleted: string[];
  nextSyncToken?: string;
}

export type ResolveHrefFn = (base: URL, href: string) => URL;

export function xmlEscape(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function localName(rawTag: string): string {
  const idx = rawTag.lastIndexOf(":");
  const name = idx >= 0 ? rawTag.slice(idx + 1) : rawTag;
  return name.toLowerCase();
}

function decodeXmlEntities(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (m, body: string) => {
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
        if (body.startsWith("#x") || body.startsWith("#X")) {
          const cp = Number.parseInt(body.slice(2), 16);
          if (Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff) {
            try {
              return String.fromCodePoint(cp);
            } catch {
              return m;
            }
          }
          return m;
        }
        if (body.startsWith("#")) {
          const cp = Number.parseInt(body.slice(1), 10);
          if (Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff) {
            try {
              return String.fromCodePoint(cp);
            } catch {
              return m;
            }
          }
          return m;
        }
        return m;
      }
    }
  });
}

function is200Status(statusText: string): boolean {
  const parts = statusText.trim().split(/\s+/);
  return parts.length >= 2 && parts[1] === "200";
}

function isDeletedStatus(statusText: string): boolean {
  const parts = statusText.trim().split(/\s+/);
  return parts.length >= 2 && (parts[1] === "404" || parts[1] === "410");
}

interface XmlCallbacks {
  onStart?(name: string): void;
  onEmpty?(name: string): void;
  onEnd?(name: string): void;
  onText?(text: string): void;
}

/**
 * Single-pass streaming XML scanner supporting comments, CDATA, processing instructions,
 * self-closing tags, attributes with quotes, and predefined/numeric entity references.
 */
function scanXml(xml: string, cb: XmlCallbacks, malformedMsg: string): void {
  const len = xml.length;
  let pos = 0;
  let sawAnyTag = false;

  while (pos < len) {
    const lt = xml.indexOf("<", pos);
    if (lt < 0) {
      if (pos < len && cb.onText) {
        cb.onText(decodeXmlEntities(xml.slice(pos)));
      }
      break;
    }
    if (lt > pos && cb.onText) {
      cb.onText(decodeXmlEntities(xml.slice(pos, lt)));
    }

    // CDATA
    if (xml.startsWith("<![CDATA[", lt)) {
      const end = xml.indexOf("]]>", lt + 9);
      if (end < 0) throw new ProviderError("UNAVAILABLE", malformedMsg);
      if (cb.onText) cb.onText(xml.slice(lt + 9, end));
      pos = end + 3;
      continue;
    }

    // Comment
    if (xml.startsWith("<!--", lt)) {
      const end = xml.indexOf("-->", lt + 4);
      if (end < 0) throw new ProviderError("UNAVAILABLE", malformedMsg);
      pos = end + 3;
      continue;
    }

    // Processing instruction <?...?>
    if (xml.startsWith("<?", lt)) {
      const end = xml.indexOf("?>", lt + 2);
      if (end < 0) throw new ProviderError("UNAVAILABLE", malformedMsg);
      pos = end + 2;
      continue;
    }

    // DOCTYPE / declaration
    if (xml.startsWith("<!", lt)) {
      const end = xml.indexOf(">", lt + 2);
      if (end < 0) throw new ProviderError("UNAVAILABLE", malformedMsg);
      pos = end + 1;
      continue;
    }

    // Find closing '>' outside quoted attribute values
    let quote: string | null = null;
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
    if (gt < 0) throw new ProviderError("UNAVAILABLE", malformedMsg);

    const inner = xml.slice(lt + 1, gt).trim();
    pos = gt + 1;
    if (!inner) throw new ProviderError("UNAVAILABLE", malformedMsg);

    sawAnyTag = true;

    if (inner.startsWith("/")) {
      const tagRaw = inner.slice(1).trim().split(/\s+/)[0];
      if (!tagRaw) throw new ProviderError("UNAVAILABLE", malformedMsg);
      cb.onEnd?.(localName(tagRaw));
    } else if (inner.endsWith("/")) {
      const body = inner.slice(0, -1).trim();
      const tagRaw = body.split(/[\s/]+/)[0];
      if (!tagRaw) throw new ProviderError("UNAVAILABLE", malformedMsg);
      cb.onEmpty?.(localName(tagRaw));
    } else {
      const tagRaw = inner.split(/\s+/)[0];
      if (!tagRaw) throw new ProviderError("UNAVAILABLE", malformedMsg);
      cb.onStart?.(localName(tagRaw));
    }
  }

  if (!sawAnyTag && xml.trim().length > 0) {
    throw new ProviderError("UNAVAILABLE", malformedMsg);
  }
}

export function parseSingleHrefProp(xml: string, targetProp: string): string | null {
  const stack: string[] = [];
  let inPropstat = false;
  let propstatHref: string | null = null;
  let propstatStatus = "";
  let textBuf = "";
  let found: string | null = null;

  try {
    scanXml(
      xml,
      {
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
            if (name === "href" && stack.length >= 2 && stack[stack.length - 2] === targetProp) {
              const trimmed = textBuf.trim();
              if (trimmed) propstatHref = trimmed;
            } else if (
              name === "status" &&
              stack.length >= 2 &&
              stack[stack.length - 2] === "propstat"
            ) {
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
        },
      },
      "Malformed XML from CardDAV",
    );
  } catch {
    return null;
  }

  return found;
}

export function parseAddressBooks(
  xml: string,
  homeUrl: URL,
  resolveHref: ResolveHrefFn,
): CarddavAddressBook[] {
  const stack: string[] = [];
  const out: CarddavAddressBook[] = [];

  interface RawBook {
    href: string;
    isAddressbook: boolean;
    displayName?: string;
    ctag?: string;
    hasPriv: boolean;
    canWrite: boolean;
  }
  interface BookPs {
    status: string;
    isAddressbook: boolean;
    displayName?: string;
    ctag?: string;
    hasPriv: boolean;
    canWrite: boolean;
  }

  let current: RawBook | null = null;
  let inPropstat = false;
  let ps: BookPs = { status: "", isAddressbook: false, hasPriv: false, canWrite: false };
  let textBuf = "";

  const onPropTag = (name: string) => {
    if (name === "addressbook" && stack.includes("resourcetype")) {
      ps.isAddressbook = true;
    }
    if (name === "current-user-privilege-set") {
      ps.hasPriv = true;
    }
    if (
      (name === "write" || name === "write-content" || name === "all") &&
      stack.includes("current-user-privilege-set")
    ) {
      ps.canWrite = true;
    }
  };

  scanXml(
    xml,
    {
      onStart(name) {
        if (name === "response") {
          current = { href: "", isAddressbook: false, hasPriv: false, canWrite: false };
        } else if (name === "propstat") {
          inPropstat = true;
          ps = { status: "", isAddressbook: false, hasPriv: false, canWrite: false };
        } else if (inPropstat) {
          onPropTag(name);
        }
        textBuf = "";
        stack.push(name);
      },
      onEmpty(name) {
        if (inPropstat) onPropTag(name);
      },
      onText(t) {
        textBuf += t;
      },
      onEnd(name) {
        if (current) {
          if (name === "href" && stack.length >= 2 && stack[stack.length - 2] === "response") {
            current.href = textBuf.trim();
          } else if (inPropstat) {
            if (name === "status" && stack.length >= 2 && stack[stack.length - 2] === "propstat") {
              ps.status = textBuf.trim();
            } else if (name === "displayname") {
              const t = textBuf.trim();
              if (t) ps.displayName = t;
            } else if (name === "getctag") {
              const t = textBuf.trim();
              if (t) ps.ctag = t;
            } else if (name === "propstat") {
              if (!ps.status || is200Status(ps.status)) {
                if (ps.isAddressbook) current.isAddressbook = true;
                if (ps.displayName !== undefined) current.displayName = ps.displayName;
                if (ps.ctag !== undefined) current.ctag = ps.ctag;
                if (ps.hasPriv) {
                  current.hasPriv = true;
                  if (ps.canWrite) current.canWrite = true;
                }
              }
              inPropstat = false;
            }
          }
          if (name === "response") {
            const finished = current;
            current = null;
            if (finished.isAddressbook && finished.href) {
              try {
                const resolved = resolveHref(homeUrl, finished.href);
                out.push({
                  href: resolved.toString(),
                  name: finished.displayName ?? "Contacts",
                  ctag: finished.ctag,
                  readOnly: finished.hasPriv && !finished.canWrite,
                });
              } catch {
                // Skip invalid or out-of-origin hrefs, matching Rust.
              }
            }
          }
        }
        textBuf = "";
        stack.pop();
      },
    },
    "Malformed XML from CardDAV",
  );

  out.sort((a, b) => {
    const al = a.name.toLowerCase();
    const bl = b.name.toLowerCase();
    if (al < bl) return -1;
    if (al > bl) return 1;
    if (a.href < b.href) return -1;
    if (a.href > b.href) return 1;
    return 0;
  });

  return out;
}

export function parseMemberHrefs(
  xml: string,
  bookUrl: URL,
  resolveHref: ResolveHrefFn,
): string[] {
  const stack: string[] = [];
  const out: string[] = [];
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
        if (name === "collection" && stack.includes("resourcetype")) {
          isCollection = true;
        }
      },
      onText(t) {
        textBuf += t;
      },
      onEnd(name) {
        if (name === "href" && stack.length >= 2 && stack[stack.length - 2] === "response") {
          href = textBuf.trim();
        } else if (name === "response" && !isCollection && href) {
          try {
            const resolved = resolveHref(bookUrl, href);
            if (resolved.pathname.replace(/\/+$/, "") !== bookPath) {
              out.push(resolved.toString());
            }
          } catch {
            // Skip invalid/out-of-origin hrefs.
          }
        }
        textBuf = "";
        stack.pop();
      },
    },
    "Malformed XML from CardDAV",
  );

  return out;
}

export function parseBookSyncState(
  xml: string,
  bookUrl: URL,
  resolveHref: ResolveHrefFn,
): BookSyncState {
  const stack: string[] = [];
  const bookPath = bookUrl.pathname.replace(/\/+$/, "");

  let matched: BookSyncState | null = null;
  let fallback: BookSyncState | null = null;
  let respHref = "";
  let respCtag: string | undefined;
  let respToken: string | undefined;
  let inPropstat = false;
  let psStatus = "";
  let psCtag: string | undefined;
  let psToken: string | undefined;
  let textBuf = "";

  try {
    scanXml(
      xml,
      {
        onStart(name) {
          if (matched !== null) return;
          if (name === "response") {
            respHref = "";
            respCtag = undefined;
            respToken = undefined;
          } else if (name === "propstat") {
            inPropstat = true;
            psStatus = "";
            psCtag = undefined;
            psToken = undefined;
          }
          textBuf = "";
          stack.push(name);
        },
        onText(t) {
          if (matched !== null) return;
          textBuf += t;
        },
        onEnd(name) {
          if (matched !== null) return;
          if (name === "href" && stack.length >= 2 && stack[stack.length - 2] === "response") {
            respHref = textBuf.trim();
          } else if (inPropstat) {
            if (name === "status" && stack.length >= 2 && stack[stack.length - 2] === "propstat") {
              psStatus = textBuf.trim();
            } else if (name === "getctag") {
              const t = textBuf.trim();
              if (t) psCtag = t;
            } else if (name === "sync-token") {
              const t = textBuf.trim();
              if (t) psToken = t;
            } else if (name === "propstat") {
              if (!psStatus || is200Status(psStatus)) {
                if (psCtag !== undefined) respCtag = psCtag;
                if (psToken !== undefined) respToken = psToken;
              }
              inPropstat = false;
            }
          } else if (name === "response") {
            const state: BookSyncState = { ctag: respCtag, syncToken: respToken };
            let matchesBook = false;
            if (respHref) {
              try {
                const resolved = resolveHref(bookUrl, respHref);
                matchesBook = resolved.pathname.replace(/\/+$/, "") === bookPath;
              } catch {
                matchesBook = false;
              }
            }
            if (matchesBook) {
              matched = state;
            } else if (
              fallback === null &&
              (state.ctag !== undefined || state.syncToken !== undefined)
            ) {
              fallback = state;
            }
          }
          textBuf = "";
          stack.pop();
        },
      },
      "Malformed XML from CardDAV",
    );
  } catch {
    // Return best parsed state on error, matching Rust.
  }

  return matched ?? fallback ?? {};
}

export function parseSyncCollection(
  xml: string,
  bookUrl: URL,
  resolveHref: ResolveHrefFn,
): SyncCollectionDelta {
  const stack: string[] = [];
  const bookPath = bookUrl.pathname.replace(/\/+$/, "");

  const changed: Array<{ href: string; etag?: string }> = [];
  const deleted: string[] = [];
  let nextSyncToken: string | undefined;

  let href = "";
  let respStatus = "";
  let etag: string | undefined;
  let hasOkPropstat = false;
  let inPropstat = false;
  let psStatus = "";
  let psEtag: string | undefined;
  let textBuf = "";

  scanXml(
    xml,
    {
      onStart(name) {
        if (name === "response") {
          href = "";
          respStatus = "";
          etag = undefined;
          hasOkPropstat = false;
        } else if (name === "propstat") {
          inPropstat = true;
          psStatus = "";
          psEtag = undefined;
        }
        textBuf = "";
        stack.push(name);
      },
      onText(t) {
        textBuf += t;
      },
      onEnd(name) {
        if (
          name === "sync-token" &&
          stack.length >= 2 &&
          stack[stack.length - 2] === "multistatus"
        ) {
          const t = textBuf.trim();
          if (t) nextSyncToken = t;
        } else if (name === "href" && stack.length >= 2 && stack[stack.length - 2] === "response") {
          href = textBuf.trim();
        } else if (
          name === "status" &&
          !inPropstat &&
          stack.length >= 2 &&
          stack[stack.length - 2] === "response"
        ) {
          respStatus = textBuf.trim();
        } else if (inPropstat) {
          if (name === "status" && stack.length >= 2 && stack[stack.length - 2] === "propstat") {
            psStatus = textBuf.trim();
          } else if (name === "getetag") {
            const t = textBuf.trim();
            if (t) psEtag = t;
          } else if (name === "propstat") {
            if (!psStatus || is200Status(psStatus)) {
              hasOkPropstat = true;
              if (psEtag !== undefined) etag = psEtag;
            }
            inPropstat = false;
          }
        } else if (name === "response" && href) {
          try {
            const resolved = resolveHref(bookUrl, href);
            if (resolved.pathname.replace(/\/+$/, "") !== bookPath) {
              const resolvedStr = resolved.toString();
              if (isDeletedStatus(respStatus)) {
                deleted.push(resolvedStr);
              } else if (hasOkPropstat || !respStatus || is200Status(respStatus)) {
                changed.push({ href: resolvedStr, etag });
              }
            }
          } catch {
            // Skip invalid/out-of-origin hrefs.
          }
        }
        textBuf = "";
        stack.pop();
      },
    },
    "Malformed sync-collection XML from CardDAV",
  );

  return { changed, deleted, nextSyncToken };
}

export function parseCardQuery(
  xml: string,
  bookUrl: URL,
  resolveHref: ResolveHrefFn,
): CarddavResource[] {
  const stack: string[] = [];
  const out: CarddavResource[] = [];

  let href = "";
  let etag: string | undefined;
  let data: string | undefined;
  let inPropstat = false;
  let psStatus = "";
  let psEtag: string | undefined;
  let psData: string | undefined;
  let textBuf = "";

  scanXml(
    xml,
    {
      onStart(name) {
        if (name === "response") {
          href = "";
          etag = undefined;
          data = undefined;
        } else if (name === "propstat") {
          inPropstat = true;
          psStatus = "";
          psEtag = undefined;
          psData = undefined;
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
              if (psEtag !== undefined) etag = psEtag;
              if (psData !== undefined) data = psData;
            }
            inPropstat = false;
          }
        } else if (name === "response" && data !== undefined && href) {
          try {
            const resolved = resolveHref(bookUrl, href);
            out.push({ href: resolved.toString(), etag, vcard: data });
          } catch {
            // Skip invalid/out-of-origin hrefs.
          }
        }
        textBuf = "";
        stack.pop();
      },
    },
    "Malformed addressbook-query XML from CardDAV",
  );

  return out;
}
