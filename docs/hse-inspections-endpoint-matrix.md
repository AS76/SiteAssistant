# F0-10A · HSE inspections endpoint matrix

This matrix records the F0-D authorization and inspection semantics after PR #62, the C-03a submission and evidence contract, the C-04 findings API through C-04b, and the C-05a inspection review and closure API.

## Endpoint inventory

| Method | Path | Handler | Read roles | Write roles | Module gate | Site isolation |
| --- | --- | --- | --- | --- | --- | --- |
| POST | `/api/hse/inspections` | `createInspectionResponse` | — | owner, editor, demo_user | `hse` | Checks membership on the body’s `siteId` and repeats the role and module checks after locking the site. The asset must be available on that site. The selected or pinned template must match the asset code and the site jurisdiction. Keyed replays recheck the same scope. |
| PATCH | `/api/hse/inspections/:id/evidence` | `linkInspectionEvidence` | — | owner, editor, demo_user | `hse` | Loads the inspection and rechecks role and module access after locking its site. Each attachment must belong to that site and identify that inspection as its entity. |
| PATCH | `/api/hse/inspections/:id/status` | `transitionInspection` | — | owner, verifier, demo_user for review and closure. Owner, editor, demo_user for reopening. | `hse` | Locks the site and inspection before checking the current status and role on the stored `site_id`. |
| GET | `/api/hse/inspections/:id/history` | `getInspectionHistory` | owner, editor, verifier, demo_user | — | `hse` | Applies inspection detail access checks and returns audit rows for the requested revision. |
| GET | `/api/hse/inspections` | `listInspections` | owner, editor, verifier, demo_user | — | `hse` | Checks membership on query `siteId` and restricts rows and their items to that site. Optional `assetId` must identify a non-deleted asset on that site. |
| GET | `/api/hse/inspections/:id` | `getInspection` | owner, editor, verifier, demo_user | — | `hse` | Validates the UUID and looks up the inspection first. Checks membership on the stored `site_id` before returning the inspection, its items and its asset summary. |
| GET | `/api/hse/inspection-templates` | `listTemplatesForSite` | owner, editor, verifier, demo_user | — | `hse` | Checks membership on query `siteId` and returns inspection templates for the site’s jurisdiction. |
| POST | `/api/hse/findings` | `createFindingResponse` | — | owner, editor, demo_user | `hse`, `tasks` for task creation or linking, `deviations` for deviation linking | Checks the inspection, stored item and existing links within the body’s `siteId`. |
| GET | `/api/hse/findings?siteId=&inspectionId=` | `listFindings` | owner, editor, verifier, demo_user | — | `hse` | Requires `siteId`. The optional `inspectionId` must belong to that site. |
| GET | `/api/hse/findings/:id` | `getFinding` | owner, editor, verifier, demo_user | — | `hse` | Checks membership on the finding’s stored `site_id`. |
| PATCH | `/api/hse/findings/:id/status` | `transitionFinding` | — | owner, editor, demo_user for action, correction and reopening. Owner, verifier, demo_user for verification and closure. | `hse` | Locks the finding before checking its current status and the caller’s role on its stored `site_id`. |
| GET | `/api/hse/findings/:id/history` | `getFindingHistory` | owner, editor, verifier, demo_user | — | `hse` | Checks membership on the finding’s stored `site_id` and scopes audit rows to that finding revision. |

Under standard session authentication, the router rejects unauthenticated requests with `401 AUTH_REQUIRED` before route validation. POST and PATCH use `readJson` before invoking their handlers and return `400 INVALID_JSON` for invalid JSON or a non-object body. The inspection handlers also check for an authenticated user when called directly. [Router](../server/http.mjs), [Session authentication](../server/auth.mjs), [Inspection handlers](../server/hse-inspections.mjs), [Template registry](../server/hse-templates.mjs).

`requireRole` resolves the site first and then looks up the caller in `accessible_site_members`. A missing site gives `404 SITE_NOT_FOUND`. Inaccessible membership or a role outside the endpoint’s set gives `403 FORBIDDEN`. The view admits a sandbox account only through a membership on a sandbox site with a role other than owner. For an ordinary account, it excludes memberships with the `demo_user` role. A stored demo membership on a normal site therefore grants no access. [HSE role sets](../app/hse-permissions.mjs), [Repository guard](../server/repository.mjs), [SQLite membership view](../server/migrations/sqlite/051_demo_user.sql), [PostgreSQL membership view](../server/migrations/pg/051_demo_user.sql).

All listed endpoints run `requireModule('hse')` after the site role check. HSE access defaults to allowed for an eligible role. An explicit deny gives `403 MODULE_FORBIDDEN` for eligible editors and verifiers. Accessible owner and `demo_user` memberships grant HSE access automatically. [Module access](../server/module-access.mjs).

