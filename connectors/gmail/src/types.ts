/** Local contract and harness types matching `providers/sdk/contracts.ts` (`mail@1` + `watch@1`). */

export type NativeId = string;
export type JsonValue =
  | null
  | boolean
  | number
  | string
  | Array<JsonValue>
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

export interface MailCapabilities {
  supportsSend: boolean;
  supportsDrafts: boolean;
  supportsMove: boolean;
  supportsFlags: boolean;
  supportsArchive: boolean;
  supportsAttachmentsRead: boolean;
  supportsAttachmentsSend: boolean;
  supportsThreading: boolean;
  supportsLabels: boolean;
  supportsWatch: boolean;
}

export interface WatchCapabilities {
  supportsWatch: boolean;
  minIntervalMinutes: number;
  supportsBulkSignals: boolean;
  supportsCursorReset: boolean;
}

export interface MailMailbox {
  id?: NativeId | null;
  name: string;
  specialUse?: string | null;
}

export interface MailSummary {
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
}

export interface MailAttachmentMeta {
  index: number;
  filename: string;
  mimeType: string;
  size: number;
}

export type MailListMailboxesRequest = Record<string, never>;
export interface MailListMailboxesResponse {
  mailboxes: MailMailbox[];
}

export interface MailSearchRequest {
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
}

export interface MailSearchResponse {
  mailbox: string;
  messages: MailSummary[];
  truncated?: boolean | null;
  nextCursor?: string | null;
}

export interface MailReadRequest {
  messageId: NativeId;
  maxChars?: number | null;
}

export interface MailReadResponse {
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
}

export interface MailAttachmentRequest {
  messageId: NativeId;
  attachmentIndex?: number | null;
  filename?: string | null;
}

export interface MailAttachmentResponse {
  filename: string;
  mimeType: string;
  size: number;
  payload: BinaryPayloadRef;
}

export interface MailComposeRequest {
  to?: string[];
  cc?: string[];
  bcc?: string[];
  subject?: string | null;
  text?: string | null;
  replyToMessageId?: string | null;
  attachments?: BinaryPayloadRef[];
}

export interface MailDraftResponse {
  saved: boolean;
  mailbox: string;
  messageIdHeader: string;
  to: string[];
  subject: string;
  draftId?: NativeId | null;
}

export interface MailSendResponse {
  sent: boolean;
  messageIdHeader: string;
  recipientCount: number;
}

export interface MailMoveRequest {
  messageId: NativeId;
  destinationMailbox: NativeId;
}

export interface MailMoveResponse {
  moved: boolean;
  fromMailbox: string;
  toMailbox: string;
  newMessageId?: NativeId | null;
}

export interface MailFlagRequest {
  messageId: NativeId;
  seen?: boolean | null;
  flagged?: boolean | null;
}

export interface MailFlagResponse {
  updated: boolean;
  id: NativeId;
  seen?: boolean | null;
  flagged?: boolean | null;
}

export interface MailArchiveRequest {
  messageId: NativeId;
}

export interface MailArchiveResponse {
  archived: boolean;
  fromMailbox: string;
  toMailbox: string;
  newMessageId?: NativeId | null;
}

export type WatchItemKind = "mail" | "custom" | "calendar" | "contacts" | "file";

export interface WatchFilterSignals {
  listHeader?: boolean | null;
  bulkPrecedence?: boolean | null;
  autoSubmitted?: boolean | null;
}

export interface WatchEventItem {
  id: NativeId;
  kind?: WatchItemKind | null;
  scope?: string | null;
  signals?: WatchFilterSignals | null;
}

export interface WatchPollRequest {
  cursor?: JsonValue | null;
  maxItems?: number | null;
}

export interface WatchPollResponse {
  cursor: JsonValue;
  items?: WatchEventItem[];
  reset?: boolean | null;
}

export interface SecretAccessor {
  readonly mode: "sealed" | "process";
  get(key: string): string | undefined;
  require(key: string): string;
  keys(): string[];
}

export interface CallContext {
  signal: AbortSignal;
  access: "read" | "write";
  secretMode: "sealed" | "process";
  secrets: SecretAccessor;
  downloadStreamId?: number;
  readBinaryIn?: () => Promise<Uint8Array>;
  writeBinaryOut?: (
    chunks: AsyncIterable<Uint8Array> | Iterable<Uint8Array> | Uint8Array,
  ) => Promise<number>;
}
