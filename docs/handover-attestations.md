# Handover attestations and revocable operational authority

Status: **implemented in the repository** (C-07, migration 077). The presence of
the migration in the repository does not attest that it has been applied in any
environment; the truth about an environment is `select max(version) from
app.schema_migrations`.

An attestation records that a named person, acting with a declared and verified
operational authority, declared something about **one exact published revision**
of a handover dossier. It is an internal declaration: it is **not** a digital
signature, a qualified electronic signature, or a legal certification. Legal
validity remains an external decision that this feature does not take.

## 1. What is recorded

| Element | Rule |
| --- | --- |
| Revision binding | The dossier id, revision id, revision number and the revision `content_hash` are stored with the attestation. A different revision or a different hash is rejected. |
| Text and instant | Non-empty text (max 5000 characters) and the server instant are stored once. |
| Account | The authenticated account that performed the request. |
| Person | The registry person linked to that account on the site, plus the affiliation company active at the instant (the organisation snapshot). |
| Authority | The registry operational authority (`executor` or `verifier`) in force at the instant, its validity interval and revision, and the delegation used, if any. |
| Application role | The site membership role, kept distinct from the operational authority. |
| Re-authentication | The session instant recorded after a successful password confirmation. |
| Fingerprint | A SHA-256 digest over the canonical record, recomputed on read and exposed as `hash_valid`. |

Account, person and operational authority are three different things:

- an **account** authenticates the request;
- a **person** is the site-local identity in the registry, and may exist without
  an account;
- an **operational authority** is a dated, revocable registry role, optionally
  delegated by another person. It never changes the application membership.

## 2. Configuration

The number of required attestations is configured per revision
(`handover_attestation_requirements`, 1 to 20, default 1) and can only change
before the first attestation of that revision. A superseded revision keeps its
recorded requirement, so the completion state of historical attestations never
changes retroactively.

## 3. Rejections

| Condition | Result |
| --- | --- |
| Draft revision | `409 ATTESTATION_REVISION_NOT_PUBLISHED` |
| Superseded revision | `409 ATTESTATION_REVISION_SUPERSEDED` |
| Content hash differs from the frozen revision | `409 ATTESTATION_REVISION_CHANGED` |
| Expired, revoked or insufficient authority; unverified identity; missing registry module access | `403 REGISTRY_AUTHORITY_REQUIRED` or `403 MODULE_FORBIDDEN` |
| Delegation that is not active, belongs to another role or another recipient | `403 REGISTRY_AUTHORITY_REQUIRED` |
| Same person attesting the revision twice | `409 ATTESTATION_DUPLICATE` |
| Required number already reached | `409 ATTESTATION_SET_COMPLETE` |
| Revision, dossier or authority from another site | `422 CROSS_SITE_REFERENCE` or `404` |
| No recent re-authentication (window of 5 minutes) | `401 REAUTHENTICATION_REQUIRED` |
| Wrong password on re-authentication | `401 REAUTHENTICATION_FAILED` |

Attesting requires the `registry` module for the authority check. Reading the
attestations of a handover revision follows the handover reader roles; the list
of authorities available to the caller is only returned when the caller also has
the `registry` module.

## 4. Immutability, retries and audit

- `handover_attestations` is append-only: database triggers reject `UPDATE` and
  `DELETE` in both dialects.
- Creation uses `Idempotency-Key`; an identical retry returns the stored
  response and creates nothing new, while a retry is still re-authorised, so a
  revoked or expired authority cannot be resurrected by replaying a key.
- Creation appends an audit event (`entity_type = 'handover_attestation'`). The
  attestation rows and their audit events are snapshots: renaming a person,
  changing a company, or revoking the authority afterwards leaves them unchanged.

## 5. API

| Method and path | Purpose |
| --- | --- |
| `POST /api/auth/reauthenticate` | Confirms the account password, records the session instant and rotates the session bearer |
| `GET /api/sites/:site/handover/dossiers/:dossier/revisions/:revision/attestations` | Attestation set, requirement, recorded attestations and authorities available to the caller |
| `POST …/attestations` | Records one attestation (idempotent when `Idempotency-Key` is supplied) |
| `PUT …/attestation-requirement` | Sets the required number of signatories before the first attestation |

## 6. Acceptance criteria H03/H04

The external H03/H04 criterion definitions were never recovered into the
repository. As recorded on the project board, the verifiable substitute is the
test table of the specification. In `tests/handover-attestations.test.mjs`:

- **H03** — authority validity and historical immutability: expired and revoked
  delegations, insufficient roles and unverified identities are rejected; the
  issued attestation and its audit event are unchanged after revocation; a retry
  cannot reuse revoked authority.
- **H04** — exact revision binding and isolation: the attestation stores the
  revision number and content hash; a different hash, a superseded revision, a
  draft revision, a cross-site revision or a foreign authority are rejected; the
  text, instant and fingerprint are never rewritten.

The same file runs on SQLite, PGlite and, through `DB_DRIVER=pg`, on the real
PostgreSQL service in CI; the interface is bilingual (IT/EN).

## 7. Release decisions (C-08)

The attestations are the basis of the explicit release decision described in
[handover-releases.md](handover-releases.md). A decision records one of three
outcomes — `not_released`, `released_with_restrictions` or
`released_for_defined_use` — and, for a restricted release, the conditions,
measures, perimeter, users, validity and residual-action owners. It never
changes the dossier or revision status.

## 8. Out of scope

- Contributions from external links and any second document registry.
- Automatic permission widening: an attestation never grants a role, a
  membership or an authority.
- Legal or contractual validity, which requires a separate explicit decision.
