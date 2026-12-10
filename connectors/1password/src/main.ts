/**
 * Memore `vault@1` provider for 1Password Service Accounts (`@1password/sdk@0.6.0`).
 *
 * Implements every `vault.*` contract method:
 *   - `vault.vaults`
 *   - `vault.items`
 *   - `vault.item`    (metadata only; all field values & OTP codes stripped)
 *   - `vault.reveal`  (single item + single field)
 *   - `vault.otp`     (live TOTP code)
 *   - `vault.create`  (with optional `generatePassword` recipe)
 *   - `vault.update`  (with Passkey/Unsupported guard + optional `generatePassword`)
 *   - `vault.archive` (reversible archive only; permanent delete does not exist)
 *
 * The service account token arrives as process secret `token` via `ctx.secrets`.
 * All SDK network calls go through the egress proxy configured by the harness
 * (`HTTPS_PROXY`); this module never opens sockets directly.
 */

import {
  createRealSdkClient,
  type OnePasswordSdkClient,
  realSdkGeneratePassword,
  type SdkClientFactory,
  type SdkItem,
} from "./client.ts";
import { classifySdkError, isAuthExpiredLike, VaultProviderError } from "./errors.ts";
import {
  buildCreateParams,
  cleanTags,
  extractOtpCode,
  filterItems,
  mapItemOverviewToSummary,
  mapItemToMetadata,
  mapVaults,
  normalizeCreateCategory,
  normalizeListCategory,
  patchSdkItem,
  sdkCategoryToCanonical,
  selectRevealedField,
  validateFieldsArray,
  validateObjectSpecifier,
  validateServiceAccountToken,
  validateText,
  validateUrl,
} from "./mapping.ts";
import {
  generatePasswordForRecipe,
  parseGeneratePasswordSpec,
  type SdkGeneratePasswordFn,
} from "./password.ts";
import type {
  CallContext,
  InitContext,
  ProviderModule,
  VaultArchiveItemResponse,
  VaultItemMetadata,
  VaultItemSummary,
  VaultListItemsResponse,
  VaultListVaultsResponse,
  VaultOtpResponse,
  VaultRef,
  VaultRevealResponse,
} from "./types.ts";

export interface VaultProviderDeps {
  createClient?: SdkClientFactory;
  generatePassword?: SdkGeneratePasswordFn;
}

const MAX_MULTI_VAULT_LIST = 10;
const DEFAULT_ITEMS_LIMIT = 50;
const MAX_ITEMS_LIMIT = 100;
const ACTIVE_ONLY_FILTER = {
  type: "ByState" as const,
  content: { active: true, archived: false },
};

function asObject(args: unknown): Record<string, unknown> {
  if (args === undefined || args === null) return {};
  if (typeof args !== "object" || Array.isArray(args)) {
    throw new VaultProviderError("INVALID_INPUT", "Expected a JSON object");
  }
  return args as Record<string, unknown>;
}

