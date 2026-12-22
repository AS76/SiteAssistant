-- migrate:foreign-keys-off
-- Punch list: localised operational leftovers on one place or asset.
-- A blocking item in any non-terminal state blocks release decisions and
-- execution use for the exact same area reference; closed and rejected are
-- terminal in this slice. History is append-only and every act is audited.
CREATE TABLE punch_items (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  place_id TEXT NULL,
  asset_id TEXT NULL,
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 300),
  description TEXT NOT NULL CHECK (length(trim(description)) BETWEEN 1 AND 20000),
  severity TEXT NOT NULL CHECK (severity IN ('blocking', 'major', 'minor')),
  responsible_team_id TEXT NULL,
  responsible_company_id TEXT NULL,
  requested_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'in_progress', 'resolved', 'verified', 'closed', 'rejected')),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  resolution_note TEXT NULL CHECK (resolution_note IS NULL OR length(resolution_note) <= 5000),
  resolved_by TEXT NULL REFERENCES users(id),
  resolved_at TEXT NULL,
  verified_by TEXT NULL REFERENCES users(id),
  verified_at TEXT NULL,
  closed_by TEXT NULL REFERENCES users(id),
  closed_at TEXT NULL,
  rejected_by TEXT NULL REFERENCES users(id),
  rejected_at TEXT NULL,
  rejection_note TEXT NULL CHECK (rejection_note IS NULL OR length(rejection_note) <= 5000),
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CONSTRAINT punch_items_area_exactly_one
    CHECK ((place_id IS NOT NULL) <> (asset_id IS NOT NULL)),
  CONSTRAINT punch_items_responsible_exactly_one
    CHECK ((responsible_team_id IS NOT NULL) <> (responsible_company_id IS NOT NULL)),
  CONSTRAINT punch_items_place_fk FOREIGN KEY (site_id, place_id) REFERENCES places(site_id, id),
  CONSTRAINT punch_items_asset_fk FOREIGN KEY (site_id, asset_id) REFERENCES assets(site_id, id),
  CONSTRAINT punch_items_team_fk FOREIGN KEY (site_id, responsible_team_id) REFERENCES registry_teams(site_id, id),
  CONSTRAINT punch_items_company_fk
    FOREIGN KEY (site_id, responsible_company_id) REFERENCES registry_companies(site_id, id),
  CONSTRAINT punch_items_resolved_state CHECK (
    status NOT IN ('resolved', 'verified', 'closed')
    OR (resolved_by IS NOT NULL AND resolved_at IS NOT NULL AND resolution_note IS NOT NULL)
  ),
  CONSTRAINT punch_items_verified_state CHECK (
    status NOT IN ('verified', 'closed') OR (verified_by IS NOT NULL AND verified_at IS NOT NULL)
  ),
  CONSTRAINT punch_items_closed_state CHECK (
    status <> 'closed' OR (closed_by IS NOT NULL AND closed_at IS NOT NULL)
  ),
  CONSTRAINT punch_items_rejected_state CHECK (
    status <> 'rejected' OR (rejected_by IS NOT NULL AND rejected_at IS NOT NULL AND rejection_note IS NOT NULL)
  ),
  CONSTRAINT punch_items_independent_verifier
    CHECK (verified_by IS NULL OR resolved_by IS NULL OR verified_by <> resolved_by),
  CONSTRAINT punch_items_independent_closer
    CHECK (closed_by IS NULL OR resolved_by IS NULL OR closed_by <> resolved_by),
  CONSTRAINT punch_items_independent_rejecter
    CHECK (rejected_by IS NULL OR resolved_by IS NULL OR rejected_by <> resolved_by)
);
CREATE INDEX punch_items_site_status ON punch_items(site_id, status);
CREATE INDEX punch_items_site_place_status ON punch_items(site_id, place_id, status);
CREATE INDEX punch_items_site_asset_status ON punch_items(site_id, asset_id, status);
CREATE INDEX punch_items_site_severity_status ON punch_items(site_id, severity, status);

CREATE TABLE punch_item_events (
  id TEXT PRIMARY KEY NOT NULL,
  item_id TEXT NOT NULL REFERENCES punch_items(id) ON DELETE RESTRICT,
  site_id TEXT NOT NULL REFERENCES sites(id),
  event TEXT NOT NULL CHECK (event IN
    ('created', 'started', 'resolved', 'verified', 'closed', 'rejected', 'verification_failed')),
  actor_id TEXT NOT NULL REFERENCES users(id),
  at TEXT NOT NULL,
  note TEXT NULL CHECK (note IS NULL OR length(note) <= 5000),
  version INTEGER NOT NULL CHECK (version >= 1),
  UNIQUE (item_id, version)
);
CREATE INDEX punch_item_events_item ON punch_item_events(item_id, at, id);

CREATE TRIGGER punch_item_events_no_update BEFORE UPDATE ON punch_item_events
BEGIN SELECT RAISE(ABORT, 'punch_item_events is append-only'); END;
CREATE TRIGGER punch_item_events_no_delete BEFORE DELETE ON punch_item_events
BEGIN SELECT RAISE(ABORT, 'punch_item_events is append-only'); END;

-- SQLite cannot alter a CHECK constraint in place. Rebuild audit_events with
-- its existing rows and indexes, widening only the admitted entity types.
CREATE TABLE audit_events_123 (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  entity_type TEXT NOT NULL CONSTRAINT audit_events_entity_type_check CHECK (entity_type IN ('hse_event', 'certification', 'tool', 'site', 'hse_asset', 'hse_inspection', 'hse_inspection_template', 'inspection_finding', 'purchase_order', 'purchase_order_item', 'package', 'package_item', 'shipment', 'shipment_receipt', 'deviation', 'task', 'place', 'asset', 'wbs_place_link', 'handover_dossier', 'handover_revision', 'handover_attestation', 'handover_release', 'handover_release_state', 'handover_execution_link', 'workforce_person_link', 'workforce_company_link', 'workforce_team_link', 'site_role_assignment', 'wbs', 'client_message', 'member_workforce_link', 'progress_declaration', 'document', 'document_revision', 'correspondence', 'correspondence_snapshot', 'correspondence_transmittal_item', 'quality_ncr', 'quality_ncr_response', 'quality_wir', 'itp_point', 'punch_item')),
  entity_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete', 'read', 'move', 'archive', 'revoke')),
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  changes TEXT NOT NULL
);
INSERT INTO audit_events_123 SELECT * FROM audit_events;
DROP TABLE audit_events;
ALTER TABLE audit_events_123 RENAME TO audit_events;
CREATE INDEX audit_events_site_at ON audit_events(site_id, at, id);
CREATE INDEX audit_events_site_entity ON audit_events(site_id, entity_type, entity_id, at, id);
