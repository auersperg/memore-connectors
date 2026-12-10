/**
 * Injectable in-memory stub implementing `OnePasswordSdkClient` from a shared
 * synthetic JSON fixture (used by both Deno unit tests and `provider_parity_vault.rs`).
 *
 * The fixture schema is intentionally identical to the synthetic data served by
 * the fake `op` binary in `backend/tests/provider_parity_vault.rs`.
 */

import type {
  OnePasswordSdkClient,
  SdkItem,
  SdkItemCreateParams,
  SdkItemField,
  SdkItemListFilter,
  SdkItemOverview,
  SdkItemSection,
  SdkVaultOverview,
  SdkWebsite,
} from "../src/client.ts";

export interface FixtureVault {
  id: string;
  name: string;
  forbidden?: boolean;
}

export interface FixtureField {
  id: string;
  label: string;
  type: string; // op canonical type: STRING, CONCEALED, OTP, URL, EMAIL, SSHKEY, PASSKEY
  purpose?: string;
  section?: { id: string; label: string };
  value?: string;
  totp?: string;
}

export interface FixtureItem {
  id: string;
  vaultId: string;
  title: string;
  category: string; // op canonical category: LOGIN, API_CREDENTIAL, SECURE_NOTE, PASSWORD, SSH_KEY, ...
  tags?: string[];
  urls?: Array<{ primary?: boolean; label?: string; href: string }>;
  createdAt?: string;
  updatedAt?: string;
  archived?: boolean;
  sections?: Array<{ id: string; label: string }>;
  fields: FixtureField[];
}

export interface SharedVaultFixture {
  validToken: string;
  expiredToken?: string;
  rateLimitToken?: string;
  unavailableToken?: string;
  vaults: FixtureVault[];
  items: FixtureItem[];
}

const CANONICAL_TO_SDK_CATEGORY: Record<string, string> = {
  LOGIN: "Login",
  SECURE_NOTE: "SecureNote",
  CREDIT_CARD: "CreditCard",
  CRYPTO_WALLET: "CryptoWallet",
  IDENTITY: "Identity",
  PASSWORD: "Password",
  DOCUMENT: "Document",
  API_CREDENTIAL: "ApiCredentials",
  BANK_ACCOUNT: "BankAccount",
  DATABASE: "Database",
  DRIVER_LICENSE: "DriverLicense",
  EMAIL_ACCOUNT: "Email",
  MEDICAL_RECORD: "MedicalRecord",
  MEMBERSHIP: "Membership",
  OUTDOOR_LICENSE: "OutdoorLicense",
  PASSPORT: "Passport",
  REWARD_PROGRAM: "Rewards",
  WIRELESS_ROUTER: "Router",
  SERVER: "Server",
  SSH_KEY: "SshKey",
  SOCIAL_SECURITY_NUMBER: "SocialSecurityNumber",
  SOFTWARE_LICENSE: "SoftwareLicense",
  PERSON: "Person",
  UNSUPPORTED: "Unsupported",
};

const CANONICAL_TO_SDK_FIELD_TYPE: Record<string, string> = {
  STRING: "Text",
  CONCEALED: "Concealed",
  OTP: "Totp",
  URL: "Url",
  EMAIL: "Email",
  PHONE: "Phone",
  SSHKEY: "SshKey",
  PASSKEY: "Unsupported",
  UNSUPPORTED: "Unsupported",
};

function fixtureToSdkItem(fi: FixtureItem): SdkItem {
  const sectionsMap = new Map<string, SdkItemSection>();
  for (const s of fi.sections ?? []) {
    sectionsMap.set(s.id, { id: s.id, title: s.label });
  }

  let notes = "";
  const fields: SdkItemField[] = [];
  for (const f of fi.fields) {
    if (f.id === "notesPlain" && !f.section) {
      notes = f.value ?? "";
      continue;
    }
    if (f.section && !sectionsMap.has(f.section.id)) {
      sectionsMap.set(f.section.id, { id: f.section.id, title: f.section.label });
    }
    const sdkType = CANONICAL_TO_SDK_FIELD_TYPE[f.type.toUpperCase()] ?? f.type;
    const sf: SdkItemField = {
      id: f.id,
      title: f.label,
      fieldType: sdkType,
      value: f.value ?? "",
    };
    if (f.section) {
      sf.sectionId = f.section.id;
    }
    if (sdkType === "Totp" || f.totp !== undefined) {
      sf.details = {
        type: "Otp",
        content: {
          code: f.totp,
        },
      };
    }
    fields.push(sf);
  }

  const websites: SdkWebsite[] = (fi.urls ?? []).map((u) => ({
    url: u.href,
    label: u.label ?? "website",
    autofillBehavior: "AnywhereOnWebsite",
  }));

  return {
    id: fi.id,
    title: fi.title,
    category: CANONICAL_TO_SDK_CATEGORY[fi.category] ?? fi.category,
    vaultId: fi.vaultId,
    fields,
    sections: [...sectionsMap.values()],
    notes,
    tags: [...(fi.tags ?? [])],
    websites,
    version: 1,
    files: [],
    createdAt: fi.createdAt ? new Date(fi.createdAt) : undefined,
    updatedAt: fi.updatedAt ? new Date(fi.updatedAt) : undefined,
  };
}

class AuthExpiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthExpiredError";
  }
}

class RateLimitExceededError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RateLimitExceededError";
  }
}

