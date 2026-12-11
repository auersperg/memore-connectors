// Full MMP/1 `contacts@1` CardDAV implementation shared by `carddav` and `icloud` modules.

import { ModuleError } from '@memore/module';
import type {
  Contacts1BatchUpdateInput,
  Contacts1BatchUpdateOutput,
  Contacts1Book,
  Contacts1BooksOutput,
  Contacts1Contact,
  Contacts1ContactSummary,
  Contacts1CreateInput,
  Contacts1CreateOutput,
  Contacts1DeleteInput,
  Contacts1DeleteOutput,
  Contacts1GetInput,
  Contacts1GetOutput,
  Contacts1Group,
  Contacts1GroupsCreateInput,
  Contacts1GroupsCreateOutput,
  Contacts1GroupsDeleteInput,
  Contacts1GroupsDeleteOutput,
  Contacts1GroupsListInput,
  Contacts1GroupsListOutput,
  Contacts1GroupsMembersInput,
  Contacts1GroupsMembersMutateInput,
  Contacts1GroupsMembersMutateOutput,
  Contacts1GroupsMembersOutput,
  Contacts1GroupsRenameInput,
  Contacts1GroupsRenameOutput,
  Contacts1RestoreInput,
  Contacts1RestoreOutput,
  Contacts1SearchInput,
  Contacts1SearchOutput,
  Contacts1UpdateInput,
  Contacts1UpdateOutput,
} from '@memore/module/contracts/contacts@1';
import {
  checkDavReadStatus,
  checkDavWriteStatus,
  type DavAuthProvider,
  type DavClientConfig,
  davPropfind,
  davReport,
  davSend,
  resolveDavHref,
  validateDavTargetUrl,
} from './dav.js';
import {
  base64UrlDecode,
  base64UrlEncode,
  digitsOnly,
  ensureTrailingSlash,
  FoldedQuery,
  foldBase,
  foldGerman,
  is200Status,
  parseSingleHrefProp,
  scanXml,
  strictUtf8Decoder,
  textEncoder,
  xmlEscape,
} from './encoding.js';
import { type ParsedContactView, VCardDoc } from './vcard.js';

interface CarddavBookMeta {
  readonly href: string;
  readonly name: string;
  readonly readOnly: boolean;
}

interface CarddavResource {
  readonly href: string;
  readonly etag: string | null;
  readonly vcard: string;
}

/* ---- Handle Codec ---- */

export function encodeBookId(bookHref: string): string {
  return base64UrlEncode(textEncoder.encode(bookHref));
}

function decodeBookId(cfg: DavClientConfig, id: string, homeUrl: string): string {
  let href: string;
  try {
    href = strictUtf8Decoder.decode(base64UrlDecode(id));
  } catch {
    throw new ModuleError('INVALID_INPUT', 'Invalid bookId.');
  }
  let parsed: URL;
  try {
    parsed = new URL(href);
  } catch {
    throw new ModuleError('INVALID_INPUT', 'Invalid bookId.');
  }
  validateDavTargetUrl(cfg, parsed);
  const home = new URL(homeUrl);
  if (parsed.origin !== home.origin || !parsed.pathname.startsWith(ensureTrailingSlash(home.pathname))) {
    throw new ModuleError('INVALID_INPUT', 'Address book does not belong to account.');
  }
  return href;
}

export function encodeContactId(bookHref: string, resourceName: string): string {
  return base64UrlEncode(textEncoder.encode(JSON.stringify([bookHref, resourceName])));
}

function decodeContactId(
  cfg: DavClientConfig,
  id: string,
  homeUrl: string,
): { readonly cardUrl: string; readonly bookHref: string; readonly resourceName: string } {
  let pair: unknown;
  try {
    pair = JSON.parse(strictUtf8Decoder.decode(base64UrlDecode(id)));
  } catch {
    throw new ModuleError('INVALID_INPUT', 'Invalid contactId.');
  }
  if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'string' || typeof pair[1] !== 'string') {
    throw new ModuleError('INVALID_INPUT', 'Invalid contactId.');
  }
  const [bookHref, resourceName] = pair as [string, string];
  const validatedBook = decodeBookId(cfg, encodeBookId(bookHref), homeUrl);
  if (
    !resourceName ||
    resourceName.length > 256 ||
    resourceName.includes('/') ||
    resourceName.includes('\\') ||
    resourceName.includes('..') ||
    resourceName.includes('?') ||
    resourceName.includes('#')
  ) {
    throw new ModuleError('INVALID_INPUT', 'Invalid contactId.');
  }
  const cardUrl = `${ensureTrailingSlash(validatedBook)}${resourceName}`;
  validateDavTargetUrl(cfg, new URL(cardUrl));
  return { cardUrl, bookHref: validatedBook, resourceName };
}

