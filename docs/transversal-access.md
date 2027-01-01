# Transversal access matrix (S3)

Status: proposed for Cleo's approval on the S3 pull request. This page
records the analysis of the API routes that expose data of a module
without a route-level `requireModule`, the decision per endpoint, and the
minimal gate changes applied as a result.

This is a characterization of the routes and of the code as it stands
after the S3 changes described in section 6. Earlier slices (S1/S2)
documented the preset and single-module-disabled behaviour in
[separability-baseline.md](separability-baseline.md).

## 1. Classification terms

- **Transversal by design** (`transversal`): the route exposes data that
  is not owned by any module (authentication, session, notices,
  jurisdictions, geocoding, import templates, site registry basics that
  belong to the always-allowed `sites`/`overview` modules).
- **Belongs to a module** (`module`): the data of the route is data of a
  named module (for example exception rules of the `tasks` module). The
  route may not have a route-level `requireModule`, but the data must not
  be reachable without the module permission.
- **Platform auth** (`platform-auth`): the route exposes authentication
  or session administration data (account sessions, credentials,
  password management). These are gated by role, not by module.

## 2. Method

Every API route in `server/http.mjs` was inspected for a route-level
`requireModule`/`requireRole` gate. Routes without a route-level module
gate were analyzed case by case:

1. the handler and its file were identified;
2. the domain functions called by the handler were inspected for
   `requireModule`/`moduleAllowed` checks;
3. each endpoint was classified as transversal, module-owned or
   platform-auth;
4. only module-owned data that was reachable without the module
   permission was given a gate.

Evidence for the "absent" routes is a repository grep: `/api/stats`,
`/api/search`, `/api/notifications` and `/api/export` do not appear in
`server/http.mjs` or anywhere else in the checkout (excluding
`node_modules`).

## 3. Endpoint matrix

In the characterization each member of a site receives the grants of
the site preset; owners keep every module. `200` means the request is
answered with the data the member may see; `403` means the request is
refused (HTTP 403: `MODULE_FORBIDDEN` for module denials, the other
codes for role/site refusals).

### 3.1 `GET /api/exceptions` (and query variants)

- Handler: `server/http.mjs:912` → `computeExceptions`
  (`server/exceptions.mjs:997`).
