-- migrate:foreign-keys-off
-- Document register: the register head, immutable revisions and their evidence
-- events. A revision is a statement of what a person produced; it is never
-- rewritten. State is derived from the append-only events, so the revision row
-- itself never changes after creation.
--
-- No second file store: a revision's document stays in the existing attachments
-- table and object store, linked through entity_type 'document_revision'. The
-- file is frozen once the revision is issued: a later change is a new revision.
--
-- The attachments table is rebuilt below and four tables reference it, so the
-- marker above tells the migration runner to disable foreign-key enforcement
-- around this one transaction and restore it after; see server/migrations/index.mjs.
CREATE TABLE documents (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  number TEXT NOT NULL,
  display_number TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('drawing', 'procedure', 'instruction', 'report', 'other')),
  issuer TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'withdrawn')),
  withdrawn_reason TEXT NULL,
  withdrawn_at TEXT NULL,
  withdrawn_by TEXT NULL REFERENCES users(id),
  current_revision_id TEXT NULL REFERENCES document_revisions(id),
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES users(id),
  updated_at TEXT NOT NULL,
  UNIQUE (site_id, number)
);
CREATE INDEX documents_site_created
  ON documents(site_id, created_at, id);

CREATE TABLE document_revisions (
  id TEXT PRIMARY KEY NOT NULL,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  site_id TEXT NOT NULL REFERENCES sites(id),
  seq INTEGER NOT NULL CHECK (seq >= 1),
  label TEXT NULL,
  title TEXT NOT NULL,
  note TEXT NULL,
  supersedes_revision_id TEXT NULL REFERENCES document_revisions(id),
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES users(id),
  UNIQUE (document_id, seq),
  CHECK (supersedes_revision_id IS NULL OR supersedes_revision_id <> id)
);
CREATE INDEX document_revisions_document
  ON document_revisions(document_id, seq);
-- A label is optional, but when present it names one revision of that document.
CREATE UNIQUE INDEX document_revisions_label
  ON document_revisions(document_id, label) WHERE label IS NOT NULL;

CREATE TABLE document_revision_events (
  id TEXT PRIMARY KEY NOT NULL,
  revision_id TEXT NOT NULL REFERENCES document_revisions(id) ON DELETE CASCADE,
  site_id TEXT NOT NULL REFERENCES sites(id),
  event TEXT NOT NULL CHECK (event IN ('issued', 'superseded')),
  actor_id TEXT NOT NULL REFERENCES users(id),
  at TEXT NOT NULL,
  note TEXT NULL
);
CREATE INDEX document_revision_events_revision
  ON document_revision_events(revision_id, at);

CREATE TABLE document_events (
  id TEXT PRIMARY KEY NOT NULL,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  site_id TEXT NOT NULL REFERENCES sites(id),
  event TEXT NOT NULL CHECK (event IN ('withdrawn', 'reinstated')),
  actor_id TEXT NOT NULL REFERENCES users(id),
  at TEXT NOT NULL,
  note TEXT NULL
);
CREATE INDEX document_events_document
  ON document_events(document_id, at);

-- A revision is evidence: UPDATE is always refused. DELETE is refused while the
-- document it belongs to still exists, so removing a document can remove its own
-- revisions through the cascade, but no writer can erase one revision in place.
CREATE TRIGGER document_revisions_no_update BEFORE UPDATE ON document_revisions
BEGIN SELECT RAISE(ABORT, 'document_revisions is immutable'); END;
CREATE TRIGGER document_revisions_no_delete BEFORE DELETE ON document_revisions
WHEN EXISTS (SELECT 1 FROM documents WHERE id = OLD.document_id)
BEGIN SELECT RAISE(ABORT, 'document_revisions is immutable'); END;

