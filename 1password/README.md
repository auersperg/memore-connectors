# 1Password (`1password`) — Memore v3 MMP/1 Module

Implements the `vault@1` contract (`person`-only) against the **1Password Connect REST API v1** (the documented fallback in `MODULE_PROTOCOL.md` §C4 P0-3 and `DECISIONS.md` Q2).

## P0-3 / Q2 WASM Measurement

- `@1password/sdk-core@0.6.0` ships `nodejs/core_bg.wasm` at **15,240,546 bytes (14.53 MiB)**, which fits under the 16 MiB `.wasm` floor and 17 MiB package floor; in `workerd` (`compatibilityDate: 2026-12-08`, `no_nodejs_compat`, `lockdown.mjs`), cold start + instantiation took **138 ms** at **53.09 MiB RSS**.
- However, `@1password/sdk@0.6.0` is incompatible with MMP/1's sandbox and egress model:
  1. `@1password/sdk-core` only ships a `nodejs/` wasm-bindgen bundle (`require('util'|'fs'|'path')`, `module.require`, `new Function` stripped by `lockdown.mjs`), and `@1password/sdk` imports `os`/`fs`/`path`/`process.dlopen`.
  2. Its proprietary B5 Service Account protocol sends `POST` RPC calls during read ops (`verify`, `vaults`, `items`, `item`), which conflicts with MMP/1 read-mode egress (`GET`/`HEAD` plus exact-path `POST` declarations only).
- This module therefore implements the documented **1Password Connect REST API v1** fallback with zero `.wasm`, strict value-stripped metadata reads, single-field `reveal`/`otp` (with RFC 6238 WebCrypto TOTP fallback), Passkey write guards, and archive-only removal (no permanent delete).

## Service-account SDK (`ops_…`) — status (2026-12-11)

- **Size is not the blocker.** `core_bg.wasm` = 15,240,546 B (14.53 MiB) fits the 16 MiB `.wasm` / 17 MiB package floors on both targets (self-host `workerd` and Cloudflare Dynamic Workers); no limit change is needed.
- **Blockers are the sandbox, not size:** the shipped `@1password/sdk-core` glue is a Node CommonJS bundle (`require('util'|'fs'|'path')`, `module.require`, `new Function`, global `fetch(Request)`), so MMP/1 would need a hand-written ESM wasm-bindgen glue around `ctx.wasm()`; and the SRP/keyset protocol issues several POSTs even for reads, whose exact paths must be declared in `egress.reads` (exact-path POST only). Those paths and the whole flow can only be captured and verified against a real service account (the protocol is encrypted/SRP; no fake server is possible).
- **Therefore this module stays on Connect REST** (needs a self-run Connect server: `connectHost` + Connect token). It runs identically on both targets (pure HTTPS, no wasm). Owners with only a service account cannot use it yet; the SDK port is blocked on a live `ops_…` token for the one-time capture of the POST paths.

## Configuration

- **Setting `connectHost`**: HTTPS hostname of your 1Password Connect server (port 443).
- **Secret `token`**: 1Password Connect access token (`exposed: true` so the module sends `Authorization: Bearer <token>`; still scanned as a confidential secret by the egress gate).
