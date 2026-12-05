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
  CONSTRAINT sites_deviation_due_days_check CHECK (deviation_due_days BETWEEN 0 AND 365);

ALTER TABLE deviations ADD COLUMN declared_completed_date DATE;
ALTER TABLE deviations ADD COLUMN due_date_day DATE;
ALTER TABLE deviations ADD COLUMN internal_closed_date DATE;

CREATE TABLE deviation_due_history (
  id UUID PRIMARY KEY NOT NULL,
  site_id UUID NOT NULL REFERENCES sites(id),
  deviation_id UUID NOT NULL REFERENCES deviations(id),
  from_date DATE,
  to_date DATE NOT NULL,
  reason TEXT NOT NULL CHECK (length(trim(reason)) > 0),
  author_id UUID NOT NULL REFERENCES users(id),
  at TIMESTAMPTZ NOT NULL,
  authorised BOOLEAN NOT NULL
);
CREATE INDEX deviation_due_history_order ON deviation_due_history(deviation_id, at, id);
CREATE INDEX deviation_due_history_site ON deviation_due_history(site_id, deviation_id);

-- The ledger is evidence: a correction is a new extension, never a rewrite.
CREATE FUNCTION deviation_due_history_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME; END;
$$;
CREATE TRIGGER deviation_due_history_no_mutation BEFORE UPDATE OR DELETE ON deviation_due_history
FOR EACH ROW EXECUTE FUNCTION deviation_due_history_append_only();
CREATE TRIGGER deviation_due_history_no_truncate BEFORE TRUNCATE ON deviation_due_history
FOR EACH STATEMENT EXECUTE FUNCTION deviation_due_history_append_only();
