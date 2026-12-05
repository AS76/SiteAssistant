-- Client message review: a message cannot be sent from the state it was written
-- in. It moves through draft, in_review, approved, rejected and cancelled, and
-- every move is recorded. Nothing is sent here: the delivery slice reads this
-- state and refuses a message that never reached approval.
--
-- An approved message is frozen: there is no transition out of 'approved' and
-- the module refuses to edit or delete it. A change means a new message.
ALTER TABLE client_messages ADD COLUMN state TEXT NOT NULL DEFAULT 'draft'
  CHECK (state IN ('draft', 'in_review', 'approved', 'rejected', 'cancelled'));
-- Who approved, and when. Both stay null until the owner approves; approval is
-- final, so neither is ever cleared.
ALTER TABLE client_messages ADD COLUMN approved_at TEXT;
ALTER TABLE client_messages ADD COLUMN approved_by TEXT REFERENCES users(id);

-- The message's own history. One row per transition, appended in the same
-- transaction as the state change it describes: a state that moved without a
-- row, or a row whose state did not move, is not representable.
CREATE TABLE client_message_state_events (
  id TEXT PRIMARY KEY NOT NULL,
  message_id TEXT NOT NULL REFERENCES client_messages(id) ON DELETE CASCADE,
  from_state TEXT NOT NULL CHECK (from_state IN ('draft', 'in_review', 'approved', 'rejected', 'cancelled')),
  to_state TEXT NOT NULL CHECK (to_state IN ('draft', 'in_review', 'approved', 'rejected', 'cancelled')),
  actor TEXT NOT NULL REFERENCES users(id),
  at TEXT NOT NULL,
  -- Free text. Required when rejecting, at least three characters after
  -- trimming; the module enforces that, the column only stores what it wrote.
  note TEXT
);
CREATE INDEX client_message_state_events_message
  ON client_message_state_events(message_id, at);

-- History is evidence: a later act is a new row. One deletion stays possible,
-- and it is not a rewrite: removing the message removes its own history through
-- the cascade above. The condition therefore refuses to delete a row while the
-- message it belongs to still exists, and lets the cascade through once it does
-- not. A history cannot be emptied behind a live message.
CREATE TRIGGER client_message_state_events_no_update BEFORE UPDATE ON client_message_state_events
BEGIN SELECT RAISE(ABORT, 'client_message_state_events is append-only'); END;
CREATE TRIGGER client_message_state_events_no_delete BEFORE DELETE ON client_message_state_events
WHEN EXISTS (SELECT 1 FROM client_messages WHERE id = OLD.message_id)
BEGIN SELECT RAISE(ABORT, 'client_message_state_events is append-only'); END;

-- The transition is also a cross-entity audit act. SQLite cannot alter a CHECK
-- constraint in place, so the table is rebuilt as in 079 and 094, keeping every
-- existing row and widening only the entity type list.
CREATE TABLE audit_events_099 (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  entity_type TEXT NOT NULL CONSTRAINT audit_events_entity_type_check CHECK (entity_type IN ('hse_event', 'certification', 'tool', 'site', 'hse_asset', 'hse_inspection', 'hse_inspection_template', 'inspection_finding', 'purchase_order', 'purchase_order_item', 'package', 'package_item', 'shipment', 'shipment_receipt', 'deviation', 'task', 'place', 'asset', 'wbs_place_link', 'handover_dossier', 'handover_revision', 'handover_attestation', 'handover_release', 'handover_release_state', 'handover_execution_link', 'workforce_person_link', 'workforce_company_link', 'workforce_team_link', 'site_role_assignment', 'wbs', 'client_message')),
  entity_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete', 'read', 'move', 'archive', 'revoke')),
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  changes TEXT NOT NULL
);
INSERT INTO audit_events_099 SELECT * FROM audit_events;
DROP TABLE audit_events;
ALTER TABLE audit_events_099 RENAME TO audit_events;
CREATE INDEX audit_events_site_at ON audit_events(site_id, at, id);
CREATE INDEX audit_events_site_entity ON audit_events(site_id, entity_type, entity_id, at, id);
