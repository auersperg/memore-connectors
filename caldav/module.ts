// Generic CalDAV Calendar MMP/1 module (`caldav`)

import { defineModule } from '@memore/module';
import {
  caldavCalendars,
  caldavCreate,
  caldavDelete,
  caldavEvent,
  caldavEvents,
  caldavUpdate,
  verifyCaldav,
} from '../shared/dav-mail/caldav.js';
import { buildDavBaseUrl, type DavClientConfig } from '../shared/dav-mail/dav.js';

const m = defineModule({
  id: 'caldav',
  version: '1.1.0',
  api: 1,
  name: 'CalDAV Calendar',
  summary: 'Generic CalDAV calendar connector supporting events, recurrence, alarms, and time zones.',
  license: 'Apache-2.0',
  repository: 'https://github.com/auersperg/memore-connectors',
  scopeKinds: ['person'],
  provides: {
    'calendar@1': {
      ops: ['calendars', 'events', 'event', 'create', 'update', 'delete'],
      features: ['recurrence_edit', 'alarms', 'attendees_read', 'availability', 'time_zones'],
    },
  },
  settings: {
    type: 'object',
    properties: {
      caldavHost: {
        type: 'string',
        format: 'hostname',
        title: 'CalDAV server host',
      },
      basePath: {
        type: 'string',
        default: '/',
        maxLength: 256,
        title: 'Base path (optional)',
      },
    },
    required: ['caldavHost'],
    additionalProperties: false,
  },
  secrets: {
    username: {
      label: 'Username',
      kind: 'text',
      use: [{ host: '@caldavHost', in: 'header', name: 'authorization' }],
    },
    password: {
      label: 'Password',
      kind: 'password',
      use: [{ host: '@caldavHost', in: 'header', name: 'authorization' }],
    },
  },
  egress: [{ host: '@caldavHost', reads: ['PROPFIND /*', 'REPORT /*'] }],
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
      "caldavHost": {
        "type": "text",
        "label": {
          "en": "CalDAV server host",
          "ru": "Сервер CalDAV",
          "de": "CalDAV-Server"
        },
        "placeholder": "caldav.example.com",
        "help": {
          "en": "Host name only, without https:// (for example caldav.example.com).",
          "ru": "Только имя хоста, без https:// (например, caldav.example.com).",
          "de": "Nur der Hostname, ohne https:// (zum Beispiel caldav.example.com)."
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

function makeConfig(settings: { readonly caldavHost: string; readonly basePath: string }): DavClientConfig {
  return {
    baseUrl: buildDavBaseUrl(settings.caldavHost, settings.basePath),
    allowIcloudSubdomains: false,
    serviceLabel: 'CalDAV',
  };
}

export default m.implement({
  ops: {
    'calendar@1': {
      calendars: (_input, ctx) => caldavCalendars(makeConfig(ctx.instance.settings), ctx),
      events: (input, ctx) => caldavEvents(makeConfig(ctx.instance.settings), input, ctx),
      event: (input, ctx) => caldavEvent(makeConfig(ctx.instance.settings), input, ctx),
      create: (input, ctx) => caldavCreate(makeConfig(ctx.instance.settings), input, ctx),
      update: (input, ctx) => caldavUpdate(makeConfig(ctx.instance.settings), input, ctx),
      delete: (input, ctx) => caldavDelete(makeConfig(ctx.instance.settings), input, ctx),
    },
  },
  hooks: {
    verify: (_input, ctx) => verifyCaldav(makeConfig(ctx.instance.settings), ctx),
  },
});
