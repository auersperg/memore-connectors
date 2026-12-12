// Generic IMAP (993 TLS) / SMTP (587 STARTTLS) Mail MMP/1 module (`imap-mail`)

import { defineModule } from '@memore/module';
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

const m = defineModule({
  id: 'imap-mail',
  version: '1.2.0',
  api: 1,
  name: 'IMAP/SMTP Mail',
  summary: 'Generic IMAP (993 TLS) and SMTP (587 STARTTLS) mail connector with inbox watch.',
  license: 'Apache-2.0',
  repository: 'https://github.com/auersperg/memore-connectors',
  scopeKinds: ['person'],
  provides: {
    'mail@1': {
      ops: ['mailboxes', 'search', 'read', 'attachment', 'draft', 'move', 'flag', 'archive', 'send'],
      features: ['attachments_send', 'threading'],
    },
  },
  settings: {
    type: 'object',
    properties: {
      imapHost: {
        type: 'string',
        format: 'hostname',
        title: 'IMAP server host',
      },
      smtpHost: {
        type: 'string',
        format: 'hostname',
        title: 'SMTP server host',
      },
      fromAddress: {
        type: 'string',
        format: 'email',
        title: 'Sender email address',
      },
      fromName: {
        type: 'string',
        maxLength: 120,
        title: 'Sender display name (optional)',
      },
      saveSentCopy: {
        type: 'boolean',
        default: true,
        title: 'Save sent copy to Sent folder',
      },
    },
    required: ['imapHost', 'smtpHost', 'fromAddress'],
    additionalProperties: false,
  },
  secrets: {
    username: {
      label: 'Email address or username',
      kind: 'text',
      use: [
        { host: '@imapHost', in: 'socket' },
        { host: '@smtpHost', in: 'socket' },
      ],
    },
    password: {
      label: 'Password or app-specific password',
      kind: 'password',
      use: [
        { host: '@imapHost', in: 'socket' },
        { host: '@smtpHost', in: 'socket' },
      ],
    },
  },
  egress: [
    { host: '@imapHost', ports: [993] },
    { host: '@smtpHost', ports: [587] },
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
      },
      "sending": {
        "label": {
          "en": "Sending",
          "ru": "Отправка",
          "de": "Versand"
        }
      }
    },
    "fields": {
      "imapHost": {
        "type": "text",
        "label": {
          "en": "IMAP server host",
          "ru": "Сервер IMAP",
          "de": "IMAP-Server"
        },
        "placeholder": "imap.example.com",
        "help": {
          "en": "Host name only, without https:// (for example imap.example.com).",
          "ru": "Только имя хоста, без https:// (например, imap.example.com).",
          "de": "Nur der Hostname, ohne https:// (zum Beispiel imap.example.com)."
        },
        "group": "server"
      },
      "smtpHost": {
        "type": "text",
        "label": {
          "en": "SMTP server host",
          "ru": "Сервер SMTP",
          "de": "SMTP-Server"
        },
        "placeholder": "smtp.example.com",
        "help": {
          "en": "Host name only, without https:// (for example smtp.example.com).",
          "ru": "Только имя хоста, без https:// (например, smtp.example.com).",
          "de": "Nur der Hostname, ohne https:// (zum Beispiel smtp.example.com)."
        },
        "group": "server"
      },
      "username": {
        "type": "text",
        "label": {
          "en": "Email address or username",
          "ru": "Адрес почты или имя пользователя",
          "de": "E-Mail-Adresse oder Benutzername"
        },
        "group": "account"
      },
      "password": {
        "type": "password",
        "label": {
          "en": "Password or app password",
          "ru": "Пароль или пароль приложения",
          "de": "Passwort oder App-Passwort"
        },
        "help": {
          "en": "If your provider uses two-factor sign-in, use an app password.",
          "ru": "Если у провайдера двухфакторный вход, используйте пароль приложения.",
          "de": "Bei Zwei-Faktor-Anmeldung ein App-Passwort verwenden."
        },
        "group": "account"
      },
      "fromAddress": {
        "type": "email",
        "label": {
          "en": "Sender address",
          "ru": "Адрес отправителя",
          "de": "Absenderadresse"
        },
        "placeholder": "you@example.com",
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
          "en": "Save a copy in Sent",
          "ru": "Сохранять копию в «Отправленных»",
          "de": "Kopie in „Gesendet“ speichern"
        },
        "group": "sending"
      }
    }
  },
});

function makeConfig(settings: {
  readonly imapHost: string;
  readonly smtpHost: string;
  readonly fromAddress: string;
  readonly fromName?: string;
  readonly saveSentCopy: boolean;
}): MailConfig {
  return {
    imapHost: settings.imapHost,
    smtpHost: settings.smtpHost,
    fromAddress: settings.fromAddress,
    fromName: settings.fromName,
    saveSentCopy: settings.saveSentCopy,
  };
}

export default m.implement({
  ops: {
    'mail@1': {
      mailboxes: (_input, ctx) => mailMailboxes(makeConfig(ctx.instance.settings), ctx),
      search: (input, ctx) => mailSearch(makeConfig(ctx.instance.settings), input, ctx),
      read: (input, ctx) => mailRead(makeConfig(ctx.instance.settings), input, ctx),
      attachment: (input, ctx) => mailAttachment(makeConfig(ctx.instance.settings), input, ctx),
      draft: (input, ctx) => mailDraft(makeConfig(ctx.instance.settings), input, ctx),
      move: (input, ctx) => mailMove(makeConfig(ctx.instance.settings), input, ctx),
      flag: (input, ctx) => mailFlag(makeConfig(ctx.instance.settings), input, ctx),
      archive: (input, ctx) => mailArchive(makeConfig(ctx.instance.settings), input, ctx),
      send: (input, ctx) => mailSend(makeConfig(ctx.instance.settings), input, ctx),
    },
  },
  jobs: {
    watch: (_input, ctx) => mailWatch(makeConfig(ctx.instance.settings), ctx, ctx.job?.fields ?? {}),
  },
  hooks: {
    verify: (_input, ctx) => verifyMail(makeConfig(ctx.instance.settings), ctx),
  },
});
