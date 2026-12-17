-- H3-3c: separate, specific, revocable consent evidence.
--
-- A grant or withdrawal is an append-only event for one user, notice version and
-- controller/operator-declared purpose identifier. The latest event for that
-- tuple is the current state; earlier events are preserved and never rewritten
-- or deleted. The decision is explicit and distinct from a notice
-- acknowledgement. No notice text, secret or legal assessment is stored here.
CREATE TABLE privacy_consent_events (
  id UUID PRIMARY KEY NOT NULL,
  user_id UUID NOT NULL REFERENCES users(id),
  notice_version TEXT NOT NULL CHECK (char_length(btrim(notice_version)) > 0),
  purpose TEXT NOT NULL CHECK (char_length(btrim(purpose)) > 0 AND char_length(purpose) <= 128),
  decision TEXT NOT NULL CHECK (decision IN ('grant','withdraw')),
  method TEXT NOT NULL CHECK (method IN ('explicit','migration')),
  recorded_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX privacy_consent_events_user_scope
  ON privacy_consent_events (user_id, notice_version, purpose, recorded_at);

CREATE FUNCTION privacy_consent_events_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'privacy_consent_events is append-only';
END;
$$;
CREATE TRIGGER privacy_consent_events_no_mutation
BEFORE UPDATE OR DELETE ON privacy_consent_events
FOR EACH ROW EXECUTE FUNCTION privacy_consent_events_append_only();
CREATE TRIGGER privacy_consent_events_no_truncate
BEFORE TRUNCATE ON privacy_consent_events
FOR EACH STATEMENT EXECUTE FUNCTION privacy_consent_events_append_only();
