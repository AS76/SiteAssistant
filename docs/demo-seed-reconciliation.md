# Reconcile unregistered demo fixture rows

Use this procedure for the Northline logistics data in a provisioned demo database. Run the rehearsal on an isolated, migrated synthetic copy. The classifier requires `APP_ENV=demo`, an existing database and the provisioning marker from migration 055. It performs reads in one SQLite snapshot or one PostgreSQL repeatable-read, read-only transaction.

## Runtime boundary before serving the demo

A database that carries the `demo_seed_environment` provisioning marker holds synthetic demo data. The server enforces the boundary at startup: a marked database is refused under `NODE_ENV=production` and is served only with `APP_ENV=demo`. Before exposing a demo, audit the synthetic-account boundary:

```sh
node scripts/demo-identity-hygiene.mjs --check
```

The check is read-only and prints site codes and violation categories only — never emails or user identifiers. It exits 1 when a sandbox site has a non-synthetic member or lacks an active synthetic owner, and 0 on a clean dataset. It never deletes or modifies rows; the existing dry-run and `--apply --confirm demo-identity-hygiene` behaviour is unchanged.

## Inspect the snapshot

```sh
env -u DATABASE_URL APP_ENV=demo DB_DRIVER=sqlite DATA_DIR="$DEMO_COPY" \
  node server/seed-demo.mjs --classify-unregistered > "$REPORT_DIR/first.txt"
env -u DATABASE_URL APP_ENV=demo DB_DRIVER=sqlite DATA_DIR="$DEMO_COPY" \
  node server/seed-demo.mjs --classify-unregistered > "$REPORT_DIR/second.txt"
cmp "$REPORT_DIR/first.txt" "$REPORT_DIR/second.txt"
```

For the PostgreSQL rehearsal, select `DB_DRIVER=pg` and supply the isolated copy through `DATABASE_URL`. The CLI opens the existing SQLite file read-only. Both modes skip schema initialization and migrations. Stdout contains a JSON object, a blank line, then a table with one row per finding. A successful exit means the report was generated. Inspect the counts to decide whether reconciliation is needed.

The report covers the fixture tables of both seeds on sites with `demo_sandbox=true`. Child tables inherit scope from their owning parent. Global users appear with a null site when they have a sandbox membership or a current fixture identity. A row with a canonical `demo_seed_records` entry is registered. A Northline marker without its canonical entry is reported as a gap. Each table group carries `ownership` (`ledger` for a table the ledger owns, `global-untracked` for the global `users` table), the number of visible unregistered rows in `count`, and `anomalyCount`, the number of those rows that are fixture defects. Users stay visible in the report but are never counted as defects: the seed removes only the evidence account, by the deterministic fixture id, never by membership or existence. The five deterministic FITT owners are recorded in the ledger under the same kind of id so a reapply recognises them, but reset never deletes them: they are usable login accounts. Every unregistered row of a `ledger` table is still an anomaly, so a missing ledger entry keeps its signal.

- `legacy-seed` means that a row without ownership has a key emitted by the current generator. Logistics keys use the site and shipment or order numbers, with the package number, line number and other discriminator values where applicable. A receipt also compares quantity and creation timestamp because a shipment can have several receipts for a line. Other tables use deterministic seed identities, or fixture-specific keys for generated task events and deviation exports.
- `undetermined` means that the current fixture key comparison found no match. The row can come from an application write or a removed fixture. Review its archived source before deciding.
- The fingerprint gives available key values, business dates and recorded timestamps. `matches-fixture-clock` is a match against a known seed timestamp. `after-review-cutoff` flags a timestamp dated after 2026-11-20 for wall-clock review. Other recorded timestamps are unmatched or unavailable. A clock match, a date before the cutoff and a missing audit event each leave authorship open.
- `links` lists visible foreign-key neighbours and their registration state. `block` identifies a connected set of unregistered rows at the same site. Registered logistics parents can connect these rows. A site shell or global user does not connect the whole site. `outsideScopeParents` names fixture tables referenced by rows whose parent was outside the report scope. Verify every inbound reference directly before an operation, including references from outside the report and application-managed links.
- Use the full `ref` to correlate findings with a private manifest. It is SHA-256 of the UTF-8 JSON array `[table, record_id]`, serialised without whitespace. The ledger uses the primary key as text. The composite key for `shipment_packages` is the JSON string of `[shipment_id, package_id]`, with both values converted to text. The formatter abbreviates hashes for reading. Keep the report and any database key mappings private.

