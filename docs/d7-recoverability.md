# D7 — Recoverability: reconstruction and rollback in an isolated environment

Verification record for workboard card D7 ("Release — verify application and
database rollback (migrations 121–124)", scope rectified by the owner on
2027-01-01 to cover migrations 121–127; 128 does not exist). Base commit:
`fcc73d36f11238f1a4fd8b424e7c2a9e78312020` (`origin/main`).

This document is a closed-loop acceptance test run entirely in a temporary
directory, SQLite only. No repository `data/` directory, no existing database,
no PostgreSQL, no Docker, no Railway operation, and no backup were involved.
Results below are observed outputs of the commands shown; anything not
executed is marked **not verified**.

## 1. Reconstruction from an empty database

- Migration files present: 120 per dialect in `server/migrations/sqlite/`
  and `server/migrations/pg/`, first `001_init.sql`, last
  `127_weekly_commitment_constraints.sql` (historical gaps are absent in both
  dialects; the maximum is 127 in each).
- Command (temp file `$D/fresh.db`, script importing `openDb` from
  `server/db.mjs:10`):

  ```sh
  node collaudo.mjs "$D"   # openDb(path, { driver: 'sqlite' })
  ```

- Observed: `migration_files 120 … last 127_weekly_commitment_constraints.sql`;
  after `openDb`, `schema_migrations` holds 120 rows, min `001`, max `127`.
  `migrate()` runs at startup by default (`server/db.mjs:18-19`, called from
  `server/index.mjs:12`), applying every shipped file not yet recorded.

## 2. Repeatability (reopen is a no-op)

- Observed on the same file: a second `migrate(db, { driver: 'sqlite' })`
  returned `0`; after closing and reopening with `openDb`, `migrate()`
  returned `0` again and the `schema_migrations` rows (version and
  `applied_at`) were byte-identical to the first pass.
- Mechanism: the runner skips any version already recorded
  (`server/migrations/index.mjs:107`) and returns the count applied in this
  run (`server/migrations/index.mjs:119-121`).

## 3. Reproducible synthetic demo seed

Commands (each on a previously missing file in the temp directory):

```sh
APP_ENV=demo DEMO_REFERENCE_DAY=2026-12-08 node scripts/demo-rebuild.mjs \
  --database "$D/demo1.db" --manifest "$D/manifest1.json" --json
APP_ENV=demo node scripts/demo-rebuild.mjs \
  --database "$D/demo1.db" --verify "$D/manifest1.json"
APP_ENV=demo DEMO_REFERENCE_DAY=2026-12-08 node scripts/demo-rebuild.mjs \
  --database "$D/demo2.db" --manifest "$D/manifest2.json" --json
APP_ENV=demo node scripts/demo-rebuild.mjs \
  --database "$D/demo2.db" --verify "$D/manifest2.json"
cmp "$D/manifest1.json" "$D/manifest2.json"
```

Observed (real results, not expectations):

- Both rebuilds exited `0` with totals `sites 7, users 17, site_members 24,
  tasks 82, diary 249, attachments 306, demo_seed_records 8892` and a
  152-table, 14992-row manifest.
- Both `--verify` runs printed
  `OK: database matches … (aggregate 97b242854ab25dcb4cc45a1d775865dc27063e59aaf926ade0f099e52dbc77ed)`
  and exited `0`.
- `cmp` reported no differences: the two manifest files are byte-identical
  (SHA-256 `0e91c3096f4f231cd01822d9300f04559e27f306737a6f3fd51f112ad5dd81de`
  for both). Top-level manifest fields are `aggregate_sha256`, `dataset`,
  `dialect`, `format_version`, `reference_day`, `seed_version` and `tables`;
  none is path-dependent, and `seed_version` is the base commit above. This
  matches the documented contract in `README.md:172` (same dialect and
  revision → same aggregate digest) and the existing test
  `tests/demo-rebuild.test.mjs:268-290`, which asserts the same byte equality.
- The command refuses a non-empty or non-demo target before writing
  (`scripts/demo-rebuild.mjs:44-48`, `README.md:168-173`); that refusal path
  was **not** re-executed here — it is covered by
  `tests/demo-rebuild.test.mjs:423-571` (read, not run in this card).

## 4. Application / schema compatibility

What the code does, split by evidence:

