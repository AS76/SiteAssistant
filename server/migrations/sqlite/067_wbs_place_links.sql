CREATE TABLE wbs_place_links (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL,
  wbs_id TEXT NOT NULL,
  place_id TEXT NOT NULL,
  version INTEGER NOT NULL CONSTRAINT wbs_place_links_version_check CHECK (version > 0),
  valid_from TEXT NOT NULL,
  valid_to TEXT,
  created_by TEXT NOT NULL REFERENCES users(id),
  ended_by TEXT REFERENCES users(id),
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

CREATE TABLE audit_events_067 (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  entity_type TEXT NOT NULL CONSTRAINT audit_events_entity_type_check CHECK (entity_type IN ('hse_event', 'certification', 'tool', 'site', 'hse_asset', 'hse_inspection', 'purchase_order', 'purchase_order_item', 'package', 'package_item', 'shipment', 'shipment_receipt', 'deviation', 'task', 'place', 'asset', 'wbs_place_link')),
  entity_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete', 'read', 'move', 'archive')),
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  changes TEXT NOT NULL
);
INSERT INTO audit_events_067 SELECT * FROM audit_events;
DROP TABLE audit_events;
ALTER TABLE audit_events_067 RENAME TO audit_events;
CREATE INDEX audit_events_site_at ON audit_events(site_id, at, id);
CREATE INDEX audit_events_site_entity ON audit_events(site_id, entity_type, entity_id, at, id);
