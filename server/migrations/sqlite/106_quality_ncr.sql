-- migrate:foreign-keys-off
-- Quality and acceptance: the nonconformance report register.
--
-- An NCR records a nonconformance against the specified requirement. The
-- response, its acceptance, the resolution verification and the closure are
-- four distinct facts: accepting a response is not verifying that the works
-- were corrected, and closing an NCR is not contractual acceptance of the
-- works. The event history and the responses are append-only evidence.
--
-- The attachments and audit_events tables are rebuilt below to widen their
-- entity type lists. The marker above tells the migration runner to disable
-- foreign-key enforcement around this one transaction and restore it after; see
-- server/migrations/index.mjs.
CREATE TABLE quality_ncr_counters (
  site_id TEXT PRIMARY KEY NOT NULL REFERENCES sites(id),
  last_number INTEGER NOT NULL CHECK (last_number >= 1)
);

-- The head. Numbering is per site and progressive; the counter table above is
-- the only authority for it, allocated with one atomic statement in the same
-- transaction that inserts the row. The number is immutable and never reused,
-- including after cancellation.
CREATE TABLE quality_ncrs (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  number INTEGER NOT NULL CHECK (number >= 1),
  display_number TEXT NOT NULL,
  external_reference TEXT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('low', 'medium', 'high', 'critical')),
  source TEXT NOT NULL DEFAULT 'internal' CHECK (source IN ('internal', 'external', 'client', 'audit')),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'issued', 'response_recorded', 'response_accepted', 'resolution_verified', 'closed', 'cancelled')),
  place_id TEXT NULL,
  asset_id TEXT NULL,
  -- The registry id is a reference; the name is the snapshot shown in the
  -- record and is never rewritten when the registry entry changes later.
  responsible_company_id TEXT NULL,
  responsible_company_name TEXT NOT NULL,
  -- The exact issued revision the nonconformance is about, of the same site.
  document_revision_id TEXT NULL REFERENCES document_revisions(id),
  current_response_id TEXT NULL REFERENCES quality_ncr_responses(id) ON DELETE SET NULL,
  accepted_response_id TEXT NULL REFERENCES quality_ncr_responses(id) ON DELETE SET NULL,
  accepted_by_id TEXT NULL REFERENCES users(id),
  accepted_at TEXT NULL,
  resolution_verified_by_id TEXT NULL REFERENCES users(id),
  resolution_verified_at TEXT NULL,
  resolution_evidence_note TEXT NULL,
  closed_by_id TEXT NULL REFERENCES users(id),
  closed_at TEXT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES users(id),
  updated_at TEXT NOT NULL,
  UNIQUE (site_id, number),
  UNIQUE (site_id, display_number),
  FOREIGN KEY (site_id, place_id) REFERENCES places(site_id, id),
  FOREIGN KEY (site_id, asset_id) REFERENCES assets(site_id, id),
  FOREIGN KEY (site_id, responsible_company_id) REFERENCES registry_companies(site_id, id)
);
CREATE INDEX quality_ncrs_site_status
  ON quality_ncrs(site_id, status, severity);
CREATE INDEX quality_ncrs_site_created
  ON quality_ncrs(site_id, created_at, id);
CREATE INDEX quality_ncrs_place
  ON quality_ncrs(site_id, place_id);
CREATE INDEX quality_ncrs_asset
  ON quality_ncrs(site_id, asset_id);
CREATE INDEX quality_ncrs_document_revision
  ON quality_ncrs(document_revision_id);

-- A response is immutable once recorded: a correction is a new response with
-- the next sequence number, and a rejection keeps the refused one in history.
CREATE TABLE quality_ncr_responses (
  id TEXT PRIMARY KEY NOT NULL,
  ncr_id TEXT NOT NULL REFERENCES quality_ncrs(id) ON DELETE CASCADE,
  site_id TEXT NOT NULL REFERENCES sites(id),
  seq INTEGER NOT NULL CHECK (seq >= 1),
  disposition TEXT NOT NULL CHECK (disposition IN ('rework', 'repair', 'replace', 'reject', 'use_as_is', 'other')),
  note TEXT NOT NULL,
  technical_authorization_ref TEXT NULL,
  response_by_id TEXT NOT NULL REFERENCES users(id),
  response_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (ncr_id, seq)
);
CREATE INDEX quality_ncr_responses_ncr
  ON quality_ncr_responses(ncr_id, seq);

-- Event history is evidence: a later act is a new row, never a rewrite. One
-- deletion stays possible, and it is not a rewrite: removing the parent removes
-- its own history through the cascade above.
CREATE TRIGGER quality_ncr_responses_no_update BEFORE UPDATE ON quality_ncr_responses
BEGIN SELECT RAISE(ABORT, 'quality_ncr_responses is append-only'); END;
CREATE TRIGGER quality_ncr_responses_no_delete BEFORE DELETE ON quality_ncr_responses
WHEN EXISTS (SELECT 1 FROM quality_ncrs WHERE id = OLD.ncr_id)
BEGIN SELECT RAISE(ABORT, 'quality_ncr_responses is append-only'); END;

