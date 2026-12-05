-- C-15B-6: versioned workforce source observations and company/team bridge.
-- The ledger sits outside the replaceable employees projection. It stores only
-- source identity, provenance and the operational labels needed by the bridge:
-- no hire/expiry dates, qualification, contact or health data.
CREATE TABLE workforce_source_versions (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  -- Deliberately no employee FK: projection imports may delete the employee row.
  employee_id TEXT NOT NULL,
  source_namespace TEXT NOT NULL,
  source_employee_no TEXT NOT NULL,
  source_entity_key_id TEXT,
  source_revision TEXT NOT NULL,
  import_kind TEXT NOT NULL CHECK (import_kind IN ('workbook', 'promotion')),
  import_ref TEXT,
  first_name TEXT,
  last_name TEXT,
  company TEXT,
  team TEXT,
  observed_at TEXT NOT NULL,
  closed_at TEXT,
  close_reason TEXT CHECK (close_reason IN ('superseded', 'disappeared', 'compensated'))
);
CREATE UNIQUE INDEX workforce_source_versions_open
  ON workforce_source_versions(site_id, employee_id) WHERE closed_at IS NULL;
CREATE INDEX workforce_source_versions_lookup
  ON workforce_source_versions(site_id, employee_id, observed_at);

ALTER TABLE workforce_person_links ADD COLUMN source_revision TEXT;

CREATE TABLE workforce_company_links (
  site_id TEXT NOT NULL REFERENCES sites(id),
  employee_id TEXT NOT NULL,
  source_namespace TEXT NOT NULL,
  source_employee_no TEXT NOT NULL,
  source_entity_key_id TEXT,
  source_revision TEXT,
  company_id TEXT,
  company_label TEXT,
  fact_date DATE NOT NULL,
  company_attributed_at TEXT,
  company_batch_id TEXT,
  PRIMARY KEY (site_id, employee_id),
  FOREIGN KEY (site_id, company_id) REFERENCES registry_companies(site_id, id)
);
CREATE INDEX workforce_company_links_company ON workforce_company_links(site_id, company_id);

CREATE TABLE workforce_team_links (
  site_id TEXT NOT NULL REFERENCES sites(id),
  employee_id TEXT NOT NULL,
  source_namespace TEXT NOT NULL,
  source_employee_no TEXT NOT NULL,
  source_entity_key_id TEXT,
  source_revision TEXT,
  team_id TEXT,
  team_label TEXT,
  fact_date DATE NOT NULL,
  team_attributed_at TEXT,
  team_batch_id TEXT,
  PRIMARY KEY (site_id, employee_id),
  FOREIGN KEY (site_id, team_id) REFERENCES registry_teams(site_id, id)
);
CREATE INDEX workforce_team_links_team ON workforce_team_links(site_id, team_id);

-- SQLite cannot alter a CHECK constraint in place, so the audit table is
-- rebuilt like 084 and 090 to admit the two new bridge entity types.
PRAGMA defer_foreign_keys = ON;
CREATE TABLE audit_events_091 (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  entity_type TEXT NOT NULL CONSTRAINT audit_events_entity_type_check CHECK (entity_type IN ('hse_event', 'certification', 'tool', 'site', 'hse_asset', 'hse_inspection', 'hse_inspection_template', 'inspection_finding', 'purchase_order', 'purchase_order_item', 'package', 'package_item', 'shipment', 'shipment_receipt', 'deviation', 'task', 'place', 'asset', 'wbs_place_link', 'handover_dossier', 'handover_revision', 'handover_attestation', 'handover_release', 'handover_release_state', 'handover_execution_link', 'workforce_person_link', 'workforce_company_link', 'workforce_team_link', 'site_role_assignment')),
  entity_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete', 'read', 'move', 'archive', 'revoke')),
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  changes TEXT NOT NULL
);
INSERT INTO audit_events_091 SELECT * FROM audit_events;
DROP TABLE audit_events;
ALTER TABLE audit_events_091 RENAME TO audit_events;
CREATE INDEX audit_events_site_at ON audit_events(site_id, at, id);
CREATE INDEX audit_events_site_entity ON audit_events(site_id, entity_type, entity_id, at, id);
