-- migrate:foreign-keys-off
-- Append-only registers keep refusing updates and per-row deletes while their
-- head exists, but removing the head takes its own history with it through the
-- declared cascade. This mirrors the NCR and WIR registers: the head is the
-- only deletion entry point, so an explicit reset/rebuild can remove its
-- fixture rows without weakening the append-only rules for ordinary writes.
--
-- SQLite cannot alter foreign keys in place, so the event and snapshot item
-- tables are rebuilt with their rows and indexes preserved.

CREATE TABLE itp_point_events_124 (
  id TEXT PRIMARY KEY NOT NULL,
  point_id TEXT NOT NULL REFERENCES itp_points(id) ON DELETE CASCADE,
  site_id TEXT NOT NULL REFERENCES sites(id),
  event TEXT NOT NULL
    CHECK (event IN ('created', 'ready', 'notified', 'verified', 'released', 'rejected', 'waived')),
  actor_id TEXT NOT NULL REFERENCES users(id),
  at TEXT NOT NULL,
  note TEXT NULL CHECK (note IS NULL OR length(note) <= 5000),
  version INTEGER NOT NULL CHECK (version >= 1),
  UNIQUE (point_id, version)
);
INSERT INTO itp_point_events_124 SELECT * FROM itp_point_events;
DROP TABLE itp_point_events;
ALTER TABLE itp_point_events_124 RENAME TO itp_point_events;
CREATE INDEX itp_point_events_point ON itp_point_events(point_id, at, id);
CREATE TRIGGER itp_point_events_no_update BEFORE UPDATE ON itp_point_events
BEGIN SELECT RAISE(ABORT, 'itp_point_events is append-only'); END;
CREATE TRIGGER itp_point_events_no_delete BEFORE DELETE ON itp_point_events
WHEN EXISTS (SELECT 1 FROM itp_points WHERE id = OLD.point_id)
BEGIN SELECT RAISE(ABORT, 'itp_point_events is append-only'); END;

CREATE TABLE punch_item_events_124 (
  id TEXT PRIMARY KEY NOT NULL,
  item_id TEXT NOT NULL REFERENCES punch_items(id) ON DELETE CASCADE,
  site_id TEXT NOT NULL REFERENCES sites(id),
  event TEXT NOT NULL CHECK (event IN
    ('created', 'started', 'resolved', 'verified', 'closed', 'rejected', 'verification_failed')),
  actor_id TEXT NOT NULL REFERENCES users(id),
  at TEXT NOT NULL,
  note TEXT NULL CHECK (note IS NULL OR length(note) <= 5000),
  version INTEGER NOT NULL CHECK (version >= 1),
  UNIQUE (item_id, version)
);
INSERT INTO punch_item_events_124 SELECT * FROM punch_item_events;
DROP TABLE punch_item_events;
ALTER TABLE punch_item_events_124 RENAME TO punch_item_events;
CREATE INDEX punch_item_events_item ON punch_item_events(item_id, at, id);
CREATE TRIGGER punch_item_events_no_update BEFORE UPDATE ON punch_item_events
BEGIN SELECT RAISE(ABORT, 'punch_item_events is append-only'); END;
CREATE TRIGGER punch_item_events_no_delete BEFORE DELETE ON punch_item_events
WHEN EXISTS (SELECT 1 FROM punch_items WHERE id = OLD.item_id)
BEGIN SELECT RAISE(ABORT, 'punch_item_events is append-only'); END;

-- Weekly commitments: the commitment and the published snapshot are heads.
-- Their frozen items and event trail cascade from the head that owns them;
-- the events table can also name only a commitment or only a snapshot.
DROP TRIGGER weekly_commitments_no_delete;
DROP TRIGGER weekly_commitment_snapshots_no_delete;

CREATE TABLE weekly_commitment_snapshot_items_124 (
  id TEXT PRIMARY KEY NOT NULL,
  snapshot_id TEXT NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  commitment_id TEXT NOT NULL REFERENCES weekly_commitments(id),
  task_id TEXT NOT NULL,
  taken_by_id TEXT NOT NULL REFERENCES users(id),
  responsible_kind TEXT NULL,
  responsible_name TEXT NULL,
  result TEXT NOT NULL,
  criterion TEXT NOT NULL,
  confirmation_form TEXT NULL,
  promised_day TEXT NOT NULL,
  taken_at TEXT NOT NULL,
  UNIQUE (snapshot_id, commitment_id),
  FOREIGN KEY (snapshot_id, site_id) REFERENCES weekly_commitment_snapshots(id, site_id) ON DELETE CASCADE
);
INSERT INTO weekly_commitment_snapshot_items_124 SELECT * FROM weekly_commitment_snapshot_items;
DROP TABLE weekly_commitment_snapshot_items;
ALTER TABLE weekly_commitment_snapshot_items_124 RENAME TO weekly_commitment_snapshot_items;
CREATE INDEX weekly_commitment_snapshot_items_cohort
  ON weekly_commitment_snapshot_items(snapshot_id, commitment_id);
CREATE TRIGGER weekly_commitment_snapshot_items_no_update BEFORE UPDATE ON weekly_commitment_snapshot_items
BEGIN SELECT RAISE(ABORT, 'weekly_commitment_snapshot_items is append-only'); END;
CREATE TRIGGER weekly_commitment_snapshot_items_no_delete BEFORE DELETE ON weekly_commitment_snapshot_items
WHEN EXISTS (SELECT 1 FROM weekly_commitment_snapshots WHERE id = OLD.snapshot_id)
BEGIN SELECT RAISE(ABORT, 'weekly_commitment_snapshot_items is append-only'); END;

CREATE TABLE weekly_commitment_events_124 (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  commitment_id TEXT NULL REFERENCES weekly_commitments(id) ON DELETE CASCADE,
  snapshot_id TEXT NULL REFERENCES weekly_commitment_snapshots(id) ON DELETE CASCADE,
  action TEXT NOT NULL
    CHECK (action IN ('proposed', 'taken', 'kept', 'missed', 'cancelled', 'published')),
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
INSERT INTO weekly_commitment_events_124 SELECT * FROM weekly_commitment_events;
DROP TABLE weekly_commitment_events;
ALTER TABLE weekly_commitment_events_124 RENAME TO weekly_commitment_events;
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
