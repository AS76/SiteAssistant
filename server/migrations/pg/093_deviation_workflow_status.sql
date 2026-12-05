-- Internal workflow state is separate from the imported status projection.
ALTER TABLE deviations ADD COLUMN workflow_status TEXT
  CHECK (workflow_status IS NULL OR workflow_status IN ('open', 'approved', 'in_progress', 'work_completed', 'closed', 'rejected'));
CREATE INDEX IF NOT EXISTS deviations_site_workflow_status ON deviations(site_id, workflow_status);
