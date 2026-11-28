CREATE TABLE wbs_place_links (
  id UUID PRIMARY KEY NOT NULL,
  site_id UUID NOT NULL,
  wbs_id UUID NOT NULL,
  place_id UUID NOT NULL,
  version INTEGER NOT NULL CONSTRAINT wbs_place_links_version_check CHECK (version > 0),
  valid_from TIMESTAMPTZ NOT NULL,
  valid_to TIMESTAMPTZ,
  created_by UUID NOT NULL REFERENCES users(id),
  ended_by UUID REFERENCES users(id),
  reason TEXT,
  end_reason TEXT,
  provenance TEXT NOT NULL DEFAULT 'explicit' CONSTRAINT wbs_place_links_provenance_check CHECK (provenance = 'explicit'),
  recorded_path TEXT NOT NULL,
  CONSTRAINT wbs_place_links_interval_check CHECK (valid_to IS NULL OR valid_to > valid_from),
  CONSTRAINT wbs_place_links_end_check CHECK (
    (valid_to IS NULL AND ended_by IS NULL AND end_reason IS NULL)
    OR (valid_to IS NOT NULL AND ended_by IS NOT NULL AND end_reason IS NOT NULL)
  ),
  CONSTRAINT wbs_place_links_pair_version_key UNIQUE (site_id, wbs_id, place_id, version),
  CONSTRAINT wbs_place_links_wbs_fk FOREIGN KEY (wbs_id, site_id) REFERENCES project_structure(id, site_id),
  CONSTRAINT wbs_place_links_place_fk FOREIGN KEY (site_id, place_id) REFERENCES places(site_id, id)
);
CREATE UNIQUE INDEX wbs_place_links_active_pair ON wbs_place_links(site_id, wbs_id, place_id) WHERE valid_to IS NULL;
CREATE INDEX wbs_place_links_by_wbs ON wbs_place_links(site_id, wbs_id, valid_from);
CREATE INDEX wbs_place_links_by_place ON wbs_place_links(site_id, place_id, valid_from);

ALTER TABLE audit_events DROP CONSTRAINT audit_events_entity_type_check;
ALTER TABLE audit_events ADD CONSTRAINT audit_events_entity_type_check
  CHECK (entity_type IN ('hse_event', 'certification', 'tool', 'site', 'hse_asset', 'hse_inspection', 'purchase_order', 'purchase_order_item', 'package', 'package_item', 'shipment', 'shipment_receipt', 'deviation', 'task', 'place', 'asset', 'wbs_place_link'));
