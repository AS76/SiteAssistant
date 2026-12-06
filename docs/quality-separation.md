# Self quality check and independent verification

This page states what the product already separates, and what it does not
enforce yet. It is a map of existing mechanisms, not a new authorization design.

## Definitions

A **self quality check** is an assertion by the executing side. The supervisor
or executor states the state it believes an object has reached: a declared
percentage, a submitted task, a submitted inspection. It is evidence of a claim,
not evidence that the claim is true.

**Independent verification** is a decision by a different person who holds
review authority. It is recorded with its own author and instant on the same
object, and it never rewrites the declaration it reviews.

Imported state remains separate from both. A declaration or a verification does
not write back to the planning export or replace the imported value.

## Mechanisms in place

| Object | Self quality check | Independent verification | Source |
| --- | --- | --- | --- |
| Site Progress | Supervisor declares or redeclares a percentage | `owner`, `editor`, `site_manager` verify or reject; the author is refused with `PROGRESS_DECLARATION_SELF_VERIFY` | `server/progress-declarations.mjs` |
| Task | Executor submits `to_verify` with a note | Designated verifier or owner closes `to_verify`; the submitter cannot review it; the legacy non-session close path returns `VERIFIER_REQUIRED` | `server/repository.mjs` |
| HSE inspection | Performer submits the inspection | `REVIEW_ROLES` move `submitted` to `reviewed` with a note, then to `closed`; the submitter cannot review it (`SELF_REVIEW_FORBIDDEN`) | `server/hse-inspections.mjs` |
| Inspection finding | Addressee corrects the finding | `REVIEW_ROLES` move `corrected` to `verified` with a note, then to `closed`; the raiser and the corrector cannot verify it | `server/inspection-findings.mjs` |
| Audit trail | Each audited write appends an event in the same transaction | Readers reconstruct who did what and when; there is no update or delete path for events | `server/audit.mjs` |

A redeclaration returns the declaration to `declared` and clears the previous
verification: old numbers do not keep a verification nobody gave them. A task
or inspection keeps its own history and audit events, so the self-check and the
verification remain two facts with two authors.

`REVIEW_ROLES` today is `owner`, `verifier` and the simulated demo role. At task
creation the executor and verifier must differ, and a designated verifier must
hold a `REVIEW_ROLES` membership on the site. The formal acceptance of a task
also requires `REVIEW_ROLES` and the designated verifier or an owner.

## Who may correct what

- The declarer may redeclare; this is the correction path, and it creates a new
  version instead of editing the previous verification.
- The reconciler cannot be the author. This holds for owners too.
- On Site Progress, `owner`, `editor` and `site_manager` reconcile. The
  simulated demo role is included in the code but is not a production identity.
- A task is closed by its designated verifier or an owner. Formal acceptance
  follows the same designated-person rule.
- HSE reviews and finding verifications use `REVIEW_ROLES`, with the
  self-review exclusions stated above.
- A viewer never writes: the write paths reject the role, and the module gate
  still applies to every request.

Correcting a role assignment is a separate administrative act: the correction
supersedes the original row without changing it. It is not a performance
judgment and it is not a verification of work.

## Limits today

- The production gate is module-level in `server/module-access.mjs`. It reads
  site membership, explicit `member_module_access` rows and the site preset.
- Its decision does not use `site_role_assignments`, `role_templates` or
  `site_permission_overrides`. Role assignments are read only for the
  observational shadow comparison.
- `effectivePermissions()` in `server/repository.mjs` computes the cumulative
  template permissions, then applies explicit allow and deny overrides with
  their validity and supersession. It is used by tests only.
- An explicit deny is therefore **not yet enforced on HTTP requests**. It is
  evaluated only by `effectivePermissions()` in the test suite. The module gate
  remains the production decision until the separate authorization-engine
  slice (a8ff3876) lands.
- The role projection used for shadow comparison is observational. A shadow
  failure cannot change the legacy decision, and no shadow row grants access.

This page must be updated when denial enforcement reaches the request path. The
existing text is not a promise that the module gate is the final model.

## Non-goals

- No individual performance scoring, ranking or productivity judgement.
- No attribution of a supervisor's self-check to the Quality Manager.
- No claim that a declaration substitutes for an independent verification.
- No new authorization resolver, migration or enforcement change in this slice.
