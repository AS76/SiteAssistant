# Handover areas: state and conditions on the field

Status: **implemented in the repository** (C-11). No migration: this increment
adds no table and no column, and it reads the model of C-08, C-09 and C-10. The
presence of the code in the repository does not attest that it is deployed in any
environment; the truth about an environment is what that environment runs, and
for the schema `select max(version) from app.schema_migrations`.

The view answers one question per area: **may this area be used now, and under
which conditions**. It is a read surface, not a decision: nothing on this page
records, renews, suspends or revokes anything, and it never derives a release from
a historical decision.

## 1. One resolver, not two

There is **one** effective-state resolver, the C-09 `effectiveReleaseState`, and
**one** coverage resolver, `releaseDecisionCoverage` (extracted from C-10 so that
the execution links and this view read the same function). The areas view composes
them and adds no third rule:

- the **state** is the C-09 state of the dossier that records the area, recomputed
  at every call from the latest decision, its validity and its suspension and
  revocation events;
- the **coverage** says whether the governing decision covers that exact area
  (`perimeter`, `declared_use`, `outside_perimeter`, `revision_without_area`,
  `no_decision`);
- the **display state** is a grouping of the two, and the reason is always shown
  next to it.

An area the decision does not cover is **not released by it**, exactly as a
dependent transition of C-10 is refused.

## 2. The four states

| Display state | C-09 state and coverage | Reason shown |
| --- | --- | --- |
| `not_released` | no decision | `no_decision` |
| `not_released` | the governing decision says `not_released` | `decision_not_released` |
| `not_released` | `revoked` | `revoked` |
| `not_released` | `unverifiable` (`revision_not_current`, `content_changed`, `revision_missing`, `validity_unreadable`) | `unverifiable`, with the basis |
| `not_released` | a release whose recorded perimeter does not name the area | `outside_perimeter` |
| `not_released` | a release whose released revision no longer records the area | `revision_without_area` |
| `suspended_or_expired` | an active `suspension` | `suspended`, with the end of the suspension |
| `suspended_or_expired` | a release whose validity lapsed (`not_released` + `expired`) | `expired`, with the instant of expiry |
| `released_with_restrictions` | `released_with_restrictions` covered by the perimeter | `perimeter` or `declared_use` |
| `released_for_defined_use` | `released_for_defined_use` covered by the perimeter | `perimeter` or `declared_use` |

The state vocabulary of the view is exactly these four values because the card
asks for four; `suspended_or_expired` groups two facts that have the same
consequence on site. The payload also carries the closed C-09 `effective_state`
(`revoked` and `unverifiable` included) and the `basis`, so the interface never
has to guess why a state was grouped, and a revocation or a lapsed validity is
never presented as usable.

A display state and a score are different things: the view has no percentage, no
"safety index" and no colour-coded traffic light. The state is a text badge and
the explanation is a sentence.

## 3. Which areas are listed

| Rule | Behaviour |
| --- | --- |
| Perimeter | The areas of the **latest issued revision** of each dossier of the site: `handover_revision_refs` of kind `place`, `asset`, `document` and `evidence`. |
| Drafts | A draft revision is never a perimeter and is never listed. |
| Superseded release | A published revision superseded by a **draft** stays listed (it is the last issued perimeter) and C-09 reports its release `unverifiable`: hiding it would be silence about an area that must not be used. |
| Several dossiers | An area recorded by two dossiers produces two rows, one per dossier. The view never averages two decisions into one permission. |
| Snapshots | The label, the status and the position are the ones frozen in the revision: a later rename of a place does not rewrite the area of an issued revision. |

## 4. Permissions and isolation

