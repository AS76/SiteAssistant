# HSE event audit snapshot minimization (F-24)

For `hse_event` audit rows written from this change onward, the append path
(`server/audit.mjs`, `appendAuditEvent`) no longer replicates the narrative or
personal snapshot fields `persons_involved`, `notes`, `measures` and
`location` into `audit_events.changes`, on create, update or delete. The
values are omitted entirely — not masked with placeholders that still carry
them. A notes-only update therefore produces an empty audit diff.

Everything needed to prove that the event happened is preserved:

- the audit row identity itself: `site_id`, `entity_type`, `entity_id`,
  `action`, `at` (timestamp) and `actor`;
- the optional top-level audit `note` (motivation), whose behaviour is
  unchanged and is distinct from the event's own `notes` field;
- non-sensitive field diffs/snapshots such as `event_no`, `type`,
  `severity`, `occurred_on` and `deviation_id`, when present or changed.

The HSE domain record is unchanged: `hse_events` rows still store
`location`, `persons_involved`, `measures` and `notes`, and create, update
and logical-delete behaviour is otherwise identical.

## Historical rows

Audit rows written before this change are not rewritten, deleted, migrated
or backfilled. They keep their original `changes` payload, including any
narrative fields, and remain subject to the existing read gates.

## Retention and access

No new retention period, deletion rule or legal-hold logic is introduced.
Minimized and historical `hse_event` audit rows alike reuse the existing
audit retention/legal-hold path (`server/retention.mjs`, retention legal
holds for the `audit_events` category) and the existing audit read gates in
`server/audit.mjs` (`listAuditEvents` / `countAuditEvents`).