Classification takes a snapshot at the start of its database reads. A concurrent commit can appear in a subsequent report. Run the two-report comparison against an unchanged copy. The concurrency test pauses a database read, commits a shipment and its link through the application service, then verifies that the in-flight report matches the previous snapshot and the next report includes the new rows. The SQLite concurrency test uses WAL.

## Adopt the seed's own pre-existing rows

An apply registers the dataset rows it finds by their deterministic ledger key even when they already existed, because `INSERT ... ON CONFLICT DO NOTHING` returns only the new rows. The same backfill is available alone, for a database restored or partially reset before that rule existed:

```sh
env -u DATABASE_URL APP_ENV=demo DB_DRIVER=sqlite DATA_DIR="$DEMO_COPY" \
  node server/seed-northline.mjs --register-existing
```

The command is idempotent, reports how many existing dataset rows it found per table, and writes ledger entries only: it never updates, reinserts or otherwise touches the rows, so append-only triggers and the audit trail stay silent. Identity is always the exact deterministic key, an `id` or the declared composite pair, never a business code, membership or mere existence. A site a person created with the seed's code is not adopted, and a real visitor's `(site_id, user_id)` pair is not a dataset pair. Northline users are global and stay untracked by design, and the report lists unrecorded accounts with `global-untracked` ownership; the FITT fixture accounts are recorded by deterministic id but still never removed except the evidence account. A non-shell dataset row that remains unregistered is still reported as an anomaly.

## Prepare an approved row manifest and backup

1. Record the database schema version, seed checkout revision and classification output. Check that every proposed row and both ends of its foreign keys belong to the expected Northline demo sites. Save a digest of the rows and ledger entries for the `demo_sandbox=false` sites, including indirectly owned rows and cross-site references.
2. Build a private manifest with the exact table and primary key, site, full row, expected ledger state, dependencies, decision and evidence for each candidate. Read the actual dependency graph in the target database. Include both the canonical ledger entry and the `northline:` marker in that check. Stop when the fixture evidence, a site check or an expected row count differs.
3. Quiesce the app and seed writers before reconciliation. Take a consistent pre-operation database backup and verify that it restores to a separate copy. Use the SQLite backup API or PostgreSQL dump/restore for the selected engine. Export full rows and pre-existing ledger entries for the approved keys as well. They are the inputs for a compensating transaction.
4. Rehearse the change and its compensation on the restored copy. Each mutation option below uses one transaction. Lock and re-read selected rows and existing references in PostgreSQL. Use `BEGIN IMMEDIATE` for a manual SQLite write transaction. Use parameter binding for values and the fixed table allowlist for identifiers. Check scope, ownership and full row equality against the manifest inside the transaction. Roll back on any mismatch or unexpected dependent.

## 1. Selective adoption

Require an archived fixture revision or trusted historical export that identifies the exact site and row. Reproduce its key generation and verify row values and FK endpoints. If a current key matches, compare the archived full row and any later app changes before approving it. Adopt only the individually verified rows, including any join rows with independent evidence for that exact relationship.

For each approved Northline row insert the two ledger keys in the same transaction. Here `?` denotes a bound parameter in the repository storage adapter.

```sql
INSERT INTO demo_seed_records (table_name, record_id) VALUES (?, ?), (?, ?);
```

Bind the canonical table name and record key first, then `northline:` followed by that table name and the same record key. Expect two inserts for a fully absent pair. If a marker already exists, review that discrepancy before approving an explicit repair of the missing key. Verify the exact ledger delta and compare all application data with the pre-operation snapshot. Run classification twice again. Every approved adoption should disappear from the findings.

