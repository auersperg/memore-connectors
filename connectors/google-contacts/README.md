# Google Contacts (`google-contacts`)

Connects Google Contacts to Memore (`contacts@1`) via `@googleapis/people`.

## What it does
- Lists address books, searches contacts, and reads full contact records.
- Creates, updates, batch-updates, and deletes contacts with phone normalization, photos, and contact group management.
- Supports restoring contacts from Memore-managed encrypted backups.

## Credentials required
- **Google OAuth (`access_token`)**: Configured with a per-person Google OAuth client in the Memore console (authorization code + PKCE, scope `https://www.googleapis.com/auth/contacts`). Memore stores the refresh token encrypted and passes short-lived access tokens per call.

## Allowed hosts
- `people.googleapis.com:443`