-- Event history is evidence: a later act is a new row, never a rewrite. One
-- deletion stays possible, and it is not a rewrite: removing the parent removes
-- its own history through the cascade above. The condition therefore refuses to
-- delete a row while the parent it belongs to still exists.
CREATE TRIGGER document_revision_events_no_update BEFORE UPDATE ON document_revision_events
BEGIN SELECT RAISE(ABORT, 'document_revision_events is append-only'); END;
CREATE TRIGGER document_revision_events_no_delete BEFORE DELETE ON document_revision_events
WHEN EXISTS (SELECT 1 FROM document_revisions WHERE id = OLD.revision_id)
BEGIN SELECT RAISE(ABORT, 'document_revision_events is append-only'); END;

CREATE TRIGGER document_events_no_update BEFORE UPDATE ON document_events
BEGIN SELECT RAISE(ABORT, 'document_events is append-only'); END;
CREATE TRIGGER document_events_no_delete BEFORE DELETE ON document_events
WHEN EXISTS (SELECT 1 FROM documents WHERE id = OLD.document_id)
BEGIN SELECT RAISE(ABORT, 'document_events is append-only'); END;

-- A revision carries at most one document, and it reuses the attachments table.
-- SQLite cannot alter a CHECK constraint in place, so the table is rebuilt as in
-- 027, 031 and 102, keeping every existing row.
CREATE TABLE attachments_104 (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  entity_type TEXT NOT NULL CHECK (entity_type IN ('task', 'diary', 'site', 'hse_event', 'hse_inspection', 'deviation', 'client_message', 'document_revision')),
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
INSERT INTO attachments_104
  (id, site_id, entity_type, entity_id, filename, mime, size, content_sha256,
   storage_locator, manifest_version, uploaded_by, created_at, provenance_source, provenance_reason)
  SELECT id, site_id, entity_type, entity_id, filename, mime, size, content_sha256,
    storage_locator, manifest_version, uploaded_by, created_at, provenance_source, provenance_reason
  FROM attachments;
DROP TABLE attachments;
ALTER TABLE attachments_104 RENAME TO attachments;
CREATE INDEX attachments_entity ON attachments (site_id, entity_type, entity_id);
CREATE UNIQUE INDEX attachments_site_id_id ON attachments(site_id, id);
-- One document per message, enforced by the database as well as by the module.
CREATE UNIQUE INDEX attachments_client_message_entity
  ON attachments (site_id, entity_id) WHERE entity_type = 'client_message';
-- One document per revision: a second upload replaces the first inside one
-- transaction, so this index can only be violated by a writer that bypassed it.
CREATE UNIQUE INDEX attachments_document_revision_entity
  ON attachments (entity_id) WHERE entity_type = 'document_revision';

-- The register is also a cross-entity audit act. SQLite cannot alter a CHECK
-- constraint in place, so the table is rebuilt as in 094, 099, 101 and 103,
-- keeping every existing row and widening only the entity type list.
CREATE TABLE audit_events_104 (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  entity_type TEXT NOT NULL CONSTRAINT audit_events_entity_type_check CHECK (entity_type IN ('hse_event', 'certification', 'tool', 'site', 'hse_asset', 'hse_inspection', 'hse_inspection_template', 'inspection_finding', 'purchase_order', 'purchase_order_item', 'package', 'package_item', 'shipment', 'shipment_receipt', 'deviation', 'task', 'place', 'asset', 'wbs_place_link', 'handover_dossier', 'handover_revision', 'handover_attestation', 'handover_release', 'handover_release_state', 'handover_execution_link', 'workforce_person_link', 'workforce_company_link', 'workforce_team_link', 'site_role_assignment', 'wbs', 'client_message', 'member_workforce_link', 'progress_declaration', 'document', 'document_revision')),
  entity_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete', 'read', 'move', 'archive', 'revoke')),
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  changes TEXT NOT NULL
);
INSERT INTO audit_events_104 SELECT * FROM audit_events;
DROP TABLE audit_events;
ALTER TABLE audit_events_104 RENAME TO audit_events;
CREATE INDEX audit_events_site_at ON audit_events(site_id, at, id);
CREATE INDEX audit_events_site_entity ON audit_events(site_id, entity_type, entity_id, at, id);
