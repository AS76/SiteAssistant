-- auth_events.user_id was kept as a plain UUID reference with no foreign key.
-- After the retention/account-deletion preflight stage ran, a concurrent
-- failed login on the disabled account could insert an event pointing at the
-- account while the deletion transaction was already open, and the account
-- would be deleted leaving the event with a dangling user_id. Give the column
-- a real foreign key so the database, not the application, enforces the
-- reference, with the same treatment as migration 111 in the SQLite dialect:
--
--   * orphan rows (user_id pointing at a missing user) are nulled first,
--     while the append-only mutation trigger is dropped and restored;
--   * the foreign key REFERENCES users(id) ON DELETE SET NULL is then added;
--   * the append-only trigger is recreated, with one narrow new exception:
--     auth_events_append_only() allows a pure anonymisation UPDATE (user_id
--     from a value to NULL, every other column unchanged, IS NOT DISTINCT
--     FROM comparisons), which is what the FK ON DELETE SET NULL performs
--     when the referencing user is deleted. The DELETE/retention-window
--     behaviour from migration 110 is preserved, and every other UPDATE is
--     still refused.
DROP TRIGGER IF EXISTS auth_events_no_mutation ON auth_events;
UPDATE auth_events SET user_id = NULL
  WHERE user_id IS NOT NULL AND user_id NOT IN (SELECT id FROM users);
ALTER TABLE auth_events
  ADD CONSTRAINT auth_events_user_id_fk
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL;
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
  IF TG_OP = 'UPDATE' AND OLD.user_id IS NOT NULL AND NEW.user_id IS NULL AND
    ROW(OLD.id, OLD.event, OLD.outcome, OLD.ip, OLD.user_agent, OLD.detail_json, OLD.created_at)
    IS NOT DISTINCT FROM
    ROW(NEW.id, NEW.event, NEW.outcome, NEW.ip, NEW.user_agent, NEW.detail_json, NEW.created_at)
  THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'auth_events is append-only';
END;
$$;
CREATE TRIGGER auth_events_no_mutation
  BEFORE UPDATE OR DELETE ON auth_events
  FOR EACH ROW EXECUTE FUNCTION auth_events_append_only();