## Endpoint × role × outcome

Each baseline outcome cell reads **expected HTTP status and error code / observed HTTP status and error code / evidence**. `none` denotes a successful response. The observations come from the focused SQLite and PGlite run at baseline commit `661b1aa1e022e3409a4cd1f7b5cbc946b83a2f31` on 2026-11-29. An em dash marks roles outside the case as stated. `gap` marks a case without an HTTP assertion. Grouped roles share an expected result. Evidence names the role when a test covers only part of a group. Cases assume otherwise valid input, an authentic session and HSE access unless the row varies one of those conditions.

### POST `/api/hse/inspections`

| Case | Owner / editor | Verifier / viewer | demo_user | Authenticated non-member | Unauthenticated |
| --- | --- | --- | --- | --- | --- |
| Valid write on a site with accessible membership | `201 none` / `201 none` / I1 (editor), I2 (owner handler; HTTP gap) | — | `201 none` / `201 none` / N6 (sandbox) | — | — |
| Insufficient write role on an existing site | — | `403 FORBIDDEN` / `403 FORBIDDEN` / I1 (both) | — | — | — |
| Foreign site with no membership, no new row | — | — | — | `403 FORBIDDEN` / `403 FORBIDDEN` (editor and verifier) / N3 (editor), I1 (verifier) | — |
| Normal site with a stored demo membership, or sandbox after membership removal, no new row | — | — | `403 FORBIDDEN` / `403 FORBIDDEN` / N6 | — | — |
| Unknown site UUID, no new row (editor request) | `404 SITE_NOT_FOUND` / `404 SITE_NOT_FOUND` / N3 | — | — | — | — |
| Malformed JSON or a JSON array (owner request) | `400 INVALID_JSON` / `400 INVALID_JSON` / N4 | — | — | — | — |
| Object missing `siteId` (owner request) | `400 VALIDATION_ERROR` / `400 VALIDATION_ERROR` / I1 | — | — | — | — |
| Missing template item (owner request) | `400 INSPECTION_ITEMS_INCOMPLETE` / `400 INSPECTION_ITEMS_INCOMPLETE` / I1 (empty array), I3 (one missing; HTTP gap) | — | — | — | — |
| Duplicate template item (owner request) | `400 INSPECTION_ITEMS_INCOMPLETE` / `400 INSPECTION_ITEMS_INCOMPLETE` / I1, I3 (handler) | — | — | — | — |
| Unknown template item (owner request) | `400 INSPECTION_ITEMS_UNKNOWN` / `400 INSPECTION_ITEMS_UNKNOWN` / I1, I3 (handler) | — | — | — | — |
| Complete item codes with a missing result (owner request) | `400 INSPECTION_ITEMS_INCOMPLETE` / `400 INSPECTION_ITEMS_INCOMPLETE` / I1, I3 (handler) | — | — | — | — |
| N/A without a reason in `note` (editor request) | `400 INSPECTION_NA_NOTE_REQUIRED` / `400 INSPECTION_NA_NOTE_REQUIRED` / I1 | — | — | — | — |
| Critical `not_ok`, declared pass (editor request) | `400 OUTCOME_CONTRADICTS_ITEMS` / `400 OUTCOME_CONTRADICTS_ITEMS` / I1 | — | — | — | — |
| Critical `not_ok`, declared fail, stored `computed_outcome = fail` (editor request) | `201 none` / `201 none` / N5 | — | — | — | — |
| Draft template accepted and snapshotted as `template_status: draft` (editor request) | `201 none` / `201 none` / I1 | — | — | — | — |
| Foreign asset, no new row (owner request) | `404 ASSET_NOT_FOUND` / `404 ASSET_NOT_FOUND` / I1, I4 | — | — | — | — |
| Soft-deleted asset, no new row (owner request) | `404 ASSET_NOT_FOUND` / `404 ASSET_NOT_FOUND` / N7, I4 | — | — | — | — |
| HSE module denied (write-eligible editor) | `403 MODULE_FORBIDDEN` / `403 MODULE_FORBIDDEN` / I1 | — | — | — | — |
| Valid request without a session | — | — | — | — | `401 AUTH_REQUIRED` / `401 AUTH_REQUIRED` / I1 |

### GET `/api/hse/inspections`

