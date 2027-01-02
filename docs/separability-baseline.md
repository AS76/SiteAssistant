# Separability baseline (S1)

This page records the baseline of the module separation after G1: which
endpoints and areas answer 200 or 403 for the presets (`minimal`, `standard`,
`full`) and for a single module disabled. It is a characterization of the
current behavior, not a design.

The characterization is `tests/separability-baseline.test.mjs`. The tests pin
the current expectations; later slices update them as behavior changes.

Run the suite with `node --test tests/separability-baseline.test.mjs`. It
runs on SQLite by default and on PostgreSQL when `DB_DRIVER=pg` with
`DATABASE_URL_TEST` set.

## Excluded capabilities (S5)

Since S5 the `hse` capability is **excluded from the initial scope** (G1
decision: specialised HSE, HR, medical fitness and legally valid certification
management). The mechanism (`server/module-access.mjs`):

- `excludedModules = new Set(['hse'])` — the exclusion is enforced at the
  effective-grant level, after presets and stored explicit rows:
  `moduleAllowed` returns `false` before any membership lookup, so no preset,
  no per-member decision and no owner or demo role can activate the module,
  and `requireModule` answers `403 MODULE_FORBIDDEN` on every route of the
  area (`404`/role-specific codes only where a documented precedent already
  exists, for example the audit filter, the non-existent-record lookups and
  the HSE role gate order).
- `saveModuleAccess` rejects new `member_module_access` rows for an excluded
  module (`400 ACCESS_INVALID`); existing rows and the underlying data stay in
  the database and remain inert.
- `listModuleAccess` and `ownModuleAccess` always report the excluded module
  as `false`, so the owner matrix and the session map carry the inert key.
- The presets keep listing the module, but the exclusion overrides them;
  `presetAllows` alone never grants access.
- Reversibility: removing `hse` from `excludedModules` restores the previous
  behavior with no migration. The hse domain suites exercise that re-activation
  path by lifting the exclusion for their test process
  (`tests/helpers/exclusion.mjs`); `tests/hse-exclusion.test.mjs` pins the
  shipped exclusion.

Transversal surfaces that follow the module gate automatically:
`/api/hse*` and `/api/hse-events*` routes, audit entities of the inspection
flow (`hse_inspection_template`, `inspection_finding`; `hse_event` audit
entries keep the documented filtered-list precedent), the
`hse_certification_expired` exceptions rule, `hse_event`/`hse_inspection`
attachments, the `hse_inspections` people reconciliation, and the exceptions
aggregator per-rule module check. The assistant exposes no hse family
(`server/assistant.mjs` `FAMILIES`). The interface offers no navigation entry
(`app/domain.mjs` `NAV_HUBS`), and a deep link to the view shows the explicit
out-of-scope notice with no data request (`app/app.mjs`, `renderCore`).


## Method

Each characterization uses a synthetic site with a synthetic task and a
synthetic attachment bound to that task. The requesting member is an `editor`
of the site, so the effective grants come from the site preset plus explicit
decisions. A probe is blocked (HTTP 403, code `MODULE_FORBIDDEN`) exactly when
one of its gate modules is not granted to that member.

Probe list and gate modules:

| Probe | HTTP request | Gate modules | Source |
| --- | --- | --- | --- |
| `dashboard` | `GET /api/dashboard?site_id=…` | `overview`, `deviations`, `progress`, `bookings`, `wbs` | `server/dashboard.mjs:42-45` |
| `report` | `GET /api/report?site_id=…` | `overview`, `deviations`, `progress`, `bookings`, `wbs` | `server/report.mjs:8` |
| `reporting/overview` | `GET /api/reporting/overview` | `reporting` (scope gate) | `server/http.mjs:932`, `server/reporting.mjs:15-17` |
| `exceptions (site)` | `GET /api/exceptions?site_id=…` | none | `server/http.mjs:912` |
| `tasks` | `GET /api/tasks?site_id=…` | `tasks` | `server/http.mjs:2505-2508` |
| `diary` | `GET /api/diary?site_id=…` | `diary` | `server/http.mjs:2568-2573` |
| `deviations` | `GET /api/deviations?site_id=…` | `deviations` | `server/deviations.mjs:126` |
| `progress` | `GET /api/site-progress?site_id=…` | `progress` | `server/http.mjs:1937-1941` |
| `bookings` | `GET /api/time-bookings?site_id=…` | `bookings`, `workforce_names` | `server/time_bookings.mjs:21-22` |
| `wbs` | `GET /api/wbs?site_id=…` | `wbs` | `server/http.mjs:1373-1377` |
| `impacts` | `GET /api/cost-impacts?site_id=…` | `impacts` | `server/http.mjs:2110-2116` |
| `tools` | `GET /api/tools?site_id=…` | `tools` | `server/tools.mjs:62` |
| `documents` | `GET /api/documents?site_id=…` | none for Core consultation (S4-I2: emitted documents only, consultation payload); `documents` for Document Control writes and correspondence | `server/documents.mjs` (`listDocuments`) |
| `attachments (site)` | `GET /api/attachments?site_id=…` | none at the route; rows are filtered per entity module | `server/http.mjs:2194-2203`, `server/repository.mjs:1734`, `server/repository.mjs:1309` |
| `attachments (task)` | `GET /api/attachments?site_id=…&entity_type=task` | `tasks` | `server/http.mjs:2194-2203`, `server/repository.mjs:1309` |
| `views (module=tasks)` | `GET /api/views?site_id=…&module=tasks` | `tasks` | `server/http.mjs:936`, `server/view-settings.mjs:listViews` |

