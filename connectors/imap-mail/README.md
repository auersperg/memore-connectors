# IMAP/SMTP Mail (`imap-mail`)

Connects Apple iCloud Mail (preset) or any generic IMAP/SMTP mail server to Memore (`mail@1` and `watch@1`).

## What it does
- Lists mailboxes, searches messages, reads messages and streams attachments for saving into Memore documents.
- Creates drafts, sends mail over SMTP (port 587 STARTTLS, unlocked only during explicit send calls), moves, flags, and archives messages (no permanent expunge/delete).
- Supports read-only inbox watching (`watch@1`) for proactive notifications.

## Credentials required
- **`username`**: Email address or IMAP/SMTP username.
- **`app_password`**: Apple app-specific password or mail account password.

For generic mail servers, also configure the IMAP host/port (default `993`) and SMTP host/port (default `587`) in the Memore console.

## Presets
- `icloud` (`imap.mail.me.com:993`, `smtp.mail.me.com:587`)
- `generic` (user-configured IMAP:993 / SMTP:587 hosts)