| Case | Owner / editor / verifier | Viewer | demo_user | Authenticated non-member | Unauthenticated |
| --- | --- | --- | --- | --- | --- |
| Valid list on a site with accessible membership | `200 none` / `200 none` (verifier) / I1 (verifier), I2 (owner and editor handlers) | — | `200 none` / `200 none` / N6 (sandbox) | — | — |
| Insufficient read role on an existing site | — | `403 FORBIDDEN` / `403 FORBIDDEN` / I1 | — | — | — |
| Existing foreign site with no membership | — | — | — | `403 FORBIDDEN` / `403 FORBIDDEN` / I1 | — |
| Normal site with a stored demo membership, or sandbox after membership removal | — | — | `403 FORBIDDEN` / `403 FORBIDDEN` / N6 | — | — |
| Malformed `siteId` (verifier request) | `400 VALIDATION_ERROR` / `400 VALIDATION_ERROR` / N2 | — | — | — | — |
| Unknown site UUID (verifier request) | `404 SITE_NOT_FOUND` / `404 SITE_NOT_FOUND` / N2 | — | — | — | — |
| Foreign asset filter (owner request) | `404 ASSET_NOT_FOUND` / `404 ASSET_NOT_FOUND` / I1 | — | — | — | — |
| Soft-deleted asset filter (verifier request) | `404 ASSET_NOT_FOUND` / `404 ASSET_NOT_FOUND` / N7 | — | — | — | — |
| Unfiltered history after asset soft deletion (verifier request) | `200 none` / `200 none` / N7 | — | — | — | — |
| HSE module denied | `403 MODULE_FORBIDDEN` / `403 MODULE_FORBIDDEN` (editor and verifier) / I1 | — | — | — | — |
| Valid request without a session | — | — | — | — | `401 AUTH_REQUIRED` / `401 AUTH_REQUIRED` / I1 |

### GET `/api/hse/inspections/:id`

| Case | Owner / editor / verifier | Viewer | demo_user | Authenticated non-member | Unauthenticated |
| --- | --- | --- | --- | --- | --- |
| Valid detail on a site with accessible membership | `200 none` / `200 none` (verifier) / I1 (verifier), I2 (owner and editor handlers) | — | `200 none` / `200 none` / N6 (sandbox) | — | — |
| Insufficient read role on the record’s site | — | `403 FORBIDDEN` / `403 FORBIDDEN` / I1 | — | — | — |
| Existing record on a foreign site with no membership | — | — | — | `403 FORBIDDEN` / `403 FORBIDDEN` / I1 | — |
| Record on a normal site with a stored demo membership, or in a sandbox after membership removal | — | — | `403 FORBIDDEN` / `403 FORBIDDEN` / N6 | — | — |
| Nonexistent inspection UUID (verifier request) | `404 INSPECTION_NOT_FOUND` / `404 INSPECTION_NOT_FOUND` / N1 | — | — | — | — |
| Malformed inspection ID (verifier request) | `400 VALIDATION_ERROR` / `400 VALIDATION_ERROR` / N1 | — | — | — | — |
| Historical inspection after asset soft deletion (verifier request) | `200 none` / `200 none` / N7 | — | — | — | — |
| HSE module denied on the record’s site | `403 MODULE_FORBIDDEN` / `403 MODULE_FORBIDDEN` (editor and verifier) / I1 | — | — | — | — |
| Valid request without a session | — | — | — | — | `401 AUTH_REQUIRED` / `401 AUTH_REQUIRED` / I1 |

### GET `/api/hse/inspection-templates`

| Case | Owner / editor / verifier | Viewer | demo_user | Authenticated non-member | Unauthenticated |
| --- | --- | --- | --- | --- | --- |
| Valid catalogue read on a site with accessible membership | `200 none` / `200 none` / C1 (all three), C2 (jurisdiction) | — | `200 none` / `200 none` / C8 (sandbox) | — | — |
| Insufficient read role on an existing site | — | `403 FORBIDDEN` / `403 FORBIDDEN` / C1 | — | — | — |
| Existing foreign site with no membership | — | — | — | `403 FORBIDDEN` / `403 FORBIDDEN` / C4 | — |
| Normal site with a stored demo membership, or sandbox without a membership | — | — | `403 FORBIDDEN` / `403 FORBIDDEN` / C8 | — | — |
| Missing, empty or malformed `siteId` (editor request) | `400 VALIDATION_ERROR` / `400 VALIDATION_ERROR` / C3 | — | — | — | — |
| Unknown site UUID (editor request) | `404 SITE_NOT_FOUND` / `404 SITE_NOT_FOUND` / C5 | — | — | — | — |
| HSE module denied | `403 MODULE_FORBIDDEN` / `403 MODULE_FORBIDDEN` / C6 (editor); gap for verifier | — | — | — | — |
| Only draft templates and no validation field (editor request) | `200 none` / `200 none` / C2, C7, C10 | — | — | — | — |
| Valid request without a session | — | — | — | — | `401 AUTH_REQUIRED` / `401 AUTH_REQUIRED` / C9 |

### C-03a submission and evidence cases

