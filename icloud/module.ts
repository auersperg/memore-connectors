// Unified Apple iCloud MMP/1 module (`icloud`):
// Implements calendar@1, contacts@1, and mail@1 with iCloud host presets
// and a single Apple ID + app-specific password.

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
  version: '1.0.0',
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
    watch: { every: 3, optional: true, timely: true },
  },
  hooks: ['verify'],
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

export default m.implement({
  ops: {
    'calendar@1': {
      calendars: (_input, ctx) => caldavCalendars(ICLOUD_CALDAV_CFG, ctx),
      events: (input, ctx) => caldavEvents(ICLOUD_CALDAV_CFG, input, ctx),
      event: (input, ctx) => caldavEvent(ICLOUD_CALDAV_CFG, input, ctx),
      create: (input, ctx) => caldavCreate(ICLOUD_CALDAV_CFG, input, ctx),
      update: (input, ctx) => caldavUpdate(ICLOUD_CALDAV_CFG, input, ctx),
      delete: (input, ctx) => caldavDelete(ICLOUD_CALDAV_CFG, input, ctx),
    },
    'contacts@1': {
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
    },
    'mail@1': {
      mailboxes: (_input, ctx) => mailMailboxes(makeMailConfig(ctx.instance.settings), ctx),
      search: (input, ctx) => mailSearch(makeMailConfig(ctx.instance.settings), input, ctx),
      read: (input, ctx) => mailRead(makeMailConfig(ctx.instance.settings), input, ctx),
      attachment: (input, ctx) => mailAttachment(makeMailConfig(ctx.instance.settings), input, ctx),
      draft: (input, ctx) => mailDraft(makeMailConfig(ctx.instance.settings), input, ctx),
      move: (input, ctx) => mailMove(makeMailConfig(ctx.instance.settings), input, ctx),
      flag: (input, ctx) => mailFlag(makeMailConfig(ctx.instance.settings), input, ctx),
      archive: (input, ctx) => mailArchive(makeMailConfig(ctx.instance.settings), input, ctx),
      send: (input, ctx) => mailSend(makeMailConfig(ctx.instance.settings), input, ctx),
    },
  },
  jobs: {
    watch: (_input, ctx) => mailWatch(makeMailConfig(ctx.instance.settings), ctx),
  },
  hooks: {
    async verify(_input, ctx) {
      await verifyCaldav(ICLOUD_CALDAV_CFG, ctx);
      await verifyCarddav(ICLOUD_CARDDAV_CFG, ctx);
      await verifyMail(makeMailConfig(ctx.instance.settings), ctx);
    },
  },
});
