-- Half-open validity boundary for the compatibility view: an assignment is
-- effective while valid_from <= now < valid_to. Migration 088 filtered with
-- valid_to >= now, so an assignment was still visible at its exact end instant.
DROP VIEW IF EXISTS effective_site_members;
CREATE VIEW effective_site_members AS
SELECT a.id AS assignment_id, a.site_id, a.user_id, a.role, a.valid_from, a.valid_to
FROM site_role_assignments a
WHERE a.revoked_at IS NULL
  AND a.valid_from <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  AND (a.valid_to IS NULL OR a.valid_to > strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  AND NOT EXISTS (SELECT 1 FROM site_role_assignments newer WHERE newer.supersedes_id = a.id);
