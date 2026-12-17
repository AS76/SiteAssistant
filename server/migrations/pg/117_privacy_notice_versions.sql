-- H3-3b: versioned privacy notice metadata and acknowledgement evidence.
--
-- A notice version names how the text changed. The class is operator policy,
-- not legal approval; requires_reack is derived from it so a version cannot
-- claim a substantial change without requiring acknowledgement (or the
-- reverse). Acknowledgements keep user, version, method and timestamp only:
-- no notice text, no secret, no consent marker. Both tables are append-only.
CREATE TABLE privacy_notice_versions (
  version TEXT PRIMARY KEY NOT NULL CHECK (char_length(btrim(version)) > 0),
  change_class TEXT NOT NULL CHECK (change_class IN ('editorial','non_substantial','substantial','new_consent')),
  summary TEXT NOT NULL,
  requires_reack BOOLEAN NOT NULL,
  recorded_by TEXT NOT NULL CHECK (char_length(btrim(recorded_by)) > 0),
  recorded_at TIMESTAMPTZ NOT NULL,
  content_hash TEXT CHECK (content_hash IS NULL OR char_length(content_hash) = 64),
  CHECK (requires_reack = (change_class = 'substantial'))
);

CREATE TABLE privacy_notice_acknowledgements (
  id UUID PRIMARY KEY NOT NULL,
  user_id UUID NOT NULL REFERENCES users(id),
  notice_version TEXT NOT NULL CHECK (char_length(btrim(notice_version)) > 0),
  method TEXT NOT NULL CHECK (method IN ('activation','invitation','reack','migration')),
  acknowledged_at TIMESTAMPTZ NOT NULL
);
CREATE UNIQUE INDEX privacy_notice_acknowledgements_user_version
  ON privacy_notice_acknowledgements (user_id, notice_version);

CREATE FUNCTION privacy_notice_versions_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'privacy_notice_versions is append-only';
END;
$$;
CREATE TRIGGER privacy_notice_versions_no_mutation
BEFORE UPDATE OR DELETE ON privacy_notice_versions
FOR EACH ROW EXECUTE FUNCTION privacy_notice_versions_append_only();
CREATE TRIGGER privacy_notice_versions_no_truncate
BEFORE TRUNCATE ON privacy_notice_versions
FOR EACH STATEMENT EXECUTE FUNCTION privacy_notice_versions_append_only();

CREATE FUNCTION privacy_notice_acknowledgements_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'privacy_notice_acknowledgements is append-only';
END;
$$;
CREATE TRIGGER privacy_notice_acknowledgements_no_mutation
BEFORE UPDATE OR DELETE ON privacy_notice_acknowledgements
FOR EACH ROW EXECUTE FUNCTION privacy_notice_acknowledgements_append_only();
CREATE TRIGGER privacy_notice_acknowledgements_no_truncate
BEFORE TRUNCATE ON privacy_notice_acknowledgements
FOR EACH STATEMENT EXECUTE FUNCTION privacy_notice_acknowledgements_append_only();
