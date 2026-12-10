/**
 * Local contract & worker runtime type definitions matching
 * `providers/sdk/contracts.ts` (`mail@1`, `watch@1`) and `providers/runtime/harness.ts`.
 * Kept self-contained inside the package so relative imports never escape package root.
 */

export type NativeId = string;
export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

export type ProviderErrorCode =
  | "INVALID_INPUT"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "RATE_LIMITED"
  | "UNSUPPORTED"
  | "PAYLOAD_TOO_LARGE"
  | "NOT_CONFIGURED"
  | "MISSING_SECRET"
  | "SOURCE_UNAVAILABLE"
  | "UNAVAILABLE"
  | "INTERNAL";

export type BinaryPayloadRef =
  | {
    kind: "stream";
    streamId: number;
    mimeType: string;
    filename?: string | null;
    sizeBytes?: number | null;
    sha256?: string | null;
  }
  | {
    kind: "inline";
    dataBase64: string;
    mimeType: string;
    filename?: string | null;
    sizeBytes?: number | null;
  };

export type MailMailbox = {
  id?: NativeId | null;
  name: string;
  specialUse?: string | null;
};

export type MailListMailboxesRequest = Record<string, never>;
export type MailListMailboxesResponse = {
  mailboxes: MailMailbox[];
};

export type MailSearchRequest = {
  mailbox?: NativeId | null;
  from?: string | null;
  to?: string | null;
  subject?: string | null;
  text?: string | null;
  since?: string | null;
  before?: string | null;
  unseen?: boolean | null;
  flagged?: boolean | null;
  limit?: number | null;
  cursor?: string | null;
};

export type MailSummary = {
  id: NativeId;
  uid?: number | null;
  mailbox: string;
  from: string[];
  to: string[];
  subject: string;
  date?: string | null;
  flags: string[];
  size: number;
  snippet: string;
};

export type MailSearchResponse = {
  mailbox: string;
  messages: MailSummary[];
  truncated?: boolean | null;
  nextCursor?: string | null;
};

export type MailReadRequest = {
  messageId: NativeId;
  maxChars?: number | null;
};

export type MailAttachmentMeta = {
  index: number;
  filename: string;
  mimeType: string;
  size: number;
};

export type MailReadResponse = {
  id: NativeId;
  uid?: number | null;
  mailbox: string;
  from: string[];
  to: string[];
  cc?: string[];
  replyTo?: string[];
  subject: string;
  date?: string | null;
  messageIdHeader?: string | null;
  inReplyTo?: string | null;
  flags: string[];
  size: number;
  text: string;
  bodyTruncated?: boolean | null;
  attachments: MailAttachmentMeta[];
};

export type MailAttachmentRequest = {
  messageId: NativeId;
  attachmentIndex?: number | null;
  filename?: string | null;
};

export type MailAttachmentResponse = {
  filename: string;
  mimeType: string;
  size: number;
  payload: BinaryPayloadRef;
};

export type MailComposeRequest = {
  to?: string[];
  cc?: string[];
  bcc?: string[];
  subject?: string | null;
  text?: string | null;
  replyToMessageId?: string | null;
  attachments?: BinaryPayloadRef[];
};

export type MailDraftResponse = {
  saved: boolean;
  mailbox: string;
  messageIdHeader: string;
  to: string[];
  subject: string;
  draftId?: NativeId | null;
};

export type MailSendResponse = {
  sent: boolean;
  messageIdHeader: string;
  recipientCount: number;
};

export type MailMoveRequest = {
  messageId: NativeId;
  destinationMailbox: NativeId;
};

export type MailMoveResponse = {
  moved: boolean;
  fromMailbox: string;
  toMailbox: string;
  newMessageId?: NativeId | null;
};

export type MailFlagRequest = {
  messageId: NativeId;
  seen?: boolean | null;
  flagged?: boolean | null;
};

export type MailFlagResponse = {
  updated: boolean;
  id: NativeId;
  seen?: boolean | null;
  flagged?: boolean | null;
};

