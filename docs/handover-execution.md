# Handover execution links

Status: **implemented in the repository** (C-10, migration 081). The presence of
the migration in the repository does not attest that it has been applied in any
environment; the truth about an environment is
`select max(version) from app.schema_migrations`.

C-10 connects the scope a handover release covers to the execution records that
live in that scope — WBS nodes, tasks and deviations. It does so without turning
execution into authority: a link **declares that a transition needs a valid
release**, and the release itself is still the explicit C-08 decision read through
the C-09 effective state. Progress never records, renews, extends or replaces a
release.

## 1. What a link is and what it is not

| A link **is** | A link **is not** |
| --- | --- |
| A typed, dated declaration that one transition of one target requires the dossier's release. | A release decision, an attestation or a promotion of the dossier. |
| Bound to the current published revision whose scope contains the named area. | A second document registry or a copy of the perimeter. |
| A frozen snapshot of the area and of the target at the moment it is declared. | A live mirror of the target: renaming a record never rewrites the link. |
| Revocable with an author and a reason; the row stays in the history. | Deletable: there is no physical delete route. |

The **release perimeter** (places, assets, documents and evidence recorded in the
dossier revision) and the **WBS** (the project structure of the site) remain two
distinct concepts. A link only names the area of the revision and the execution
record it covers; it never merges the two models, and it does not derive the WBS
from the perimeter or the perimeter from the WBS.

## 2. Recorded data

| Element | Rule |
| --- | --- |
| Site and dossier | The link belongs to one site and one dossier, as the decision does. |
| Revision | The exact revision whose perimeter was read. It must be the **current published** revision at creation. |
| Area | `scope_kind` (`place`, `asset`, `document`, `evidence`) and the reference already recorded in the revision, with its recorded label and status. |
| Target | `target_kind` (`wbs`, `task`, `deviation`) and the target UUID, with the label and status read at creation. |
| Requirement | The one transition the link gates (section 3). |
| Author and instant | The account that declared the link and the server instant. |
| Revocation | `revoked_at`, the account and a non-empty reason, frozen together by a database check. |

At most one **active** link exists for the same site, dossier, area, target and
requirement (partial unique index). A revoked link stays readable and the same
prerequisite can be declared again as a new row.

## 3. Requirements: explicit, never widened

`requirement` is exactly the transition that needs the release:

- `access` — the explicit access check of the target; it is the only requirement
  a WBS node or a deviation can carry, because they have no state transition of
  their own;
- `start`, `submit`, `verify`, `reopen` — the task transition actions.

A link with `start` gates only the transition to `in_progress`; it does not gate
`submit`, `verify` or any other action. A link with `access` does not implicitly
gate every task transition. Nothing is added by convention: the declared
prerequisite is the only one checked. Blocking, rejecting and resuming are safety
actions and can never be declared as gated.

Progress is not a transition and is not a prerequisite. A high percentage does
not create a decision, does not satisfy a link and does not change the effective
state (acceptance **H11**).

## 4. The check depends on the effective state (C-09)

A dependent check recomputes the effective state of the linked dossier with
`effectiveReleaseState` at every call. There is no cache and no optimistic
assumption, and no copy of the state is stored on the link.

| Effective state | Dependent access or transition |
| --- | --- |
| `released_with_restrictions` | Allowed, inside the restrictions the decision records. |
| `released_for_defined_use` | Allowed, for the use declared in the revision. |
| `not_released` (including `expired: true`) | Refused. |
| `suspended` | Refused while the suspension is active. |
| `revoked` | Refused. |
| `unverifiable` (basis `revision_not_current`, `content_changed`, `revision_missing`, `validity_unreadable`) | Refused: the server cannot state that the dossier is released. |

Every active prerequisite must hold. Two links on the same target cannot average
two states into a permission: if one dossier is not released, the transition is
refused. A link can be declared before any decision exists: it states the
prerequisite in advance, and the transition stays refused until a valid release
is recorded. A stale link left on an older revision can only **over-restrict** — a
new decision on the current revision still governs the state, and no link can
ever release anything by itself.

The state of the dossier is necessary but not sufficient: the decision must also
cover the **area the link names**. A restricted release records its perimeter, and
an area the perimeter does not contain is not released by it, even when the
dossier as a whole is released.

