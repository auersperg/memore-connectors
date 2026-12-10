/**
 * Generates or verifies the catalog `index.json` (schema v1).
 *
 * Usage:
 *   deno run --allow-read --allow-write scripts/build_index.ts          # regenerate index.json
 *   deno run --allow-read scripts/build_index.ts --check                # fail if index.json is stale
 */

const FORBIDDEN_EXTS = [".node", ".so", ".dylib", ".dll", ".exe"];
const VALID_ID = /^[a-z0-9][a-z0-9_-]{0,31}$/;

/**
 * Shared canonical SHA-256 test vector:
 *   files: `a.txt` = "hi", `b/c.txt` = "" (empty)
 * Must match `providers::catalog::canonical_source_sha256` in Memore core.
 */
export const TEST_VECTOR_EXPECTED_SHA256 =
  "006c3bcd6ddac0463c7a07cb1153a81433b8410d327d3225dcfcfd7b19e0c4ce";

interface CatalogMetadata {
  summary: string;
  presets: string[];
}

const CATALOG_METADATA: Record<string, CatalogMetadata> = {
  "1password": {
    summary:
      "Connect a 1Password service account to browse vaults, manage items, and reveal secrets or OTP codes on request.",
    presets: [],
  },
  "caldav-calendar": {
    summary:
      "Connect Apple iCloud or any CalDAV calendar to read, create, update, and delete events.",
    presets: ["icloud", "generic"],
  },
  "carddav-contacts": {
    summary:
      "Connect Apple iCloud or any CardDAV address book to search, edit, and organize contacts and groups.",
    presets: ["icloud", "generic"],
  },
  gmail: {
    summary:
      "Connect Gmail via OAuth to search, read, draft, send, label, and watch email.",
    presets: [],
  },
  "google-calendar": {
    summary:
      "Connect Google Calendar via OAuth to view, create, update, and delete events.",
    presets: [],
  },
  "google-contacts": {
    summary:
      "Connect Google Contacts via OAuth to search, edit, and organize contacts and groups.",
    presets: [],
  },
  "imap-mail": {
    summary:
      "Connect Apple iCloud Mail or any IMAP/SMTP server to search, read, draft, send, and watch email.",
    presets: ["icloud", "generic"],
  },
  school: {
    summary:
      "Read SchoolFox and WiBi school notices, teacher chats, and attachments, and confirm plain read receipts.",
    presets: [],
  },
};

export interface CatalogEntry {
  id: string;
  kind: "provider" | "custom";
  name: string;
  version: string;
  summary: string;
  categories: string[];
  path: string;
  files: string[];
  sourceSha256: string;
  presets: string[];
}