The ownership markers protect these rows from the FITT reset. They describe seed ownership and can affect later maintenance. An incorrect adoption can conceal an app row from subsequent reviews. If compensation is needed, remove exactly the entries created by the adoption, after checking that the archived row and ledger still match the post-operation manifest. Stop and review if any later operation used the new ownership.

## 2. Explicit removal

Require evidence that the exact row is disposable and approval for each deletion. Review packages and items attached to registered rows individually. Enumerate all inbound FKs and application-managed references at the time of the transaction. Preserve registered children, non-demo rows and shared operational data. If a dependent must survive, retain its parent as well.

Capture every full row before issuing the first delete. Delete approved child rows before parents, using one predicate per primary key. For the observed logistics tables the order starts with approved `shipment_packages` and `package_items`, then approved `shipments` and `packages`. Any approved receipt would also precede its shipment. Verify both endpoints for a shipment link and both the package and order-line paths for a package item.

```sql
DELETE FROM shipment_packages WHERE shipment_id = ? AND package_id = ?;
DELETE FROM package_items WHERE id = ?;
DELETE FROM shipments WHERE id = ?;
DELETE FROM packages WHERE id = ?;
```

These are per-row statements for the corresponding reviewed manifest entries. Require one deletion for each approved key, the expected remaining row set, the same ledger, valid references and unchanged non-demo digests. Avoid using a site code, a number prefix or a block ID as a delete predicate. Preserve foreign-key enforcement throughout. Deleting a link can change a shipment's contents even when the shipment itself survives.

For compensation, re-insert the captured rows with their original keys, values and timestamps, parents first and children next, in one transaction. Verify that keys are still free and parents have the expected values. Abort on key reuse or later dependent changes. Compare the resulting rows and ledger to the backup and rerun classification twice. Use the verified pre-operation backup on a separate database to recover from a compensation conflict.

## 3. Fail-closed conservation

Keep any row for which historical ownership or disposability remains uncertain. Leave the record and ledger unchanged. The FITT `--reset` and `--reset-apply` preflight refuses to proceed while the two Northline sandbox sites have unregistered logistics rows. This includes unknown origins. The preflight does not convert report blocks to ownership. Keep writers quiesced when verifying any reconciled reset on the copy.

This option preserves the data and delays reset until all blocking rows receive an approved decision. Keep the classifications and record the missing evidence for each pending row. The separate Northline reset removes the rows of the two seeded sites that the plan or the ownership ledger describes, then clears its ownership entries. It is unsuitable for reconciling a historical manifest.

## Verify the synthetic rehearsal

Run `node --test tests/demo-seed-classification.test.mjs` to cover SQLite and PGlite. Repeat with the repository's isolated PostgreSQL test configuration using `DB_DRIVER=pg` and `DATABASE_URL_TEST`. The synthetic fixture contains four unregistered shipments, eight unregistered packages out of thirteen, nine unregistered shipment links and six unregistered package items. It includes registered Northline rows and a protected non-demo site. The tests compare repeated snapshots, run the real SQLite CLI, exercise snapshot isolation with application writes on SQLite and real PostgreSQL, and check the data and ledger after adoption, removal, compensation and refusal.

## Reference day of the synthetic dataset

Both seed modules derive every date from a single reference day: `server/seed-demo.mjs` and `server/seed-northline.mjs` call `demoReferenceDay(fallback)` from `server/demo-reference-day.mjs`.

Resolution order:

1. `DEMO_REFERENCE_DAY`, if set to a real ISO calendar day (`YYYY-MM-DD`). Impossible days such as `2026-02-30` are rejected.
2. Otherwise the fixed fallback baked into each module (`2026-11-15` and `2026-11-19`).

The fallback stays fixed on purpose: the automated tests, including the browser regression suites, pin absolute diary dates, so an implicit "today" would make the suite time-dependent. The hosted demo does not rely on the fallback: the nightly reset (`demo-dataset-reset`) exports `DEMO_REFERENCE_DAY` with the current UTC date before running `seed-demo.mjs --reset-apply`, so the public dataset is refreshed around the current day without manual work.

To reproduce a specific day from an empty database, use the rebuild command. It creates and
migrates a missing SQLite file, or uses an already migrated empty database — SQLite or
PostgreSQL, since PostgreSQL is inspected and never migrated — and applies FITT and then
Northline with the same marker the seed commands require:

