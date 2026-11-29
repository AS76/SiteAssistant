CREATE TABLE inspection_findings (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  inspection_id TEXT NOT NULL REFERENCES hse_inspections(id),
  item_code TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('observation', 'non_conformity', 'immediate_danger', 'recommendation', 'to_verify')),
  description TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('low', 'medium', 'high')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'actioned', 'corrected', 'verified', 'closed', 'reopened')),
  task_id TEXT REFERENCES tasks(id),
  deviation_id TEXT REFERENCES deviations(id),
  hse_event_id TEXT REFERENCES hse_events(id),
  stop_work_declared BOOLEAN NOT NULL DEFAULT FALSE,
  raised_by_id TEXT NOT NULL REFERENCES users(id),
  raised_at TEXT NOT NULL,
  corrected_by_id TEXT REFERENCES users(id),
  corrected_at TEXT,
  verified_by_id TEXT REFERENCES users(id),
  verified_at TEXT,
  closed_at TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  supersedes_id TEXT REFERENCES inspection_findings(id),
  superseded_by_id TEXT REFERENCES inspection_findings(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX inspection_findings_inspection_raised ON inspection_findings(inspection_id, raised_at, id);
CREATE INDEX inspection_findings_site_status_raised ON inspection_findings(site_id, status, raised_at);

CREATE TABLE audit_events_073 (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  entity_type TEXT NOT NULL CONSTRAINT audit_events_entity_type_check CHECK (entity_type IN ('hse_event', 'certification', 'tool', 'site', 'hse_asset', 'hse_inspection', 'hse_inspection_template', 'inspection_finding', 'purchase_order', 'purchase_order_item', 'package', 'package_item', 'shipment', 'shipment_receipt', 'deviation', 'task', 'place', 'asset', 'wbs_place_link')),
  entity_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete', 'read', 'move', 'archive')),
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  changes TEXT NOT NULL
);
INSERT INTO audit_events_073 SELECT * FROM audit_events;
DROP TABLE audit_events;
ALTER TABLE audit_events_073 RENAME TO audit_events;
CREATE INDEX audit_events_site_at ON audit_events(site_id, at, id);
CREATE INDEX audit_events_site_entity ON audit_events(site_id, entity_type, entity_id, at, id);
