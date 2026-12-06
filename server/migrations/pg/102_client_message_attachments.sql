-- Client message attachments reuse the existing attachments table. A message
-- carries at most one document, and only while it is still being written
-- (draft or rejected): an approved message is evidence and its document is
-- frozen with it.
--
-- Widen the entity type list, keeping every existing row, as 038 and 099 did.
ALTER TABLE attachments DROP CONSTRAINT attachments_entity_type_check;
ALTER TABLE attachments ADD CONSTRAINT attachments_entity_type_check
  CHECK (entity_type IN ('task', 'diary', 'site', 'hse_event', 'hse_inspection', 'deviation', 'client_message'));

-- One document per message, enforced by the database as well as by the module:
-- a second upload replaces the first inside one transaction, so this index can
-- only be violated by a writer that bypassed the rule.
CREATE UNIQUE INDEX attachments_client_message_entity
  ON attachments (site_id, entity_id) WHERE entity_type = 'client_message';
