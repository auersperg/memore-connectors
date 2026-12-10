/**
 * Unit tests for the 1Password `vault@1` provider package:
 * - FoldedQuery parity with Rust (`fold.rs`)
 * - Password recipe validation & generation (including P0 T7 edge cases)
 * - Safe static error classification (zero secret/input echoing)
 * - Strict metadata value stripping on `vault.item`, `vault.create`, `vault.update`
 * - All 8 `vault.*` contract handlers against the injectable stub SDK
 */

import { classifySdkError, VaultProviderError } from "../src/errors.ts";
import { FoldedQuery } from "../src/fold.ts";
import { createVaultProvider } from "../src/main.ts";
import {
  mapItemToMetadata,
  normalizeCreateCategory,
  normalizeListCategory,
  selectRevealedField,
  validateServiceAccountToken,
} from "../src/mapping.ts";
import {
  generatePasswordForRecipe,
  parseGeneratePasswordSpec,
  validatePasswordRecipe,
} from "../src/password.ts";
import type { CallContext } from "../src/types.ts";
import { createStubSdkClient, type SharedVaultFixture } from "./stub_sdk.ts";

function assert(cond: unknown, msg = "assertion failed"): asserts cond {
  if (!cond) throw new Error(msg);
}

function assertEquals(actual: unknown, expected: unknown, msg?: string): void {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) {
    throw new Error(`${msg ? msg + ": " : ""}expected ${b}, got ${a}`);
  }
}

async function assertRejectsCode(
  fn: () => Promise<unknown> | unknown,
  expectedCode: string,
): Promise<VaultProviderError> {
  try {
    await fn();
  } catch (err) {
    assert(err instanceof VaultProviderError, `expected VaultProviderError, got ${String(err)}`);
    assertEquals(err.code, expectedCode, "error code mismatch");
    return err;
  }
  throw new Error(`expected rejection with code ${expectedCode}, but succeeded`);
}

function makeCallCtx(token?: string, access: "read" | "write" = "write"): CallContext {
  const secrets = new Map<string, string>();
  if (token !== undefined) secrets.set("token", token);
  return {
    signal: new AbortController().signal,
    access,
    secretMode: "process",
    secrets: {
      mode: "process",
      get: (k) => secrets.get(k),
      require: (k) => {
        const v = secrets.get(k);
        if (!v) throw new Error(`missing ${k}`);
        return v;
      },
      keys: () => [...secrets.keys()],
    },
    readBinaryIn: () => Promise.resolve(new Uint8Array(0)),
    writeBinaryOut: () => Promise.resolve(0),
    host: {
      fetch: () => Promise.reject(new Error("unused")),
      log: () => Promise.resolve(),
    },
  };
}

const SYNTHETIC_TOKEN = "ops_synthetic_unit_test_token_123456";
const EXPIRED_TOKEN = "ops_synthetic_expired_token_123456";
const RATELIMIT_TOKEN = "ops_synthetic_ratelimit_token_123456";

