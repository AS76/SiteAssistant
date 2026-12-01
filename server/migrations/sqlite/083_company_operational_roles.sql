-- A company role is a dated operational fact, not a membership or an application permission.
PRAGMA defer_foreign_keys = ON;

CREATE TABLE registry_company_roles_new (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  company_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('contractor', 'subcontractor', 'inspection_body', 'supplier', 'manufacturer', 'warranty_provider')),
  valid_from TEXT NOT NULL,
  valid_to TEXT,
  revoked_at TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES users(id),
  UNIQUE (site_id, id),
  FOREIGN KEY (site_id, company_id) REFERENCES registry_companies(site_id, id),
  CHECK (valid_to > valid_from)
);

INSERT INTO registry_company_roles_new (
  id, site_id, company_id, role, valid_from, valid_to, revoked_at, revision, created_at, created_by
)
SELECT id, site_id, company_id, role, valid_from, valid_to, revoked_at, revision, created_at, created_by
FROM registry_company_roles;

DROP TABLE registry_company_roles;
ALTER TABLE registry_company_roles_new RENAME TO registry_company_roles;
CREATE INDEX registry_company_roles_company ON registry_company_roles(site_id, company_id, role, valid_from);
