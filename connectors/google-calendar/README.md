# Google Calendar (`google-calendar`)

Connects Google Calendar to Memore (`calendar@1`) via `@googleapis/calendar`.

## What it does
- Lists calendars and queries events across date windows with timezone and recurrence support.
- Creates, updates, and deletes single or recurring events.

## Credentials required
- **Google OAuth (`access_token`)**: Configured with a per-person Google OAuth client in the Memore console (authorization code + PKCE, scope `https://www.googleapis.com/auth/calendar`). Memore stores the refresh token encrypted and passes short-lived access tokens per call.

## Allowed hosts
- `www.googleapis.com:443`
