// No second schema: provider TS contract types and JSON Schema bundle come directly from Rust schemars.
// Mirrors frontend/scripts/generate-contract.ts.
import { readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const sdkDir = fileURLToPath(new URL("..", import.meta.url));
const repoRoot = resolve(sdkDir, "..", "..");
const schemaOutPath = resolve(sdkDir, "contracts.schema.json");
const tsOutPath = resolve(sdkDir, "contracts.ts");

const argv = process.argv.slice(2);
const checkOnly = argv.includes("--check");
const fromSchemaIdx = argv.indexOf("--from-schema");
const fromSchemaPath = fromSchemaIdx >= 0 ? argv[fromSchemaIdx + 1] : undefined;

if (fromSchemaIdx >= 0 && !fromSchemaPath) {
  throw new Error("--from-schema requires a path argument");
}

function loadRawSchema(): string {
  if (fromSchemaPath) {
    return readFileSync(resolve(fromSchemaPath), "utf8");
  }
  const result = spawnSync(
    "cargo",
    [
      "run",
      "--quiet",
      "--manifest-path",
      "backend/Cargo.toml",
      "-p",
      "memore-server",
      "--example",
      "provider_contracts_schema",
    ],
    {
      cwd: repoRoot,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  if (result.status !== 0) {
    throw new Error(
      `Failed to emit Rust provider contract schema:\n${result.stderr || result.stdout}`,
    );
  }
  return result.stdout;
}

const rawSchema = loadRawSchema();
const bundle = JSON.parse(rawSchema);
const canonicalSchemaOutput = `${JSON.stringify(bundle, null, 2)}\n`;

// Collect all named schema definitions recursively from bundle.types and their $defs.
const definitions: Record<string, unknown> = {};

function addDefinition(name: string, schema: Record<string, unknown>) {
  const defs = schema.$defs as Record<string, Record<string, unknown>> | undefined;
  if (defs) {
    for (const [key, value] of Object.entries(defs)) {
      addDefinition(key, value);
    }
  }
  const clean = JSON.parse(
    JSON.stringify(schema).replaceAll('"$ref":"#"', `"$ref":"#/$defs/${name}"`),
  ) as Record<string, unknown>;
  delete clean.$defs;
  delete clean.$schema;
  delete clean.title;
  if (
    definitions[name] &&
    JSON.stringify(definitions[name]) !== JSON.stringify(clean)
  ) {
    throw new Error(`Conflicting Rust schemas for type: ${name}`);
  }
  definitions[name] = clean;
}

for (const [name, schema] of Object.entries(
  bundle.types as Record<string, Record<string, unknown>>,
)) {
  addDefinition(name, schema);
}

const SUPPORTED_KEYWORDS = new Set([
  "$ref",
  "type",
  "anyOf",
  "oneOf",
  "allOf",
  "enum",
  "const",
  "properties",
  "required",
  "additionalProperties",
  "items",
  "description",
  "format",
  "minimum",
  "maximum",
  "default",
  "title",
]);

function typeOf(schema: unknown): string {
  if (schema === false) return "never";
  if (schema === true) return "JsonValue";
  if (!schema || typeof schema !== "object") {
    throw new Error(`Invalid schema node: ${JSON.stringify(schema)}`);
  }
  const s = schema as Record<string, unknown>;
  const keys = Object.keys(s);
  if (keys.length === 0) return "JsonValue";
  for (const key of keys) {
    if (!SUPPORTED_KEYWORDS.has(key)) {
      throw new Error(`Unsupported JSON Schema keyword "${key}" in ${JSON.stringify(s)}`);
    }
  }
  if (typeof s.$ref === "string") {
    return s.$ref === "#" ? "JsonValue" : s.$ref.replace("#/$defs/", "");
  }
  if (Array.isArray(s.enum)) {
    return s.enum.map((v) => JSON.stringify(v)).join(" | ");
  }
  if ("const" in s) {
    return JSON.stringify(s.const);
  }
  if (Array.isArray(s.anyOf) || Array.isArray(s.oneOf)) {
    const variants = (s.anyOf ?? s.oneOf) as unknown[];
    return variants.map(typeOf).join(" | ");
  }
  if (Array.isArray(s.allOf)) {
    return (s.allOf as unknown[]).map(typeOf).join(" & ");
  }
  if (Array.isArray(s.type)) {
    return (s.type as string[]).map((t) => typeOf({ ...s, type: t })).join(" | ");
  }
  switch (s.type) {
    case "null":
      return "null";
    case "boolean":
      return "boolean";
    case "string":
      return "string";
    case "number":
    case "integer":
      return "number";
    case "array":
      return `Array<${typeOf(s.items ?? true)}>`;
    case "object": {
      const props = s.properties as Record<string, unknown> | undefined;
      if (!props) {
        if (s.additionalProperties === false) return "Record<string, never>";
        return `{ [key: string]: ${typeOf(s.additionalProperties ?? true)} }`;
      }
      const req = new Set(Array.isArray(s.required) ? (s.required as string[]) : []);
      const entries = Object.entries(props).map(
        ([k, v]) => `${JSON.stringify(k)}${req.has(k) ? "" : "?"}: ${typeOf(v)};`,
      );
      if (entries.length === 0) return "Record<string, never>";
      return `{ ${entries.join(" ")} }`;
    }
    default:
      throw new Error(`Unspecified JSON Schema type: ${JSON.stringify(s)}`);
  }
}

type OpEntry = {
  contract: string;
  access: "read" | "write";
  request: string;
  response: string;
};

const operations = bundle.operations as Record<string, OpEntry>;
const contracts = bundle.contracts as Array<{
  id: string;
  category: string;
  major: number;
  stability: string;
  summary: string;
}>;

const draftTypePrefixes = ["File", "Files"];

function isDraftType(name: string): boolean {
  return draftTypePrefixes.some((p) => name.startsWith(p));
}

const lines: string[] = [];
lines.push(
  "// Generated by `bun run --cwd providers/sdk contract:generate` from `backend/src/providers/contracts/`.",
);
lines.push("// Do not edit manually. Verify freshness with `bun run --cwd providers/sdk contract:check`.");
lines.push("");

for (const name of Object.keys(definitions).sort()) {
  if (isDraftType(name)) {
    lines.push("/** @experimental UNSTABLE DRAFT (`files@1`): subject to breaking changes. */");
  }
  lines.push(`export type ${name} = ${typeOf(definitions[name])};`);
}

lines.push("");
lines.push("export type OperationSpec<Req, Res, Access extends \"read\" | \"write\" = \"read\" | \"write\"> = {");
lines.push("  request: Req;");
lines.push("  response: Res;");
lines.push("  access: Access;");
lines.push("};");
lines.push("");

const contractTypeNames: Record<string, string> = {
  "calendar@1": "CalendarV1Operations",
  "contacts@1": "ContactsV1Operations",
  "mail@1": "MailV1Operations",
  "vault@1": "VaultV1Operations",
  "watch@1": "WatchV1Operations",
  "files@1": "FilesV1DraftOperations",
};

for (const contract of contracts) {
  const typeName = contractTypeNames[contract.id];
  if (!typeName) {
    throw new Error(`Missing TS operation map name for contract ${contract.id}`);
  }
  if (contract.stability !== "stable") {
    lines.push(`/** @experimental UNSTABLE DRAFT (${contract.id}): subject to breaking changes. */`);
  }
  lines.push(`export type ${typeName} = {`);
  for (const [op, meta] of Object.entries(operations).sort(([a], [b]) => a.localeCompare(b))) {
    if (meta.contract !== contract.id) continue;
    lines.push(
      `  ${JSON.stringify(op)}: OperationSpec<${meta.request}, ${meta.response}, ${JSON.stringify(meta.access)}>;`,
    );
  }
  lines.push("};");
  lines.push("");
}

lines.push("export type ProviderOperations =");
lines.push("  & CalendarV1Operations");
lines.push("  & ContactsV1Operations");
lines.push("  & MailV1Operations");
lines.push("  & VaultV1Operations");
lines.push("  & WatchV1Operations");
lines.push("  & FilesV1DraftOperations;");
lines.push("");
lines.push("export type ProviderOperationName = keyof ProviderOperations;");
lines.push("");
lines.push("/** Helper type for implementing a provider's handlers for a contract operation map. */");
lines.push("export type ContractHandlers<Ops extends Record<string, OperationSpec<unknown, unknown>>, Ctx = unknown> = {");
lines.push("  [K in keyof Ops]: (req: Ops[K][\"request\"], ctx: Ctx) => Promise<Ops[K][\"response\"]> | Ops[K][\"response\"];");
lines.push("};");
lines.push("");
lines.push(`export const HANDLE_DELIMITER = ${JSON.stringify(bundle.handleScheme.delimiter)} as const;`);
lines.push(`export const MAX_INSTANCE_ID_LEN = ${JSON.stringify(bundle.handleScheme.maxInstanceIdLen)} as const;`);
lines.push(`export const MAX_NATIVE_ID_LEN = ${JSON.stringify(bundle.handleScheme.maxNativeIdLen)} as const;`);
lines.push("");
lines.push("export const CONTRACT_VERSIONS = {");
for (const c of contracts) {
  const key = c.stability === "stable"
    ? `${c.category.toUpperCase()}_V${c.major}`
    : `${c.category.toUpperCase()}_V${c.major}_DRAFT`;
  lines.push(`  ${key}: ${JSON.stringify(c.id)},`);
}
lines.push("} as const;");
lines.push("");
lines.push(`export const CONTRACT_DESCRIPTORS: ReadonlyArray<ContractDescriptor> = ${JSON.stringify(contracts, null, 2)};`);
lines.push("");
lines.push(`export const CORE_ONLY_BOUNDARIES: ReadonlyArray<CoreOnlyBoundary> = ${JSON.stringify(bundle.coreOnlyBoundaries, null, 2)};`);
lines.push("");
lines.push("export const OPERATION_METADATA = {");
for (const [op, meta] of Object.entries(operations).sort(([a], [b]) => a.localeCompare(b))) {
  lines.push(`  ${JSON.stringify(op)}: ${JSON.stringify(meta)},`);
}
lines.push("} as const;");
lines.push("");

const tsOutput = lines.join("\n");

if (checkOnly) {
  let stale = false;
  if (!fromSchemaPath) {
    const existingSchema = readFileSync(schemaOutPath, "utf8");
    if (existingSchema !== canonicalSchemaOutput) {
      console.error("Stale file: providers/sdk/contracts.schema.json");
      stale = true;
    }
  }
  const existingTs = readFileSync(tsOutPath, "utf8");
  if (existingTs !== tsOutput) {
    console.error("Stale file: providers/sdk/contracts.ts");
    stale = true;
  }
  if (stale) {
    throw new Error(
      "Provider contract drift detected. Run: bun run --cwd providers/sdk contract:generate",
    );
  }
} else {
  if (!fromSchemaPath) {
    writeFileSync(schemaOutPath, canonicalSchemaOutput, "utf8");
  }
  writeFileSync(tsOutPath, tsOutput, "utf8");
}
