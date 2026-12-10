# Memore Provider SDK Contracts

Generated TypeScript types (`contracts.ts`) and canonical JSON Schema bundle (`contracts.schema.json`) derived directly from Rust `schemars` definitions in `backend/src/providers/contracts/`.

Do not edit `contracts.ts` or `contracts.schema.json` by hand.

## Checks & regeneration

- Verify contract freshness directly:
  ```bash
  bun run --cwd providers/sdk contract:check
  ```
- Regenerate after editing Rust contract DTOs:
  ```bash
  bun run --cwd providers/sdk contract:generate
  ```
- Existing check wiring:
  - `frontend/` `bun run contract:check` runs both the browser API contract check and `providers/sdk` `contract:check`.
  - `cargo test --manifest-path backend/Cargo.toml` verifies `contracts.schema.json` and `contracts.ts` freshness via `providers::contracts::tests::generated_provider_contracts_are_not_stale`.

## Sealed secret threat model

- Sealed secrets (`mode: "sealed"`) are substituted in Rust via `host.fetch` only on their declared `binding.hosts` and `binding.positions` (exact header name, exact query parameter name, or a scoped body `jsonPointer`/`formField` restricted to declared `paths` and `methods`).
- Hosts referenced by sealed secret bindings are excluded from the worker's direct egress proxy grant so they are reachable exclusively through `host.fetch`.
- **Limitation:** sealed mode cannot protect against an allowed host that reflects or stores and returns request data. Response echo detection is best-effort defense in depth only. Only approve trusted hosts.
