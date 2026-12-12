# shared/dav-mail

Protocol code shared by the `caldav`, `carddav`, `imap-mail` and `icloud` modules (bundled into each `module.mjs` by `memore-module build`).

- `caldav.ts`, `ical.ts` — CalDAV client and iCalendar parse/serialise (recurrence, alarms, time zones).
- `carddav.ts`, `vcard.ts` — CardDAV client and vCard 3.0/4.0 handling (groups, backups before every write, restore).
- `mail.ts`, `mime.ts`, `encoding.ts` — IMAP (993 TLS, peek-only reads, no EXPUNGE/CLOSE), SMTP (587 STARTTLS, explicit `send` only), MIME and the inbox `watch` job.
- `dav.ts` — HTTP/WebDAV plumbing and base-URL rules.

Nothing here logs addresses, subjects or bodies.

Build and test a module: `cd <module> && memore-module build module.ts && memore-module check dist/<id>/<version> && memore-module test dist/<id>/<version>`.
The `watch` job in `imap-mail`/`icloud` is `optional` and `timely`: switch it on per instance. In the console the owner picks the interval (3 min to 24 h), the mailboxes to watch (default `INBOX`, up to 10) and whether bulk/list mail is skipped (default on); the job reads them from `ctx.job.fields`.
