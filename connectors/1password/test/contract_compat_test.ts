/**
 * Compile-time compatibility verification between the self-contained
 * `connectors/1password` types and the canonical generated contract
 * (`sdk/contracts.ts`) + runtime harness shape (`CallContext` / `ProviderModule`).
 */

import type {
  ContractHandlers,
  VaultV1Operations,
} from "../../../sdk/contracts.ts";
import { createVaultProvider } from "../src/main.ts";
import type {
  AccessKind,
  HostApi,
  InitContext,
  SecretAccessor,
  SecretMode,
  VaultArchiveItemRequest,
  VaultArchiveItemResponse,
  VaultCreateItemRequest,
  VaultGetItemRequest,
  VaultItemMetadata,
  VaultListItemsRequest,
  VaultListItemsResponse,
  VaultListVaultsRequest,
  VaultListVaultsResponse,
  VaultOtpRequest,
  VaultOtpResponse,
  VaultRevealRequest,
  VaultRevealResponse,
  VaultUpdateItemRequest,
} from "../src/types.ts";

// Mirrors `CallContext` and `ProviderModule` from Memore core `providers/runtime/harness.ts`.
interface RuntimeCallContext {
  signal: AbortSignal;
  access: AccessKind;
  secretMode: SecretMode;
  secrets: SecretAccessor;
  config: unknown;
  binaryIn?: ReadableStream<Uint8Array>;
  downloadStreamId?: number;
  readBinaryIn(): Promise<Uint8Array>;
  writeBinaryOut(
    chunks: AsyncIterable<Uint8Array> | Iterable<Uint8Array> | Uint8Array,
  ): Promise<number>;
  host: HostApi;
}

type RuntimeProviderHandler = (
  args: unknown,
  ctx: RuntimeCallContext,
) => Promise<unknown> | unknown;

interface RuntimeProviderModule {
  name?: string;
  capabilities?: string[];
  init?(ctx: InitContext): Promise<void> | void;
  call?(method: string, args: unknown, ctx: RuntimeCallContext): Promise<unknown> | unknown;
  handlers?: Record<string, RuntimeProviderHandler>;
  watch?(cursor: string | null, ctx: RuntimeCallContext): Promise<unknown> | unknown;
  shutdown?(): Promise<void> | void;
}

// Verify provider module conforms to harness.ts ProviderModule.
const _provider: RuntimeProviderModule = createVaultProvider();

// Verify every vault@1 contract operation is present and signature-compatible.
type ExpectedHandlers = ContractHandlers<VaultV1Operations, RuntimeCallContext>;

type _CheckVaults = ExpectedHandlers["vault.vaults"] extends
  (req: VaultListVaultsRequest, ctx: RuntimeCallContext) => Promise<VaultListVaultsResponse> | VaultListVaultsResponse
  ? true
  : never;
type _CheckItems = ExpectedHandlers["vault.items"] extends
  (req: VaultListItemsRequest, ctx: RuntimeCallContext) => Promise<VaultListItemsResponse> | VaultListItemsResponse
  ? true
  : never;
type _CheckItem = ExpectedHandlers["vault.item"] extends
  (req: VaultGetItemRequest, ctx: RuntimeCallContext) => Promise<VaultItemMetadata> | VaultItemMetadata
  ? true
  : never;
type _CheckReveal = ExpectedHandlers["vault.reveal"] extends
  (req: VaultRevealRequest, ctx: RuntimeCallContext) => Promise<VaultRevealResponse> | VaultRevealResponse
  ? true
  : never;
type _CheckOtp = ExpectedHandlers["vault.otp"] extends
  (req: VaultOtpRequest, ctx: RuntimeCallContext) => Promise<VaultOtpResponse> | VaultOtpResponse
  ? true
  : never;
type _CheckCreate = ExpectedHandlers["vault.create"] extends
  (req: VaultCreateItemRequest, ctx: RuntimeCallContext) => Promise<VaultItemMetadata> | VaultItemMetadata
  ? true
  : never;
type _CheckUpdate = ExpectedHandlers["vault.update"] extends
  (req: VaultUpdateItemRequest, ctx: RuntimeCallContext) => Promise<VaultItemMetadata> | VaultItemMetadata
  ? true
  : never;
type _CheckArchive = ExpectedHandlers["vault.archive"] extends
  (req: VaultArchiveItemRequest, ctx: RuntimeCallContext) => Promise<VaultArchiveItemResponse> | VaultArchiveItemResponse
  ? true
  : never;

const _assertions: [
  _CheckVaults,
  _CheckItems,
  _CheckItem,
  _CheckReveal,
  _CheckOtp,
  _CheckCreate,
  _CheckUpdate,
  _CheckArchive,
] = [true, true, true, true, true, true, true, true];

Deno.test("provider exposes all 8 vault@1 handlers and never exposes delete", () => {
  const keys = Object.keys(_provider.handlers ?? {}).sort();
  const expected = [
    "vault.archive",
    "vault.create",
    "vault.item",
    "vault.items",
    "vault.otp",
    "vault.reveal",
    "vault.update",
    "vault.vaults",
  ];
  if (JSON.stringify(keys) !== JSON.stringify(expected)) {
    throw new Error(`unexpected handler keys: ${JSON.stringify(keys)}`);
  }
  if (_assertions.length !== 8) {
    throw new Error("type check tuple mismatch");
  }
});