export interface CatalogIndex {
  schema: 1;
  connectors: CatalogEntry[];
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(a.byteLength, b.byteLength);
  for (let i = 0; i < len; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.byteLength - b.byteLength;
}

function compareStringsByUtf8(a: string, b: string): number {
  const enc = new TextEncoder();
  return compareBytes(enc.encode(a), enc.encode(b));
}

function toHex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Computes canonical source SHA-256 over `(path, bytes)` entries:
 * For each path sorted by UTF-8 byte order, concatenates:
 *   `path` UTF-8 bytes || 0x00 || decimal ASCII byte length || 0x00 || raw content bytes
 */
export async function canonicalSourceSha256(
  entries: ReadonlyArray<readonly [string, Uint8Array]>,
): Promise<string> {
  const enc = new TextEncoder();
  const encoded = entries.map(([path, bytes]) => ({
    path,
    pathBytes: enc.encode(path),
    bytes,
  }));
  encoded.sort((a, b) => compareBytes(a.pathBytes, b.pathBytes));

  for (let i = 1; i < encoded.length; i++) {
    if (encoded[i - 1].path === encoded[i].path) {
      throw new Error(`Duplicate path in canonicalSourceSha256: ${encoded[i].path}`);
    }
  }

  const zero = new Uint8Array([0]);
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (const item of encoded) {
    const lenBytes = enc.encode(String(item.bytes.byteLength));
    chunks.push(item.pathBytes, zero, lenBytes, zero, item.bytes);
    total += item.pathBytes.byteLength + 1 + lenBytes.byteLength + 1 + item.bytes.byteLength;
  }

  const buf = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    buf.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return toHex(await crypto.subtle.digest("SHA-256", buf));
}

export async function assertTestVector(): Promise<void> {
  const enc = new TextEncoder();
  const forward = await canonicalSourceSha256([
    ["a.txt", enc.encode("hi")],
    ["b/c.txt", new Uint8Array(0)],
  ]);
  if (forward !== TEST_VECTOR_EXPECTED_SHA256) {
    throw new Error(
      `Canonical SHA-256 test vector mismatch: expected ${TEST_VECTOR_EXPECTED_SHA256}, got ${forward}`,
    );
  }
  const reversed = await canonicalSourceSha256([
    ["b/c.txt", new Uint8Array(0)],
    ["a.txt", enc.encode("hi")],
  ]);
  if (reversed !== TEST_VECTOR_EXPECTED_SHA256) {
    throw new Error(
      `Canonical SHA-256 test vector (reversed order) mismatch: expected ${TEST_VECTOR_EXPECTED_SHA256}, got ${reversed}`,
    );
  }
}

function assertValidRelPath(rel: string, label: string): void {
  if (
    typeof rel !== "string" ||
    rel.length === 0 ||
    rel.length > 200 ||
    rel.startsWith("/") ||
    rel.endsWith("/") ||
    rel.includes("\\") ||
    rel.includes("//") ||
    rel.split("/").some((seg) => seg === "" || seg === "." || seg === "..")
  ) {
    throw new Error(`Invalid relative path in ${label}: ${String(rel)}`);
  }
  if (FORBIDDEN_EXTS.some((ext) => rel.toLowerCase().endsWith(ext))) {
    throw new Error(`Forbidden native binary in ${label}: ${rel}`);
  }
}

async function readRegularFile(path: string, label: string): Promise<Uint8Array> {
  const st = await Deno.lstat(path);
  if (st.isSymlink) {
    throw new Error(`Forbidden symlink in ${label}: ${path}`);
  }
  if (!st.isFile) {
    throw new Error(`Expected regular file in ${label}: ${path}`);
  }
  return await Deno.readFile(path);
}

async function listSrcFiles(dir: string, root: string, out: string[]): Promise<void> {
  try {
    const st = await Deno.lstat(dir);
    if (!st.isDirectory) return;
  } catch {
    return;
  }
  for await (const e of Deno.readDir(dir)) {
    const full = `${dir}/${e.name}`;
    const st = await Deno.lstat(full);
    if (st.isSymlink) throw new Error(`Forbidden symlink: ${full}`);
    if (st.isDirectory) {
      await listSrcFiles(full, root, out);
    } else if (st.isFile) {
      out.push(full.slice(root.length + 1));
    }
  }
}

async function buildCatalogIndex(repoRoot: string): Promise<CatalogIndex> {
  const connectorsRoot = `${repoRoot}/connectors`;
  const dirNames: string[] = [];
  for await (const e of Deno.readDir(connectorsRoot)) {
    if (e.isDirectory) dirNames.push(e.name);
  }
  dirNames.sort(compareStringsByUtf8);

  const connectors: CatalogEntry[] = [];

  for (const dirName of dirNames) {
    const connDir = `${connectorsRoot}/${dirName}`;
    const manifestPath = `${connDir}/manifest.json`;
    const manifestRaw = await readRegularFile(manifestPath, `${dirName}/manifest.json`);
    const manifest = JSON.parse(new TextDecoder().decode(manifestRaw)) as Record<string, unknown>;

    const isProvider = manifest.runtime === "deno-v1";
    const kind: "provider" | "custom" = isProvider ? "provider" : "custom";
    const id = isProvider ? manifest.id : manifest.slug;
    if (typeof id !== "string" || !VALID_ID.test(id)) {
      throw new Error(`Invalid connector id in ${manifestPath}: ${String(id)}`);
    }
    if (id !== dirName) {
      throw new Error(`Connector directory "${dirName}" does not match manifest id "${id}"`);
    }

    const name = manifest.name;
    const version = manifest.version;
    if (typeof name !== "string" || name.length === 0) {
      throw new Error(`Missing manifest name for ${id}`);
    }
    if (typeof version !== "string" || version.length === 0) {
      throw new Error(`Missing manifest version for ${id}`);
    }

    let files: string[];
    let categories: string[];

    if (kind === "provider") {
      const manifestFiles = manifest.files;
      if (!Array.isArray(manifestFiles) || manifestFiles.length === 0) {
        throw new Error(`Provider ${id} must declare non-empty manifest.files`);
      }
      const seen = new Set<string>(["manifest.json", "deno.json", "deno.lock"]);
      const declared: string[] = [];
      for (const rel of manifestFiles) {
        if (typeof rel !== "string") {
          throw new Error(`Non-string entry in ${id} manifest.files`);
        }
        assertValidRelPath(rel, `${id}.files`);
        if (!seen.has(rel)) {
          seen.add(rel);
          declared.push(rel);
        }
      }
      declared.sort(compareStringsByUtf8);
      files = ["manifest.json", "deno.json", "deno.lock", ...declared];

      // Ensure every file in src/ is declared in manifest.files.
      const srcFiles: string[] = [];
      await listSrcFiles(`${connDir}/src`, connDir, srcFiles);
      for (const rel of srcFiles) {
        if (!seen.has(rel)) {
          throw new Error(`Provider ${id} has undeclared src file: ${rel}`);
        }
      }

      const impls = manifest.implements;
      if (!Array.isArray(impls) || impls.length === 0) {
        throw new Error(`Provider ${id} must declare non-empty implements`);
      }
      const catSet = new Set<string>();
      for (const entry of impls) {
        if (typeof entry !== "string" || !entry.includes("@")) {
          throw new Error(`Invalid implements entry in ${id}: ${String(entry)}`);
        }
        catSet.add(entry.split("@")[0]);
      }
      categories = [...catSet];
    } else {
      files = ["manifest.json", "connector.js"];
      categories = ["custom"];
    }

    const fileEntries: Array<[string, Uint8Array]> = [];
    for (const rel of files) {
      assertValidRelPath(rel, `${id}.files`);
      const bytes = await readRegularFile(`${connDir}/${rel}`, `${id}/${rel}`);
      fileEntries.push([rel, bytes]);
    }

    const sourceSha256 = await canonicalSourceSha256(fileEntries);
    const meta = CATALOG_METADATA[id];
    const summary = meta?.summary ??
      (typeof manifest.description === "string" ? manifest.description : "");
    if (summary.length === 0 || summary.length > 160) {
      throw new Error(
        `Summary for ${id} must be 1..=160 chars (got ${summary.length})`,
      );
    }

    connectors.push({
      id,
      kind,
      name,
      version,
      summary,
      categories,
      path: `connectors/${id}`,
      files,
      sourceSha256,
      presets: meta?.presets ?? [],
    });
  }

  return {
    schema: 1,
    connectors,
  };
}

async function main(): Promise<void> {
  await assertTestVector();

  const checkOnly = Deno.args.includes("--check");
  const repoRoot = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
  const indexPath = `${repoRoot}/index.json`;

  const index = await buildCatalogIndex(repoRoot);
  const rendered = JSON.stringify(index, null, 2) + "\n";

  if (checkOnly) {
    let existing: string;
    try {
      existing = await Deno.readTextFile(indexPath);
    } catch {
      console.error("index.json is missing. Run: deno run --allow-read --allow-write scripts/build_index.ts");
      Deno.exit(1);
    }
    if (existing !== rendered) {
      console.error(
        "index.json is stale. Run: deno run --allow-read --allow-write scripts/build_index.ts",
      );
      Deno.exit(1);
    }
    console.log(
      `index.json OK (${index.connectors.length} connectors, test vector ${TEST_VECTOR_EXPECTED_SHA256})`,
    );
    return;
  }

  await Deno.writeTextFile(indexPath, rendered);
  console.log(
    `Wrote index.json (${index.connectors.length} connectors, test vector ${TEST_VECTOR_EXPECTED_SHA256})`,
  );
}

if (import.meta.main) {
  await main();
}
