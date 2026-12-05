-- The explicit, owner-declared mapping between a site member (a login) and a
-- workforce employee projection. There is no matching by name or e-mail: an
-- employee nobody linked is simply not linked, and a member without a row here
-- has no "own activities" perimeter at all. That fail-closed default is the
-- point of the table, so a missing link must never be read as a partial match.
--
-- The team is deliberately not copied here. It is derived on read from
-- workforce_team_links for the same site and employee, which keeps the
-- workforce projection as the single place where a crew is recorded.
CREATE TABLE site_member_workforce_links (
  site_id TEXT NOT NULL REFERENCES sites(id),
  -- The user_id of site_members: the link belongs to a membership, so removing
  -- the membership removes the link with it.
  member_id TEXT NOT NULL,
  -- Deliberately no employee FK, as in workforce_person_links: a projection
  -- import may delete the employee, and the UUID is provenance that is allowed
  -- to dangle.
  employee_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT REFERENCES users(id),
  PRIMARY KEY (site_id, member_id),
  FOREIGN KEY (site_id, member_id) REFERENCES site_members(site_id, user_id) ON DELETE CASCADE,
  -- One member per site and one employee per site: a link cannot be duplicated
  -- in either direction. The unique index also serves lookups by employee, so
  -- the primary key is the only other index this table needs.
  UNIQUE (site_id, employee_id)
);

-- The mapping write is audited as its own entity. SQLite cannot alter a CHECK
-- constraint in place, so the table is rebuilt as in 084, 094 and 099, keeping
-- every existing row and widening only the entity type list.
CREATE TABLE audit_events_101 (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  entity_type TEXT NOT NULL CONSTRAINT audit_events_entity_type_check CHECK (entity_type IN ('hse_event', 'certification', 'tool', 'site', 'hse_asset', 'hse_inspection', 'hse_inspection_template', 'inspection_finding', 'purchase_order', 'purchase_order_item', 'package', 'package_item', 'shipment', 'shipment_receipt', 'deviation', 'task', 'place', 'asset', 'wbs_place_link', 'handover_dossier', 'handover_revision', 'handover_attestation', 'handover_release', 'handover_release_state', 'handover_execution_link', 'workforce_person_link', 'workforce_company_link', 'workforce_team_link', 'site_role_assignment', 'wbs', 'client_message', 'member_workforce_link')),
  entity_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete', 'read', 'move', 'archive', 'revoke')),
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  changes TEXT NOT NULL
);
INSERT INTO audit_events_101 SELECT * FROM audit_events;
DROP TABLE audit_events;
ALTER TABLE audit_events_101 RENAME TO audit_events;
CREATE INDEX audit_events_site_at ON audit_events(site_id, at, id);
CREATE INDEX audit_events_site_entity ON audit_events(site_id, entity_type, entity_id, at, id);