function makeFixture(): SharedVaultFixture {
  return {
    validToken: SYNTHETIC_TOKEN,
    expiredToken: EXPIRED_TOKEN,
    rateLimitToken: RATELIMIT_TOKEN,
    vaults: [
      { id: "v-shared", name: "Shared" },
      { id: "v-ops", name: "Ops" },
      { id: "v-denied", name: "Restricted", forbidden: true },
    ],
    items: [
      {
        id: "item-gh",
        vaultId: "v-shared",
        title: "GitHub",
        category: "LOGIN",
        tags: ["dev", "code"],
        urls: [{ primary: true, label: "website", href: "https://github.com" }],
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-12-01T00:00:00Z",
        sections: [
          { id: "sec-prod", label: "Prod" },
          { id: "sec-dev", label: "Dev" },
        ],
        fields: [
          { id: "username", label: "username", type: "STRING", purpose: "USERNAME", value: "octocat" },
          { id: "password", label: "password", type: "CONCEALED", purpose: "PASSWORD", value: "SUPER-SECRET-PW-999" },
          { id: "otp_1", label: "one-time password", type: "OTP", value: "otpauth://totp/x?secret=BASE32", totp: "654321" },
          { id: "tok_prod", label: "Token", type: "CONCEALED", section: { id: "sec-prod", label: "Prod" }, value: "prod-tok" },
          { id: "tok_dev", label: "Token", type: "CONCEALED", section: { id: "sec-dev", label: "Dev" }, value: "dev-tok" },
          { id: "notesPlain", label: "notesPlain", type: "STRING", purpose: "NOTES", value: "Secret backup note" },
        ],
      },
      {
        id: "item-stripe",
        vaultId: "v-ops",
        title: "Stripe Prod",
        category: "API_CREDENTIAL",
        tags: ["billing"],
        urls: [{ primary: true, href: "https://dashboard.stripe.com" }],
        updatedAt: "2026-12-02T00:00:00Z",
        fields: [
          { id: "credential", label: "credential", type: "CONCEALED", value: "sk_live_synthetic_000" },
        ],
      },
      {
        id: "item-mueller",
        vaultId: "v-shared",
        title: "Müller Straße Portal",
        category: "LOGIN",
        tags: ["wien"],
        urls: [{ primary: true, href: "https://mueller.example.invalid" }],
        updatedAt: "2026-11-15T00:00:00Z",
        fields: [
          { id: "username", label: "username", type: "STRING", purpose: "USERNAME", value: "anna" },
        ],
      },
      {
        id: "item-dup-1",
        vaultId: "v-shared",
        title: "Duplicate Login",
        category: "LOGIN",
        fields: [],
      },
      {
        id: "item-dup-2",
        vaultId: "v-shared",
        title: "Duplicate Login",
        category: "LOGIN",
        fields: [],
      },
      {
        id: "item-passkey",
        vaultId: "v-shared",
        title: "Apple Passkey",
        category: "LOGIN",
        fields: [
          { id: "username", label: "username", type: "STRING", purpose: "USERNAME", value: "user" },
          { id: "pk_1", label: "passkey", type: "PASSKEY", value: "" },
        ],
      },
    ],
  };
}

Deno.test("FoldedQuery matches German umlauts, diacritics, Cyrillic, and tiers", () => {
  const q = FoldedQuery.parse("Mueller Anna")!;
  assert(q.matchesText("Anna Müller"));
  assert(q.matchesFields(["Anna", "Müller"]));
  assertEquals(q.matchTier("Müller Anna"), 0);
  assertEquals(q.matchTier("Müller Anna GmbH"), 1);
  assertEquals(q.matchTier("Anna Müller"), 2);

  const q2 = FoldedQuery.parse("Müller Strasse")!;
  assert(q2.matchesText("Mueller Straße 12, Wien"));

  const q3 = FoldedQuery.parse("Cafe elka")!;
  assert(q3.matchesText("Café Elka"));

  const ru = FoldedQuery.parse("елка йогурт")!;
  assert(ru.matchesText("Ёлка и йогурт"));
  assert(!ru.matchesText("Ёлка и иогурт"));
});