```sh
DEMO_REFERENCE_DAY=2026-12-08 APP_ENV=demo DB_DRIVER=pg DATABASE_URL=... \
  node scripts/demo-rebuild.mjs --manifest demo-manifest.json
```

Omitting the variable keeps the historical fixture dates, which is what the test suite expects.
Two independent rebuilds with the same day and the same checkout revision produce one identical
manifest aggregate.

## Fingerprint-gated apply and explicit rebuild

The first seed on a marked database whose fixture ledger is empty records a versioned
`fgate-v1:<sha256>` generation fingerprint alongside the existing marker in
`demo_seed_environment`. SHA-256 covers the named generation sources (calendars and working-day
helpers, FITT and Northline parameters and declarations, media, HSE templates, reference-day
handling) plus the explicit `DEMO_REFERENCE_DAY` anchor. It covers no database row, user edit,
git revision, commit id or manifest `seed_version`. Without an explicit anchor the label
`literal-fixture-defaults` covers both generators' historical grids. The marker table is excluded
from the dataset manifest, so recording this compatibility metadata does not change table digests.

Both `--apply` commands check the fingerprint inside their transaction **before any fixture or
metadata write**. A different fingerprint is refused, and a database with ledger fixtures but no
fingerprint is legacy and is refused too: neither is presumed compatible. The error names the
required explicit reset/rebuild and no write is committed. With no fixture in the ledger, a first
seed (or a seed after an explicit reset) is allowed and records the current fingerprint.

A compatible apply uses **insert-if-missing** semantics. Existing fixture rows are never updated by
FITT or Northline, while missing fixtures and ledger registrations may be inserted. User edits to
fixture tasks, diary entries, progress steps, declarations and attachments, and user-created
declarations, attachments, operational links and memberships survive. If an unregistered diary
row already owns a planned `(site, day, shift)` slot, that occupant stays untouched and only the
blocked fixture diary and its fixture media are skipped; no identity or attachment is remapped.
Apply never infers a recipe change from those edits and never resets, parks, remaps or deletes
anything to make generations converge.

A changed recipe requires a deliberate rebuild. The preferred route is `npm run demo:rebuild` on
an empty target. For an already populated disposable demo, run both explicit rebuilds at the same
`DEMO_REFERENCE_DAY` (the second step is not optional):

```sh
APP_ENV=demo DEMO_REFERENCE_DAY=2026-12-08 node server/seed-demo.mjs --reset-apply
APP_ENV=demo DEMO_REFERENCE_DAY=2026-12-08 node server/seed-northline.mjs --reset-apply
```

The FITT command resets only its own fixtures. The Northline command explicitly resets and then
applies that dataset while retaining its site/account shells for dependent user records. Neither
command resets the other dataset. Reset/rebuild is intentionally different from compatible apply:
**removed and reinserted fixture rows return to their seeded values, including any user edits to
those rows**. Non-fixture sites, records, ledger entries and operational work survive; a surviving
user reference can deliberately retain a fixture parent it needs, under the existing retention
rules, or block a reset when deletion would be unsafe. There is no automatic reset, compatibility
adoption, hidden deletion or production upgrade path.

## Rebuild from an empty database

`scripts/demo-rebuild.mjs` (also `npm run demo:rebuild`) is the audited command behind the
empty-database rebuild gate:

```sh
APP_ENV=demo DEMO_REFERENCE_DAY=2026-12-08 npm run demo:rebuild -- --manifest demo-manifest.json
APP_ENV=demo npm run demo:rebuild -- --verify demo-manifest.json
```

Preconditions and behaviour:

- **Environment.** `APP_ENV=demo` is required and `NODE_ENV=production` is refused before any
  write, both for the rebuild and for the FITT seed CLI.
- **Empty target.** The marker table must be empty, `sites`, `users`, `demo_seed_records` and
  every other business, audit and authentication table must have no rows, and a legacy 054
  ledger is refused. A migrated database legitimately contains migration bookkeeping, the HSE
  form catalogue and reference lookups; those tables are listed in `PREPROVISIONED_TABLES`.
  Existing rows are never adopted or registered; a future migration that seeds reference data
  must extend that list or the rebuild fails closed.
