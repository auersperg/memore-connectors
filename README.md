# Memore Connector Catalog

Catalog of external-service connectors for [Memore](https://github.com/auersperg/memore). Memore core keeps only personal memory, versioned category contracts (`calendar@1`, `contacts@1`, `mail@1`, `vault@1`, `watch@1`), the OAuth/egress/push core, and the isolated Deno provider runtime; connectors to third-party services live here.

## Connectors

| ID | Kind | Categories | Presets | Description |
| --- | --- | --- | --- | --- |
| [`1password`](connectors/1password/README.md) | `provider` | `vault` | — | 1Password Service Account vault access (`@1password/sdk`) |
| [`caldav-calendar`](connectors/caldav-calendar/README.md) | `provider` | `calendar` | `icloud`, `generic` | Apple iCloud and generic CalDAV calendars |
| [`carddav-contacts`](connectors/carddav-contacts/README.md) | `provider` | `contacts` | `icloud`, `generic` | Apple iCloud and generic CardDAV contacts |
| [`gmail`](connectors/gmail/README.md) | `provider` | `mail`, `watch` | — | Gmail over Google OAuth |
| [`google-calendar`](connectors/google-calendar/README.md) | `provider` | `calendar` | — | Google Calendar over Google OAuth |
| [`google-contacts`](connectors/google-contacts/README.md) | `provider` | `contacts` | — | Google Contacts over Google OAuth |
| [`imap-mail`](connectors/imap-mail/README.md) | `provider` | `mail`, `watch` | `icloud`, `generic` | Apple iCloud and generic IMAP/SMTP mail |
| [`school`](connectors/school/README.md) | `custom` | `custom` | — | SchoolFox & WiBi school notices and read receipts |

## Repository layout

```text
index.json                  # Generated catalog index (schema v1); verified in CI
connectors/<id>/            # One folder per connector (manifest, sources, tests, README)
sdk/                        # Vendored copy of memore/providers/sdk with SDK_VERSION
scripts/build_index.ts      # Computes canonical sourceSha256 and builds/checks index.json
scripts/check_sdk_sync.ts   # Verifies sdk/SDK_VERSION and sync against a Memore core checkout
.github/workflows/ci.yml    # Pinned Deno 2.9.9 checks, tests, and index freshness
```

## How the Memore console installs from this catalog

1. Configure Memore with `MEMORE_CATALOG_REPO=auersperg/memore-connectors` (optional `MEMORE_CATALOG_REF`, default `main`, and read-only `MEMORE_CATALOG_TOKEN` for private repo access).
2. In the Memore console under **Connectors → Catalog**, Memore resolves the configured ref to an exact GitHub commit SHA and fetches `index.json` at that commit.
3. Clicking **Install** or **Update** calls `POST /api/providers/catalog/{id}/prepare`:
   - Fetches every declared installable file in `files` at that pinned commit SHA from `api.github.com:443` (no redirects).
   - Recomputes the canonical `sourceSha256` and verifies it matches `index.json`, validates the manifest, and verifies path safety.
   - For `provider` connectors, resolves pinned dependencies offline in the isolated `memore-providers` pod and re-verifies the immutable artifact. For `custom` connectors (`school`), stages a pending revision.
   - Displays the exact permission diff (hosts, ports, secrets, write actions, dependencies) bound to `{expectedSourceSha256, expectedCommit}`.
4. Clicking **Approve** binds the verified artifact (or activates the custom revision) for the account, and opens the existing connect form to configure presets or OAuth credentials.

## Local verification (Deno 2.9.9)

```bash
# Regenerate or verify index.json
deno run --allow-read --allow-write scripts/build_index.ts
deno run --allow-read scripts/build_index.ts --check
deno test scripts/build_index_test.ts

# Verify vendored SDK integrity (pass path to memore core to diff byte-for-byte)
deno run --allow-read scripts/check_sdk_sync.ts
deno run --allow-read scripts/check_sdk_sync.ts ../memore

# Type-check and test every provider package
for pkg in 1password caldav-calendar carddav-contacts gmail google-calendar google-contacts imap-mail; do
  (cd "connectors/$pkg" && deno check --frozen $(find src test tests -name '*.ts' 2>/dev/null | sort) && deno test --frozen --no-prompt --allow-net=127.0.0.1 --allow-env --allow-sys=hostname)
done
```
