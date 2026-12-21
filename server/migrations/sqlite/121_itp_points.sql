-- migrate:foreign-keys-off
-- Inspection and test plan points: operational evidence, not contractual acceptance.
-- A hold is linked to exactly one Site Progress item and blocks its declarations
-- until released. A witness may be linked too, but never participates in that gate.
CREATE TABLE itp_points (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  code TEXT NOT NULL CHECK (length(trim(code)) BETWEEN 1 AND 120),
  type TEXT NOT NULL CHECK (type IN ('hold', 'witness')),
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 300),
  acceptance_criteria TEXT NOT NULL
    CHECK (length(trim(acceptance_criteria)) BETWEEN 1 AND 20000),
  place_id TEXT NULL,
  site_progress_item_id TEXT NULL,
  document_revision_id TEXT NULL REFERENCES document_revisions(id),
  status TEXT NOT NULL DEFAULT 'planned'
    CHECK (status IN ('planned', 'ready', 'verified', 'released', 'rejected')),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  verified_by TEXT NULL REFERENCES users(id),
  verified_at TEXT NULL,
  released_by TEXT NULL REFERENCES users(id),
  released_at TEXT NULL,
  rejected_by TEXT NULL REFERENCES users(id),
  rejected_at TEXT NULL,
  CONSTRAINT itp_points_hold_requires_item
    CHECK (type <> 'hold' OR site_progress_item_id IS NOT NULL),
  CONSTRAINT itp_points_site_progress_item_fk
    FOREIGN KEY (site_progress_item_id) REFERENCES site_progress_items(id) ON DELETE RESTRICT,
  FOREIGN KEY (site_id, place_id) REFERENCES places(site_id, id),
  UNIQUE (site_id, code)
);
CREATE INDEX itp_points_site_status ON itp_points(site_id, status);
CREATE INDEX itp_points_site_item ON itp_points(site_id, site_progress_item_id);
CREATE INDEX itp_points_site_type_status ON itp_points(site_id, type, status);

-- Every act, including witness notifications and waivers, is a separate row.
-- The parent and its history cannot be deleted through this register.
CREATE TABLE itp_point_events (
  id TEXT PRIMARY KEY NOT NULL,
  point_id TEXT NOT NULL REFERENCES itp_points(id) ON DELETE RESTRICT,
  site_id TEXT NOT NULL REFERENCES sites(id),
  event TEXT NOT NULL
    CHECK (event IN ('created', 'ready', 'notified', 'verified', 'released', 'rejected', 'waived')),
  actor_id TEXT NOT NULL REFERENCES users(id),
  at TEXT NOT NULL,
  note TEXT NULL CHECK (note IS NULL OR length(note) <= 5000),
  version INTEGER NOT NULL CHECK (version >= 1),
  UNIQUE (point_id, version)
);
CREATE INDEX itp_point_events_point ON itp_point_events(point_id, at, id);

CREATE TRIGGER itp_point_events_no_update BEFORE UPDATE ON itp_point_events
BEGIN SELECT RAISE(ABORT, 'itp_point_events is append-only'); END;
CREATE TRIGGER itp_point_events_no_delete BEFORE DELETE ON itp_point_events
BEGIN SELECT RAISE(ABORT, 'itp_point_events is append-only'); END;

-- SQLite cannot alter a CHECK constraint in place. Rebuild audit_events with
-- its existing rows and indexes, widening only the admitted entity types.
CREATE TABLE audit_events_121 (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  entity_type TEXT NOT NULL CONSTRAINT audit_events_entity_type_check CHECK (entity_type IN ('hse_event', 'certification', 'tool', 'site', 'hse_asset', 'hse_inspection', 'hse_inspection_template', 'inspection_finding', 'purchase_order', 'purchase_order_item', 'package', 'package_item', 'shipment', 'shipment_receipt', 'deviation', 'task', 'place', 'asset', 'wbs_place_link', 'handover_dossier', 'handover_revision', 'handover_attestation', 'handover_release', 'handover_release_state', 'handover_execution_link', 'workforce_person_link', 'workforce_company_link', 'workforce_team_link', 'site_role_assignment', 'wbs', 'client_message', 'member_workforce_link', 'progress_declaration', 'document', 'document_revision', 'correspondence', 'correspondence_snapshot', 'correspondence_transmittal_item', 'quality_ncr', 'quality_ncr_response', 'quality_wir', 'itp_point')),
  entity_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete', 'read', 'move', 'archive', 'revoke')),
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  changes TEXT NOT NULL
);
INSERT INTO audit_events_121 SELECT * FROM audit_events;
DROP TABLE audit_events;
ALTER TABLE audit_events_121 RENAME TO audit_events;
CREATE INDEX audit_events_site_at ON audit_events(site_id, at, id);
CREATE INDEX audit_events_site_entity ON audit_events(site_id, entity_type, entity_id, at, id);