function extractResourceName(cardHref: string, bookHref: string): string {
  const prefix = ensureTrailingSlash(bookHref);
  const seg = cardHref.startsWith(prefix) ? cardHref.slice(prefix.length) : (cardHref.split('/').pop() ?? '');
  if (!seg || seg.includes('/') || seg.includes('..')) {
    throw new ModuleError('UNAVAILABLE', 'Unexpected contact resource href from CardDAV server.');
  }
  return seg;
}

/* ---- XML Parsers ---- */

function parseAddressBooksXml(xml: string, homeUrl: URL, cfg: DavClientConfig): CarddavBookMeta[] {
  const stack: string[] = [];
  const out: CarddavBookMeta[] = [];
  let cur: { href: string; isAddressbook: boolean; displayName?: string; hasPriv: boolean; canWrite: boolean } | null =
    null;
  let inPropstat = false;
  let psStatus = '';
  let ps = { isAddressbook: false, displayName: undefined as string | undefined, hasPriv: false, canWrite: false };
  let textBuf = '';

  const onTag = (name: string) => {
    if (name === 'addressbook' && stack.includes('resourcetype')) ps.isAddressbook = true;
    if (name === 'current-user-privilege-set') ps.hasPriv = true;
    if (
      (name === 'write' || name === 'write-content' || name === 'all') &&
      stack.includes('current-user-privilege-set')
    ) {
      ps.canWrite = true;
    }
  };

  scanXml(
    xml,
    {
      onStart(name) {
        if (name === 'response') {
          cur = { href: '', isAddressbook: false, hasPriv: false, canWrite: false };
        } else if (name === 'propstat') {
          inPropstat = true;
          psStatus = '';
          ps = { isAddressbook: false, displayName: undefined, hasPriv: false, canWrite: false };
        } else if (inPropstat) {
          onTag(name);
        }
        textBuf = '';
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
          if (name === 'href' && stack.length >= 2 && stack[stack.length - 2] === 'response') {
            cur.href = textBuf.trim();
          } else if (inPropstat) {
            if (name === 'status' && stack.length >= 2 && stack[stack.length - 2] === 'propstat') {
              psStatus = textBuf.trim();
            } else if (name === 'displayname') {
              const t = textBuf.trim();
              if (t) ps.displayName = t;
            } else if (name === 'propstat') {
              if (!psStatus || is200Status(psStatus)) {
                if (ps.isAddressbook) cur.isAddressbook = true;
                if (ps.displayName !== undefined) cur.displayName = ps.displayName;
                if (ps.hasPriv) {
                  cur.hasPriv = true;
                  if (ps.canWrite) cur.canWrite = true;
                }
              }
              inPropstat = false;
            }
          }
          if (name === 'response') {
            const done = cur;
            cur = null;
            if (done.isAddressbook && done.href) {
              try {
                const resolved = resolveDavHref(cfg, homeUrl, done.href);
                out.push({
                  href: resolved.href,
                  name: (done.displayName ?? 'Contacts').slice(0, 200),
                  readOnly: done.hasPriv && !done.canWrite,
                });
              } catch {
                // ignore invalid
              }
            }
          }
        }
        textBuf = '';
        stack.pop();
      },
    },
    'Malformed XML from CardDAV server.',
  );

  out.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.href.localeCompare(b.href));
  return out;
}

