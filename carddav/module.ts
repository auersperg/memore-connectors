// Generic CardDAV Contacts MMP/1 module (`carddav`)

import { defineModule } from '@memore/module';
import {
  carddavBatchUpdate,
  carddavBooks,
  carddavCreate,
  carddavDelete,
  carddavGet,
  carddavGroupsCreate,
  carddavGroupsDelete,
  carddavGroupsList,
  carddavGroupsMembers,
  carddavGroupsMutateMembers,
  carddavGroupsRename,
  carddavRestore,
  carddavSearch,
  carddavUpdate,
  verifyCarddav,
} from '../shared/dav-mail/carddav.js';
import { buildDavBaseUrl, type DavClientConfig } from '../shared/dav-mail/dav.js';

const m = defineModule({
  id: 'carddav',
  version: '1.1.0',
  api: 1,
  name: 'CardDAV Contacts',
  summary: 'Generic CardDAV contacts connector with lossless vCard 3.0 round-trip and groups.',
  license: 'Apache-2.0',
  repository: 'https://github.com/auersperg/memore-connectors',
  scopeKinds: ['person'],
  provides: {
    'contacts@1': {
      ops: [
        'books',
        'search',
        'get',
        'groups_list',
        'groups_members',
        'create',
        'update',
        'batch_update',
        'groups_create',
        'groups_rename',
        'groups_delete',
        'groups_add_members',
        'groups_remove_members',
        'delete',
        'restore',
      ],
      features: ['photos', 'etag', 'phone_normalization', 'raw_vcard3'],
    },
  },
  settings: {
    type: 'object',
    properties: {
      carddavHost: {
        type: 'string',
        format: 'hostname',
        title: 'CardDAV server host',
      },
      basePath: {
        type: 'string',
        default: '/',
        maxLength: 256,
        title: 'Base path (optional)',
      },
    },
    required: ['carddavHost'],
    additionalProperties: false,
  },
  secrets: {
    username: {
      label: 'Username',
      kind: 'text',
      use: [{ host: '@carddavHost', in: 'header', name: 'authorization' }],
    },
    password: {
      label: 'Password',
      kind: 'password',
      use: [{ host: '@carddavHost', in: 'header', name: 'authorization' }],
    },
  },
  egress: [{ host: '@carddavHost', reads: ['PROPFIND /*', 'REPORT /*'] }],
  hooks: ['verify'],
  form: {
    "auth": {
      "method": "credentials"
    },
    "groups": {
      "server": {
        "label": {
          "en": "Server",
          "ru": "Сервер",
          "de": "Server"
        }
      },
      "account": {
        "label": {
          "en": "Account",
          "ru": "Аккаунт",
          "de": "Konto"
        }
      }
    },
    "fields": {
      "carddavHost": {
        "type": "text",
        "label": {
          "en": "CardDAV server host",
          "ru": "Сервер CardDAV",
          "de": "CardDAV-Server"
        },
        "placeholder": "carddav.example.com",
        "help": {
          "en": "Host name only, without https:// (for example carddav.example.com).",
          "ru": "Только имя хоста, без https:// (например, carddav.example.com).",
          "de": "Nur der Hostname, ohne https:// (zum Beispiel carddav.example.com)."
        },
        "group": "server"
      },
      "basePath": {
        "type": "text",
        "label": {
          "en": "Base path",
          "ru": "Базовый путь",
          "de": "Basispfad"
        },
        "placeholder": "/",
        "help": {
          "en": "Leave / unless your provider documents a path.",
          "ru": "Оставьте /, если провайдер не указал другой путь.",
          "de": "Bei / lassen, außer Ihr Anbieter nennt einen Pfad."
        },
        "group": "server"
      },
      "username": {
        "type": "text",
        "label": {
          "en": "Username",
          "ru": "Имя пользователя",
          "de": "Benutzername"
        },
        "group": "account"
      },
      "password": {
        "type": "password",
        "label": {
          "en": "Password",
          "ru": "Пароль",
          "de": "Passwort"
        },
        "help": {
          "en": "If your provider uses two-factor sign-in, use an app password.",
          "ru": "Если у провайдера двухфакторный вход, используйте пароль приложения.",
          "de": "Bei Zwei-Faktor-Anmeldung ein App-Passwort verwenden."
        },
        "group": "account"
      }
    }
  },
});

function makeConfig(settings: { readonly carddavHost: string; readonly basePath: string }): DavClientConfig {
  return {
    baseUrl: buildDavBaseUrl(settings.carddavHost, settings.basePath),
    allowIcloudSubdomains: false,
    serviceLabel: 'CardDAV',
  };
}

export default m.implement({
  ops: {
    'contacts@1': {
      books: (_input, ctx) => carddavBooks(makeConfig(ctx.instance.settings), ctx),
      search: (input, ctx) => carddavSearch(makeConfig(ctx.instance.settings), input, ctx),
      get: (input, ctx) => carddavGet(makeConfig(ctx.instance.settings), input, ctx),
      groups_list: (input, ctx) => carddavGroupsList(makeConfig(ctx.instance.settings), input, ctx),
      groups_members: (input, ctx) => carddavGroupsMembers(makeConfig(ctx.instance.settings), input, ctx),
      create: (input, ctx) => carddavCreate(makeConfig(ctx.instance.settings), input, ctx),
      update: (input, ctx) => carddavUpdate(makeConfig(ctx.instance.settings), input, ctx),
      batch_update: (input, ctx) => carddavBatchUpdate(makeConfig(ctx.instance.settings), input, ctx),
      groups_create: (input, ctx) => carddavGroupsCreate(makeConfig(ctx.instance.settings), input, ctx),
      groups_rename: (input, ctx) => carddavGroupsRename(makeConfig(ctx.instance.settings), input, ctx),
      groups_delete: (input, ctx) => carddavGroupsDelete(makeConfig(ctx.instance.settings), input, ctx),
      groups_add_members: (input, ctx) =>
        carddavGroupsMutateMembers(makeConfig(ctx.instance.settings), input, 'add', ctx),
      groups_remove_members: (input, ctx) =>
        carddavGroupsMutateMembers(makeConfig(ctx.instance.settings), input, 'remove', ctx),
      delete: (input, ctx) => carddavDelete(makeConfig(ctx.instance.settings), input, ctx),
      restore: (input, ctx) => carddavRestore(makeConfig(ctx.instance.settings), input, ctx),
    },
  },
  hooks: {
    verify: (_input, ctx) => verifyCarddav(makeConfig(ctx.instance.settings), ctx),
  },
});
