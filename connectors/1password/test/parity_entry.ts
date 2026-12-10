/**
 * Test-only provider entrypoint used by `backend/tests/provider_parity_vault.rs`.
 *
 * Runs the real production `createVaultProvider` handlers inside a real Deno 2.9.9
 * worker through `harness.ts`, injecting the in-memory SDK stub initialized from
 * the synthetic fixture passed in `init.config.fixture`.
 */

import { createVaultProvider } from "../src/main.ts";
import type { InitContext, ProviderModule } from "../src/types.ts";
import { createStubSdkClient, type SharedVaultFixture, type StubSdkHandle } from "./stub_sdk.ts";

let fixture: SharedVaultFixture | null = null;
let lastHandle: StubSdkHandle | null = null;

const inner = createVaultProvider({
  createClient(token: string) {
    if (!fixture) {
      throw new Error("parity fixture not initialized");
    }
    lastHandle = createStubSdkClient(fixture, token);
    return Promise.resolve(lastHandle.client);
  },
  generatePassword(recipe) {
    // Deterministic valid-length password matching recipe character classes for parity checks.
    if (recipe.type === "Pin") {
      return "7".repeat(recipe.parameters.length);
    }
    const base = "Aa1!" + "bC2@".repeat(16);
    const filtered = base
      .split("")
      .filter((ch) => {
        if (!recipe.parameters.includeDigits && /\d/.test(ch)) return false;
        if (!recipe.parameters.includeSymbols && /[^a-zA-Z0-9]/.test(ch)) return false;
        return true;
      })
      .join("");
    return filtered.repeat(10).slice(0, recipe.parameters.length);
  },
});

const parityProvider: ProviderModule = {
  name: inner.name,
  capabilities: inner.capabilities,

  async init(ctx: InitContext): Promise<void> {
    const cfg = (ctx.config ?? {}) as { fixture?: SharedVaultFixture };
    fixture = cfg.fixture ?? null;
    lastHandle = null;
    if (inner.init) {
      await inner.init(ctx);
    }
  },

  handlers: {
    ...(inner.handlers ?? {}),
    // Test-only inspection helper so parity tests can verify stored server state
    // (including generated passwords and archived flags) without revealing via MCP.
    "_test.inspectItem"(args: unknown) {
      const id = String(((args ?? {}) as { id?: string }).id ?? "");
      if (!lastHandle) return { found: false };
      const entry = lastHandle.getStoredItem(id);
      if (!entry) return { found: false };
      return {
        found: true,
        archived: entry.archived,
        item: entry.item,
      };
    },
  },

  shutdown() {
    fixture = null;
    lastHandle = null;
    return inner.shutdown?.();
  },
};

export default parityProvider;