function parseCardQueryXml(xml: string, bookUrl: URL, cfg: DavClientConfig): CarddavResource[] {
  const stack: string[] = [];
  const out: CarddavResource[] = [];
  let href = '';
  let etag: string | null = null;
  let data: string | null = null;
  let inPropstat = false;
  let psStatus = '';
  let psEtag: string | null = null;
  let psData: string | null = null;
  let textBuf = '';

  scanXml(
    xml,
    {
      onStart(name) {
        if (name === 'response') {
          href = '';
          etag = null;
          data = null;
        } else if (name === 'propstat') {
          inPropstat = true;
          psStatus = '';
          psEtag = null;
          psData = null;
        }
        textBuf = '';
        stack.push(name);
      },
      onText(t) {
        textBuf += t;
      },
      onEnd(name) {
        if (name === 'href' && stack.length >= 2 && stack[stack.length - 2] === 'response') {
          href = textBuf.trim();
        } else if (inPropstat) {
          if (name === 'status' && stack.length >= 2 && stack[stack.length - 2] === 'propstat') {
            psStatus = textBuf.trim();
          } else if (name === 'getetag') {
            const t = textBuf.trim();
            if (t) psEtag = t;
          } else if (name === 'address-data') {
            if (textBuf.trim()) psData = textBuf;
          } else if (name === 'propstat') {
            if (!psStatus || is200Status(psStatus)) {
              if (psEtag !== null) etag = psEtag;
              if (psData !== null) data = psData;
            }
            inPropstat = false;
          }
        } else if (name === 'response' && data && href) {
          try {
            const resolved = resolveDavHref(cfg, bookUrl, href);
            out.push({ href: resolved.href, etag, vcard: data });
          } catch {
            // ignore
          }
        }
        textBuf = '';
        stack.pop();
      },
    },
    'Malformed CardDAV XML.',
  );
  return out;
}

function parseMemberHrefsXml(xml: string, bookUrl: URL, cfg: DavClientConfig): string[] {
  const stack: string[] = [];
  const out: string[] = [];
  const bookPath = bookUrl.pathname.replace(/\/+$/, '');
  let href = '';
  let isCollection = false;
  let textBuf = '';

  scanXml(
    xml,
    {
      onStart(name) {
        if (name === 'response') {
          href = '';
          isCollection = false;
        } else if (name === 'collection' && stack.includes('resourcetype')) {
          isCollection = true;
        }
        textBuf = '';
        stack.push(name);
      },
      onEmpty(name) {
        if (name === 'collection' && stack.includes('resourcetype')) isCollection = true;
      },
      onText(t) {
        textBuf += t;
      },
      onEnd(name) {
        if (name === 'href' && stack.length >= 2 && stack[stack.length - 2] === 'response') {
          href = textBuf.trim();
        } else if (name === 'response' && !isCollection && href) {
          try {
            const resolved = resolveDavHref(cfg, bookUrl, href);
            if (resolved.pathname.replace(/\/+$/, '') !== bookPath) out.push(resolved.href);
          } catch {
            // ignore
          }
        }
        textBuf = '';
        stack.pop();
      },
    },
    'Malformed XML from CardDAV server.',
  );
  return out;
}

/* ---- CardDAV Protocol Helpers ---- */

