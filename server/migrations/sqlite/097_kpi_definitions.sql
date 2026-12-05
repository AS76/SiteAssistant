-- KPI definitions: an explicit, versioned catalogue of what a number means,
-- instead of a fixed set of computed columns nobody can audit.
CREATE TABLE IF NOT EXISTS kpi_definitions (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  grain TEXT NOT NULL CHECK (grain IN ('site', 'section', 'wbs')),
  numerator TEXT NOT NULL CHECK (numerator IN ('ev_hours', 'pv_hours', 'bac_hours', 'ac_hours', 'progress_weighted', 'items_without_hours')),
  denominator TEXT NOT NULL CHECK (denominator IN ('bac_hours', 'pv_hours', 'ac_hours', 'none')),
  description TEXT,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL,
  UNIQUE (site_id, code)
);
CREATE INDEX IF NOT EXISTS kpi_definitions_site ON kpi_definitions(site_id, active);
