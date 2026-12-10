/**
 * Self-contained `vault@1` contract and runtime types for the 1Password provider package.
 *
 * Kept inside the package directory so `validate_source_imports` passes without escaping
 * the package root. `test/contract_compat_test.ts` statically verifies exact assignability
 * against `providers/sdk/contracts.ts` and `providers/runtime/harness.ts`.
 */

export type NativeId = string;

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

export interface VaultRef {
  id: NativeId;
  name: string;
}

export type VaultCreateCategory =
  | "login"
  | "password"
  | "secure_note"
  | "api_credential";

export type VaultFieldWriteType =
  | "text"
  | "password"
  | "concealed"
  | "url"
  | "email"
  | "otp"
  | "notes";

export interface VaultFieldWrite {
  label: string;
  value: string;
  type?: VaultFieldWriteType | null;
  section?: string | null;
}

export type GeneratePasswordSpec = boolean | string;

export interface VaultItemSummary {
  id: NativeId;
  title: string;
  category: string;
  vault: VaultRef;
  tags?: string[];
  urls?: string[];
  updatedAt?: string | null;
}

export interface VaultFieldMeta {
  id?: string | null;
  label: string;
  type: string;
  purpose?: string | null;
  section?: string | null;
  concealed: boolean;
  hasValue: boolean;
}

export interface VaultItemMetadata {
  id: NativeId;
  title: string;
  category: string;
  vault: VaultRef;
  tags?: string[];
  urls?: string[];
  createdAt?: string | null;
  updatedAt?: string | null;
  hasOtp: boolean;
  fields: VaultFieldMeta[];
}

export interface VaultRevealedField {
  id?: string | null;
  label: string;
  type: string;
  section?: string | null;
  value: string;
}

export type VaultListVaultsRequest = Record<string, never>;

export interface VaultListVaultsResponse {
  vaults: VaultRef[];
}

export interface VaultListItemsRequest {
  vault?: string | null;
  category?: string | null;
  query?: string | null;
  limit?: number | null;
}

export interface VaultListItemsResponse {
  items: VaultItemSummary[];
  total: number;
  truncated?: boolean | null;
}

export interface VaultGetItemRequest {
  vault: string;
  item: string;
}

export interface VaultRevealRequest {
  vault: string;
  item: string;
  field: string;
  section?: string | null;
}

export interface VaultRevealResponse {
  itemId: NativeId;
  vaultId: NativeId;
  field: VaultRevealedField;
}

export interface VaultOtpRequest {
  vault: string;
  item: string;
}

export interface VaultOtpResponse {
  itemId: NativeId;
  vault: string;
  code: string;
}

export interface VaultCreateItemRequest {
  vault: string;
  category: VaultCreateCategory;
  title: string;
  url?: string | null;
  tags?: string[];
  fields?: VaultFieldWrite[];
  generatePassword?: GeneratePasswordSpec | null;
}

export interface VaultUpdateItemRequest {
  vault: string;
  item: string;
  title?: string | null;
  url?: string | null;
  tags?: string[] | null;
  fields?: VaultFieldWrite[];
  generatePassword?: GeneratePasswordSpec | null;
}

export interface VaultArchiveItemRequest {
  vault: string;
  item: string;
}

export interface VaultArchiveItemResponse {
  archived: boolean;
  itemId: NativeId;
  vault: string;
}

export type SecretMode = "sealed" | "process";
export type AccessKind = "read" | "write";

export interface SecretAccessor {
  readonly mode: SecretMode;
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
  secretMode: SecretMode;
  secrets: SecretAccessor;
  config: unknown;
  host: HostApi;
}

export interface CallContext {
  signal: AbortSignal;
  access: AccessKind;
  secretMode: SecretMode;
  secrets: SecretAccessor;
  binaryIn?: ReadableStream<Uint8Array>;
  downloadStreamId?: number;
  readBinaryIn(): Promise<Uint8Array>;
  writeBinaryOut(
    chunks: AsyncIterable<Uint8Array> | Iterable<Uint8Array> | Uint8Array,
  ): Promise<number>;
  host: HostApi;
}

export type ProviderHandler = (
  args: unknown,
  ctx: CallContext,
) => Promise<unknown> | unknown;

export interface ProviderModule {
  name?: string;
  capabilities?: string[];
  init?(ctx: InitContext): Promise<void> | void;
  call?(method: string, args: unknown, ctx: CallContext): Promise<unknown> | unknown;
  handlers?: Record<string, ProviderHandler>;
  watch?(cursor: string | null, ctx: CallContext): Promise<unknown> | unknown;
  shutdown?(): Promise<void> | void;
}
