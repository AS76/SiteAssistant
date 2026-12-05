-- Baseline and freeze declarations for the editable current schedule.
-- project_structure stays the current schedule. A baseline is an immutable
-- copy taken explicitly by the project manager; a freeze additionally pins the
-- cutoff, the time zone, the referenced baseline revision and the KPI rules.
-- Imports and source reconciliation never write to these tables.
CREATE TABLE schedule_baselines (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  revision_no INTEGER NOT NULL CHECK (revision_no >= 0),
  kind TEXT NOT NULL CHECK (kind IN ('original', 'revised')),
  supersedes_id TEXT,
  label TEXT,
  motivation TEXT,
  schedule_digest TEXT NOT NULL,
  item_count INTEGER NOT NULL CHECK (item_count >= 0),
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  UNIQUE (site_id, revision_no),
  UNIQUE (id, site_id),
  FOREIGN KEY (supersedes_id, site_id) REFERENCES schedule_baselines(id, site_id),
  CHECK (
    (kind = 'original' AND revision_no = 0 AND supersedes_id IS NULL)
    OR
    (kind = 'revised' AND revision_no > 0 AND supersedes_id IS NOT NULL
      AND motivation IS NOT NULL AND length(trim(motivation)) > 0)
  )
);
CREATE UNIQUE INDEX schedule_baselines_original
  ON schedule_baselines(site_id) WHERE kind = 'original';
CREATE INDEX schedule_baselines_site_history
  ON schedule_baselines(site_id, revision_no);

CREATE TABLE schedule_baseline_items (
  id TEXT PRIMARY KEY NOT NULL,
  baseline_id TEXT NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  schedule_item_id TEXT NOT NULL,
  wbs_code TEXT NOT NULL,
  description TEXT,
  parent_item_id TEXT,
  level INTEGER NOT NULL,
  sort_order INTEGER,
  summary_task BOOLEAN,
  planned_start TEXT,
  planned_finish TEXT,
  actual_start TEXT,
  actual_finish TEXT,
  planned_hours NUMERIC,
  progress_pct NUMERIC,
  section TEXT,
  plc_area TEXT,
  assigned_to TEXT,
  archived BOOLEAN,
  UNIQUE (baseline_id, schedule_item_id),
  FOREIGN KEY (baseline_id, site_id) REFERENCES schedule_baselines(id, site_id)
);
CREATE INDEX schedule_baseline_items_order
  ON schedule_baseline_items(baseline_id, level, sort_order, wbs_code, schedule_item_id);

CREATE TABLE schedule_freezes (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  freeze_no INTEGER NOT NULL CHECK (freeze_no >= 1),
  supersedes_id TEXT,
  baseline_id TEXT NOT NULL,
  baseline_revision_no INTEGER NOT NULL CHECK (baseline_revision_no >= 0),
  cutoff_at TEXT NOT NULL,
  time_zone TEXT NOT NULL CHECK (length(trim(time_zone)) > 0),
  schedule_digest TEXT NOT NULL,
  schedule_item_count INTEGER NOT NULL CHECK (schedule_item_count >= 0),
  kpi_rules_json TEXT NOT NULL,
  motivation TEXT NOT NULL CHECK (length(trim(motivation)) > 0),
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  UNIQUE (site_id, freeze_no),
  UNIQUE (id, site_id),
  FOREIGN KEY (supersedes_id, site_id) REFERENCES schedule_freezes(id, site_id),
  FOREIGN KEY (baseline_id, site_id) REFERENCES schedule_baselines(id, site_id)
);
CREATE INDEX schedule_freezes_site_history
  ON schedule_freezes(site_id, freeze_no);

CREATE TABLE schedule_freeze_items (
  id TEXT PRIMARY KEY NOT NULL,
  freeze_id TEXT NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  schedule_item_id TEXT NOT NULL,
  wbs_code TEXT NOT NULL,
  description TEXT,
  parent_item_id TEXT,
  level INTEGER NOT NULL,
  sort_order INTEGER,
  summary_task BOOLEAN,
  planned_start TEXT,
  planned_finish TEXT,
  actual_start TEXT,
  actual_finish TEXT,
  planned_hours NUMERIC,
  progress_pct NUMERIC,
  section TEXT,
  plc_area TEXT,
  assigned_to TEXT,
  archived BOOLEAN,
  UNIQUE (freeze_id, schedule_item_id),
  FOREIGN KEY (freeze_id, site_id) REFERENCES schedule_freezes(id, site_id)
);
CREATE INDEX schedule_freeze_items_order
  ON schedule_freeze_items(freeze_id, level, sort_order, wbs_code, schedule_item_id);

-- Baselines, freeze declarations and their captured rows are historical
-- evidence. A correction is a new numbered revision, never an update.
CREATE TRIGGER schedule_baselines_no_update BEFORE UPDATE ON schedule_baselines
BEGIN SELECT RAISE(ABORT, 'schedule_baselines is append-only'); END;
CREATE TRIGGER schedule_baselines_no_delete BEFORE DELETE ON schedule_baselines
BEGIN SELECT RAISE(ABORT, 'schedule_baselines is append-only'); END;
CREATE TRIGGER schedule_baseline_items_no_update BEFORE UPDATE ON schedule_baseline_items
BEGIN SELECT RAISE(ABORT, 'schedule_baseline_items is append-only'); END;
CREATE TRIGGER schedule_baseline_items_no_delete BEFORE DELETE ON schedule_baseline_items
BEGIN SELECT RAISE(ABORT, 'schedule_baseline_items is append-only'); END;
CREATE TRIGGER schedule_freezes_no_update BEFORE UPDATE ON schedule_freezes
BEGIN SELECT RAISE(ABORT, 'schedule_freezes is append-only'); END;
CREATE TRIGGER schedule_freezes_no_delete BEFORE DELETE ON schedule_freezes
BEGIN SELECT RAISE(ABORT, 'schedule_freezes is append-only'); END;
CREATE TRIGGER schedule_freeze_items_no_update BEFORE UPDATE ON schedule_freeze_items
BEGIN SELECT RAISE(ABORT, 'schedule_freeze_items is append-only'); END;
CREATE TRIGGER schedule_freeze_items_no_delete BEFORE DELETE ON schedule_freeze_items
BEGIN SELECT RAISE(ABORT, 'schedule_freeze_items is append-only'); END;
