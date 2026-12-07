-- Quality and acceptance: the work inspection request register.
--
-- A WIR asks for a piece of work to be inspected and records the outcome of
-- that inspection. It names the exact place, optionally the asset and the exact
-- issued document revision that specifies the work. The inspection is a second
-- act by another person: the requester cannot inspect their own request, and a
-- failed WIR stays as evidence. The event history is append-only.
CREATE TABLE quality_wir_counters (
  site_id UUID PRIMARY KEY NOT NULL REFERENCES sites(id),
  last_number INTEGER NOT NULL CHECK (last_number >= 1)
);

-- The head. Numbering is per site and progressive; the counter table above is
-- the only authority for it, allocated with one atomic statement in the same
-- transaction that inserts the row. The number is immutable and never reused,
-- including after cancellation.
CREATE TABLE quality_wirs (
  id UUID PRIMARY KEY NOT NULL,
  site_id UUID NOT NULL REFERENCES sites(id),
  number INTEGER NOT NULL CHECK (number >= 1),
  display_number TEXT NOT NULL,
  external_reference TEXT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  -- The place the inspection is about: mandatory and of the same site.
  place_id UUID NOT NULL,
  asset_id UUID NULL,
  -- The exact issued revision the work is specified by, of the same site.
  document_revision_id UUID NULL REFERENCES document_revisions(id),
  -- A free text point of the inspection and test plan: recorded as written and
  -- never interpreted until the ITP slice gives it a reference.
  itp_point_code TEXT NULL,
  requested_by_id UUID NOT NULL REFERENCES users(id),
  requested_at TIMESTAMPTZ NOT NULL,
  inspector_id UUID NULL REFERENCES users(id),
  inspected_at TIMESTAMPTZ NULL,
  outcome_note TEXT NULL,
  -- The NCR raised from a failed inspection, of the same site and not cancelled.
  quality_ncr_id UUID NULL REFERENCES quality_ncrs(id),
  -- A re-inspection is a new WIR that names the previous one; the previous
  -- stays failed and immutable.
  supersedes_wir_id UUID NULL REFERENCES quality_wirs(id),
  status TEXT NOT NULL DEFAULT 'requested'
    CHECK (status IN ('requested', 'passed', 'failed', 'closed', 'cancelled')),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  UNIQUE (site_id, number),
  UNIQUE (site_id, display_number),
  FOREIGN KEY (site_id, place_id) REFERENCES places(site_id, id),
  FOREIGN KEY (site_id, asset_id) REFERENCES assets(site_id, id)
);
CREATE INDEX quality_wirs_site_status
  ON quality_wirs(site_id, status);
CREATE INDEX quality_wirs_site_created
  ON quality_wirs(site_id, created_at, id);
CREATE INDEX quality_wirs_place
  ON quality_wirs(site_id, place_id);
CREATE INDEX quality_wirs_document_revision
  ON quality_wirs(document_revision_id);

-- Event history is evidence: a later act is a new row, never a rewrite. One
-- deletion stays possible, and it is not a rewrite: removing the parent removes
-- its own history through the cascade above.
CREATE TABLE quality_wir_events (
  id UUID PRIMARY KEY NOT NULL,
  wir_id UUID NOT NULL REFERENCES quality_wirs(id) ON DELETE CASCADE,
  site_id UUID NOT NULL REFERENCES sites(id),
  event TEXT NOT NULL CHECK (event IN ('requested', 'inspected', 'closed', 'cancelled')),
  actor_id UUID NOT NULL REFERENCES users(id),
  at TIMESTAMPTZ NOT NULL,
  note TEXT NULL,
  version INTEGER NOT NULL
);
CREATE INDEX quality_wir_events_wir
  ON quality_wir_events(wir_id, at, id);

CREATE FUNCTION quality_wir_events_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM quality_wirs WHERE id = OLD.wir_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'quality_wir_events is append-only';
END;
$$;
CREATE TRIGGER quality_wir_events_no_mutation BEFORE UPDATE OR DELETE ON quality_wir_events
FOR EACH ROW EXECUTE FUNCTION quality_wir_events_append_only();
CREATE TRIGGER quality_wir_events_no_truncate BEFORE TRUNCATE ON quality_wir_events
FOR EACH STATEMENT EXECUTE FUNCTION quality_wir_events_append_only();

-- A WIR carries files in the existing attachments table and object store.
-- Widen the entity type list, keeping every existing row, as 038, 099, 102, 104,
-- 105 and 106 did.
ALTER TABLE attachments DROP CONSTRAINT attachments_entity_type_check;
ALTER TABLE attachments ADD CONSTRAINT attachments_entity_type_check
  CHECK (entity_type IN ('task', 'diary', 'site', 'hse_event', 'hse_inspection', 'deviation', 'client_message', 'document_revision', 'correspondence', 'quality_ncr', 'quality_ncr_response', 'quality_ncr_event', 'quality_wir'));

-- The WIR register is also a cross-entity audit act: widen the entity type
-- list, keeping every existing row, as 094, 099, 101, 103, 104, 105 and 106 did.
ALTER TABLE audit_events DROP CONSTRAINT audit_events_entity_type_check;
ALTER TABLE audit_events ADD CONSTRAINT audit_events_entity_type_check
  CHECK (entity_type IN ('hse_event', 'certification', 'tool', 'site', 'hse_asset', 'hse_inspection', 'hse_inspection_template', 'inspection_finding', 'purchase_order', 'purchase_order_item', 'package', 'package_item', 'shipment', 'shipment_receipt', 'deviation', 'task', 'place', 'asset', 'wbs_place_link', 'handover_dossier', 'handover_revision', 'handover_attestation', 'handover_release', 'handover_release_state', 'handover_execution_link', 'workforce_person_link', 'workforce_company_link', 'workforce_team_link', 'site_role_assignment', 'wbs', 'client_message', 'member_workforce_link', 'progress_declaration', 'document', 'document_revision', 'correspondence', 'correspondence_snapshot', 'correspondence_transmittal_item', 'quality_ncr', 'quality_ncr_response', 'quality_wir'));
