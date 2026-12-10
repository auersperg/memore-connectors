/**
 * Verifies vendored `sdk/` integrity and (when a core checkout path is provided)
 * byte-for-byte equality with `<core>/providers/sdk/`.
 *
 * Usage:
 *   deno run --allow-read scripts/check_sdk_sync.ts [path/to/memore-core]
 */

function toHex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256File(path: string): Promise<string> {
  const bytes = await Deno.readFile(path);
  return toHex(await crypto.subtle.digest("SHA-256", bytes));
}

async function collectFiles(root: string, dir: string, out: Map<string, string>): Promise<void> {
  const names: string[] = [];
  for await (const entry of Deno.readDir(dir)) {
    names.push(entry.name);
  }
  names.sort();
  for (const name of names) {
    if (name === ".DS_Store") continue;
    const full = `${dir}/${name}`;
    const st = await Deno.lstat(full);
    if (st.isSymlink) {
      throw new Error(`Forbidden symlink in SDK tree: ${full}`);
    }
    if (st.isDirectory) {
      await collectFiles(root, full, out);
    } else if (st.isFile) {
      const rel = full.slice(root.length + 1);
      out.set(rel, full);
    }
  }
}

function parseVersionFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) {
      throw new Error(`Invalid SDK_VERSION line: ${line}`);
    }
    out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return out;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

async function main(): Promise<void> {
  const repoRoot = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
  const vendoredSdk = `${repoRoot}/sdk`;
  const versionPath = `${vendoredSdk}/SDK_VERSION`;

  const versionText = await Deno.readTextFile(versionPath);
  const meta = parseVersionFile(versionText);
  for (const required of ["core_commit", "contracts_sha256", "schema_sha256"]) {
    if (!meta[required]) {
      throw new Error(`Missing required field "${required}" in sdk/SDK_VERSION`);
    }
  }

  const actualContractsSha = await sha256File(`${vendoredSdk}/contracts.ts`);
  if (actualContractsSha !== meta.contracts_sha256) {
    throw new Error(
      `sdk/contracts.ts SHA-256 mismatch: SDK_VERSION has ${meta.contracts_sha256}, actual is ${actualContractsSha}`,
    );
  }
  const actualSchemaSha = await sha256File(`${vendoredSdk}/contracts.schema.json`);
  if (actualSchemaSha !== meta.schema_sha256) {
    throw new Error(
      `sdk/contracts.schema.json SHA-256 mismatch: SDK_VERSION has ${meta.schema_sha256}, actual is ${actualSchemaSha}`,
    );
  }

  const coreArg = Deno.args[0];
  if (!coreArg) {
    console.log(
      `SDK_VERSION OK (core_commit=${meta.core_commit.slice(0, 7)}, contracts_sha256=${actualContractsSha.slice(0, 12)}…)`,
    );
    return;
  }

  const coreSdk = `${coreArg.replace(/\/+$/, "")}/providers/sdk`;
  try {
    const st = await Deno.stat(coreSdk);
    if (!st.isDirectory) {
      throw new Error(`Not a directory: ${coreSdk}`);
    }
  } catch (err) {
    throw new Error(`Core SDK directory not found at ${coreSdk}: ${err}`);
  }

  const vendoredFiles = new Map<string, string>();
  await collectFiles(vendoredSdk, vendoredSdk, vendoredFiles);
  vendoredFiles.delete("SDK_VERSION");

  const coreFiles = new Map<string, string>();
  await collectFiles(coreSdk, coreSdk, coreFiles);

  const diffs: string[] = [];
  for (const [rel, corePath] of coreFiles.entries()) {
    const vendoredPath = vendoredFiles.get(rel);
    if (!vendoredPath) {
      diffs.push(`missing in catalog sdk/: ${rel}`);
      continue;
    }
    const [a, b] = await Promise.all([Deno.readFile(corePath), Deno.readFile(vendoredPath)]);
    if (!bytesEqual(a, b)) {
      diffs.push(`content differs: ${rel}`);
    }
  }
  for (const rel of vendoredFiles.keys()) {
    if (!coreFiles.has(rel)) {
      diffs.push(`extra in catalog sdk/: ${rel}`);
    }
  }

  if (diffs.length > 0) {
    console.error("SDK sync check failed:");
    for (const d of diffs) console.error(`  - ${d}`);
    Deno.exit(1);
  }

  console.log(
    `SDK sync OK (${coreFiles.size} files match ${coreSdk}; core_commit=${meta.core_commit.slice(0, 7)})`,
  );
}

if (import.meta.main) {
  await main();
}
