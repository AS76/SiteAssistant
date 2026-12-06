-- Quality and acceptance: the nonconformance report register.
--
-- An NCR records a nonconformance against the specified requirement. The
-- response, its acceptance, the resolution verification and the closure are
-- four distinct facts: accepting a response is not verifying that the works
-- were corrected, and closing an NCR is not contractual acceptance of the
-- works. The event history and the responses are append-only evidence.
CREATE TABLE quality_ncr_counters (
  site_id UUID PRIMARY KEY NOT NULL REFERENCES sites(id),
  last_number INTEGER NOT NULL CHECK (last_number >= 1)
);

-- The head. Numbering is per site and progressive; the counter table above is
-- the only authority for it, allocated with one atomic statement in the same
-- transaction that inserts the row. The number is immutable and never reused,
-- including after cancellation.
CREATE TABLE quality_ncrs (
  id UUID PRIMARY KEY NOT NULL,
  site_id UUID NOT NULL REFERENCES sites(id),
  number INTEGER NOT NULL CHECK (number >= 1),
  display_number TEXT NOT NULL,
  external_reference TEXT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('low', 'medium', 'high', 'critical')),
  source TEXT NOT NULL DEFAULT 'internal' CHECK (source IN ('internal', 'external', 'client', 'audit')),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'issued', 'response_recorded', 'response_accepted', 'resolution_verified', 'closed', 'cancelled')),
  place_id UUID NULL,
  asset_id UUID NULL,
  -- The registry id is a reference; the name is the snapshot shown in the
  -- record and is never rewritten when the registry entry changes later.
  responsible_company_id UUID NULL,
  responsible_company_name TEXT NOT NULL,
  -- The exact issued revision the nonconformance is about, of the same site.
  document_revision_id UUID NULL REFERENCES document_revisions(id),
  current_response_id UUID NULL,
  accepted_response_id UUID NULL,
  accepted_by_id UUID NULL REFERENCES users(id),
  accepted_at TIMESTAMPTZ NULL,
  resolution_verified_by_id UUID NULL REFERENCES users(id),
  resolution_verified_at TIMESTAMPTZ NULL,
  resolution_evidence_note TEXT NULL,
  closed_by_id UUID NULL REFERENCES users(id),
  closed_at TIMESTAMPTZ NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL,
  created_by UUID NOT NULL REFERENCES users(id),
  updated_at TIMESTAMPTZ NOT NULL,
  UNIQUE (site_id, number),
  UNIQUE (site_id, display_number),
  FOREIGN KEY (site_id, place_id) REFERENCES places(site_id, id),
  FOREIGN KEY (site_id, asset_id) REFERENCES assets(site_id, id),
  FOREIGN KEY (site_id, responsible_company_id) REFERENCES registry_companies(site_id, id)
);
CREATE INDEX quality_ncrs_site_status
  ON quality_ncrs(site_id, status, severity);
CREATE INDEX quality_ncrs_site_created
  ON quality_ncrs(site_id, created_at, id);
CREATE INDEX quality_ncrs_place
  ON quality_ncrs(site_id, place_id);
CREATE INDEX quality_ncrs_asset
  ON quality_ncrs(site_id, asset_id);
CREATE INDEX quality_ncrs_document_revision
  ON quality_ncrs(document_revision_id);

-- A response is immutable once recorded: a correction is a new response with
-- the next sequence number, and a rejection keeps the refused one in history.
CREATE TABLE quality_ncr_responses (
  id UUID PRIMARY KEY NOT NULL,
  ncr_id UUID NOT NULL REFERENCES quality_ncrs(id) ON DELETE CASCADE,
  site_id UUID NOT NULL REFERENCES sites(id),
  seq INTEGER NOT NULL CHECK (seq >= 1),
  disposition TEXT NOT NULL CHECK (disposition IN ('rework', 'repair', 'replace', 'reject', 'use_as_is', 'other')),
  note TEXT NOT NULL,
  technical_authorization_ref TEXT NULL,
  response_by_id UUID NOT NULL REFERENCES users(id),
  response_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  UNIQUE (ncr_id, seq)
);
CREATE INDEX quality_ncr_responses_ncr
  ON quality_ncr_responses(ncr_id, seq);

