# 1Password (`1password`)

Connects a 1Password Service Account to Memore (`vault@1`) via `@1password/sdk`.

## What it does
- Lists accessible vaults and item metadata (secret values are stripped from metadata reads).
- Reveals a single field or generates a live TOTP code on explicit user request.
- Creates, updates, and archives items (no permanent delete).

## Credentials required
- **`token`**: 1Password Service Account token (`ops_…`), stored encrypted in Memore and passed to the isolated provider worker on demand.

## Allowed hosts
- `*.1password.com:443`
- `*.1password.eu:443`
- `*.1password.ca:443`
- `*.1passwordservices.com:443`
