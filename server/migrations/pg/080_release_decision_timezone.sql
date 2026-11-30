-- C-09 review: the validity of a decision is a calendar day, so the time zone
-- that gives it meaning must be the one in force when the decision was
-- recorded. Reading it from the site at every read would let a later change of
-- the site time zone move the expiry of past decisions.

-- The backfill is an UPDATE on an append-only table: the trigger is dropped for
-- the duration of this transactional migration and re-created unchanged, so the
-- history still cannot be rewritten afterwards.
DROP TRIGGER release_decisions_no_mutation ON release_decisions;

ALTER TABLE release_decisions ADD COLUMN validity_timezone TEXT NOT NULL DEFAULT 'UTC';

UPDATE release_decisions AS decision
  SET validity_timezone = COALESCE(site.time_zone, 'UTC')
  FROM sites AS site
  WHERE site.id = decision.site_id;

CREATE TRIGGER release_decisions_no_mutation BEFORE UPDATE OR DELETE ON release_decisions
FOR EACH ROW EXECUTE FUNCTION release_decisions_append_only();