async function discoverCarddav(
  cfg: DavClientConfig,
  auth: DavAuthProvider,
): Promise<{ readonly homeUrl: string; readonly books: readonly CarddavBookMeta[] }> {
  const pXml = `<?xml version="1.0" encoding="utf-8"?>
<D:propfind xmlns:D="DAV:">
  <D:prop><D:current-user-principal/></D:prop>
</D:propfind>`;
  const p1 = await davPropfind(cfg, auth, cfg.baseUrl, '0', pXml);
  checkDavReadStatus(p1.status, cfg.serviceLabel, 'CardDAV principal');
  const principalHref = parseSingleHrefProp(p1.body, 'current-user-principal');
  if (!principalHref) {
    throw new ModuleError('UNAVAILABLE', `${cfg.serviceLabel} did not return a user principal.`);
  }
  const principalUrl = resolveDavHref(cfg, p1.finalUrl, principalHref);

  const hXml = `<?xml version="1.0" encoding="utf-8"?>
<D:propfind xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:carddav">
  <D:prop><C:addressbook-home-set/></D:prop>
</D:propfind>`;
  const p2 = await davPropfind(cfg, auth, principalUrl, '0', hXml);
  checkDavReadStatus(p2.status, cfg.serviceLabel, 'Address book home');
  const homeHref = parseSingleHrefProp(p2.body, 'addressbook-home-set');
  if (!homeHref) {
    throw new ModuleError('UNAVAILABLE', `${cfg.serviceLabel} did not return an addressbook home.`);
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
  const p3 = await davPropfind(cfg, auth, homeUrl, '1', listXml);
  checkDavReadStatus(p3.status, cfg.serviceLabel, 'Address books');
  const books = parseAddressBooksXml(p3.body, p3.finalUrl, cfg);
  return { homeUrl: homeUrl.href, books };
}

async function fetchAllCards(
  cfg: DavClientConfig,
  auth: DavAuthProvider,
  bookHref: string,
): Promise<CarddavResource[]> {
  const bookUrl = new URL(bookHref);
  const queryXml = `<?xml version="1.0" encoding="utf-8"?>
<C:addressbook-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:carddav">
  <D:prop>
    <D:getetag/>
    <C:address-data/>
  </D:prop>
</C:addressbook-query>`;
  const rep = await davReport(cfg, auth, bookUrl, '1', queryXml);
  if (rep.status === 207 || (rep.status >= 200 && rep.status < 300)) {
    const cards = parseCardQueryXml(rep.body, rep.finalUrl, cfg);
    if (cards.length > 0) return cards;
  }
  // Fallback: PROPFIND Depth:1 + addressbook-multiget (needed on servers like iCloud that reject unfiltered addressbook-query)
  const pfXml = `<?xml version="1.0" encoding="utf-8"?>
<D:propfind xmlns:D="DAV:">
  <D:prop><D:resourcetype/><D:getetag/></D:prop>
</D:propfind>`;
  const pf = await davPropfind(cfg, auth, bookUrl, '1', pfXml);
  checkDavReadStatus(pf.status, cfg.serviceLabel, 'Address book');
  const hrefs = parseMemberHrefsXml(pf.body, pf.finalUrl, cfg);
  if (hrefs.length === 0) return [];

  const all: CarddavResource[] = [];
  for (let i = 0; i < hrefs.length; i += 100) {
    const batch = hrefs.slice(i, i + 100);
    const hrefTags = batch.map((h) => `  <D:href>${xmlEscape(new URL(h).pathname)}</D:href>`).join('\n');
    const mgXml = `<?xml version="1.0" encoding="utf-8"?>
<C:addressbook-multiget xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:carddav">
  <D:prop>
    <D:getetag/>
    <C:address-data/>
  </D:prop>
${hrefTags}
</C:addressbook-multiget>`;
    const mg = await davReport(cfg, auth, bookUrl, '1', mgXml);
    checkDavReadStatus(mg.status, cfg.serviceLabel, 'Contacts');
    all.push(...parseCardQueryXml(mg.body, mg.finalUrl, cfg));
  }
  return all;
}

function toContactSummary(
  id: string,
  bookId: string,
  view: ParsedContactView,
  etag: string | null,
): Contacts1ContactSummary {
  return {
    id,
    bookId,
    displayName: view.displayName,
    ...(view.givenName !== null ? { givenName: view.givenName } : {}),
    ...(view.familyName !== null ? { familyName: view.familyName } : {}),
    ...(view.organization !== null ? { organization: view.organization } : {}),
    emails: view.emails,
    phones: view.phones,
    ...(etag !== null ? { etag } : {}),
  };
}

function toFullContact(
  id: string,
  bookId: string,
  view: ParsedContactView,
  etag: string | null,
  rawVcard: string,
): Contacts1Contact {
  return {
    ...toContactSummary(id, bookId, view, etag),
    ...(view.note !== null ? { note: view.note } : {}),
    ...(view.birthday !== null ? { birthday: view.birthday } : {}),
    raw: rawVcard.length <= 100_000 ? rawVcard : null,
  };
}

function matchContactTier(view: ParsedContactView, fq: FoldedQuery, qDigits: string | null): number | null {
  const foldPair = (s: string | null): readonly [string, string] | null =>
    s ? ([foldBase(s), foldGerman(s)] as const) : null;
  const nameFields = [view.displayName, view.givenName, view.familyName]
    .map(foldPair)
    .filter((x): x is readonly [string, string] => x !== null);
  if (fq.matchesFoldedFields(nameFields)) {
    return fq.matchTierFolded(foldBase(view.displayName), foldGerman(view.displayName));
  }
  const primary = [
    ...nameFields,
    ...[view.organization, ...view.emails, ...view.phones]
      .map(foldPair)
      .filter((x): x is readonly [string, string] => x !== null),
  ];
  if (
    fq.matchesFoldedFields(primary) ||
    (qDigits !== null && view.phones.some((p) => digitsOnly(p).includes(qDigits)))
  ) {
    return 3;
  }
  if (view.note) {
    const all = [...primary, [foldBase(view.note), foldGerman(view.note)] as const];
    if (fq.matchesFoldedFields(all)) return 4;
  }
  return null;
}

/* ---- Exported Contract Handlers ---- */

export async function verifyCarddav(cfg: DavClientConfig, auth: DavAuthProvider): Promise<void> {
  await discoverCarddav(cfg, auth);
}

export async function carddavBooks(cfg: DavClientConfig, auth: DavAuthProvider): Promise<Contacts1BooksOutput> {
  const { books } = await discoverCarddav(cfg, auth);
  let primaryIdx = books.findIndex((b) => !b.readOnly);
  if (primaryIdx === -1 && books.length > 0) primaryIdx = 0;
  const out: Contacts1Book[] = books.map((b, idx) => ({
    id: encodeBookId(b.href),
    name: b.name,
    primary: idx === primaryIdx,
    readOnly: b.readOnly,
  }));
  return { books: out };
}

export async function carddavSearch(
  cfg: DavClientConfig,
  input: Contacts1SearchInput,
  auth: DavAuthProvider,
): Promise<Contacts1SearchOutput> {
  const limit = Math.min(100, Math.max(1, input.limit ?? 25));
  const fq = input.query ? FoldedQuery.parse(input.query) : null;
  const qDigits = input.query ? (digitsOnly(input.query).length >= 3 ? digitsOnly(input.query) : null) : null;

  const { homeUrl, books } = await discoverCarddav(cfg, auth);
  const targetBooks = input.bookId
    ? [
        (() => {
          const href = decodeBookId(cfg, input.bookId, homeUrl);
          const found = books.find((b) => b.href === href);
          if (!found) throw new ModuleError('NOT_FOUND', 'Address book not found.');
          return found;
        })(),
      ]
    : [...books];

  const scored: { tier: number; sortKey: string; item: Contacts1ContactSummary }[] = [];
  for (const book of targetBooks) {
    const cards = await fetchAllCards(cfg, auth, book.href);
    const bookId = encodeBookId(book.href);
    for (const card of cards) {
      let view: ParsedContactView;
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
        item: toContactSummary(id, bookId, view, card.etag),
      });
    }
  }

  scored.sort((a, b) => a.tier - b.tier || a.sortKey.localeCompare(b.sortKey));
  const truncated = scored.length > limit;
  return { contacts: scored.slice(0, limit).map((s) => s.item), truncated };
}

