ALTER TABLE attachments ADD COLUMN provenance_source TEXT;
ALTER TABLE attachments ADD COLUMN provenance_reason TEXT
  CONSTRAINT attachments_provenance_check CHECK (
    (provenance_source IS NULL AND provenance_reason IS NULL)
    OR (provenance_source IS NOT NULL AND provenance_reason IS NOT NULL AND uploaded_by IS NOT NULL
      AND length(trim(provenance_source)) BETWEEN 1 AND 80
      AND length(trim(provenance_reason)) BETWEEN 1 AND 1000)
  );

CREATE UNIQUE INDEX attachments_site_id_id ON attachments(site_id, id);
CREATE TABLE attachment_locations (
  id UUID PRIMARY KEY NOT NULL,
  site_id UUID NOT NULL,
  attachment_id UUID NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  source TEXT NOT NULL CHECK (source IN ('attachment', 'task')),
  place_id UUID,
  asset_id UUID,
  recorded_path TEXT NOT NULL,
  linked_at TIMESTAMPTZ NOT NULL,
  linked_by UUID NOT NULL REFERENCES users(id),
  ended_at TIMESTAMPTZ,
  ended_by UUID REFERENCES users(id),
  end_action TEXT,
  FOREIGN KEY (site_id, attachment_id) REFERENCES attachments(site_id, id),
  FOREIGN KEY (site_id, place_id) REFERENCES places(site_id, id),
  FOREIGN KEY (site_id, asset_id) REFERENCES assets(site_id, id),
  UNIQUE (site_id, attachment_id, version),
  CHECK (place_id IS NOT NULL OR asset_id IS NOT NULL),
  CHECK (
    (ended_at IS NULL AND ended_by IS NULL AND end_action IS NULL)
    OR (ended_at IS NOT NULL AND ended_at >= linked_at AND ended_by IS NOT NULL
      AND end_action IS NOT NULL AND end_action IN ('removed', 'replaced'))
  )
);
CREATE UNIQUE INDEX attachment_locations_current ON attachment_locations(site_id, attachment_id) WHERE ended_at IS NULL;
CREATE INDEX attachment_locations_place ON attachment_locations(site_id, place_id);
CREATE INDEX attachment_locations_asset ON attachment_locations(site_id, asset_id);