- **Target selection.** SQLite uses `DATA_DIR` or `--database`. An explicit `--database` must
  be a non-empty pathname: an empty or whitespace-only value is refused, and an empty
  `DATA_DIR` is ignored instead of selecting a temporary database that SQLite would discard
  on close. `DATA_DIR` is used when it is non-empty, and `./data/app.db` is the fallback. A
  missing file, or a file without any table, is created and migrated. A file that already
  holds tables is opened without migrations — openDb's HSE catalogue seed rewrites inspection
  rows, and a refusal must never follow a write — so it must already carry the schema.
  PostgreSQL uses `DB_DRIVER=pg` and `DATABASE_URL` and is inspected, never prepared: it is
  opened with `migrate: false, initializeSchema: false`, the required tables (`sites`,
  `users`, `demo_seed_environment`, `demo_seed_records`, `schema_migrations`) are verified,
  and a target that was never migrated fails with "apply the migrations first" without a
  single write. The empty check thus runs before any migration or catalogue backfill on both
  engines. Creating the PostgreSQL schema from the rebuild is not part of the command: the
  rebuild inspects an already migrated schema and never migrates it, so applying
  `server/migrations/pg` to the target stays an operator and CI preparation step. The
  `Demo rebuild (PostgreSQL reale)` CI job exercises the opt-in test in
  `tests/demo-rebuild.test.mjs` against its own PostgreSQL 16 service and a dedicated,
  migrated, empty `siteassistant_demo_rebuild` database, so real-PostgreSQL rebuild
  evidence is recorded on every run of that job.
- **Order and atomicity.** The marker (migration 055) and both applies — FITT, then Northline —
  run in a single transaction; the seed appliers nest as savepoints. A failure leaves an
  existing database unmarked and unchanged, and removes a SQLite file the command created,
  together with `-wal`, `-shm` and `-journal`.
- **Manifest.** After the commit the same-engine manifest is built and written atomically to
  `--manifest` with the dialect, seed revision and reference day; `--json` reports the counts
  and the manifest path. `--verify` rebuilds the manifest from the existing database in one
  read transaction and compares row fingerprints, with the dialect checked first, and never
  writes.
- **Attachments.** Metadata only by default: the apply persists one row per declared media item
  and writes no object. Both datasets share one generic materialisation contract in
  `server/demo-media.mjs`; `server/seed-northline.mjs` re-exports it as a wrapper over its own
  declared objects, so existing imports keep working. FITT declares one object per attachment
  at `synthetic/fitt/<site>/<kind>/<name>` with deterministic `text/plain` bytes, size and
  `content_sha256`; the body names the file and its synthetic prompt and states that it is a
  placeholder, never a photograph, with no personal data. Northline declares
  its 88 diary attachments as deterministic one-page PDFs under
  `synthetic/northline/<site>/diary/*.pdf` that render the entry text, accepted
  by the diary allowlist, and keeps `synthetic/northline/...` locators for its
  quality and document attachments. Before an upload
  the FITT rows are checked against the declared objects: a row without an object, an object
  without a row, a duplicate locator or drifted bytes fail and name the locator.
  `--upload-attachments` needs `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY` and `S3_SECRET_KEY`;
  without them it fails with `STORAGE_NOT_CONFIGURED` before any object is written and keeps
  every committed row, so the metadata survives and a later run can retry. `--upload-attachments-only`
  is that retry path: it opens an existing marked demo read-only, requires the provisioning marker,
  `DEMO_REFERENCE_DAY` and the FITT attachment rows, validates the declared objects and uploads both
  datasets without seeding, resetting or recreating the database. The reference day is required
  because Northline filenames, locators and bytes depend on it. It cannot be combined with `--verify`,
  `--manifest` or `--upload-attachments`, and a database without the marker, the reference day or
  without FITT rows is refused before any object is written. There is no disk fallback, and `--reset` removes only the
  fixture-owned rows. A reused S3 bucket may already hold objects at the same locators: an identical
  object is counted as existing, different bytes are refused, and the provisioning marker says
  nothing about the bucket. Use a fresh prefix (or a fresh bucket) for a new demo, or delete the
  previous demo objects explicitly before reusing a bucket.

