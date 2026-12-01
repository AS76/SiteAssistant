-- A company role is a dated operational fact, not a membership or an application permission.
ALTER TABLE registry_company_roles
  DROP CONSTRAINT registry_company_roles_role_check,
  ADD CONSTRAINT registry_company_roles_role_check
    CHECK (role IN ('contractor', 'subcontractor', 'inspection_body', 'supplier', 'manufacturer', 'warranty_provider'));
