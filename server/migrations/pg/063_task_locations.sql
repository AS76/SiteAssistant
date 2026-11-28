CREATE TABLE task_locations (
  id UUID NOT NULL,
  site_id UUID NOT NULL,
  task_id UUID NOT NULL,
  version INTEGER NOT NULL,
  place_id UUID NOT NULL,
  asset_id UUID,
  recorded_path TEXT NOT NULL,
  linked_at TIMESTAMPTZ NOT NULL,
  linked_by UUID NOT NULL,
  ended_at TIMESTAMPTZ,
  ended_by UUID,
  end_action TEXT,
  CONSTRAINT task_locations_pkey PRIMARY KEY (id),
  CONSTRAINT task_locations_task_version_key UNIQUE (site_id, task_id, version),
  CONSTRAINT task_locations_task_fk FOREIGN KEY (site_id, task_id) REFERENCES tasks(site_id, id),
  CONSTRAINT task_locations_place_fk FOREIGN KEY (site_id, place_id) REFERENCES places(site_id, id),
  CONSTRAINT task_locations_asset_fk FOREIGN KEY (site_id, asset_id) REFERENCES assets(site_id, id),
  CONSTRAINT task_locations_version_check CHECK (version > 0),
  CONSTRAINT task_locations_end_check CHECK (
    (ended_at IS NULL AND ended_by IS NULL AND end_action IS NULL)
    OR (ended_at IS NOT NULL AND ended_at >= linked_at AND ended_by IS NOT NULL
      AND end_action IS NOT NULL AND end_action IN ('removed', 'replaced'))
  )
);
CREATE UNIQUE INDEX task_locations_current ON task_locations(site_id, task_id) WHERE ended_at IS NULL;
CREATE INDEX task_locations_place ON task_locations(site_id, place_id);
CREATE INDEX task_locations_asset ON task_locations(site_id, asset_id);
