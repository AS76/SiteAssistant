-- Operational traceability from a replaceable workforce projection to the site registry.
-- This is not a personnel file and does not establish or imply employment.
CREATE TABLE workforce_person_links (
  site_id TEXT NOT NULL REFERENCES sites(id),
  -- Deliberately no employee FK: projection imports may delete this employee. The
  -- employee UUID and source number are provenance and are allowed to dangle.
  employee_id TEXT NOT NULL,
  source_namespace TEXT NOT NULL,
  source_employee_no TEXT NOT NULL,
  source_entity_key_id TEXT,
  person_id TEXT,
  person_label TEXT,
  fact_date DATE NOT NULL,
  person_attributed_at TEXT,
  person_batch_id TEXT,
  PRIMARY KEY (site_id, employee_id),
  FOREIGN KEY (site_id, person_id) REFERENCES registry_people(site_id, id)
);

CREATE INDEX workforce_person_links_person ON workforce_person_links(site_id, person_id);

CREATE TABLE audit_events_084 (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  entity_type TEXT NOT NULL CONSTRAINT audit_events_entity_type_check CHECK (entity_type IN ('hse_event', 'certification', 'tool', 'site', 'hse_asset', 'hse_inspection', 'hse_inspection_template', 'inspection_finding', 'purchase_order', 'purchase_order_item', 'package', 'package_item', 'shipment', 'shipment_receipt', 'deviation', 'task', 'place', 'asset', 'wbs_place_link', 'handover_dossier', 'handover_revision', 'handover_attestation', 'handover_release', 'handover_release_state', 'handover_execution_link', 'workforce_person_link')),
  entity_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete', 'read', 'move', 'archive')),
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  changes TEXT NOT NULL
);
INSERT INTO audit_events_084 SELECT * FROM audit_events;
DROP TABLE audit_events;
ALTER TABLE audit_events_084 RENAME TO audit_events;
CREATE INDEX audit_events_site_at ON audit_events(site_id, at, id);
CREATE INDEX audit_events_site_entity ON audit_events(site_id, entity_type, entity_id, at, id);
