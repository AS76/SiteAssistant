-- Shadow-only role foundation. Operational authorization keeps reading site_members
-- and member_module_access; these tables are an observational projection.
CREATE TABLE site_role_assignments (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL CHECK (role IN ('owner', 'site_manager', 'supervisor', 'hse', 'quality', 'pm', 'contractor_admin', 'worker', 'viewer', 'demo_user', 'editor', 'verifier')),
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

CREATE TABLE role_templates (
  role_key TEXT NOT NULL CHECK (role_key IN ('owner', 'site_manager', 'supervisor', 'hse', 'quality', 'pm', 'contractor_admin', 'worker', 'viewer', 'demo_user', 'editor', 'verifier')),
  module TEXT NOT NULL,
  action TEXT NOT NULL,
  perimeter TEXT NOT NULL,
  allowed INTEGER NOT NULL CHECK (allowed IN (0, 1)),
  PRIMARY KEY (role_key, module, action, perimeter)
);

INSERT INTO role_templates (role_key, module, action, perimeter, allowed) VALUES
  ('owner', '*', 'read', 'site', 1),
  ('owner', '*', 'write', 'site', 1),
  ('owner', '*', 'verify', 'site', 1),
  ('owner', '*', 'delete', 'site', 1),
  ('owner', '*', 'manage', 'site', 1),
  ('owner', 'workforce_names', 'read', 'site', 1),
  ('site_manager', '*', 'read', 'site', 1),
  ('site_manager', '*', 'write', 'site', 1),
  ('site_manager', '*', 'verify', 'site', 1),
  ('site_manager', '*', 'delete', 'site', 1),
  ('site_manager', '*', 'manage', 'site', 1),
  ('site_manager', 'workforce_names', 'read', 'site', 1),
  ('supervisor', '*', 'read', 'site', 1),
  ('supervisor', '*', 'write', 'assigned', 1),
  ('supervisor', '*', 'verify', 'assigned', 1),
  ('supervisor', 'workforce_names', 'read', 'assigned', 1),
  ('hse', '*', 'read', 'site', 1),
  ('hse', '*', 'write', 'site', 1),
  ('hse', '*', 'verify', 'site', 1),
  ('hse', 'workforce_names', 'read', 'site', 1),
  ('quality', '*', 'read', 'site', 1),
  ('quality', '*', 'write', 'site', 1),
  ('quality', '*', 'verify', 'site', 1),
  ('quality', 'workforce_names', 'read', 'site', 1),
  ('pm', '*', 'read', 'site', 1),
  ('pm', '*', 'write', 'site', 1),
  ('pm', '*', 'verify', 'site', 1),
  ('pm', '*', 'delete', 'site', 1),
  ('pm', '*', 'manage', 'site', 1),
  ('pm', 'workforce_names', 'read', 'site', 0),
  ('contractor_admin', '*', 'read', 'site', 1),
  ('contractor_admin', '*', 'write', 'organization', 1),
  ('contractor_admin', 'workforce_names', 'read', 'organization', 1),
  ('worker', '*', 'read', 'assigned', 1),
  ('worker', '*', 'write', 'own', 1),
  ('viewer', '*', 'read', 'site', 1),
  ('demo_user', '*', 'read', 'site', 1),
  ('demo_user', '*', 'write', 'site', 1),
  ('demo_user', '*', 'verify', 'site', 1),
  ('editor', '*', 'read', 'site', 1),
  ('editor', '*', 'write', 'site', 1),
  ('editor', '*', 'delete', 'site', 1),
  ('verifier', '*', 'read', 'site', 1),
  ('verifier', '*', 'write', 'site', 1),
  ('verifier', '*', 'verify', 'site', 1);

INSERT INTO site_role_assignments (
  id, site_id, user_id, role, valid_from, reason, created_at, updated_at
)
SELECT lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||
  substr(lower(hex(randomblob(2))), 2) || '-' ||
  substr('89ab', (abs(random()) % 4) + 1, 1) || substr(lower(hex(randomblob(2))), 2) || '-' ||
  lower(hex(randomblob(6))), site_id, user_id, role, '1970-01-01T00:00:00.000Z',
  'Backfilled from site_members', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM site_members;

CREATE VIEW effective_site_members AS
SELECT a.id AS assignment_id, a.site_id, a.user_id, a.role, a.valid_from, a.valid_to
FROM site_role_assignments a
WHERE a.revoked_at IS NULL
  AND a.valid_from <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  AND (a.valid_to IS NULL OR a.valid_to >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  AND NOT EXISTS (SELECT 1 FROM site_role_assignments newer WHERE newer.supersedes_id = a.id);
