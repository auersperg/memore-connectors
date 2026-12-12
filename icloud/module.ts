// Unified Apple iCloud MMP/1 module (`icloud`):
// Implements calendar@1, contacts@1, and mail@1 with iCloud host presets
// and a single Apple ID + app-specific password.

import { defineModule, ModuleError } from '@memore/module';
import {
  caldavCalendars,
  caldavCreate,
  caldavDelete,
  caldavEvent,
  caldavEvents,
  caldavUpdate,
  verifyCaldav,
} from '../shared/dav-mail/caldav.js';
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
import type { DavClientConfig } from '../shared/dav-mail/dav.js';
import {
  type MailConfig,
  mailArchive,
  mailAttachment,
  mailDraft,
  mailFlag,
  mailMailboxes,
  mailMove,
  mailRead,
  mailSearch,
  mailSend,
  mailWatch,
  verifyMail,
} from '../shared/dav-mail/mail.js';

const ICLOUD_CALDAV_CFG: DavClientConfig = {
  baseUrl: new URL('https://caldav.icloud.com/'),
  allowIcloudSubdomains: true,
  serviceLabel: 'iCloud Calendar',
};

const ICLOUD_CARDDAV_CFG: DavClientConfig = {
  baseUrl: new URL('https://contacts.icloud.com/'),
  allowIcloudSubdomains: true,
  serviceLabel: 'iCloud Contacts',
};