The following rows record expected responses and the tests that assert them. The observed responses were verified by the focused SQLite/PGlite run on 2026-11-29; the CI matrix is the release gate.

| Surface | Case | Expected | Test evidence |
| --- | --- | --- | --- |
| POST | Every item is `ok` or `na`, with notes where required | `201`, computed `pass` | S1, I1 |
| POST | Non-critical `not_ok` or `not_verified` | `201`, computed `pass_with_notes` if no critical item fails | S1 |
| POST | Critical `not_ok` or `not_verified` | `201`, computed `fail` when declared `fail` | N5, S1 |
| POST | Declared outcome contradicts the derived outcome | `400 OUTCOME_CONTRADICTS_ITEMS` | I1, S1 |
| POST | Missing item or result, duplicate code, or missing required N/A note | `400 INSPECTION_ITEMS_INCOMPLETE` or `400 INSPECTION_NA_NOTE_REQUIRED` | I1, I3 |
| POST | Pin v1 while v2 exists, pin v2, or omit the pin | `201` with the requested version or the active version when omitted | S2 |
| POST | Pin identifies a retired or unknown version, wrong jurisdiction, or conflicting ID and version | `409 TEMPLATE_VERSION_UNAVAILABLE` | S2 |
| POST | Pin identifies a different code within the site jurisdiction | `400 TEMPLATE_CODE_MISMATCH` | S2 |
| POST | Same key, user, and normalized submission, with current site and asset access | Original `201` body, one inspection and one create audit | S3 |
| POST | Same key with changed answers or header fields, including the pin, or a different authorized user | `409 IDEMPOTENCY_KEY_REUSED` | S3 |
| POST | Same key after site access is revoked or the asset is deleted | `403 FORBIDDEN` or `404 ASSET_NOT_FOUND` | S3 |
| POST | Key omitted | `201` with a new inspection | S3 |
| PATCH evidence | Owner, editor, or accessible demo writer links attachments for the inspection | `200` with updated detail and one update audit | S4 covers editor |
| PATCH evidence | Same links repeated | `200` with current detail and no additional audit | S4 |
| PATCH evidence | Viewer, verifier, or non-member | `403 FORBIDDEN` | S4 |
| PATCH evidence | Eligible editor denied the HSE module | `403 MODULE_FORBIDDEN` | S4 |
| PATCH evidence | Unauthenticated | `401 AUTH_REQUIRED` | S4 |
| PATCH evidence | Nonexistent inspection or attachment | `404 INSPECTION_NOT_FOUND` or `404 ATTACHMENT_NOT_FOUND` | S4 |
| PATCH evidence | Attachment on another site | `403 ATTACHMENT_SITE_MISMATCH` | S4 |
| PATCH evidence | Attachment has another entity type or inspection ID | `422 ATTACHMENT_ENTITY_MISMATCH` | S4 |
| PATCH evidence | Unknown code or empty or duplicate item entries | `400 INSPECTION_ITEMS_UNKNOWN` or `400 VALIDATION_ERROR`. The batch leaves items and audit intact. | S4 |
| POST, GET list, GET detail | A stored template rule requires evidence for a result and the item has no link | Success with `evidence_required: true`, `evidence_missing: true` and `evidence_attachment_id: null` | S4 covers `not_ok` and `not_verified` |
| PATCH evidence, GET list, GET detail | Evidence is linked for a result requiring it | `200` with `evidence_required: true`, `evidence_missing: false` and the attachment ID | S4 |
| DELETE attachment | Attachment is linked as inspection evidence | `409 ATTACHMENT_EVIDENCE_IN_USE` | S4 |

### API contract

- Submit each template item once as `{ code, result, note? }` with one of `ok`, `not_ok`, `na` or `not_verified`. The declared `outcome` must equal the derived outcome. Template N/A rules still govern whether the answer is allowed and requires a reason.
- Add `templateId`, `templateVersion` as a positive integer, or both, to pin the version used to render the checklist. Both fields, when supplied, must identify the same approved or draft version of the asset’s template for the site jurisdiction. Omitting both selects the latest approved version, or the latest draft when no approved version exists.
- Send `Idempotency-Key` on creation to retry the same normalized submission for the same user. Item order, surrounding whitespace on notes and performer text, and the due-date alias are normalized. The original 201 response stays fixed. Use GET for evidence links added afterward.
- Upload each attachment through the existing attachment API with `entity_type: "hse_inspection"` and the created inspection ID as `entity_id`. Then send `{ "items": [{ "code": "structure", "attachmentId": "<uuid>" }] }` to the evidence endpoint. The array must contain at least one entry and each code may appear once. A PATCH can set or replace a link and preserves the inspection’s outcomes and checklist snapshot. A changed batch records the old and new IDs in the inspection’s `item_evidence` audit change.
- Creation, list, detail and evidence PATCH include ordered items with `evidence_attachment_id`, `evidence_required` and `evidence_missing`. Requirements are based on exact result values in the stored template version’s `evidence_required_on`, a text field with values separated by commas or whitespace. Items without a template rule have both flags set to false. Missing evidence is informational. Item responses carry attachment IDs and omit storage locators.

