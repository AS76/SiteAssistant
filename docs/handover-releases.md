# Handover release decisions

Status: **implemented in the repository** (C-08, migration 078; C-09 effective
state, migrations 079 and 080; C-10 execution links, migration 081; C-11 field
view of the areas, no migration). The presence of the migration in the
repository does not attest that it has been applied in any environment; the
truth about an environment is `select max(version) from app.schema_migrations`.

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
Revocation and suspension are recorded as separate events over the same history
and never edit the decision (section 10).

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

The effective state introduced in C-09 has its own suite, described in
section 14.

## 9. Out of scope

- Automatic promotion of the dossier, the revision or the attestations.
- Legal, contractual or regulatory conformity.
- Extending, renewing or editing a decision: a later decision is a new row.

## 10. Effective release state (C-09)

The **effective state** answers a different question from the decision history:
what may be used *now*. It is computed on the server at every read from three
inputs and it is never cached:

1. the latest recorded decision of the dossier (by `decided_at`, then `id`);
2. its validity (`validity.until` or `validity.indefinite`);
3. the `suspension` and `revocation` events appended to that decision.

| State | When |
| --- | --- |
| `not_released` | No decision exists, the latest decision says `not_released`, or the validity of a release has lapsed. |
| `released_with_restrictions` | The latest decision is `released_with_restrictions`, its validity holds, and no active suspension or revocation applies. |
| `released_for_defined_use` | The latest decision is `released_for_defined_use`, under the same conditions. |
| `suspended` | An active suspension applies to the decision. |
| `revoked` | A revocation applies to the decision. |
| `unverifiable` | The server cannot state that the dossier is released (see section 12). |

The response is
`{ site_id, dossier_id, state, decision, expiresAt, expired, basis, revoked_at,
suspended_until, events }`:

- `decision` is the latest decision exactly as recorded, or `null`;
- `expiresAt` is the instant the validity lapses (section 11) or `null`;
- `expired` says whether that instant has passed;
- `basis` is `verified`, `no_decision`, `revision_not_current`,
  `content_changed`, `revision_missing` or `validity_unreadable`;
- `revoked_at` and `suspended_until` repeat the active event, or `null`;
- `events` lists the events of the governing decision, newest first.

The decision row itself is never modified: the history keeps the original
outcome, the original validity and the original deciding account.

## 11. Validity, expiry and the completion date

The decision records a **calendar day**, not an instant. A release `until
2030-12-31` covers that whole day in the time zone of the site that recorded the
decision, and expires at the first instant of the following local day, which is
returned as `expiresAt` (for example `2030-12-31T23:00:00.000Z` in
`Europe/Rome`, `2030-03-31T22:00:00.000Z` when summer time is already in force).

The zone is **frozen with the decision**: `release_decisions.validity_timezone`
is written when the decision is recorded (migration 080, backfilled from the site
for the decisions already present) and the effective state reads that value, not
the current site time zone. Moving the site to another zone therefore does not
move the expiry of a past release; only decisions recorded after the change use
the new zone. The recorded zone is returned inside `decision.validity_timezone`.

The boundary is computed from the offsets in force around the following local
midnight. On the rare days where a daylight-saving change removes the local
midnight (for example `Asia/Beirut` on 2026-03-29, where the clock jumps from
23:59 to 01:00), the expiry is the **first existing instant of that day**
(`2026-03-28T22:00:00.000Z`), never the previous 23:00 local and never an hour
later: the declared day is not shortened and the boundary does not oscillate
between the two candidate offsets.

- No implicit extension: once `expiresAt` has passed, the state is
  `not_released` with `expired: true`. Nothing renews a decision.
- No automatic promotion: a lapsed restricted release does not become an
  unrestricted one, and an expired release never regains effect.
- `validity.indefinite` has no `expiresAt`; only an explicit suspension or
  revocation ends it.
- A validity the server cannot read as a calendar day, or a recorded time zone
  the platform does not know, is `unverifiable` (`validity_unreadable`), never an
  indefinite release.
