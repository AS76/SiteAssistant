-- C-07: attestations bound to the exact handover revision, the person and the
-- operational authority in force when they are recorded.
ALTER TABLE sessions ADD COLUMN reauthenticated_at TEXT;

CREATE TABLE handover_attestation_requirements (
  revision_id TEXT PRIMARY KEY NOT NULL REFERENCES handover_dossier_revisions(id),
  site_id TEXT NOT NULL REFERENCES sites(id),
  required_signatories INTEGER NOT NULL CHECK (required_signatories BETWEEN 1 AND 20),
  created_by_id TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_by_id TEXT NOT NULL REFERENCES users(id),
  updated_at TEXT NOT NULL
);

CREATE TABLE handover_attestations (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  dossier_id TEXT NOT NULL REFERENCES handover_dossiers(id),
  revision_id TEXT NOT NULL REFERENCES handover_dossier_revisions(id),
  revision_number INTEGER NOT NULL,
  revision_content_hash TEXT NOT NULL,
  position INTEGER NOT NULL,
  text TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES users(id),
  person_id TEXT NOT NULL,
  company_id TEXT,
  account_link_id TEXT NOT NULL,
  authority_role_id TEXT NOT NULL,
  delegation_id TEXT,
  application_role TEXT NOT NULL,
  reauthenticated_at TEXT NOT NULL,
  evidence TEXT NOT NULL,
  attestation_hash TEXT NOT NULL,
  attested_at TEXT NOT NULL,
  UNIQUE (revision_id, account_link_id),
  UNIQUE (revision_id, position),
  FOREIGN KEY (site_id, person_id) REFERENCES registry_people(site_id, id),
  FOREIGN KEY (site_id, company_id) REFERENCES registry_companies(site_id, id),
  FOREIGN KEY (site_id, account_link_id) REFERENCES registry_account_links(site_id, id),
  FOREIGN KEY (site_id, authority_role_id) REFERENCES registry_authority_roles(site_id, id),
  FOREIGN KEY (site_id, delegation_id) REFERENCES registry_authority_delegations(site_id, id)
);

CREATE INDEX handover_attestation_requirements_site ON handover_attestation_requirements(site_id, revision_id);
CREATE INDEX handover_attestations_revision ON handover_attestations(revision_id, position);
CREATE INDEX handover_attestations_person ON handover_attestations(site_id, person_id, attested_at);

-- Historical attestations are never rewritten or physically deleted.
CREATE TRIGGER handover_attestations_no_update BEFORE UPDATE ON handover_attestations
BEGIN SELECT RAISE(ABORT, 'handover_attestations is append-only'); END;
CREATE TRIGGER handover_attestations_no_delete BEFORE DELETE ON handover_attestations
BEGIN SELECT RAISE(ABORT, 'handover_attestations is append-only'); END;

CREATE TABLE audit_events_077 (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  entity_type TEXT NOT NULL CONSTRAINT audit_events_entity_type_check CHECK (entity_type IN ('hse_event', 'certification', 'tool', 'site', 'hse_asset', 'hse_inspection', 'hse_inspection_template', 'inspection_finding', 'purchase_order', 'purchase_order_item', 'package', 'package_item', 'shipment', 'shipment_receipt', 'deviation', 'task', 'place', 'asset', 'wbs_place_link', 'handover_dossier', 'handover_revision', 'handover_attestation')),
  entity_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete', 'read', 'move', 'archive')),
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  changes TEXT NOT NULL
);
INSERT INTO audit_events_077 SELECT * FROM audit_events;
DROP TABLE audit_events;
ALTER TABLE audit_events_077 RENAME TO audit_events;
CREATE INDEX audit_events_site_at ON audit_events(site_id, at, id);
CREATE INDEX audit_events_site_entity ON audit_events(site_id, entity_type, entity_id, at, id);
