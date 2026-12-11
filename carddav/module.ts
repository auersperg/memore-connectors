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
  version: '1.0.0',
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