| Element | Rule |
| --- | --- |
| Site | The areas of one site; a site the caller is not a member of is `403 FORBIDDEN`, and an area of another site is indistinguishable from a non-existent one. |
| Role | The handover reader roles (`owner`, `editor`, `verifier`, `viewer`). The view adds no authorisation of its own. |
| Places and assets | The frozen label is read through the site role, as the ordinary routes read it: neither register has a module of its own today, and the gap is declared rather than papered over. |
| Documents and evidence | A reference is an attachment, and the **attachment authorization itself** decides: the same `attachmentRecord` the dossier revision and the attachment endpoints use, so the module of the owner (`tasks`, `diary`, `hse`, `deviations`, `sites`) **and** the role the attachment requires. An HSE event or inspection evidence is reserved to the HSE read roles (`owner`, `editor`, `verifier`, `demo_user`) even when the caller has the `hse` module: module access alone never exposes it. When either check fails the area is **omitted**, never shown with an empty label, and it is not counted. |
| Reserved text | Conditions, measures, intended users, residual actions and the reasons of a suspension or a revocation are returned only to the roles that can record a decision (`owner`, `editor`, the demo role) **and** to the audience the decision itself names (`users`, by site role or by account): whoever the release is addressed to has to know the conditions it must apply. Nothing new is invented — the audience is already recorded by C-08. The state, the expiry, the instant of a revocation and the suspension end are never reserved: a field user must know that the area must not be used. |
| Aggregates | The counts by state are computed on the rows the caller receives. There is no total of hidden areas, so an aggregate cannot reveal an area, a condition or a decision the caller may not read. |
| No cache | Every read recomputes the state. The response reports `computed_at`, and the interface states that the state is not stored on the device and cannot be verified offline. |

The reservation is narrower than the office dossier page, where every reader can
read the release history. The areas view is a **field** surface, seen on a phone
and possibly over a shoulder: it shows the state to whoever must obey it, and the
operational text only to the roles responsible for the decision and to the
audience the decision addresses. A reader outside both still sees *why* the area
is not usable at the level of the state — `revoked`, `expired`, `unverifiable`,
`outside_perimeter` — without the reserved wording.

## 5. API

| Method and path | Purpose |
| --- | --- |
| `GET /api/sites/:site/handover/areas` | The areas of the site with the effective state, the reason and — when authorised — the restrictions. |

Response:

```json
{
  "site_id": "00000000-0000-0000-0000-000000000000",
  "computed_at": "2030-02-01T11:00:00.000Z",
  "areas": [
    {
      "kind": "place",
      "ref_id": "00000000-0000-0000-0000-000000000000",
      "label": "Area label frozen in the revision",
      "ref_status": "active",
      "dossier_id": "00000000-0000-0000-0000-000000000000",
      "dossier_title": "Dossier title",
      "revision_id": "00000000-0000-0000-0000-000000000000",
      "revision_number": 1,
      "state": "released_with_restrictions",
      "reason": "perimeter",
      "effective_state": "released_with_restrictions",
      "basis": "verified",
      "expired": false,
      "expires_at": "2030-12-31T23:00:00.000Z",
      "revoked_at": null,
      "suspended_until": null,
      "restrictions_visible": true,
      "restrictions": {
        "conditions": "Use only with supervision.",
        "measures": "Daily check of the residual punch list.",
        "users": [{ "role": "verifier" }],
        "validity": { "until": "2030-12-31" },
        "validity_timezone": "Europe/Rome",
        "residual_actions": [{ "action": "Close the punch list", "responsibleUserId": "00000000-0000-0000-0000-000000000000" }],
        "events": []
      }
    }
  ],
  "counts": {
    "total": 1,
    "not_released": 0,
    "released_with_restrictions": 1,
    "suspended_or_expired": 0,
    "released_for_defined_use": 0
  }
}
```

`restrictions` is `null` when the caller is not authorised **and** when the area is
not covered by the governing decision: conditions describe a perimeter, and
attaching them to an area the decision does not cover would suggest conditions
that do not apply.

## 6. Interface

A new destination **Areas** (`#areas`, IT "Aree") sits in the Site section next to
Places, Assets and Handover. It reuses the panel and form primitives of the
handover pages and the design-system tokens; there is no new component library and
no new dependency.

- Each area is a card with the label, the dossier and the revision, the state
  badge, the sentence that explains the state, the expiry or the end of the
  suspension, and — when authorised — the recorded conditions.
- The counts per state are shown above the list and are read from the server
  response: the browser does not recompute them.
- The page states that the state is computed by the server at every request and
  is **not** verifiable offline. Offline, and when the call fails, the view shows
  that statement instead of the last known state: no stored copy is displayed.
  An explicit *refresh the state* control asks the server again; there is no
  polling and no optimistic update.
- **Losing the connection invalidates the open view.** The mount subscribes to the
  connectivity events of the browser: as soon as the device goes offline the
  displayed state is replaced by the "cannot be verified offline" statement, even
  when the view was opened online and no navigation happens, and a read still in
  flight can no longer repaint the state it read. When the connection comes back
  the view reads the state again.
