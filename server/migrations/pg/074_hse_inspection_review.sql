ALTER TABLE hse_inspections ADD COLUMN status TEXT NOT NULL DEFAULT 'submitted'
  CHECK (status IN ('submitted', 'reviewed', 'closed', 'reopened'));
ALTER TABLE hse_inspections ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
ALTER TABLE hse_inspections ADD COLUMN supersedes_id UUID REFERENCES hse_inspections(id);
ALTER TABLE hse_inspections ADD COLUMN superseded_by_id UUID REFERENCES hse_inspections(id);
ALTER TABLE hse_inspections ADD COLUMN submitted_by_id UUID REFERENCES users(id);
ALTER TABLE hse_inspections ADD COLUMN submitted_at TEXT;
ALTER TABLE hse_inspections ADD COLUMN reviewed_by_id UUID REFERENCES users(id);
ALTER TABLE hse_inspections ADD COLUMN reviewed_at TEXT;
ALTER TABLE hse_inspections ADD COLUMN closed_at TEXT;
