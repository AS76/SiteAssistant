# HSE inspection templates

`hse_inspections` is the canonical inspection register. Its answers are stored in `hse_inspection_items`. Migration 071 adds registry links and optional context to those tables. The existing workflow still requires an `asset_id` in `hse_assets`.

The live catalogue and inspection creation select the latest approved template for the asset's template code and the site's exact jurisdiction. If the code has no approved version in that jurisdiction, they select the latest draft. Retired versions remain available to historical records. The registry management list shows the latest non-retired version of each code so owners can find drafts to review. The live inspection workflow and its catalogue remain unavailable in UK-GB and UK-NI.

Each new inspection records the selected template's ID, code, version, content hash, status and frequency verification flag. It also stores item labels, positions and criticality alongside the answers. Creating, approving or retiring another version leaves those snapshots and the recorded outcomes intact. Optional `place_id` and `installed_asset_id` links refer to same-site C-01 records that are active at creation. Read responses include the current place name and kind, and the current asset name, tag and status, including for records archived after the inspection.

All seven bundled templates are seeded as drafts with unverified frequencies. Their inclusion and use do not establish validation, approval or regulatory compliance. The registry's existing approval checks apply to owner-created versions.

## Legacy records and C-13

After the registry seed, the backfill links an unlinked inspection to the seeded version 1 when the existing HSE asset's template code matches the site's current jurisdiction. It fills missing criticality where the recorded item code matches that version. Unmatched references remain null and are counted. The backfill preserves inspection and answer IDs, recorded labels, outcomes, template status, timestamps and audit history.

C-13 will reconcile legacy `hse_assets` with C-01 `assets` and `places`. Backfill `place_id` or `installed_asset_id` only after an explicit mapping has been confirmed for the historical record. Keep ambiguous links null and retain the reconciliation evidence. The `legacy_source` and `legacy_id` columns are reserved for imported records and preserve the origin of each import alongside its existing IDs, outcomes and history.

Retire a transient legacy source only after reconciliation accounts for every source record, replays produce no duplicates, the canonical register preserves the IDs, outcomes and provenance, and an owner signs off on any recorded exceptions. C-02 includes no operational data import or C-01 reconciliation. Its backfill adds template links to records already in the inspection register.
