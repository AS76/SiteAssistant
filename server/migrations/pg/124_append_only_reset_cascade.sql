-- Append-only registers keep refusing updates and per-row deletes while their
-- head exists, but removing the head takes its own history with it through the
-- declared cascade. This mirrors the NCR and WIR registers: the head is the
-- only deletion entry point, so an explicit reset/rebuild can remove its
-- fixture rows without weakening the append-only rules for ordinary writes.

ALTER TABLE itp_point_events DROP CONSTRAINT itp_point_events_point_id_fkey;
ALTER TABLE itp_point_events ADD CONSTRAINT itp_point_events_point_id_fkey
  FOREIGN KEY (point_id) REFERENCES itp_points(id) ON DELETE CASCADE;
CREATE OR REPLACE FUNCTION itp_point_events_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM itp_points WHERE id = OLD.point_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'itp_point_events is append-only';
END;
$$;

ALTER TABLE punch_item_events DROP CONSTRAINT punch_item_events_item_id_fkey;
ALTER TABLE punch_item_events ADD CONSTRAINT punch_item_events_item_id_fkey
  FOREIGN KEY (item_id) REFERENCES punch_items(id) ON DELETE CASCADE;
CREATE OR REPLACE FUNCTION punch_item_events_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM punch_items WHERE id = OLD.item_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'punch_item_events is append-only';
END;
$$;

-- Weekly commitments: the commitment and the published snapshot are heads.
-- Their frozen items and event trail cascade from the head that owns them;
-- the events table can also name only a commitment or only a snapshot.
DROP TRIGGER weekly_commitments_no_delete ON weekly_commitments;
DROP TRIGGER weekly_commitment_snapshots_no_mutation ON weekly_commitment_snapshots;
CREATE TRIGGER weekly_commitment_snapshots_no_update BEFORE UPDATE ON weekly_commitment_snapshots
FOR EACH ROW EXECUTE FUNCTION weekly_provenance_append_only();

ALTER TABLE weekly_commitment_snapshot_items
  DROP CONSTRAINT weekly_commitment_snapshot_items_snapshot_id_site_id_fkey;
ALTER TABLE weekly_commitment_snapshot_items
  ADD CONSTRAINT weekly_commitment_snapshot_items_snapshot_id_site_id_fkey
  FOREIGN KEY (snapshot_id, site_id) REFERENCES weekly_commitment_snapshots(id, site_id) ON DELETE CASCADE;

ALTER TABLE weekly_commitment_events DROP CONSTRAINT weekly_commitment_events_commitment_id_fkey;
ALTER TABLE weekly_commitment_events DROP CONSTRAINT weekly_commitment_events_snapshot_id_fkey;
ALTER TABLE weekly_commitment_events ADD CONSTRAINT weekly_commitment_events_commitment_id_fkey
  FOREIGN KEY (commitment_id) REFERENCES weekly_commitments(id) ON DELETE CASCADE;
ALTER TABLE weekly_commitment_events ADD CONSTRAINT weekly_commitment_events_snapshot_id_fkey
  FOREIGN KEY (snapshot_id) REFERENCES weekly_commitment_snapshots(id) ON DELETE CASCADE;

CREATE OR REPLACE FUNCTION weekly_provenance_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF TG_TABLE_NAME = 'weekly_commitment_snapshot_items'
       AND NOT EXISTS (SELECT 1 FROM weekly_commitment_snapshots WHERE id = OLD.snapshot_id) THEN
      RETURN OLD;
    END IF;
    IF TG_TABLE_NAME = 'weekly_commitment_events'
       AND NOT EXISTS (SELECT 1 FROM weekly_commitments WHERE id = OLD.commitment_id)
       AND NOT EXISTS (SELECT 1 FROM weekly_commitment_snapshots WHERE id = OLD.snapshot_id) THEN
      RETURN OLD;
    END IF;
  END IF;
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END;
$$;
