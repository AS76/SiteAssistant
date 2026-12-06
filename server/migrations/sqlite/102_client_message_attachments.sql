-- migrate:foreign-keys-off
-- Client message attachments reuse the existing attachments table. A message
-- carries at most one document, and only while it is still being written
-- (draft or rejected): an approved message is evidence and its document is
-- frozen with it.
--
-- SQLite cannot alter a CHECK constraint in place, so the table is rebuilt as
-- in 027, 031 and 038, keeping every existing row. Four tables reference
-- attachments, so the marker above tells the migration runner to disable
-- foreign-key enforcement around this one transaction and restore it after; see
-- server/migrations/index.mjs.
CREATE TABLE attachments_102 (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  entity_type TEXT NOT NULL CHECK (entity_type IN ('task', 'diary', 'site', 'hse_event', 'hse_inspection', 'deviation', 'client_message')),
  entity_id TEXT NOT NULL,
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  content_sha256 TEXT NOT NULL,
  storage_locator TEXT NOT NULL,
  manifest_version TEXT NOT NULL DEFAULT 'v1',
  uploaded_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL,
  provenance_source TEXT,
  provenance_reason TEXT
    CONSTRAINT attachments_provenance_check CHECK (
      (provenance_source IS NULL AND provenance_reason IS NULL)
      OR (provenance_source IS NOT NULL AND provenance_reason IS NOT NULL AND uploaded_by IS NOT NULL
        AND length(trim(provenance_source)) BETWEEN 1 AND 80
        AND length(trim(provenance_reason)) BETWEEN 1 AND 1000)
    )
);
INSERT INTO attachments_102
  (id, site_id, entity_type, entity_id, filename, mime, size, content_sha256,
   storage_locator, manifest_version, uploaded_by, created_at, provenance_source, provenance_reason)
  SELECT id, site_id, entity_type, entity_id, filename, mime, size, content_sha256,
    storage_locator, manifest_version, uploaded_by, created_at, provenance_source, provenance_reason
  FROM attachments;
DROP TABLE attachments;
ALTER TABLE attachments_102 RENAME TO attachments;
CREATE INDEX attachments_entity ON attachments (site_id, entity_type, entity_id);
CREATE UNIQUE INDEX attachments_site_id_id ON attachments(site_id, id);
-- One document per message, enforced by the database as well as by the module:
-- a second upload replaces the first inside one transaction, so this index can
-- only be violated by a writer that bypassed the rule.
CREATE UNIQUE INDEX attachments_client_message_entity
  ON attachments (site_id, entity_id) WHERE entity_type = 'client_message';
