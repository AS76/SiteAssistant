# S4 — Capability separation design note

Status: design note (English). Scope: documentation only. This slice does not change code, schema, tests or workflow.

**S5 update (enforcement):** the exclusion of the G1 out-of-scope capabilities is now effective at the grant level: `excludedModules` in `server/module-access.mjs` denies `hse` to every preset, grant and role, and the interface carries no navigation entry. The real mechanism, the affected transversal surfaces and the reversibility path are recorded in `docs/separability-baseline.md` ("Excluded capabilities (S5)"). Certifications (non-medical) and the operational workforce modules stay admitted, per G1.

Sources: G1 decision record (1/1/2027) and CONSOLIDATION-PLAN.md §S4 (internal planning documents, not part of this repository).

Method and evidence rules:

- Every claim is cited as `path:line`. A citation is verified only if the line exists in the current checkout.
- Where a statement could not be verified, the note says so instead of asserting it.
- The "current state" is the code as of this checkout (branch `docs/s4-capability-separation`, based on `origin/main`).

## 1. Definitions

- **Capability**: a product capability named by G1 (for example "Tasks") or derived from the routes that carry it.
- **Module**: a grant key in `MODULES` (`server/module-access.mjs:5-9`).
- **Strict module**: a module in `strictModules` (`server/module-access.mjs:11`). Strict modules are excluded from the `standard` preset and from `minimal`, so under those presets they default to denied. This is not an explicit-grant-only boundary: the `full` preset grants them to any member without an explicit row, and `owner`/`demo_user` bypass module checks for every module (`allModules`, `server/module-access.mjs:15`, `48`).
- **Preset**: the default grant set for members that have no explicit `member_module_access` decision (`server/module-access.mjs:24-34`).
- **Role**: a site membership role: `owner`, `editor`, `verifier`, `viewer`, plus the simulated `demo_user` (`server/repository.mjs:97-107`).

Role sets (`server/repository.mjs`):

- `EDIT_ROLES = ['owner', 'editor', DEMO_ROLE]` (`server/repository.mjs:102`)
- `REVIEW_ROLES = ['owner', 'verifier', DEMO_ROLE]` (`server/repository.mjs:105`)
- `WRITE_ROLES = [...EDIT_ROLES, 'verifier']` (`server/repository.mjs:106`)
- `ROLES = [...WRITE_ROLES, 'viewer']` (`server/repository.mjs:107`)
- `requireRole` with no role list allows any of `ROLES`; with `EDIT_ROLES`/`WRITE_ROLES`/`REVIEW_ROLES`/`DELETE_ROLES` restricts to those sets (`server/repository.mjs:210-229`).

## 2. Current state: modules, presets, roles

`MODULES` (`server/module-access.mjs:5-9`):

```text
overview, tasks, deviations, diary, progress, bookings, wbs, impacts,
tools, certifications, hse, sites, logistics, reporting, workforce_names,
workforce_presence, registry, assets_write, documents, quality
```

- `alwaysAllowed = {'sites', 'overview'}` (`server/module-access.mjs:10`): those two modules are always granted to any member with site membership.
- `strictModules = {'logistics', 'workforce_names', 'workforce_presence', 'documents', 'quality'}` (`server/module-access.mjs:11`).
- Presets (`server/module-access.mjs:24-28`):

```text
minimal    = ['overview', 'sites', 'tasks', 'diary']
standard   = MODULES minus strictModules
full       = MODULES
```

- `DEFAULT_MODULE_PRESET = 'minimal'` (`server/module-access.mjs:30`); unknown presets fall back to `minimal` (`server/module-access.mjs:32-34`).
- `requireModule` throws `403 MODULE_FORBIDDEN` when the module is not granted (`server/module-access.mjs:55-58`).

Consequences that drive the matrix:

- `minimal` grants only Overview, Sites, Tasks, Diary.
- `standard` grants every module except the strict ones (so `documents`, `quality`, `logistics`, `workforce_names`, `workforce_presence` are not granted, but `registry`, `impacts`, `tools`, `certifications`, `hse` are).
- `full` grants every module, strict ones included, to members with no explicit `member_module_access` row (`rowGranted` falls back to `presetAllows`, `server/module-access.mjs:37-39`). `owner` and `demo_user` bypass module checks entirely (`allModules`, `server/module-access.mjs:15`, `48`).
- With `minimal` or `standard`, strict modules are denied by the preset default; non-strict modules follow the preset default (granted in `standard`, denied in `minimal`). Modules can be overridden per member via `/api/member-access` (`server/module-access.mjs:107-131`), except that a deny is refused for always-allowed modules (`sites`, `overview`) and for members whose role already bypasses module checks (`allModules`: owner, `demo_user`) (`server/module-access.mjs:124`).

Transversal route inventory (gate today, source):

| Endpoint | Handler | Gate today | Source |
| --- | --- | --- | --- |
| `GET /api/exceptions?site_id=…` | `computeExceptions` | none at the route | `server/http.mjs:912`, `docs/separability-baseline.md:30` |
| `GET /api/reporting/overview` | `reportingOverview` (scope via `reportingScopeIds`) | none inline; scope gate is the `reporting` module (`moduleAllowed`) | `server/http.mjs:932`, `server/reporting.mjs:15-17`, `docs/separability-baseline.md:29` |
| `GET /api/dashboard?site_id=…` | `dashboard` | `requireModule` of `overview, deviations, progress, bookings, wbs` | `server/http.mjs:1255`, `server/dashboard.mjs:42-45`, `docs/separability-baseline.md:27` |
| `GET /api/report?site_id=…` | `report` | `requireModule` of the same five modules | `server/http.mjs:1258`, `server/report.mjs:8`, `docs/separability-baseline.md:28` |
| `GET /api/tasks?site_id=…` | `listTasks` | `requireRole` (default) + `requireModule 'tasks'` | `server/http.mjs:2502-2508`, `docs/separability-baseline.md:31` |
| `GET /api/diary?site_id=…` | `listDiary` | `requireRole` (default) + `requireModule 'diary'` | `server/http.mjs:2568-2573`, `docs/separability-baseline.md:32` |
| `GET /api/wbs?site_id=…` | `listWbs` | `requireModule 'wbs'` | `server/http.mjs:1373-1377`, `docs/separability-baseline.md:36` |
| `GET /api/site-progress?site_id=…` | `listSiteProgress` | `requireModule 'progress'` | `server/http.mjs:1937-1941`, `docs/separability-baseline.md:34` |
| `GET /api/time-bookings?site_id=…` | `listTimeBookings` | `requireModule 'bookings'` + `requireModule 'workforce_names'` | `server/time_bookings.mjs:21-22`, `docs/separability-baseline.md:35` |
| `GET /api/cost-impacts?site_id=…` | `listCostImpacts` | `requireModule 'impacts'` | `server/http.mjs:2110-2116`, `docs/separability-baseline.md:37` |
| `GET /api/tools?site_id=…` | `listTools` | `requireModule 'tools'` | `server/tools.mjs:62`, `docs/separability-baseline.md:38` |
| `GET /api/documents?site_id=…` | `listDocuments` | `requireModule 'documents'` | `server/documents.mjs:281`, `docs/separability-baseline.md:39` |
| `GET /api/attachments?site_id=…` | `listAttachments` | none at the route; rows filtered per entity module | `server/http.mjs:2194-2203`, `server/repository.mjs:1309`, `docs/separability-baseline.md:40-41` |
| `GET /api/views?site_id=…&module=tasks` | `listViews` | `requireModule` of the view's module | `server/view-settings.mjs:82`, `docs/separability-baseline.md:42` |

## 3. Capability matrix

Legend for the preset columns: each row shows `minimal / standard / full / core (proposed)`. An outcome is `200`, `403`, or `—`.

Legend for role outcomes: "read: any site role" means the route passes the default `requireRole` set (`ROLES`); "writes: editor/owner" means `EDIT_ROLES`/`WRITE_ROLES`; verification/acceptance rows carry the dedicated rules (designated verifier or owner).