-- Event history is evidence: a later act is a new row, never a rewrite. One
-- deletion stays possible, and it is not a rewrite: removing the parent removes
-- its own history through the cascade above.
CREATE TABLE quality_ncr_events (
  id UUID PRIMARY KEY NOT NULL,
  ncr_id UUID NOT NULL REFERENCES quality_ncrs(id) ON DELETE CASCADE,
  site_id UUID NOT NULL REFERENCES sites(id),
  event TEXT NOT NULL CHECK (event IN ('issued', 'response_recorded', 'response_accepted', 'response_rejected', 'resolution_verified', 'closed', 'cancelled')),
  actor_id UUID NOT NULL REFERENCES users(id),
  at TIMESTAMPTZ NOT NULL,
  note TEXT NULL,
  version INTEGER NOT NULL,
  response_id UUID NULL REFERENCES quality_ncr_responses(id) ON DELETE SET NULL
);
CREATE INDEX quality_ncr_events_ncr
  ON quality_ncr_events(ncr_id, at, id);

-- PostgreSQL needs the referenced table before the constraint can be declared:
-- the two response pointers are added once quality_ncr_responses exists.
ALTER TABLE quality_ncrs ADD CONSTRAINT quality_ncrs_current_response_fk
  FOREIGN KEY (current_response_id) REFERENCES quality_ncr_responses(id) ON DELETE SET NULL;
ALTER TABLE quality_ncrs ADD CONSTRAINT quality_ncrs_accepted_response_fk
  FOREIGN KEY (accepted_response_id) REFERENCES quality_ncr_responses(id) ON DELETE SET NULL;

CREATE FUNCTION quality_ncr_responses_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM quality_ncrs WHERE id = OLD.ncr_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'quality_ncr_responses is append-only';
END;
$$;
CREATE TRIGGER quality_ncr_responses_no_mutation BEFORE UPDATE OR DELETE ON quality_ncr_responses
FOR EACH ROW EXECUTE FUNCTION quality_ncr_responses_append_only();
CREATE TRIGGER quality_ncr_responses_no_truncate BEFORE TRUNCATE ON quality_ncr_responses
FOR EACH STATEMENT EXECUTE FUNCTION quality_ncr_responses_append_only();

CREATE FUNCTION quality_ncr_events_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM quality_ncrs WHERE id = OLD.ncr_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'quality_ncr_events is append-only';
END;
$$;
CREATE TRIGGER quality_ncr_events_no_mutation BEFORE UPDATE OR DELETE ON quality_ncr_events
FOR EACH ROW EXECUTE FUNCTION quality_ncr_events_append_only();
CREATE TRIGGER quality_ncr_events_no_truncate BEFORE TRUNCATE ON quality_ncr_events
FOR EACH STATEMENT EXECUTE FUNCTION quality_ncr_events_append_only();

-- An NCR carries files in the existing attachments table and object store.
-- Widen the entity type list, keeping every existing row, as 038, 099, 102, 104
-- and 105 did.
ALTER TABLE attachments DROP CONSTRAINT attachments_entity_type_check;
ALTER TABLE attachments ADD CONSTRAINT attachments_entity_type_check
  CHECK (entity_type IN ('task', 'diary', 'site', 'hse_event', 'hse_inspection', 'deviation', 'client_message', 'document_revision', 'correspondence', 'quality_ncr', 'quality_ncr_response', 'quality_ncr_event'));

-- The NCR register is also a cross-entity audit act: widen the entity type
-- list, keeping every existing row, as 094, 099, 101, 103, 104 and 105 did.
ALTER TABLE audit_events DROP CONSTRAINT audit_events_entity_type_check;
ALTER TABLE audit_events ADD CONSTRAINT audit_events_entity_type_check
  CHECK (entity_type IN ('hse_event', 'certification', 'tool', 'site', 'hse_asset', 'hse_inspection', 'hse_inspection_template', 'inspection_finding', 'purchase_order', 'purchase_order_item', 'package', 'package_item', 'shipment', 'shipment_receipt', 'deviation', 'task', 'place', 'asset', 'wbs_place_link', 'handover_dossier', 'handover_revision', 'handover_attestation', 'handover_release', 'handover_release_state', 'handover_execution_link', 'workforce_person_link', 'workforce_company_link', 'workforce_team_link', 'site_role_assignment', 'wbs', 'client_message', 'member_workforce_link', 'progress_declaration', 'document', 'document_revision', 'correspondence', 'correspondence_snapshot', 'correspondence_transmittal_item', 'quality_ncr', 'quality_ncr_response'));
