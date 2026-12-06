# Progress declarations

A **declaration** is a supervisor's own statement of progress on a Site Progress
item. It is deliberately separate from the imported progress value and from the
site's verification. Nothing in this slice rewrites `progress_pct`, the effective
progress, a KPI or a curve: a declaration adds a fact, it does not edit the
import.

Migration 103 adds two tables in both dialects.

## Model

`progress_declarations` holds one open declaration per item:

| Column | Meaning |
|---|---|
| `site_id`, `site_progress_item_id` | the item, unique per site and item |
| `declared_percent` | the supervisor's percentage, 0–100 |
| `declared_by`, `declared_at`, `note` | who declared, when and why |
| `state` | `declared`, `verified` or `rejected` |
| `verified_percent`, `verified_by`, `verified_at` | the second person's decision, when verified |
| `version` | the optimistic-concurrency revision, starting at 1 |

`progress_declaration_events` is the declaration's append-only history. Every
write appends one row — `declared`, `redeclared`, `verified` or `rejected` — with
the actor, the instant, the previous and new percentage, the version and the
note. A database trigger refuses `UPDATE` and `DELETE` while the declaration
exists, in both dialects.

Every write also appends one `audit_events` row with `entity_type =
'progress_declaration'` and the declaration id as `entity_id`, in the same
transaction as the change it describes.

## What happens when an import retires the item

The Site Progress projection is replaceable: a later snapshot may omit an item
that had a declaration. The item reference detaches (`ON DELETE SET NULL`), so
the import is never blocked by a declaration and nothing is deleted: the
declaration keeps its percentage, author, note and the whole append-only
history. A detached declaration cannot be reconciled — the item it described no
longer exists — and answers `409 PROGRESS_DECLARATION_ITEM_RETIRED`; its history
stays readable by the site-wide roles, while a perimeter role gets `404`
because there is no item left to derive a perimeter from. A new item can be
declared normally, detached rows never stand in the way.

## Declared versus verified

- A **declaration** is what the supervisor says the item has reached.
- A **verification** is a second person's decision on that declaration. It stores
  `verified_percent` and keeps `declared_percent` as declared.
- A **rejection** requires a note of at least three characters and leaves
  `verified_percent` empty. The reason is in the history and in the audit event.
- A **redeclaration** supersedes a prior verification: the state returns to
  `declared` and `verified_*` is cleared. Keeping an old verification on new
  numbers would be a silent claim nobody made.

## Concurrency contract

The version is the revision the caller read.

1. The first declaration is created with `version = 1`. A caller that names any
   other version thinks something exists already and receives `409
   PROGRESS_DECLARATION_CONFLICT`.
2. Every later write must send the current `version`. A missing version on an
   existing declaration is the double-declaration case and is `409`.
3. The update statement is conditional on `id`, `site_id` and `version`, and
   sets `version = version + 1`. Zero affected rows is a `409`, never a silent
   restore of older values.
4. Two concurrent first declarations race on the unique key `(site_id,
   site_progress_item_id)`; the loser answers the same `409`.

## Who may write

| Action | Roles | Perimeter |
|---|---|---|
| Declare / redeclare | `owner`, `editor`, `site_manager`, `supervisor`, `verifier` (each also needs the `progress` module) | Owner, editor and site manager on any item of the site; supervisor and verifier only inside their derived perimeter |
| Reconcile | `owner`, `editor`, `site_manager`, the demo role | Site-level: no perimeter on reconciliation |
| Read | any site member with the `progress` module | Same derivation as declaring |

The perimeter is the one already documented in
[`progress-perimeter.md`](progress-perimeter.md): a member–workforce link, a crew
attribution and a current task assignment to that crew. There is no comparison
by name, e-mail or `assigned_to`. A member with no link, no crew or a disappeared
employee is outside the perimeter; the write is refused with `403
PROGRESS_DECLARATION_OUTSIDE_PERIMETER` and nothing is written.

A read by a member outside the perimeter answers `404`, not `403`: the item
outside the caller's own activities is not disclosed. An id that belongs to
another site is also `404` on declare, list, reconcile and events.

A user never reconciles their own declaration, owners included: `403
PROGRESS_DECLARATION_SELF_VERIFY`. Viewers and other non-reconcile roles receive
`403 ROLE_FORBIDDEN`.

The `progress` module is required on every path, as for the rest of Site
Progress.

## HTTP contract

| Method | Path | Effect |
|---|---|---|
| `POST` | `/api/site-progress/{id}/declarations` | declare or redeclare |
| `POST` | `/api/site-progress/declarations/{declarationId}/reconcile` | verify or reject |
| `GET` | `/api/site-progress/{id}/declarations` | the open declaration, as a list of zero or one row |
| `GET` | `/api/site-progress/declarations/{declarationId}/events` | the append-only history, oldest first |

Body of the declaration: `{ "percent": 40, "note": "optional", "version": 1 }`.
Body of the reconciliation: `{ "decision": "verified", "verified_percent": 35,
"note": "optional", "version": 1 }` or `{ "decision": "rejected", "note":
"what to redo", "version": 1 }`. Validation errors are `400 VALIDATION_ERROR`;
the error envelope is the existing one.

## Interface

The panel lives in the Site Progress item detail, the modal opened from the
list, below the steps. It shows the declaration's state with its author and
instant, the note, and — when the caller may act — the forms.

- **Declare / redeclare** (`owner`, `editor`, `site_manager`, `supervisor`,
  `verifier`): the declared percentage and an optional note. The form carries
  the declared `version`, so a stale write answers `409` and the detail is
  reloaded with the specific message instead of overwriting silently.
- **Reconcile** (`owner`, `editor`, `site_manager`): verify with a verified
  percentage, or reject with a note of at least three characters. The panel is
  never shown to the author of the declaration, owners included: the author
  sees a note that verification belongs to another person.
- **Read-only states**: a declaration detached from a retired item stays
  visible and explains that it can be neither updated nor verified.
- The panel is strictly online: offline it shows that declarations need a
  connection, renders no form and makes no request. Nothing is queued.

## What this slice deliberately does not enforce

- Imported progress, effective progress, KPIs and curves are untouched. There is
  no write-back to the planning export.
- There is no separate screen and no declaration list: the only consumer of the
  four routes is the panel in the item detail.
- There is no deletion path for a declaration. A correction is a redeclaration,
  and a rejection is a new reconciliation act.
- No notification, reminder or workflow is triggered by a declaration.
- No link, crew or perimeter is inferred, cached or written by this module.
