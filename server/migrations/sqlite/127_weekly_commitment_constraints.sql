-- migrate:foreign-keys-off
-- F-12a: the constraints of a weekly commitment, their frozen copy in the
-- published week and the two trail actions that record adding and removing one.
--
-- A constraint is one precondition of the promise: a material line, an access
-- condition, an ITP hold or a resource. It names a record of the same site when
-- one exists (purchase order item, ITP point, asset, team, company) and carries
-- a human label otherwise; the module validates existence and site. The
-- reference columns stay plain text, so a frozen copy survives the later
-- removal of the record it named.
--
-- The live row is the current state and may be removed by an explicit act, but
-- only while no published week froze it. The snapshot copy is written once at
-- publication and is what a published week reads afterwards.
CREATE TABLE weekly_commitment_constraints (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  commitment_id TEXT NOT NULL REFERENCES weekly_commitments(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('material', 'access', 'hold', 'resource')),
  ref_kind TEXT NULL,
  ref_id TEXT NULL,
  label TEXT NULL,
  note TEXT NULL CHECK (note IS NULL OR length(note) <= 2000),
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  CHECK (ref_id IS NOT NULL OR (label IS NOT NULL AND length(trim(label)) > 0))
);
CREATE INDEX weekly_commitment_constraints_site ON weekly_commitment_constraints(site_id, commitment_id);
-- Exact duplicates are refused: the same kind, the same reference and the same
-- label (case-insensitive) add nothing to the promise.
CREATE UNIQUE INDEX weekly_commitment_constraints_unique
  ON weekly_commitment_constraints(commitment_id, kind, COALESCE(ref_kind, ''), COALESCE(ref_id, ''), lower(COALESCE(label, '')));

CREATE TABLE weekly_commitment_snapshot_constraints (
  id TEXT PRIMARY KEY NOT NULL,
  snapshot_id TEXT NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  commitment_id TEXT NOT NULL REFERENCES weekly_commitments(id),
  constraint_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  ref_kind TEXT NULL,
  ref_id TEXT NULL,
  label TEXT NULL,
  ref_label TEXT NULL,
  note TEXT NULL,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  UNIQUE (snapshot_id, constraint_id),
  FOREIGN KEY (snapshot_id, site_id) REFERENCES weekly_commitment_snapshots(id, site_id) ON DELETE CASCADE
);
CREATE INDEX weekly_commitment_snapshot_constraints_cohort
  ON weekly_commitment_snapshot_constraints(snapshot_id, commitment_id);

-- SQLite cannot alter a CHECK constraint in place: the event trail is rebuilt
-- with its rows, indexes and append-only rules, widening only the actions.
CREATE TABLE weekly_commitment_events_127 (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  commitment_id TEXT NULL REFERENCES weekly_commitments(id) ON DELETE CASCADE,
  snapshot_id TEXT NULL REFERENCES weekly_commitment_snapshots(id) ON DELETE CASCADE,
  action TEXT NOT NULL
    CHECK (action IN ('proposed', 'taken', 'kept', 'missed', 'cancelled', 'published',
      'constraint_added', 'constraint_removed')),
  from_status TEXT NULL,
  to_status TEXT NULL,
  actor_id TEXT NOT NULL REFERENCES users(id),
  recorded_by_id TEXT NOT NULL REFERENCES users(id),
  at TEXT NOT NULL,
  reason_code TEXT NULL,
  reason_note TEXT NULL,
  source TEXT NULL,
  CHECK (commitment_id IS NOT NULL OR snapshot_id IS NOT NULL)
);
INSERT INTO weekly_commitment_events_127 SELECT * FROM weekly_commitment_events;
DROP TABLE weekly_commitment_events;
ALTER TABLE weekly_commitment_events_127 RENAME TO weekly_commitment_events;
CREATE INDEX weekly_commitment_events_site ON weekly_commitment_events(site_id, at);
CREATE INDEX weekly_commitment_events_commitment ON weekly_commitment_events(commitment_id, at);
CREATE TRIGGER weekly_commitment_events_no_update BEFORE UPDATE ON weekly_commitment_events
BEGIN SELECT RAISE(ABORT, 'weekly_commitment_events is append-only'); END;
CREATE TRIGGER weekly_commitment_events_no_delete BEFORE DELETE ON weekly_commitment_events
WHEN (OLD.commitment_id IS NOT NULL
        AND EXISTS (SELECT 1 FROM weekly_commitments WHERE id = OLD.commitment_id))
  OR (OLD.snapshot_id IS NOT NULL
        AND EXISTS (SELECT 1 FROM weekly_commitment_snapshots WHERE id = OLD.snapshot_id))
BEGIN SELECT RAISE(ABORT, 'weekly_commitment_events is append-only'); END;