| Capability | Current routes / handlers | Gate today | Proposed owning module | Role outcomes | Presets (min / std / full / core (proposed)) | Current state vs proposed state |
| --- | --- | --- | --- | --- | --- | --- |
| Overview | Shell view only; no dedicated REST route (the Overview is aggregated in `/api/dashboard`) | none (module `overview` is always allowed) | `overview` (Core) | read: any site role | 200 / 200 / 200 / 200 | Unchanged; Core |
| Sites | `GET /api/sites`, `POST /api/sites` (`server/http.mjs:2233-2234`) | none at the route (module `sites` is always allowed) | `sites` (Core) | read: any site role | 200 / 200 / 200 / 200 | Unchanged; Core |
| WBS | `/api/wbs` GET/POST, `/api/wbs/import`, `/api/wbs/:id` GET/PATCH | `requireModule 'wbs'` | `wbs` (Core) | read: any site role; writes: editor/owner | 403 / 200 / 200 / 200 | Unchanged; Core |
| Tasks (incl. internal verification and acceptance) | `/api/tasks` GET/POST, `/api/tasks/:id` GET/PATCH, `/api/tasks/:id/acceptance` PATCH, `/api/tasks/:id/transition` POST | `requireModule 'tasks'`; transitions need `requireRole WRITE_ROLES` then `requireModule 'tasks'`; acceptance needs `requireRole REVIEW_ROLES` then `requireModule 'tasks'` | `tasks` (Core) | read: any site role; task transitions/acceptance follow the designated-verifier/owner rules | 200 / 200 / 200 / 200 | Unchanged; Core (internal verification and acceptance remain in `tasks`) |
| Progress | `/api/site-progress` (GET/POST/import/status), `/api/progress/curve`, progress types | `requireModule 'progress'` | `progress` (Core) | read: any site role; writes: editor/owner | 403 / 200 / 200 / 200 | Unchanged; Core |
| Site Diary | `/api/diary` GET/POST, `/api/diary/:id` | `requireModule 'diary'` | `diary` (Core) | read: any site role; writes: editor/owner | 200 / 200 / 200 / 200 | Unchanged; Core |
| Places | `/api/places` GET/POST, `/api/places/:id` | role gate only; `requireModule 'wbs'` only when a `wbs_id` filter is supplied | none (Core; Places has no module of its own) | read: any site role; writes: owner and `demo_user` only (`placeWriteRoles`, `server/places.mjs:8`, `server/places.mjs:134`, `151`); editors get `403` | 200 / 200 / 200 / 200 | Unchanged; Core (editors cannot modify places in any preset) |
| Assets | `/api/assets` GET/POST, `/api/assets/:id` | reads: site membership only (`listAssets`: `requireRole` with no `requireModule`, `server/assets.mjs:111-114`; `getAsset`: membership scope `assetReadScope`, `server/assets.mjs:137-139`, `177-184`); writes: `requireModule 'assets_write'` (`server/assets.mjs:253`, `269`, `277`) | `assets_write` (Core, writes only) | read: any site role; writes: editor/owner | reads 200 / 200 / 200 / 200; writes 403 / 200 / 200 / 200 | Unchanged; Core (read access is not gated by `assets_write`) |
| Bookings (operational registration/allocation) | `/api/time-bookings` GET/POST | `requireBookingAccess` on reads and writes: `requireModule 'bookings'` + `requireModule 'workforce_names'` (`server/time_bookings.mjs:20-23`, `32`, `61`, `81`) | `bookings` (+`workforce_names` for reads and writes) (Core) | read: any site role; writes: editor/owner | 403 / 403 / 200 / 403 (core blocked while `workforce_names` is excluded; becomes 200 if `workforce_names` joins `core`) | Unchanged; Core only if `workforce_names` is included (only booking registration/allocation) |
| Deviations | `/api/deviations` GET/POST, `/api/deviations/import` | `requireModule 'deviations'` | `deviations` (Core) | read: any site role; writes: editor/owner | 403 / 200 / 200 / 200 | Unchanged; Core (independent from the economic valuation) |
| Reporting, single-site (operational report of the site) | `/api/dashboard`, `/api/report` | `requireModule` of `overview, deviations, progress, bookings, wbs` | none (Core; the report of the single site) | read: any site role (subject to the module list) | 403 / 200 / 200 / 200 | Unchanged; Core |
| Reporting, multi-site/advanced | `/api/reporting/overview` | scope gate: the `reporting` module via `moduleAllowed` in `reportingScopeIds` | `reporting` (advanced) | read: any site role with the `reporting` module | 403 / 200 / 200 / 403 | Unchanged; advanced (`reporting` module) |
| Documents, essential consultation (Core) | `GET /api/documents`, `GET /api/documents/:id` | `requireModule 'documents'` (strict) | `documents` (Core, proposed) | read: any site role (subject to the module) | 403 / 403 / 200 / 200 | Unchanged; Core (proposal: essential consultation in Core) |
| Documents, Document Control advanced | correspondence routes (`/api/correspondence*`), revision routes (`POST /api/documents/:id/revisions`, `POST /api/documents/revisions/:id/attachment`, `POST /api/documents/revisions/:id/issue`, `POST /api/documents/:id/withdraw`), handover dossier revision routes (`createRevision`, `updateDraftRevision`, `addRevisionRef`, `removeRevisionRef`, `publishRevision`, `supersedeRevision`) | `requireModule 'documents'` (strict) + write roles for mutations; handover dossier revision routes: role gate only via `lockSite` (editor/owner), no module check (`server/handover-dossiers.mjs:274`, `320`, `353`, `387`, `409`, `447`) | `documents` (advanced, proposed) | read: any site role (subject to the module); writes: editor/owner; handover dossier revisions: editor/owner regardless of module | documents-gated routes: 403 / 403 / 200 / 403; handover dossier revisions: editor/owner allowed in every preset today | Unchanged; advanced (proposal: Document Control advanced; adopting it requires adding the module gate to the handover dossier routes) |
| Quality advanced (ITP/WIR/NCR/punch) | `/api/quality/ncrs*`, `/api/quality/wirs*`, `/api/quality/itp-points*`, `/api/quality/punch-items*` | `requireModule 'quality'` (strict); verify-type events need the verification capability | `quality` (advanced, proposed) | read: any site role (subject to the module); writes: editor/owner; verify events: verification capability | 403 / 403 / 200 / 403 | Unchanged; advanced (proposal: Quality advanced) |
| Registry (anagrafiche) | site registry collections via `registryPath`, deviation registry search/history, tools↔company reconciliation, task assignment registry, workforce registry, HSE inspection attribution | `requireModule 'registry'` (plus the related module in the reconciliation paths) | `registry` (Core candidate, minimal subset only) | read: any site role with the `registry` module; writes: managers (owner/editor) | 403 / 200 / 200 / 200 | Unchanged; Core candidate (proposal: minimal Registry subset in Core) |
| Exceptions (aggregator) | `GET /api/exceptions` → `computeExceptions` | none at the route; each rule is visible only if its module is granted (`moduleAllowed(rule.module)`) | none (aggregator) | read: any site role (subject to the per-rule module) | 200 / 200 / 200 / 200 | Unchanged; Core view, limited to enabled/authorised capabilities |
| Views (view_settings) | `/api/views` GET/POST, `/api/views/:id` PATCH/DELETE | `requireModule` of the view's module only (`server/view-settings.mjs:82`), not the underlying entity modules | the view's module | read: any site role (subject to the module); create: `WRITE_ROLES` plus the view's module (`server/view-settings.mjs:93-94`); update/delete: view owner or site owner plus the view's module (`server/view-settings.mjs:102-109`) | tasks 200/200/200/200; deviations, progress, wbs 403/200/200/200; bookings 403/200/200/200 (`standard` grants `bookings`, though `/api/time-bookings` still needs `workforce_names`); impacts 403/200/200/403 | Unchanged |


