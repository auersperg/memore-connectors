import {
  assertTestVector,
  canonicalSourceSha256,
  TEST_VECTOR_EXPECTED_SHA256,
} from "./build_index.ts";

Deno.test("canonicalSourceSha256 matches shared test vector", async () => {
  await assertTestVector();
  const enc = new TextEncoder();
  const actual = await canonicalSourceSha256([
    ["a.txt", enc.encode("hi")],
    ["b/c.txt", new Uint8Array(0)],
  ]);
  if (actual !== TEST_VECTOR_EXPECTED_SHA256) {
    throw new Error(`expected ${TEST_VECTOR_EXPECTED_SHA256}, got ${actual}`);
  }
});

Deno.test("canonicalSourceSha256 rejects duplicate paths", async () => {
  let threw = false;
  try {
    await canonicalSourceSha256([
      ["a.txt", new Uint8Array([1])],
      ["a.txt", new Uint8Array([2])],
    ]);
  } catch {
    threw = true;
  }
  if (!threw) {
    throw new Error("expected duplicate path error");
  }
});
