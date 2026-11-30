-- C-09: suspension and revocation of a recorded release decision. The event is
-- appended to the decision it refers to: the decision stays exactly as it was
-- recorded, and no event widens, extends or promotes anything.

-- The composite key lets the state event prove in the database that the
-- decision, the dossier and the site belong together.
CREATE UNIQUE INDEX release_decisions_scope ON release_decisions(site_id, dossier_id, id);

CREATE TABLE release_state_events (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  dossier_id TEXT NOT NULL REFERENCES handover_dossiers(id),
  decision_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('suspension', 'revocation')),
  reason TEXT NOT NULL CHECK (length(trim(reason)) > 0),
  -- An open-ended suspension stores NULL; a revocation is final at once and
  -- therefore never carries an end.
  suspended_until TEXT,
  actor_id TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  CONSTRAINT release_state_events_suspension_end CHECK (kind = 'suspension' OR suspended_until IS NULL),
  FOREIGN KEY (site_id, dossier_id, decision_id) REFERENCES release_decisions(site_id, dossier_id, id)
);

CREATE INDEX release_state_events_dossier ON release_state_events(site_id, dossier_id, decision_id);
CREATE INDEX release_state_events_decision ON release_state_events(decision_id, created_at);

-- State events are historical acts: a later event is recorded as a new row.
CREATE TRIGGER release_state_events_no_update BEFORE UPDATE ON release_state_events
BEGIN SELECT RAISE(ABORT, 'release_state_events is append-only'); END;
CREATE TRIGGER release_state_events_no_delete BEFORE DELETE ON release_state_events
BEGIN SELECT RAISE(ABORT, 'release_state_events is append-only'); END;

CREATE TABLE audit_events_079 (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  entity_type TEXT NOT NULL CONSTRAINT audit_events_entity_type_check CHECK (entity_type IN ('hse_event', 'certification', 'tool', 'site', 'hse_asset', 'hse_inspection', 'hse_inspection_template', 'inspection_finding', 'purchase_order', 'purchase_order_item', 'package', 'package_item', 'shipment', 'shipment_receipt', 'deviation', 'task', 'place', 'asset', 'wbs_place_link', 'handover_dossier', 'handover_revision', 'handover_attestation', 'handover_release', 'handover_release_state')),
  entity_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete', 'read', 'move', 'archive')),
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  changes TEXT NOT NULL
);
INSERT INTO audit_events_079 SELECT * FROM audit_events;
DROP TABLE audit_events;
ALTER TABLE audit_events_079 RENAME TO audit_events;
CREATE INDEX audit_events_site_at ON audit_events(site_id, at, id);
CREATE INDEX audit_events_site_entity ON audit_events(site_id, entity_type, entity_id, at, id);
