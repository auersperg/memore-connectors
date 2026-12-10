# Gmail (`gmail`)

Connects a Gmail account to Memore (`mail@1` and `watch@1`) via `@googleapis/gmail`.

## What it does
- Lists mailboxes/labels, searches messages, reads full email threads, and streams attachments for saving into Memore documents.
- Creates drafts, sends mail (only on explicit user request), moves, flags, and archives messages (no permanent delete).
- Supports read-only inbox watching (`watch@1`) for proactive notifications.

## Credentials required
- **Google OAuth (`access_token`)**: Configured with a per-person Google OAuth client in the Memore console (authorization code + PKCE, scope `https://www.googleapis.com/auth/gmail.modify`). Memore stores the refresh token encrypted and passes short-lived access tokens per call.

## Allowed hosts
- `gmail.googleapis.com:443`
