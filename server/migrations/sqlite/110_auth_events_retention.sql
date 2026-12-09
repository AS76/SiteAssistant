-- Retention exception for auth_events.
--
-- Migration 035 made auth_events append-only with a trigger that aborts every
-- UPDATE and DELETE. The privacy notice declares a 90-day retention for
-- authentication events, so the table needs exactly one narrow way to remove
-- old rows. This migration replaces the unconditional DELETE refusal with an
-- age window:
--
--   * auth_events_retention_window holds at most one row (id = 1) with the
--     cutoff used by the current pruning transaction;
--   * a DELETE is allowed only when OLD.created_at is strictly older than that
--     cutoff, and only when the cutoff itself is at least 30 days old;
--   * without a window row every DELETE still raises 'auth_events is append-only'.
--
-- What therefore remains impossible: deleting a recent event, deleting an
-- individual event by id while it is younger than the cutoff, deleting an event
-- held by an open investigation (the pruning statement excludes it), and any
-- UPDATE or TRUNCATE. The window is opened and closed inside the same
-- transaction by server/retention.mjs:pruneAuthEvents(); a plain DELETE never
-- sees it.
CREATE TABLE auth_events_retention_window (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  cutoff_at TEXT NOT NULL,
  opened_at TEXT NOT NULL
);

-- An event can be held by one or more investigations. Holds are intentionally
-- not a foreign key: a closed investigation must not prevent eventual pruning,
-- while an open one must.
CREATE TABLE auth_event_investigations (
  auth_event_id TEXT NOT NULL,
  investigation_id TEXT NOT NULL,
  opened_at TEXT NOT NULL,
  closed_at TEXT,
  note TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (auth_event_id, investigation_id)
);
CREATE INDEX auth_event_investigations_open
  ON auth_event_investigations (auth_event_id) WHERE closed_at IS NULL;

DROP TRIGGER auth_events_no_delete;
CREATE TRIGGER auth_events_no_delete BEFORE DELETE ON auth_events
WHEN COALESCE((SELECT cutoff_at FROM auth_events_retention_window WHERE id = 1),
              '9999-12-31T23:59:59.999Z')
       > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-30 days')
  OR OLD.created_at >= COALESCE((SELECT cutoff_at FROM auth_events_retention_window WHERE id = 1),
                                '9999-12-31T23:59:59.999Z')
BEGIN
  SELECT RAISE(ABORT, 'auth_events is append-only');
END;
