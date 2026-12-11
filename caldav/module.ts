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
  version: '1.0.0',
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