Deno.test("password recipes validate and generate across standard and SDK edge cases", async () => {
  assertEquals(validatePasswordRecipe("letters, digits, 24"), "letters,digits,24");
  await assertRejectsCode(() => validatePasswordRecipe("letters;rm -rf"), "INVALID_INPUT");
  await assertRejectsCode(() => validatePasswordRecipe("letters,999"), "INVALID_INPUT");
  await assertRejectsCode(() => validatePasswordRecipe("12,24"), "INVALID_INPUT");
  await assertRejectsCode(() => validatePasswordRecipe(""), "INVALID_INPUT");

  // Standard Random delegates to SDK generator; raw-string throw falls back safely.
  let sdkCalls = 0;
  const pw1 = await generatePasswordForRecipe(
    parseGeneratePasswordSpec("letters,digits,symbols,24")!,
    (recipe) => {
      sdkCalls += 1;
      assertEquals(recipe.type, "Random");
      return "A".repeat(24);
    },
  );
  assertEquals(sdkCalls, 1);
  assertEquals(pw1.length, 24);

  // Raw string throw from invoke_sync falls back to Web Crypto without crashing.
  const pwFallback = await generatePasswordForRecipe(
    parseGeneratePasswordSpec("letters,digits,16")!,
    () => {
      throw "wasm raw string failure";
    },
  );
  assertEquals(pwFallback.length, 16);
  assert(/^[A-Za-z0-9]{16}$/.test(pwFallback));

  // Edge cases: length < 8, symbols-only, Pin > 16 all succeed via Web Crypto.
  const pwShort = await generatePasswordForRecipe(parseGeneratePasswordSpec("letters,4")!);
  assertEquals(pwShort.length, 4);
  assert(/^[A-Za-z]{4}$/.test(pwShort));

  const pwSymbols = await generatePasswordForRecipe(parseGeneratePasswordSpec("symbols,12")!);
  assertEquals(pwSymbols.length, 12);
  assert(!/[A-Za-z0-9]/.test(pwSymbols));

  const pwLongPin = await generatePasswordForRecipe(parseGeneratePasswordSpec("digits,32")!);
  assertEquals(pwLongPin.length, 32);
  assert(/^\d{32}$/.test(pwLongPin));
});

Deno.test("error classification maps 403/401/404/429/CONFLICT safely without echoing input", () => {
  assertEquals(classifySdkError("failed to DecodeSACredentials").code, "UNAUTHORIZED");
  assertEquals(classifySdkError("429 Too Many Requests").code, "RATE_LIMITED");
  assertEquals(classifySdkError('"secret-title" isn\'t an item').code, "NOT_FOUND");
  assert(!classifySdkError('"secret-title" isn\'t an item').message.includes("secret-title"));
  assertEquals(
    classifySdkError("(403) Forbidden: You are not authorized to access this resource.").code,
    "FORBIDDEN",
  );
  assertEquals(classifySdkError('{"status":403,"message":"denied"}').code, "FORBIDDEN");
  assertEquals(classifySdkError("ambiguous item title").code, "CONFLICT");
  assertEquals(classifySdkError("unknown network reset").code, "UNAVAILABLE");
});

Deno.test("token and category validation match Rust cli/args.rs", async () => {
  assertEquals(validateServiceAccountToken(`  ${SYNTHETIC_TOKEN}  `), SYNTHETIC_TOKEN);
  await assertRejectsCode(() => validateServiceAccountToken("not_ops_token_123456"), "INVALID_INPUT");
  await assertRejectsCode(() => validateServiceAccountToken("ops_short"), "INVALID_INPUT");
  await assertRejectsCode(() => validateServiceAccountToken("ops_has space_123456"), "INVALID_INPUT");

  assertEquals(normalizeCreateCategory("api_credential"), {
    sdk: "ApiCredentials",
    canonical: "API_CREDENTIAL",
  });
  assertEquals(normalizeListCategory("ssh-key"), "SSH_KEY");
  assertEquals(normalizeListCategory("wireless_router"), "WIRELESS_ROUTER");
  await assertRejectsCode(() => normalizeListCategory("bogus"), "INVALID_INPUT");
  await assertRejectsCode(() => normalizeListCategory("   "), "INVALID_INPUT");
  await assertRejectsCode(() => normalizeCreateCategory("ssh_key"), "INVALID_INPUT");
});

Deno.test("metadata mapper strictly strips every secret, username, OTP, and note value", () => {
  const fixture = makeFixture();
  const stub = createStubSdkClient(fixture, SYNTHETIC_TOKEN);
  const stored = stub.getStoredItem("item-gh")!;
  const meta = mapItemToMetadata(stored.item, { id: "v-shared", name: "Shared" });
  const json = JSON.stringify(meta);

  for (
    const secret of [
      "octocat",
      "SUPER-SECRET-PW-999",
      "BASE32",
      "654321",
      "prod-tok",
      "dev-tok",
      "Secret backup note",
    ]
  ) {
    assert(!json.includes(secret), `leaked secret ${secret} in metadata: ${json}`);
  }
  assertEquals(meta.hasOtp, true);
  assertEquals(meta.category, "LOGIN");
  assertEquals(meta.fields.length, 6);
  const notesField = meta.fields.find((f) => f.id === "notesPlain");
  assert(notesField !== undefined, "expected synthesized notesPlain metadata");
  assertEquals(notesField.purpose, "NOTES");
  assertEquals(notesField.hasValue, true);
  assertEquals(notesField.concealed, false);

  // Reveal still returns the note or exact field cleanly.
  const revealedNote = selectRevealedField(stored.item, "notesPlain");
  assertEquals(revealedNote.field.value, "Secret backup note");
});