export async function carddavGet(
  cfg: DavClientConfig,
  input: Contacts1GetInput,
  auth: DavAuthProvider,
): Promise<Contacts1GetOutput> {
  const { homeUrl } = await discoverCarddav(cfg, auth);
  const { cardUrl, bookHref } = decodeContactId(cfg, input.contactId, homeUrl);
  const res = await davSend(cfg, auth, 'GET', new URL(cardUrl));
  checkDavReadStatus(res.status, cfg.serviceLabel, 'Contact');
  const view = VCardDoc.parse(res.body).toView();
  if (view.isGroup) throw new ModuleError('NOT_FOUND', 'Contact not found.');
  return toFullContact(input.contactId, encodeBookId(bookHref), view, res.headers.get('etag'), res.body);
}

export interface CarddavCallCtx extends DavAuthProvider {
  readonly call: { readonly id: string };
}

export async function carddavCreate(
  cfg: DavClientConfig,
  input: Contacts1CreateInput,
  ctx: CarddavCallCtx,
): Promise<Contacts1CreateOutput> {
  const { homeUrl, books } = await discoverCarddav(cfg, ctx);
  const bookHref = decodeBookId(cfg, input.bookId, homeUrl);
  const book = books.find((b) => b.href === bookHref);
  if (!book) throw new ModuleError('NOT_FOUND', 'Address book not found.');
  if (book.readOnly) throw new ModuleError('FORBIDDEN', `Address book "${book.name}" is read-only.`);

  const uid = `memore-${ctx.call.id}`;
  const doc = VCardDoc.createContact(uid, input);
  const resourceName = `${uid}.vcf`;
  const cardUrl = new URL(`${ensureTrailingSlash(bookHref)}${resourceName}`);
  const res = await davSend(cfg, ctx, 'PUT', cardUrl, {
    contentType: 'text/vcard; charset=utf-8',
    ifNoneMatch: '*',
    body: doc.serialize(),
  });
  checkDavWriteStatus(res.status, cfg.serviceLabel, 'Contact');
  return {
    id: encodeContactId(bookHref, extractResourceName(res.finalUrl.href, bookHref)),
    bookId: encodeBookId(bookHref),
    etag: res.headers.get('etag'),
  };
}