- **Migrate at startup (verified by execution and code).**
  `openDb` migrates by default and reseeds the HSE template catalogue after
  the migrations (`server/db.mjs:18-24`); the server entry point simply calls
  `openDb()` (`server/index.mjs:12`). `migrate: false` exists only for
  inspection scripts and explicitly skips both migrations and any schema
  version check (`server/db.mjs:7-9`).
- **Older schema than the application (proven by existing test, read).**
  A database recorded only up to a prefix of the shipped versions is
  upgraded in place on the next default `openDb`, existing rows preserved,
  and `onMigrationsApplied` fires once with the pending count
  (`tests/db-open.test.mjs:76-115`, pending from `025`). Adopting a populated
  pre-registry database without changing existing records is covered by
  `tests/migrations.test.mjs:80-100` (read, not run in this card).
- **Newer schema than the application (verified by execution in this card,
  and pinned by the new test).** `migrate()` only consults the registry for
  the files it ships (`server/migrations/index.mjs:90-112`); there is no
  maximum-version guard and no downgrade path. In the isolated probe, a
  synthetic `999` row inserted into `schema_migrations` of a fully migrated
  database survived a reopen: `openDb` succeeded, `migrate()` returned `0`,
  and the registry held the 120 shipped versions plus `999`. The new
  `tests/d7-recoverability.test.mjs` pins exactly this behaviour.
  **Limit of the probe:** it proves the absence of a registry guard; it does
  not prove that an older *release binary* behaves correctly against DDL
  created by a newer release — that was not verified (see §5).
- **Checksum / catalog drift (test/CI only, not runtime).** The runtime
  registry stores only `version` and `applied_at`
  (`server/migrations/index.mjs:85-88`); no checksum is recorded at apply
  time and the product code performs no manifest or catalog verification at
  startup. Drift detection exists in the test harness only: the migration
  manifest and its SHA-256 checksums are verified against both source
  directories (`tests/migrations.test.mjs:632-684`), and catalog drift or a
  version recorded without its DDL is detected against the committed schema
  snapshots (`tests/migrations.test.mjs:727-755`). Consequence: if a shipped
  SQL file were modified after being applied, a database that already
  recorded that version would not detect it at startup; only CI would.

## 5. Application rollback

- Mechanism (read from code, **not verified by execution**): there is no
  downgrade in the runner — it only applies shipped, unrecorded versions.
  Rolling the application back therefore means redeploying the previous
  release while the database stays at the newer schema; the previous release
  will find every version it ships already recorded and run no migration
  (and, per §4, no guard stops it from starting). Whether the previous
  release's queries are correct against the newer DDL depends on what the
  newer migrations changed and was **not tested** here: no previous release
  artifact was deployed in this isolated environment.
- This is the practical limit of application rollback for additive
  migrations: it is safe only insofar as the older code tolerates the newer
  schema. Migrations in this repository are never edited after application;
  corrections go into a new numbered migration in both dialects.

## 6. Forward recovery after a failed migration

- Each migration runs in one transaction together with its registry insert
  (`server/migrations/index.mjs:106-112`). If the SQL fails, the transaction
  rolls back both the DDL and the version row, so the database is left at
  the last successfully applied version.
- Proven by the existing test "a failed migration rolls back its DDL and
  version, and can be retried" (`tests/migrations.test.mjs:102-118`, read in
  this card): after a forced syntax failure the registry and `sqlite_master`
  are empty, and a subsequent `migrate()` completes the full chain.
- Recovery procedure is therefore forward-only: fix the cause (for example a
  conflicting object created outside the migrations — the runner itself
  never edits an applied migration), then reopen / restart so `openDb`
  retries from the first unrecorded version. No manual registry edit is part
  of the supported path, and none was needed or performed here.

## 7. Declared limit

Reconstruction from zero (§1) plus the synthetic demo seed (§3) reproduces
the *schema* and the *synthetic* dataset deterministically. It does **not**
recover the previous state of any database: rows that existed only in a lost
or discarded database are not recreated by re-running migrations or the demo
rebuild, and their `applied_at` timestamps, user data and uploaded objects
are gone. No backup was created or used in this verification, and none is
claimed to exist; per the owner decision recorded on the card, SiteAssistant
backup/PITR is out of scope for this phase and the risk of losing demo state
is accepted. Recovery of real state, if ever required, would need a backup
taken beforehand — reconstruction is not a substitute for one.

## 8. Not verified in this card