const m = defineModule({
  id: 'icloud',
  version: '1.2.0',
  api: 1,
  name: 'Apple iCloud',
  summary: 'Unified Apple iCloud Calendar, Contacts, and Mail using one app-specific password.',
  license: 'Apache-2.0',
  repository: 'https://github.com/auersperg/memore-connectors',
  scopeKinds: ['person'],
  provides: {
    'calendar@1': {
      ops: ['calendars', 'events', 'event', 'create', 'update', 'delete'],
      features: ['recurrence_edit', 'alarms', 'attendees_read', 'availability', 'time_zones'],
    },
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
    'mail@1': {
      ops: ['mailboxes', 'search', 'read', 'attachment', 'draft', 'move', 'flag', 'archive', 'send'],
      features: ['attachments_send', 'threading'],
    },
  },
  settings: {
    type: 'object',
    properties: {
      fromAddress: {
        type: 'string',
        format: 'email',
        title: 'iCloud email address (for sending mail)',
      },
      fromName: {
        type: 'string',
        maxLength: 120,
        title: 'Sender display name (optional)',
      },
      saveSentCopy: {
        type: 'boolean',
        default: true,
        title: 'Save sent copy to Sent Messages',
      },
      calendar: { type: 'boolean', default: true, title: 'Use iCloud Calendar' },
      contacts: { type: 'boolean', default: true, title: 'Use iCloud Contacts' },
      mail: { type: 'boolean', default: true, title: 'Use iCloud Mail' },
    },
    additionalProperties: false,
  },
  secrets: {
    username: {
      label: 'Apple ID email',
      kind: 'text',
      use: [
        { host: '*.icloud.com', in: 'header', name: 'authorization' },
        { host: 'imap.mail.me.com', in: 'socket' },
        { host: 'smtp.mail.me.com', in: 'socket' },
      ],
    },
    password: {
      label: 'App-specific password',
      kind: 'password',
      use: [
        { host: '*.icloud.com', in: 'header', name: 'authorization' },
        { host: 'imap.mail.me.com', in: 'socket' },
        { host: 'smtp.mail.me.com', in: 'socket' },
      ],
    },
  },
  egress: [
    { host: '*.icloud.com', reads: ['PROPFIND /*', 'REPORT /*'] },
    { host: 'imap.mail.me.com', ports: [993] },
    { host: 'smtp.mail.me.com', ports: [587] },
  ],
  jobs: {
    watch: {
      every: 3,
      optional: true,
      timely: true,
      label: { en: 'Watch for new mail', ru: 'Следить за новой почтой', de: 'Neue E-Mails beobachten' },
      help: {
        en: 'Checks the chosen mailboxes and notifies you about new messages. Only message references are passed on, never content.',
        ru: 'Проверяет выбранные папки и сообщает о новых письмах. Передаются только ссылки на письма, не их содержимое.',
        de: 'Prüft die gewählten Postfächer und meldet neue Nachrichten. Weitergegeben werden nur Verweise, nie Inhalte.',
      },
      edit: { min: 3, max: 1440 },
      fields: {
        mailboxes: {
          type: 'text',
          default: 'INBOX',
          maxLength: 400,
          placeholder: 'INBOX, Work',
          label: { en: 'Mailboxes to watch', ru: 'Папки для наблюдения', de: 'Zu beobachtende Postfächer' },
          help: {
            en: 'Mailbox names separated by commas, up to 10. Names that do not exist are skipped.',
            ru: 'Названия папок через запятую, не больше 10. Несуществующие папки пропускаются.',
            de: 'Postfachnamen durch Kommas getrennt, höchstens 10. Nicht vorhandene werden übersprungen.',
          },
        },
        skipBulk: {
          type: 'toggle',
          default: true,
          label: {
            en: 'Skip bulk and mailing-list mail',
            ru: 'Пропускать рассылки и массовые письма',
            de: 'Massen- und Listen-Mails überspringen',
          },
          help: {
            en: 'Newsletters, mailing lists and automatic messages do not trigger a notification.',
            ru: 'Рассылки, списки и автоматические письма не вызывают уведомлений.',
            de: 'Newsletter, Mailinglisten und automatische Nachrichten lösen keine Benachrichtigung aus.',
          },
        },
      },
    },
  },
  hooks: ['verify'],
  form: {
    "auth": {
      "method": "credentials"
    },
    "groups": {
      "account": {
        "label": {
          "en": "Apple account",
          "ru": "Аккаунт Apple",
          "de": "Apple-Account"
        }
      },
      "services": {
        "label": {
          "en": "Services",
          "ru": "Сервисы",
          "de": "Dienste"
        }
      },
      "sending": {
        "label": {
          "en": "Sending mail",
          "ru": "Отправка почты",
          "de": "E-Mail-Versand"
        }
      }
    },
    "fields": {
      "username": {
        "type": "email",
        "label": {
          "en": "Apple ID email",
          "ru": "Почта Apple ID",
          "de": "Apple-ID (E-Mail)"
        },
        "placeholder": "name@icloud.com",
        "help": {
          "en": "The email address you sign in to Apple with.",
          "ru": "Адрес, с которым вы входите в Apple.",
          "de": "Die E-Mail-Adresse, mit der Sie sich bei Apple anmelden."
        },
        "group": "account"
      },
      "password": {
        "type": "password",
        "label": {
          "en": "App-specific password",
          "ru": "Пароль приложения",
          "de": "App-spezifisches Passwort"
        },
        "placeholder": "xxxx-xxxx-xxxx-xxxx",
        "help": {
          "en": "Not your Apple ID password. Create one under Sign-In and Security → App-Specific Passwords.",
          "ru": "Не пароль Apple ID. Создайте его в разделе «Вход и безопасность» → «Пароли приложений».",
          "de": "Nicht Ihr Apple-ID-Passwort. Erstellen Sie eines unter „Anmeldung und Sicherheit“ → „App-spezifische Passwörter“."
        },
        "link": "https://appleid.apple.com/account/manage",
        "group": "account"
      },
      "calendar": {
        "type": "toggle",
        "label": {
          "en": "Calendar",
          "ru": "Календарь",
          "de": "Kalender"
        },
        "group": "services"
      },
      "contacts": {
        "type": "toggle",
        "label": {
          "en": "Contacts",
          "ru": "Контакты",
          "de": "Kontakte"
        },
        "group": "services"
      },
      "mail": {
        "type": "toggle",
        "label": {
          "en": "Mail",
          "ru": "Почта",
          "de": "E-Mail"
        },
        "group": "services"
      },
      "fromAddress": {
        "type": "email",
        "label": {
          "en": "Send from",
          "ru": "Адрес отправителя",
          "de": "Absenderadresse"
        },
        "placeholder": "name@icloud.com",
        "help": {
          "en": "An iCloud address or alias of this Apple ID.",
          "ru": "Адрес iCloud или псевдоним этого Apple ID.",
          "de": "Eine iCloud-Adresse oder ein Alias dieser Apple-ID."
        },
        "group": "sending"
      },
      "fromName": {
        "type": "text",
        "label": {
          "en": "Sender name",
          "ru": "Имя отправителя",
          "de": "Absendername"
        },
        "group": "sending"
      },
      "saveSentCopy": {
        "type": "toggle",
        "label": {
          "en": "Save a copy in Sent Messages",
          "ru": "Сохранять копию в «Отправленных»",
          "de": "Kopie in „Gesendet“ speichern"
        },
        "group": "sending"
      }
    }
  },
});

function makeMailConfig(settings: {
  readonly fromAddress?: string;
  readonly fromName?: string;
  readonly saveSentCopy: boolean;
}): MailConfig {
  return {
    imapHost: 'imap.mail.me.com',
    smtpHost: 'smtp.mail.me.com',
    fromAddress: settings.fromAddress,
    fromName: settings.fromName,
    saveSentCopy: settings.saveSentCopy,
  };
}

type Service = 'calendar' | 'contacts' | 'mail';
const SERVICE_NAME: Record<Service, string> = {
  calendar: 'iCloud Calendar',
  contacts: 'iCloud Contacts',
  mail: 'iCloud Mail',
};

/** Per-service switches on the instance page; absent (older instances) means on. */
function serviceOn(settings: { readonly [k in Service]?: boolean }, service: Service): boolean {
  return settings[service] !== false;
}

function requireService(settings: { readonly [k in Service]?: boolean }, service: Service): void {
  if (!serviceOn(settings, service))
    throw new ModuleError('UNSUPPORTED', `${SERVICE_NAME[service]} is switched off for this iCloud instance.`);
}

