-- C-15B-6: versioned workforce source observations and company/team bridge.
-- The ledger sits outside the replaceable employees projection. It stores only
-- source identity, provenance and the operational labels needed by the bridge:
-- no hire/expiry dates, qualification, contact or health data.
CREATE TABLE workforce_source_versions (
  id UUID PRIMARY KEY NOT NULL,
  site_id UUID NOT NULL REFERENCES sites(id),
  -- Deliberately no employee FK: projection imports may delete the employee row.
  employee_id UUID NOT NULL,
  source_namespace TEXT NOT NULL,
  source_employee_no TEXT NOT NULL,
  source_entity_key_id UUID,
  source_revision TEXT NOT NULL,
  import_kind TEXT NOT NULL CHECK (import_kind IN ('workbook', 'promotion')),
  import_ref TEXT,
  first_name TEXT,
  last_name TEXT,
  company TEXT,
  team TEXT,
  observed_at TIMESTAMPTZ NOT NULL,
  closed_at TIMESTAMPTZ,
  close_reason TEXT CHECK (close_reason IN ('superseded', 'disappeared', 'compensated'))
);
CREATE UNIQUE INDEX workforce_source_versions_open
  ON workforce_source_versions(site_id, employee_id) WHERE closed_at IS NULL;
CREATE INDEX workforce_source_versions_lookup
  ON workforce_source_versions(site_id, employee_id, observed_at);

ALTER TABLE workforce_person_links ADD COLUMN source_revision TEXT;

CREATE TABLE workforce_company_links (
  site_id UUID NOT NULL REFERENCES sites(id),
  employee_id UUID NOT NULL,
  source_namespace TEXT NOT NULL,
  source_employee_no TEXT NOT NULL,
  source_entity_key_id UUID,
  source_revision TEXT,
  company_id UUID,
  company_label TEXT,
  fact_date DATE NOT NULL,
  company_attributed_at TIMESTAMPTZ,
  company_batch_id UUID,
  PRIMARY KEY (site_id, employee_id),
  FOREIGN KEY (site_id, company_id) REFERENCES registry_companies(site_id, id)
);
CREATE INDEX workforce_company_links_company ON workforce_company_links(site_id, company_id);

CREATE TABLE workforce_team_links (
  site_id UUID NOT NULL REFERENCES sites(id),
  employee_id UUID NOT NULL,
  source_namespace TEXT NOT NULL,
  source_employee_no TEXT NOT NULL,
  source_entity_key_id UUID,
  source_revision TEXT,
  team_id UUID,
  team_label TEXT,
  fact_date DATE NOT NULL,
  team_attributed_at TIMESTAMPTZ,
  team_batch_id UUID,
  PRIMARY KEY (site_id, employee_id),
  FOREIGN KEY (site_id, team_id) REFERENCES registry_teams(site_id, id)
);
CREATE INDEX workforce_team_links_team ON workforce_team_links(site_id, team_id);

ALTER TABLE audit_events DROP CONSTRAINT audit_events_entity_type_check;
ALTER TABLE audit_events ADD CONSTRAINT audit_events_entity_type_check
  CHECK (entity_type IN ('hse_event', 'certification', 'tool', 'site', 'hse_asset', 'hse_inspection', 'hse_inspection_template', 'inspection_finding', 'purchase_order', 'purchase_order_item', 'package', 'package_item', 'shipment', 'shipment_receipt', 'deviation', 'task', 'place', 'asset', 'wbs_place_link', 'handover_dossier', 'handover_revision', 'handover_attestation', 'handover_release', 'handover_release_state', 'handover_execution_link', 'workforce_person_link', 'workforce_company_link', 'workforce_team_link', 'site_role_assignment'));
