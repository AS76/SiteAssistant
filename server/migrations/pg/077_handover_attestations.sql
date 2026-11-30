-- C-07: attestations bound to the exact handover revision, the person and the
-- operational authority in force when they are recorded.
ALTER TABLE sessions ADD COLUMN reauthenticated_at TIMESTAMPTZ;

CREATE TABLE handover_attestation_requirements (
  revision_id UUID PRIMARY KEY NOT NULL REFERENCES handover_dossier_revisions(id),
  site_id UUID NOT NULL REFERENCES sites(id),
  required_signatories INTEGER NOT NULL CHECK (required_signatories BETWEEN 1 AND 20),
  created_by_id UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL,
  updated_by_id UUID NOT NULL REFERENCES users(id),
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE handover_attestations (
  id UUID PRIMARY KEY NOT NULL,
  site_id UUID NOT NULL REFERENCES sites(id),
  dossier_id UUID NOT NULL REFERENCES handover_dossiers(id),
  revision_id UUID NOT NULL REFERENCES handover_dossier_revisions(id),
  revision_number INTEGER NOT NULL,
  revision_content_hash TEXT NOT NULL,
  position INTEGER NOT NULL,
  text TEXT NOT NULL,
  account_id UUID NOT NULL REFERENCES users(id),
  person_id UUID NOT NULL,
  company_id UUID,
  account_link_id UUID NOT NULL,
  authority_role_id UUID NOT NULL,
  delegation_id UUID,
  application_role TEXT NOT NULL,
  reauthenticated_at TIMESTAMPTZ NOT NULL,
  evidence TEXT NOT NULL,
  attestation_hash TEXT NOT NULL,
  attested_at TIMESTAMPTZ NOT NULL,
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
CREATE FUNCTION handover_attestations_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'handover_attestations is append-only'; END;
$$;
CREATE TRIGGER handover_attestations_no_mutation BEFORE UPDATE OR DELETE ON handover_attestations
FOR EACH ROW EXECUTE FUNCTION handover_attestations_append_only();
CREATE TRIGGER handover_attestations_no_truncate BEFORE TRUNCATE ON handover_attestations
FOR EACH STATEMENT EXECUTE FUNCTION handover_attestations_append_only();

ALTER TABLE audit_events DROP CONSTRAINT audit_events_entity_type_check;
ALTER TABLE audit_events ADD CONSTRAINT audit_events_entity_type_check
  CHECK (entity_type IN ('hse_event', 'certification', 'tool', 'site', 'hse_asset', 'hse_inspection', 'hse_inspection_template', 'inspection_finding', 'purchase_order', 'purchase_order_item', 'package', 'package_item', 'shipment', 'shipment_receipt', 'deviation', 'task', 'place', 'asset', 'wbs_place_link', 'handover_dossier', 'handover_revision', 'handover_attestation'));