- The dossier **completion date** (`completion_due` of the revision) is a
  different fact: it is when the dossier work must be complete, it is not the
  release validity and the state never reads it. The revision's `valid_until` is
  the document's own validity, also distinct from the decision's.

## 12. Suspension, revocation and what cannot be verified

A `suspension` or a `revocation` is appended to **one** decision, with a mandatory
`reason`, the recording account and the instant. The decision and its basis stay
untouched.

| Rule | Effect |
| --- | --- |
| Only the decision that currently governs the release can be suspended or revoked | `409 RELEASE_DECISION_NOT_CURRENT` |
| A decision with outcome `not_released` cannot be suspended or revoked | `409 RELEASE_NOT_RELEASED` |
| A suspension may declare `suspended_until` (an instant, in the future); `null` means open-ended | An ended suspension no longer applies; the recorded outcome resumes unchanged |
| Overlapping suspensions are one state | Any active open-ended suspension keeps `suspended_until: null` (indefinite); otherwise the latest end among the active suspensions is reported |
| A suspension never extends the validity and never widens the outcome | The state returns to the recorded outcome, restrictions included |
| A revocation is immediate and terminal | `409 RELEASE_ALREADY_REVOKED` on a second revocation or on a suspension of a revoked decision |
| A revocation requires a recent password confirmation (5 minutes) | `401 REAUTHENTICATION_REQUIRED` |
| Reader roles (`owner`, `editor`, `verifier`, `viewer`) can read the state | A `verifier` or `viewer` cannot suspend or revoke: `403 FORBIDDEN` |
| The writer roles (`owner`, `editor`, demo role) suspend and revoke | Same perimeter as recording a decision |

The effective state is `unverifiable`, never a release, when the recorded basis
can no longer be checked:

- `revision_not_current` — a newer revision was published, so the decision
  describes content the dossier no longer carries;
- `content_changed` — the revision hash no longer matches the hash the decision
  recorded;
- `revision_missing` — the revision named by the decision is gone;
- `validity_unreadable` — the stored validity is not a calendar day the server
  can interpret (the database only checks the shape of the value).

A revocation stays `revoked` even after the basis drifts, because an explicit act
of authority over the release does not depend on the revision content. The
interface must state `unverifiable` — also when the state cannot be read at all
(network or server failure) — and must never fall back to the last known
decision.

## 13. API and interface for the effective state

| Method and path | Purpose |
| --- | --- |
| `GET /api/sites/:site/handover/dossiers/:dossier/release-state` | Effective state, recomputed at every call |
| `POST /api/sites/:site/handover/dossiers/:dossier/release-state/events` | Records a `suspension` or a `revocation` and returns the new state |

Request body of the event:

```json
{
  "kind": "suspension",
  "decisionId": "00000000-0000-0000-0000-000000000000",
  "reason": "Safety finding under verification.",
  "suspendedUntil": "2030-02-01T12:00:00.000Z"
}
```

`suspendedUntil` is a UTC instant with milliseconds and is accepted only for a
suspension; omitting it records an open-ended suspension. `kind` accepts only
`suspension` and `revocation`; any other value or an unsupported field is a
`400 VALIDATION_ERROR`.

The interface shows the effective state as a badge above the decision history,
with the validity, the expiry, the recorded events (kind, reason, end of the
suspension, recording account, instant) and the reason when the state is not
verifiable. The suspension and revocation forms are offered only to a writer
role, only for a decision that released something and never on a revoked
release; the revocation form asks for the password confirmation. Italian and
English copy are part of the handover section.

## 14. Tests of the effective state

`tests/handover-state.test.mjs` runs on SQLite, PGlite and real PostgreSQL:

- **H05** — a validity holds through its last calendar day and lapses exactly at
  the next local midnight: one second before the instant the release is still in
  force, one second after it is not, including a release that ends on a
  daylight-saving change.