export interface StubSdkHandle {
  client: OnePasswordSdkClient;
  getStoredItem(id: string): { item: SdkItem; archived: boolean } | undefined;
}

export function createStubSdkClient(
  fixture: SharedVaultFixture,
  token: string,
): StubSdkHandle {
  if (fixture.expiredToken && token === fixture.expiredToken) {
    throw new AuthExpiredError("token expired");
  }
  if (fixture.rateLimitToken && token === fixture.rateLimitToken) {
    throw new RateLimitExceededError("429 Too Many Requests");
  }
  if (fixture.unavailableToken && token === fixture.unavailableToken) {
    throw new Error("network connection reset");
  }
  if (token !== fixture.validToken) {
    throw new AuthExpiredError("401 unauthorized: invalid service account token");
  }

  const vaultsById = new Map<string, FixtureVault>();
  for (const v of fixture.vaults) {
    vaultsById.set(v.id, { ...v });
  }

  const itemsById = new Map<string, { item: SdkItem; archived: boolean }>();
  for (const fi of fixture.items) {
    itemsById.set(fi.id, {
      item: fixtureToSdkItem(fi),
      archived: Boolean(fi.archived),
    });
  }

  let nextCreatedId = 1;

  function requireVaultAccess(vaultId: string): FixtureVault {
    const v = vaultsById.get(vaultId);
    if (!v) {
      throw new Error(`(404) Not Found: vault "${vaultId}" not found`);
    }
    if (v.forbidden) {
      throw new Error(`(403) Forbidden: You are not authorized to access vault "${vaultId}"`);
    }
    return v;
  }

  const client: OnePasswordSdkClient = {
    vaults: {
      list(): Promise<SdkVaultOverview[]> {
        const list: SdkVaultOverview[] = [...vaultsById.values()].map((v) => ({
          id: v.id,
          title: v.name,
        }));
        return Promise.resolve(list);
      },
    },
    items: {
      list(vaultId: string, ...filters: SdkItemListFilter[]): Promise<SdkItemOverview[]> {
        requireVaultAccess(vaultId);
        let includeActive = true;
        let includeArchived = false;
        for (const f of filters) {
          if (f.type === "ByState") {
            includeActive = f.content.active;
            includeArchived = f.content.archived;
          }
        }
        const out: SdkItemOverview[] = [];
        for (const entry of itemsById.values()) {
          if (entry.item.vaultId !== vaultId) continue;
          if (entry.archived && !includeArchived) continue;
          if (!entry.archived && !includeActive) continue;
          out.push({
            id: entry.item.id,
            title: entry.item.title,
            category: entry.item.category,
            vaultId: entry.item.vaultId,
            websites: entry.item.websites.map((w) => ({ ...w })),
            tags: [...entry.item.tags],
            createdAt: entry.item.createdAt,
            updatedAt: entry.item.updatedAt,
            state: entry.archived ? "archived" : "active",
          });
        }
        return Promise.resolve(out);
      },

      get(vaultId: string, itemId: string): Promise<SdkItem> {
        requireVaultAccess(vaultId);
        const entry = itemsById.get(itemId);
        if (!entry || entry.item.vaultId !== vaultId || entry.archived) {
          throw new Error(`(404) Not Found: item "${itemId}" not found`);
        }
        return Promise.resolve(structuredClone(entry.item));
      },

      create(params: SdkItemCreateParams): Promise<SdkItem> {
        requireVaultAccess(params.vaultId);
        const id = `created-${nextCreatedId++}`;
        const ts = new Date("2026-12-10T00:00:00Z");
        const created: SdkItem = {
          id,
          title: params.title,
          category: params.category,
          vaultId: params.vaultId,
          fields: (params.fields ?? []).map((f) => ({ ...f })),
          sections: (params.sections ?? []).map((s) => ({ ...s })),
          notes: params.notes ?? "",
          tags: [...(params.tags ?? [])],
          websites: (params.websites ?? []).map((w) => ({ ...w })),
          version: 1,
          files: [],
          createdAt: ts,
          updatedAt: ts,
        };
        itemsById.set(id, { item: structuredClone(created), archived: false });
        return Promise.resolve(structuredClone(created));
      },

      put(item: SdkItem): Promise<SdkItem> {
        requireVaultAccess(item.vaultId);
        const existing = itemsById.get(item.id);
        if (!existing || existing.item.vaultId !== item.vaultId || existing.archived) {
          throw new Error(`(404) Not Found: item "${item.id}" not found`);
        }
        const updated: SdkItem = {
          ...structuredClone(item),
          version: existing.item.version + 1,
          updatedAt: new Date("2026-12-10T00:00:01Z"),
        };
        itemsById.set(item.id, { item: structuredClone(updated), archived: false });
        return Promise.resolve(structuredClone(updated));
      },

      archive(vaultId: string, itemId: string): Promise<void> {
        requireVaultAccess(vaultId);
        const existing = itemsById.get(itemId);
        if (!existing || existing.item.vaultId !== vaultId || existing.archived) {
          throw new Error(`(404) Not Found: item "${itemId}" not found`);
        }
        existing.archived = true;
        return Promise.resolve();
      },
    },
  };

  return {
    client,
    getStoredItem(id: string) {
      const e = itemsById.get(id);
      return e ? { item: structuredClone(e.item), archived: e.archived } : undefined;
    },
  };
}
