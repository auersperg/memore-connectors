import { defineModule } from '@memore/module';
import {
  actionAccounts,
  actionAttachment,
  actionConfirm,
  actionConversations,
  actionMessages,
  actionRead,
  runVerify,
  runWatchJob,
  type SchoolCtx,
  type SchoolState,
  type SecretKey,
} from './src/client.ts';

const m = defineModule({
  id: 'school',
  version: '2.0.0',
  api: 1,
  name: 'SchoolFox & WiBi',
  summary:
    'Read SchoolFox and WiBi (Wiener Bildungspost) notices, chats, and attachments; confirm plain read receipts; watch for new notices.',
  license: 'Apache-2.0',
  scopeKinds: ['person'],
  settings: {
    type: 'object',
    properties: {
      apiHost: {
        type: 'string',
        format: 'hostname',
        default: 'api.schoolfox.com',
        title: 'SchoolFox API hostname',
        description: 'HTTPS hostname for the SchoolFox/WiBi API (default api.schoolfox.com).',
      },
    },
    additionalProperties: false,
  },
  secrets: {
    schoolfox_username: {
      label: 'SchoolFox email or username (optional)',
      kind: 'text',
      optional: true,
      use: [{ host: '@apiHost', in: 'json', path: '/api/Users/login', methods: ['POST'], name: '/username' }],
    },
    schoolfox_password: {
      label: 'SchoolFox password (optional)',
      kind: 'password',
      optional: true,
      use: [{ host: '@apiHost', in: 'json', path: '/api/Users/login', methods: ['POST'], name: '/password' }],
    },
    schoolfox_totp: {
      label: 'SchoolFox 2FA TOTP secret (optional)',
      kind: 'totp',
      optional: true,
      use: [{ host: '@apiHost', in: 'json', path: '/api/2fa/login', methods: ['POST'], name: '/password' }],
    },
    wibi_username: {
      label: 'WiBi email or username (optional)',
      kind: 'text',
      optional: true,
      use: [{ host: '@apiHost', in: 'json', path: '/api/Users/login', methods: ['POST'], name: '/username' }],
    },
    wibi_password: {
      label: 'WiBi password (optional)',
      kind: 'password',
      optional: true,
      use: [{ host: '@apiHost', in: 'json', path: '/api/Users/login', methods: ['POST'], name: '/password' }],
    },
    wibi_totp: {
      label: 'WiBi 2FA TOTP secret (optional)',
      kind: 'totp',
      optional: true,
      use: [{ host: '@apiHost', in: 'json', path: '/api/2fa/login', methods: ['POST'], name: '/password' }],
    },
  },
  egress: [
    { host: '@apiHost', reads: ['POST /api/Users/login', 'POST /api/2fa/login'] },
    { host: 'getfile.foxeducation.com' },
  ],
  tools: {
    accounts: {
      description: 'List connected SchoolFox and WiBi accounts, their status, and discovered pupils and classes.',
      access: 'read',
      input: { type: 'object', properties: {}, additionalProperties: false },
    },
    messages: {
      description:
        'List school messages across connected accounts (read-only; never marks read or confirms). Filter by account/child, since date, unread/unconfirmed only, query text, and limit.',
      access: 'read',
      input: {
        type: 'object',
        properties: {
          account: {
            type: 'string',
            maxLength: 120,
            description: 'Account ID (schoolfox/wibi) or child name; omit for all.',
          },
          since: {
            type: 'string',
            maxLength: 40,
            description: 'YYYY-MM-DD or ISO 8601 start date.',
          },
          unread: {
            type: 'boolean',
            description: 'Only unread or unconfirmed messages.',
          },
          query: {
            type: 'string',
            maxLength: 200,
            description: 'Filter by subject, sender, class, school, child, or text.',
          },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: 100,
            default: 25,
          },
        },
        additionalProperties: false,
      },
    },
    conversations: {
      description:
        'List teacher chat conversations across connected accounts or read messages in one conversation by conversationId (read-only).',
      access: 'read',
      input: {
        type: 'object',
        properties: {
          account: {
            type: 'string',
            maxLength: 120,
            description: 'Account ID (schoolfox/wibi) or child name; omit for all.',
          },
          conversationId: {
            type: 'string',
            maxLength: 120,
            description: 'Conversation ID to read messages (omit to list conversations).',
          },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: 100,
            default: 25,
          },
        },
        additionalProperties: false,
      },
    },
    read: {
      description:
        'Read one school message in full with attachments and auto-confirm a plain read receipt for the teacher. Never answers polls, forms, RSVPs, or text replies.',
      access: 'write',
      risk: 'persistent',
      input: {
        type: 'object',
        properties: {
          account: {
            type: 'string',
            maxLength: 120,
            description: 'Account ID (schoolfox/wibi) or child name; omit to search all.',
          },
          messageId: {
            type: 'string',
            minLength: 1,
            maxLength: 120,
            description: 'School message ID.',
          },
        },
        required: ['messageId'],
        additionalProperties: false,
      },
    },
    confirm: {
      description:
        'Acknowledge or mark read one school message for the teacher (idempotent). Refuses polls, surveys, event RSVPs, forms, or messages requiring text replies.',
      access: 'write',
      risk: 'persistent',
      input: {
        type: 'object',
        properties: {
          account: {
            type: 'string',
            maxLength: 120,
            description: 'Account ID (schoolfox/wibi) or child name; omit to search all.',
          },
          messageId: {
            type: 'string',
            minLength: 1,
            maxLength: 120,
            description: 'School message ID.',
          },
        },
        required: ['messageId'],
        additionalProperties: false,
      },
    },
    attachment: {
      description: 'Download one message attachment as a binary file for saving into Memore documents.',
      access: 'read',
      file: true,
      input: {
        type: 'object',
        properties: {
          account: {
            type: 'string',
            maxLength: 120,
            description: 'Account ID (schoolfox/wibi) or child name; omit to search all.',
          },
          messageId: {
            type: 'string',
            minLength: 1,
            maxLength: 120,
            description: 'School message ID.',
          },
          attachmentName: {
            type: 'string',
            minLength: 1,
            maxLength: 255,
            description: 'Exact attachment filename from read.',
          },
        },
        required: ['messageId', 'attachmentName'],
        additionalProperties: false,
      },
    },
  },
  jobs: {
    watch: { every: 150, optional: true },
  },
  hooks: ['verify'],
});

