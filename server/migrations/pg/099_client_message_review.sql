-- Client message review: a message cannot be sent from the state it was written
-- in. It moves through draft, in_review, approved, rejected and cancelled, and
-- every move is recorded. Nothing is sent here: the delivery slice reads this
-- state and refuses a message that never reached approval.
--
-- An approved message is frozen: there is no transition out of 'approved' and
-- the module refuses to edit or delete it. A change means a new message.
ALTER TABLE client_messages ADD COLUMN state TEXT NOT NULL DEFAULT 'draft'
  CONSTRAINT client_messages_state_check CHECK (state IN ('draft', 'in_review', 'approved', 'rejected', 'cancelled'));
-- Who approved, and when. Both stay null until the owner approves; approval is
-- final, so neither is ever cleared.
ALTER TABLE client_messages ADD COLUMN approved_at TIMESTAMPTZ;
ALTER TABLE client_messages ADD COLUMN approved_by UUID REFERENCES users(id);

-- The message's own history. One row per transition, appended in the same
-- transaction as the state change it describes: a state that moved without a
-- row, or a row whose state did not move, is not representable.
CREATE TABLE client_message_state_events (
  id UUID PRIMARY KEY NOT NULL,
  message_id UUID NOT NULL REFERENCES client_messages(id) ON DELETE CASCADE,
  from_state TEXT NOT NULL CHECK (from_state IN ('draft', 'in_review', 'approved', 'rejected', 'cancelled')),
  to_state TEXT NOT NULL CHECK (to_state IN ('draft', 'in_review', 'approved', 'rejected', 'cancelled')),
  actor UUID NOT NULL REFERENCES users(id),
  at TIMESTAMPTZ NOT NULL,
  -- Free text. Required when rejecting, at least three characters after
  -- trimming; the module enforces that, the column only stores what it wrote.
  note TEXT
);
CREATE INDEX client_message_state_events_message
  ON client_message_state_events(message_id, at);

-- History is evidence: a later act is a new row. One deletion stays possible,
-- and it is not a rewrite: removing the message removes its own history through
-- the cascade above. The function therefore refuses to delete a row while the
-- message it belongs to still exists, and lets the cascade through once it does
-- not. A history cannot be emptied behind a live message.
CREATE FUNCTION client_message_state_events_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM client_messages WHERE id = OLD.message_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'client_message_state_events is append-only';
END;
$$;
CREATE TRIGGER client_message_state_events_no_mutation BEFORE UPDATE OR DELETE ON client_message_state_events
FOR EACH ROW EXECUTE FUNCTION client_message_state_events_append_only();
CREATE TRIGGER client_message_state_events_no_truncate BEFORE TRUNCATE ON client_message_state_events
FOR EACH STATEMENT EXECUTE FUNCTION client_message_state_events_append_only();

-- The transition is also a cross-entity audit act: widen the entity type list,
-- keeping every existing row.
ALTER TABLE audit_events DROP CONSTRAINT audit_events_entity_type_check;
ALTER TABLE audit_events ADD CONSTRAINT audit_events_entity_type_check
  CHECK (entity_type IN ('hse_event', 'certification', 'tool', 'site', 'hse_asset', 'hse_inspection', 'hse_inspection_template', 'inspection_finding', 'purchase_order', 'purchase_order_item', 'package', 'package_item', 'shipment', 'shipment_receipt', 'deviation', 'task', 'place', 'asset', 'wbs_place_link', 'handover_dossier', 'handover_revision', 'handover_attestation', 'handover_release', 'handover_release_state', 'handover_execution_link', 'workforce_person_link', 'workforce_company_link', 'workforce_team_link', 'site_role_assignment', 'wbs', 'client_message'));
