-- Punch list: localised operational leftovers on one place or asset.
-- A blocking item in any non-terminal state blocks release decisions and
-- execution use for the exact same area reference; closed and rejected are
-- terminal in this slice. History is append-only and every act is audited.
CREATE TABLE punch_items (
  id UUID PRIMARY KEY NOT NULL,
  site_id UUID NOT NULL REFERENCES sites(id),
  place_id UUID NULL,
  asset_id UUID NULL,
  title TEXT NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 300),
  description TEXT NOT NULL CHECK (char_length(btrim(description)) BETWEEN 1 AND 20000),
  severity TEXT NOT NULL CHECK (severity IN ('blocking', 'major', 'minor')),
  responsible_team_id UUID NULL,
  responsible_company_id UUID NULL,
  requested_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'in_progress', 'resolved', 'verified', 'closed', 'rejected')),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  resolution_note TEXT NULL CHECK (resolution_note IS NULL OR char_length(resolution_note) <= 5000),
  resolved_by UUID NULL REFERENCES users(id),
  resolved_at TIMESTAMPTZ NULL,
  verified_by UUID NULL REFERENCES users(id),
  verified_at TIMESTAMPTZ NULL,
  closed_by UUID NULL REFERENCES users(id),
  closed_at TIMESTAMPTZ NULL,
  rejected_by UUID NULL REFERENCES users(id),
  rejected_at TIMESTAMPTZ NULL,
  rejection_note TEXT NULL CHECK (rejection_note IS NULL OR char_length(rejection_note) <= 5000),
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  CONSTRAINT punch_items_area_exactly_one
    CHECK ((place_id IS NOT NULL) <> (asset_id IS NOT NULL)),
  CONSTRAINT punch_items_responsible_exactly_one
    CHECK ((responsible_team_id IS NOT NULL) <> (responsible_company_id IS NOT NULL)),
  CONSTRAINT punch_items_place_fk FOREIGN KEY (site_id, place_id) REFERENCES places(site_id, id),
  CONSTRAINT punch_items_asset_fk FOREIGN KEY (site_id, asset_id) REFERENCES assets(site_id, id),
  CONSTRAINT punch_items_team_fk FOREIGN KEY (site_id, responsible_team_id) REFERENCES registry_teams(site_id, id),
  CONSTRAINT punch_items_company_fk
    FOREIGN KEY (site_id, responsible_company_id) REFERENCES registry_companies(site_id, id),
  CONSTRAINT punch_items_resolved_state CHECK (
    status NOT IN ('resolved', 'verified', 'closed')
    OR (resolved_by IS NOT NULL AND resolved_at IS NOT NULL AND resolution_note IS NOT NULL)
  ),
  CONSTRAINT punch_items_verified_state CHECK (
    status NOT IN ('verified', 'closed') OR (verified_by IS NOT NULL AND verified_at IS NOT NULL)
  ),
  CONSTRAINT punch_items_closed_state CHECK (
    status <> 'closed' OR (closed_by IS NOT NULL AND closed_at IS NOT NULL)
  ),
  CONSTRAINT punch_items_rejected_state CHECK (
    status <> 'rejected' OR (rejected_by IS NOT NULL AND rejected_at IS NOT NULL AND rejection_note IS NOT NULL)
  ),
  CONSTRAINT punch_items_independent_verifier
    CHECK (verified_by IS NULL OR resolved_by IS NULL OR verified_by <> resolved_by),
  CONSTRAINT punch_items_independent_closer
    CHECK (closed_by IS NULL OR resolved_by IS NULL OR closed_by <> resolved_by),
  CONSTRAINT punch_items_independent_rejecter
    CHECK (rejected_by IS NULL OR resolved_by IS NULL OR rejected_by <> resolved_by)
);
CREATE INDEX punch_items_site_status ON punch_items(site_id, status);
CREATE INDEX punch_items_site_place_status ON punch_items(site_id, place_id, status);
CREATE INDEX punch_items_site_asset_status ON punch_items(site_id, asset_id, status);
CREATE INDEX punch_items_site_severity_status ON punch_items(site_id, severity, status);

CREATE TABLE punch_item_events (
  id UUID PRIMARY KEY NOT NULL,
  item_id UUID NOT NULL REFERENCES punch_items(id) ON DELETE RESTRICT,
  site_id UUID NOT NULL REFERENCES sites(id),
  event TEXT NOT NULL CHECK (event IN
    ('created', 'started', 'resolved', 'verified', 'closed', 'rejected', 'verification_failed')),
  actor_id UUID NOT NULL REFERENCES users(id),
  at TIMESTAMPTZ NOT NULL,
  note TEXT NULL CHECK (note IS NULL OR char_length(note) <= 5000),
  version INTEGER NOT NULL CHECK (version >= 1),
  UNIQUE (item_id, version)
);
CREATE INDEX punch_item_events_item ON punch_item_events(item_id, at, id);

CREATE FUNCTION punch_item_events_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'punch_item_events is append-only';
END;
$$;
CREATE TRIGGER punch_item_events_no_mutation BEFORE UPDATE OR DELETE ON punch_item_events
FOR EACH ROW EXECUTE FUNCTION punch_item_events_append_only();
CREATE TRIGGER punch_item_events_no_truncate BEFORE TRUNCATE ON punch_item_events
FOR EACH STATEMENT EXECUTE FUNCTION punch_item_events_append_only();

ALTER TABLE audit_events DROP CONSTRAINT audit_events_entity_type_check;
ALTER TABLE audit_events ADD CONSTRAINT audit_events_entity_type_check
  CHECK (entity_type IN ('hse_event', 'certification', 'tool', 'site', 'hse_asset', 'hse_inspection', 'hse_inspection_template', 'inspection_finding', 'purchase_order', 'purchase_order_item', 'package', 'package_item', 'shipment', 'shipment_receipt', 'deviation', 'task', 'place', 'asset', 'wbs_place_link', 'handover_dossier', 'handover_revision', 'handover_attestation', 'handover_release', 'handover_release_state', 'handover_execution_link', 'workforce_person_link', 'workforce_company_link', 'workforce_team_link', 'site_role_assignment', 'wbs', 'client_message', 'member_workforce_link', 'progress_declaration', 'document', 'document_revision', 'correspondence', 'correspondence_snapshot', 'correspondence_transmittal_item', 'quality_ncr', 'quality_ncr_response', 'quality_wir', 'itp_point', 'punch_item'));