### Synthetic FITT media attachments (H4-4)

Every `mediaPlan()` entry — one per diary entry and one per manual HSE event, 188 in total —
becomes one deterministic attachment row:

- the row id is derived from `<site>:<kind>:<index>`, so a reapply addresses the same row;
- the filename is `<site>-<kind>-NNN.txt` and the locator
  `synthetic/fitt/<site>/<kind>/<filename>`, unique per media entry;
- the target is resolved by the generator (`entity_type='diary'` with the diary id, or
  `entity_type='hse_event'` with the HSE event id); the new module never duplicates an id rule;
- the uploader is the site's synthetic owner from H4-3, and `created_at` uses the same
  reference-day-shifted seed clock as the target diary or HSE row;
- the body is a synthetic text placeholder containing the filename and the synthetic prompt;
  it is never a photograph and carries no personal data.

`declaredAttachmentLocators()` exposes the declared locators, and the contract fails on a row
without an object, an object without a row, duplicate locators or drifted bytes. Reapplying
never duplicates a row, and reset removes only the fixture-owned rows.

### Deterministic FITT owner accounts (H4-3)

The FITT apply provisions exactly one synthetic owner for each of the five sites (`FITT-01`
through `FITT-05`), inside the per-site loop and regardless of whether the base seed
(`server/seed.mjs`) ever ran:

- the user id is the seed's deterministic `id()` value for `<site>:owner-account`;
- the email is `<site-code>@fitt.invalid` (for example `fitt-01@fitt.invalid`) and the name is
  `Synthetic owner FITT-0N`, so every address stays on a synthetic `.invalid` domain;
- the password is `scrypt`, hashed with `hashPassword` from `server/auth.mjs`;
- the account holds one `site_members` row on its own site with role `owner`.

`DEMO_FITT_PASSWORD` is optional. A non-empty value gives the five owners that known password;
when the variable is absent each apply draws an unprinted random password, so the seed stays
runnable without configuration. Either way the manifest is reproducible, because
`users.password_hash` is excluded from it.

The accounts are global users. The ledger records them (and their memberships) under their
deterministic ids so a reapply recognises the rows, and `ON CONFLICT DO NOTHING` makes a second
apply idempotent; a rebuild therefore never leaves a site with two owners. `reset` and
`reset-apply` never delete them, or any person-created account: only the evidence account
(`demo-responsible@example.invalid`, role `editor`, which keeps its separate evidence-export
purpose) is removed by its deterministic id, and only when no other row references it. Because
each site has its own owner, the reference-site role copy skips the owner accounts instead of
replicating FITT-01's owner to the other four sites.

## Canonical synthetic-demo manifest

`server/demo-manifest.mjs` records the synthetic demo as a canonical, reproducible manifest, and `scripts/demo-manifest.mjs` verifies a database against one. The contract is same-engine reproducibility: two independent rebuilds on the same dialect and seed version produce one identical `aggregate_sha256`, and the rebuild records and checks the manifest on the same dialect. Cross-engine agreement is useful evidence, not a hash contract: verification compares the recorded dialect first, so a manifest built on the other engine fails with one `dialect` difference and is never reported as a content mismatch. The rebuild command (H4-1) writes this manifest at the end of its single transaction; the manifest CLI can still record or verify one against an already provisioned database. It is not a legal or retention claim. It is also not the ownership ledger: the ledger says who owns a row, the manifest pins what the covered database contains.

Record a manifest from a provisioned demo database:

```sh
APP_ENV=demo DEMO_REFERENCE_DAY=2026-12-08 DATA_DIR="$DEMO_DB" \
  node scripts/demo-manifest.mjs --write demo-manifest.json
```

Verify a database against it (exit 0 on a match, 1 on differences):

```sh
APP_ENV=demo DATA_DIR="$DEMO_DB" \
  node scripts/demo-manifest.mjs --verify demo-manifest.json
```