## Preset matrix

Status: `200` = the probe answers successfully, `403` = the member lacks a
gate module and the route answers `403 MODULE_FORBIDDEN`.

| Probe | `minimal` | `standard` | `full` |
| --- | --- | --- | --- |
| `dashboard` | 403 | 200 | 200 |
| `report` | 403 | 200 | 200 |
| `reporting/overview` | 403 | 200 | 200 |
| `exceptions (site)` | 200 | 200 | 200 |
| `tasks` | 200 | 200 | 200 |
| `diary` | 200 | 200 | 200 |
| `deviations` | 403 | 200 | 200 |
| `progress` | 403 | 200 | 200 |
| `bookings` | 403 | 403 | 200 |
| `wbs` | 403 | 200 | 200 |
| `impacts` | 403 | 200 | 200 |
| `tools` | 403 | 200 | 200 |
| `documents` | 200 | 200 | 200 |
| `attachments (site)` | 200 | 200 | 200 |
| `attachments (task)` | 200 | 200 | 200 |
| `views (module=tasks)` | 200 | 200 | 200 |

Preset contents (from `server/module-access.mjs:24-31`): `minimal` grants
`overview`, `sites`, `tasks`, `diary`; `standard` grants every module except
the strict ones (`logistics`, `workforce_names`, `workforce_presence`,
`documents`, `quality`); `full` grants every module.

## Single module disabled

Base configuration: `full` preset with one module denied for the `editor`
member. `overview` and `sites` cannot be denied (always allowed). The probes
that answer 403 are exactly those whose gate list contains the denied module:

| Denied module | Probes answering 403 |
| --- | --- |
| `tasks` | `tasks`, `attachments (task)`, `views (module=tasks)` |
| `deviations` | `deviations`, `dashboard`, `report` |
| `diary` | `diary` |
| `progress` | `progress`, `dashboard`, `report` |
| `bookings` | `bookings`, `dashboard`, `report` |
| `wbs` | `wbs`, `dashboard`, `report` |
| `impacts` | `impacts` |
| `tools` | `tools` |
| `reporting` | `reporting/overview` |
| `workforce_names` | `bookings` |
| `certifications`, `logistics`, `workforce_presence`, `registry`, `assets_write`, `quality`, `documents` (Core consultation list; its writes and correspondence are pinned in `tests/documents.test.mjs`) | none |

Since S5 the `hse` module is not part of this matrix at all: it is excluded
from the initial scope and denied for every role (`tests/hse-exclusion.test.mjs`).

## Minimal cases

Under the `minimal` preset, with a site-scoped editor:

| Request | Result |
| --- | --- |
| `GET /api/dashboard?site_id=…` | 403, `MODULE_FORBIDDEN` (`server/dashboard.mjs:42`) |
| `GET /api/report?site_id=…` | 403, `MODULE_FORBIDDEN` (`server/report.mjs:8`) |
| `GET /api/reporting/overview` | 403, `MODULE_FORBIDDEN` (route has no `requireModule`, but the reporting scope needs the `reporting` module: `server/reporting.mjs:15-17`) |
| `GET /api/exceptions?site_id=…` | 200 (no module gate: `server/http.mjs:912`) |
| `GET /api/views?site_id=…&module=tasks` | 200 (`tasks` is granted by the minimal preset) |
| `GET /api/views?site_id=…&module=deviations` | 403, `MODULE_FORBIDDEN` (`deviations` is not granted by the minimal preset) |

## Saved views follow the module of the view row (S3 change)

A view row names the module it belongs to (`tasks`, `deviations`, `progress`,
`bookings`, `impacts`, `wbs`), so the view routes require that module:

- `GET /api/views?site_id=…&module=…` — the list requires the `module`
  (`requireModule`): a member without the module gets `403 MODULE_FORBIDDEN`.
- `POST /api/views` with `module: …` — the create requires the `module`
  (`requireModule`) after the write role check.
- `PATCH /api/views/:id` and `DELETE /api/views/:id` — the edit and delete go
  through `editableView`, which requires the module of the view row.

The site owner is unaffected: owners keep every module.

## Documents consultation vs Document Control (S4-I2)

Functional separation on the single strict `documents` module (no table split):