- Route-level gate: none.
- Role requirement: none beyond site membership (the sites are the
  caller's memberships).
- Current gating: none at the route. Each exception rule is checked
  against its source module: `evaluateSiteRule`
  (`server/exceptions.mjs:965`) returns `null` (rule omitted for that
  site) when `moduleAllowed` denies the rule module
  (`server/exceptions.mjs:968`). Rules with a visibility condition
  (`rule.allowed`) are omitted when the condition is not met.
- Data: exception items and rule metadata for the sites the caller is a
  member of; the rules of a denied module are omitted, never zero.
- Classification: module-owned (each rule belongs to a module: `quality`,
  `tasks`, `workforce_presence`, `documents`, `hse`).
- Decision: none (already conformant).
- Expected outcome: `200` for every role and preset. Under `minimal`
  only the `tasks` rules are visible; under `standard` the `tasks` and
  `hse` rules; under `full` all. Denying a module omits its rules
  without a 403.

### 3.2 `GET /api/reporting/overview`

- Handler: `server/http.mjs:932` → `reportingScopeIds`
  (`server/reporting.mjs:9`).
- Route-level gate: none.
- Role requirement: none beyond site membership.
- Current gating: `reportingScopeIds` requires the `reporting` module
  on at least one of the caller's memberships; otherwise it throws
  `403 MODULE_FORBIDDEN` (`server/reporting.mjs:17`).
- Data: reporting scope runs, project references and per-family counts
  for the scopes the member may read through the reporting module.
- Classification: module-owned (`reporting`).
- Decision: none (already conformant).
- Expected outcome: `403 MODULE_FORBIDDEN` unless the member has the
  `reporting` module on some membership (or is a global reporting owner
  with the owner role). `minimal` → 403 for all roles; `standard` and
  `full` → 200.

### 3.3 `/api/views` (list), `POST /api/views`, `PATCH /api/views/:id`, `DELETE /api/views/:id`

- Handlers: `server/http.mjs:936` (list), `:941` (create),
  `:946` (edit/delete by id) → `server/view-settings.mjs`
  (`listViews` at line 74, `createView` at line 88, `editableView` at
  line 102, `updateView` at line 113, `deleteView` at line 131).
- Route-level gate: none. The module comes from the request (`module`
  query parameter or `input.module`) or from the view row for the edit
  and delete paths.
- Role requirements: the list accepts any site member role; the
  create requires a write role; the edit/delete requires the view
  owner or a site owner.
- Current gating before S3: the site role only. `listViews` accepts any
  site member role; `createView` requires a write role
  (`owner`, `editor`, `verifier`); `editableView` allows only the view
  owner or a site owner to change the view.
- Data: view rows (`id`, `site_id`, `module`, `name`, `owner_id`,
  `shared`, `payload`) restricted to the requested site and module.
- Classification: module-owned. A view row names a module from the
  fixed set `tasks`, `deviations`, `progress`, `bookings`, `impacts`,
  `wbs`.
- Decision (S3 change): a view belongs to the module named in its
  row, so the module permission is required on every path:
  - `listViews` requires the requested `module` (`requireModule`,
    `server/view-settings.mjs:82`);
  - `createView` requires the requested `module` after the write role
    check (`server/view-settings.mjs:94`);
  - `editableView` requires the module of the view row before an edit
    or delete (`server/view-settings.mjs:108`).
- Expected outcome:

| Request | Granted module | Module denied |
| --- | --- | --- |
| `GET /api/views?site_id=…&module=tasks` | 200 for every role | 403 `MODULE_FORBIDDEN` for every role |
| `POST /api/views` with `module=tasks` | 201 for write roles (`owner`, `editor`, `verifier`); 403 `VIEW_FORBIDDEN` for `viewer` | 403 `MODULE_FORBIDDEN` for write roles; 403 `VIEW_FORBIDDEN` for `viewer` (write role check runs first) |
| `PATCH/DELETE /api/views/:id` of a view with `module=tasks` | 200/204 for the view owner or a site owner; 403 `VIEW_FORBIDDEN` for other roles | 403 `MODULE_FORBIDDEN` for any role with site membership |

Preset effect: the allowed view modules are those granted by the preset
(`tasks` under `minimal`; all six under `standard` and `full`). The
site owner is unaffected because owners keep every module.

### 3.4 `GET /api/attachments` (list), `GET /api/attachments/:id`

- Handlers: `server/http.mjs:2198` (list) → `listAttachments`
  (`server/repository.mjs:1734`); `server/http.mjs:2220` (by id) →
  `getAttachment` (`server/repository.mjs:1775`) → `attachmentRecord`
  (`server/repository.mjs:1489`).
- Route-level gate: none.
- Role requirement: none beyond site membership for the list; the
  by-id read applies the entity role rules as for the entity routes.
- Current gating: the list requires site membership
  (`requireRole`) and filters rows by the entity module: a row is
  returned only when `moduleAllowed` allows the module of its entity
  type (`server/repository.mjs:1734`, the `visible` loop). With an
  `entity_type` parameter the entity module is required
  (`requireModule`). The by-id read resolves the entity and applies
  the same per-entity checks (`task`→`tasks`, `diary`→`diary`,
  `site`→`sites`, `deviation`→`deviations`, `document_revision` and
  `correspondence`→`documents`, quality types→`quality`, `hse_event`
  and `hse_inspection`→`hse` with their read roles, `client_message`→
  `sites`).
- Data: attachment metadata (entity type, entity id, filename, mime,
  size, checksum) and the file bytes for allowed entity types.
- Classification: module-owned (each attachment belongs to an entity
  of a module).
- Decision: none (already conformant).
- Expected outcome: the list answers 200 with only the rows whose
  entity module is allowed; with `entity_type=task` it answers 403
  `MODULE_FORBIDDEN` when `tasks` is denied. The by-id read answers 200
  or 403 `MODULE_FORBIDDEN` following the entity module.
- Preset effect: rows follow the entity module of each row; under
  `minimal` only the entity types whose modules the minimal preset
  grants are visible.

### 3.5 `GET /api/audit`, `GET /api/audit-events`

- Handlers: `server/http.mjs:962` → `paginatedJson` →
  `listAuditEvents`/`countAuditEvents` (`server/audit.mjs:231`,
  `server/audit.mjs:243`) → `filters` (`server/audit.mjs:143`).
- Route-level gate: none.
- Role requirement: the caller must be a member of the site with a
  `REVIEW_ROLES` role (`owner`, `verifier`).
- Current gating: the site id is required (uuid); per
  `entity_type`: `wbs`/`wbs_place_link`→`requireModule wbs`;
  `hse*`→`requireModule hse`; workforce link types→
  `requireRole` workforce managers plus `requireModule
  workforce_names` and `registry`; `member_workforce_link`→
  `requireRole` owner; `progress_declaration`→`requireModule
  progress` plus the progress perimeter for non-privileged roles;
  document/correspondence types→`requireModule documents`; quality
  types→`requireModule quality`; `handover_execution_link` rows are
  filtered by the module of each target kind (`wbs`, `tasks`,
  `deviations`). Without `entity_type`, rows of entity types whose
  module is denied are omitted. Legacy medical certification events
  are hidden.
- Data: audit event snapshots (entity type, entity id, action, at,
  actor, changes) for the site, restricted to the entity types the
  caller may read.
- Classification: mixed (each entity type belongs to a module).
- Decision: none (already conformant).
- Expected outcome: 200 with the filtered rows for review roles
  (`owner`, `verifier`); `editor`/`viewer` get 403 (insufficient site
  role); module denials omit the entity types, they do not produce a
  403 unless `entity_type` names the entity.
- Preset effect: none on the status; the visible entity types follow
  the module grants of the preset.

### 3.6 `GET /api/member-access`, `PUT /api/member-access`

- Handlers: `server/http.mjs:953` (list) / `:956` (save) →
  `listModuleAccess` (`server/module-access.mjs:61`) and
  `saveModuleAccess` (`server/module-access.mjs`).
- Route-level gate: none, but `listModuleAccess` requires the `owner`
  role (line 66) and `saveModuleAccess` requires `owner` as well.
- Data: the member list with each member's effective module decisions
  (owner-only by design).
- Classification: platform-auth (the member/module access matrix).
- Decision: none.
- Expected outcome: `200` for the site owner (all presets); 403 for
  `editor`, `verifier`, `viewer`.

### 3.7 `POST /api/location/search`

- Handler: `server/http.mjs:1267` → `searchPlaces`
  (`server/geocode.mjs:136`).
- Route-level gate: none.
- Current gating: none. The endpoint performs no database access; it
  queries an external geocoding provider (Google/Nominatim) when one
  is configured, otherwise it answers empty. It exposes no site or
  module data.
- Classification: transversal by design (platform).
- Decision: none.

### 3.8 `/api/stats`, `/api/search`, `/api/notifications`, `/api/export`

- Not present. Evidence: these paths do not appear in
  `server/http.mjs` nor anywhere else in the repository (excluding
  `node_modules`). Closest existing capabilities:
  `/api/dashboard` and `/api/report` (operational core reports),
  `/api/location/search` (address search), `/api/notice-status`
  (notice status), site evidence export
  (`/api/sites/:id/evidence-export`), handover dossier export
  (`/api/sites/:id/handover/dossiers/:id/export`) and schedule export
  routes. None is a hidden route under another name.

### 3.9 Outcome summary

| Endpoint | Gate | Outcome when the gate is met | Outcome when the gate is denied |
| --- | --- | --- | --- |
| `GET /api/exceptions` | per rule source module | 200; the rules of the allowed modules are visible | no 403; the rules of the denied module are omitted |
| `GET /api/reporting/overview` | `reporting` module | 200 | 403 `MODULE_FORBIDDEN` |
| `/api/views…&module=t` (list) | `t` module | 200 | 403 `MODULE_FORBIDDEN` |
| `POST /api/views` with `module=t` | `t` module, write role | 201 for write roles; 403 `VIEW_FORBIDDEN` for `viewer` | 403 `MODULE_FORBIDDEN` for write roles; 403 `VIEW_FORBIDDEN` for `viewer` |
| `PATCH/DELETE /api/views/:id` of a view with `module=t` | `t` module, view owner or site owner | 200/204 for the view owner or a site owner; 403 `VIEW_FORBIDDEN` for other roles | 403 `MODULE_FORBIDDEN` for any role with site membership |
| `GET /api/attachments` | per entity module | 200 with the rows of the allowed entity modules | 200 with the other rows omitted; `entity_type=t` → 403 `MODULE_FORBIDDEN` |
| `GET /api/audit`/`/api/audit-events` | per entity type (role: review roles) | 200 with the allowed rows | entity types omitted; `entity_type=t` → 403 `MODULE_FORBIDDEN` when the module is denied |
| `GET/PUT /api/member-access` | owner role | 200 for the owner | 403 for the other roles |

## 4. Routes outside the analyzed scope

All other API routes were verified to carry their module gate in the
domain layer (evidence: the `requireModule`/`moduleAllowed` calls in
the domain files listed below). They are not in scope of this matrix.

| Route group | Gate evidence |
| --- | --- |
| `/api/tasks`, task locations, task detail | `requireModule tasks` (`server/http.mjs:2505-2508`, `server/task-locations.mjs`) |
| `/api/diaries`, diary versions | `requireModule diary` (`server/http.mjs:2571-2573`) |
| `/api/deviations` and deviation routes | `requireModule deviations` (`server/deviations.mjs`) |
| `/api/site-progress`, `/api/progress/curve`, `/api/progress/status`, `/api/progress-types`, progress declarations | `requireModule progress` (`server/site-progress.mjs`, `server/progress-curve.mjs`, `server/progress-status.mjs`, `server/progress-types.mjs`, `server/progress-declarations.mjs`) |
| `/api/time-bookings` | `requireModule bookings` and `workforce_names` (`server/time_bookings.mjs:21-22`) |
| `/api/wbs`, wbs places | `requireModule wbs` (`server/wbs.mjs`, `server/wbs-places.mjs`) |
| `/api/cost-impacts` | `requireModule impacts` (`server/cost-impacts.mjs`) |
| `/api/tools` | `requireModule tools` (`server/tools.mjs`) |
| `/api/documents`, correspondence, document revisions | `requireModule documents` (`server/documents.mjs`, `server/correspondence.mjs`) |
| `/api/quality/*` (NCR, WIR, ITP points, punch items) | `requireModule quality` (`server/quality.mjs`, `server/wir.mjs`, `server/itp.mjs`, `server/punch-list.mjs`) |
| `/api/certifications`, expiring certifications | `requireModule certifications` (`server/certifications.mjs`) |
| `/api/hse/*`, hse events, hse assets, inspection templates | `requireModule hse` (`server/hse.mjs`, `server/hse-assets.mjs`, `server/hse-templates.mjs`, `server/hse-inspections.mjs`) |
| `/api/employees`, `/api/work-days` | `workforce_names` (`server/hr.mjs:44`) |
| `/api/workforce/*` | `workforce_names` / `workforce_presence` (`server/hr.mjs`) |
| `/api/packages`, `/api/shipments`, `/api/purchase-orders` | `requireModule logistics` (`server/packages.mjs`, `server/shipments.mjs`, `server/purchase-orders.mjs`) |
| registry routes | `requireModule registry` (`server/site-registry.mjs:59`) |
| weekly commitments | module permissions of the referenced kinds (`server/weekly-commitments.mjs`) |
| dashboard and report | core scope gates (`server/dashboard.mjs:42-45`, `server/report.mjs:8`) |

## 5. Tests

The only behavior change is the saved views gate (section 3.3). The
relevant perimeter test files (run explicitly, not the full suite):

- `tests/separability-baseline.test.mjs` — the new probe
  `views (module=tasks)` in the preset and single-module-disabled
  matrices, plus two new tests: "saved views follow the module of the
  view row (S3 change)" (create, list, patch and delete with the
  `tasks` module denied for the editor, owner unaffected, viewer
  cannot create) and "saved views under the minimal preset follow
  the granted modules" (create/list with `deviations` refused,
  `tasks` allowed, foreign site 404).
- `tests/view-settings.test.mjs` — existing view CRUD, visibility and
  error-code tests (no module denial in that fixture, so they keep
  passing; they run on SQLite and PGlite).

`docs/separability-baseline.md` was updated only for these changed
behaviors, with a note (section "Saved views follow the module of the
view row (S3 change)").

## 6. Applied changes (summary)

`server/view-settings.mjs`:

- `listViews` requires the requested `module`
  (`requireModule`, 403 `MODULE_FORBIDDEN` when the member cannot use
  it);
- `createView` requires the requested `module` after the write role
  check;
- `editableView` (used by `updateView` and `deleteView`) requires the
  module of the view row.

No other route, module or permission was changed.
