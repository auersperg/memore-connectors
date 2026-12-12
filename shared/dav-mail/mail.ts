// Zero-Node Web-Streams IMAP4rev1 (993 TLS) and SMTP (587 STARTTLS) client
// implementing MMP/1 `mail@1`, `watch` job, and `verify` hook.
// Strictly obeys MMP-E020 (read-only BODY.PEEK in read mode, never \Deleted/EXPUNGE/CLOSE/DELETE,
// SMTP sensitive-only) and never logs addresses, subjects, or bodies.

import { ModuleError } from '@memore/module';
import type {
  Mail1ArchiveInput,
  Mail1ArchiveOutput,
  Mail1AttachmentInput,
  Mail1AttachmentOutput,
  Mail1DraftInput,
  Mail1DraftOutput,
  Mail1FlagInput,
  Mail1FlagOutput,
  Mail1Mailbox,
  Mail1MailboxesOutput,
  Mail1MessageSummary,
  Mail1MoveInput,
  Mail1MoveOutput,
  Mail1ReadInput,
  Mail1ReadOutput,
  Mail1SearchInput,
  Mail1SearchOutput,
  Mail1SendInput,
  Mail1SendOutput,
} from '@memore/module/contracts/mail@1';
import {
  base64UrlDecode,
  base64UrlEncode,
  strictUtf8Decoder,
  textDecoder,
  textEncoder,
} from './encoding.js';
import {
  clipText,
  composeRfc5322Message,
  hasControlChar,
  isBulkHeaderMap,
  normalizeIsoDate,
  parseHeaderBlock,
  parseMimeMessage,
} from './mime.js';

export interface SocketLike {
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;
  readonly opened: Promise<void>;
  readonly closed: Promise<void>;
  close(): Promise<void>;
}

export interface MailCallCtx {
  readonly call: { readonly id: string };
  readonly state: {
    get<T = unknown>(): Promise<T | null>;
    set(value: unknown): Promise<void>;
  };
  connect(
    address: { readonly hostname: string; readonly port: 465 | 587 | 993 },
    options?: { readonly login?: { readonly user: 'username'; readonly password: 'password' } },
  ): SocketLike;
  notify(id: string, options?: { readonly kind?: 'item' | 'mail@1' }): Promise<void>;
}

export interface MailConfig {
  readonly imapHost: string;
  readonly smtpHost: string;
  readonly fromAddress?: string;
  readonly fromName?: string;
  readonly saveSentCopy?: boolean;
}

/* ---- Message & Cursor Handle Codecs ---- */

function rejectImapControl(value: string, field: string): void {
  if (!value.trim() || hasControlChar(value)) {
    throw new ModuleError('INVALID_INPUT', `Invalid "${field}" value.`);
  }
}

export function encodeMessageId(mailbox: string, uid: number): string {
  return base64UrlEncode(textEncoder.encode(JSON.stringify([mailbox, uid])));
}

export function decodeMessageId(id: string): readonly [string, number] {
  const t = id.trim();
  // Also accept legacy "MAILBOX:UID" format gracefully
  if (!t) throw new ModuleError('INVALID_INPUT', 'Invalid messageId.');
  if (t.includes(':')) {
    const idx = t.lastIndexOf(':');
    const mb = t.slice(0, idx);
    const uid = Number(t.slice(idx + 1));
    if (mb && Number.isInteger(uid) && uid > 0) {
      rejectImapControl(mb, 'mailbox');
      return [mb, uid];
    }
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(strictUtf8Decoder.decode(base64UrlDecode(t)));
  } catch {
    throw new ModuleError('INVALID_INPUT', 'Invalid messageId.');
  }
  if (
    !Array.isArray(parsed) ||
    parsed.length !== 2 ||
    typeof parsed[0] !== 'string' ||
    typeof parsed[1] !== 'number' ||
    !Number.isInteger(parsed[1]) ||
    parsed[1] <= 0
  ) {
    throw new ModuleError('INVALID_INPUT', 'Invalid messageId.');
  }
  rejectImapControl(parsed[0], 'mailbox');
  return [parsed[0], parsed[1]];
}

function encodeSearchCursor(beforeUid: number): string {
  return base64UrlEncode(textEncoder.encode(JSON.stringify({ beforeUid })));
}