### Test evidence

Inspection tests are in [tests/hse-inspections.test.mjs](../tests/hse-inspections.test.mjs).

- **I1** — `HTTP create, list, detail, validation, role matrix and module gates over a real socket`. It covers anonymous create/detail, the foreign-asset row check, the non-member verifier POST, three invalid-item requests and verifier module denial for list/detail. The non-member requests use an authenticated account whose verifier membership is on another site.
- **I2** — `enforces owner/editor writes and HSE reads, rejects non-members` (handler test). Owner creation also has handler evidence in `stores complete snapshots in template order and trims performer text`.
- **I3** — `rejects missing, duplicate, unknown and invalid results without partial data` (handler test).
- **I4** — `rejects foreign, missing and soft-deleted assets for create and filtering` (handler test).
- **N1** — `HTTP inspection detail rejects unknown and malformed IDs`.
- **N2** — `HTTP inspection list rejects malformed and unknown site IDs`.
- **N3** — `HTTP inspection creates for inaccessible and unknown sites leave no rows`.
- **N4** — `HTTP inspection create rejects malformed JSON and non-object bodies`.
- **N5** — `HTTP inspection persists fail for a critical negative item`.
- **N6** — `HTTP demo inspections require an accessible sandbox membership`.
- **N7** — `HTTP inspection history survives asset deletion and rejects new use`.
- **S1** — `HTTP inspection accepts four results and rejects a contradictory declaration`.
- **S2** — `HTTP inspection pins an exact template version and rejects unavailable pins`.
- **S3** — `HTTP inspection creation replays its original response only within the authorized user scope`.
- **S4** — `HTTP inspection evidence validates scope, reports missing evidence and audits changed links once`.

Catalogue tests are in [tests/checklists.test.mjs](../tests/checklists.test.mjs).

- **C1** — `the catalogue follows the HSE read roles`.
- **C2** — `Italian and British sites receive only their own families`.
- **C3** — `missing, empty and malformed site ids give validation errors`.
- **C4** — `an existing site without membership gives 403`.
- **C5** — `an unknown site gives 404`.
- **C6** — `the HSE module denial matches the events route`.
- **C7** — `the HTTP catalogue exposes only draft, frequency-unverified templates`.
- **C8** — `demo catalogue reads require an accessible sandbox membership`.
- **C9** — `the catalogue requires authentication`.
- **C10** — `all seven draft templates have valid metadata and unique visual checks` (static catalogue test).

## C-04a finding cases

Finding creation uses the item snapshot on the submitted inspection. A negative inspection or an unlinked finding creates zero HSE events. Supply `hseEvent` to create a manual event or `hseEventId` to link an existing one. A finding can have one task, one deviation and one HSE event. The POST can create a corrective task and a manual HSE event in the same transaction. Existing deviations come from the deviations register.

Creation, list and detail return the stored item as `{code, label, result}`, `stop_work_declared` as a boolean, and `task`, `deviation` and `hse_event` summaries. Absent links are null. Lists sort ascending by `raised_at` and then `id`. [Finding handlers](../server/inspection-findings.mjs).

| Case | Condition | Expected result |
| --- | --- | --- |
| F-01 | Create an unlinked finding and read it through list and detail | `201` with `open` status and one `inspection_finding` create audit event. Both reads return `200`. |
| F-02 | Supply a task with executor, verifier and due date | `201` with `actioned` status and a same-site task of kind `corrective`. An omitted title defaults to the finding description. |
| F-03 | Submit a negative inspection, then create an unlinked finding and a finding with an explicit manual event | The inspection and unlinked finding create zero HSE events. The explicit event is saved and linked to the `actioned` finding. |
| F-04 | Submit `immediate_danger` without an event or without `stopWorkDeclared: true` | `400 FINDING_IMMEDIATE_DANGER_EVENT_REQUIRED` or `400 FINDING_STOP_WORK_REQUIRED`. No finding or linked record is created. |
| F-05 | Request another site’s finding, inspection or linked record, or request access with an ineligible role or denied module | `403 FORBIDDEN` for membership or role denial and `403 MODULE_FORBIDDEN` for module denial. A reference outside the request site returns `404`. Rejected writes have no side effects. |
| F-06 | Retry the same POST with the same `Idempotency-Key` (A02) | The same user and normalized input receive the original `201` response, with one finding, one task and one event in the database. An eligible user reusing the key with another payload or identity receives `409 IDEMPOTENCY_KEY_REUSED`. |
| F-07 | Link an existing same-site task, deviation and HSE event | `201` with `actioned` status and summaries for all three. A soft-deleted event is rejected with `404 HSE_NOT_FOUND` on a new link. |
| F-08 | Supply an unknown item, an invalid result for the chosen kind, or an unsupported field or conflicting link | `400 INSPECTION_ITEMS_UNKNOWN`, `400 FINDING_ITEM_RESULT_INVALID` or `400 VALIDATION_ERROR`. `non_conformity` and `immediate_danger` require `not_ok` or `not_verified`. Other kinds accept any stored result. |
| F-09 | Retry after write permission is lost, a required module is denied, or the item has disappeared | Replay rechecks role, modules and inspection/item existence. It returns the corresponding `403`, `404` or `400`. |
| F-10 | Event creation fails after the transaction creates a task | The transaction rolls back the task, task history and idempotency reservation. A corrected request can reuse the key. |
| F-11 | Read a finding with task and deviation links while those modules are denied | List and detail return `200` with null task and deviation summaries. The linked IDs and HSE event summary remain available. |

