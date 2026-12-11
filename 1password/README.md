# 1Password (`1password`) — Memore v3 MMP/1 Module

Implements the `vault@1` contract (`person`-only) against the **1Password Connect REST API v1** (the documented fallback in `MODULE_PROTOCOL.md` §C4 P0-3 and `DECISIONS.md` Q2).

## P0-3 / Q2 WASM Measurement

- `@1password/sdk-core@0.6.0` ships `nodejs/core_bg.wasm` at **15,240,546 bytes (14.53 MiB)**, which fits under the 16 MiB `.wasm` floor and 17 MiB package floor; in `workerd` (`compatibilityDate: 2026-12-08`, `no_nodejs_compat`, `lockdown.mjs`), cold start + instantiation took **138 ms** at **53.09 MiB RSS**.
- However, `@1password/sdk@0.6.0` is incompatible with MMP/1's sandbox and egress model:
  1. `@1password/sdk-core` only ships a `nodejs/` wasm-bindgen bundle (`require('util'|'fs'|'path')`, `module.require`, `new Function` stripped by `lockdown.mjs`), and `@1password/sdk` imports `os`/`fs`/`path`/`process.dlopen`.
  2. Its proprietary B5 Service Account protocol sends `POST` RPC calls during read ops (`verify`, `vaults`, `items`, `item`), which conflicts with MMP/1 read-mode egress (`GET`/`HEAD` plus exact-path `POST` declarations only).
- This module therefore implements the documented **1Password Connect REST API v1** fallback with zero `.wasm`, strict value-stripped metadata reads, single-field `reveal`/`otp` (with RFC 6238 WebCrypto TOTP fallback), Passkey write guards, and archive-only removal (no permanent delete).

## Configuration

- **Setting `connectHost`**: HTTPS hostname of your 1Password Connect server (port 443).
- **Secret `token`**: 1Password Connect access token (`exposed: true` so the module sends `Authorization: Bearer <token>`; still scanned as a confidential secret by the egress gate).
