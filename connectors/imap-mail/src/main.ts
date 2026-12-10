/**
 * Memore `mail@1` + `watch@1` built-in provider (`imap-mail`).
 * Generic IMAP 993 TLS + SMTP 587 STARTTLS, with iCloud as the default preset.
 */

import { ImapMailEngine } from "./imap_client.ts";
import type {
  CallContext,
  InitContext,
  JsonValue,
  MailArchiveRequest,
  MailAttachmentRequest,
  MailComposeRequest,
  MailFlagRequest,
  MailMoveRequest,
  MailReadRequest,
  MailSearchRequest,
  ProviderModule,
  WatchPollRequest,
} from "./types.ts";

let engine = new ImapMailEngine({});

function parseStringCursor(raw: string | null): JsonValue | null {
  if (raw === null || raw.trim().length === 0) return null;
  try {
    return JSON.parse(raw) as JsonValue;
  } catch {
    return raw;
  }
}

const provider: ProviderModule = {
  name: "imap-mail",
  capabilities: ["mail@1", "watch@1"],

  init(ctx: InitContext): void {
    engine = new ImapMailEngine(ctx.config);
  },

  handlers: {
    "mail.mailboxes": (_args: unknown, ctx: CallContext) => {
      return engine.mailboxes(ctx);
    },

    "mail.search": (args: unknown, ctx: CallContext) => {
      return engine.search((args ?? {}) as MailSearchRequest, ctx);
    },

    "mail.read": (args: unknown, ctx: CallContext) => {
      return engine.read((args ?? {}) as MailReadRequest, ctx);
    },

    "mail.attachment": (args: unknown, ctx: CallContext) => {
      return engine.attachment((args ?? {}) as MailAttachmentRequest, ctx);
    },

    "mail.draft": (args: unknown, ctx: CallContext) => {
      return engine.draft((args ?? {}) as MailComposeRequest, ctx);
    },

    "mail.send": (args: unknown, ctx: CallContext) => {
      return engine.send((args ?? {}) as MailComposeRequest, ctx);
    },

    "mail.move": (args: unknown, ctx: CallContext) => {
      return engine.move((args ?? {}) as MailMoveRequest, ctx);
    },

    "mail.flag": (args: unknown, ctx: CallContext) => {
      return engine.flag((args ?? {}) as MailFlagRequest, ctx);
    },

    "mail.archive": (args: unknown, ctx: CallContext) => {
      return engine.archive((args ?? {}) as MailArchiveRequest, ctx);
    },

    "watch.poll": (args: unknown, ctx: CallContext) => {
      return engine.watchPoll((args ?? {}) as WatchPollRequest, ctx);
    },

    "mail.changes": (args: unknown, ctx: CallContext) => {
      return engine.changes((args ?? {}) as WatchPollRequest, ctx);
    },
  },

  watch(cursor: string | null, ctx: CallContext) {
    return engine.watchPoll({ cursor: parseStringCursor(cursor) }, ctx);
  },

  async shutdown(): Promise<void> {
    await engine.shutdown();
  },
};

export default provider;
