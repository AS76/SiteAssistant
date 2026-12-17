-- H3-3c: separate, specific, revocable consent evidence.
--
-- A grant or withdrawal is an append-only event for one user, notice version and
-- controller/operator-declared purpose identifier. The latest event for that
-- tuple is the current state; earlier events are preserved and never rewritten
-- or deleted. The decision is explicit and distinct from a notice
-- acknowledgement. No notice text, secret or legal assessment is stored here.
CREATE TABLE privacy_consent_events (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  notice_version TEXT NOT NULL CHECK (length(trim(notice_version)) > 0),
  purpose TEXT NOT NULL CHECK (length(trim(purpose)) > 0 AND length(purpose) <= 128),
  decision TEXT NOT NULL CHECK (decision IN ('grant','withdraw')),
  method TEXT NOT NULL CHECK (method IN ('explicit','migration')),
  recorded_at TEXT NOT NULL CHECK (length(trim(recorded_at)) > 0)
);
CREATE INDEX privacy_consent_events_user_scope
  ON privacy_consent_events (user_id, notice_version, purpose, recorded_at);

CREATE TRIGGER privacy_consent_events_no_update
BEFORE UPDATE ON privacy_consent_events
BEGIN SELECT RAISE(ABORT, 'privacy_consent_events is append-only'); END;
CREATE TRIGGER privacy_consent_events_no_delete
BEFORE DELETE ON privacy_consent_events
BEGIN SELECT RAISE(ABORT, 'privacy_consent_events is append-only'); END;
