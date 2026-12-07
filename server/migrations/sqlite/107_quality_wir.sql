-- migrate:foreign-keys-off
-- Quality and acceptance: the work inspection request register.
--
-- A WIR asks for a piece of work to be inspected and records the outcome of
-- that inspection. It names the exact place, optionally the asset and the exact
-- issued document revision that specifies the work. The inspection is a second
-- act by another person: the requester cannot inspect their own request, and a
-- failed WIR stays as evidence. The event history is append-only.
--
-- The attachments and audit_events tables are rebuilt below to widen their
-- entity type lists. The marker above tells the migration runner to disable
-- foreign-key enforcement around this one transaction and restore it after; see
-- server/migrations/index.mjs.
CREATE TABLE quality_wir_counters (
  site_id TEXT PRIMARY KEY NOT NULL REFERENCES sites(id),
  last_number INTEGER NOT NULL CHECK (last_number >= 1)
);

-- The head. Numbering is per site and progressive; the counter table above is
-- the only authority for it, allocated with one atomic statement in the same
-- transaction that inserts the row. The number is immutable and never reused,
-- including after cancellation.
CREATE TABLE quality_wirs (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  number INTEGER NOT NULL CHECK (number >= 1),
  display_number TEXT NOT NULL,
  external_reference TEXT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  -- The place the inspection is about: mandatory and of the same site.
  place_id TEXT NOT NULL,
  asset_id TEXT NULL,
  -- The exact issued revision the work is specified by, of the same site.
  document_revision_id TEXT NULL REFERENCES document_revisions(id),
  -- A free text point of the inspection and test plan: recorded as written and
  -- never interpreted until the ITP slice gives it a reference.
  itp_point_code TEXT NULL,
  requested_by_id TEXT NOT NULL REFERENCES users(id),
  requested_at TEXT NOT NULL,
  inspector_id TEXT NULL REFERENCES users(id),
  inspected_at TEXT NULL,
  outcome_note TEXT NULL,
  -- The NCR raised from a failed inspection, of the same site and not cancelled.
  quality_ncr_id TEXT NULL REFERENCES quality_ncrs(id),
  -- A re-inspection is a new WIR that names the previous one; the previous
  -- stays failed and immutable.
  supersedes_wir_id TEXT NULL REFERENCES quality_wirs(id),
  status TEXT NOT NULL DEFAULT 'requested'
    CHECK (status IN ('requested', 'passed', 'failed', 'closed', 'cancelled')),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (site_id, number),
  UNIQUE (site_id, display_number),
  FOREIGN KEY (site_id, place_id) REFERENCES places(site_id, id),
  FOREIGN KEY (site_id, asset_id) REFERENCES assets(site_id, id)
);
CREATE INDEX quality_wirs_site_status
  ON quality_wirs(site_id, status);
CREATE INDEX quality_wirs_site_created
  ON quality_wirs(site_id, created_at, id);
CREATE INDEX quality_wirs_place
  ON quality_wirs(site_id, place_id);
CREATE INDEX quality_wirs_document_revision
  ON quality_wirs(document_revision_id);

-- Event history is evidence: a later act is a new row, never a rewrite. One
-- deletion stays possible, and it is not a rewrite: removing the parent removes
-- its own history through the cascade above.
CREATE TABLE quality_wir_events (
  id TEXT PRIMARY KEY NOT NULL,
  wir_id TEXT NOT NULL REFERENCES quality_wirs(id) ON DELETE CASCADE,
  site_id TEXT NOT NULL REFERENCES sites(id),
  event TEXT NOT NULL CHECK (event IN ('requested', 'inspected', 'closed', 'cancelled')),
  actor_id TEXT NOT NULL REFERENCES users(id),
  at TEXT NOT NULL,
  note TEXT NULL,
  version INTEGER NOT NULL
);
CREATE INDEX quality_wir_events_wir
  ON quality_wir_events(wir_id, at, id);

CREATE TRIGGER quality_wir_events_no_update BEFORE UPDATE ON quality_wir_events
BEGIN SELECT RAISE(ABORT, 'quality_wir_events is append-only'); END;
CREATE TRIGGER quality_wir_events_no_delete BEFORE DELETE ON quality_wir_events
WHEN EXISTS (SELECT 1 FROM quality_wirs WHERE id = OLD.wir_id)
BEGIN SELECT RAISE(ABORT, 'quality_wir_events is append-only'); END;

-- A WIR carries files in the existing attachments table and object store.
-- SQLite cannot alter a CHECK constraint in place, so the table is rebuilt as
-- in 027, 031, 102, 104, 105 and 106, keeping every existing row.
CREATE TABLE attachments_107 (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  entity_type TEXT NOT NULL CHECK (entity_type IN ('task', 'diary', 'site', 'hse_event', 'hse_inspection', 'deviation', 'client_message', 'document_revision', 'correspondence', 'quality_ncr', 'quality_ncr_response', 'quality_ncr_event', 'quality_wir')),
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
INSERT INTO attachments_107
  (id, site_id, entity_type, entity_id, filename, mime, size, content_sha256,
   storage_locator, manifest_version, uploaded_by, created_at, provenance_source, provenance_reason)
  SELECT id, site_id, entity_type, entity_id, filename, mime, size, content_sha256,
    storage_locator, manifest_version, uploaded_by, created_at, provenance_source, provenance_reason
  FROM attachments;
DROP TABLE attachments;
ALTER TABLE attachments_107 RENAME TO attachments;
CREATE INDEX attachments_entity ON attachments (site_id, entity_type, entity_id);
CREATE UNIQUE INDEX attachments_site_id_id ON attachments(site_id, id);
CREATE UNIQUE INDEX attachments_client_message_entity
  ON attachments (site_id, entity_id) WHERE entity_type = 'client_message';
CREATE UNIQUE INDEX attachments_document_revision_entity
  ON attachments (entity_id) WHERE entity_type = 'document_revision';

-- The WIR register is also a cross-entity audit act. SQLite cannot alter a
-- CHECK constraint in place, so the table is rebuilt as in 094, 099, 101, 103,
-- 104, 105 and 106, keeping every existing row and widening only the entity
-- type list.
CREATE TABLE audit_events_107 (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  entity_type TEXT NOT NULL CONSTRAINT audit_events_entity_type_check CHECK (entity_type IN ('hse_event', 'certification', 'tool', 'site', 'hse_asset', 'hse_inspection', 'hse_inspection_template', 'inspection_finding', 'purchase_order', 'purchase_order_item', 'package', 'package_item', 'shipment', 'shipment_receipt', 'deviation', 'task', 'place', 'asset', 'wbs_place_link', 'handover_dossier', 'handover_revision', 'handover_attestation', 'handover_release', 'handover_release_state', 'handover_execution_link', 'workforce_person_link', 'workforce_company_link', 'workforce_team_link', 'site_role_assignment', 'wbs', 'client_message', 'member_workforce_link', 'progress_declaration', 'document', 'document_revision', 'correspondence', 'correspondence_snapshot', 'correspondence_transmittal_item', 'quality_ncr', 'quality_ncr_response', 'quality_wir')),
  entity_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete', 'read', 'move', 'archive', 'revoke')),
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  changes TEXT NOT NULL
);
INSERT INTO audit_events_107 SELECT * FROM audit_events;
DROP TABLE audit_events;
ALTER TABLE audit_events_107 RENAME TO audit_events;
CREATE INDEX audit_events_site_at ON audit_events(site_id, at, id);
CREATE INDEX audit_events_site_entity ON audit_events(site_id, entity_type, entity_id, at, id);