export async function carddavUpdate(
  cfg: DavClientConfig,
  input: Contacts1UpdateInput,
  auth: DavAuthProvider,
): Promise<Contacts1UpdateOutput> {
  const { homeUrl, books } = await discoverCarddav(cfg, auth);
  const { cardUrl, bookHref } = decodeContactId(cfg, input.contactId, homeUrl);
  const book = books.find((b) => b.href === bookHref);
  if (!book) throw new ModuleError('NOT_FOUND', 'Address book not found.');
  if (book.readOnly) throw new ModuleError('FORBIDDEN', `Address book "${book.name}" is read-only.`);

  const getRes = await davSend(cfg, auth, 'GET', new URL(cardUrl));
  checkDavReadStatus(getRes.status, cfg.serviceLabel, 'Contact');
  const etag = input.etag ?? getRes.headers.get('etag') ?? undefined;
  const doc = VCardDoc.parse(getRes.body);
  if (doc.isGroup()) throw new ModuleError('INVALID_INPUT', 'Target resource is a contact group, not a contact.');
  doc.applyPatch(input);

  const putRes = await davSend(cfg, auth, 'PUT', new URL(cardUrl), {
    contentType: 'text/vcard; charset=utf-8',
    ...(etag ? { ifMatch: etag } : {}),
    body: doc.serialize(),
  });
  checkDavWriteStatus(putRes.status, cfg.serviceLabel, 'Contact');
  return {
    id: input.contactId,
    bookId: encodeBookId(bookHref),
    etag: putRes.headers.get('etag'),
  };
}

export async function carddavBatchUpdate(
  cfg: DavClientConfig,
  input: Contacts1BatchUpdateInput,
  auth: DavAuthProvider,
): Promise<Contacts1BatchUpdateOutput> {
  const { homeUrl, books } = await discoverCarddav(cfg, auth);
  const bookHref = decodeBookId(cfg, input.bookId, homeUrl);
  const book = books.find((b) => b.href === bookHref);
  if (!book) throw new ModuleError('NOT_FOUND', 'Address book not found.');
  if (book.readOnly) throw new ModuleError('FORBIDDEN', `Address book "${book.name}" is read-only.`);

  const results: Contacts1BatchUpdateOutput['results'][number][] = [];
  for (const item of input.updates) {
    try {
      const { cardUrl } = decodeContactId(cfg, item.contactId, homeUrl);
      const getRes = await davSend(cfg, auth, 'GET', new URL(cardUrl));
      checkDavReadStatus(getRes.status, cfg.serviceLabel, 'Contact');
      const etag = item.etag ?? getRes.headers.get('etag') ?? undefined;
      const doc = VCardDoc.parse(getRes.body);
      doc.applyPatch({
        displayName: item.displayName,
        emails: item.emails,
        phones: item.phones,
      });
      const putRes = await davSend(cfg, auth, 'PUT', new URL(cardUrl), {
        contentType: 'text/vcard; charset=utf-8',
        ...(etag ? { ifMatch: etag } : {}),
        body: doc.serialize(),
      });
      checkDavWriteStatus(putRes.status, cfg.serviceLabel, 'Contact');
      results.push({ contactId: item.contactId, ok: true, etag: putRes.headers.get('etag') });
    } catch (err) {
      const code = err instanceof ModuleError ? err.code : 'UNAVAILABLE';
      const message = (err instanceof Error ? err.message : 'Update failed').slice(0, 200);
      results.push({ contactId: item.contactId, ok: false, error: { code, message } });
    }
  }
  return { results };
}

export async function carddavDelete(
  cfg: DavClientConfig,
  input: Contacts1DeleteInput,
  auth: DavAuthProvider,
): Promise<Contacts1DeleteOutput> {
  const { homeUrl, books } = await discoverCarddav(cfg, auth);
  const { cardUrl, bookHref } = decodeContactId(cfg, input.contactId, homeUrl);
  const book = books.find((b) => b.href === bookHref);
  if (!book) throw new ModuleError('NOT_FOUND', 'Address book not found.');
  if (book.readOnly) throw new ModuleError('FORBIDDEN', `Address book "${book.name}" is read-only.`);

  const res = await davSend(cfg, auth, 'DELETE', new URL(cardUrl), {
    ...(input.etag ? { ifMatch: input.etag } : {}),
  });
  checkDavWriteStatus(res.status, cfg.serviceLabel, 'Contact');
  return { deleted: true };
}

