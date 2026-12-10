-- Parity with the SQLite pruning guard (server/retention.mjs): an
-- unresolved object-deletion record (event = 'account.erasure_objects_pending')
-- is the durable proof that a failed object cleanup is still pending, and it
-- must survive pruning at any age. retryObjectDeletions() resolves its
-- target through this exact event, so deleting it would drop the retry path.
--
-- The function body is migration 110's exactly, with one eligibility change:
-- the DELETE now skips the pending event regardless of age. Every other
-- rule -- the 30-day floor, the advisory lock, the retention window, the
-- open-investigation hold, the p_user_id scope and the window cleanup --
-- is unchanged.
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
     AND a.event <> 'account.erasure_objects_pending'
     AND NOT EXISTS (
       SELECT 1 FROM auth_event_investigations i
        WHERE i.auth_event_id = a.id AND i.closed_at IS NULL
     );
  GET DIAGNOSTICS deleted = ROW_COUNT;
  DELETE FROM auth_events_retention_window WHERE id = 1;
  RETURN deleted;
END;
$$;
