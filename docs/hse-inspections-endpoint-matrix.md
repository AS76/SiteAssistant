# F0-10A · HSE inspections endpoint matrix

This matrix covers baseline endpoints only, at commit `661b1aa1e022e3409a4cd1f7b5cbc946b83a2f31`. It records the F0-D authorization and inspection semantics after PR #62. The verifier is read-only for baseline inspections. Review and closure belong to C-05.

## Endpoint inventory

| Method | Path | Handler | Read roles | Write roles | Module gate | Site isolation |
| --- | --- | --- | --- | --- | --- | --- |
| POST | `/api/hse/inspections` | `createInspection` | — | owner, editor, demo_user | `hse` | Checks membership on the body’s `siteId` and repeats the role and module checks after locking the site. The asset must belong to that site and have no `deleted_at`. The asset’s template must match the site jurisdiction. |
| GET | `/api/hse/inspections` | `listInspections` | owner, editor, verifier, demo_user | — | `hse` | Checks membership on query `siteId` and restricts rows to that site. Optional `assetId` must identify a non-deleted asset on that site. |
| GET | `/api/hse/inspections/:id` | `getInspection` | owner, editor, verifier, demo_user | — | `hse` | Validates the UUID and looks up the inspection first. Checks membership on the stored `site_id` before returning the inspection, its items and its asset summary. |
| GET | `/api/hse/inspection-templates` | Inline in `server/http.mjs`, then `templatesForJurisdiction` | owner, editor, verifier, demo_user | — | `hse` | Checks membership on query `siteId` and returns the catalogue subset for the site’s jurisdiction. |

Under standard session authentication, the router rejects unauthenticated requests with `401 AUTH_REQUIRED` before route validation. POST uses `readJson` before invoking its handler. It returns `400 INVALID_JSON` for invalid JSON or a non-object body. The inspection handlers also check for an authenticated user when called directly. [Router](../server/http.mjs), [Session authentication](../server/auth.mjs), [Inspection handlers](../server/hse-inspections.mjs), [Template lookup for an asset](../server/hse-assets.mjs), [Catalogue filter](../server/checklists.mjs).

`requireRole` resolves the site first and then looks up the caller in `accessible_site_members`. A missing site gives `404 SITE_NOT_FOUND`. Inaccessible membership or a role outside the endpoint’s set gives `403 FORBIDDEN`. The view admits a sandbox account only through a membership on a sandbox site with a role other than owner. For an ordinary account, it excludes memberships with the `demo_user` role. A stored demo membership on a normal site therefore grants no access. [HSE role sets](../app/hse-permissions.mjs), [Repository guard](../server/repository.mjs), [SQLite membership view](../server/migrations/sqlite/051_demo_user.sql), [PostgreSQL membership view](../server/migrations/pg/051_demo_user.sql).

All four endpoints run `requireModule('hse')` after the site role check. HSE access defaults to allowed for an eligible role. An explicit deny gives `403 MODULE_FORBIDDEN` for eligible editors and verifiers. Accessible owner and `demo_user` memberships grant HSE access automatically. [Module access](../server/module-access.mjs).

## Endpoint × role × outcome

Each outcome cell reads **expected HTTP status and error code / observed HTTP status and error code / evidence**. `none` means a successful response has no error code. All observed values were verified by the focused suite run on 2026-11-29 (`69/69 pass` on SQLite and PGlite) and are asserted by the named tests. A cell containing only an em dash marks roles outside the case as stated. `gap` marks a case without an HTTP assertion; handler evidence is named where it exists. Grouped roles share an expected result. Evidence names the role when a test covers only part of a group. Cases assume otherwise valid input, an authentic session and HSE access unless the row varies one of those conditions.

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

## Verification

The reviewer ran `env -u DATABASE_URL node --test tests/hse-inspections.test.mjs tests/checklists.test.mjs` on SQLite and PGlite after the follow-up and recorded **69/69 pass, 0 fail**. The same files run in the CI matrix on the pull request head; the full SQLite/PGlite, real PostgreSQL, browser and scan jobs are the release gate.

## Template status

Source inspection at this baseline shows seven catalogue templates, each with `status: 'draft'`, `draft: true` and `frequency_verified: false`. Creation accepts the matching draft template and persists its `status` in the inspection’s `template_status`, which the response returns. Inspection responses also set `frequency_verified: false`, including when they return a due date. The catalogue and inspection responses make no claim of template validation. [Catalogue](../server/checklists.mjs), [Inspection persistence and responses](../server/hse-inspections.mjs).

## Future endpoints — not implemented

| Increment | Planned surface | Baseline coverage |
| --- | --- | --- |
| C-02 | Template CRUD and versioning | not implemented at this baseline — not covered by this matrix |
| C-03 | Inspection evidence upload | not implemented at this baseline — not covered by this matrix |
| C-04 | Inspection findings and task links | not implemented at this baseline — not covered by this matrix |
| C-05 | Inspection review and closure workflow | not implemented at this baseline — not covered by this matrix |

## Findings and residual gaps

- The router, handlers and membership view agree with the expected outcomes in this matrix on source inspection. Detail lookup distinguishes an unknown UUID (`404 INSPECTION_NOT_FOUND`) from an existing inspection on an inaccessible site (`403 FORBIDDEN`). Unfiltered history and detail remain readable after asset soft deletion for an authorized member.
- Successful owner create has handler coverage in I2. The HTTP success assertion uses an editor.
- Omitting one template item has handler coverage in I3. The HTTP missing-item assertion uses an empty array.
- Explicit HSE denial for a verifier on the template catalogue has source evidence through the shared module gate. C6 asserts HTTP denial for an editor.
