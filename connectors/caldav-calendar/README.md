# CalDAV Calendar (`caldav-calendar`)

Connects Apple iCloud Calendar (preset) or any generic CalDAV server to Memore (`calendar@1`).

## What it does
- Lists calendars and queries events across date windows with timezone handling and RFC 5545 recurrence expansion.
- Creates, updates, and deletes single or recurring events.

## Credentials required
- **`username`**: Apple ID or CalDAV server username.
- **`app_password`**: Apple app-specific password or CalDAV password.

For generic CalDAV servers, also configure the server host, port (default `443`), and optional base path in the Memore console.

## Presets
- `icloud` (`caldav.icloud.com:443`, `*.icloud.com:443`)
- `generic` (user-configured CalDAV host over HTTPS:443)