- PostgreSQL reconstruction (only SQLite was executed; PostgreSQL/PGlite
  parity is covered by `tests/migrations.test.mjs:134-150` and the CI
  PostgreSQL jobs, read but not run here).
- Application rollback against a real previous release (§5).
- Restore of any pre-existing database state (§7) — impossible by design
  without a backup.
- The demo-rebuild refusal paths and the failed-migration retry (existing
  tests read and cited; only the §4 newer-schema behaviour and the §1–§3
  paths were executed in this session, plus the new perimeter test below).

## Commands run in this card

```sh
node collaudo.mjs "$D"                                   # §1, §2, §4 probe (temp dir)
APP_ENV=demo DEMO_REFERENCE_DAY=2026-12-08 node scripts/demo-rebuild.mjs --database "$D/demo1.db" --manifest "$D/manifest1.json" --json
APP_ENV=demo node scripts/demo-rebuild.mjs --database "$D/demo1.db" --verify "$D/manifest1.json"
APP_ENV=demo DEMO_REFERENCE_DAY=2026-12-08 node scripts/demo-rebuild.mjs --database "$D/demo2.db" --manifest "$D/manifest2.json" --json
APP_ENV=demo node scripts/demo-rebuild.mjs --database "$D/demo2.db" --verify "$D/manifest2.json"
cmp "$D/manifest1.json" "$D/manifest2.json"
node --test tests/d7-recoverability.test.mjs
node tests/check-discovery.mjs
```

## 9. Addendum 2027-01-02 — G2 evidence gaps (branch `test/g2-evidence-gaps`)

This addendum closes, as far as isolated environments safely allow, the two
items §8 left open. Base commit for the probes:
`3b6193ec444dc54d08424c2da7eb224d2d528a16` (`origin/main` at branch creation).
All work ran on disposable data under a temporary directory outside the
checkout; no repository `data/`, no shared or real database, no external
service, and no network PostgreSQL server was involved. Local runtime for
the probes was Node `v26.15.1`; the project runtime remains Node 24 (CI).

### 9.A PostgreSQL-dialect reconstruction — verified now (PGlite only)

- Method: new in-process `@electric-sql/pglite` instance, fresh schema
  `g2probe` on the search path, existing loader `migrate(db, { driver: 'pg' })`
  (`server/migrations/index.mjs:81`) with the placeholder adapter pattern of
  `tests/migrations.test.mjs:120-132`. PGlite is the PostgreSQL dialect in
  process; this is **not** evidence from a real external PostgreSQL server.
- Observed: first pass applied `120` migrations (about 1.1 s); registry
  `120` rows, min `001`, max `127`; second pass applied `0` and the registry
  rows (version and `applied_at`) were identical. The reconstructed schema
  held `159` base tables; `sites`, `tasks`, `users`, `diary`, `punch_items`
  and `privacy_consent_events` existed and were empty. Pin: the new
  `D7/G2` test in `tests/d7-recoverability.test.mjs` asserts exactly this
  (applied count, version list ending at `127`, replay no-op, core tables
  present).
- Existing perimeter checks re-run in this session (explicit files only):
  `node --test tests/d7-recoverability.test.mjs` (2 pass);
  `node --test --test-name-pattern "PostgreSQL migrations initialize an empty PGlite schema" tests/migrations.test.mjs`
  (1 pass — includes the catalog comparison against the committed SQLite
  and PG16 snapshots in `tests/migrations.test.mjs:134-150`);
  `node --test tests/demo-manifest.test.mjs` (36 pass, including the
  PostgreSQL/PGlite build-and-verify and two-identical-builds subtests at
  `tests/demo-manifest.test.mjs:274-296`);
  `node tests/check-discovery.mjs` (269 files, 269 imports, 0 exclusions).
