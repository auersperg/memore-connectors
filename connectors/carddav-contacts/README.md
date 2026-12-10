# CardDAV Contacts (`carddav-contacts`)

Connects Apple iCloud Contacts (preset) or any generic CardDAV server to Memore (`contacts@1`).

## What it does
- Lists address books, searches contacts, and reads full contact details.
- Creates, updates, batch-updates, and deletes contacts with lossless vCard 3.0 round-tripping, photos, and group membership management.
- Supports restoring contacts from Memore-managed encrypted backups.

## Credentials required
- **`username`**: Apple ID or CardDAV server username.
- **`app_password`**: Apple app-specific password or CardDAV password.

For generic CardDAV servers, also configure the server host, port (default `443`), and optional base path in the Memore console.

## Presets
- `icloud` (`contacts.icloud.com:443`, `*.icloud.com:443`)
- `generic` (user-configured CardDAV host over HTTPS:443)
