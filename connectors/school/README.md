# SchoolFox & WiBi (`school`)

Custom Memore connector (`custom`) for SchoolFox and WiBi (Wiener Bildungspost).

## What it does
- Lists connected accounts, discovered pupils, and classes (`accounts`).
- Reads school notices (`messages`) and teacher chat threads (`conversations`).
- Reads individual messages and auto-confirms plain read receipts (`read`, `confirm`), never answering polls, surveys, forms, RSVPs, or text replies.
- Downloads message attachments for saving into Memore documents (`attachment`).
- Supports read-only periodic watching for new school notices.

## Credentials required
Provide credentials for one or both services (all optional individually, sealed in Memore so secrets never enter connector JavaScript):
- **`schoolfox_username`**, **`schoolfox_password`**, and optional **`schoolfox_totp`** (2FA TOTP secret).
- **`wibi_username`**, **`wibi_password`**, and optional **`wibi_totp`** (2FA TOTP secret).

## Allowed hosts
- `api.schoolfox.com` (HTTPS:443; `POST` auth endpoints `/api/Users/login`, `/api/2fa/login`)
- `getfile.foxeducation.com` (HTTPS:443)
