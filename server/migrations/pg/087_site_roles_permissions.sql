-- Shadow-only role foundation. Operational authorization keeps reading site_members
-- and member_module_access; these tables are an observational projection.
CREATE TABLE site_role_assignments (
  id UUID PRIMARY KEY NOT NULL,
  site_id UUID NOT NULL REFERENCES sites(id),
  user_id UUID NOT NULL REFERENCES users(id),
  role TEXT NOT NULL CHECK (role IN ('owner', 'site_manager', 'supervisor', 'hse', 'quality', 'pm', 'contractor_admin', 'worker', 'viewer', 'demo_user', 'editor', 'verifier')),
  valid_from TIMESTAMPTZ NOT NULL,
  valid_to TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  revoked_by UUID REFERENCES users(id),
  supersedes_id UUID REFERENCES site_role_assignments(id),
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL,
  created_by UUID REFERENCES users(id),
  updated_at TIMESTAMPTZ NOT NULL,
  updated_by UUID REFERENCES users(id),
  CHECK (valid_to IS NULL OR valid_to >= valid_from)
);
CREATE INDEX site_role_assignments_user_active
  ON site_role_assignments (site_id, user_id, valid_from, valid_to) WHERE revoked_at IS NULL;
CREATE INDEX site_role_assignments_supersedes ON site_role_assignments (supersedes_id);

CREATE TABLE site_permission_overrides (
  id UUID PRIMARY KEY NOT NULL,
  site_id UUID NOT NULL REFERENCES sites(id),
  user_id UUID NOT NULL REFERENCES users(id),
  permission TEXT NOT NULL,
  effect TEXT NOT NULL CHECK (effect IN ('allow', 'deny')),
  valid_from TIMESTAMPTZ NOT NULL,
  valid_to TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  revoked_by UUID REFERENCES users(id),
  supersedes_id UUID REFERENCES site_permission_overrides(id),
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL,
  created_by UUID REFERENCES users(id),
  updated_at TIMESTAMPTZ NOT NULL,
  updated_by UUID REFERENCES users(id),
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
  allowed BOOLEAN NOT NULL,
  PRIMARY KEY (role_key, module, action, perimeter)
);

INSERT INTO role_templates (role_key, module, action, perimeter, allowed) VALUES
  ('owner', '*', 'read', 'site', TRUE),
  ('owner', '*', 'write', 'site', TRUE),
  ('owner', '*', 'verify', 'site', TRUE),
  ('owner', '*', 'delete', 'site', TRUE),
  ('owner', '*', 'manage', 'site', TRUE),
  ('owner', 'workforce_names', 'read', 'site', TRUE),
  ('site_manager', '*', 'read', 'site', TRUE),
  ('site_manager', '*', 'write', 'site', TRUE),
  ('site_manager', '*', 'verify', 'site', TRUE),
  ('site_manager', '*', 'delete', 'site', TRUE),
  ('site_manager', '*', 'manage', 'site', TRUE),
  ('site_manager', 'workforce_names', 'read', 'site', TRUE),
  ('supervisor', '*', 'read', 'site', TRUE),
  ('supervisor', '*', 'write', 'assigned', TRUE),
  ('supervisor', '*', 'verify', 'assigned', TRUE),
  ('supervisor', 'workforce_names', 'read', 'assigned', TRUE),
  ('hse', '*', 'read', 'site', TRUE),
  ('hse', '*', 'write', 'site', TRUE),
  ('hse', '*', 'verify', 'site', TRUE),
  ('hse', 'workforce_names', 'read', 'site', TRUE),
  ('quality', '*', 'read', 'site', TRUE),
  ('quality', '*', 'write', 'site', TRUE),
  ('quality', '*', 'verify', 'site', TRUE),
  ('quality', 'workforce_names', 'read', 'site', TRUE),
  ('pm', '*', 'read', 'site', TRUE),
  ('pm', '*', 'write', 'site', TRUE),
  ('pm', '*', 'verify', 'site', TRUE),
  ('pm', '*', 'delete', 'site', TRUE),
  ('pm', '*', 'manage', 'site', TRUE),
  ('pm', 'workforce_names', 'read', 'site', FALSE),
  ('contractor_admin', '*', 'read', 'site', TRUE),
  ('contractor_admin', '*', 'write', 'organization', TRUE),
  ('contractor_admin', 'workforce_names', 'read', 'organization', TRUE),
  ('worker', '*', 'read', 'assigned', TRUE),
  ('worker', '*', 'write', 'own', TRUE),
  ('viewer', '*', 'read', 'site', TRUE),
  ('demo_user', '*', 'read', 'site', TRUE),
  ('demo_user', '*', 'write', 'site', TRUE),
  ('demo_user', '*', 'verify', 'site', TRUE),
  ('editor', '*', 'read', 'site', TRUE),
  ('editor', '*', 'write', 'site', TRUE),
  ('editor', '*', 'delete', 'site', TRUE),
  ('verifier', '*', 'read', 'site', TRUE),
  ('verifier', '*', 'write', 'site', TRUE),
  ('verifier', '*', 'verify', 'site', TRUE);

INSERT INTO site_role_assignments (
  id, site_id, user_id, role, valid_from, reason, created_at, updated_at
)
SELECT gen_random_uuid(), site_id, user_id, role, TIMESTAMPTZ '1970-01-01 00:00:00+00',
  'Backfilled from site_members', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM site_members;

CREATE VIEW effective_site_members AS
SELECT a.id AS assignment_id, a.site_id, a.user_id, a.role, a.valid_from, a.valid_to
FROM site_role_assignments a
WHERE a.revoked_at IS NULL
  AND a.valid_from <= CURRENT_TIMESTAMP
  AND (a.valid_to IS NULL OR a.valid_to >= CURRENT_TIMESTAMP)
  AND NOT EXISTS (SELECT 1 FROM site_role_assignments newer WHERE newer.supersedes_id = a.id);
