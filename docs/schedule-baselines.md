# Schedule baselines and freezes

Migration `095_schedule_baselines_freezes` adds the evidence layer around the editable
current schedule. `project_structure` and its local overrides remain the current
schedule. A baseline is a formal copy of it; a freeze is an explicit declaration
that pins a cutoff, a time zone, a baseline revision and the KPI rules. Neither
baselines nor freezes are written by imports, and neither is updated in place.

## Three distinct records

| Record | Meaning | Mutability |
| --- | --- | --- |
| Current schedule | `project_structure` plus `wbs_node_overrides`, as effective today | Editable through the WBS API |
| Baseline | Contractual copy captured by an explicit owner action | Append-only |
| Freeze | Immutable snapshot and declaration captured at a named cutoff | Append-only |

The current schedule can change after a baseline or a freeze. That does not
change either record. The API reports `matches_current` for every baseline and
freeze, and `GET /api/sites/:siteId/schedule` reports whether the current
schedule differs from the original baseline, the latest baseline and the latest
freeze.

## Baselines

- The first baseline is `kind: "original"`, `revision_no: 0`. There is at most
  one original baseline per site.
- Every later baseline is `kind: "revised"` with the next consecutive
  `revision_no`, must name the latest baseline in `supersedes_id` and must carry
  a non-empty `motivation`. Branching revisions are refused.
- A revised baseline is a new copy of the current schedule. It is not a patch:
  history keeps every previous revision with its captured rows.
- The snapshot stores the schedule fields needed to compare plans, including
  planned and actual dates, hours, progress, section, PLC area, assignment and
  the archived state. It does not depend on the current rows still existing.
- SQLite and PostgreSQL triggers refuse updates and deletes. A correction is a
  new numbered revision.

## Freezes

A freeze is declared by the site owner and records:

- `cutoff_at`: the information cutoff as a UTC instant;
- `time_zone`: the explicit IANA zone in which the cutoff is interpreted;
- `baseline_id` and `baseline_revision_no`: the formal baseline it is measured
  against;
- the canonical KPI rule document supplied by the project manager;
- the captured current schedule, its item count and its SHA-256 digest;
- the motivation and the author.

The freeze captures the schedule at the moment of the declaration. `cutoff_at`
cannot be later than that declaration. This increment does not reconstruct a
historical schedule from import history: the cutoff is the declared information
cut and the captured rows are the current state at declaration. Imports and
normal edits continue afterwards.

A site has one first freeze. A correction must use `supersedes_id` pointing to
the latest freeze and a new motivation; it receives the next `freeze_no` and a
new snapshot. The previous freeze remains readable and exportable unchanged.
KPI values are stored as declared. This increment does not evaluate them.

## Imports and reconciliation

`importWbs`, `reconcileWbsSource` and `reconcileWbsMissing` only reconcile the
current `project_structure` projection. They never insert, update or delete a
baseline, a freeze or their captured rows. Running an import therefore preserves
all existing baselines and freezes while changing the current schedule.

## HTTP API

All routes require an authenticated site member. Reads require the WBS module.
Declarations require the owner role and the WBS module.

| Operation | Contract |
| --- | --- |
| `GET /api/sites/:siteId/schedule` | Current digest and item count; original baseline, latest baseline, latest freeze and change flags |
| `GET /api/sites/:siteId/schedule/baselines` | Revision history, oldest first |
| `POST /api/sites/:siteId/schedule/baselines` | `{kind: "original", label?, motivation?}` or `{kind: "revised", supersedes_id, label?, motivation}` |
| `GET /api/sites/:siteId/schedule/baselines/:id` | Metadata and captured items |
| `GET /api/sites/:siteId/schedule/baselines/:id/export` | Reproducible canonical JSON with `X-Content-SHA256` |
| `GET /api/sites/:siteId/schedule/freezes` | Freeze history, oldest first |
| `POST /api/sites/:siteId/schedule/freezes` | `{cutoff_at, time_zone, baseline_id?, kpi_rules, motivation, supersedes_id?}` |
| `GET /api/sites/:siteId/schedule/freezes/:id` | Metadata, referenced baseline and captured items |
| `GET /api/sites/:siteId/schedule/freezes/:id/export` | Reproducible canonical JSON with `X-Content-SHA256` |

Errors use stable codes such as `SCHEDULE_EMPTY`, `BASELINE_EXISTS`,
`BASELINE_REQUIRED`, `BASELINE_REVISION_CONFLICT`, `FREEZE_EXISTS`,
`FREEZE_REVISION_CONFLICT` and `FREEZE_NOT_FOUND`.

## Reproducible export

Baseline and freeze exports are pure functions of the stored declaration and
its captured rows. They contain no generation timestamp, no host data and no
current-schedule values. Rows are ordered by level, sort order, WBS code and
schedule item ID. Repeating the export returns identical bytes and SHA-256; later
live schedule edits or imports do not alter it. This makes an export suitable
for attaching to a contractual handover or comparing two downloads.

## Checks

`tests/schedule-baselines.test.mjs` runs on SQLite and PGlite and covers an
immutable original baseline, motivated revised baselines, import reconciliation
that preserves baselines, a freeze with cutoff/time zone/baseline/KPI rules,
post-freeze live edits, motivated freeze corrections, append-only triggers,
permissions, and byte-identical exports before and after schedule changes.