export type MailArchiveRequest = {
  messageId: NativeId;
};

export type MailArchiveResponse = {
  archived: boolean;
  fromMailbox: string;
  toMailbox: string;
  newMessageId?: NativeId | null;
};

export type WatchItemKind = "mail" | "custom" | "calendar" | "contacts" | "file";

export type WatchFilterSignals = {
  listHeader?: boolean | null;
  bulkPrecedence?: boolean | null;
  autoSubmitted?: boolean | null;
};

export type WatchEventItem = {
  id: NativeId;
  kind?: WatchItemKind | null;
  scope?: string | null;
  signals?: WatchFilterSignals | null;
};

export type WatchPollRequest = {
  cursor?: JsonValue | null;
  maxItems?: number | null;
};

export type WatchPollResponse = {
  cursor: JsonValue;
  items: WatchEventItem[];
  reset?: boolean | null;
};

export type MailChangeItem = {
  id: NativeId;
  bulk: boolean;
  autoReply: boolean;
};

export type MailChangesResponse = {
  cursor: JsonValue;
  changes: MailChangeItem[];
  reset?: boolean | null;
};

export interface ImapMailConfig {
  /** Preset name ("icloud" or "generic"). Defaults to "icloud" when no hosts are given. */
  preset?: "icloud" | "generic";
  imapHost?: string;
  imapPort?: number;
  /** Implicit TLS on IMAP connection (default true, port 993). Set false only for loopback tests. */
  imapTls?: boolean;
  smtpHost?: string;
  smtpPort?: number;
  /** Require STARTTLS on SMTP connection (default true, port 587). Set false only for loopback tests. */
  smtpStarttls?: boolean;
  /** Implicit TLS on SMTP (default false; port 587 uses STARTTLS). */
  smtpSecure?: boolean;
  /** Optional explicit HTTP CONNECT proxy URL; otherwise reads HTTPS_PROXY/HTTP_PROXY env when allowed. */
  proxyUrl?: string | null;
  /** Optional PEM CA bundle for custom TLS endpoints (tests / self-hosted CAs). */
  tlsCa?: string;
  /** Domains eligible for Apple-style local-part login retry on auth rejection. */
  localPartFallbackDomains?: string[];
}

export interface SecretAccessor {
  readonly mode: "sealed" | "process";
  get(key: string): string | undefined;
  require(key: string): string;
  keys(): string[];
}

export interface HostApi {
  fetch(req: {
    method: string;
    url: string;
    headers?: Record<string, string>;
    body?: string;
  }): Promise<{ status: number; headers: Record<string, string>; body: string }>;
  log(
    level: "debug" | "info" | "warn" | "error",
    message: string,
    fields?: Record<string, unknown>,
  ): Promise<void>;
}

export interface InitContext {
  accountId: string;
  instanceId: string;
  packageHash: string;
  secretMode: "sealed" | "process";
  secrets: SecretAccessor;
  config: unknown;
  host: HostApi;
}

export interface CallContext {
  signal: AbortSignal;
  access: "read" | "write";
  secretMode: "sealed" | "process";
  secrets: SecretAccessor;
  binaryIn?: ReadableStream<Uint8Array>;
  downloadStreamId?: number;
  readBinaryIn(): Promise<Uint8Array>;
  writeBinaryOut(
    chunks: AsyncIterable<Uint8Array> | Iterable<Uint8Array> | Uint8Array,
  ): Promise<number>;
  host: HostApi;
}

export type ProviderHandler = (args: unknown, ctx: CallContext) => Promise<unknown> | unknown;

export interface ProviderModule {
  name?: string;
  capabilities?: string[];
  init?(ctx: InitContext): Promise<void> | void;
  call?(method: string, args: unknown, ctx: CallContext): Promise<unknown> | unknown;
  handlers?: Record<string, ProviderHandler>;
  watch?(cursor: string | null, ctx: CallContext): Promise<unknown> | unknown;
  shutdown?(): Promise<void> | void;
}
