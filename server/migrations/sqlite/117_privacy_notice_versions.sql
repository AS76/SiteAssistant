-- H3-3b: versioned privacy notice metadata and acknowledgement evidence.
--
-- A notice version names how the text changed. The class is operator policy,
-- not legal approval; requires_reack is derived from it so a version cannot
-- claim a substantial change without requiring acknowledgement (or the
-- reverse). Acknowledgements keep user, version, method and timestamp only:
-- no notice text, no secret, no consent marker. Both tables are append-only.
CREATE TABLE privacy_notice_versions (
  version TEXT PRIMARY KEY NOT NULL CHECK (length(trim(version)) > 0),
  change_class TEXT NOT NULL CHECK (change_class IN ('editorial','non_substantial','substantial','new_consent')),
  summary TEXT NOT NULL CHECK (typeof(summary) = 'text'),
  requires_reack INTEGER NOT NULL CHECK (requires_reack IN (0, 1)),
  recorded_by TEXT NOT NULL CHECK (length(trim(recorded_by)) > 0),
  recorded_at TEXT NOT NULL CHECK (length(trim(recorded_at)) > 0),
  content_hash TEXT CHECK (content_hash IS NULL OR (typeof(content_hash) = 'text' AND length(content_hash) = 64)),
  CHECK (requires_reack = (change_class = 'substantial'))
);

CREATE TABLE privacy_notice_acknowledgements (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  notice_version TEXT NOT NULL CHECK (length(trim(notice_version)) > 0),
  method TEXT NOT NULL CHECK (method IN ('activation','invitation','reack','migration')),
  acknowledged_at TEXT NOT NULL CHECK (length(trim(acknowledged_at)) > 0)
);
CREATE UNIQUE INDEX privacy_notice_acknowledgements_user_version
  ON privacy_notice_acknowledgements (user_id, notice_version);

-- History is evidence: a correction or a new version appends a row, never a
-- rewrite. Neither update nor delete is accepted on either table.
CREATE TRIGGER privacy_notice_versions_no_update
BEFORE UPDATE ON privacy_notice_versions
BEGIN SELECT RAISE(ABORT, 'privacy_notice_versions is append-only'); END;
CREATE TRIGGER privacy_notice_versions_no_delete
BEFORE DELETE ON privacy_notice_versions
BEGIN SELECT RAISE(ABORT, 'privacy_notice_versions is append-only'); END;
CREATE TRIGGER privacy_notice_acknowledgements_no_update
BEFORE UPDATE ON privacy_notice_acknowledgements
BEGIN SELECT RAISE(ABORT, 'privacy_notice_acknowledgements is append-only'); END;
CREATE TRIGGER privacy_notice_acknowledgements_no_delete
BEFORE DELETE ON privacy_notice_acknowledgements
BEGIN SELECT RAISE(ABORT, 'privacy_notice_acknowledgements is append-only'); END;