A decision that records no perimeter covers the areas of **the revision the
decision released** for its declared use, and only those. The link keeps the
revision it was created on, while `createRevision` gives a later revision its own
set of references: a revision can drop an area the previous one recorded. The
check therefore looks the linked area up in `handover_revision_refs` of the
decision's revision before treating an empty perimeter as coverage. An area the
released revision no longer records is not covered — the refusal is conservative,
because a revision that dropped an area released nothing about it, and the link
cannot outlive the record it named. The same check answers the superseded-link
case: a link left on an older revision stays usable exactly while the released
revision still carries its area, and is over-restrictive otherwise.

The prerequisite therefore reports `covered` and `coverage` next to `released`,
and `released` is `true` only when the state is a release **and** the area is
covered. `coverage` names the reason: `perimeter` (the area is listed in the
recorded perimeter), `declared_use` (no perimeter is recorded and the released
revision records the area), `outside_perimeter` (the recorded perimeter does not
name it), `revision_without_area` (the released revision no longer records it) or
`no_decision`.

A task without an active link is not dependent: the transition behaves exactly as
before (acceptance **H11**).

## 5. Permissions and scoping

The link reuses the permissions and the references already present; it adds no
authorisation system.

| Action | Role | Rule |
| --- | --- | --- |
| List links, read the state of a dependent target | Handover reader roles (`owner`, `editor`, `verifier`, `viewer`) | Same perimeter as the other handover reads, and the module of each target (`wbs`, `tasks`, `deviations`) as the ordinary routes require it. |
| Create or revoke a link | Handover writer roles (`owner`, `editor`, the demo role) | A `verifier` or a `viewer` is refused with `403 FORBIDDEN`. |
| Resolve the target | The caller must be able to read it | A record of another site is `422 CROSS_SITE_REFERENCE` for a member of both sites and `404 REFERENCE_NOT_FOUND` otherwise; a member denied the target module is `403 MODULE_FORBIDDEN`. |
| Resolve the area | The reference must belong to the revision and the site | An area the revision does not carry is `422 invalid_scope`; a revision of another site is `422 CROSS_SITE_REFERENCE`. |

The module permission is the one the ordinary routes already enforce (`GET` WBS,
tasks and deviations call `requireModule`). The link is not a way around it:

- creating a link resolves the target through the target module, so a member
  denied that module is refused with `403 MODULE_FORBIDDEN`;
- the explicit access check resolves the target the same way;
- the listing returns only the snapshots of the modules the caller may read. A
  link whose target module is denied is omitted, and an explicit `target_kind`
  naming a denied module is refused instead of being silently emptied;
- a revocation returns the revoked snapshot, so it reads the target module too.

## 6. Rejections

| Condition | Result |
| --- | --- |
| Missing or unsupported field, unknown kind or requirement, a specific requirement on a WBS node or deviation, an area that is not a UUID | `400 VALIDATION_ERROR` |
| Area not recorded in the revision | `422 invalid_scope` |
| Revision not published, or no longer the current published one | `409 revision_not_current` |
| An active link already declares the same prerequisite | `409 EXECUTION_LINK_EXISTS` |
| Target of another site | `422 CROSS_SITE_REFERENCE` or `404 REFERENCE_NOT_FOUND` |
| Revoked link revoked again | `409 EXECUTION_LINK_NOT_ACTIVE` |
| Unknown link | `404 EXECUTION_LINK_NOT_FOUND` |
| Dependent access or transition without a valid release | `409 release_prerequisite_not_met` |
| Dependent access or transition whose linked area is outside the perimeter the decision records | `409 release_prerequisite_not_met` |
| Dependent access or transition whose linked area is no longer recorded in the released revision | `409 release_prerequisite_not_met` |
| Target module (`wbs`, `tasks`, `deviations`) denied to the caller, when resolving the target, in the listing, with an explicit filter or on revocation | `403 MODULE_FORBIDDEN` |
| Reader role creating or revoking a link | `403 FORBIDDEN` |

`invalid_scope` and `revision_not_current` are written in lower case as the
C-08 refusals are; `cross-site`, role and not-found codes keep the upper-case form
used by the rest of the API. `release_prerequisite_not_met` is lower case because
it belongs to the handover refusals.

## 7. API

