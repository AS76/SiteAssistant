-- Supervisor progress declarations on Site Progress items. A declaration is the
-- supervisor's own statement and stays distinct from the imported progress
-- value and from the site's verification: imported columns are never rewritten
-- here, and a verification is recorded on the declaration, not folded back into
-- the import.
--
-- One open declaration per item, carrying the version the caller must name on
-- every later write. History is append-only and the cross-entity audit event is
-- written in the same transaction as the change it describes.
CREATE TABLE progress_declarations (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  site_progress_item_id TEXT NOT NULL REFERENCES site_progress_items(id) ON DELETE CASCADE,
  declared_percent NUMERIC NOT NULL CHECK (declared_percent >= 0 AND declared_percent <= 100),
  declared_by TEXT NOT NULL REFERENCES users(id),
  declared_at TEXT NOT NULL,
  note TEXT,
  state TEXT NOT NULL DEFAULT 'declared' CHECK (state IN ('declared', 'verified', 'rejected')),
  verified_percent NUMERIC NULL CHECK (verified_percent IS NULL OR (verified_percent >= 0 AND verified_percent <= 100)),
  verified_by TEXT NULL REFERENCES users(id),
  verified_at TEXT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (site_id, site_progress_item_id)
);

CREATE TABLE progress_declaration_events (
  id TEXT PRIMARY KEY NOT NULL,
  declaration_id TEXT NOT NULL REFERENCES progress_declarations(id) ON DELETE CASCADE,
  site_id TEXT NOT NULL REFERENCES sites(id),
  event TEXT NOT NULL CHECK (event IN ('declared', 'redeclared', 'verified', 'rejected')),
  from_percent NUMERIC NULL,
  to_percent NUMERIC NULL,
  actor_id TEXT NOT NULL REFERENCES users(id),
  at TEXT NOT NULL,
  note TEXT NULL,
  version INTEGER NOT NULL
);
CREATE INDEX progress_declaration_events_declaration
  ON progress_declaration_events(declaration_id, at);

-- History is evidence: a later act is a new row, never a rewrite. One deletion
-- stays possible, and it is not a rewrite: removing the declaration removes its
-- own history through the cascade above. The condition therefore refuses to
-- delete a row while the declaration it belongs to still exists.
CREATE TRIGGER progress_declaration_events_no_update BEFORE UPDATE ON progress_declaration_events
BEGIN SELECT RAISE(ABORT, 'progress_declaration_events is append-only'); END;
CREATE TRIGGER progress_declaration_events_no_delete BEFORE DELETE ON progress_declaration_events
WHEN EXISTS (SELECT 1 FROM progress_declarations WHERE id = OLD.declaration_id)
BEGIN SELECT RAISE(ABORT, 'progress_declaration_events is append-only'); END;

-- The declaration is also a cross-entity audit act. SQLite cannot alter a CHECK
-- constraint in place, so the table is rebuilt as in 094, 099 and 101, keeping
-- every existing row and widening only the entity type list.
CREATE TABLE audit_events_103 (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  entity_type TEXT NOT NULL CONSTRAINT audit_events_entity_type_check CHECK (entity_type IN ('hse_event', 'certification', 'tool', 'site', 'hse_asset', 'hse_inspection', 'hse_inspection_template', 'inspection_finding', 'purchase_order', 'purchase_order_item', 'package', 'package_item', 'shipment', 'shipment_receipt', 'deviation', 'task', 'place', 'asset', 'wbs_place_link', 'handover_dossier', 'handover_revision', 'handover_attestation', 'handover_release', 'handover_release_state', 'handover_execution_link', 'workforce_person_link', 'workforce_company_link', 'workforce_team_link', 'site_role_assignment', 'wbs', 'client_message', 'member_workforce_link', 'progress_declaration')),
  entity_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete', 'read', 'move', 'archive', 'revoke')),
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  changes TEXT NOT NULL
);
INSERT INTO audit_events_103 SELECT * FROM audit_events;
DROP TABLE audit_events;
ALTER TABLE audit_events_103 RENAME TO audit_events;
CREATE INDEX audit_events_site_at ON audit_events(site_id, at, id);
CREATE INDEX audit_events_site_entity ON audit_events(site_id, entity_type, entity_id, at, id);
