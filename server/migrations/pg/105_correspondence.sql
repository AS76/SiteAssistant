-- RFI and correspondence register: formal communications tied to a site and,
-- when relevant, to one exact issued document revision. Transmission is a fact
-- a person recorded, with the channel and the registration timestamp; it is not
-- a claim that anything reached the counterparty.
--
-- The head is mutable only until the first transmission; the events and the
-- snapshot written on transmission are immutable evidence. A later integration
-- is a new row linked through amends_correspondence_id, never a rewrite.
CREATE TABLE correspondence (
  id UUID PRIMARY KEY NOT NULL,
  site_id UUID NOT NULL REFERENCES sites(id),
  kind TEXT NOT NULL CHECK (kind IN ('rfi', 'instruction', 'notice', 'letter', 'transmittal')),
  number TEXT NOT NULL,
  display_number TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('outgoing', 'incoming')),
  counterparty TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'answered', 'closed', 'cancelled')),
  response_required BOOLEAN NOT NULL DEFAULT FALSE,
  due_date DATE NULL,
  document_revision_id UUID NULL REFERENCES document_revisions(id),
  amends_correspondence_id UUID NULL REFERENCES correspondence(id),
  version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL,
  created_by UUID NOT NULL REFERENCES users(id),
  updated_at TIMESTAMPTZ NOT NULL,
  -- The database is the authority for numbering: a concurrent duplicate is a
  -- refused write, never a second row.
  UNIQUE (site_id, kind, number),
  CHECK (amends_correspondence_id IS NULL OR amends_correspondence_id <> id)
);
-- The list filters by kind, status and due date; the register reads newest first.
CREATE INDEX correspondence_site_list
  ON correspondence(site_id, kind, status, due_date);
CREATE INDEX correspondence_site_created
  ON correspondence(site_id, created_at, id);
CREATE INDEX correspondence_document_revision
  ON correspondence(document_revision_id);

-- Recipients are external parties recorded as written. At least one `to` is
-- enforced by the module for a transmittal; the database orders the list.
CREATE TABLE correspondence_recipients (
  id UUID PRIMARY KEY NOT NULL,
  correspondence_id UUID NOT NULL REFERENCES correspondence(id) ON DELETE CASCADE,
  site_id UUID NOT NULL REFERENCES sites(id),
  kind TEXT NOT NULL CHECK (kind IN ('to', 'cc')),
  name TEXT NOT NULL,
  email TEXT NULL,
  ordinal INTEGER NOT NULL CHECK (ordinal >= 1),
  UNIQUE (correspondence_id, ordinal)
);
CREATE INDEX correspondence_recipients_correspondence
  ON correspondence_recipients(correspondence_id, ordinal);

-- Events carry their author, the registration timestamp and the optional
-- effective event time asserted by the actor. The two are distinct: a backdated
-- effective_at never rewrites recorded_at.
CREATE TABLE correspondence_events (
  id UUID PRIMARY KEY NOT NULL,
  correspondence_id UUID NOT NULL REFERENCES correspondence(id) ON DELETE CASCADE,
  site_id UUID NOT NULL REFERENCES sites(id),
  event TEXT NOT NULL CHECK (event IN ('recorded', 'transmitted', 'answered', 'closed', 'cancelled')),
  channel TEXT NULL CHECK (channel IS NULL OR channel IN ('email', 'pec', 'portal', 'handover', 'post', 'other')),
  actor_id UUID NOT NULL REFERENCES users(id),
  recorded_at TIMESTAMPTZ NOT NULL,
  effective_at TIMESTAMPTZ NULL,
  note TEXT NULL,
  version INTEGER NOT NULL
);
CREATE INDEX correspondence_events_correspondence
  ON correspondence_events(correspondence_id, recorded_at);

-- Event history is append-only: a later act is a new row, never a rewrite. One
-- deletion stays possible, and it is not a rewrite: removing the parent removes
-- its own history through the cascade above.
CREATE FUNCTION correspondence_events_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM correspondence WHERE id = OLD.correspondence_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'correspondence_events is append-only';
END;
$$;
CREATE TRIGGER correspondence_events_no_mutation BEFORE UPDATE OR DELETE ON correspondence_events
FOR EACH ROW EXECUTE FUNCTION correspondence_events_append_only();
CREATE TRIGGER correspondence_events_no_truncate BEFORE TRUNCATE ON correspondence_events
FOR EACH STATEMENT EXECUTE FUNCTION correspondence_events_append_only();

