# Audit trail

What is reconstructable today, what is not, and where each fact lives. This page
does not promise retention and does not replace the domain histories that
already exist.

## The append-only event log

`audit_events` holds one row per change:

| Column | Meaning |
| --- | --- |
| `id` | Event identity. |
| `site_id` | Site the change belongs to. |
| `entity_type`, `entity_id` | What changed. |
| `action` | `create`, `update`, `delete`, `read`, `move`, `archive`, `revoke`. |
| `at` | Instant the change was recorded, ISO-8601 in UTC. |
| `actor` | The user who made the change. |
| `changes` | Before/after per changed field, plus an optional note. |

Rows are appended inside the same transaction as the domain write, so a failed
write leaves no event and a committed write cannot be missing one. There is no
update or delete path for events.

`at` is the moment the change happened, not the moment the record was created:
for a record created and later edited, only the events describe the timeline.

### Layers, stated per event

A WBS node exists on two layers: the imported source row and the effective node
the app displays, which is the source merged with local overrides. An event
says which layer it compares, in `changes.note`:

- `manual` — a manual edit, compared on the **effective** node.
- `import:source` — an import, compared on the **raw source row**.
- `import:source-masked` — an import on a node that has a local override, so the
  displayed value may not move at all.

Without that label the same field looks like it changed twice, and the reader
cannot reconstruct what was on screen. Reading the module is a separate right:
a reader who cannot read the WBS module cannot read WBS events, in filtered and
unfiltered listings alike.

## Authentication activity and its pruning exception

`auth_events` records authentication activity — sign-in successes and failures,
passkey events, session and account lifecycle — and is a separate table from
`audit_events`. The privacy notice declares a 90-day retention for it, so
migration 110 gives the otherwise append-only table one narrow pruning path:
rows older than a cutoff that is itself at least 30 days old may be deleted,
and rows held by an open investigation are excluded.

One event is excluded from every pruning path at any age:
`account.erasure_objects_pending`. It is the durable record that an object
cleanup for an account erasure failed and is still pending; the retry path
(`retryObjectDeletions`) resolves its target through that row, so deleting it
would drop the retry handle. The SQLite query, the PostgreSQL function
(migration 112) and the privileged maintenance script
(`scripts/retention-auth-events.mjs`) apply the same predicate, and the dry-run
count uses the same clause as the applied DELETE.

This is an exception, not a promise: authentication evidence outside that
pending record is still pruned after 90 days, and this page does not claim that
all evidence is retained forever.

### Auth-event inventory

`auth_events.event` names the activity: `login.success`, `login.failure`,
`logout`, `session.expired`, `activation.used`, `invitation.sent`,
`invitation.used`, `invitation_accepted`, `invitation_delivery_failed`,
`invitation_delivery_unknown`, `password_reset.requested`,
`password_reset.delivery_failed`, `password_reset.delivery_unknown`,
`password_reset.completed`, the passkey events, and the account lifecycle
transitions `account.deactivate` and `account.reactivate` (server CLI only,
see the README). A reset delivery failure or unknown outcome has only `{code}`
as detail (never the recipient, token, URL or message body); definite failure
removes only that exact reset grant, while unknown keeps it because acceptance
is ambiguous. A lifecycle transition writes one success row per committed
state change with a detail payload limited to `source`, `reason`, `changed`,
`sites_revoked`, `sessions_revoked`, `credentials_removed`,
`memberships_removed` and `grants_removed` — never the email, tokens,
credential ids or IP, and the reason is bounded to 200 characters with no
newlines. A target that does not exist records one failure row with code
`USER_NOT_FOUND`, and an attempt that changes no state writes no row.
`LAST_OWNER` and `DEMO_ACCOUNT` refusals write nothing: nothing changed.

## Covered entities

`hse_event`, `certification`, `tool`, `site`, `hse_asset`, `hse_inspection`,
`hse_inspection_template`, `inspection_finding`, `purchase_order`,
`purchase_order_item`, `package`, `package_item`, `shipment`,
`shipment_receipt`, `deviation`, `task`, `place`, `asset`, `wbs_place_link`,
`handover_dossier`, `handover_revision`, `handover_attestation`,
`handover_release`, `handover_release_state`, `handover_execution_link`,
`workforce_person_link`, `workforce_company_link`, `workforce_team_link`,
`site_role_assignment`, `wbs`, `member_workforce_link`.

## Deliberately not duplicated

Some domains keep their own history, and the event log does not copy it:

- **Progress percentages**: `progress_entries` is the append-only history the
  curves are computed from.
- **Diary entries**: edits are versioned in `diary_entry_versions`.
- **Deviation lifecycle**: lifecycle transitions have their own recorded events.
- **Workforce source revisions**: `workforce_source_versions`.

A second parallel history of the same facts would be a defect, not coverage.

## Declared gaps

- **Documents**: there is no document register yet, so nothing to audit.
- **WBS absence**: a node flagged `missing_from_source` by a verified complete
  snapshot is not yet an audit event. The flag is a current-state observation,
  not a change with an author.
- **Timezone**: `at` is a UTC instant. Domain dates that need a site timezone
  (for example a diary day) are not yet carried as a separate field; the value
  is inside the event payload where the domain has it.
- **Reasons**: manual WBS edits and imports carry no free-text reason today, so
  `note` stays absent rather than invented.
- **WBS panel**: WBS events are recorded and readable through the audit API, but
  there is no dedicated panel on the node yet. The events are the foundation; the
  surface is a separate change.

## Identities

Internal identifiers are generated once and never reused. Imports persist the
source identity in `planning_import_keys` (progress families) and in
`project_structure.source_uuid` (WBS), so a reimport updates the same row
instead of creating a new one.
