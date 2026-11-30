# Handover release decisions

Status: **implemented in the repository** (C-08, migration 078). The presence of
the migration in the repository does not attest that it has been applied in any
environment; the truth about an environment is `select max(version) from
app.schema_migrations`.

A release decision states explicitly whether an area of a handover dossier may be
used, and under which conditions. It is a separate act from the dossier state:
publishing a revision, attesting it, or recording a decision never changes the
revision status and never promotes anything automatically. The decision is not a
declaration of regulatory or contractual compliance; that remains an external
decision the software does not take.

## 1. The three outcomes

| Outcome | Meaning |
| --- | --- |
| `not_released` | The dossier is not released for use. |
| `released_with_restrictions` | The dossier may be used only inside the recorded conditions and perimeter. |
| `released_for_defined_use` | The dossier is released for the use declared in the revision (`intended_use`). |

The decision is append-only history: a later outcome is recorded as a new row.
Revocation and suspension are **not** part of this increment; they arrive in
C-09 as further decisions over the same recorded history.

## 2. Mandatory data for a restricted release

For `released_with_restrictions` the following are mandatory, verified and
refused as a whole when one is missing:

| Element | Rule |
| --- | --- |
| Conditions | Non-empty text (max 10 000 characters). |
| Measures | Non-empty text (max 10 000 characters). |
| Perimeter | At least one area (`place`, `asset`, `document` or `evidence`) that the revision actually contains. |
| Users | At least one site role or explicit account authorised to use the released dossier. |
| Validity | An end date (`validity.until`) or an explicit indefinite duration (`validity.indefinite`). Exactly one of the two. |
| Residual actions | At least one action with the account responsible for it; every responsible account must be a member of the site. |

For `not_released` and `released_for_defined_use` the restriction fields are
optional; when supplied they are validated with the same rules.

## 3. Basis of the decision

A decision always refers to one exact revision and to valid C-07 attestations:

- the revision must exist, belong to the dossier and to the same site;
- it must be the **current published** revision of the dossier;
- it must carry the complete number of required attestations (default 1) and
  every attestation must still match the frozen revision content hash;
- each perimeter entry must be an area recorded in that revision;
- each named role or account must be authorised on that site.

The audit event repeats the attestation identifiers the decision relied on, so
the basis stays readable even after later revisions are superseded.

## 4. Rejections

| Condition | Result |
| --- | --- |
| Missing or blank conditions, measures, perimeter, users, validity or residual actions for a restricted release | `400 incomplete_restrictions` |
| Missing, incomplete or altered attestations; draft or superseded revision | `409 invalid_attestations` |
| Perimeter names an area the revision does not contain, or repeats one | `422 invalid_perimeter` |
| Role outside the release vocabulary, or account not a member of the site | `403 unauthorized_role` |
| Revision, dossier or site addressed through another site | `422 CROSS_SITE_REFERENCE` or `404` |
| Unknown outcome or unsupported field | `400 VALIDATION_ERROR` |

The four rejection codes are written in lower case as specified for C-08; they
are distinct from the upper-case codes used elsewhere in the API.

## 5. Immutability and audit

- `release_decisions` is append-only: database triggers reject `UPDATE` and
  `DELETE` in both dialects (and `TRUNCATE` on PostgreSQL).
- Each creation appends an audit event with `entity_type = 'handover_release'`
  and `action = 'create'`. The event contains the recorded decision and the
  attestation basis; it is never rewritten.
- The decision records `decided_by_id` and `decided_at`; the account must hold
  the handover writer role on the site (`owner`, `editor` or the demo role), as
  for the other handover write endpoints.

## 6. API and interface

| Method and path | Purpose |
| --- | --- |
| `POST /api/sites/:site/handover/dossiers/:dossier/releases` | Records a decision |
| `GET /api/sites/:site/handover/dossiers/:dossier/releases` | Lists the decisions, newest first, with `latest` |
| `GET /api/sites/:site/handover/dossiers/:dossier/releases/latest` | Latest decision, or `404 RELEASE_DECISION_NOT_FOUND` |

Request body:

```json
{
  "outcome": "released_with_restrictions",
  "revisionId": "00000000-0000-0000-0000-000000000000",
  "conditions": "Use only with supervision.",
  "measures": "Daily check of the residual punch list.",
  "scope": [{ "kind": "place", "id": "00000000-0000-0000-0000-000000000000" }],
  "users": [{ "role": "verifier" }, { "userId": "00000000-0000-0000-0000-000000000000" }],
  "validity": { "until": "2030-12-31" },
  "residualActions": [{ "action": "Close the punch list", "responsibleUserId": "00000000-0000-0000-0000-000000000000" }]
}
```

`validity` accepts `{ "until": "YYYY-MM-DD" }` or `{ "indefinite": true }`.

The interface shows every recorded decision as history of the dossier, labelled
with the revision it refers to and marked as the current revision or as a
historical one; a decision is never presented as the outcome of a different
revision. Each entry shows the whole recorded package — conditions, measures,
perimeter, intended users, validity, residual actions with their responsible
accounts, deciding account and instant — and offers the conditional form
(IT/EN) only for a published revision to a writer role. It reuses the bilingual
handover section and the existing error messages.

## 7. Conservative choices recorded for C-08

- The perimeter must reference areas already recorded in the revision. A free
  text perimeter is not accepted, because it cannot be verified.
- Only the current published revision can carry a decision; a superseded
  revision keeps its historical decisions but cannot receive new ones.
- The audience vocabulary is `owner`, `editor`, `verifier` and `viewer`. The
  simulated demo role and unknown roles are rejected as `unauthorized_role`.
- Residual-action owners are site accounts, not free text, so the responsibility
  is verifiable; registry persons without an account are not accepted.
- The server does not require a re-authentication for a decision (unlike an
  attestation), because the specification does not ask for it. This is an open
  point for C-09.

## 8. Tests

`tests/handover-releases.test.mjs` runs on SQLite, PGlite and real PostgreSQL:

- **H01** — a restricted release with missing conditions, measures, perimeter,
  users, validity or residual actions is refused with `incomplete_restrictions`
  and nothing is stored.
- **H02** — the decision is refused when the revision is not the current
  published one, carries no attestations, carries fewer than required, or is
  superseded.
- **H08** — a perimeter outside the revision and an unauthorised role or account
  are refused with `invalid_perimeter` and `unauthorized_role`.
- Happy paths for the three outcomes, the audit basis, the dossier status left
  unchanged and the append-only triggers.

## 9. Out of scope

- Revocation, suspension and any change of an existing decision (C-09).
- Automatic promotion of the dossier, the revision or the attestations.
- Legal, contractual or regulatory conformity.
