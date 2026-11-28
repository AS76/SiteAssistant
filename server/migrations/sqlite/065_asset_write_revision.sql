ALTER TABLE assets ADD COLUMN revision INTEGER NOT NULL DEFAULT 1 CONSTRAINT assets_revision_check CHECK (typeof(revision) = 'integer' AND revision > 0);
