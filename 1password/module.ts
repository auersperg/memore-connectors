import { defineModule, ModuleError } from '@memore/module';
import {
  buildCreateParams,
  extractOtp,
  filterAndRankItems,
  generateRandomPassword,
  type ItemSummary,
  mapItemMetadata,
  mapItemSummary,
  mapVaults,
  patchItem,
  type SdkItem,
  type SdkItemOverview,
  selectRevealedField,
  validateNativeId,
  withSdk,
} from './src/sdk.ts';

// Exact paths the SDK core POSTs during read calls (SRP sign-in, session key exchange and
// encrypted read RPCs), captured once against a real service account through the engine gate.
const READ_POSTS = ['POST /api/v3/auth/start', 'POST /api/v2/auth', 'POST /api/v2/auth/confirm-key', 'POST /api/v2/auth/complete'];

const m = defineModule({
  id: '1password',
  version: '3.2.0',
  api: 1,
  name: '1Password',
  summary:
    '1Password via a service account (official SDK core): metadata reads (values stripped), single-field reveal/OTP, create, update, archive.',
  license: 'Apache-2.0',
  scopeKinds: ['person'],
  provides: {
    'vault@1': {
      ops: ['vaults', 'items', 'item', 'create', 'update', 'archive', 'reveal', 'otp'],
      features: ['generate_password', 'sections', 'tags'],
    },
  },
  secrets: {
    token: {
      label: '1Password service account token (ops_…)',
      kind: 'password',
      exposed: true,
    },
  },
  egress: [
    { host: '*.1password.com', reads: READ_POSTS },
    { host: '*.1password.eu', reads: READ_POSTS },
    { host: '*.1password.ca', reads: READ_POSTS },
  ],
  hooks: ['verify'],
  form: {
    "auth": {
      "method": "credentials"
    },
    "fields": {
      "token": {
        "type": "password",
        "label": {
          "en": "Service account token",
          "ru": "Токен сервисного аккаунта",
          "de": "Token des Dienstkontos"
        },
        "placeholder": "ops_…",
        "help": {
          "en": "Create a service account in 1Password (Developer → Service Accounts) with read access to the vaults you want, then paste its token.",
          "ru": "Создайте сервисный аккаунт в 1Password (Developer → Service Accounts) с доступом к нужным сейфам и вставьте его токен.",
          "de": "Erstellen Sie in 1Password ein Dienstkonto (Developer → Service Accounts) mit Zugriff auf die gewünschten Tresore und fügen Sie dessen Token ein."
        },
        "link": "https://developer.1password.com/docs/service-accounts/get-started/"
      }
    }
  },
});

type Ctx = Parameters<NonNullable<Parameters<typeof m.implement>[0]['hooks']>['verify']>[1];

function sdk<T>(ctx: Ctx, fn: Parameters<typeof withSdk<T>>[2]): Promise<T> {
  return withSdk(() => ctx.wasm('core.wasm'), ctx.secret('token'), fn);
}

async function getItem(s: { call<T>(n: string, p: Record<string, unknown>): Promise<T> }, vaultId: string, itemId: string) {
  const item = await s.call<SdkItem>('ItemsGet', { vault_id: vaultId, item_id: itemId });
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    throw new ModuleError('UNAVAILABLE', '1Password returned an unexpected item payload.');
  }
  return item;
}

export default m.implement({
  ops: {
    'vault@1': {
      async vaults(_input, ctx) {
        return sdk(ctx, async (s) => ({ vaults: mapVaults(await s.call('VaultsList', {})) }));
      },

      async items(input, ctx) {
        const vaultId = validateNativeId(input.vaultId, 'vaultId');
        return sdk(ctx, async (s) => {
          const raw = await s.call<unknown>('ItemsList', {
            vault_id: vaultId,
            filters: [{ type: 'ByState', content: { active: true, archived: false } }],
          });
          if (!Array.isArray(raw)) throw new ModuleError('UNAVAILABLE', '1Password returned an unexpected item list.');
          const summaries: ItemSummary[] = [];
          for (const o of raw as SdkItemOverview[]) {
            const mapped = mapItemSummary(o, vaultId);
            if (mapped) summaries.push(mapped);
          }
          return filterAndRankItems(summaries, input.query, input.limit);
        });
      },

      async item(input, ctx) {
        const vaultId = validateNativeId(input.vaultId, 'vaultId');
        const itemId = validateNativeId(input.itemId, 'itemId');
        return sdk(ctx, async (s) => mapItemMetadata(await getItem(s, vaultId, itemId), vaultId));
      },

      async create(input, ctx) {
        const vaultId = validateNativeId(input.vaultId, 'vaultId');
        const params = buildCreateParams(vaultId, {
          ...input,
          generatedPassword: input.generatePassword ? generateRandomPassword(input.generatePassword) : undefined,
        });
        return sdk(ctx, async (s) => {
          const created = await s.call<SdkItem>('ItemsCreate', { params });
          if (!created || typeof created.id !== 'string' || !created.id) {
            throw new ModuleError('UNAVAILABLE', '1Password did not return an id for the created item.');
          }
          return { id: created.id, vaultId: created.vaultId || vaultId };
        });
      },

      async update(input, ctx) {
        const vaultId = validateNativeId(input.vaultId, 'vaultId');
        const itemId = validateNativeId(input.itemId, 'itemId');
        const { vaultId: _v, itemId: _i, generatePassword, ...changes } = input;
        if (Object.values(changes).every((v) => v === undefined) && generatePassword === undefined) {
          throw new ModuleError(
            'INVALID_INPUT',
            'Provide at least one change: title, category, username, password, generatePassword, notes, fields, urls, or tags.',
          );
        }
        const generatedPassword = generatePassword ? generateRandomPassword(generatePassword) : undefined;
        return sdk(ctx, async (s) => {
          const existing = await getItem(s, vaultId, itemId);
          const updated = await s.call<SdkItem>('ItemsPut', { item: patchItem(existing, { ...changes, generatedPassword }) });
          return { id: updated?.id || itemId, vaultId: updated?.vaultId || vaultId };
        });
      },

      async archive(input, ctx) {
        const vaultId = validateNativeId(input.vaultId, 'vaultId');
        const itemId = validateNativeId(input.itemId, 'itemId');
        // Archive only: ItemsDelete / ItemsDeleteAll (permanent delete) are never invoked.
        return sdk(ctx, async (s) => {
          await s.call('ItemsArchive', { vault_id: vaultId, item_id: itemId });
          return { archived: true };
        });
      },

      async reveal(input, ctx) {
        const vaultId = validateNativeId(input.vaultId, 'vaultId');
        const itemId = validateNativeId(input.itemId, 'itemId');
        return sdk(ctx, async (s) => selectRevealedField(await getItem(s, vaultId, itemId), input.field, input.section));
      },

      async otp(input, ctx) {
        const vaultId = validateNativeId(input.vaultId, 'vaultId');
        const itemId = validateNativeId(input.itemId, 'itemId');
        return sdk(ctx, async (s) => extractOtp(await getItem(s, vaultId, itemId), input.field));
      },
    },
  },
  hooks: {
    async verify(_input, ctx) {
      await sdk(ctx, async (s) => mapVaults(await s.call('VaultsList', {})));
    },
  },
});