The finding cases exercise the HTTP request listener on SQLite and PGlite. Migration tests also check that existing audit rows survive migration 073. [Finding tests](../tests/inspection-findings.test.mjs), [Migration tests](../tests/migrations.test.mjs).

## C-04b finding status and history (A04)

`PATCH /api/hse/findings/:id/status` accepts `{ to, note? }` and returns `200` with the finding view. A supplied note is trimmed and limited to 2,000 characters. Correction, verification and reopening require a nonempty note for a status change. Notes are recorded in the audit event’s `changes.note`.

| Current status | Target | Roles | Effect |
| --- | --- | --- | --- |
| `open` | `actioned` | owner, editor, demo_user | Records the status change. |
| `open`, `actioned` | `corrected` | owner, editor, demo_user | Requires a note and records `corrected_by_id` and `corrected_at`. |
| `corrected` | `verified` | owner, verifier, demo_user | Requires a note. The actor must differ from both the raiser and the corrector. Records `verified_by_id` and `verified_at`. |
| `verified` | `closed` | owner, verifier, demo_user | Records `closed_at`. |
| `closed` | `reopened` | owner, editor, demo_user | Requires a reason in `note`. Marks the old revision `reopened` and returns the new revision with `revision + 1`. The new revision starts `actioned` when it carries any task, deviation or HSE event link and starts `open` otherwise. |
| `open`, `actioned`, `corrected`, `verified`, `closed` | Same status | Roles for the target status. `open` uses the HSE read roles. | Returns the current view with `200` and creates no audit event. |

Other transitions return `409 INVALID_TRANSITION`, including another reopen request on a superseded revision. Reopening writes one update audit event on the old revision and one create audit event with the reopen reason on its successor. The old revision points forward through `superseded_by_id`, and the successor points back through `supersedes_id`. Status changes leave the linked task, deviation and HSE event records untouched.

`GET /api/hse/findings/:id/history` returns `200` with `{ finding, history }`. History contains this revision’s audit rows in ascending `at`, then `id`, order. Audit `changes` is JSON text. Both status and history responses apply the detail endpoint’s task and deviation summary filtering.

| Case | Condition | Expected result |
| --- | --- | --- |
| F-12 | Advance from `open` to `closed` through `actioned`, `corrected` and `verified` | `200` per step. Each status change records one update audit event with the changed fields and any supplied note. An invalid transition returns `409` and leaves finding state and audit intact. |
| F-13 | Editor attempts verification or closure, verifier attempts correction, or viewer or non-member attempts a write | `403 FORBIDDEN`. A denied HSE module gives `403 MODULE_FORBIDDEN`. Verification by the raiser or corrector gives `409 INVALID_TRANSITION`. An independent verifier can verify and close. |
| F-14 | Reopen linked and unlinked closed findings | `200` with the successor. Both revisions and their audit histories are readable. Repeating the request on the old revision gives `409`. Linked records and task history are unchanged. |
| F-15 | Two concurrent reopen requests on the same closed revision | One `200` and one `409`. Exactly one successor and its two audit events persist. |
| F-16 | Read history with linked-module restrictions or missing access | `200` for an HSE reader with only the requested finding’s audit. Task and deviation summaries follow module access. Viewer or non-member gets `403 FORBIDDEN`, an HSE denial gets `403 MODULE_FORBIDDEN`, and no session gets `401 AUTH_REQUIRED`. A malformed ID gives `400 VALIDATION_ERROR`, and an unknown ID gives `404 FINDING_NOT_FOUND`. |
| F-17 | Retry an authorized same-status request | `200` with the current finding and no change to timestamps or audit. Role checks still apply. |
| F-18 | Send an invalid status, unknown field, invalid ID or missing, blank or oversized required note | `400 VALIDATION_ERROR` with no change to finding state or audit. Non-object JSON gets `400 INVALID_JSON`, an unknown ID gets `404 FINDING_NOT_FOUND`, and no session gets `401 AUTH_REQUIRED`. |

