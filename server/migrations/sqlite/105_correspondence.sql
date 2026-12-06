-- migrate:foreign-keys-off
-- RFI and correspondence register: formal communications tied to a site and,
-- when relevant, to one exact issued document revision. Transmission is a fact
-- a person recorded, with the channel and the registration timestamp; it is not
-- a claim that anything reached the counterparty.
--
-- The head is mutable only until the first transmission; the events and the
-- snapshot written on transmission are immutable evidence. A later integration
-- is a new row linked through amends_correspondence_id, never a rewrite.
--
-- The attachments and audit_events tables are rebuilt below to widen their
-- entity type lists. The marker above tells the migration runner to disable
-- foreign-key enforcement around this one transaction and restore it after; see
-- server/migrations/index.mjs.
CREATE TABLE correspondence (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  kind TEXT NOT NULL CHECK (kind IN ('rfi', 'instruction', 'notice', 'letter', 'transmittal')),
  number TEXT NOT NULL,
  display_number TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('outgoing', 'incoming')),
  counterparty TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'answered', 'closed', 'cancelled')),
  response_required INTEGER NOT NULL DEFAULT 0 CHECK (response_required IN (0, 1)),
  due_date TEXT NULL,
  document_revision_id TEXT NULL REFERENCES document_revisions(id),
  amends_correspondence_id TEXT NULL REFERENCES correspondence(id),
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES users(id),
  updated_at TEXT NOT NULL,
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
  id TEXT PRIMARY KEY NOT NULL,
  correspondence_id TEXT NOT NULL REFERENCES correspondence(id) ON DELETE CASCADE,
  site_id TEXT NOT NULL REFERENCES sites(id),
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
  id TEXT PRIMARY KEY NOT NULL,
  correspondence_id TEXT NOT NULL REFERENCES correspondence(id) ON DELETE CASCADE,
  site_id TEXT NOT NULL REFERENCES sites(id),
  event TEXT NOT NULL CHECK (event IN ('recorded', 'transmitted', 'answered', 'closed', 'cancelled')),
  channel TEXT NULL CHECK (channel IS NULL OR channel IN ('email', 'pec', 'portal', 'handover', 'post', 'other')),
  actor_id TEXT NOT NULL REFERENCES users(id),
  recorded_at TEXT NOT NULL,
  effective_at TEXT NULL,
  note TEXT NULL,
  version INTEGER NOT NULL
);
CREATE INDEX correspondence_events_correspondence
  ON correspondence_events(correspondence_id, recorded_at);

-- Event history is evidence: a later act is a new row, never a rewrite. One
-- deletion stays possible, and it is not a rewrite: removing the parent removes
-- its own history through the cascade above.
CREATE TRIGGER correspondence_events_no_update BEFORE UPDATE ON correspondence_events
BEGIN SELECT RAISE(ABORT, 'correspondence_events is append-only'); END;
CREATE TRIGGER correspondence_events_no_delete BEFORE DELETE ON correspondence_events
WHEN EXISTS (SELECT 1 FROM correspondence WHERE id = OLD.correspondence_id)
BEGIN SELECT RAISE(ABORT, 'correspondence_events is append-only'); END;

-- The exact documents listed on a transmittal, with their number and revision
-- label frozen at the moment the set was written. Only issued revisions of the
-- same site are admitted by the module.
CREATE TABLE correspondence_transmittal_items (
  id TEXT PRIMARY KEY NOT NULL,
  correspondence_id TEXT NOT NULL REFERENCES correspondence(id) ON DELETE CASCADE,
  site_id TEXT NOT NULL REFERENCES sites(id),
  document_revision_id TEXT NOT NULL REFERENCES document_revisions(id),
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
  id TEXT PRIMARY KEY NOT NULL,
  correspondence_id TEXT NOT NULL REFERENCES correspondence(id) ON DELETE CASCADE,
  site_id TEXT NOT NULL REFERENCES sites(id),
  event_id TEXT NOT NULL UNIQUE REFERENCES correspondence_events(id) ON DELETE CASCADE,
  content TEXT NOT NULL,
  recipients TEXT NOT NULL,
  attachments TEXT NOT NULL,
  snapshot_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES users(id)
);
CREATE INDEX correspondence_snapshots_correspondence
  ON correspondence_snapshots(correspondence_id, created_at);