export async function carddavRestore(
  cfg: DavClientConfig,
  input: Contacts1RestoreInput,
  auth: DavAuthProvider,
): Promise<Contacts1RestoreOutput> {
  if (input.format !== 'vcard3') {
    throw new ModuleError('UNSUPPORTED', `Restore format "${input.format}" is not supported; use "vcard3".`);
  }
  const { homeUrl, books } = await discoverCarddav(cfg, auth);
  const bookHref = decodeBookId(cfg, input.bookId, homeUrl);
  const book = books.find((b) => b.href === bookHref);
  if (!book) throw new ModuleError('NOT_FOUND', 'Address book not found.');
  if (book.readOnly) throw new ModuleError('FORBIDDEN', `Address book "${book.name}" is read-only.`);

  const doc = VCardDoc.parse(input.raw);
  const uid = doc.uid() || crypto.randomUUID();
  const resourceName = `${uid}.vcf`;
  const cardUrl = new URL(`${ensureTrailingSlash(bookHref)}${resourceName}`);
  const res = await davSend(cfg, auth, 'PUT', cardUrl, {
    contentType: 'text/vcard; charset=utf-8',
    body: input.raw,
  });
  checkDavWriteStatus(res.status, cfg.serviceLabel, 'Contact');
  return {
    id: encodeContactId(bookHref, extractResourceName(res.finalUrl.href, bookHref)),
    bookId: encodeBookId(bookHref),
  };
}

/* ---- Groups ---- */

export async function carddavGroupsList(
  cfg: DavClientConfig,
  input: Contacts1GroupsListInput,
  auth: DavAuthProvider,
): Promise<Contacts1GroupsListOutput> {
  const { homeUrl, books } = await discoverCarddav(cfg, auth);
  const targetBooks = input.bookId
    ? [
        (() => {
          const href = decodeBookId(cfg, input.bookId, homeUrl);
          const found = books.find((b) => b.href === href);
          if (!found) throw new ModuleError('NOT_FOUND', 'Address book not found.');
          return found;
        })(),
      ]
    : [...books];

  const groups: Contacts1Group[] = [];
  for (const book of targetBooks) {
    const cards = await fetchAllCards(cfg, auth, book.href);
    const bookId = encodeBookId(book.href);
    for (const card of cards) {
      let view: ParsedContactView;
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
        memberCount: view.memberUids.length,
      });
    }
  }
  groups.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
  return { groups };
}

