import { defineModule, ModuleError } from '@memore/module';
import {
  buildCreateConnectItem,
  type ConnectItem,
  connectRequest,
  extractConnectOtp,
  filterAndRankItems,
  generateRandomPassword,
  mapConnectItemMetadata,
  mapConnectItemSummary,
  mapConnectVaults,
  patchConnectItem,
  selectRevealedConnectField,
  validateNativeId,
} from './src/connect.ts';

const m = defineModule({
  id: '1password',
  version: '2.0.0',
  api: 1,
  name: '1Password',
  summary:
    '1Password vault via Connect REST API: metadata reads (values stripped), single-field reveal/OTP, create, update, archive.',
  license: 'Apache-2.0',
  scopeKinds: ['person'],
  provides: {
    'vault@1': {
      ops: ['vaults', 'items', 'item', 'create', 'update', 'archive', 'reveal', 'otp'],
      features: ['generate_password', 'sections', 'tags'],
    },
  },
  settings: {
    type: 'object',
    properties: {
      connectHost: {
        type: 'string',
        format: 'hostname',
        title: '1Password Connect server hostname',
        description: 'HTTPS hostname of your 1Password Connect server (port 443).',
      },
    },
    required: ['connectHost'],
    additionalProperties: false,
  },
  secrets: {
    token: {
      label: '1Password Connect access token',
      kind: 'password',
      exposed: true,
    },
  },
  egress: [{ host: '@connectHost' }],
  hooks: ['verify'],
});