- **H06** — an expired release is not extended; a revocation recorded after the
  expiry applies at the same instant; the following decision governs the state
  and the previous one can no longer receive events.
- **H07** — two suspensions coexist, each ends at its declared instant, the
  recorded outcome resumes unchanged, a revocation by the authority is immediate
  and terminal, a reader cannot revoke and a revocation without a recent
  confirmation is refused.
- **H10** — a dossier without a decision is `not_released` with `decision: null`,
  an unknown decision is `404`, and a dossier addressed through another site is
  `422 CROSS_SITE_REFERENCE`.
- The frozen time zone (a decision recorded in `Europe/Rome` keeps its expiry
  after the site moves to `America/New_York`), the local midnight removed by a
  daylight-saving change (`Asia/Beirut`, 2026-03-29) and overlapping
  suspensions (open-ended plus bounded, and two bounded ends).
- The unverifiable basis (`revision_not_current`, `content_changed`), the
  append-only triggers and the audit event of the state event.

`tests/handover-state-ui.test.mjs` covers the badge, the event history, the
conditional forms and the wording used when the state is not verifiable.

## 15. Conservative choices recorded for C-09

- The validity of a decision is a calendar day read in the time zone frozen with
  the decision (`release_decisions.validity_timezone`), and the expiry is the
  first instant of the next local day. The boundary is computed from the offsets
  in force around that moment, so a daylight-saving change does not shorten or
  lengthen the declared day; when the change removes the local midnight, the
  first existing instant of the day is used.
- The zone is frozen because a calendar day is only meaningful in one zone: an
  owner changing the site time zone must not move the expiry of decisions that
  already existed. The migration backfills the current site zone and then the
  value is written by every new decision.
- An expired release is reported as `not_released` with `expired: true` rather
  than as a state of its own, because the state vocabulary is closed. The
  interface names the lapse, so `not_released` never hides a release that simply
  ran out.
- A suspension that reaches its declared end stops applying; the state returns to
  the recorded outcome, restrictions included. This is not a promotion: an
  explicit outcome is resumed, nothing is widened, and the suspension stays in
  the history.
- Overlapping suspensions are aggregated, never resolved by the newest event: an
  active open-ended suspension makes the state indefinite, otherwise the latest
  end applies. Showing the end of the newest event would announce an earlier
  resume than the recorded holds allow.
- Events can be appended only to the decision that currently governs the
  release. Suspending a superseded decision would record a fact with no effect,
  so it is refused.
- A revocation requires a recent password confirmation although C-08 did not
  require one for the decision itself: this closes the open point left by C-08
  for the act that removes a release rather than recording one.
- The basis of the decision is re-checked at every read. A release whose revision
  is no longer current is `unverifiable`, not `released`: the decision still
  describes the content it released, but not the dossier as it is now.
- No cache: every read recomputes the state from the database, and the interface
  makes no optimistic assumption while the call is pending or after it fails.

## 16. Execution links (C-10)

The scope a decision covers is connected to execution by typed links to WBS
nodes, tasks and deviations (migration 081). A link declares that one explicit
transition needs a valid release; it is a prerequisite, not an authorisation. The
dependent check reads the effective state of section 10 at every call, never a
cache, and a progress value never records, renews or satisfies a release. See
[handover-execution.md](handover-execution.md).

## 17. Areas on the field (C-11)

The field view of the areas answers, for every area of the latest issued revision
of each dossier, whether it may be used now and under which conditions. It adds no
resolver: it reads the effective state of section 10 and the coverage shared with
C-10, groups the result into four display states (`not_released`,
`released_with_restrictions`, `suspended_or_expired`,
`released_for_defined_use`) and always shows the reason next to the state. A
revocation, a lapse and an unverifiable basis change the shown state at the next
read; the conditions and the reasons of an event are reserved to the roles that
record a decision. The counts are computed on the rows the caller may read, and a
dossier whose released revision was superseded stays listed as `unverifiable`
rather than disappearing. See [handover-areas.md](handover-areas.md).