| Method and path | Purpose |
| --- | --- |
| `GET /api/sites/:site/handover/dossiers/:dossier/execution-links` | Lists the links of the dossier, newest first. Optional `target_kind`, `target_id`, `requirement`. Only the targets whose module the caller may read are returned. |
| `POST /api/sites/:site/handover/dossiers/:dossier/execution-links` | Declares a link. |
| `POST /api/sites/:site/handover/dossiers/:dossier/execution-links/:link/revoke` | Revokes a link with a reason. |
| `GET /api/sites/:site/handover/execution-access?target_kind=…&target_id=…&requirement=…` | Explicit access check; `404`/`409` when the target is unknown or a prerequisite is not met. |

Request body of a link:

```json
{
  "revisionId": "00000000-0000-0000-0000-000000000000",
  "scopeKind": "place",
  "scopeRefId": "00000000-0000-0000-0000-000000000000",
  "targetKind": "task",
  "targetId": "00000000-0000-0000-0000-000000000000",
  "requirement": "start"
}
```

A link is returned as
`{ id, site_id, dossier_id, revision_id, scope, target, requirement, created_by_id, created_at, revoked_at, revoked_by_id, revoke_reason, active }`,
where `scope` is `{ kind, ref_id, label, status }` and `target` is
`{ kind, id, label, status }`, both frozen at creation.

The access check returns
`{ site_id, target_kind, target_id, requirement, dependent, allowed, prerequisites }`.
`dependent` is `false` when no active link exists: the absence of a link never
blocks anything. Each prerequisite reports the link, the dossier, the revision
the link names, the effective state, the basis, the expiry, `coverage` (why the
decision covers the area, or does not), `covered` (the linked area is covered by
the decision: a recorded perimeter entry, or an area the released revision
records when the decision records no perimeter) and `released` (the state is a
release **and** the area is covered).

### Task transitions

`POST /api/tasks/:id/transition` consults the links of the task for the exact
action (`start`, `submit`, `verify`, `reopen`) inside the same transaction that
applies the transition. A refusal is `409 release_prerequisite_not_met`, the task
status and the task events are unchanged, and nothing is written.

## 8. Snapshots and audit

- Linking never rewrites the revision, its references, the attestations, the
  decisions or a progress row. Existing snapshots remain exactly as recorded.
- A later rename, archive or status change of the target does not rewrite the
  link; the frozen label and status stay the ones read when the link was declared.
- Creation appends an audit event with `entity_type = 'handover_execution_link'`
  and `action = 'create'`. Revocation appends `action = 'delete'` with the
  revoked row, which carries the author and the reason.
- The audit listing (`GET /api/audit-events`) applies the module permission of
  the target, as the link listing does: a member denied `wbs`, `tasks` or
  `deviations` does not receive the events whose target belongs to the denied
  module, either with `entity_type=handover_execution_link` or without an
  `entity_type` filter. The event keeps existing and stays readable by whoever
  holds the permission.
- A refused transition is not audited: nothing happened.

## 9. Acceptance criteria H11 and H12

`tests/c10-handover-execution.test.mjs` runs on SQLite, PGlite and, through
`DB_DRIVER=pg`, on the real PostgreSQL service in CI.

- **H11** — a progress value of 100 % is left exactly as imported, records no
  release decision, leaves the effective state `not_released`, does not satisfy a
  linked task and does not allow access; a task without a link runs
  `create → start → submit → close` exactly as before, in the same site and with
  the dossier still undecided.
- **H12** — a dependent access or transition is refused for `not_released`
  (no decision), `suspended`, `revoked`, `expired` and `unverifiable`
  (`revision_not_current`), and allowed with a valid `released_for_defined_use`
  and after a restricted release; a cross-site target, a cross-site revision and
  a dossier addressed through another site are refused; a `viewer` and a
  `verifier` cannot create or revoke a link; the existing references,
  attestations and decisions are unchanged before and after linking, and a
  later rename of the target leaves the frozen link snapshot intact. The same
  file covers the positive path, the revocation (which stops blocking) and the
  refusal to link an area of a non-current revision. It also checks that a
  restricted release whose perimeter records only one of the two areas of the
  revision releases the link on that area and refuses the link on the other one
  (access and transition), and that a member denied the target module is refused
  at creation and at the explicit access check. It also verifies that the listing
  never returns the snapshot of a denied module, that an explicit `target_kind`
  naming it is refused, and that an authorised role keeps creating and reading
  the same links. It also covers the link and the decision naming different
  revisions: a later revision that drops the linked area refuses the stale link
  (access and transition) even when the new decision records no perimeter, a
  later revision that keeps the area leaves the same stale link released, and a
  link created on the new revision is released as a control.

