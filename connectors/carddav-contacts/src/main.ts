/**
 * Memore `contacts@1` provider (`carddav-contacts`): generic CardDAV with Apple iCloud preset.
 *
 * Exports handlers keyed by `contacts@1` contract method name for `providers/runtime/harness.ts`.
 */
import {
  CarddavContactsService,
  type CarddavCredentials,
  DEFAULT_ICLOUD_CONTACTS_BASE_URL,
  resolveBaseUrlFromConfig,
} from "./carddav.ts";
import { ProviderError } from "./error.ts";
import type {
  CallContext,
  ContactsBatchUpdateRequest,
  ContactsCreateRequest,
  ContactsDeleteRequest,
  ContactsGetRequest,
  ContactsGroupCreateRequest,
  ContactsGroupDeleteRequest,
  ContactsGroupMembershipRequest,
  ContactsGroupMembersRequest,
  ContactsGroupRenameRequest,
  ContactsGroupsListRequest,
  ContactsRestoreRequest,
  ContactsSearchRequest,
  ContactsUpdateRequest,
  InitContext,
  ProviderModule,
} from "./types.ts";

let service = new CarddavContactsService(new URL(DEFAULT_ICLOUD_CONTACTS_BASE_URL));

function extractCredentials(ctx: CallContext): CarddavCredentials {
  const username = ctx.secrets.get("username")?.trim();
  const password = ctx.secrets.get("app_password") ?? ctx.secrets.get("password");
  if (!username) {
    throw new ProviderError("MISSING_SECRET", "Missing required `username` secret");
  }
  if (!password) {
    throw new ProviderError("MISSING_SECRET", "Missing required `app_password` secret");
  }
  return { username, password };
}

const provider: ProviderModule = {
  name: "carddav-contacts",
  capabilities: ["contacts@1"],

  init(ctx: InitContext): void {
    const { baseUrl, userAgent } = resolveBaseUrlFromConfig(ctx.config);
    service = new CarddavContactsService(baseUrl, userAgent);
  },

  handlers: {
    "contacts.books"(_args: unknown, ctx: CallContext) {
      const creds = extractCredentials(ctx);
      return service.books(creds, ctx.signal);
    },

    "contacts.search"(args: unknown, ctx: CallContext) {
      const creds = extractCredentials(ctx);
      return service.search(creds, (args ?? {}) as ContactsSearchRequest, ctx.signal);
    },

    "contacts.get"(args: unknown, ctx: CallContext) {
      const creds = extractCredentials(ctx);
      return service.get(creds, (args ?? {}) as ContactsGetRequest, ctx.signal);
    },

    "contacts.create"(args: unknown, ctx: CallContext) {
      const creds = extractCredentials(ctx);
      return service.create(
        creds,
        (args ?? {}) as ContactsCreateRequest,
        () => ctx.readBinaryIn(),
        ctx.signal,
      );
    },

    "contacts.update"(args: unknown, ctx: CallContext) {
      const creds = extractCredentials(ctx);
      return service.update(
        creds,
        (args ?? {}) as ContactsUpdateRequest,
        () => ctx.readBinaryIn(),
        ctx.signal,
      );
    },

    "contacts.batchUpdate"(args: unknown, ctx: CallContext) {
      const creds = extractCredentials(ctx);
      return service.batchUpdate(creds, (args ?? {}) as ContactsBatchUpdateRequest, ctx.signal);
    },

    "contacts.delete"(args: unknown, ctx: CallContext) {
      const creds = extractCredentials(ctx);
      return service.deleteContact(creds, (args ?? {}) as ContactsDeleteRequest, ctx.signal);
    },

    "contacts.groups.list"(args: unknown, ctx: CallContext) {
      const creds = extractCredentials(ctx);
      return service.groupsList(creds, (args ?? {}) as ContactsGroupsListRequest, ctx.signal);
    },

    "contacts.groups.members"(args: unknown, ctx: CallContext) {
      const creds = extractCredentials(ctx);
      return service.groupsMembers(creds, (args ?? {}) as ContactsGroupMembersRequest, ctx.signal);
    },

    "contacts.groups.create"(args: unknown, ctx: CallContext) {
      const creds = extractCredentials(ctx);
      return service.groupsCreate(creds, (args ?? {}) as ContactsGroupCreateRequest, ctx.signal);
    },

    "contacts.groups.rename"(args: unknown, ctx: CallContext) {
      const creds = extractCredentials(ctx);
      return service.groupsRename(creds, (args ?? {}) as ContactsGroupRenameRequest, ctx.signal);
    },

    "contacts.groups.delete"(args: unknown, ctx: CallContext) {
      const creds = extractCredentials(ctx);
      return service.groupsDelete(creds, (args ?? {}) as ContactsGroupDeleteRequest, ctx.signal);
    },

    "contacts.groups.addMembers"(args: unknown, ctx: CallContext) {
      const creds = extractCredentials(ctx);
      return service.groupsMutateMembers(
        creds,
        (args ?? {}) as ContactsGroupMembershipRequest,
        "add",
        ctx.signal,
      );
    },

    "contacts.groups.removeMembers"(args: unknown, ctx: CallContext) {
      const creds = extractCredentials(ctx);
      return service.groupsMutateMembers(
        creds,
        (args ?? {}) as ContactsGroupMembershipRequest,
        "remove",
        ctx.signal,
      );
    },

    "contacts.restore"(args: unknown, ctx: CallContext) {
      const creds = extractCredentials(ctx);
      return service.restore(creds, (args ?? {}) as ContactsRestoreRequest, ctx.signal);
    },
  },

  shutdown(): void {
    service.clearCaches();
  },
};

export default provider;