- Demo seed on PGlite: on the same reconstructed database (after
  `provisionDemoFixture`, then the demo and Northline seeders with
  `DEMO_REFERENCE_DAY=2026-12-08`, the order of
  `tests/demo-manifest.test.mjs:66-74`), seeding completed with
  `sites 7, tasks 82`, and the manifest built and verified with
  `dialect pg`, `152` tables, `0` differences (aggregate
  `426f3fcb613491520a8453ce82a1b797448d56c53370b7b11d190c3f5bfb0a2f` for the
  probe's `seedVersion`). So the full demo seed does **not** stop on
  PGlite; it completes through the test-helper seeding path. The
  `scripts/demo-rebuild.mjs` CLI itself was not run against PGlite (its
  PostgreSQL mode needs a real `DATABASE_URL`).

### 9.B Application rollback with the previous release — verified now (bounded)

- Latest release tag in the clone: `v0.2.0`
  (`e3132a15…`, an ancestor of the base commit). It ships `105` migration
  files per dialect, max `112`; the current tree ships `120`, max `127`.
- Input: a disposable current-schema demo database built in the temporary
  directory with the §3 command (totals `sites 7, users 17, tasks 82,
  diary 249, attachments 306, demo_seed_records 8892`; 152 tables,
  14992 rows), then copied; the original was not the rollback target.
- Old code against the copy: a detached temporary worktree of `v0.2.0`
  opened the copy through its own `openDb(path, { driver: 'sqlite' })`
  (default `migrate: true`). Observed: opened successfully;
  `onMigrationsApplied` never fired (0 migrations applied); the registry
  still held `120` rows with max `127` and versions `113`–`127` preserved —
  no downgrade, no guard rejection; reads returned `sites 7, tasks 82,
  diary 249` and first site code `FITT-01`. No error was raised.
- Old server smoke: the `v0.2.0` server started on a second disposable
  copy (loopback port `18787`, `DATA_DIR` pointing at the copy), logged
  the HSE backfill notice and the listening line, answered
  `GET /api/health` with `{"status":"ok","auth_bypass":false}`, and exited
  cleanly on SIGTERM (exit `0`).
- Old-release targeted smoke: `node --test tests/db-open.test.mjs` inside
  the detached `v0.2.0` worktree passed `4/4`. Caveat: that file exercises
  the old release against its own fresh databases, not against the
  `127` copy; the copy-specific evidence is the open/read/server probe
  above.
- Write side-effect on the copy: the file hash changed after the old
  `openDb` ran (it reseeds the HSE template catalogue, per
  `server/db.mjs` in both releases), even though no migration ran and the
  registry was unchanged. Rollback onto a newer schema is therefore not
  strictly read-only.

### 9.C Not verified, and why

- **Real external PostgreSQL:** neither reconstruction nor rollback was run
  against a real PostgreSQL server in this session; only in-process
  PGlite (dialect-identical SQL, different deployment). Real-server
  evidence remains the CI PostgreSQL jobs, cited in `ci.yml`, not
  re-executed here.
- **Full old-release behaviour on a `127` schema:** only startup, health,
  and basic reads were exercised on the copy. Old-code writes, and the
  semantics of columns/tables introduced by migrations `113`–`127`, were
  not tested; a write path that assumes a `112`-era column set could
  still fail. Only the single previous release `v0.2.0` was probed, not
  every earlier release, and only on SQLite.
- **Old worktree dependencies:** the detached checkout reused the current
  tree's `node_modules` via symlink (the pinned versions differ slightly,
  e.g. `@electric-sql/pglite` and `@simplewebauthn/server`). The startup
  evidence carries that caveat; no `npm ci` was run in the old checkout.
- **Demo-rebuild CLI on PostgreSQL/PGlite:** not run (needs
  `DATABASE_URL`); the PGlite demo evidence used the test-helper seeding
  path instead (§9.A).
- Nothing here changes the G2 owner-gate decision. No product behaviour
  was changed by this addendum; the only code change is the `D7/G2`
  PGlite regression test.

### Commands run for this addendum

```sh
DEMO_REFERENCE_DAY=2026-12-08 node probe-pg.mjs            # §9.A probe (temp dir)
APP_ENV=demo DEMO_REFERENCE_DAY=2026-12-08 node scripts/demo-rebuild.mjs --database "$D/demo-current.db" --manifest "$D/manifest-current.json" --json
git worktree add --detach "$D/old-v020" v0.2.0           # temporary, removed after the probe
node probe-rollback.mjs "$D/rollback-copy.db"            # §9.B old openDb against the copy
DATA_DIR="$D/rollback-server.db" PORT=18787 HOST=127.0.0.1 node old-v020/server/index.mjs  # + curl /api/health
node --test tests/db-open.test.mjs                       # inside the v0.2.0 worktree
node --test tests/d7-recoverability.test.mjs
node --test --test-name-pattern "PostgreSQL migrations initialize an empty PGlite schema" tests/migrations.test.mjs
node --test tests/demo-manifest.test.mjs
node tests/check-discovery.mjs
git worktree remove --force "$D/old-v020"; git worktree prune
```