## 10. Conservative choices and out of scope

- The requirement is one exact action. Widening `access` to every task
  transition, or `start` to the whole lifecycle, was rejected: the card requires
  blocking **only** the transitions that explicitly require a release.
- A link names the current published revision, as a decision does. A superseded
  revision keeps its history but cannot receive new links.
- An empty perimeter is read as "the areas of the revision the decision
  released", never as "every area a link ever named": the linked area is checked
  against the references of the decision's revision. The alternative — refusing
  every link whose revision is not the decision's revision — was rejected because
  it would also refuse a link whose area the new revision still records, where
  nothing has changed and the release does cover it.
- Every active prerequisite must hold; the check is not a vote.
- A revoked link is kept with its author and reason instead of being deleted,
  because it explains why a transition was blocked in the past.
- The database cannot express a foreign key to three different target tables, so
  the target is resolved and site-checked in the domain and frozen in the link;
  the same choice already applies to the dossier references.
- Out of scope: automatic release, promotion or renewal; turning progress,
  acceptance or task closure into a release; write-back to the planning system;
  and unifying the release perimeter with the WBS. The interface C-10 left out of
  scope is delivered by C-13 (section 11).

## 11. Interface (C-13)

`app/execution-links-ui.mjs` renders the execution links of one dossier as a
panel of the existing handover detail page; `app/handover-ui.mjs` loads it and
`app/api.mjs` exposes the four documented routes. The panel adds no
authorisation and no second resolver.

- **List.** One row per link with the target kind, the frozen target label and
  status, the linked area, the requirement, the link state (active or revoked),
  the declaring account and instant. A revoked row keeps its author, its reason
  and the instant, and states that it no longer binds a transition.
- **Creation.** The form offers only the targets of the modules the server let
  the caller read, groups the requirement choices by target kind (a WBS node and
  a deviation only carry `access`), names an area of the current published
  revision, and is omitted when that revision does not exist. A module the
  caller has been denied is named instead of being shown as an empty list. The
  target lists follow the pagination the API applies: the deviations are read
  page by page, and a site with more deviations than the page cap allows is
  stated as a partial list instead of passing for a complete one.
- **Revocation.** The first control opens a confirmation with the mandatory
  reason; the request is sent only on the explicit confirmation.
- **Outcome.** Every active link is asked for the outcome through
  `GET /api/sites/:site/handover/execution-access` at every read: the panel
  shows `allowed` with the coverage (`perimeter` or `declared_use`) and the
  effective state, or `refused`. The answer covers the whole target and lists
  every active prerequisite, possibly declared by other dossiers, so each row
  reads the entry that names its own `link_id`: a link covered by declared use
  never shows the perimeter of another dossier's link. The two coverage
  refusals the guard reports — the target outside the recorded perimeter and the
  linked area no longer recorded by the released revision — have their own
  sentence, because the card asks for them explicitly. An outcome the server
  could not verify is shown as unverifiable with the code it returned; nothing
  is inferred from the frozen target status, from a decision or from a
  percentage. A new decision, a suspension and a revocation are followed by a
  new read of the outcomes before the panel is painted: a release the server
  already refuses never keeps showing a satisfied prerequisite.
- **Errors.** `MODULE_FORBIDDEN`, `release_prerequisite_not_met`,
  `EXECUTION_LINK_EXISTS`, `EXECUTION_LINK_NOT_ACTIVE`,
  `EXECUTION_LINK_NOT_FOUND`, `invalid_scope` and `revision_not_current` are
  translated IT/EN; a failure leaves no stored list on screen.
- **Tests.** `tests/c13-execution-links-ui.test.mjs` covers the list, the
  creation, the revocation, the denied module, the target outside the perimeter
  (and the area lost by the revision), the per-link coverage of a target with
  prerequisites of several dossiers, the refresh after a decision, a suspension
  and a revocation, the paginated deviation selector and its page cap, the empty
  state, the loading and failure states in both languages, and the four client
  routes.
