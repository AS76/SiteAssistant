-- migrate:foreign-keys-off
-- auth_events.user_id was kept as a plain TEXT reference with no foreign key.
-- After the retention/account-deletion preflight stage ran, a concurrent
-- failed login on the disabled account could insert an event pointing at the
-- account while the deletion transaction was already open, and the account
-- would be deleted leaving the event with a dangling user_id. Give the column
-- a real foreign key so the database, not the application, enforces the
-- reference:
--
--   * orphan rows (user_id pointing at a missing user) are nulled first,
--     while the append-only UPDATE trigger is dropped;
--   * the table is then rebuilt with the same columns, types, defaults, NOT
--     NULL constraints and primary key, adding REFERENCES users(id) ON DELETE
--     SET NULL;
--   * the append-only triggers and the index auth_events_login_at (052) are
--     recreated. auth_events_no_update gains one narrow exception: a
--     pure anonymisation (user_id from some value to NULL, every other
--     column unchanged, IS comparisons throughout) is allowed, because the
--     FK ON DELETE SET NULL performs an UPDATE of exactly that shape when
--     the referencing user is deleted. Every other UPDATE is still refused.
--
-- The marker above tells the migration runner to disable foreign-key
-- enforcement around this one transaction and restore it after; the rebuild of
-- a table other statements point at has to run with enforcement off.
DROP TRIGGER IF EXISTS auth_events_no_update;
UPDATE auth_events SET user_id = NULL
  WHERE user_id IS NOT NULL AND user_id NOT IN (SELECT id FROM users);

CREATE TABLE auth_events_111 (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  event TEXT NOT NULL,
  outcome TEXT NOT NULL,
  ip TEXT,
  user_agent TEXT,
  detail_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
INSERT INTO auth_events_111 (id, user_id, event, outcome, ip, user_agent, detail_json, created_at)
  SELECT id, user_id, event, outcome, ip, user_agent, detail_json, created_at FROM auth_events;
DROP TABLE auth_events;
ALTER TABLE auth_events_111 RENAME TO auth_events;

CREATE TRIGGER auth_events_no_update BEFORE UPDATE ON auth_events
WHEN NOT (OLD.user_id IS NOT NULL AND NEW.user_id IS NULL
  AND OLD.id IS NEW.id
  AND OLD.event IS NEW.event
  AND OLD.outcome IS NEW.outcome
  AND OLD.ip IS NEW.ip
  AND OLD.user_agent IS NEW.user_agent
  AND OLD.detail_json IS NEW.detail_json
  AND OLD.created_at IS NEW.created_at)
BEGIN SELECT RAISE(ABORT, 'auth_events is append-only'); END;
CREATE TRIGGER auth_events_no_delete BEFORE DELETE ON auth_events
WHEN COALESCE((SELECT cutoff_at FROM auth_events_retention_window WHERE id = 1),
              '9999-12-31T23:59:59.999Z')
       > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-30 days')
  OR OLD.created_at >= COALESCE((SELECT cutoff_at FROM auth_events_retention_window WHERE id = 1),
                                '9999-12-31T23:59:59.999Z')
BEGIN
  SELECT RAISE(ABORT, 'auth_events is append-only');
END;
CREATE INDEX auth_events_login_at ON auth_events (created_at)
WHERE event IN ('login.success', 'login.failure');