Both modes are read-only, require `APP_ENV=demo` and the `demo_seed_environment` provisioning marker, and select the database like the other demo scripts (`DATA_DIR` for SQLite, `DB_DRIVER=pg` and `DATABASE_URL` for PostgreSQL). `--json` emits the machine report instead of the human summary. Run the manifest against the freshly seeded state: the verification is deliberately strict, and runtime traffic that lands in a covered table is a difference, not a pass.

### Format

The manifest is canonical JSON: sorted object keys, no whitespace, numbers encoded as canonical strings. It carries `format_version` (1), `dialect` (`sqlite` or `pg`), `dataset`, `seed_version` (the seed checkout revision, or null), `reference_day`, one entry per covered table, and `aggregate_sha256`.

```json
{
  "format_version": "1",
  "dialect": "sqlite",
  "dataset": "demo",
  "seed_version": "<git revision>",
  "reference_day": "2026-12-08",
  "tables": {
    "tasks": {
      "count": "82",
      "sha256": "<table digest>",
      "rows": [
        { "key": ["00bfe6cd-…"], "sha256": "<row digest>" }
      ]
    }
  },
  "aggregate_sha256": "<aggregate digest>"
}
```

A row digest is SHA-256 of the canonical JSON of the row's covered columns. Values are normalised so the same engine hashes the same logical value deterministically: booleans and numbers to canonical decimal strings (`'1'`/`'0'` for booleans), timestamps to ISO UTC, null unchanged — kept as best-effort cross-engine alignment, never as a cross-engine guarantee. Text is preserved exactly: a value like `'001'` or `'{"a":1}'` hashes as the text it is, never as the number or structure it looks like, and a change of that text changes the row digest. Two deliberate exceptions, both kept so the dialects stay close: a string the driver returns for a numeric column (PostgreSQL `NUMERIC` and `BIGINT` arrive as text) normalises as a number, and a string that is a real ISO timestamp normalises to UTC, because seeds store timestamps as `TEXT` on SQLite and as timestamp types on PostgreSQL while the driver may render either as a string. Fractional seconds beyond milliseconds never round through `Date`: the whole-second instant is converted and the original fraction is appended exactly, so distinct sub-millisecond values (`…00.123001Z` and `…00.123999Z`) stay distinct row digests instead of collapsing onto the same millisecond rendering. A date-only string stays untouched. Three further rules keep each engine's reads deterministic: a timestamp with no explicit offset is parsed as UTC, never in the process-local zone, so the same unchanged database verifies identically under every `TZ`; a SQL `DATE` column hashes its calendar day (`YYYY-MM-DD`); and numeric strings canonicalise exactly, without a round trip through a binary floating-point number, so `'12000.0000000000001'` never collapses onto `'12000'` while `'1.50'` and `'1.5'` still normalise together. Numbers and decimal strings share one plain-decimal form: an exponent expands digit-exactly, so a JavaScript `1e-7` and the PostgreSQL `NUMERIC` text `'0.0000001'` both canonicalise to `'0.0000001'`. On PostgreSQL the manifest SELECT reads date/time/timestamp columns as lossless text instead of the driver's parsed form — `date` as `YYYY-MM-DD`, timestamps as an explicit UTC instant with full microsecond precision — because `pg.mjs` parses `timestamptz` through `Date`, which keeps only milliseconds and would collapse `…00.123001Z` and `…00.123999Z` onto one digest. JSON columns — declared type `json` or `jsonb`, or on SQLite a column named in a `json_valid(<column>)` CHECK constraint, detected from the table's own `sqlite_master.sql` entry (migration 045 declares `diary_entry_versions.snapshot` as `TEXT` with exactly that guard, where PostgreSQL declares `JSONB`) — are never parsed into JavaScript: `JSON.parse` rounds large integers and conflates JSON scalar types. SQLite hashes the stored JSON text exactly (the seed writes canonical text; same-engine reproducibility is what matters); PostgreSQL selects the column as `column::text` and hashes that text — `jsonb`'s text form is canonical per engine, `json`'s stored text is stable for same-engine verification. This detects a JSON change, including a large-integer change like `9007199254740992` → `9007199254740993`, on the same engine, while cross-engine text and key-order differences (SQLite keeps the stored key order; PostgreSQL `jsonb` canonicalises it) stay documented best-effort, not gate failures. Time-only values (`TIME` on PostgreSQL, `TEXT` on SQLite) follow the same rule: the dialect-native text is hashed. Rows are ordered by their primary key values (canonical JSON array); a table without a primary key falls back to ordering by the row digest itself, which is its key. The table digest is SHA-256 of its ordered row fingerprints. The aggregate digest is SHA-256 of the canonical JSON of the format version, dialect, dataset, seed version, reference day and every table name, count, digest and row fingerprint, so any change anywhere moves the aggregate.

