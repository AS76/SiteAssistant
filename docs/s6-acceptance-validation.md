# S6 — Integrated acceptance validation (scenarios A–H)

Validation dossier for the D8 integrated acceptance scenarios, executed at
API level after slices S1–S5. Prepared for the G4 owner acceptance; it does
not replace it.

## Registration header

| Field | Value |
|---|---|
| Prerequisites | S1–S5 on `main` (separability baseline, dashboard/report without impacts, cross-site access matrix, capability-separation note, HSE/HR exclusion profile); G1 preset perimeter |
| Version / commit | Branch `test/s6-integrated-validation` from `origin/main` (`9140f2e9`); this document and the S6 test are added by the same change |
| Environment | Isolated test database (SQLite locally through the real HTTP listener; the same file runs on PostgreSQL in the CI `pg` shard). No production data, no external service |
| Dataset | Synthetic only: one `standard`-preset site (owner, editor, verifier, viewer members), one foreign site (owner only), one `minimal`-preset site (editor). Task actors are bound to the session users (editor = executor, verifier = designated verifier) |
| Evidence | `tests/s6-integrated-validation.test.mjs` (8 tests, all passing locally), plus the perimeter suites named per scenario |

## Results

| # | Scenario | Outcome | Evidence (observed) |
|---|---|---|---|
| A | Start of shift | **Pass (API level)** | Subtest `A - start of shift`: task created and listed for the site; diary entry recorded with plan, actual, impediments and `next_step`; dashboard answers 200 with progress/deviation sections and no claims section (impacts off); exceptions answer 200 and carry no foreign site identifier. The rendered Today screen and its screenshots (1440/390) were not exercised: see manual remainder |
| B | Work coordination | **Pass (API level)** | Subtest `B - coordination`: deviation created via `POST /api/deviations` while impacts is off for the editor, listed afterwards, counted as open on the dashboard, and audited (`audit_events` row for the site). Task transitions `in_progress → blocked (reason) → in_progress` keep their events |
| C | Verification and closure | **Pass (API level)** | Subtest `C - verification`: executor submits (`to_verify`); the editor closing their own submission is refused `403 FORBIDDEN` (only the designated verifier or an owner may verify); the verifier rejects back to `in_progress` with a note (`reject`); resubmission without attached evidence is refused `422 TASK_CLOSURE_EVIDENCE_REQUIRED`; after attaching evidence the verifier closes (`verify`, evidence id on the event); reopening requires a reason (`400 REASON_REQUIRED` without one) and records `reopen`. Full action history: `create, start, block, resume, submit, reject, submit, verify, reopen`. UI wording ("internal verification" vs formal acceptance, IT/EN texts) was not inspected in a browser |
| D | Handover | **Pass (API level)** | Subtest `D - handover`: dossier, revision and place reference created as editor; publish freezes the revision (`published`, SHA-256 `content_hash`); adding a reference afterwards is refused `409 HANDOVER_REVISION_IMMUTABLE`; a viewer can read the published dossier. Export rendering and the absence of disabled-module sections in the exported dossier were not inspected |
| E | Offline work | **Pass (API level); browser part Not tested** | Subtest `E - sync replay`: the same task create sent twice with the same `Idempotency-Key` returns the original row and creates exactly one task; a duplicate diary slot is refused `409 DUPLICATE_DIARY` and the original entry is unchanged. The browser queue itself (IndexedDB, Background Sync, reconnect on a real device) is covered by `tests/offline.test.mjs` with a mocked IndexedDB, but no real browser/device offline session was run for S6 |
| F | Mobile | **Not tested** | No browser or device run in this card. Layout at 390×844 / 320×568, touch targets, keyboard behaviour, destructive-action adjacency and deep-links to disabled modules remain manual (perimeter suites such as `tests/mobile-tables-sort-ui.test.mjs` cover static aspects only). Physical-device run sheet prepared at `docs/iphone-acceptance-procedure.md` (to be executed on a real iPhone; this outcome is unchanged) |
| G | Roles and authorisations | **Pass (API level)** | Subtest `G - roles`: viewer reads tasks (`200`) but task creation and transitions are refused (`403`); verifier reads the task; the foreign site answers `404 SITE_NOT_FOUND` on the task list and does not appear in the editor site list, and no foreign payload contains our task. The full role × endpoint matrix remains `tests/cross-site-matrix.test.mjs` |
| H | Module separability | **Pass (API level)** | Subtest `H - preset and module toggles`: with impacts off, `GET /api/cost-impacts` is `403 MODULE_FORBIDDEN` while dashboard (`claims: null`) and report (no claims section) still answer 200 on the same dataset; re-enabling impacts restores the endpoint and the claims section. On the `minimal` preset, tasks answer 200 while deviations and dashboard answer `403 MODULE_FORBIDDEN`. HSE answers 403 for every role on the standard site (S5 exclusion). The full preset × endpoint matrix remains `tests/separability-baseline.test.mjs` and `tests/hse-exclusion.test.mjs` |

## Anomalies and severity

No defect was found. Outcome: **Pass** for the automatable parts above,
**Not tested** for the browser/device parts; nothing is declared Pass
without the observed evidence listed in the table.

Three documented behaviours were confirmed while composing the chain and
are worth knowing for G4 (observations, not defects):

- Places are owner-writable (`placeWriteRoles`); an editor drafting a
  handover must reference places created by the owner.
- A backdated diary entry (older than 7 days) is owner-only and requires a
  recording motivation; the duplicate-slot check runs after that gate.
- At HTTP level the verifier separation is session-bound: the executor
  (editor) attempting to close returns `403 FORBIDDEN`, whereas the
  repository-level name check returns `409 VERIFIER_REQUIRED`
  (`tests/repository.test.mjs`).

## Manual remainder for the owner (G4)

1. **Real device (F):** smartphone run at 390×844 and 320×568 — navigation,
   readability, keyboard, critical actions, deep-link to a disabled module
   (expect a denied-permission state, not data).
2. **Browser offline (E):** disable the network in a real browser, queue a
   task/diary/photo, reconnect, and confirm single confirmation, a clear
   conflict message, and no duplicate after sync.
3. **Rendered screens (A, C, D):** Today at 1440 and 390 against the
   expected row list; verification labels in IT and EN (no "acceptance"
   wording for internal verification); handover export sections for
   disabled modules absent, with the residual activities and deviations of
   this chain visible.
4. **Screenshots** for A/F as D8 evidence, distinguishing emulated from
   physical device.

## Regression perimeter run for this card

- `node --test tests/s6-integrated-validation.test.mjs` — 8 pass.
- `node --test tests/separability-baseline.test.mjs tests/hse-exclusion.test.mjs tests/cross-site-matrix.test.mjs tests/offline.test.mjs` — 83 pass, 1 skipped (PostgreSQL-only), 0 fail.

The complete suite is left to CI per the T-01 policy.
