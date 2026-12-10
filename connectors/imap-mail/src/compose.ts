/**
 * RFC 5322 composition, header-injection guards, strict address validation,
 * and MailComposer building (reusing P0 T4 `mail_compose.ts` + Rust `smtp.rs` parity).
 */

import { Buffer } from "node:buffer";
import MailComposer from "nodemailer/lib/mail-composer/index.js";
import { invalidInput } from "./errors.ts";
import { hasControlChar } from "./text.ts";

export interface MailAttachmentInput {
  filename: string;
  content: Uint8Array | string;
  contentType?: string;
}

export interface ComposeMail {
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  text: string;
  inReplyTo?: string;
  references?: string;
  attachments?: MailAttachmentInput[];
}

/**
 * Matches Rust `reject_header_injection` in `backend/src/connectors/icloud/mail/smtp.rs:165-173`:
 * rejects CR, LF, or any Unicode control character (U+0000..U+001F, U+007F..U+009F).
 */
export function rejectHeaderInjection(value: string, field: string): void {
  if (hasControlChar(value)) {
    throw invalidInput(`\`${field}\` must not contain control characters or line breaks`);
  }
}

/**
 * Validates a mailbox string (`user@domain` or `Display Name <user@domain>`) matching
 * `lettre::Mailbox::parse` so invalid addresses fail locally with `INVALID_INPUT`.
 */
export function parseAndValidateEmail(raw: string, field: string): { email: string; domain: string } {
  rejectHeaderInjection(raw, field);
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 320) {
    throw invalidInput(
      field === "from"
        ? "Invalid sender email address"
        : `Invalid recipient email address in \`${field}\``,
    );
  }
  let email = trimmed;
  if (trimmed.includes("<") || trimmed.includes(">")) {
    const m = trimmed.match(/^[^<>]*<([^<>\s]+)>$/);
    if (!m) {
      throw invalidInput(
        field === "from"
          ? "Invalid sender email address"
          : `Invalid recipient email address in \`${field}\``,
      );
    }
    email = m[1];
  }
  if (/\s/.test(email)) {
    throw invalidInput(
      field === "from"
        ? "Invalid sender email address"
        : `Invalid recipient email address in \`${field}\``,
    );
  }
  const atIdx = email.indexOf("@");
  if (atIdx <= 0 || atIdx !== email.lastIndexOf("@") || atIdx === email.length - 1) {
    throw invalidInput(
      field === "from"
        ? "Invalid sender email address"
        : `Invalid recipient email address in \`${field}\``,
    );
  }
  const local = email.slice(0, atIdx);
  const domain = email.slice(atIdx + 1).toLowerCase();
  if (local.length > 64 || domain.length > 253) {
    throw invalidInput(
      field === "from"
        ? "Invalid sender email address"
        : `Invalid recipient email address in \`${field}\``,
    );
  }
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/.test(domain)) {
    throw invalidInput(
      field === "from"
        ? "Invalid sender email address"
        : `Invalid recipient email address in \`${field}\``,
    );
  }
  return { email, domain };
}

export function generateMessageId(fromAddr: string): string {
  const { domain } = parseAndValidateEmail(fromAddr, "from");
  return `<${crypto.randomUUID()}@${domain}>`;
}

export function normalizeRawMessageId(raw: string): string {
  const trimmed = raw.trim();
  if (/\s/.test(trimmed)) {
    throw invalidInput("`replyToMessageId` must be a message handle or RFC 5322 Message-ID");
  }
  rejectHeaderInjection(trimmed, "replyToMessageId");
  const stripped = trimmed.replace(/^<+|>+$/g, "");
  if (stripped.length === 0) {
    throw invalidInput("`replyToMessageId` must be a message handle or RFC 5322 Message-ID");
  }
  return `<${stripped}>`;
}

export function validateCompose(
  fromAddr: string,
  compose: ComposeMail,
  requireTo: boolean,
): { messageId: string } {
  const { domain } = parseAndValidateEmail(fromAddr, "from");
  rejectHeaderInjection(compose.subject, "subject");

  if (requireTo && compose.to.length === 0) {
    throw invalidInput("`to` must include at least one recipient email address");
  }
  const totalRecipients = compose.to.length + compose.cc.length + compose.bcc.length;
  if (totalRecipients > 50) {
    throw invalidInput("At most 50 total recipients are allowed");
  }
  for (const addr of compose.to) parseAndValidateEmail(addr, "to");
  for (const addr of compose.cc) parseAndValidateEmail(addr, "cc");
  for (const addr of compose.bcc) parseAndValidateEmail(addr, "bcc");

  if (Array.from(compose.subject).length > 500) {
    throw invalidInput("`subject` must be text up to 500 characters");
  }
  if (requireTo && compose.subject.trim().length === 0) {
    throw invalidInput("`subject` is required");
  }
  if (Array.from(compose.text).length > 64_000) {
    throw invalidInput("`text` must be plain text up to 64000 characters");
  }
  if (requireTo && compose.text.trim().length === 0) {
    throw invalidInput("`text` is required");
  }
  if (compose.inReplyTo !== undefined) {
    rejectHeaderInjection(compose.inReplyTo, "replyToMessageId");
  }
  if (compose.references !== undefined) {
    rejectHeaderInjection(compose.references, "references");
  }
  if (compose.attachments) {
    for (const att of compose.attachments) {
      rejectHeaderInjection(att.filename, "attachment.filename");
    }
  }

  return { messageId: `<${crypto.randomUUID()}@${domain}>` };
}

export function toNodemailerOptions(
  fromAddr: string,
  compose: ComposeMail,
  messageId: string,
) {
  return {
    from: fromAddr,
    to: compose.to.length > 0 ? compose.to : undefined,
    cc: compose.cc.length > 0 ? compose.cc : undefined,
    bcc: compose.bcc.length > 0 ? compose.bcc : undefined,
    subject: compose.subject,
    text: compose.text,
    messageId,
    inReplyTo: compose.inReplyTo,
    references: compose.references,
    disableFileAccess: true,
    disableUrlAccess: true,
    attachments: compose.attachments && compose.attachments.length > 0
      ? compose.attachments.map((a) => ({
        filename: a.filename,
        content: typeof a.content === "string" ? a.content : Buffer.from(a.content),
        contentType: a.contentType,
      }))
      : undefined,
  };
}

/**
 * Builds an RFC 5322 MIME message using nodemailer's MailComposer.
 * Set `keepBcc: true` for IMAP Drafts so Bcc headers are preserved;
 * set `keepBcc: false` for SMTP wire transmission (Bcc stripped from headers).
 */
export async function buildRfc5322(
  fromAddr: string,
  compose: ComposeMail,
  opts: { requireTo: boolean; keepBcc: boolean; messageId?: string },
): Promise<{ raw: Uint8Array; messageId: string }> {
  const validated = validateCompose(fromAddr, compose, opts.requireTo);
  const messageId = opts.messageId ?? validated.messageId;
  const mailOpts = toNodemailerOptions(fromAddr, compose, messageId);

  const composer = new MailComposer(mailOpts);
  const mimeNode = composer.compile();
  if (opts.keepBcc) {
    mimeNode.keepBcc = true;
  }
  const buf: Buffer = await mimeNode.build();
  return { raw: new Uint8Array(buf), messageId };
}