### Scope and exclusions

Tables are discovered from the live schema (`sqlite_master` plus `PRAGMA table_info` on SQLite, `information_schema` on PostgreSQL for the configured schema) and every table is covered except:

- `schema_migrations` — migration bookkeeping, applied per environment;
- `sessions` — runtime login state;
- `auth_events` — runtime authentication and security log;
- `form_templates`, `form_template_codes`, `form_template_items` — the HSE form catalogue, seeded by `openDb` with wall-clock timestamps;
- `demo_seed_environment` — the provisioning marker, enforced separately before every build and verify.

One column is excluded from hashing: `users.password_hash`. The seed derives it from a random salt on every build, so no two builds can agree on it, and a manifest has no business carrying password material.

Because coverage is whole-table, verification fails on scope and completeness as well as on tampering: an extra table, a row nobody seeded (for example a non-demo site) or a deleted row all change a digest. Tables outside the exclusion list that the seeds leave empty are pinned at count 0.

### Snapshot semantics

`buildManifest` reads every covered table inside one read transaction, so the manifest is always a single consistent snapshot. On SQLite the storage's one connection runs `BEGIN`…`COMMIT`: the first read pins the shared lock and the snapshot, and a concurrent commit cannot land between two table reads. On PostgreSQL the build runs `REPEATABLE READ, READ ONLY` on a dedicated connection: every statement sees the snapshot fixed at the first read, and no schema initialisation or migration can run. Nothing is ever written; the transaction is rolled back on error and is never held after the manifest is built. `verifyManifest` inherits the same guarantee because it rebuilds through `buildManifest`. The suite demonstrates it with two SQLite connections racing a commit against a build: the raced manifest equals exactly the pre-commit or exactly the post-commit state, never a mix of the two.

### Verification semantics

`verifyManifest(db, expected)` first validates the recorded document and checks its self-consistency: every table entry must carry an ordered array of `{ key, sha256 }` fingerprints that hashes to the recorded table digest, and the recorded metadata and rows must hash to the recorded `aggregate_sha256`. It compares the recorded dialect first: a manifest built on the other engine — or a legacy manifest without a `dialect` — fails with that one `dialect` difference and no content comparison, because the two engines' JSON text forms can legitimately differ. It then rebuilds the manifest from the database with the metadata of the expected document and compares row fingerprints, not only table digests. Differences carry a table, the row key where applicable, a reason and expected/actual digests or counts only — row contents and secrets are never printed. Reasons: `dialect`, `extra-table`, `missing-table`, `count`, `row-hash`, `missing-row`, `extra-row`, `row-multiset`, `aggregate`, plus the document-integrity reasons `table-shape`, `row-list`, `row-shape`, `table-hash` (recorded rows do not hash to the recorded table digest) and `tables`. For a table without a primary key two identical rows share their digest key, so verification compares the multiplicity of each key as well: a change like `a,a,b` → `a,b,b` fails with `row-multiset` even though the distinct rows and the row count are unchanged. A corrupted row digest, a shortened fingerprint list or a removed list fails even when the table and aggregate strings were left untouched. A changed `tasks.title` is reported as `tasks <key> row-hash`; a deleted `diary` row as `diary count` plus `diary <key> missing-row`; a change that touches only `password_hash` still verifies. Two independent builds from the same inputs and the same dialect produce identical manifests, and the suite proves it: `node --test --test-concurrency=1 tests/demo-manifest.test.mjs`.