## 4. Documents

G1 (`G1-DECISION-RECORD.md`): "essential document consultation" is in the Core; correspondence, revisions, approvals, distribution are Document Control advanced. Today there is a single strict module `documents` (`server/module-access.mjs:11`), so the split must be functional (routes/UI/vista), not a table split.

Current routes (the document and correspondence routes are under the `documents` strict module; the handover dossier revision routes listed last are the exception today):

- `GET /api/documents` → `listDocuments` (`server/http.mjs:1766-1769`; gate `requireModule 'documents'` at `server/documents.mjs:281`).
- `POST /api/documents` → `createDocument` (`server/http.mjs:1771-1772`; gates `requireRole WRITE_ROLES` at `server/documents.mjs:253` and `requireModule 'documents'` at `server/documents.mjs:254`).
- `GET /api/documents/:id` → `getDocument` (`server/http.mjs:1774-1776`; gate at `server/documents.mjs:292`).
- `POST /api/documents/:id/revisions` → `addRevision` (`server/http.mjs:1758-1760`; gates at `server/documents.mjs:312-313`).
- `POST /api/documents/revisions/:id/attachment` → `attachRevisionFile` (`server/http.mjs:1740-1745`; gates at `server/documents.mjs:437-438`).
- `GET /api/documents/revisions/:id/attachment` → `getRevisionAttachment` (`server/http.mjs:1748-1749`; gate at `server/documents.mjs:458`).
- `POST /api/documents/revisions/:id/issue` → `issueRevision` (`server/http.mjs:1754-1756`; gates at `server/documents.mjs:356-357`).
- `POST /api/documents/:id/withdraw` → `withdrawDocument` (`server/http.mjs:1762-1764`; gates at `server/documents.mjs:409-410`).
- Correspondence: `GET /api/correspondence`, `POST /api/correspondence`, `GET|PATCH /api/correspondence/:id`, `POST /api/correspondence/:id/events`, `POST /api/correspondence/:id/transmittal-items`, `POST /api/correspondence/:id/attachment`, `GET|DELETE /api/correspondence/:id/attachments/:id` (`server/http.mjs:1526-1575`). All gated by `requireModule 'documents'` (at `server/correspondence.mjs:477`, `server/correspondence.mjs:524`, `server/correspondence.mjs:560`, `server/correspondence.mjs:582`, `server/correspondence.mjs:628`, `server/correspondence.mjs:747`, `server/correspondence.mjs:787`, `server/correspondence.mjs:806`, `server/correspondence.mjs:821`).
- Handover dossier revision routes: `POST .../dossiers/:id/revisions` (`createRevision`), `PATCH .../revisions/:id` (`updateDraftRevision`), `POST .../revisions/:id/refs`, `DELETE .../refs/:id`, `POST .../revisions/:id/(publish|supersede)` (`server/http.mjs:2307-2329`, `server/http.mjs:2408-2417`). These routes are not gated by `requireModule 'documents'` today: they authorize through `lockSite` (editor/owner) only (`server/handover-dossiers.mjs:274`, `320`, `353`, `387`, `409`, `447`).