F-12 through F-18 exercise both endpoints through the request listener on SQLite and PGlite. [Finding tests](../tests/inspection-findings.test.mjs).

## C-05a inspection review, closure and history

Inspection views include `status`, `revision`, `supersedes_id`, `superseded_by_id`, `submitted_by_id`, `submitted_at`, `reviewed_by_id`, `reviewed_at` and `closed_at`. New inspections start at `submitted`, revision `1`, with the submitter’s user ID and submission timestamp. Migration 074 assigns `submitted` and revision `1` to existing records and leaves their submission identity and timestamp null.

`PATCH /api/hse/inspections/:id/status` accepts `{ to, note? }` and returns `200` with the inspection detail view. A supplied note is trimmed and limited to 2,000 characters. Status transitions write `hse_inspection` audit events containing the changed fields and any supplied note. Reopening records an update on the original revision and a create on the successor, with the reopen reason in the successor’s `changes.note`.

| Current status | Target | Roles | Effect |
| --- | --- | --- | --- |
| `submitted` | `reviewed` | owner, verifier, demo_user | Requires a note and records `reviewed_by_id` and `reviewed_at`. When the submitter is known, the reviewer must be a different user. |
| `reviewed` | `closed` | owner, verifier, demo_user | Records `closed_at` once this revision has no `open`, `actioned` or `corrected` findings. |
| `closed` | `reopened` | owner, editor, demo_user | Requires a note. Marks the original `reopened` and returns a new `submitted` inspection at the next revision, with the current actor as submitter. |
| `submitted`, `reviewed`, `closed` | Same status | HSE read roles for `submitted`. Review roles for `reviewed` and `closed`. | Returns the current view with `200` and creates no audit entry. |

Reopening writes both revision links and copies the inspection snapshot and all checklist items in one transaction. The copied items have fresh IDs and retain their evidence attachment IDs. Attachments remain bound and readable through the original revision. Reopening leaves findings on their existing revision and creates no HSE event.

`GET /api/hse/inspections/:id/history` returns `{ inspection, history }`. History includes the requested revision’s audit rows, ordered by `at` and then `id` ascending. Each audit row’s `changes` field is JSON text.

| Case | Condition | Expected result |
| --- | --- | --- |
| R-01 | Create an inspection or migrate an existing one | Both start at `submitted`, revision `1`. Creation records the submitting user and timestamp. Historical rows retain their outcomes, checklist snapshots and audit rows. |
| R-02 | Review a submission | An eligible independent reviewer receives `200` and records a note. An editor gets `403 FORBIDDEN`, a known submitter gets `409 SELF_REVIEW_FORBIDDEN`, and a missing or blank note gives `400 VALIDATION_ERROR`. A legacy row with a null submitter is reviewable by an eligible reviewer. |
| R-03 | Close an inspection | A reviewed inspection closes with `200` when eligible findings are resolved. An `open`, `actioned` or `corrected` finding on this revision gives `409 FINDINGS_OPEN`. `verified`, `closed` and `reopened` findings and findings on other revisions do not block closure. The note is optional. |
| R-04 | Reopen a closed inspection | `200` returns the successor with copied items and evidence links. The original and successor each expose their own audit history. Repeating reopen on the original or attempting it on the new submission gives `409 INVALID_TRANSITION`. |
| R-05 | Retry the current status or send concurrent reopen requests | Authorized ordinary same-status requests return `200` with no new audit. Other disallowed transitions give `409 INVALID_TRANSITION`. Concurrent reopens produce one `200`, one `409` and one successor. |
| R-06 | Read inspection history | `200` for an eligible HSE reader with only the specified revision’s audit. A viewer or non-member gets `403 FORBIDDEN`, an HSE deny gives `403 MODULE_FORBIDDEN`, and no session gives `401 AUTH_REQUIRED`. |
| R-07 | Send invalid status input or an invalid or missing inspection ID | Invalid fields, status, notes or UUIDs give `400 VALIDATION_ERROR`. Non-object JSON gives `400 INVALID_JSON`. An unknown UUID gives `404 INSPECTION_NOT_FOUND`. |

R-01 through R-07 are exercised on SQLite and PGlite. [Inspection tests](../tests/hse-inspections.test.mjs), [Migration tests](../tests/migrations.test.mjs).

## Link idempotency and rollback (F0-10B)

