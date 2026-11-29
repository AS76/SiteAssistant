CREATE TABLE inspection_findings (
  id UUID PRIMARY KEY NOT NULL,
  site_id UUID NOT NULL REFERENCES sites(id),
  inspection_id UUID NOT NULL REFERENCES hse_inspections(id),
  item_code TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('observation', 'non_conformity', 'immediate_danger', 'recommendation', 'to_verify')),
  description TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('low', 'medium', 'high')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'actioned', 'corrected', 'verified', 'closed', 'reopened')),
  task_id UUID REFERENCES tasks(id),
  deviation_id UUID REFERENCES deviations(id),
  hse_event_id UUID REFERENCES hse_events(id),
  stop_work_declared BOOLEAN NOT NULL DEFAULT FALSE,
  raised_by_id UUID NOT NULL REFERENCES users(id),
  raised_at TEXT NOT NULL,
  corrected_by_id UUID REFERENCES users(id),
  corrected_at TEXT,
  verified_by_id UUID REFERENCES users(id),
  verified_at TEXT,
  closed_at TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  supersedes_id UUID REFERENCES inspection_findings(id),
  superseded_by_id UUID REFERENCES inspection_findings(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX inspection_findings_inspection_raised ON inspection_findings(inspection_id, raised_at, id);
CREATE INDEX inspection_findings_site_status_raised ON inspection_findings(site_id, status, raised_at);

ALTER TABLE audit_events DROP CONSTRAINT audit_events_entity_type_check;
ALTER TABLE audit_events ADD CONSTRAINT audit_events_entity_type_check
  CHECK (entity_type IN ('hse_event', 'certification', 'tool', 'site', 'hse_asset', 'hse_inspection', 'hse_inspection_template', 'inspection_finding', 'purchase_order', 'purchase_order_item', 'package', 'package_item', 'shipment', 'shipment_receipt', 'deviation', 'task', 'place', 'asset', 'wbs_place_link'));
