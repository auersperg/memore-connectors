/**
 * Injectable abstraction over `@1password/sdk@0.6.0`'s `Client`.
 *
 * Permanent delete (`items.delete` / `items.deleteAll`) is deliberately absent
 * from this interface so the provider can never invoke permanent deletion.
 */

import { classifySdkError } from "./errors.ts";
import type { SdkPasswordRecipe } from "./password.ts";

export interface SdkVaultOverview {
  id: string;
  title: string;
}

export interface SdkWebsite {
  url: string;
  label: string;
  autofillBehavior: "AnywhereOnWebsite" | "ExactDomain" | "Never";
}

export interface SdkItemSection {
  id: string;
  title: string;
}

export type SdkItemFieldDetails =
  | {
    type: "Otp";
    content: {
      code?: string;
      errorMessage?: string;
    };
  }
  | {
    type: "SshKey";
    content?: unknown;
  }
  | {
    type: "Address";
    content?: unknown;
  };

export interface SdkItemField {
  id: string;
  title: string;
  sectionId?: string;
  fieldType: string;
  value: string;
  details?: SdkItemFieldDetails;
}

export interface SdkItemOverview {
  id: string;
  title: string;
  category: string;
  vaultId: string;
  websites: SdkWebsite[];
  tags: string[];
  createdAt?: Date | string;
  updatedAt?: Date | string;
  state?: string;
}

export interface SdkItem {
  id: string;
  title: string;
  category: string;
  vaultId: string;
  fields: SdkItemField[];
  sections: SdkItemSection[];
  notes: string;
  tags: string[];
  websites: SdkWebsite[];
  version: number;
  files: unknown[];
  document?: unknown;
  createdAt?: Date | string;
  updatedAt?: Date | string;
}

export interface SdkItemCreateParams {
  category: string;
  vaultId: string;
  title: string;
  fields?: SdkItemField[];
  sections?: SdkItemSection[];
  notes?: string;
  tags?: string[];
  websites?: SdkWebsite[];
}

export type SdkItemListFilter = {
  type: "ByState";
  content: {
    active: boolean;
    archived: boolean;
  };
};

export interface OnePasswordSdkClient {
  vaults: {
    list(): Promise<SdkVaultOverview[]>;
  };
  items: {
    list(vaultId: string, ...filters: SdkItemListFilter[]): Promise<SdkItemOverview[]>;
    get(vaultId: string, itemId: string): Promise<SdkItem>;
    create(params: SdkItemCreateParams): Promise<SdkItem>;
    put(item: SdkItem): Promise<SdkItem>;
    archive(vaultId: string, itemId: string): Promise<void>;
  };
}

export type SdkClientFactory = (token: string) => Promise<OnePasswordSdkClient>;

/**
 * Lazy real `@1password/sdk@0.6.0` client factory.
 *
 * Uses `globalThis.fetch` inside `core_bg.wasm`, which Deno automatically routes
 * through `HTTPS_PROXY` (verified in P0 T7). Never instantiates `DesktopAuth`.
 */
export async function createRealSdkClient(token: string): Promise<OnePasswordSdkClient> {
  try {
    const sdk = await import("@1password/sdk");
    const client = await sdk.createClient({
      auth: token,
      integrationName: "Memore",
      integrationVersion: "1.0.0",
    });
    return {
      vaults: {
        list: () => client.vaults.list(),
      },
      items: {
        list: (vaultId, ...filters) => client.items.list(vaultId, ...filters),
        get: (vaultId, itemId) => client.items.get(vaultId, itemId),
        create: (params) =>
          client.items.create(params as Parameters<typeof client.items.create>[0]),
        put: (item) => client.items.put(item as Parameters<typeof client.items.put>[0]),
        archive: (vaultId, itemId) => client.items.archive(vaultId, itemId),
      },
    };
  } catch (err) {
    throw classifySdkError(err);
  }
}

/**
 * Lazy wrapper around `@1password/sdk@0.6.0`'s `Secrets.generatePassword`.
 * Normalizes raw string throws from WASM `invoke_sync` (P0 T7 finding #5).
 */
export async function realSdkGeneratePassword(recipe: SdkPasswordRecipe): Promise<string> {
  const sdk = await import("@1password/sdk");
  try {
    const res = sdk.Secrets.generatePassword(
      recipe as Parameters<typeof sdk.Secrets.generatePassword>[0],
    );
    return res.password;
  } catch (err) {
    throw new Error(err instanceof Error ? err.message : String(err));
  }
}
