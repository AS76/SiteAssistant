ALTER TABLE assets ADD COLUMN revision INTEGER NOT NULL DEFAULT 1 CONSTRAINT assets_revision_check CHECK (revision > 0);
