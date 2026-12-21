-- Inspection and test plan points: operational evidence, not contractual acceptance.
-- A hold is linked to exactly one Site Progress item and blocks its declarations
-- until released. A witness may be linked too, but never participates in that gate.
CREATE TABLE itp_points (
  id UUID PRIMARY KEY NOT NULL,
  site_id UUID NOT NULL REFERENCES sites(id),
  code TEXT NOT NULL CHECK (char_length(btrim(code)) BETWEEN 1 AND 120),
  type TEXT NOT NULL CHECK (type IN ('hold', 'witness')),
  title TEXT NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 300),
  acceptance_criteria TEXT NOT NULL
    CHECK (char_length(btrim(acceptance_criteria)) BETWEEN 1 AND 20000),
  place_id UUID NULL,
  site_progress_item_id UUID NULL,
  document_revision_id UUID NULL REFERENCES document_revisions(id),
  status TEXT NOT NULL DEFAULT 'planned'
    CHECK (status IN ('planned', 'ready', 'verified', 'released', 'rejected')),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  verified_by UUID NULL REFERENCES users(id),
  verified_at TIMESTAMPTZ NULL,
  released_by UUID NULL REFERENCES users(id),
  released_at TIMESTAMPTZ NULL,
  rejected_by UUID NULL REFERENCES users(id),
  rejected_at TIMESTAMPTZ NULL,
  CONSTRAINT itp_points_hold_requires_item
    CHECK (type <> 'hold' OR site_progress_item_id IS NOT NULL),
  CONSTRAINT itp_points_site_progress_item_fk
    FOREIGN KEY (site_progress_item_id) REFERENCES site_progress_items(id) ON DELETE RESTRICT,
  FOREIGN KEY (site_id, place_id) REFERENCES places(site_id, id),
  UNIQUE (site_id, code)
);
CREATE INDEX itp_points_site_status ON itp_points(site_id, status);
CREATE INDEX itp_points_site_item ON itp_points(site_id, site_progress_item_id);
CREATE INDEX itp_points_site_type_status ON itp_points(site_id, type, status);

-- Every act, including witness notifications and waivers, is a separate row.
-- The parent and its history cannot be deleted through this register.
CREATE TABLE itp_point_events (
  id UUID PRIMARY KEY NOT NULL,
  point_id UUID NOT NULL REFERENCES itp_points(id) ON DELETE RESTRICT,
  site_id UUID NOT NULL REFERENCES sites(id),
  event TEXT NOT NULL
    CHECK (event IN ('created', 'ready', 'notified', 'verified', 'released', 'rejected', 'waived')),
  actor_id UUID NOT NULL REFERENCES users(id),
  at TIMESTAMPTZ NOT NULL,
  note TEXT NULL CHECK (note IS NULL OR char_length(note) <= 5000),
  version INTEGER NOT NULL CHECK (version >= 1),
  UNIQUE (point_id, version)
);
CREATE INDEX itp_point_events_point ON itp_point_events(point_id, at, id);

CREATE FUNCTION itp_point_events_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'itp_point_events is append-only';
END;
$$;
CREATE TRIGGER itp_point_events_no_mutation BEFORE UPDATE OR DELETE ON itp_point_events
FOR EACH ROW EXECUTE FUNCTION itp_point_events_append_only();
CREATE TRIGGER itp_point_events_no_truncate BEFORE TRUNCATE ON itp_point_events
FOR EACH STATEMENT EXECUTE FUNCTION itp_point_events_append_only();

ALTER TABLE audit_events DROP CONSTRAINT audit_events_entity_type_check;
ALTER TABLE audit_events ADD CONSTRAINT audit_events_entity_type_check
  CHECK (entity_type IN ('hse_event', 'certification', 'tool', 'site', 'hse_asset', 'hse_inspection', 'hse_inspection_template', 'inspection_finding', 'purchase_order', 'purchase_order_item', 'package', 'package_item', 'shipment', 'shipment_receipt', 'deviation', 'task', 'place', 'asset', 'wbs_place_link', 'handover_dossier', 'handover_revision', 'handover_attestation', 'handover_release', 'handover_release_state', 'handover_execution_link', 'workforce_person_link', 'workforce_company_link', 'workforce_team_link', 'site_role_assignment', 'wbs', 'client_message', 'member_workforce_link', 'progress_declaration', 'document', 'document_revision', 'correspondence', 'correspondence_snapshot', 'correspondence_transmittal_item', 'quality_ncr', 'quality_ncr_response', 'quality_wir', 'itp_point'));
