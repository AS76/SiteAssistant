-- H3-6c: immutable history of every accepted assistant authorization snapshot.
-- First authorization and every later reauthorization append a new row in the
-- same transaction that updates the current row in
-- site_assistant_authorizations. The current disclosure stays on that table;
-- prior acknowledgements are evidence and are never overwritten. No credential
-- is stored here.
CREATE TABLE site_assistant_authorization_history (
  id UUID PRIMARY KEY NOT NULL,
  site_id UUID NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  fingerprint TEXT NOT NULL CHECK (char_length(fingerprint) = 64),
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  region TEXT NOT NULL,
  data_categories_json TEXT NOT NULL,
  retention TEXT NOT NULL,
  usage_terms TEXT NOT NULL,
  notice_version TEXT NOT NULL,
  authorized_by UUID NOT NULL,
  authorized_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX site_assistant_authorization_history_site_at
  ON site_assistant_authorization_history (site_id, authorized_at);

-- History is evidence: a reauthorization appends a new snapshot, never a
-- rewrite. Deleting the site removes its own history through the cascade above;
-- while the site exists, neither update nor delete is accepted.
CREATE FUNCTION site_assistant_authorization_history_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM sites WHERE id = OLD.site_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'site_assistant_authorization_history is append-only';
END;
$$;
CREATE TRIGGER site_assistant_authorization_history_no_mutation
BEFORE UPDATE OR DELETE ON site_assistant_authorization_history
FOR EACH ROW EXECUTE FUNCTION site_assistant_authorization_history_append_only();
CREATE TRIGGER site_assistant_authorization_history_no_truncate
BEFORE TRUNCATE ON site_assistant_authorization_history
FOR EACH STATEMENT EXECUTE FUNCTION site_assistant_authorization_history_append_only();