CREATE TRIGGER correspondence_snapshots_no_update BEFORE UPDATE ON correspondence_snapshots
BEGIN SELECT RAISE(ABORT, 'correspondence_snapshots is immutable'); END;
CREATE TRIGGER correspondence_snapshots_no_delete BEFORE DELETE ON correspondence_snapshots
WHEN EXISTS (SELECT 1 FROM correspondence WHERE id = OLD.correspondence_id)
BEGIN SELECT RAISE(ABORT, 'correspondence_snapshots is immutable'); END;

-- A correspondence carries files in the existing attachments table and object
-- store. SQLite cannot alter a CHECK constraint in place, so the table is
-- rebuilt as in 027, 031, 102 and 104, keeping every existing row.
CREATE TABLE attachments_105 (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  entity_type TEXT NOT NULL CHECK (entity_type IN ('task', 'diary', 'site', 'hse_event', 'hse_inspection', 'deviation', 'client_message', 'document_revision', 'correspondence')),
  entity_id TEXT NOT NULL,
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  content_sha256 TEXT NOT NULL,
  storage_locator TEXT NOT NULL,
  manifest_version TEXT NOT NULL DEFAULT 'v1',
  uploaded_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL,
  provenance_source TEXT,
  provenance_reason TEXT
    CONSTRAINT attachments_provenance_check CHECK (
      (provenance_source IS NULL AND provenance_reason IS NULL)
      OR (provenance_source IS NOT NULL AND provenance_reason IS NOT NULL AND uploaded_by IS NOT NULL
        AND length(trim(provenance_source)) BETWEEN 1 AND 80
        AND length(trim(provenance_reason)) BETWEEN 1 AND 1000)
    )
);
INSERT INTO attachments_105
  (id, site_id, entity_type, entity_id, filename, mime, size, content_sha256,
   storage_locator, manifest_version, uploaded_by, created_at, provenance_source, provenance_reason)
  SELECT id, site_id, entity_type, entity_id, filename, mime, size, content_sha256,
    storage_locator, manifest_version, uploaded_by, created_at, provenance_source, provenance_reason
  FROM attachments;
DROP TABLE attachments;
ALTER TABLE attachments_105 RENAME TO attachments;
CREATE INDEX attachments_entity ON attachments (site_id, entity_type, entity_id);
CREATE UNIQUE INDEX attachments_site_id_id ON attachments(site_id, id);
CREATE UNIQUE INDEX attachments_client_message_entity
  ON attachments (site_id, entity_id) WHERE entity_type = 'client_message';
CREATE UNIQUE INDEX attachments_document_revision_entity
  ON attachments (entity_id) WHERE entity_type = 'document_revision';

-- The register is also a cross-entity audit act. SQLite cannot alter a CHECK
-- constraint in place, so the table is rebuilt as in 094, 099, 101, 103 and 104,
-- keeping every existing row and widening only the entity type list.
CREATE TABLE audit_events_105 (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  entity_type TEXT NOT NULL CONSTRAINT audit_events_entity_type_check CHECK (entity_type IN ('hse_event', 'certification', 'tool', 'site', 'hse_asset', 'hse_inspection', 'hse_inspection_template', 'inspection_finding', 'purchase_order', 'purchase_order_item', 'package', 'package_item', 'shipment', 'shipment_receipt', 'deviation', 'task', 'place', 'asset', 'wbs_place_link', 'handover_dossier', 'handover_revision', 'handover_attestation', 'handover_release', 'handover_release_state', 'handover_execution_link', 'workforce_person_link', 'workforce_company_link', 'workforce_team_link', 'site_role_assignment', 'wbs', 'client_message', 'member_workforce_link', 'progress_declaration', 'document', 'document_revision', 'correspondence', 'correspondence_snapshot', 'correspondence_transmittal_item')),
  entity_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete', 'read', 'move', 'archive', 'revoke')),
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  changes TEXT NOT NULL
);
INSERT INTO audit_events_105 SELECT * FROM audit_events;
DROP TABLE audit_events;
ALTER TABLE audit_events_105 RENAME TO audit_events;
CREATE INDEX audit_events_site_at ON audit_events(site_id, at, id);
CREATE INDEX audit_events_site_entity ON audit_events(site_id, entity_type, entity_id, at, id);