- Core consultation (no module): `GET /api/documents` and `GET /api/documents/:id`
  answer site members with the emitted documentation only — active documents
  with a current issued revision, consultation payload (current issued
  revision and its file metadata; no drafts, superseded revisions, notes,
  actor ids or withdrawn acts). `GET /api/documents/revisions/:id/attachment`
  downloads that current issued revision's file (the generic
  `GET /api/attachments/:id` read follows the same rule). A draft-only or
  withdrawn document answers `404` as if missing; a non-member keeps the
  site `404`.
- Document Control (module `documents` required, unchanged): `POST /api/documents`,
  `POST /api/documents/:id/revisions`, revision file upload, issue and
  withdraw, and every `/api/correspondence*` route — `403 MODULE_FORBIDDEN`
  without the grant.
- Handover dossier revision routes are the documented exception outside the
  gate and are unchanged (role gate only).

The `documents` view is navigable in Core; its control actions are hidden
without the grant, and correspondence stays behind the actual grant.

## Attachments follow the parent module

The baseline data has one task and one attachment bound to the task. The
attachment entity type `task` maps to the module `tasks`
(`server/repository.mjs:1309`).

- With `tasks` granted: `GET /api/attachments?site_id=…` answers 200 and
  contains the task attachment; `GET /api/attachments?site_id=…&entity_type=task`
  answers 200 and contains it.
- With `tasks` denied: `GET /api/attachments?site_id=…` answers 200 but the
  task attachment is filtered out (the row is only visible when the entity
  module is allowed); `GET /api/attachments?site_id=…&entity_type=task`
  answers 403, because the entity filter requires the `tasks` module.

## Assistant

With the assistant enabled on the minimal site, the model can request
`count_records`:

- `family: tasks` (allowed by the minimal preset) → the tool result is
  `{"family":"tasks","total":1}` (the baseline task count).
- `family: deviations` (denied by the minimal preset) → the tool result is
  `{"error":"MODULE_FORBIDDEN","message":"Module is not available."}`.

The tool resolves the module from the family (`server/assistant.mjs:756-758`),
so a denied family never returns data.

## Navigation and session module map

The session module map of the `editor` of a minimal site contains only
`overview`, `sites`, `tasks`, `diary` as true. `navHubs` filters the
navigation with that map (`app/domain.mjs:493-520`):

| Hub | Visible items |
| --- | --- |
| `regia` | `today`, `overview`, `lookahead` |
| `execution` | `tasks`, `diary` |
| `assurance` | `handover`, `areas` |
| `logistics` | `places`, `assets` |
| `governance` | `documents`, `client_messages` |

Deep-link and role behavior is not duplicated here: it is covered by
`tests/module-access.test.mjs` and `tests/desktop-navigation.test.mjs`.

## Constraints found (file:line)

- `server/module-access.mjs:10-11` — `overview` and `sites` are always
  allowed; `logistics`, `workforce_names`, `workforce_presence`, `documents`
  and `quality` are strict (explicit grant required).
- `server/module-access.mjs` — since S5, `excludedModules` denies `hse` at the
  effective-grant level for every role (see "Excluded capabilities (S5)"
  above).
- `server/module-access.mjs:24-31` — preset definitions and
  `presetAllows`.
- `server/module-access.mjs:55-60` — `requireModule` throws 403
  `MODULE_FORBIDDEN` when the module is not allowed.
- `server/dashboard.mjs:42-45` — the dashboard requires `overview`,
  `deviations`, `progress`, `bookings`, `wbs`; the optional `impacts` module
  only gates the claims figures (`claims: null` when it is not granted).
- `server/report.mjs:8` — the report requires `overview`, `deviations`,
  `progress`, `bookings`, `wbs`.
- `server/http.mjs:912` — the `/api/exceptions` route has no `requireModule`.
- `server/view-settings.mjs:listViews` — the list requires the requested
  `module` (`requireModule`); `server/view-settings.mjs:createView` and
  `server/view-settings.mjs:editableView` apply the same module requirement
  to the module of the view row.
- `server/http.mjs:932` — the `/api/reporting/overview` route has no
  `requireModule`; the reporting scope needs the `reporting` module
  (`server/reporting.mjs:15-17`).
- `server/time_bookings.mjs:21-22` — the bookings list requires `bookings`
  and `workforce_names`.
- `server/repository.mjs:1309` — attachment entity types map to modules.
- `server/repository.mjs:1734` — `listAttachments` filters rows by the entity
  module.
- `server/assistant.mjs:756-758` — a tool resolves its module from the family
  and requires it.
- `app/domain.mjs:493-520` — navigation filtering by the effective module map.

## Gaps

- The attachment file download (`GET /api/attachments/{id}`) is not exercised
  here: no storage backend is configured in these tests.
- The unscoped `GET /api/exceptions` (without `site_id`) is not part of the
  probe matrix; the scoped variant is characterized.
- A module that no probe gates (for example `certifications`) has no visible
  effect in this matrix; its endpoints are covered by their own suites.
