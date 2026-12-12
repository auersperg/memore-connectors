# SchoolFox & WiBi (`school`) — Memore v3 MMP/1 Module

Port of the v2 `school` custom connector to MMP/1 (`person`-only), supporting both **SchoolFox** and **WiBi (Wiener Bildungspost)** in one module with sealed credentials and periodic watch notifications.

## Tools

- `accounts` (`read`): lists connected SchoolFox/WiBi accounts, status, pupils, and classes.
- `messages` (`read`): lists school notices with `account`, `since`, `unread`, `query` (German umlaut folding), and `limit` filters. Never marks read or confirms.
- `conversations` (`read`): lists teacher chat threads or reads one thread by `conversationId`.
- `read` (`write`, `persistent`): reads one message in full with attachments and auto-confirms plain read receipts only. Refuses polls, surveys, event RSVPs, forms, or text replies (`needsParentAction`).
- `confirm` (`write`, `persistent`): idempotently confirms a plain school notice; refuses interactive polls/surveys/RSVPs/forms with `UNSUPPORTED`.
- `attachment` (`read`, `file: true`): downloads an attachment as an MMP/1 `FileResult`.

## Watch Job

- `jobs.watch` (`every: 150`, always on; the owner may choose 30 min to 24 h in the console): polls configured accounts read-only. First run establishes a silent baseline in `ctx.state`; subsequent runs emit `ctx.notify("<platform>:<messageId>")` for newly discovered unread or unconfirmed notices.

## Sealed Credentials

Configure one or both platforms (all 6 secrets are sealed and substituted only by the host egress gate into `POST /api/Users/login` and `POST /api/2fa/login`):
- `schoolfox_username`, `schoolfox_password`, optional `schoolfox_totp`
- `wibi_username`, `wibi_password`, optional `wibi_totp`
