-- Document register: the register head, immutable revisions and their evidence
-- events. A revision is a statement of what a person produced; it is never
-- rewritten. State is derived from the append-only events, so the revision row
-- itself never changes after creation.
--
-- No second file store: a revision's document stays in the existing attachments
-- table and object store, linked through entity_type 'document_revision'. The
-- file is frozen once the revision is issued: a later change is a new revision.
CREATE TABLE documents (
  id UUID PRIMARY KEY NOT NULL,
  site_id UUID NOT NULL REFERENCES sites(id),
  number TEXT NOT NULL,
  display_number TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('drawing', 'procedure', 'instruction', 'report', 'other')),
  issuer TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'withdrawn')),
  withdrawn_reason TEXT NULL,
  withdrawn_at TIMESTAMPTZ NULL,
  withdrawn_by UUID NULL REFERENCES users(id),
  current_revision_id UUID NULL,
  created_at TIMESTAMPTZ NOT NULL,
  created_by UUID NOT NULL REFERENCES users(id),
  updated_at TIMESTAMPTZ NOT NULL,
  UNIQUE (site_id, number)
);
CREATE INDEX documents_site_created
  ON documents(site_id, created_at, id);

CREATE TABLE document_revisions (
  id UUID PRIMARY KEY NOT NULL,
  document_id UUID NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  site_id UUID NOT NULL REFERENCES sites(id),
  seq INTEGER NOT NULL CHECK (seq >= 1),
  label TEXT NULL,
  title TEXT NOT NULL,
  note TEXT NULL,
  supersedes_revision_id UUID NULL REFERENCES document_revisions(id),
  created_at TIMESTAMPTZ NOT NULL,
  created_by UUID NOT NULL REFERENCES users(id),
  UNIQUE (document_id, seq),
  CHECK (supersedes_revision_id IS NULL OR supersedes_revision_id <> id)
);
CREATE INDEX document_revisions_document
  ON document_revisions(document_id, seq);
-- A label is optional, but when present it names one revision of that document.
CREATE UNIQUE INDEX document_revisions_label
  ON document_revisions(document_id, label) WHERE label IS NOT NULL;

-- The head points at the revision that is currently in force. The foreign key
-- is added after the revision table exists, so the reference is real in both
-- directions without a nullable placeholder that nothing could enforce.
ALTER TABLE documents ADD CONSTRAINT documents_current_revision_fk
  FOREIGN KEY (current_revision_id) REFERENCES document_revisions(id);

CREATE TABLE document_revision_events (
  id UUID PRIMARY KEY NOT NULL,
  revision_id UUID NOT NULL REFERENCES document_revisions(id) ON DELETE CASCADE,
  site_id UUID NOT NULL REFERENCES sites(id),
  event TEXT NOT NULL CHECK (event IN ('issued', 'superseded')),
  actor_id UUID NOT NULL REFERENCES users(id),
  at TIMESTAMPTZ NOT NULL,
  note TEXT NULL
);
CREATE INDEX document_revision_events_revision
  ON document_revision_events(revision_id, at);

CREATE TABLE document_events (
  id UUID PRIMARY KEY NOT NULL,
  document_id UUID NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  site_id UUID NOT NULL REFERENCES sites(id),
  event TEXT NOT NULL CHECK (event IN ('withdrawn', 'reinstated')),
  actor_id UUID NOT NULL REFERENCES users(id),
  at TIMESTAMPTZ NOT NULL,
  note TEXT NULL
);
CREATE INDEX document_events_document
  ON document_events(document_id, at);

-- A revision is evidence: UPDATE is always refused. DELETE is refused while the
-- document it belongs to still exists, so removing a document can remove its own
-- revisions through the cascade, but no writer can erase one revision in place.
CREATE FUNCTION document_revisions_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'document_revisions is immutable';
  END IF;
  IF TG_OP = 'DELETE' AND EXISTS (SELECT 1 FROM documents WHERE id = OLD.document_id) THEN
    RAISE EXCEPTION 'document_revisions is immutable';
  END IF;
  RETURN OLD;
END;
$$;
CREATE TRIGGER document_revisions_no_mutation BEFORE UPDATE OR DELETE ON document_revisions
FOR EACH ROW EXECUTE FUNCTION document_revisions_immutable();
CREATE TRIGGER document_revisions_no_truncate BEFORE TRUNCATE ON document_revisions
FOR EACH STATEMENT EXECUTE FUNCTION document_revisions_immutable();

-- Event history is append-only, as in 103: one deletion stays possible, and it
-- is not a rewrite: removing the parent removes its own history through the
-- cascade above. The function therefore refuses to delete a row while the
-- parent it belongs to still exists.
CREATE FUNCTION document_revision_events_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM document_revisions WHERE id = OLD.revision_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'document_revision_events is append-only';
END;
$$;
CREATE TRIGGER document_revision_events_no_mutation BEFORE UPDATE OR DELETE ON document_revision_events
FOR EACH ROW EXECUTE FUNCTION document_revision_events_append_only();
CREATE TRIGGER document_revision_events_no_truncate BEFORE TRUNCATE ON document_revision_events
FOR EACH STATEMENT EXECUTE FUNCTION document_revision_events_append_only();

CREATE FUNCTION document_events_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM documents WHERE id = OLD.document_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'document_events is append-only';
END;
$$;
CREATE TRIGGER document_events_no_mutation BEFORE UPDATE OR DELETE ON document_events
FOR EACH ROW EXECUTE FUNCTION document_events_append_only();
CREATE TRIGGER document_events_no_truncate BEFORE TRUNCATE ON document_events
FOR EACH STATEMENT EXECUTE FUNCTION document_events_append_only();

-- A revision carries at most one document, and it reuses the attachments table.
-- Widen the entity type list, keeping every existing row, as 038, 099 and 102 did.
ALTER TABLE attachments DROP CONSTRAINT attachments_entity_type_check;
ALTER TABLE attachments ADD CONSTRAINT attachments_entity_type_check
  CHECK (entity_type IN ('task', 'diary', 'site', 'hse_event', 'hse_inspection', 'deviation', 'client_message', 'document_revision'));
CREATE UNIQUE INDEX attachments_document_revision_entity
  ON attachments (entity_id) WHERE entity_type = 'document_revision';

-- The register is also a cross-entity audit act: widen the entity type list,
-- keeping every existing row, as 094, 099, 101 and 103 did.
ALTER TABLE audit_events DROP CONSTRAINT audit_events_entity_type_check;
ALTER TABLE audit_events ADD CONSTRAINT audit_events_entity_type_check
  CHECK (entity_type IN ('hse_event', 'certification', 'tool', 'site', 'hse_asset', 'hse_inspection', 'hse_inspection_template', 'inspection_finding', 'purchase_order', 'purchase_order_item', 'package', 'package_item', 'shipment', 'shipment_receipt', 'deviation', 'task', 'place', 'asset', 'wbs_place_link', 'handover_dossier', 'handover_revision', 'handover_attestation', 'handover_release', 'handover_release_state', 'handover_execution_link', 'workforce_person_link', 'workforce_company_link', 'workforce_team_link', 'site_role_assignment', 'wbs', 'client_message', 'member_workforce_link', 'progress_declaration', 'document', 'document_revision'));
