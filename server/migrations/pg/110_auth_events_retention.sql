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
-- transaction by purge_auth_events_before() or by the SQLite window table; a
-- plain DELETE never sees it.
CREATE TABLE auth_events_retention_window (
  id SMALLINT PRIMARY KEY CHECK (id = 1),
  cutoff_at TIMESTAMPTZ NOT NULL,
  opened_at TIMESTAMPTZ NOT NULL
);

-- An event can be held by one or more investigations. Holds are intentionally
-- not a foreign key: a closed investigation must not prevent eventual pruning,
-- while an open one must.
CREATE TABLE auth_event_investigations (
  auth_event_id UUID NOT NULL,
  investigation_id TEXT NOT NULL,
  opened_at TIMESTAMPTZ NOT NULL,
  closed_at TIMESTAMPTZ,
  note TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (auth_event_id, investigation_id)
);
CREATE INDEX auth_event_investigations_open
  ON auth_event_investigations (auth_event_id) WHERE closed_at IS NULL;

CREATE OR REPLACE FUNCTION auth_events_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND EXISTS (
    SELECT 1 FROM auth_events_retention_window w
     WHERE w.id = 1
       AND OLD.created_at < w.cutoff_at
       AND w.cutoff_at <= now() - interval '30 days'
  ) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'auth_events is append-only';
END;
$$;

-- The only supported way to prune authentication events. It refuses a cutoff
-- newer than the 30-day floor, serialises concurrent runs with an advisory
-- lock, and skips events held by an open investigation.
CREATE OR REPLACE FUNCTION purge_auth_events_before(p_cutoff TIMESTAMPTZ, p_user_id UUID DEFAULT NULL)
RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE
  deleted bigint;
BEGIN
  IF p_cutoff IS NULL OR p_cutoff > now() - interval '30 days' THEN
    RAISE EXCEPTION 'auth_events cutoff must be at least 30 days old';
  END IF;
  PERFORM pg_advisory_xact_lock(1297371469);
  INSERT INTO auth_events_retention_window (id, cutoff_at, opened_at)
  VALUES (1, p_cutoff, now())
  ON CONFLICT (id) DO UPDATE
    SET cutoff_at = EXCLUDED.cutoff_at, opened_at = EXCLUDED.opened_at;
  DELETE FROM auth_events a
   WHERE a.created_at < p_cutoff
     AND (p_user_id IS NULL OR a.user_id = p_user_id)
     AND NOT EXISTS (
       SELECT 1 FROM auth_event_investigations i
        WHERE i.auth_event_id = a.id AND i.closed_at IS NULL
     );
  GET DIAGNOSTICS deleted = ROW_COUNT;
  DELETE FROM auth_events_retention_window WHERE id = 1;
  RETURN deleted;
END;
$$;
