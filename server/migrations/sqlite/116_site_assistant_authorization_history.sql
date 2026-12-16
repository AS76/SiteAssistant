-- H3-6c: immutable history of every accepted assistant authorization snapshot.
-- First authorization and every later reauthorization append a new row in the
-- same transaction that updates the current row in
-- site_assistant_authorizations. The current disclosure stays on that table;
-- prior acknowledgements are evidence and are never overwritten. No credential
-- is stored here.
CREATE TABLE site_assistant_authorization_history (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  fingerprint TEXT NOT NULL CHECK (typeof(fingerprint) = 'text' AND length(fingerprint) = 64),
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  region TEXT NOT NULL,
  data_categories_json TEXT NOT NULL,
  retention TEXT NOT NULL,
  usage_terms TEXT NOT NULL,
  notice_version TEXT NOT NULL,
  authorized_by TEXT NOT NULL,
  authorized_at TEXT NOT NULL
);
CREATE INDEX site_assistant_authorization_history_site_at
  ON site_assistant_authorization_history (site_id, authorized_at);

-- History is evidence: a reauthorization appends a new snapshot, never a
-- rewrite. Deleting the site removes its own history through the cascade above;
-- while the site exists, neither update nor delete is accepted.
CREATE TRIGGER site_assistant_authorization_history_no_update
BEFORE UPDATE ON site_assistant_authorization_history
BEGIN SELECT RAISE(ABORT, 'site_assistant_authorization_history is append-only'); END;
CREATE TRIGGER site_assistant_authorization_history_no_delete
BEFORE DELETE ON site_assistant_authorization_history
WHEN EXISTS (SELECT 1 FROM sites WHERE id = OLD.site_id)
BEGIN SELECT RAISE(ABORT, 'site_assistant_authorization_history is append-only'); END;