UI: the client calls these endpoints from `app/api.mjs:737-784`; the shell offers the `documents` and `correspondence` views, gated on the `documents` module visibility (`app/navigation.mjs:12`, `app/navigation.mjs:34`, `app/app.mjs:3161`, `app/app.mjs:3182`).

Proposed separation (functional, no table split): the read/list routes of documents and their revisions/attachments are proposed to stay in the Core profile (essential consultation), while create/update/withdraw, revision draft/issue, revision file upload, correspondence and dossier revision mutations are proposed to belong to the advanced (Document Control advanced) profile. Handover dossier revision mutations already bypass the `documents` module and are open to any editor/owner; moving them behind the advanced boundary requires a new module gate on those handlers. The exact route subset is an open question (see section 10).

## 5. Quality

G1: "internal verification and acceptance of activities" stays in `tasks`; ITP/WIR/NCR/punch are Quality advanced.

Task verification/acceptance (in `tasks`, unchanged):

- Task transitions: `transitionTask` requires `requireRole WRITE_ROLES` then `requireModule 'tasks'` (`server/repository.mjs:984-985`); `verify`/`reject`/`reopen` are restricted to the designated verifier or a site owner; `verify` (closure) requires a task attachment or a waiver reason of at least 15 characters (`server/repository.mjs:995-1041`).
- Formal acceptance: `acceptTask` requires `requireRole REVIEW_ROLES` then `requireModule 'tasks'` (`server/repository.mjs:1085-1086`), and only the designated verifier or an owner; it requires a task attachment and a date (`server/repository.mjs:1081-1130`).
- Routes: `/api/tasks/:id/transition` (POST) and `/api/tasks/:id/acceptance` (PATCH) (`server/http.mjs:2560-2566`).