-- The exact documents listed on a transmittal, with their number and revision
-- label frozen at the moment the set was written. Only issued revisions of the
-- same site are admitted by the module.
CREATE TABLE correspondence_transmittal_items (
  id UUID PRIMARY KEY NOT NULL,
  correspondence_id UUID NOT NULL REFERENCES correspondence(id) ON DELETE CASCADE,
  site_id UUID NOT NULL REFERENCES sites(id),
  document_revision_id UUID NOT NULL REFERENCES document_revisions(id),
  document_number TEXT NOT NULL,
  revision_label TEXT NULL,
  ordinal INTEGER NOT NULL CHECK (ordinal >= 1),
  UNIQUE (correspondence_id, document_revision_id),
  UNIQUE (correspondence_id, ordinal)
);
CREATE INDEX correspondence_transmittal_items_correspondence
  ON correspondence_transmittal_items(correspondence_id, ordinal);

-- The immutable snapshot of what was actually transmitted: content, recipients
-- and the attachment manifest. It is written in the same transaction as the
-- transmitted event and is never rewritten.
CREATE TABLE correspondence_snapshots (
  id UUID PRIMARY KEY NOT NULL,
  correspondence_id UUID NOT NULL REFERENCES correspondence(id) ON DELETE CASCADE,
  site_id UUID NOT NULL REFERENCES sites(id),
  event_id UUID NOT NULL UNIQUE REFERENCES correspondence_events(id) ON DELETE CASCADE,
  content TEXT NOT NULL,
  recipients TEXT NOT NULL,
  attachments TEXT NOT NULL,
  snapshot_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  created_by UUID NOT NULL REFERENCES users(id)
);
CREATE INDEX correspondence_snapshots_correspondence
  ON correspondence_snapshots(correspondence_id, created_at);

CREATE FUNCTION correspondence_snapshots_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- TRUNCATE fires no row trigger: this branch is what protects the evidence.
  IF TG_OP IN ('UPDATE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'correspondence_snapshots is immutable';
  END IF;
  IF TG_OP = 'DELETE' AND EXISTS (SELECT 1 FROM correspondence WHERE id = OLD.correspondence_id) THEN
    RAISE EXCEPTION 'correspondence_snapshots is immutable';
  END IF;
  RETURN OLD;
END;
$$;
CREATE TRIGGER correspondence_snapshots_no_mutation BEFORE UPDATE OR DELETE ON correspondence_snapshots
FOR EACH ROW EXECUTE FUNCTION correspondence_snapshots_immutable();
CREATE TRIGGER correspondence_snapshots_no_truncate BEFORE TRUNCATE ON correspondence_snapshots
FOR EACH STATEMENT EXECUTE FUNCTION correspondence_snapshots_immutable();

-- A correspondence carries files in the existing attachments table and object
-- store. Widen the entity type list, keeping every existing row, as 038, 099,
-- 102 and 104 did.
ALTER TABLE attachments DROP CONSTRAINT attachments_entity_type_check;
ALTER TABLE attachments ADD CONSTRAINT attachments_entity_type_check
  CHECK (entity_type IN ('task', 'diary', 'site', 'hse_event', 'hse_inspection', 'deviation', 'client_message', 'document_revision', 'correspondence'));

-- The register is also a cross-entity audit act: widen the entity type list,
-- keeping every existing row, as 094, 099, 101, 103 and 104 did.
ALTER TABLE audit_events DROP CONSTRAINT audit_events_entity_type_check;
ALTER TABLE audit_events ADD CONSTRAINT audit_events_entity_type_check
  CHECK (entity_type IN ('hse_event', 'certification', 'tool', 'site', 'hse_asset', 'hse_inspection', 'hse_inspection_template', 'inspection_finding', 'purchase_order', 'purchase_order_item', 'package', 'package_item', 'shipment', 'shipment_receipt', 'deviation', 'task', 'place', 'asset', 'wbs_place_link', 'handover_dossier', 'handover_revision', 'handover_attestation', 'handover_release', 'handover_release_state', 'handover_execution_link', 'workforce_person_link', 'workforce_company_link', 'workforce_team_link', 'site_role_assignment', 'wbs', 'client_message', 'member_workforce_link', 'progress_declaration', 'document', 'document_revision', 'correspondence', 'correspondence_snapshot', 'correspondence_transmittal_item'));
