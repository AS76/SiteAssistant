-- Explicit due dates for deviations, with an append-only extension ledger.
--
-- The due date is a calendar date in the site time zone. `deviation_due_days`
-- is only a reference used when no explicit date is supplied: zero means the
-- same calendar day. The current value stays on `deviations.due_date`; every
-- later change is a new row in `deviation_due_history`, never an update.
--
-- `declared_completed_date` records the internal declaration that the work is
-- done. It is distinct from `closed_date`, which records the independent close.
ALTER TABLE sites ADD COLUMN deviation_due_days INTEGER NOT NULL DEFAULT 7
  CHECK (typeof(deviation_due_days) = 'integer' AND deviation_due_days BETWEEN 0 AND 365);

ALTER TABLE deviations ADD COLUMN declared_completed_date TEXT;
ALTER TABLE deviations ADD COLUMN due_date_day TEXT;
ALTER TABLE deviations ADD COLUMN internal_closed_date TEXT;

CREATE TABLE deviation_due_history (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  deviation_id TEXT NOT NULL REFERENCES deviations(id),
  from_date TEXT,
  to_date TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (length(trim(reason)) > 0),
  author_id TEXT NOT NULL REFERENCES users(id),
  at TEXT NOT NULL,
  authorised BOOLEAN NOT NULL CHECK (authorised IN (0, 1))
);
CREATE INDEX deviation_due_history_order ON deviation_due_history(deviation_id, at, id);
CREATE INDEX deviation_due_history_site ON deviation_due_history(site_id, deviation_id);

-- The ledger is evidence: a correction is a new extension, never a rewrite.
CREATE TRIGGER deviation_due_history_no_update BEFORE UPDATE ON deviation_due_history
BEGIN SELECT RAISE(ABORT, 'deviation_due_history is append-only'); END;
CREATE TRIGGER deviation_due_history_no_delete BEFORE DELETE ON deviation_due_history
BEGIN SELECT RAISE(ABORT, 'deviation_due_history is append-only'); END;
