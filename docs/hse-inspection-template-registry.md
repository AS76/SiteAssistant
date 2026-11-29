# HSE inspection templates

`hse_inspections` is the canonical inspection register. Its answers are stored in `hse_inspection_items`. Migration 071 adds registry links and optional context to those tables. The existing workflow still requires an `asset_id` in `hse_assets`.

The live catalogue and inspection creation select the latest approved template for the asset's template code and the site's exact jurisdiction. If the code has no approved version in that jurisdiction, they select the latest draft. Retired versions remain available to historical records. The registry management list shows the latest non-retired version of each code so owners can find drafts to review. The live inspection workflow and its catalogue remain unavailable in UK-GB and UK-NI.

Each new inspection records the selected template's ID, code, version, content hash, status and frequency verification flag. It also stores item labels, positions and criticality alongside the answers. Creating, approving or retiring another version leaves those snapshots and the recorded outcomes intact. Optional `place_id` and `installed_asset_id` links refer to same-site C-01 records that are active at creation. Read responses include the current place name and kind, and the current asset name, tag and status, including for records archived after the inspection.

All seven bundled templates are seeded as drafts with unverified frequencies. Their inclusion and use do not establish validation, approval or regulatory compliance. The registry's existing approval checks apply to owner-created versions.

## Legacy records and C-13

After the registry seed, the backfill links an unlinked inspection to the seeded version 1 for the existing HSE asset's template code and the site's current jurisdiction when the recorded item snapshot matches exactly. It fills missing criticality on linked inspections where the recorded item code matches the linked template. Unmatched references remain null and are counted. The backfill preserves inspection and answer IDs, recorded labels, outcomes, template status, timestamps and audit history.

C-13a reconciles template links on inspections already in the register. Reconciliation of legacy `hse_assets` with C-01 `assets` and `places` requires a confirmed mapping for each historical record before setting `place_id` or `installed_asset_id`. Keep ambiguous links null and retain the reconciliation evidence.

### C-13a CLI

Run the CLI against an existing, migrated and seeded database copy. Real-data migration requires the owner's consent and must first be carried out and verified on a non-productive copy. Each invocation requires an explicit `--db` and exactly one site UUID. Use a SQLite file path or a PostgreSQL URL with the database name in its path. If `DATABASE_URL` is set, it must exactly match `--db`. The CLI refuses the operational PostgreSQL database named `siteassistant` and verifies the connected database name before reading or changing records. The operator is responsible for selecting a non-productive copy.

```sh
db=/path/to/non-production-copy.db
site=11111111-1111-4111-8111-111111111111
key=22222222-2222-4222-8222-222222222222

node scripts/inspection-legacy-migration.mjs --db "$db" --site "$site" --inventory
node scripts/inspection-legacy-migration.mjs --db "$db" --site "$site" --dry-run --report dry-run.json
node scripts/inspection-legacy-migration.mjs --db "$db" --site "$site" --apply --key "$key" --report apply.json
node scripts/inspection-legacy-migration.mjs --db "$db" --site "$site" --rollback --report apply.json
```

- **Inventory** reads site counts and per-inspection classifications, including linked, unlinked and linkable totals. It makes no database writes. Use `--report` to save a copy of the JSON printed to stdout.
- **Dry run** classifies every unlinked inspection without writing to the database. A linkable row has at least one item and exactly one matching bundled version 1 template. The matcher requires the same item count, codes, labels and positions, independent of the asset's current template assignment. The report proposes the matched template ID, code, version and content hash. A row with no items is `no_items`. A row with items and no unique exact match is `no_template_match`. Both anomaly types retain null template links.
- **Apply** classifies the current rows again inside the write transaction. Each linkable row receives the four proposed template fields, `legacy_source = 'legacy_migration_cli'` and `legacy_id` equal to its own inspection ID. The apply report records the previous and written values of all six fields, including any prior legacy markers. Inspection IDs, answers, outcomes, timestamps and existing audit history are preserved. The transaction records one audit event per updated row under the nil UUID CLI actor.
- **Rollback** reads the original apply report and verifies it against the copy stored by apply. It restores the six previous field values for exactly the reported rows and adds one audit event per restore under the same CLI actor. If any reported row is missing or its current template or legacy fields differ from the written values, the whole rollback is refused. The original apply report is retained and the rollback report is saved to `<apply-report>.rollback.json`.

Apply stores the report in `idempotency_keys` under `cli:inspection-legacy-migration:apply` in the same transaction as the links and audit events. Reuse the same UUID key for the same site to replay that report without further writes, including if the apply committed before the report file could be saved. Reusing the key for a different site is refused. A new key processes only rows that are currently unlinked and linkable. An apply with zero linkable rows still saves a replayable report and exits with status 1. Rollback leaves the original apply key in place.

### Registry coexistence exit criterion

Evaluate each site independently. Require zero unlinked rows and zero linkable residuals in inventory, and have the owner declare all residual cases permanent anomalies in the reconciliation record. A permanent anomaly that still appears as unlinked keeps the zero-unlinked criterion open. The registry is already the source of truth for new inspections throughout coexistence. Preserve all historical inspections, answers and reconciliation evidence. No records are deleted at any stage.

Retire a transient legacy source only after reconciliation accounts for every source record, replays produce no duplicates, the canonical register preserves the IDs, outcomes and provenance, and an owner signs off on any recorded exceptions. C-02 includes no operational data import or C-01 reconciliation. Its backfill adds template links to records already in the inspection register.