Deno.test("full vault@1 handler suite against stub SDK", async () => {
  const fixture = makeFixture();
  const provider = createVaultProvider({
    createClient: (tok) => Promise.resolve(createStubSdkClient(fixture, tok).client),
  });
  const h = provider.handlers!;
  const ctx = makeCallCtx(SYNTHETIC_TOKEN);

  // 1. vault.vaults
  const vaultsRes = await h["vault.vaults"]({}, ctx) as { vaults: Array<{ id: string; name: string }> };
  assertEquals(vaultsRes.vaults.length, 3);
  assertEquals(vaultsRes.vaults[0], { id: "v-shared", name: "Shared" });

  // 2. vault.items (by vault name, category filter, folded query, limit/truncated)
  const itemsByName = await h["vault.items"]({ vault: "Ops", category: "api_credential", query: "billing stripe" }, ctx) as {
    items: Array<{ id: string; category: string }>;
    total: number;
    truncated?: boolean;
  };
  assertEquals(itemsByName.total, 1);
  assertEquals(itemsByName.truncated, undefined);
  assertEquals(itemsByName.items[0].id, "item-stripe");
  assertEquals(itemsByName.items[0].category, "API_CREDENTIAL");

  const foldedHit = await h["vault.items"]({ vault: "v-shared", query: "mueller strasse" }, ctx) as {
    items: Array<{ id: string }>;
    total: number;
  };
  assertEquals(foldedHit.total, 1);
  assertEquals(foldedHit.items[0].id, "item-mueller");

  const truncated = await h["vault.items"]({ vault: "v-shared", limit: 2 }, ctx) as {
    items: Array<{ id: string }>;
    total: number;
    truncated?: boolean;
  };
  assertEquals(truncated.items.length, 2);
  assertEquals(truncated.total, 5);
  assertEquals(truncated.truncated, true);

  // 3. vault.item (metadata stripped; resolve by title; conflict on ambiguous title)
  const itemMeta = await h["vault.item"]({ vault: "Shared", item: "GitHub" }, ctx) as {
    id: string;
    hasOtp: boolean;
    fields: Array<Record<string, unknown>>;
  };
  assertEquals(itemMeta.id, "item-gh");
  assertEquals(itemMeta.hasOtp, true);
  assert(itemMeta.fields.every((f) => !("value" in f) && !("totp" in f)));

  await assertRejectsCode(
    () => h["vault.item"]({ vault: "v-shared", item: "Duplicate Login" }, ctx),
    "CONFLICT",
  );
  await assertRejectsCode(
    () => h["vault.item"]({ vault: "v-denied", item: "item-gh" }, ctx),
    "FORBIDDEN",
  );

  // 4. vault.reveal (single field, ambiguity -> CONFLICT, section disambiguation, NOT_FOUND)
  const revealed = await h["vault.reveal"]({ vault: "v-shared", item: "item-gh", field: "password" }, ctx) as {
    itemId: string;
    vaultId: string;
    field: { label: string; value: string };
  };
  assertEquals(revealed.itemId, "item-gh");
  assertEquals(revealed.field.value, "SUPER-SECRET-PW-999");

  await assertRejectsCode(
    () => h["vault.reveal"]({ vault: "v-shared", item: "item-gh", field: "Token" }, ctx),
    "CONFLICT",
  );
  const disambig = await h["vault.reveal"](
    { vault: "v-shared", item: "item-gh", field: "Token", section: "prod" },
    ctx,
  ) as { field: { value: string; section: string } };
  assertEquals(disambig.field.value, "prod-tok");
  assertEquals(disambig.field.section, "Prod");

  await assertRejectsCode(
    () => h["vault.reveal"]({ vault: "v-shared", item: "item-gh", field: "missing" }, ctx),
    "NOT_FOUND",
  );

  // 5. vault.otp
  const otp = await h["vault.otp"]({ vault: "v-shared", item: "item-gh" }, ctx) as {
    itemId: string;
    vault: string;
    code: string;
  };
  assertEquals(otp, { itemId: "item-gh", vault: "v-shared", code: "654321" });

  await assertRejectsCode(
    () => h["vault.otp"]({ vault: "v-ops", item: "item-stripe" }, ctx),
    "NOT_FOUND",
  );

  // 6. vault.create (with generatePassword + sections + notes; returned metadata has NO values)
  const created = await h["vault.create"]({
    vault: "v-ops",
    category: "login",
    title: "New Service",
    url: "https://svc.example.invalid",
    tags: ["prod"],
    fields: [
      { label: "username", value: "svc-user" },
      { label: "API Key", value: "key-123", type: "concealed", section: "Secrets" },
      { label: "notes", value: "Created note", type: "notes" },
    ],
    generatePassword: "letters,digits,20",
  }, ctx) as { id: string; fields: Array<{ id?: string; label: string; hasValue: boolean }> };
  assert(created.id.startsWith("created-"));
  assert(!JSON.stringify(created).includes("svc-user"));
  assert(!JSON.stringify(created).includes("key-123"));
  assert(!JSON.stringify(created).includes("Created note"));
  const revealedGenPw = await h["vault.reveal"](
    { vault: "v-ops", item: created.id, field: "password" },
    ctx,
  ) as { field: { value: string } };
  assertEquals(revealedGenPw.field.value.length, 20);

  // 7. vault.update (patch fields + URL clear + Passkey guard)
  const updated = await h["vault.update"]({
    vault: "v-ops",
    item: created.id,
    title: "New Service v2",
    url: "",
    tags: ["prod", "v2"],
    fields: [{ label: "username", value: "svc-user-2" }],
  }, ctx) as { title: string; urls?: string[]; tags?: string[] };
  assertEquals(updated.title, "New Service v2");
  assertEquals(updated.urls, undefined);
  assertEquals(updated.tags, ["prod", "v2"]);

  const revealedUpdatedUser = await h["vault.reveal"](
    { vault: "v-ops", item: created.id, field: "username" },
    ctx,
  ) as { field: { value: string } };
  assertEquals(revealedUpdatedUser.field.value, "svc-user-2");

  // Passkey guard must return CONFLICT.
  await assertRejectsCode(
    () =>
      h["vault.update"]({
        vault: "v-shared",
        item: "item-passkey",
        fields: [{ label: "username", value: "other" }],
      }, ctx),
    "CONFLICT",
  );

  // No-op update must return INVALID_INPUT.
  await assertRejectsCode(
    () => h["vault.update"]({ vault: "v-ops", item: created.id }, ctx),
    "INVALID_INPUT",
  );

  // 8. vault.archive (reversible; afterwards item is NOT_FOUND)
  const archived = await h["vault.archive"]({ vault: "v-ops", item: created.id }, ctx) as {
    archived: boolean;
    itemId: string;
    vault: string;
  };
  assertEquals(archived, { archived: true, itemId: created.id, vault: "v-ops" });
  await assertRejectsCode(
    () => h["vault.item"]({ vault: "v-ops", item: created.id }, ctx),
    "NOT_FOUND",
  );

  // 9. Auth / rate-limit / missing-secret errors
  await assertRejectsCode(() => h["vault.vaults"]({}, makeCallCtx(undefined)), "MISSING_SECRET");
  await assertRejectsCode(() => h["vault.vaults"]({}, makeCallCtx(EXPIRED_TOKEN)), "UNAUTHORIZED");
  await assertRejectsCode(() => h["vault.vaults"]({}, makeCallCtx(RATELIMIT_TOKEN)), "RATE_LIMITED");
});