function optTrimmedStr(obj: Record<string, unknown>, key: string): string | undefined {
  const val = obj[key];
  if (val === undefined || val === null) return undefined;
  if (typeof val !== "string") {
    throw new VaultProviderError("INVALID_INPUT", `\`${key}\` must be text`);
  }
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function optTextArg(obj: Record<string, unknown>, key: string): string | undefined {
  const val = obj[key];
  if (val === undefined || val === null) return undefined;
  if (typeof val !== "string") {
    throw new VaultProviderError("INVALID_INPUT", `\`${key}\` must be text`);
  }
  return val;
}

function parseLimitArg(obj: Record<string, unknown>): number {
  const val = obj.limit;
  if (val === undefined || val === null) return DEFAULT_ITEMS_LIMIT;
  if (
    typeof val !== "number" ||
    !Number.isInteger(val) ||
    val < 1 ||
    val > MAX_ITEMS_LIMIT
  ) {
    throw new VaultProviderError("INVALID_INPUT", "`limit` must be 1..100");
  }
  return val;
}

function parseTagsArg(obj: Record<string, unknown>): string[] | undefined {
  const val = obj.tags;
  if (val === undefined || val === null) return undefined;
  if (!Array.isArray(val)) {
    throw new VaultProviderError("INVALID_INPUT", "`tags` must be an array of strings");
  }
  return cleanTags(val);
}

/**
 * Factory creating a `vault@1` 1Password provider with injectable SDK client
 * and password generator (used by unit and parity tests).
 */
export function createVaultProvider(deps: VaultProviderDeps = {}): ProviderModule {
  const clientFactory: SdkClientFactory = deps.createClient ?? createRealSdkClient;
  const sdkGeneratePassword: SdkGeneratePasswordFn =
    deps.generatePassword ?? realSdkGeneratePassword;

  let cachedToken: string | null = null;
  let cachedClient: OnePasswordSdkClient | null = null;
  let cachedVaults: VaultRef[] | null = null;

  function dropSession(): void {
    cachedClient = null;
    cachedToken = null;
    cachedVaults = null;
  }

  function resolveToken(ctx: CallContext): string {
    const raw = ctx.secrets.get("token");
    if (!raw || raw.trim().length === 0) {
      throw new VaultProviderError(
        "MISSING_SECRET",
        "1Password service account token is missing",
      );
    }
    return validateServiceAccountToken(raw);
  }

  async function getClient(ctx: CallContext): Promise<OnePasswordSdkClient> {
    const token = resolveToken(ctx);
    if (cachedClient && cachedToken === token) {
      return cachedClient;
    }
    try {
      const client = await clientFactory(token);
      cachedClient = client;
      cachedToken = token;
      cachedVaults = null;
      return client;
    } catch (err) {
      dropSession();
      throw classifySdkError(err);
    }
  }

  /**
   * Executes an SDK call; on `AuthExpiredError`, drops the cached session and
   * retries once with a fresh client before classifying the error safely.
   */
  async function withClient<T>(
    ctx: CallContext,
    fn: (client: OnePasswordSdkClient) => Promise<T>,
  ): Promise<T> {
    const client = await getClient(ctx);
    try {
      return await fn(client);
    } catch (err) {
      if (isAuthExpiredLike(err)) {
        dropSession();
        const fresh = await getClient(ctx);
        try {
          return await fn(fresh);
        } catch (retryErr) {
          dropSession();
          throw classifySdkError(retryErr);
        }
      }
      throw classifySdkError(err);
    }
  }

  async function listVaultRefs(
    client: OnePasswordSdkClient,
    forceRefresh: boolean,
  ): Promise<VaultRef[]> {
    if (!forceRefresh && cachedVaults !== null) {
      return cachedVaults;
    }
    const raw = await client.vaults.list();
    const mapped = mapVaults(raw);
    cachedVaults = mapped;
    return mapped;
  }

  async function resolveVault(
    client: OnePasswordSdkClient,
    vaultSpecifier: string,
  ): Promise<VaultRef> {
    const findIn = (list: VaultRef[]): VaultRef | "ambiguous" | null => {
      const byId = list.find((v) => v.id === vaultSpecifier);
      if (byId) return byId;
      const exactName = list.filter((v) => v.name === vaultSpecifier);
      if (exactName.length === 1) return exactName[0];
      if (exactName.length > 1) return "ambiguous";
      const lower = vaultSpecifier.toLowerCase();
      const ciName = list.filter((v) => v.name.toLowerCase() === lower);
      if (ciName.length === 1) return ciName[0];
      if (ciName.length > 1) return "ambiguous";
      return null;
    };

    let vaults = await listVaultRefs(client, false);
    let hit = findIn(vaults);
    if (hit === null) {
      vaults = await listVaultRefs(client, true);
      hit = findIn(vaults);
    }
    if (hit === "ambiguous") {
      throw new VaultProviderError(
        "CONFLICT",
        "Multiple matching 1Password vaults found; specify the exact vault ID",
      );
    }
    if (hit === null) {
      throw new VaultProviderError(
        "NOT_FOUND",
        "Requested 1Password vault, item, or OTP was not found",
      );
    }
    return hit;
  }

  /**
   * Resolves an item by exact ID first (1 roundtrip), falling back to listing
   * active items in the vault to match by title (`CONFLICT` on ambiguity).
   */
  async function resolveAndGetItem(
    client: OnePasswordSdkClient,
    vault: VaultRef,
    itemSpecifier: string,
  ): Promise<SdkItem> {
    try {
      return await client.items.get(vault.id, itemSpecifier);
    } catch (err) {
      const classified = classifySdkError(err);
      if (classified.code !== "NOT_FOUND") {
        throw classified;
      }
    }

    const overviews = await client.items.list(vault.id, ACTIVE_ONLY_FILTER);
    const byId = overviews.find((o) => o.id === itemSpecifier);
    if (byId) {
      return await client.items.get(vault.id, byId.id);
    }

    const lower = itemSpecifier.toLowerCase();
    const matches = overviews.filter((o) => (o.title ?? "").toLowerCase() === lower);
    if (matches.length === 0) {
      throw new VaultProviderError(
        "NOT_FOUND",
        "Requested 1Password vault, item, or OTP was not found",
      );
    }
    if (matches.length > 1) {
      throw new VaultProviderError(
        "CONFLICT",
        "Multiple matching 1Password items found; specify the exact item ID",
      );
    }
    return await client.items.get(vault.id, matches[0].id);
  }

  async function resolveItemId(
    client: OnePasswordSdkClient,
    vault: VaultRef,
    itemSpecifier: string,
  ): Promise<string> {
    const overviews = await client.items.list(vault.id, ACTIVE_ONLY_FILTER);
    const byId = overviews.find((o) => o.id === itemSpecifier);
    if (byId) return byId.id;
    const lower = itemSpecifier.toLowerCase();
    const matches = overviews.filter((o) => (o.title ?? "").toLowerCase() === lower);
    if (matches.length === 0) {
      throw new VaultProviderError(
        "NOT_FOUND",
        "Requested 1Password vault, item, or OTP was not found",
      );
    }
    if (matches.length > 1) {
      throw new VaultProviderError(
        "CONFLICT",
        "Multiple matching 1Password items found; specify the exact item ID",
      );
    }
    return matches[0].id;
  }

  return {
    name: "1password",
    capabilities: ["vault@1"],

    init(_ctx: InitContext): void {
      // Lazy client initialization on first call so `init` performs zero network I/O
      // and per-call token updates are seamlessly picked up.
      dropSession();
    },

    shutdown(): void {
      dropSession();
    },

    handlers: {
      async "vault.vaults"(args: unknown, ctx: CallContext): Promise<VaultListVaultsResponse> {
        const obj = asObject(args);
        if (Object.keys(obj).length > 0) {
          throw new VaultProviderError("INVALID_INPUT", "Unknown parameter for vault.vaults");
        }
        return await withClient(ctx, async (client) => {
          const vaults = await listVaultRefs(client, true);
          return { vaults };
        });
      },

      async "vault.items"(args: unknown, ctx: CallContext): Promise<VaultListItemsResponse> {
        const obj = asObject(args);
        const vaultArg = optTrimmedStr(obj, "vault");
        if (vaultArg !== undefined) {
          validateObjectSpecifier(vaultArg, "vault");
        }
        const categoryCanonical =
          obj.category !== undefined && obj.category !== null
            ? normalizeListCategory(obj.category)
            : undefined;
        const query = optTrimmedStr(obj, "query");
        const limit = parseLimitArg(obj);

        const allItems = await withClient(ctx, async (client) => {
          let targetVaults: VaultRef[];
          if (vaultArg !== undefined) {
            targetVaults = [await resolveVault(client, vaultArg)];
          } else {
            const allVaults = await listVaultRefs(client, false);
            targetVaults = allVaults.slice(0, MAX_MULTI_VAULT_LIST);
          }

          const collected: VaultItemSummary[] = [];
          // Bounded parallelism of 4 vaults at a time, matching Rust `buffered(4)`.
          const batchSize = 4;
          for (let i = 0; i < targetVaults.length; i += batchSize) {
            const batch = targetVaults.slice(i, i + batchSize);
            const parts = await Promise.all(
              batch.map(async (v) => {
                const rawItems = await client.items.list(v.id, ACTIVE_ONLY_FILTER);
                const mapped: VaultItemSummary[] = [];
                for (const item of rawItems) {
                  if (!item.id) continue;
                  if (
                    categoryCanonical !== undefined &&
                    sdkCategoryToCanonical(item.category ?? "") !== categoryCanonical
                  ) {
                    continue;
                  }
                  mapped.push(mapItemOverviewToSummary(item, v));
                }
                return mapped;
              }),
            );
            for (const part of parts) {
              collected.push(...part);
            }
          }
          return collected;
        });

        const { items, total, truncated } = filterItems(allItems, query, limit);
        const res: VaultListItemsResponse = { items, total };
        if (truncated) {
          res.truncated = true;
        }
        return res;
      },

      async "vault.item"(args: unknown, ctx: CallContext): Promise<VaultItemMetadata> {
        const obj = asObject(args);
        const vaultSpec = validateObjectSpecifier(obj.vault, "vault");
        const itemSpec = validateObjectSpecifier(obj.item, "item");

        return await withClient(ctx, async (client) => {
          const vault = await resolveVault(client, vaultSpec);
          const item = await resolveAndGetItem(client, vault, itemSpec);
          return mapItemToMetadata(item, vault);
        });
      },

      async "vault.reveal"(args: unknown, ctx: CallContext): Promise<VaultRevealResponse> {
        const obj = asObject(args);
        const vaultSpec = validateObjectSpecifier(obj.vault, "vault");
        const itemSpec = validateObjectSpecifier(obj.item, "item");
        const field = validateText(obj.field, "field", 200);
        const sectionRaw = optTrimmedStr(obj, "section");
        const section = sectionRaw !== undefined
          ? validateText(sectionRaw, "section", 200)
          : undefined;

        return await withClient(ctx, async (client) => {
          const vault = await resolveVault(client, vaultSpec);
          const item = await resolveAndGetItem(client, vault, itemSpec);
          return selectRevealedField(item, field, section);
        });
      },

      async "vault.otp"(args: unknown, ctx: CallContext): Promise<VaultOtpResponse> {
        const obj = asObject(args);
        const vaultSpec = validateObjectSpecifier(obj.vault, "vault");
        const itemSpec = validateObjectSpecifier(obj.item, "item");

        return await withClient(ctx, async (client) => {
          const vault = await resolveVault(client, vaultSpec);
          const item = await resolveAndGetItem(client, vault, itemSpec);
          const code = extractOtpCode(item);
          return {
            itemId: item.id,
            vault: vaultSpec,
            code,
          };
        });
      },

      async "vault.create"(args: unknown, ctx: CallContext): Promise<VaultItemMetadata> {
        const obj = asObject(args);
        const vaultSpec = validateObjectSpecifier(obj.vault, "vault");
        const category = normalizeCreateCategory(obj.category);
        const title = validateText(obj.title, "title", 255);
        const rawUrl = optTrimmedStr(obj, "url");
        const url = rawUrl !== undefined ? validateUrl(rawUrl) : undefined;
        const tags = parseTagsArg(obj) ?? [];
        const fields = validateFieldsArray(obj.fields);
        const pwRecipe = parseGeneratePasswordSpec(obj.generatePassword);
        const generatedPassword = pwRecipe
          ? await generatePasswordForRecipe(pwRecipe, sdkGeneratePassword)
          : undefined;

        return await withClient(ctx, async (client) => {
          const vault = await resolveVault(client, vaultSpec);
          const params = buildCreateParams({
            vaultId: vault.id,
            category,
            title,
            url,
            tags,
            fields,
            generatedPassword,
          });
          const created = await client.items.create(params);
          return mapItemToMetadata(created, vault);
        });
      },

      async "vault.update"(args: unknown, ctx: CallContext): Promise<VaultItemMetadata> {
        const obj = asObject(args);
        const vaultSpec = validateObjectSpecifier(obj.vault, "vault");
        const itemSpec = validateObjectSpecifier(obj.item, "item");
        const rawTitle = optTextArg(obj, "title");
        const rawUrl = optTextArg(obj, "url");
        const tags = parseTagsArg(obj);
        const fields = validateFieldsArray(obj.fields);
        const pwRecipe = parseGeneratePasswordSpec(obj.generatePassword);

        if (
          rawTitle === undefined &&
          rawUrl === undefined &&
          tags === undefined &&
          fields.length === 0 &&
          pwRecipe === null
        ) {
          throw new VaultProviderError(
            "INVALID_INPUT",
            "Provide at least one change: title, url, tags, fields, or generatePassword",
          );
        }

        const title = rawTitle !== undefined ? validateText(rawTitle, "title", 255) : undefined;
        let url: string | undefined;
        if (rawUrl !== undefined) {
          url = rawUrl.trim().length === 0 ? "" : validateUrl(rawUrl);
        }

        const generatedPassword = pwRecipe
          ? await generatePasswordForRecipe(pwRecipe, sdkGeneratePassword)
          : undefined;

        return await withClient(ctx, async (client) => {
          const vault = await resolveVault(client, vaultSpec);
          const existing = await resolveAndGetItem(client, vault, itemSpec);
          const patched = patchSdkItem(existing, {
            title,
            url,
            tags,
            fields,
            generatedPassword,
          });
          const updated = await client.items.put(patched);
          return mapItemToMetadata(updated, vault);
        });
      },

      async "vault.archive"(args: unknown, ctx: CallContext): Promise<VaultArchiveItemResponse> {
        const obj = asObject(args);
        const vaultSpec = validateObjectSpecifier(obj.vault, "vault");
        const itemSpec = validateObjectSpecifier(obj.item, "item");

        return await withClient(ctx, async (client) => {
          const vault = await resolveVault(client, vaultSpec);
          const itemId = await resolveItemId(client, vault, itemSpec);
          await client.items.archive(vault.id, itemId);
          return {
            archived: true,
            itemId,
            vault: vaultSpec,
          };
        });
      },
    },
  };
}

const provider: ProviderModule = createVaultProvider();
export default provider;