Quality advanced routes (all under the strict `quality` module):

- NCR: `GET /api/quality/ncrs`, `POST /api/quality/ncrs`, `GET|PATCH /api/quality/ncrs/:id`, plus attachment/event/response sub-routes (`server/http.mjs:1580-1628`).
- WIR: `GET /api/quality/wirs`, `POST /api/quality/wirs`, `GET /api/quality/wirs/:id`, plus attachment/event sub-routes (`server/http.mjs:1633-1671`).
- ITP points: `GET /api/quality/itp-points`, `POST /api/quality/itp-points`, `GET|PATCH /api/quality/itp-points/:id`, plus event sub-routes (`server/http.mjs:1674-1701`).
- Punch items: `GET /api/quality/punch-items`, `POST /api/quality/punch-items`, `GET|PATCH /api/quality/punch-items/:id`, plus event sub-routes (`server/http.mjs:1704-1736`).

- Gates: every quality function requires `requireModule 'quality'` (for example `server/quality.mjs:385`, `server/quality.mjs:409`, `server/quality.mjs:418`, `server/quality.mjs:450`, `server/quality.mjs:533`, `server/quality.mjs:703`, `server/quality.mjs:722`, `server/quality.mjs:737`; `server/itp.mjs:280`, `server/itp.mjs:301`, `server/itp.mjs:310`, `server/itp.mjs:340`, `server/itp.mjs:398`; `server/wir.mjs:368`, `server/wir.mjs:386`, `server/wir.mjs:425`, `server/wir.mjs:501`, `server/wir.mjs:520`, `server/wir.mjs:535`; `server/punch-list.mjs:281`, `server/punch-list.mjs:311`, `server/punch-list.mjs:320`, `server/punch-list.mjs:351`, `server/punch-list.mjs:583`, `server/punch-list.mjs:595`). Mutations need write roles (`server/quality.mjs:339`, `server/quality.mjs:449`; `server/itp.mjs:247`, `server/itp.mjs:339`; `server/wir.mjs:319`, `server/wir.mjs:500`; `server/punch-list.mjs:243`, `server/punch-list.mjs:350`). Verify-type events need the verification capability: `requireVerification` in `server/quality.mjs:217`, `server/itp.mjs:153`, `server/wir.mjs:228`, `server/punch-list.mjs:162` (implementations at `server/quality.mjs:208`, `server/itp.mjs:145`, `server/wir.mjs:219`, `server/punch-list.mjs:154`).

Cross-links: WIR ↔ ITP point (`server/wir.mjs:191`) and WIR ↔ NCR (`server/wir.mjs:207`); ITP hold release requires the linked WIR to be passed/closed (`server/itp.mjs:437`); NCR `issuedRevision` (`server/quality.mjs:181`).

The exceptions aggregator also reads the quality registers (NCR at `server/exceptions.mjs:297`, WIR at `server/exceptions.mjs:331`, ITP at `server/exceptions.mjs:370`, punch at `server/exceptions.mjs:436`) and gates each rule by its module (`server/exceptions.mjs:968`).

Checklists: there is no HTTP route for checklists; `server/checklists.mjs` (templates at `server/checklists.mjs:1`, `templatesForJurisdiction` at `server/checklists.mjs:130`, `findTemplate` at `server/checklists.mjs:134`) is used by seeds and HSE templates only (`server/hse-templates.mjs:4`).

## 6. Reporting

Single-site operational report is in the Core:

