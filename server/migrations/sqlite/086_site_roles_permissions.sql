CREATE TABLE site_role_assignments (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL CHECK (role IN ('owner', 'editor', 'verifier', 'viewer', 'demo_user')),
  valid_from TEXT NOT NULL,
  valid_to TEXT,
  revoked_at TEXT,
  revoked_by TEXT REFERENCES users(id),
  supersedes_id TEXT REFERENCES site_role_assignments(id),
  reason TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT REFERENCES users(id),
  updated_at TEXT NOT NULL,
  updated_by TEXT REFERENCES users(id),
  CHECK (valid_to IS NULL OR valid_to >= valid_from)
);
CREATE INDEX site_role_assignments_user_active
  ON site_role_assignments (site_id, user_id, valid_from, valid_to) WHERE revoked_at IS NULL;
CREATE INDEX site_role_assignments_supersedes ON site_role_assignments (supersedes_id);

CREATE TABLE site_permission_overrides (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  permission TEXT NOT NULL,
  effect TEXT NOT NULL CHECK (effect IN ('allow', 'deny')),
  valid_from TEXT NOT NULL,
  valid_to TEXT,
  revoked_at TEXT,
  revoked_by TEXT REFERENCES users(id),
  supersedes_id TEXT REFERENCES site_permission_overrides(id),
  reason TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT REFERENCES users(id),
  updated_at TEXT NOT NULL,
  updated_by TEXT REFERENCES users(id),
  CHECK (valid_to IS NULL OR valid_to >= valid_from)
);
CREATE INDEX site_permission_overrides_user_active
  ON site_permission_overrides (site_id, user_id, valid_from, valid_to) WHERE revoked_at IS NULL;
CREATE INDEX site_permission_overrides_supersedes ON site_permission_overrides (supersedes_id);

INSERT INTO site_role_assignments (
  id, site_id, user_id, role, valid_from, reason, created_at, updated_at
)
SELECT lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||
  substr(lower(hex(randomblob(2))), 2) || '-' ||
  substr('89ab', (abs(random()) % 4) + 1, 1) || substr(lower(hex(randomblob(2))), 2) || '-' ||
  lower(hex(randomblob(6))), site_id, user_id, role, '1970-01-01',
  'Backfilled from site_members', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM site_members;

CREATE VIEW effective_site_members AS
SELECT a.id AS assignment_id, a.site_id, a.user_id, a.role, a.valid_from, a.valid_to
FROM site_role_assignments a
WHERE a.revoked_at IS NULL
  AND a.valid_from <= date('now')
  AND (a.valid_to IS NULL OR a.valid_to >= date('now'))
  AND NOT EXISTS (SELECT 1 FROM site_role_assignments newer WHERE newer.supersedes_id = a.id);
