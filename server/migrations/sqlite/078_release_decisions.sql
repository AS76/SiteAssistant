-- C-08: explicit release decision for one exact handover revision. The decision
-- states whether an area of the dossier may be used and under which conditions;
-- it is not the dossier status and it never promotes anything by itself.
CREATE TABLE release_decisions (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  dossier_id TEXT NOT NULL REFERENCES handover_dossiers(id),
  revision_id TEXT NOT NULL REFERENCES handover_dossier_revisions(id),
  revision_number INTEGER NOT NULL,
  revision_content_hash TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('not_released', 'released_with_restrictions', 'released_for_defined_use')),
  conditions TEXT,
  measures TEXT,
  scope TEXT NOT NULL DEFAULT '[]',
  users TEXT NOT NULL DEFAULT '[]',
  validity TEXT,
  residual_actions TEXT NOT NULL DEFAULT '[]',
  decided_by_id TEXT NOT NULL REFERENCES users(id),
  decided_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  -- A restricted release is meaningful only with conditions, measures, a
  -- perimeter, an audience, a validity and at least one accountable owner.
  CONSTRAINT release_decisions_restrictions_complete CHECK (outcome <> 'released_with_restrictions' OR (
    conditions IS NOT NULL AND length(trim(conditions)) > 0
    AND measures IS NOT NULL AND length(trim(measures)) > 0
    AND scope <> '[]'
    AND users <> '[]'
    AND residual_actions <> '[]'
    AND validity IS NOT NULL
    AND (validity = 'indefinite' OR validity GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')
  )),
  CONSTRAINT release_decisions_validity_format CHECK (
    validity IS NULL OR validity = 'indefinite' OR validity GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')
);

CREATE INDEX release_decisions_dossier ON release_decisions(site_id, dossier_id, decided_at);
CREATE INDEX release_decisions_revision ON release_decisions(revision_id, decided_at);

-- Decisions are historical acts: a later outcome is recorded as a new row.
CREATE TRIGGER release_decisions_no_update BEFORE UPDATE ON release_decisions
BEGIN SELECT RAISE(ABORT, 'release_decisions is append-only'); END;
CREATE TRIGGER release_decisions_no_delete BEFORE DELETE ON release_decisions
BEGIN SELECT RAISE(ABORT, 'release_decisions is append-only'); END;

CREATE TABLE audit_events_078 (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  entity_type TEXT NOT NULL CONSTRAINT audit_events_entity_type_check CHECK (entity_type IN ('hse_event', 'certification', 'tool', 'site', 'hse_asset', 'hse_inspection', 'hse_inspection_template', 'inspection_finding', 'purchase_order', 'purchase_order_item', 'package', 'package_item', 'shipment', 'shipment_receipt', 'deviation', 'task', 'place', 'asset', 'wbs_place_link', 'handover_dossier', 'handover_revision', 'handover_attestation', 'handover_release')),
  entity_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete', 'read', 'move', 'archive')),
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  changes TEXT NOT NULL
);
INSERT INTO audit_events_078 SELECT * FROM audit_events;
DROP TABLE audit_events;
ALTER TABLE audit_events_078 RENAME TO audit_events;
CREATE INDEX audit_events_site_at ON audit_events(site_id, at, id);
CREATE INDEX audit_events_site_entity ON audit_events(site_id, entity_type, entity_id, at, id);
