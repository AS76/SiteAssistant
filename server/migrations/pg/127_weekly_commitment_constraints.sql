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
  id UUID PRIMARY KEY NOT NULL,
  site_id UUID NOT NULL REFERENCES sites(id),
  commitment_id UUID NOT NULL REFERENCES weekly_commitments(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CONSTRAINT weekly_commitment_constraints_kind_check
    CHECK (kind IN ('material', 'access', 'hold', 'resource')),
  ref_kind TEXT NULL,
  ref_id TEXT NULL,
  label TEXT NULL,
  note TEXT NULL CONSTRAINT weekly_commitment_constraints_note_check
    CHECK (note IS NULL OR length(note) <= 2000),
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL,
  CONSTRAINT weekly_commitment_constraints_reference_check
    CHECK (ref_id IS NOT NULL OR (label IS NOT NULL AND length(btrim(label)) > 0))
);
CREATE INDEX weekly_commitment_constraints_site ON weekly_commitment_constraints(site_id, commitment_id);
-- Exact duplicates are refused: the same kind, the same reference and the same
-- label (case-insensitive) add nothing to the promise.
CREATE UNIQUE INDEX weekly_commitment_constraints_unique
  ON weekly_commitment_constraints(commitment_id, kind, COALESCE(ref_kind, ''::text), COALESCE(ref_id, ''::text), lower(COALESCE(label, ''::text)));

CREATE TABLE weekly_commitment_snapshot_constraints (
  id UUID PRIMARY KEY NOT NULL,
  snapshot_id UUID NOT NULL,
  site_id UUID NOT NULL REFERENCES sites(id),
  commitment_id UUID NOT NULL REFERENCES weekly_commitments(id),
  constraint_id UUID NOT NULL,
  kind TEXT NOT NULL,
  ref_kind TEXT NULL,
  ref_id TEXT NULL,
  label TEXT NULL,
  ref_label TEXT NULL,
  note TEXT NULL,
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL,
  UNIQUE (snapshot_id, constraint_id),
  FOREIGN KEY (snapshot_id, site_id) REFERENCES weekly_commitment_snapshots(id, site_id) ON DELETE CASCADE
);
CREATE INDEX weekly_commitment_snapshot_constraints_cohort
  ON weekly_commitment_snapshot_constraints(snapshot_id, commitment_id);

-- The event trail widens its actions; a removal of a released constraint is a
-- recorded act of its own, never a rewrite of the promise.
ALTER TABLE weekly_commitment_events DROP CONSTRAINT weekly_commitment_events_action_check;
ALTER TABLE weekly_commitment_events ADD CONSTRAINT weekly_commitment_events_action_check
  CHECK (action IN ('proposed', 'taken', 'kept', 'missed', 'cancelled', 'published',
    'constraint_added', 'constraint_removed'));
