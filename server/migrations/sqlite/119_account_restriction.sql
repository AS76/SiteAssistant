-- H3-4c: reversible user-account restriction marker.
--
-- restriction_reason is operator-supplied context kept beside the timestamp so
-- the state can be reviewed; the marker is separate from disabled_at and from
-- erasure. The accessible_site_members view centralises the active-account
-- filter used by role and module authority checks.
ALTER TABLE users ADD COLUMN restricted_at TEXT;
ALTER TABLE users ADD COLUMN restriction_reason TEXT;

DROP VIEW accessible_site_members;
CREATE VIEW accessible_site_members AS
SELECT m.site_id, m.user_id, m.role
FROM site_members m JOIN users u ON u.id = m.user_id JOIN sites s ON s.id = m.site_id
WHERE ((NOT u.demo_sandbox AND m.role <> 'demo_user')
   OR (u.demo_sandbox AND s.demo_sandbox AND m.role <> 'owner'))
  AND u.disabled_at IS NULL AND u.restricted_at IS NULL;