CREATE TABLE quality_ncr_events (
  id TEXT PRIMARY KEY NOT NULL,
  ncr_id TEXT NOT NULL REFERENCES quality_ncrs(id) ON DELETE CASCADE,
  site_id TEXT NOT NULL REFERENCES sites(id),
  event TEXT NOT NULL CHECK (event IN ('issued', 'response_recorded', 'response_accepted', 'response_rejected', 'resolution_verified', 'closed', 'cancelled')),
  actor_id TEXT NOT NULL REFERENCES users(id),
  at TEXT NOT NULL,
  note TEXT NULL,
  version INTEGER NOT NULL,
  response_id TEXT NULL REFERENCES quality_ncr_responses(id) ON DELETE SET NULL
);
CREATE INDEX quality_ncr_events_ncr
  ON quality_ncr_events(ncr_id, at, id);

CREATE TRIGGER quality_ncr_events_no_update BEFORE UPDATE ON quality_ncr_events
BEGIN SELECT RAISE(ABORT, 'quality_ncr_events is append-only'); END;
CREATE TRIGGER quality_ncr_events_no_delete BEFORE DELETE ON quality_ncr_events
WHEN EXISTS (SELECT 1 FROM quality_ncrs WHERE id = OLD.ncr_id)
BEGIN SELECT RAISE(ABORT, 'quality_ncr_events is append-only'); END;

-- An NCR carries files in the existing attachments table and object store.
-- SQLite cannot alter a CHECK constraint in place, so the table is rebuilt as
-- in 027, 031, 102, 104 and 105, keeping every existing row.
CREATE TABLE attachments_106 (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  entity_type TEXT NOT NULL CHECK (entity_type IN ('task', 'diary', 'site', 'hse_event', 'hse_inspection', 'deviation', 'client_message', 'document_revision', 'correspondence', 'quality_ncr', 'quality_ncr_response', 'quality_ncr_event')),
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
INSERT INTO attachments_106
  (id, site_id, entity_type, entity_id, filename, mime, size, content_sha256,
   storage_locator, manifest_version, uploaded_by, created_at, provenance_source, provenance_reason)
  SELECT id, site_id, entity_type, entity_id, filename, mime, size, content_sha256,
    storage_locator, manifest_version, uploaded_by, created_at, provenance_source, provenance_reason
  FROM attachments;
DROP TABLE attachments;
ALTER TABLE attachments_106 RENAME TO attachments;
CREATE INDEX attachments_entity ON attachments (site_id, entity_type, entity_id);
CREATE UNIQUE INDEX attachments_site_id_id ON attachments(site_id, id);
CREATE UNIQUE INDEX attachments_client_message_entity
  ON attachments (site_id, entity_id) WHERE entity_type = 'client_message';
CREATE UNIQUE INDEX attachments_document_revision_entity
  ON attachments (entity_id) WHERE entity_type = 'document_revision';

-- The NCR register is also a cross-entity audit act. SQLite cannot alter a
-- CHECK constraint in place, so the table is rebuilt as in 094, 099, 101, 103,
-- 104 and 105, keeping every existing row and widening only the entity type list.
CREATE TABLE audit_events_106 (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  entity_type TEXT NOT NULL CONSTRAINT audit_events_entity_type_check CHECK (entity_type IN ('hse_event', 'certification', 'tool', 'site', 'hse_asset', 'hse_inspection', 'hse_inspection_template', 'inspection_finding', 'purchase_order', 'purchase_order_item', 'package', 'package_item', 'shipment', 'shipment_receipt', 'deviation', 'task', 'place', 'asset', 'wbs_place_link', 'handover_dossier', 'handover_revision', 'handover_attestation', 'handover_release', 'handover_release_state', 'handover_execution_link', 'workforce_person_link', 'workforce_company_link', 'workforce_team_link', 'site_role_assignment', 'wbs', 'client_message', 'member_workforce_link', 'progress_declaration', 'document', 'document_revision', 'correspondence', 'correspondence_snapshot', 'correspondence_transmittal_item', 'quality_ncr', 'quality_ncr_response')),
  entity_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete', 'read', 'move', 'archive', 'revoke')),
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  changes TEXT NOT NULL
);
INSERT INTO audit_events_106 SELECT * FROM audit_events;
DROP TABLE audit_events;
ALTER TABLE audit_events_106 RENAME TO audit_events;
CREATE INDEX audit_events_site_at ON audit_events(site_id, at, id);
CREATE INDEX audit_events_site_entity ON audit_events(site_id, entity_type, entity_id, at, id);