These cases prove the inspection evidence links and finding links introduced by C-04 are atomic and retry-safe. No production behaviour changed in this increment: the handler already wraps each write in one transaction and the finding POST already replays through `idempotency_keys`.

| Case | Condition | Expected result |
| --- | --- | --- |
| S5-1 | `PATCH …/evidence` links one valid item, then a second entry names an unknown item code, in one request | `400 INSPECTION_ITEMS_UNKNOWN`. The valid item is not linked either: no item changes and no audit row is written. |
| S5-2 | The second entry names an attachment UUID that does not exist | `404 ATTACHMENT_NOT_FOUND`. No item changes and no audit row is written. |
| S5-3 | The second entry names an attachment from another site | `403 ATTACHMENT_SITE_MISMATCH`. No item changes and no audit row is written. |
| S5-4 | Two concurrent `PATCH …/evidence` requests carry the same single link | Both `200` with the same body, the item is linked to that attachment exactly once and exactly one `update` audit row is written. |
| S5-5 | Retry the same link, then retry a new link after the HSE module is denied | The retry returns `200` with no new audit. The denied retry returns `403 MODULE_FORBIDDEN` and leaves the stored links and audit unchanged. |
| F-19-1 | POST `/api/hse/findings` with a corrective task and an unknown `hseEventId` | `404 HSE_NOT_FOUND`. No finding, task, task history, event or audit row is created, because validation precedes task creation. |
| F-19-2 | A failed link validation under an `Idempotency-Key`, then a corrected request reusing the same key | The failure reserves no key; the corrected request succeeds with `201` and writes one finding, one task and one audit row. |
| F-19-3 | Two identical POSTs with no key, then two identical POSTs with the same key | Without a key the two creates are distinct findings; with the same key the second POST replays the first response and no extra finding is written. |

The contract these cases fix:

- Inspection evidence links are transactional. A failure partway through a batch leaves no item linked, no `update` audit row and no partial state, whatever the failing entry is (unknown code, missing attachment, foreign site).
- The evidence PATCH is effect-idempotent: repeating an identical request returns the same view without a second audit row, including two requests that run concurrently.
- Finding creation with `Idempotency-Key` replays the original response for the same user and normalized payload. A request rejected during link validation does not reserve the key, so a corrected request can reuse it.
- Finding deduplication is key-scoped: identical payloads without a key create distinct findings, and identical payloads under one key create one.
- A finding never creates an HSE event on its own. An event exists only when the request supplies `hseEvent` (created) or `hseEventId` (linked).

Residual (not implemented): the standalone `POST /api/hse-events` entity creation does not accept an `Idempotency-Key`. That route is outside this increment; the finding POST, which is in scope, does not depend on it for deduplication. This document does not claim idempotency coverage for that endpoint.

## Verification

The F0-10A baseline reviewer ran `env -u DATABASE_URL node --test tests/hse-inspections.test.mjs tests/checklists.test.mjs` on SQLite and PGlite and recorded **69/69 pass**. The C-03a focused run covered the inspection, shared outcome, migration, asset, catalogue and jurisdiction suites: **186 pass / 0 fail / 2 skip** on SQLite and PGlite. The F0-10B run executed `env -u DATABASE_URL -u DATABASE_URL_TEST node --test tests/inspection-findings.test.mjs tests/hse-inspections.test.mjs` on SQLite and PGlite and recorded **138/138 pass**, including S5-1 through S5-5 and F-19-1 through F-19-3. The CI matrix is the release gate.

## Template status

The seven seeded templates remain draft and frequency-unverified. The response reports the selected version’s status and frequency verification flag as snapshotted at submission. A due date can be calculated from a draft template’s interval while its frequency remains unverified. [Catalogue](../server/checklists.mjs), [Inspection persistence and responses](../server/hse-inspections.mjs).

## Future endpoints and workflows

| Increment | Planned surface | Coverage |
| --- | --- | --- |
| C-03b | Mobile inspection form, offline drafts, and photo capture and upload UI | Planned |
| C-04c | Finding workflow UI | Planned |

## Findings and residual gaps

- The router, handlers and membership view agree with the expected outcomes in this matrix on source inspection. Detail lookup distinguishes an unknown UUID (`404 INSPECTION_NOT_FOUND`) from an existing inspection on an inaccessible site (`403 FORBIDDEN`). Unfiltered history and detail remain readable after asset soft deletion for an authorized member.
- Successful owner create has handler coverage in I2. The HTTP success assertion uses an editor.
- Omitting one template item has handler coverage in I3. The HTTP missing-item assertion uses an empty array.
- Explicit HSE denial for a verifier on the template catalogue has source evidence through the shared module gate. C6 asserts HTTP denial for an editor.
