-- Weekly commitment cycle, phase one.
--
-- A commitment is a crew or company promise about one reference task: the
-- result, an observable criterion, the promised operational day and the form of
-- the required confirmation. Statuses follow docs/weekly-commitment-cycle.md:
-- proposto -> preso -> mantenuto | mancato | annullato. A proposal may be
-- withdrawn (annullato) before it is taken, preserving the trail.
--
-- A published snapshot freezes the week: its calendar, its cohort and the
-- original promises. Later outcomes and promises added during the week are
-- visible separately and never rewrite the snapshot. Rows are logical history:
-- commitments are never physically deleted and snapshots are append-only.
CREATE TABLE weekly_commitments (
  id UUID PRIMARY KEY NOT NULL,
  site_id UUID NOT NULL REFERENCES sites(id),
  task_id UUID NOT NULL REFERENCES tasks(id),
  -- A commitment moved after freezing becomes a new UUID linked to the original.
  supersedes_id UUID NULL REFERENCES weekly_commitments(id),
  -- Who proposed, who took the promise, and the account that recorded it. The
  -- three may coincide only where the permission rules of the module allow it.
  proposed_by_id UUID NOT NULL REFERENCES users(id),
  taken_by_id UUID NULL REFERENCES users(id),
  recorded_by_id UUID NULL REFERENCES users(id),
  -- One single operational owner: the crew if designated, otherwise the company.
  responsible_kind TEXT NULL CHECK (responsible_kind IN ('crew', 'company')),
  responsible_name TEXT NULL,
  -- The promised result and the observable criterion, fixed when the promise is
  -- taken. They are readable historically from the snapshot.
  result TEXT NOT NULL CHECK (length(trim(result)) > 0),
  criterion TEXT NOT NULL CHECK (length(trim(criterion)) > 0),
  confirmation_form TEXT NULL
    CHECK (confirmation_form IN ('structured_confirmation', 'diary_entry', 'attachment')),
  -- Promised operational day. The deadline is the opening cutoff of the
  -- following operational day and is never stored as a mutable column.
  promised_day TEXT NULL CHECK (promised_day IS NULL OR promised_day ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  -- The calendar in force when the promise was made. Freezing it means a later change
  -- to the site time zone or cutoff cannot redefine whether that promise was kept.
  promised_time_zone TEXT NULL,
  promised_day_cutoff TEXT NULL,
  taken_at TIMESTAMPTZ NULL,
  status TEXT NOT NULL DEFAULT 'proposto'
    CHECK (status IN ('proposto', 'preso', 'mantenuto', 'mancato', 'annullato')),
  -- Cause of non-fulfilment (catalogue in docs section 4) or reason of
  -- cancellation. `other` and `to_determine` require a note.
  status_reason_code TEXT NULL,
  status_reason_note TEXT NULL,
  closed_by_id UUID NULL REFERENCES users(id),
  closed_at TIMESTAMPTZ NULL,
  -- Who declares execution and when the fact happened, distinct from the
  -- verifier and from the instant the record was written.
  confirmed_by_id UUID NULL REFERENCES users(id),
  confirmed_at TIMESTAMPTZ NULL,
  confirmation_source TEXT NULL,
  confirmation_admissible BOOLEAN NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  CHECK (status <> 'preso'
    OR (taken_by_id IS NOT NULL AND taken_at IS NOT NULL AND promised_day IS NOT NULL)),
  CHECK (status NOT IN ('mantenuto', 'mancato')
    OR (closed_by_id IS NOT NULL AND closed_at IS NOT NULL)),
  CHECK (status <> 'mantenuto'
    OR (confirmation_admissible = TRUE AND confirmed_by_id IS NOT NULL AND confirmed_at IS NOT NULL)),
  CHECK (status NOT IN ('mancato', 'annullato')
    OR (status_reason_code IS NOT NULL OR status_reason_note IS NOT NULL)),
  CHECK ((responsible_kind IS NULL) = (responsible_name IS NULL))
);
CREATE INDEX weekly_commitments_site_week ON weekly_commitments(site_id, promised_day, status);
CREATE INDEX weekly_commitments_site_status ON weekly_commitments(site_id, status);
CREATE INDEX weekly_commitments_task ON weekly_commitments(task_id);

-- The published plan of a week. One publication per site and week: a second
-- publication is a conflict, never a silent rewrite of the cohort.
CREATE TABLE weekly_commitment_snapshots (
  id UUID PRIMARY KEY NOT NULL,
  site_id UUID NOT NULL REFERENCES sites(id),
  week_start TEXT NOT NULL CHECK (week_start ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  published_by_id UUID NOT NULL REFERENCES users(id),
  published_at TIMESTAMPTZ NOT NULL,
  item_count INTEGER NOT NULL CHECK (item_count >= 0),
  UNIQUE (site_id, week_start),
  UNIQUE (id, site_id)
);
CREATE INDEX weekly_commitment_snapshots_site ON weekly_commitment_snapshots(site_id, week_start);

-- The frozen cohort: every taken commitment whose promised day falls in the
-- week at the publication instant, with its original promise copied verbatim.
CREATE TABLE weekly_commitment_snapshot_items (
  id UUID PRIMARY KEY NOT NULL,
  snapshot_id UUID NOT NULL,
  site_id UUID NOT NULL REFERENCES sites(id),
  commitment_id UUID NOT NULL REFERENCES weekly_commitments(id),
  task_id UUID NOT NULL,
  taken_by_id UUID NOT NULL REFERENCES users(id),
  responsible_kind TEXT NULL,
  responsible_name TEXT NULL,
  result TEXT NOT NULL,
  criterion TEXT NOT NULL,
  confirmation_form TEXT NULL,
  promised_day TEXT NOT NULL,
  taken_at TIMESTAMPTZ NOT NULL,
  UNIQUE (snapshot_id, commitment_id),
  FOREIGN KEY (snapshot_id, site_id) REFERENCES weekly_commitment_snapshots(id, site_id)
);
CREATE INDEX weekly_commitment_snapshot_items_cohort
  ON weekly_commitment_snapshot_items(snapshot_id, commitment_id);

-- Append-only trail of every promise, taking, outcome, cancellation and
-- publication. Corrections in a later phase append a new revision; phase one
-- only appends.
CREATE TABLE weekly_commitment_events (
  id UUID PRIMARY KEY NOT NULL,
  site_id UUID NOT NULL REFERENCES sites(id),
  commitment_id UUID NULL REFERENCES weekly_commitments(id),
  snapshot_id UUID NULL REFERENCES weekly_commitment_snapshots(id),
  action TEXT NOT NULL
    CHECK (action IN ('proposed', 'taken', 'kept', 'missed', 'cancelled', 'published')),
  from_status TEXT NULL,
  to_status TEXT NULL,
  actor_id UUID NOT NULL REFERENCES users(id),
  recorded_by_id UUID NOT NULL REFERENCES users(id),
  at TIMESTAMPTZ NOT NULL,
  reason_code TEXT NULL,
  reason_note TEXT NULL,
  source TEXT NULL,
  CHECK (commitment_id IS NOT NULL OR snapshot_id IS NOT NULL)
);
CREATE INDEX weekly_commitment_events_site ON weekly_commitment_events(site_id, at);
CREATE INDEX weekly_commitment_events_commitment ON weekly_commitment_events(commitment_id, at);

CREATE FUNCTION weekly_provenance_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME; END;
$$;
CREATE TRIGGER weekly_commitments_no_delete BEFORE DELETE ON weekly_commitments
FOR EACH ROW EXECUTE FUNCTION weekly_provenance_append_only();
CREATE TRIGGER weekly_commitments_no_truncate BEFORE TRUNCATE ON weekly_commitments
FOR EACH STATEMENT EXECUTE FUNCTION weekly_provenance_append_only();
CREATE TRIGGER weekly_commitment_snapshots_no_mutation BEFORE UPDATE OR DELETE ON weekly_commitment_snapshots
FOR EACH ROW EXECUTE FUNCTION weekly_provenance_append_only();
CREATE TRIGGER weekly_commitment_snapshots_no_truncate BEFORE TRUNCATE ON weekly_commitment_snapshots
FOR EACH STATEMENT EXECUTE FUNCTION weekly_provenance_append_only();
CREATE TRIGGER weekly_commitment_snapshot_items_no_mutation BEFORE UPDATE OR DELETE ON weekly_commitment_snapshot_items
FOR EACH ROW EXECUTE FUNCTION weekly_provenance_append_only();
CREATE TRIGGER weekly_commitment_snapshot_items_no_truncate BEFORE TRUNCATE ON weekly_commitment_snapshot_items
FOR EACH STATEMENT EXECUTE FUNCTION weekly_provenance_append_only();
CREATE TRIGGER weekly_commitment_events_no_mutation BEFORE UPDATE OR DELETE ON weekly_commitment_events
FOR EACH ROW EXECUTE FUNCTION weekly_provenance_append_only();
CREATE TRIGGER weekly_commitment_events_no_truncate BEFORE TRUNCATE ON weekly_commitment_events
FOR EACH STATEMENT EXECUTE FUNCTION weekly_provenance_append_only();
