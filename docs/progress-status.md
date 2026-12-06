# Progress status: declared, verified, rejected, stagnant

A derived reading of the declaration evidence that already exists. It answers two
questions per Site Progress item: what is the item's state now, and did it stop
moving. It adds no second source of truth: there is no status column, no snapshot
table and no "consolidated" row. Every answer is computed on read from
`progress_declarations` and `progress_declaration_events`.

## Definitions

- **Self check** = the declaration: `declared_by`, `declared_at`,
  `declared_percent`, current `version`. It is an assertion by the executing side.
- **Independent verification** = an event `verified` on the current version whose
  `actor_id <> declared_by`. A `rejected` event is a decision, not a
  verification: the item stays unverified with a recorded rejection.
- **Consolidated percent** = `verified_percent` when the current version is
  verified, otherwise `declared_percent`; `null` when there is no declaration.
  The imported progress column is never used and never rewritten.
- **Stagnation** = an item whose current version is not verified and whose last
  recorded act is older than a threshold. The threshold is a parameter with a
  fixed default of 14 days. It is not stored per site in this slice; the caller
  may pass a different value.

## States

For one site progress item the state is exactly one of the following. There are
no aliases.

- `undeclared` — no declaration.
- `declared` — the current version has a `declared` or `redeclared` event and no
  `verified` or `rejected` event for that version.
- `verified` — the current version's latest decision is `verified` by a
  different person. A `verified` row whose actor is the declarer (only possible
  if written outside the reconcile path, which refuses self-verification) is
  read as `declared`, not as an independent verification.
- `rejected` — the current version's latest decision is `rejected`.
- `detached` — a declaration exists but `site_progress_item_id IS NULL`
  (retired item). It is only reachable from declaration history, never from an
  item, and it is not part of a site's item list.

The latest decision is chosen by `version`, then `at`, then event id. A
redeclaration that reset the state to `declared` therefore cannot inherit an
older verification. A rejection stays the decision even though the reconciler
clears `verified_by` and `verified_at` on the declaration.

## Surface

`server/progress-status.mjs` exports two read-only functions:

- `progressStatusForItem(db, itemId, user, { stagnationDays = 14 } = {})`
- `listProgressStatus(db, siteId, user, { stagnationDays = 14 } = {})`

One HTTP route serves the site list:

| Method | Path | Effect |
|---|---|---|
| `GET` | `/api/site-progress/status?site_id=...` | the derived status of every item of the site |

An optional `stagnation_days` query parameter replaces the default threshold.
It is not persisted.

Each row of the response contains exactly:

`site_progress_item_id`, `state`, `consolidated_percent`, `declared_percent`,
`verified_percent`, `declared_by`, `declared_at`, `verified_by`, `verified_at`,
`version`, `last_activity_at`, `stagnating`, `stagnation_days`.

No actor name is added beyond what the declaration endpoints already return.

## Authorization

The same rules as the declaration reads apply.

- The caller must be authenticated, a member of the site and hold the `progress`
  module.
- The site-wide roles `owner`, `editor`, `demo_user` and `site_manager` see the
  whole site.
- Every other role is filtered through `memberProgressPerimeter` and
  `progressPerimeterClause`: only items whose WBS node carries a current task
  assignment to the member's derived crew are visible. No link, no crew or a
  disappeared employee yields an empty list, never the whole site.
- A cross-site or outside-perimeter id answers `404`, never `403`. The item's
  existence is not disclosed.
- A `detached` declaration is not part of a site's item list.

## Read-only guarantees

- No writes, no `audit_events` row and no history row is produced by a read.
- No migration is added and `app/` is untouched.
- The imported progress value, the effective progress, KPIs and curves are not
  read, changed or recomputed by this slice.

## What this slice deliberately does not do

- It does not add a status column, a snapshot table or a materialised
  consolidated value.
- It does not store the stagnation threshold per site.
- It does not notify, remind or trigger a workflow when an item stagnates.
- It does not replace the declaration: the declaration and its append-only
  history remain the evidence, and this module remains one reading of it.