function toSchoolCtx(ctx: {
  readonly instance: { readonly settings: { readonly apiHost?: string } };
  secret(key: SecretKey): string;
  readonly state: { get(): Promise<unknown>; set(value: never): Promise<void> };
  notify?: (id: string) => Promise<void>;
}): SchoolCtx {
  return {
    apiHost: ctx.instance.settings.apiHost || 'api.schoolfox.com',
    secret: (k) => ctx.secret(k),
    state: {
      get: () => ctx.state.get(),
      set: (v: SchoolState) => ctx.state.set(v as never),
    },
    ...(ctx.notify ? { notify: (id: string) => ctx.notify!(id) } : {}),
  };
}

export default m.implement({
  tools: {
    async accounts(_input, ctx) {
      return await actionAccounts(toSchoolCtx(ctx));
    },
    async messages(input, ctx) {
      return await actionMessages(toSchoolCtx(ctx), input);
    },
    async conversations(input, ctx) {
      return await actionConversations(toSchoolCtx(ctx), input);
    },
    async read(input, ctx) {
      return await actionRead(toSchoolCtx(ctx), input);
    },
    async confirm(input, ctx) {
      return await actionConfirm(toSchoolCtx(ctx), input);
    },
    async attachment(input, ctx) {
      return await actionAttachment(toSchoolCtx(ctx), input);
    },
  },
  jobs: {
    async watch(_input, ctx) {
      return await runWatchJob(toSchoolCtx(ctx));
    },
  },
  hooks: {
    async verify(_input, ctx) {
      await runVerify(toSchoolCtx(ctx));
    },
  },
});