- **Overlapping reloads cannot resurrect an older answer.** Reloads are not
  blocked; each read carries a generation, and only the most recent one may paint
  the success state or the error state. A response that reports a release cannot
  overwrite a newer response that reports a revocation, and a superseded failure
  cannot replace a newer state.
- Layout works on a phone and at a desk: the list is a grid of cards, the counts
  collapse to two columns and the condition grid to one column on small screens.
- Italian and English copy are part of the bilingual catalogue.

## 7. QR: deliberately deferred

The card allows a shared QR entry point only if a common resolver already exists
and can be reused without duplicating it. It does not: the repository has no
`identifiers` route, no label resolver, no `qrcode` dependency and no canonical
URN resolution (see [qr-identification-inventory.md](qr-identification-inventory.md),
whose Q1 phase is not implemented). Implementing the QR here would mean writing a
**second** resolver, which the card forbids.

The QR is therefore a future increment: it will resolve the canonical payload into
an entity and open the record in the owning module, and it will read the state
through `listHandoverAreas` — not through a new one. This increment leaves the
page ready for that entry point and nothing more.

## 8. Acceptance criteria UX01 and R01

`tests/c11-handover-areas.test.mjs` runs on SQLite, PGlite and, through
`DB_DRIVER=pg`, on the real PostgreSQL service in CI;
`tests/c11-handover-areas-ui.test.mjs` covers the bilingual interface.

- **UX01** — the view shows the effective state, the restrictions and the
  conditions of a restricted release: state, reason, conditions, measures,
  intended users, validity with the frozen time zone, residual actions and expiry.
  An area outside the recorded perimeter is `not_released` with
  `outside_perimeter` and carries no conditions. A decision with no perimeter
  covers the areas of its own revision (`declared_use`). A dossier with no
  decision is listed and refused, a draft is never listed. A `verifier` and a
  `viewer` outside the audience the decision names see the same state but receive
  no conditions, no measures, no residual actions and no reason of an event: the
  reserved text is absent from the payload, not merely hidden in the page, while
  the audience the decision addresses reads the conditions it must apply.
- **R01** — a revocation changes the state to `not_released`/`revoked` at the next
  read, for every reader, while the revocation reason stays reserved; a release
  one second before its expiry is still released, one second after is
  `suspended_or_expired`/`expired` with the expiry instant; a suspension shows
  `suspended_or_expired`/`suspended` and returns to the recorded outcome when it
  ends; a released revision superseded by a draft is `unverifiable`
  (`revision_not_current`) and the area stays listed. A caller denied the module
  of a document attachment neither receives the area nor counts it, while a caller
  who may read it keeps the same row and label; an HSE event or inspection
  evidence is omitted for a caller the attachments already exclude even when that
  caller has the `hse` module, and is listed with its frozen filename for an HSE
  reader and for an HSE reader who then loses the module. Cross-site reads are
  refused, the counts of one site never include another site's areas, and the sum
  of the per-state counts always equals the returned total. On the interface,
  losing the connection after the mount — including with a read in flight — leaves
  the state unverifiable instead of showing the last release, and of two
  overlapping reloads only the most recent one paints, in both directions
  (release after revocation, failure after success).

## 9. Conservative choices and out of scope

- The four display states are a grouping, never a new vocabulary: the payload
  keeps the closed C-09 state and the basis, and the reason names an expiry, a
  revocation or an unverifiable basis instead of hiding it inside
  `not_released`.
- An area the decision does not cover is refused, not "released with fewer
  conditions".
- A revoked or superseded dossier stays visible: an area that must not be used is
  a fact the field needs, and removing it would be silence.
- The counts are computed after the permission filter; there is no separate total
  of denied areas.
- Conditions are reserved to the roles that record a decision and to the audience
  the decision itself names; the audience is read from the decision, not inferred
  and not configured separately. The divergence with the office dossier page,
  which shows the history to every reader, is declared and intentional.
- Out of scope: recording, renewing or revoking a release from this view (the
  decision stays in C-08/C-09); a per-area write action; the QR entry point (see
  section 7); offline consultation (the state is not cacheable by design);
  aggregations across sites; and any progress or "safety" score.
