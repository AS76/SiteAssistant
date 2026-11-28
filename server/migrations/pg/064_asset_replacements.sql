CREATE TABLE asset_replacements (
  site_id UUID NOT NULL,
  predecessor_id UUID NOT NULL,
  successor_id UUID NOT NULL,
  effective_at TIMESTAMPTZ NOT NULL,
  reason TEXT NOT NULL,
  proposed_tag TEXT,
  proposed_at TIMESTAMPTZ,
  CONSTRAINT asset_replacements_pkey PRIMARY KEY (site_id, predecessor_id),
  CONSTRAINT asset_replacements_successor_key UNIQUE (site_id, successor_id),
  CONSTRAINT asset_replacements_predecessor_fk FOREIGN KEY (site_id, predecessor_id) REFERENCES assets(site_id, id),
  CONSTRAINT asset_replacements_successor_fk FOREIGN KEY (site_id, successor_id) REFERENCES assets(site_id, id),
  CONSTRAINT asset_replacements_distinct_check CHECK (predecessor_id <> successor_id),
  CONSTRAINT asset_replacements_proposal_check CHECK ((proposed_tag IS NULL) = (proposed_at IS NULL))
);
