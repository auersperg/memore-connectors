// Entry point for the `caldav-calendar` (`calendar@1`) Deno 2.9.9 provider package.
// Loaded by `providers/runtime/harness.ts` over `memore-provider/1`.
import { type CaldavCredentials, resolveBaseUrlFromConfig } from "./caldav_client.ts";
import { ProviderError } from "./handles.ts";
import { CalendarProvider } from "./provider.ts";
import type {
  CalendarCreateRequest,
  CalendarDeleteRequest,
  CalendarEventsRequest,
  CalendarUpdateRequest,
  CallContext,
  InitContext,
  ProviderModule,
  SecretAccessor,
} from "./types.ts";

let activeProvider: CalendarProvider | null = null;

function requireProvider(): CalendarProvider {
  if (!activeProvider) {
    throw new ProviderError("NOT_CONFIGURED", "CalDAV calendar provider is not initialized");
  }
  return activeProvider;
}

function readCredentials(secrets: SecretAccessor): CaldavCredentials {
  const username = secrets.get("username")?.trim();
  const password = secrets.get("app_password") ?? secrets.get("password");
  if (!username) {
    throw new ProviderError("MISSING_SECRET", "Missing required `username` secret");
  }
  if (!password) {
    throw new ProviderError("MISSING_SECRET", "Missing required `app_password` secret");
  }
  return { username, password };
}

function requireWriteAccess(ctx: CallContext): void {
  if (ctx.access !== "write") {
    throw new ProviderError("FORBIDDEN", "Write access is required for this calendar operation");
  }
}

const provider: ProviderModule = {
  name: "caldav-calendar",
  capabilities: ["calendar@1"],

  init(ctx: InitContext): void {
    const baseUrl = resolveBaseUrlFromConfig(ctx.config);
    activeProvider = new CalendarProvider(baseUrl);
  },

  handlers: {
    async "calendar.calendars"(_args: unknown, ctx: CallContext) {
      const creds = readCredentials(ctx.secrets);
      return await requireProvider().calendars(creds, ctx.signal);
    },

    async "calendar.events"(args: unknown, ctx: CallContext) {
      const creds = readCredentials(ctx.secrets);
      return await requireProvider().events(
        creds,
        (args ?? {}) as CalendarEventsRequest,
        ctx.signal,
      );
    },

    async "calendar.create"(args: unknown, ctx: CallContext) {
      requireWriteAccess(ctx);
      const creds = readCredentials(ctx.secrets);
      return await requireProvider().create(
        creds,
        (args ?? {}) as CalendarCreateRequest,
        ctx.signal,
      );
    },

    async "calendar.update"(args: unknown, ctx: CallContext) {
      requireWriteAccess(ctx);
      const creds = readCredentials(ctx.secrets);
      return await requireProvider().update(
        creds,
        (args ?? {}) as CalendarUpdateRequest,
        ctx.signal,
      );
    },

    async "calendar.delete"(args: unknown, ctx: CallContext) {
      requireWriteAccess(ctx);
      const creds = readCredentials(ctx.secrets);
      return await requireProvider().delete(
        creds,
        (args ?? {}) as CalendarDeleteRequest,
        ctx.signal,
      );
    },
  },

  shutdown(): void {
    activeProvider?.clearCache();
    activeProvider = null;
  },
};

export default provider;