/** Wraps every op of one contract so it refuses while that service is switched off. */
function guarded<O extends Record<string, (input: never, ctx: never) => unknown>>(service: Service, ops: O): O {
  const out: Record<string, unknown> = {};
  for (const [name, fn] of Object.entries(ops)) {
    out[name] = (input: never, ctx: never) => {
      requireService((ctx as { instance: { settings: { [k in Service]?: boolean } } }).instance.settings, service);
      return fn(input, ctx);
    };
  }
  return out as O;
}

export default m.implement({
  ops: {
    'calendar@1': guarded('calendar', {
      calendars: (_input, ctx) => caldavCalendars(ICLOUD_CALDAV_CFG, ctx),
      events: (input, ctx) => caldavEvents(ICLOUD_CALDAV_CFG, input, ctx),
      event: (input, ctx) => caldavEvent(ICLOUD_CALDAV_CFG, input, ctx),
      create: (input, ctx) => caldavCreate(ICLOUD_CALDAV_CFG, input, ctx),
      update: (input, ctx) => caldavUpdate(ICLOUD_CALDAV_CFG, input, ctx),
      delete: (input, ctx) => caldavDelete(ICLOUD_CALDAV_CFG, input, ctx),
    }),
    'contacts@1': guarded('contacts', {
      books: (_input, ctx) => carddavBooks(ICLOUD_CARDDAV_CFG, ctx),
      search: (input, ctx) => carddavSearch(ICLOUD_CARDDAV_CFG, input, ctx),
      get: (input, ctx) => carddavGet(ICLOUD_CARDDAV_CFG, input, ctx),
      groups_list: (input, ctx) => carddavGroupsList(ICLOUD_CARDDAV_CFG, input, ctx),
      groups_members: (input, ctx) => carddavGroupsMembers(ICLOUD_CARDDAV_CFG, input, ctx),
      create: (input, ctx) => carddavCreate(ICLOUD_CARDDAV_CFG, input, ctx),
      update: (input, ctx) => carddavUpdate(ICLOUD_CARDDAV_CFG, input, ctx),
      batch_update: (input, ctx) => carddavBatchUpdate(ICLOUD_CARDDAV_CFG, input, ctx),
      groups_create: (input, ctx) => carddavGroupsCreate(ICLOUD_CARDDAV_CFG, input, ctx),
      groups_rename: (input, ctx) => carddavGroupsRename(ICLOUD_CARDDAV_CFG, input, ctx),
      groups_delete: (input, ctx) => carddavGroupsDelete(ICLOUD_CARDDAV_CFG, input, ctx),
      groups_add_members: (input, ctx) =>
        carddavGroupsMutateMembers(ICLOUD_CARDDAV_CFG, input, 'add', ctx),
      groups_remove_members: (input, ctx) =>
        carddavGroupsMutateMembers(ICLOUD_CARDDAV_CFG, input, 'remove', ctx),
      delete: (input, ctx) => carddavDelete(ICLOUD_CARDDAV_CFG, input, ctx),
      restore: (input, ctx) => carddavRestore(ICLOUD_CARDDAV_CFG, input, ctx),
    }),
    'mail@1': guarded('mail', {
      mailboxes: (_input, ctx) => mailMailboxes(makeMailConfig(ctx.instance.settings), ctx),
      search: (input, ctx) => mailSearch(makeMailConfig(ctx.instance.settings), input, ctx),
      read: (input, ctx) => mailRead(makeMailConfig(ctx.instance.settings), input, ctx),
      attachment: (input, ctx) => mailAttachment(makeMailConfig(ctx.instance.settings), input, ctx),
      draft: (input, ctx) => mailDraft(makeMailConfig(ctx.instance.settings), input, ctx),
      move: (input, ctx) => mailMove(makeMailConfig(ctx.instance.settings), input, ctx),
      flag: (input, ctx) => mailFlag(makeMailConfig(ctx.instance.settings), input, ctx),
      archive: (input, ctx) => mailArchive(makeMailConfig(ctx.instance.settings), input, ctx),
      send: (input, ctx) => mailSend(makeMailConfig(ctx.instance.settings), input, ctx),
    }),
  },
  jobs: {
    watch: async (_input, ctx) =>
      serviceOn(ctx.instance.settings, 'mail')
        ? mailWatch(makeMailConfig(ctx.instance.settings), ctx, ctx.job?.fields ?? {})
        : undefined,
  },
  hooks: {
    async verify(_input, ctx) {
      const st = ctx.instance.settings;
      if (serviceOn(st, 'calendar')) await verifyCaldav(ICLOUD_CALDAV_CFG, ctx);
      if (serviceOn(st, 'contacts')) await verifyCarddav(ICLOUD_CARDDAV_CFG, ctx);
      if (serviceOn(st, 'mail')) await verifyMail(makeMailConfig(st), ctx);
    },
  },
});