export async function carddavGroupsMembers(
  cfg: DavClientConfig,
  input: Contacts1GroupsMembersInput,
  auth: DavAuthProvider,
): Promise<Contacts1GroupsMembersOutput> {
  const { homeUrl } = await discoverCarddav(cfg, auth);
  const { cardUrl, bookHref } = decodeContactId(cfg, input.groupId, homeUrl);
  const grpRes = await davSend(cfg, auth, 'GET', new URL(cardUrl));
  checkDavReadStatus(grpRes.status, cfg.serviceLabel, 'Contact group');
  const grpDoc = VCardDoc.parse(grpRes.body);
  if (!grpDoc.isGroup()) throw new ModuleError('NOT_FOUND', 'Contact group not found.');
  const wanted = new Set(grpDoc.memberUids().map((u) => u.toLowerCase()));
  if (wanted.size === 0) return { memberIds: [] };

  const cards = await fetchAllCards(cfg, auth, bookHref);
  const memberIds: string[] = [];
  for (const card of cards) {
    let view: ParsedContactView;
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

export async function carddavGroupsCreate(
  cfg: DavClientConfig,
  input: Contacts1GroupsCreateInput,
  ctx: CarddavCallCtx,
): Promise<Contacts1GroupsCreateOutput> {
  const name = input.name.trim();
  if (!name) throw new ModuleError('INVALID_INPUT', 'Group name is required.');
  const { homeUrl, books } = await discoverCarddav(cfg, ctx);
  const bookHref = decodeBookId(cfg, input.bookId, homeUrl);
  const book = books.find((b) => b.href === bookHref);
  if (!book) throw new ModuleError('NOT_FOUND', 'Address book not found.');
  if (book.readOnly) throw new ModuleError('FORBIDDEN', `Address book "${book.name}" is read-only.`);

  const uid = `memore-grp-${ctx.call.id}`;
  const doc = VCardDoc.createGroup(uid, name);
  const cardUrl = new URL(`${ensureTrailingSlash(bookHref)}${uid}.vcf`);
  const res = await davSend(cfg, ctx, 'PUT', cardUrl, {
    contentType: 'text/vcard; charset=utf-8',
    ifNoneMatch: '*',
    body: doc.serialize(),
  });
  checkDavWriteStatus(res.status, cfg.serviceLabel, 'Contact group');
  return {
    id: encodeContactId(bookHref, extractResourceName(res.finalUrl.href, bookHref)),
    bookId: encodeBookId(bookHref),
    name,
  };
}

export async function carddavGroupsRename(
  cfg: DavClientConfig,
  input: Contacts1GroupsRenameInput,
  auth: DavAuthProvider,
): Promise<Contacts1GroupsRenameOutput> {
  const name = input.name.trim();
  if (!name) throw new ModuleError('INVALID_INPUT', 'Group name is required.');
  const { homeUrl, books } = await discoverCarddav(cfg, auth);
  const { cardUrl, bookHref } = decodeContactId(cfg, input.groupId, homeUrl);
  const book = books.find((b) => b.href === bookHref);
  if (!book) throw new ModuleError('NOT_FOUND', 'Address book not found.');
  if (book.readOnly) throw new ModuleError('FORBIDDEN', `Address book "${book.name}" is read-only.`);

  const getRes = await davSend(cfg, auth, 'GET', new URL(cardUrl));
  checkDavReadStatus(getRes.status, cfg.serviceLabel, 'Contact group');
  const doc = VCardDoc.parse(getRes.body);
  if (!doc.isGroup()) throw new ModuleError('NOT_FOUND', 'Contact group not found.');
  doc.renameGroup(name);
  const putRes = await davSend(cfg, auth, 'PUT', new URL(cardUrl), {
    contentType: 'text/vcard; charset=utf-8',
    ...(getRes.headers.get('etag') ? { ifMatch: getRes.headers.get('etag')! } : {}),
    body: doc.serialize(),
  });
  checkDavWriteStatus(putRes.status, cfg.serviceLabel, 'Contact group');
  return { changed: true };
}

export async function carddavGroupsDelete(
  cfg: DavClientConfig,
  input: Contacts1GroupsDeleteInput,
  auth: DavAuthProvider,
): Promise<Contacts1GroupsDeleteOutput> {
  const { homeUrl, books } = await discoverCarddav(cfg, auth);
  const { cardUrl, bookHref } = decodeContactId(cfg, input.groupId, homeUrl);
  const book = books.find((b) => b.href === bookHref);
  if (!book) throw new ModuleError('NOT_FOUND', 'Address book not found.');
  if (book.readOnly) throw new ModuleError('FORBIDDEN', `Address book "${book.name}" is read-only.`);

  const delRes = await davSend(cfg, auth, 'DELETE', new URL(cardUrl));
  checkDavWriteStatus(delRes.status, cfg.serviceLabel, 'Contact group');
  return { deleted: true };
}

export async function carddavGroupsMutateMembers(
  cfg: DavClientConfig,
  input: Contacts1GroupsMembersMutateInput,
  mode: 'add' | 'remove',
  auth: DavAuthProvider,
): Promise<Contacts1GroupsMembersMutateOutput> {
  const { homeUrl, books } = await discoverCarddav(cfg, auth);
  const { cardUrl: groupUrl, bookHref } = decodeContactId(cfg, input.groupId, homeUrl);
  const book = books.find((b) => b.href === bookHref);
  if (!book) throw new ModuleError('NOT_FOUND', 'Address book not found.');
  if (book.readOnly) throw new ModuleError('FORBIDDEN', `Address book "${book.name}" is read-only.`);

  const grpRes = await davSend(cfg, auth, 'GET', new URL(groupUrl));
  checkDavReadStatus(grpRes.status, cfg.serviceLabel, 'Contact group');
  const grpDoc = VCardDoc.parse(grpRes.body);
  if (!grpDoc.isGroup()) throw new ModuleError('NOT_FOUND', 'Contact group not found.');

  const targetUids: string[] = [];
  for (const mid of input.memberIds) {
    const { cardUrl: mUrl } = decodeContactId(cfg, mid, homeUrl);
    const mRes = await davSend(cfg, auth, 'GET', new URL(mUrl));
    checkDavReadStatus(mRes.status, cfg.serviceLabel, 'Contact');
    const uid = VCardDoc.parse(mRes.body).uid();
    if (uid) targetUids.push(uid);
  }

  const current = grpDoc.memberUids();
  const currentLower = new Set(current.map((u) => u.toLowerCase()));
  let next: string[];
  let changed = false;
  if (mode === 'add') {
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
    const putRes = await davSend(cfg, auth, 'PUT', new URL(groupUrl), {
      contentType: 'text/vcard; charset=utf-8',
      ...(grpRes.headers.get('etag') ? { ifMatch: grpRes.headers.get('etag')! } : {}),
      body: grpDoc.serialize(),
    });
    checkDavWriteStatus(putRes.status, cfg.serviceLabel, 'Contact group');
  }
  return { changed };
}