function decodeSearchCursor(cursor: string): number {
  try {
    const obj = JSON.parse(strictUtf8Decoder.decode(base64UrlDecode(cursor.trim()))) as { beforeUid?: unknown };
    if (typeof obj?.beforeUid === 'number' && Number.isInteger(obj.beforeUid) && obj.beforeUid > 0) {
      return obj.beforeUid;
    }
  } catch {
    // fall through
  }
  throw new ModuleError('INVALID_INPUT', 'Invalid search cursor.');
}

function imapQuote(s: string): string {
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/* ---- Binary-Safe Web-Streams IMAP4rev1 Client ---- */

interface ImapResponseLine {
  readonly line: string;
  readonly literals: readonly Uint8Array[];
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.byteLength === 0) return b;
  if (b.byteLength === 0) return a;
  const out = new Uint8Array(a.byteLength + b.byteLength);
  out.set(a, 0);
  out.set(b, a.byteLength);
  return out;
}

function findCrlf(buf: Uint8Array): number {
  for (let i = 0; i + 1 < buf.byteLength; i++) {
    if (buf[i] === 0x0d && buf[i + 1] === 0x0a) return i;
  }
  return -1;
}

function findBytes(haystack: Uint8Array, needle: Uint8Array): number {
  outer: for (let i = 0; i <= haystack.byteLength - needle.byteLength; i++) {
    for (let j = 0; j < needle.byteLength; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

class ImapClient {
  private readonly sock: SocketLike;
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private readonly writer: WritableStreamDefaultWriter<Uint8Array>;
  private buf: Uint8Array = new Uint8Array(0);
  private tagSeq = 0;
  private eof = false;

  constructor(sock: SocketLike) {
    this.sock = sock;
    this.reader = sock.readable.getReader();
    this.writer = sock.writable.getWriter();
  }

  private nextTag(): string {
    return `A${++this.tagSeq}`;
  }

  private async ensureBytes(minLen: number): Promise<boolean> {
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

  private async readLineRaw(): Promise<string | null> {
    for (;;) {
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

  private async readExactOrRedacted(n: number, activeTag?: string): Promise<{ bytes: Uint8Array; consumedCloser: boolean }> {
    const redactedToken = textEncoder.encode('[redacted]');
    const tagNeedle = activeTag ? textEncoder.encode(`\r\n${activeTag} `) : null;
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
        // Gate redaction shortened the literal; literal ends right before ")\r\n<tag> "
        let end = tagPos;
        if (end >= 1 && this.buf[end - 1] === 0x29) end -= 1;
        const slice = new Uint8Array(this.buf.subarray(0, end));
        this.buf = this.buf.subarray(tagPos + 2); // leave "<tag> ..." in buffer
        return { bytes: slice, consumedCloser: true };
      }
    }
    if (this.buf.byteLength < n) {
      throw new ModuleError('UNAVAILABLE', 'IMAP connection closed mid-literal.');
    }
    const slice = new Uint8Array(this.buf.subarray(0, n));
    this.buf = this.buf.subarray(n);
    return { bytes: slice, consumedCloser: false };
  }

  private async readImapLogicalLine(activeTag?: string): Promise<ImapResponseLine | null> {
    const first = await this.readLineRaw();
    if (first === null) return null;
    let combined = first;
    const literals: Uint8Array[] = [];
    for (;;) {
      const m = /\{(\d+)\}$/.exec(combined);
      if (!m) break;
      const len = Number(m[1]);
      if (!Number.isSafeInteger(len) || len < 0 || len > 32 * 1024 * 1024) break;
      const lit = await this.readExactOrRedacted(len, activeTag);
      literals.push(lit.bytes);
      if (lit.consumedCloser) {
        combined = `${combined}\n)`;
        break;
      }
      const cont = await this.readLineRaw();
      if (cont === null) break;
      combined = `${combined}\n${cont}`;
    }
    return { line: combined, literals };
  }

  async command(cmd: string): Promise<{ readonly okLine: string; readonly untagged: readonly ImapResponseLine[] }> {
    const tag = this.nextTag();
    await this.sock.opened;
    await this.writer.write(textEncoder.encode(`${tag} ${cmd}\r\n`));
    const untagged: ImapResponseLine[] = [];
    for (;;) {
      const item = await this.readImapLogicalLine(tag);
      if (item === null) throw new ModuleError('UNAVAILABLE', 'IMAP server closed connection.');
      if (item.line.startsWith(`${tag} `)) {
        const rest = item.line.slice(tag.length + 1).trim();
        const status = rest.split(/\s+/, 1)[0]?.toUpperCase();
        if (status === 'OK') return { okLine: item.line, untagged };
        if (status === 'NO') {
          if (/NONEXISTENT|TRYCREATE|doesn't exist|not found/i.test(rest)) {
            throw new ModuleError('NOT_FOUND', 'IMAP mailbox or message not found.');
          }
          throw new ModuleError('UNAVAILABLE', 'IMAP command rejected by server.');
        }
        throw new ModuleError('UNAVAILABLE', 'IMAP protocol error.');
      }
      untagged.push(item);
    }
  }

  async append(
    mailbox: string,
    flags: readonly string[],
    payload: Uint8Array,
  ): Promise<{ readonly okLine: string; readonly uid: number | null }> {
    const tag = this.nextTag();
    await this.sock.opened;
    const flagStr = flags.length > 0 ? ` (${flags.join(' ')})` : '';
    await this.writer.write(
      textEncoder.encode(`${tag} APPEND ${imapQuote(mailbox)}${flagStr} {${payload.byteLength}}\r\n`),
    );
    // Wait for "+" continuation (absorbing any stray untagged lines such as * PREAUTH)
    for (;;) {
      const line = await this.readLineRaw();
      if (line === null) throw new ModuleError('UNAVAILABLE', 'IMAP connection closed during APPEND.');
      if (line.startsWith('+')) break;
      if (line.startsWith(`${tag} `)) {
        throw new ModuleError('NOT_FOUND', 'IMAP APPEND rejected before literal.');
      }
    }
    await this.writer.write(payload);
    await this.writer.write(textEncoder.encode('\r\n'));
    for (;;) {
      const item = await this.readImapLogicalLine();
      if (item === null) throw new ModuleError('UNAVAILABLE', 'IMAP connection closed after APPEND.');
      if (item.line.startsWith(`${tag} `)) {
        const rest = item.line.slice(tag.length + 1).trim();
        if (!rest.toUpperCase().startsWith('OK')) {
          throw new ModuleError('UNAVAILABLE', 'IMAP APPEND failed.');
        }
        const m = /\[APPENDUID\s+\d+\s+(\d+)\]/i.exec(rest);
        return { okLine: item.line, uid: m ? Number(m[1]) : null };
      }
    }
  }

  async logoutAndClose(): Promise<void> {
    try {
      await this.command('LOGOUT');
    } catch {
      // ignore logout errors
    } finally {
      try {
        this.reader.releaseLock();
      } catch {}
      try {
        this.writer.releaseLock();
      } catch {}
      await this.sock.close().catch(() => {});
    }
  }
}

/* ---- Binary-Safe Web-Streams SMTP Client ---- */

class SmtpClient {
  private readonly sock: SocketLike;
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private readonly writer: WritableStreamDefaultWriter<Uint8Array>;
  private buf: Uint8Array = new Uint8Array(0);
  private eof = false;

  constructor(sock: SocketLike) {
    this.sock = sock;
    this.reader = sock.readable.getReader();
    this.writer = sock.writable.getWriter();
  }

  private async readLine(): Promise<string | null> {
    for (;;) {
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

  private async readReply(skipLeading220 = false): Promise<{ readonly code: number; readonly lines: readonly string[] }> {
    for (;;) {
      const lines: string[] = [];
      let code = 0;
      for (;;) {
        const line = await this.readLine();
        if (line === null) throw new ModuleError('UNAVAILABLE', 'SMTP server closed connection.');
        lines.push(line);
        const m = /^(\d{3})([ -])/.exec(line);
        if (m) {
          code = Number(m[1]);
          if (m[2] === ' ') break;
        } else if (/^\d{3}$/.test(line)) {
          code = Number(line);
          break;
        }
      }
      if (skipLeading220 && code === 220) continue;
      return { code, lines };
    }
  }

  async cmd(line: string, opts: { expectCode?: number; skip220?: boolean } = {}): Promise<number> {
    await this.sock.opened;
    await this.writer.write(textEncoder.encode(`${line}\r\n`));
    const reply = await this.readReply(opts.skip220 === true);
    if (opts.expectCode !== undefined && reply.code !== opts.expectCode) {
      throw new ModuleError('UNAVAILABLE', `SMTP command rejected (code ${reply.code}).`);
    }
    if (reply.code >= 400) {
      throw new ModuleError('UNAVAILABLE', `SMTP command failed (code ${reply.code}).`);
    }
    return reply.code;
  }

  async sendData(raw: Uint8Array): Promise<void> {
    await this.cmd('DATA', { expectCode: 354 });
    const rawStr = textDecoder.decode(raw).replace(/\r\n|\r|\n/g, '\r\n');
    const dotStuffed = rawStr.replace(/(^|\r\n)\./g, '$1..');
    const payload = dotStuffed.endsWith('\r\n') ? `${dotStuffed}.\r\n` : `${dotStuffed}\r\n.\r\n`;
    await this.writer.write(textEncoder.encode(payload));
    const reply = await this.readReply(false);
    if (reply.code < 200 || reply.code >= 300) {
      throw new ModuleError('UNAVAILABLE', `SMTP DATA rejected (code ${reply.code}).`);
    }
  }

  async quitAndClose(): Promise<void> {
    try {
      await this.cmd('QUIT');
    } catch {
      // ignore
    } finally {
      try {
        this.reader.releaseLock();
      } catch {}
      try {
        this.writer.releaseLock();
      } catch {}
      await this.sock.close().catch(() => {});
    }
  }
}

/* ---- IMAP Response Parsers ---- */

function resolveSpecialUse(flagsRaw: string, name: string): Mail1Mailbox['specialUse'] {
  const lower = flagsRaw.toLowerCase();
  if (lower.includes('\\sent')) return 'sent';
  if (lower.includes('\\drafts')) return 'drafts';
  if (lower.includes('\\archive') || lower.includes('\\all')) return 'archive';
  if (lower.includes('\\trash')) return 'trash';
  if (lower.includes('\\junk')) return 'junk';
  const n = name.trim().toLowerCase();
  if (n === 'inbox') return 'inbox';
  if (n === 'sent' || n === 'sent messages' || n === 'sent items') return 'sent';
  if (n === 'drafts') return 'drafts';
  if (n === 'archive' || n === 'archived') return 'archive';
  if (n === 'trash' || n === 'deleted messages' || n === 'deleted items') return 'trash';
  if (n === 'junk' || n === 'spam') return 'junk';
  return null;
}

function parseListResponses(untagged: readonly ImapResponseLine[]): Mail1Mailbox[] {
  const out: Mail1Mailbox[] = [];
  for (const item of untagged) {
    const m = /^\*\s+LIST\s+\(([^)]*)\)\s+(?:"([^"]*)"|NIL)\s+(.+)$/i.exec(item.line);
    if (!m) continue;
    const flags = m[1]!;
    if (/\\noselect\b/i.test(flags)) continue;
    let rawName = m[3]!.trim();
    if (rawName.startsWith('{') && item.literals.length > 0) {
      rawName = textDecoder.decode(item.literals[0]!);
    } else if (rawName.startsWith('"') && rawName.endsWith('"') && rawName.length >= 2) {
      rawName = rawName.slice(1, -1).replace(/\\(["\\])/g, '$1');
    }
    if (!rawName) continue;
    out.push({
      id: rawName.slice(0, 512),
      name: rawName.slice(0, 200),
      specialUse: resolveSpecialUse(flags, rawName),
    });
  }
  return out;
}

function parseSearchUids(untagged: readonly ImapResponseLine[]): number[] {
  const uids: number[] = [];
  for (const item of untagged) {
    if (!/^\*\s+SEARCH(?:\s|$)/i.test(item.line)) continue;
    const rest = item.line.replace(/^\*\s+SEARCH\s*/i, '').trim();
    if (!rest) continue;
    for (const tok of rest.split(/\s+/)) {
      const n = Number(tok);
      if (Number.isInteger(n) && n > 0) uids.push(n);
    }
  }
  return uids;
}

function formatImapDate(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) throw new ModuleError('INVALID_INPUT', 'Invalid date filter.');
  const d = new Date(ms);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${d.getUTCDate()}-${months[d.getUTCMonth()]}-${d.getUTCFullYear()}`;
}

function parseFetchUid(line: string): number | null {
  const m = /\bUID\s+(\d+)\b/i.exec(line);
  return m ? Number(m[1]) : null;
}

function parseFetchFlags(line: string): { seen: boolean; flagged: boolean } {
  const m = /\bFLAGS\s+\(([^)]*)\)/i.exec(line);
  const raw = m ? m[1]!.toLowerCase() : '';
  return {
    seen: raw.includes('\\seen'),
    flagged: raw.includes('\\flagged'),
  };
}

function extractLargestLiteral(item: ImapResponseLine): Uint8Array {
  let best: Uint8Array = new Uint8Array(0);
  for (const lit of item.literals) {
    if (lit.byteLength > best.byteLength) best = lit;
  }
  return best;
}

function hasAttachmentsFromBodyStructure(line: string): boolean {
  return /"ATTACHMENT"/i.test(line);
}

function openImap(cfg: MailConfig, ctx: MailCallCtx): ImapClient {
  return new ImapClient(
    ctx.connect({ hostname: cfg.imapHost, port: 993 }, { login: { user: 'username', password: 'password' } }),
  );
}

function openSmtp(cfg: MailConfig, ctx: MailCallCtx): SmtpClient {
  return new SmtpClient(
    ctx.connect({ hostname: cfg.smtpHost, port: 587 }, { login: { user: 'username', password: 'password' } }),
  );
}

async function listMailboxesOnClient(c: ImapClient): Promise<Mail1Mailbox[]> {
  const res = await c.command('LIST "" "*"');
  return parseListResponses(res.untagged);
}

function findSpecialMailboxName(boxes: readonly Mail1Mailbox[], role: Mail1Mailbox['specialUse'], fallback: string): string {
  const hit = boxes.find((b) => b.specialUse === role);
  return hit ? hit.id : fallback;
}

/* ---- Exported Contract Handlers ---- */

export async function verifyMail(cfg: MailConfig, ctx: MailCallCtx): Promise<void> {
  const imap = openImap(cfg, ctx);
  try {
    await imap.command('NOOP');
  } finally {
    await imap.logoutAndClose();
  }
  const smtp = ctx.connect(
    { hostname: cfg.smtpHost, port: 587 },
    { login: { user: 'username', password: 'password' } },
  );
  await smtp.opened;
  await smtp.closed;
}

export async function mailMailboxes(cfg: MailConfig, ctx: MailCallCtx): Promise<Mail1MailboxesOutput> {
  const c = openImap(cfg, ctx);
  try {
    const mailboxes = await listMailboxesOnClient(c);
    return { mailboxes };
  } finally {
    await c.logoutAndClose();
  }
}

export async function mailSearch(
  cfg: MailConfig,
  input: Mail1SearchInput,
  ctx: MailCallCtx,
): Promise<Mail1SearchOutput> {
  const mailbox = (input.mailboxId ?? 'INBOX').trim() || 'INBOX';
  rejectImapControl(mailbox, 'mailboxId');
  const limit = Math.min(100, Math.max(1, input.limit ?? 25));
  const beforeUid = input.cursor ? decodeSearchCursor(input.cursor) : undefined;

  const terms: string[] = [];
  if (input.from) {
    rejectImapControl(input.from, 'from');
    terms.push(`FROM ${imapQuote(input.from.trim())}`);
  }
  if (input.to) {
    rejectImapControl(input.to, 'to');
    terms.push(`TO ${imapQuote(input.to.trim())}`);
  }
  if (input.subject) {
    rejectImapControl(input.subject, 'subject');
    terms.push(`SUBJECT ${imapQuote(input.subject.trim())}`);
  }
  if (input.text) {
    rejectImapControl(input.text, 'text');
    terms.push(`TEXT ${imapQuote(input.text.trim())}`);
  }
  if (input.since) terms.push(`SINCE ${formatImapDate(input.since)}`);
  if (input.before) terms.push(`BEFORE ${formatImapDate(input.before)}`);
  if (input.unseen === true) terms.push('UNSEEN');
  else if (input.unseen === false) terms.push('SEEN');
  if (input.flagged === true) terms.push('FLAGGED');
  else if (input.flagged === false) terms.push('UNFLAGGED');
  if (terms.length === 0) terms.push('ALL');

  const c = openImap(cfg, ctx);
  try {
    await c.command(`EXAMINE ${imapQuote(mailbox)}`);
    const srch = await c.command(`UID SEARCH ${terms.join(' ')}`);
    let uids = parseSearchUids(srch.untagged).sort((a, b) => b - a);
    if (beforeUid !== undefined) uids = uids.filter((u) => u < beforeUid);

    const truncated = uids.length > limit;
    const pageUids = uids.slice(0, limit);
    if (pageUids.length === 0) return { messages: [], cursor: null, truncated: false };

    const fetched = await c.command(
      `UID FETCH ${pageUids.join(',')} (UID FLAGS BODYSTRUCTURE BODY.PEEK[HEADER.FIELDS (FROM TO SUBJECT DATE MESSAGE-ID)])`,
    );

    const byUid = new Map<number, Mail1MessageSummary>();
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
        hasAttachments: hasAttachmentsFromBodyStructure(item.line),
      });
    }

    const messages: Mail1MessageSummary[] = [];
    for (const uid of pageUids) {
      const m = byUid.get(uid);
      if (m) messages.push(m);
    }
    const lastUid = pageUids[pageUids.length - 1]!;
    return {
      messages,
      cursor: truncated ? encodeSearchCursor(lastUid) : null,
      truncated,
    };
  } finally {
    await c.logoutAndClose();
  }
}

export async function mailRead(cfg: MailConfig, input: Mail1ReadInput, ctx: MailCallCtx): Promise<Mail1ReadOutput> {
  const [mailbox, uid] = decodeMessageId(input.messageId);
  const maxChars = Math.min(24_000, Math.max(200, input.maxChars ?? 8_000));
  const c = openImap(cfg, ctx);
  try {
    await c.command(`EXAMINE ${imapQuote(mailbox)}`);
    const res = await c.command(`UID FETCH ${uid} (UID FLAGS BODY.PEEK[])`);
    const fetchItem = res.untagged.find((u) => /^\*\s+\d+\s+FETCH\b/i.test(u.line) && u.literals.length > 0);
    if (!fetchItem) throw new ModuleError('NOT_FOUND', 'Message not found.');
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
      ...(parsed.cc.length > 0 ? { cc: parsed.cc } : {}),
      date: parsed.date,
      seen: flags.seen,
      flagged: flags.flagged,
      text: clipped.text,
      truncated: clipped.truncated,
      attachments: parsed.attachments.map((a) => ({
        id: a.id,
        name: a.name,
        type: a.type,
        size: a.size,
      })),
    };
  } finally {
    await c.logoutAndClose();
  }
}

export async function mailAttachment(
  cfg: MailConfig,
  input: Mail1AttachmentInput,
  ctx: MailCallCtx,
): Promise<Mail1AttachmentOutput> {
  const [mailbox, uid] = decodeMessageId(input.messageId);
  const c = openImap(cfg, ctx);
  try {
    await c.command(`EXAMINE ${imapQuote(mailbox)}`);
    const res = await c.command(`UID FETCH ${uid} (UID BODY.PEEK[])`);
    const fetchItem = res.untagged.find((u) => /^\*\s+\d+\s+FETCH\b/i.test(u.line) && u.literals.length > 0);
    if (!fetchItem) throw new ModuleError('NOT_FOUND', 'Message not found.');
    const parsed = parseMimeMessage(extractLargestLiteral(fetchItem));
    const att =
      parsed.attachments.find((a) => a.id === input.attachmentId) ??
      parsed.attachments.find((a) => a.name.toLowerCase() === input.attachmentId.toLowerCase());
    if (!att) throw new ModuleError('NOT_FOUND', 'Attachment not found.');
    return {
      id: att.id,
      file: {
        name: att.name,
        type: att.type,
        bytes: att.bytes,
      },
    };
  } finally {
    await c.logoutAndClose();
  }
}

export async function mailDraft(
  cfg: MailConfig,
  input: Mail1DraftInput,
  ctx: MailCallCtx,
): Promise<Mail1DraftOutput> {
  const fromAddress = cfg.fromAddress?.trim() || 'draft@localhost.invalid';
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
    callId: ctx.call.id,
  });

  const c = openImap(cfg, ctx);
  try {
    const boxes = await listMailboxesOnClient(c);
    const draftsBox = findSpecialMailboxName(boxes, 'drafts', 'Drafts');
    const appended = await c.append(draftsBox, ['\\Draft', '\\Seen'], composed.raw);
    const draftId = appended.uid
      ? encodeMessageId(draftsBox, appended.uid)
      : `${draftsBox}:${ctx.call.id}`;
    return { draftId };
  } finally {
    await c.logoutAndClose();
  }
}

export async function mailMove(cfg: MailConfig, input: Mail1MoveInput, ctx: MailCallCtx): Promise<Mail1MoveOutput> {
  const [mailbox, uid] = decodeMessageId(input.messageId);
  const target = input.targetMailboxId.trim();
  rejectImapControl(target, 'targetMailboxId');
  const c = openImap(cfg, ctx);
  try {
    await c.command(`SELECT ${imapQuote(mailbox)}`);
    const res = await c.command(`UID MOVE ${uid} ${imapQuote(target)}`);
    let newUid = uid;
    for (const u of [...res.untagged, { line: res.okLine, literals: [] }]) {
      const m = /\[COPYUID\s+\d+\s+\d+\s+(\d+)\]/i.exec(u.line);
      if (m) {
        newUid = Number(m[1]);
        break;
      }
    }
    return { messageId: encodeMessageId(target, newUid), mailboxId: target };
  } finally {
    await c.logoutAndClose();
  }
}

export async function mailFlag(cfg: MailConfig, input: Mail1FlagInput, ctx: MailCallCtx): Promise<Mail1FlagOutput> {
  const [mailbox, uid] = decodeMessageId(input.messageId);
  const c = openImap(cfg, ctx);
  try {
    await c.command(`SELECT ${imapQuote(mailbox)}`);
    if (typeof input.seen === 'boolean') {
      await c.command(`UID STORE ${uid} ${input.seen ? '+FLAGS.SILENT' : '-FLAGS.SILENT'} (\\Seen)`);
    }
    if (typeof input.flagged === 'boolean') {
      await c.command(`UID STORE ${uid} ${input.flagged ? '+FLAGS.SILENT' : '-FLAGS.SILENT'} (\\Flagged)`);
    }
    return { updated: true };
  } finally {
    await c.logoutAndClose();
  }
}

export async function mailArchive(
  cfg: MailConfig,
  input: Mail1ArchiveInput,
  ctx: MailCallCtx,
): Promise<Mail1ArchiveOutput> {
  const [mailbox, uid] = decodeMessageId(input.messageId);
  const c = openImap(cfg, ctx);
  try {
    const boxes = await listMailboxesOnClient(c);
    const archiveBox = findSpecialMailboxName(boxes, 'archive', 'Archive');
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

export async function mailSend(cfg: MailConfig, input: Mail1SendInput, ctx: MailCallCtx): Promise<Mail1SendOutput> {
  const fromAddress = cfg.fromAddress?.trim();
  if (!fromAddress) {
    throw new ModuleError(
      'INVALID_INPUT',
      'Sender email address (fromAddress) must be configured in module settings before sending mail.',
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
    callId: ctx.call.id,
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
        const sentBox = findSpecialMailboxName(boxes, 'sent', 'Sent Messages');
        await imap.append(sentBox, ['\\Seen'], composed.raw);
      } finally {
        await imap.logoutAndClose();
      }
    } catch {
      // Best-effort Sent copy: never fail send after SMTP accepted delivery.
    }
  }

  return { sent: true, messageId: composed.messageId };
}

/** Owner choices for the `watch` job (MMP §A3.14 `ctx.job.fields`). */
export interface MailWatchOptions {
  /** Comma- or newline-separated mailbox names; default "INBOX". */
  readonly mailboxes?: unknown;
  /** Skip mailing-list and bulk mail (List-Id, Precedence: bulk/list/junk, Auto-Submitted); default true. */
  readonly skipBulk?: unknown;
}

const MAX_WATCHED_MAILBOXES = 10;
const MAX_WATCH_NOTIFICATIONS = 50;

/** Parses the owner's mailbox list: trimmed, de-duplicated, INBOX normalized, at most 10 names. */
export function parseWatchedMailboxes(raw: unknown): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const text = typeof raw === 'string' ? raw : '';
  for (const part of text.split(/[,\n]/)) {
    let name = part.trim();
    if (!name || name.length > 200 || /[\u0000-\u001f\u007f]/.test(name)) continue;
    if (name.toUpperCase() === 'INBOX') name = 'INBOX';
    if (seen.has(name)) continue;
    seen.add(name);
    out.push(name);
    if (out.length >= MAX_WATCHED_MAILBOXES) break;
  }
  return out.length > 0 ? out : ['INBOX'];
}

interface WatchBoxState {
  readonly uid: number;
  readonly uv: number | null;
}

export async function mailWatch(cfg: MailConfig, ctx: MailCallCtx, opts: MailWatchOptions = {}): Promise<void> {
  const prevState =
    ((await ctx.state.get()) as {
      mailLastUid?: number;
      mailUidValidity?: number;
      mailBoxes?: Record<string, { uid?: number; uv?: number | null }>;
    } | null) ?? {};
  const mailboxes = parseWatchedMailboxes(opts.mailboxes ?? 'INBOX');
  const skipBulk = opts.skipBulk !== false;
  const prevBoxes = prevState.mailBoxes && typeof prevState.mailBoxes === 'object' ? prevState.mailBoxes : {};
  const readBox = (name: string): WatchBoxState => {
    if (name === 'INBOX')
      return {
        uid: typeof prevState.mailLastUid === 'number' ? prevState.mailLastUid : 0,
        uv: typeof prevState.mailUidValidity === 'number' ? prevState.mailUidValidity : null,
      };
    const b = Object.hasOwn(prevBoxes, name) ? prevBoxes[name] : undefined;
    return { uid: typeof b?.uid === 'number' ? b.uid : 0, uv: typeof b?.uv === 'number' ? b.uv : null };
  };
  const next = new Map<string, WatchBoxState>();
  let notified = 0;

  const c = openImap(cfg, ctx);
  try {
    for (const mailbox of mailboxes) {
      const prev = readBox(mailbox);
      let lastUid = prev.uid;
      let ex: Awaited<ReturnType<typeof c.command>>;
      try {
        ex = await c.command(`EXAMINE ${imapQuote(mailbox)}`);
      } catch (err) {
        // A mailbox that is gone or misspelled is skipped; INBOX failing is a real error.
        if (mailbox === 'INBOX') throw err;
        if (prev.uid > 0) next.set(mailbox, prev);
        continue;
      }
      let uidValidity: number | null = null;
      for (const u of ex.untagged) {
        const m = /\[UIDVALIDITY\s+(\d+)\]/i.exec(u.line);
        if (m) {
          uidValidity = Number(m[1]);
          break;
        }
      }
      const srch = await c.command('UID SEARCH ALL');
      const uids = parseSearchUids(srch.untagged).sort((a, b) => a - b);
      const maxUid = uids.length > 0 ? uids[uids.length - 1]! : 0;

      // Baseline silently on first run or UIDVALIDITY reset
      if (lastUid === 0 || (prev.uv !== null && uidValidity !== null && prev.uv !== uidValidity)) {
        next.set(mailbox, { uid: maxUid, uv: uidValidity ?? prev.uv });
        continue;
      }

      const room = MAX_WATCH_NOTIFICATIONS - notified;
      const newUids = uids.filter((u) => u > lastUid).slice(0, Math.max(0, room));
      if (newUids.length > 0) {
        const bulkByUid = new Map<number, boolean>();
        if (skipBulk) {
          const hdrRes = await c.command(
            `UID FETCH ${newUids.join(',')} (UID BODY.PEEK[HEADER.FIELDS (LIST-ID PRECEDENCE AUTO-SUBMITTED)])`,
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
            await ctx.notify(encodeMessageId(mailbox, uid), { kind: 'mail@1' });
            notified += 1;
          }
          if (uid > lastUid) lastUid = uid;
        }
      }
      next.set(mailbox, { uid: lastUid, uv: uidValidity ?? prev.uv });
    }

    const inbox = next.get('INBOX');
    const { mailLastUid: _u, mailUidValidity: _v, mailBoxes: _b, ...rest } = prevState;
    const others: Record<string, { uid: number; uv: number | null }> = {};
    for (const [name, st] of next) if (name !== 'INBOX') others[name] = { uid: st.uid, uv: st.uv };
    await ctx.state.set({
      ...rest,
      ...(inbox ? { mailLastUid: inbox.uid, ...(inbox.uv ? { mailUidValidity: inbox.uv } : {}) } : {}),
      ...(Object.keys(others).length > 0 ? { mailBoxes: others } : {}),
    });
  } finally {
    await c.logoutAndClose();
  }
}

export { normalizeIsoDate };