export default m.implement({
  ops: {
    'vault@1': {
      async vaults(_input, ctx) {
        const raw = await connectRequest<unknown>(ctx.instance.settings.connectHost, ctx.secret('token'), {
          method: 'GET',
          path: '/v1/vaults',
        });
        return { vaults: mapConnectVaults(raw) };
      },

      async items(input, ctx) {
        const vaultId = validateNativeId(input.vaultId, 'vaultId');
        const raw = await connectRequest<unknown>(ctx.instance.settings.connectHost, ctx.secret('token'), {
          method: 'GET',
          path: `/v1/vaults/${encodeURIComponent(vaultId)}/items`,
        });
        if (!Array.isArray(raw)) {
          throw new ModuleError('UNAVAILABLE', '1Password Connect returned an unexpected item list.');
        }
        const summaries = [];
        for (const entry of raw) {
          if (!entry || typeof entry !== 'object') continue;
          const mapped = mapConnectItemSummary(entry as ConnectItem, vaultId);
          if (mapped) summaries.push(mapped);
        }
        return filterAndRankItems(summaries, input.query, input.limit);
      },

      async item(input, ctx) {
        const vaultId = validateNativeId(input.vaultId, 'vaultId');
        const itemId = validateNativeId(input.itemId, 'itemId');
        const raw = await connectRequest<ConnectItem>(ctx.instance.settings.connectHost, ctx.secret('token'), {
          method: 'GET',
          path: `/v1/vaults/${encodeURIComponent(vaultId)}/items/${encodeURIComponent(itemId)}`,
        });
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
          throw new ModuleError('UNAVAILABLE', '1Password Connect returned an unexpected item payload.');
        }
        return mapConnectItemMetadata(raw, vaultId);
      },

      async create(input, ctx) {
        const vaultId = validateNativeId(input.vaultId, 'vaultId');
        const generatedPassword = input.generatePassword
          ? generateRandomPassword(input.generatePassword)
          : undefined;
        const payload = buildCreateConnectItem({
          vaultId,
          title: input.title,
          category: input.category,
          username: input.username,
          password: input.password,
          generatedPassword,
          notes: input.notes,
          fields: input.fields,
          urls: input.urls,
          tags: input.tags,
        });
        const created = await connectRequest<ConnectItem>(
          ctx.instance.settings.connectHost,
          ctx.secret('token'),
          {
            method: 'POST',
            path: `/v1/vaults/${encodeURIComponent(vaultId)}/items`,
            body: payload,
          },
        );
        if (!created || typeof created.id !== 'string' || !created.id.trim()) {
          throw new ModuleError('UNAVAILABLE', '1Password Connect did not return an id for the created item.');
        }
        return {
          id: created.id.trim(),
          vaultId: typeof created.vault?.id === 'string' && created.vault.id.trim() ? created.vault.id.trim() : vaultId,
        };
      },

      async update(input, ctx) {
        const vaultId = validateNativeId(input.vaultId, 'vaultId');
        const itemId = validateNativeId(input.itemId, 'itemId');
        if (
          input.title === undefined &&
          input.category === undefined &&
          input.username === undefined &&
          input.password === undefined &&
          input.generatePassword === undefined &&
          input.notes === undefined &&
          input.fields === undefined &&
          input.urls === undefined &&
          input.tags === undefined
        ) {
          throw new ModuleError(
            'INVALID_INPUT',
            'Provide at least one change: title, category, username, password, generatePassword, notes, fields, urls, or tags.',
          );
        }
        const existing = await connectRequest<ConnectItem>(
          ctx.instance.settings.connectHost,
          ctx.secret('token'),
          {
            method: 'GET',
            path: `/v1/vaults/${encodeURIComponent(vaultId)}/items/${encodeURIComponent(itemId)}`,
          },
        );
        if (!existing || typeof existing !== 'object' || Array.isArray(existing)) {
          throw new ModuleError('UNAVAILABLE', '1Password Connect returned an unexpected item payload.');
        }
        const generatedPassword = input.generatePassword
          ? generateRandomPassword(input.generatePassword)
          : undefined;
        const patched = patchConnectItem(existing, {
          title: input.title,
          category: input.category,
          username: input.username,
          password: input.password,
          generatedPassword,
          notes: input.notes,
          fields: input.fields,
          urls: input.urls,
          tags: input.tags,
        });
        const updated = await connectRequest<ConnectItem>(
          ctx.instance.settings.connectHost,
          ctx.secret('token'),
          {
            method: 'PUT',
            path: `/v1/vaults/${encodeURIComponent(vaultId)}/items/${encodeURIComponent(itemId)}`,
            body: patched,
          },
        );
        return {
          id: typeof updated?.id === 'string' && updated.id.trim() ? updated.id.trim() : itemId,
          vaultId:
            typeof updated?.vault?.id === 'string' && updated.vault.id.trim()
              ? updated.vault.id.trim()
              : vaultId,
        };
      },

      async archive(input, ctx) {
        const vaultId = validateNativeId(input.vaultId, 'vaultId');
        const itemId = validateNativeId(input.itemId, 'itemId');
        // 1Password Connect Server moves items to 1Password's Archive/Trash via DELETE;
        // Connect exposes no permanent purge endpoint.
        await connectRequest<void>(ctx.instance.settings.connectHost, ctx.secret('token'), {
          method: 'DELETE',
          path: `/v1/vaults/${encodeURIComponent(vaultId)}/items/${encodeURIComponent(itemId)}`,
        });
        return { archived: true };
      },

      async reveal(input, ctx) {
        const vaultId = validateNativeId(input.vaultId, 'vaultId');
        const itemId = validateNativeId(input.itemId, 'itemId');
        const raw = await connectRequest<ConnectItem>(ctx.instance.settings.connectHost, ctx.secret('token'), {
          method: 'GET',
          path: `/v1/vaults/${encodeURIComponent(vaultId)}/items/${encodeURIComponent(itemId)}`,
        });
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
          throw new ModuleError('UNAVAILABLE', '1Password Connect returned an unexpected item payload.');
        }
        return selectRevealedConnectField(raw, input.field, input.section);
      },

      async otp(input, ctx) {
        const vaultId = validateNativeId(input.vaultId, 'vaultId');
        const itemId = validateNativeId(input.itemId, 'itemId');
        const raw = await connectRequest<ConnectItem>(ctx.instance.settings.connectHost, ctx.secret('token'), {
          method: 'GET',
          path: `/v1/vaults/${encodeURIComponent(vaultId)}/items/${encodeURIComponent(itemId)}`,
        });
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
          throw new ModuleError('UNAVAILABLE', '1Password Connect returned an unexpected item payload.');
        }
        return await extractConnectOtp(raw, input.field);
      },
    },
  },
  hooks: {
    async verify(_input, ctx) {
      const raw = await connectRequest<unknown>(ctx.instance.settings.connectHost, ctx.secret('token'), {
        method: 'GET',
        path: '/v1/vaults',
      });
      mapConnectVaults(raw);
    },
  },
});