- `/api/dashboard` (`server/http.mjs:1255`) → `dashboard()` requires `requireModule` of `overview, deviations, progress, bookings, wbs` (`server/dashboard.mjs:42`); the `impacts` module is optional for the dashboard (comment at `server/dashboard.mjs:43-44`, `moduleAllowed` check at `server/dashboard.mjs:45`, claims block only when `impactsAllowed`, `server/dashboard.mjs:101-109`).
- `/api/report` (`server/http.mjs:1258`) → `report()` requires the same five modules (`server/report.mjs:8`).

Multi-site/advanced reporting is the `reporting` module:

- `/api/reporting/overview` (`server/http.mjs:932-935`) resolves scope ids via `reportingScopeIds` (`server/reporting.mjs:9-28`), which requires the `reporting` module via `moduleAllowed` for each site the caller may see (`server/reporting.mjs:15`) and throws 403 otherwise (`server/reporting.mjs:17`).
- `reportingOverview` (`server/reporting.mjs:89`) reads scope-bound import sources (`server/reporting.mjs:19-22`) and the ingest/reporting schema (readOverview at `server/reporting.mjs:98-117).

Discrepancy: CONSOLIDATION-PLAN.md §S2 evidence says `server/dashboard.mjs:42` requires `…wbs, impacts`; the code shows `impacts` is not in the hard list (comment at `server/dashboard.mjs:43-44`).

## 7. Registry

Registry is the module `registry` (present in `MODULES`, `server/module-access.mjs:7`). It is not in `strictModules` (`server/module-access.mjs:11`), so it is not excluded from the `standard` preset.

Routes:

- Site registry collections: path pattern `registryPath` (`server/http.mjs:219`), executed at `server/http.mjs:554`, dispatched at `server/http.mjs:1082-1100`. Collections: `people`, `companies`, `teams`, `affiliations`, `company-roles`, `team-memberships`, `account-links`, `authority-roles`, `authority-delegations`, `authority-snapshots`.
- Deviation registry: search/batch under the deviation reconciliation routes (`server/http.mjs:984-1004`), history via `?include=registry_history` on `/api/deviations/:id` (`server/http.mjs:557`, `server/http.mjs:2185-2191`).

Gates:

- `readRegistry`/`writeRegistry` authorize through `authorize` (`server/site-registry.mjs:57-60`): `requireRole` (readers = owner/editor/verifier/viewer; account-links and authority snapshots are owner/owner+verifier) plus `requireModule 'registry'`.
- `searchDeviationRegistryTargets` authorizes with readers plus `requireModule 'deviations'` and `requireModule 'registry'` (`server/deviation-registry.mjs:22-28`).
- Other registry uses: tools company reconciliation (`server/tools.mjs:302`), task assignment registry (`server/task-reconciliation.mjs:30`), workforce registry (`server/workforce-reconciliation.mjs:52`), HSE inspection attribution registry (`server/hse-inspection-reconciliation.mjs:22`), audit entity filters (`server/audit.mjs:155`).

Schema (sqlite pair; pg pair is aligned): `registry_people` (`server/migrations/sqlite/059_site_registry.sql:2`), `registry_companies` (`server/migrations/sqlite/059_site_registry.sql:17`), `registry_teams` (`server/migrations/sqlite/059_site_registry.sql:29`), `registry_affiliations` (`server/migrations/sqlite/059_site_registry.sql:43`), `registry_company_roles` (`server/migrations/sqlite/059_site_registry.sql:62`), `registry_team_memberships` (`server/migrations/sqlite/059_site_registry.sql:78`), `registry_account_links` (`server/migrations/sqlite/059_site_registry.sql:96`), `registry_authority_roles` (`server/migrations/sqlite/059_site_registry.sql:110`), `registry_authority_delegations` (`server/migrations/sqlite/059_site_registry.sql:126`), `registry_authority_snapshots` (`server/migrations/sqlite/059_site_registry.sql:146`), `registry_history` (`server/migrations/sqlite/059_site_registry.sql:160`).

Minimal subset: proposal only (not decided). Candidate to keep for the operational coordination minimum: the master collections (`people`, `companies`, `teams`) and the direct operational relations (`affiliations`, `team-memberships`, `company-roles`). The remaining surfaces (account-links, authority-roles/delegations/snapshots, deviation-registry links, tools↔company, task assignment registry, workforce registry, HSE inspection attribution) are proposed to stay outside the minimal set. The field-level decision requires D1/D2 and Lex.

## 8. Preset `core`

Current presets (`server/module-access.mjs:24-28`): `minimal` = `['overview', 'sites', 'tasks', 'diary']`; `standard` = all modules except the strict ones; `full` = all modules. `DEFAULT_MODULE_PRESET = 'minimal'` (`server/module-access.mjs:30`). `updateModulePreset` validates the preset against `MODULE_PRESETS` and only changes the site default (`server/repository.mjs:791-811`); a preset only supplies defaults, explicit `member_module_access` rows win (`server/module-access.mjs:18-23`).

Proposed `core` composition (proposal; NOT decided): the modules of the G1 Core, by current module names:

```text
overview, sites, tasks, deviations, progress, diary, wbs, bookings,
assets_write, documents (consultation part only), registry (minimal subset only)
```

Comparison with `minimal`: `core` adds `deviations`, `progress`, `wbs`, `bookings`, `assets_write`, `documents` and `registry`. Comparison with `standard`: `core` keeps `documents` (essential consultation) but drops the advanced optionals: `quality`, `logistics`, `workforce_names`, `workforce_presence`, `impacts`, `tools`, `certifications`, `hse`, and the multi-site `reporting`.

Note: bookings reads and writes both require `workforce_names` (`requireBookingAccess`, `server/time_bookings.mjs:20-23`, called at `32`, `61`, `81`). Because the proposed `core` list excludes `workforce_names`, Bookings is blocked (`403`) under that composition until the module is added to Core or the dependency is resolved; this is an open point.

Sequence additiva (compatible): add `core` as a new preset entry in `presetModules` and `MODULE_PRESETS` (`server/module-access.mjs:24-30`); `updateModulePreset` then accepts it automatically (`server/repository.mjs:799-801`). The `sites.module_preset` CHECK constraint (`server/migrations/sqlite/086_site_module_preset.sql:7-8`) must be extended by a new additive migration (paired pg file). Existing presets and their meaning stay unchanged; no data migration is required (preset is default only).

## 9. Gap plan (ordered, small PRs)

1. **Documents**: confirm the route subset that counts as "essential document consultation" vs "Document Control advanced"; align the UI/navigation split. No table split. (Depends on open question 1.)
2. **Quality/Reporting**: confirm that task verification/acceptance remain in `tasks` and that ITP/WIR/NCR/punch remain behind the strict `quality` module; confirm the reporting boundary (single-site in Core, multi-site in `reporting`). No change expected unless the preset `core` is introduced.
3. **Preset `core`**: add the `core` preset (code + additive migration for the CHECK constraint).
4. **Registry**: define the minimal subset (needs D1/D2 and Lex).

Risks: preset changes touch the module grant defaults; the CHECK constraint migration must be additive; the registry subset decision changes default grants for existing sites only if they move to the `core` preset.

## 10. Open questions (only the real ones)

1. Exact subset of document routes constituting "essential document consultation" vs "Document Control advanced" (create/update/withdraw, revision draft/issue/upload, correspondence, dossier revision mutations).
2. Minimal Registry field set (requires D1/D2 and Lex).
3. Wording of "operational verification" vs "internal acceptance" vs "contractual/certification acceptance" (Lex/Scribe).
4. Workforce finality/retention (G1 residual).
5. Whether `core` is a new additive preset or a controlled revision of `minimal` (owner decision).

## 11. Discrepancies found (documentation vs code)

- CONSOLIDATION-PLAN.md §S2 evidence says `server/dashboard.mjs:42` requires `overview, deviations, progress, bookings, wbs, impacts`; the code (`server/dashboard.mjs:42-45`) shows `impacts` is optional for the dashboard.
- Client-side `strictModules` (`app/domain.mjs:489`) is a superset of the server one (`server/module-access.mjs:11`): it also contains `registry`.

