-- C-10: typed links between the released scope of a handover dossier and the
-- execution records (WBS, tasks, deviations). A link declares a prerequisite on
-- one transition; it never records, renews or satisfies a release, and a
-- progress value neither creates nor authorises one. The perimeter of the
-- release and the WBS remain distinct concepts: the link only names the area the
-- two records refer to.
CREATE TABLE handover_execution_links (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  dossier_id TEXT NOT NULL REFERENCES handover_dossiers(id),
  revision_id TEXT NOT NULL REFERENCES handover_dossier_revisions(id),
  scope_kind TEXT NOT NULL CHECK (scope_kind IN ('place', 'asset', 'document', 'evidence')),
  scope_ref_id TEXT NOT NULL,
  scope_label TEXT NOT NULL,
  scope_status TEXT NOT NULL,
  target_kind TEXT NOT NULL CHECK (target_kind IN ('wbs', 'task', 'deviation')),
  target_id TEXT NOT NULL,
  target_label TEXT NOT NULL,
  target_status TEXT,
  requirement TEXT NOT NULL CHECK (requirement IN ('access', 'start', 'submit', 'verify', 'reopen')),
  created_by_id TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  revoked_at TEXT,
  revoked_by_id TEXT REFERENCES users(id),
  revoke_reason TEXT,
  -- Only a task carries state transitions; the other targets can require access.
  CONSTRAINT handover_execution_links_kind_requirement_check CHECK (target_kind = 'task' OR requirement = 'access'),
  -- A revoked link always carries the act that revoked it, and never a comment.
  CONSTRAINT handover_execution_links_revocation_check CHECK (
    (revoked_at IS NULL AND revoked_by_id IS NULL AND revoke_reason IS NULL)
    OR (revoked_at IS NOT NULL AND revoked_by_id IS NOT NULL AND revoke_reason IS NOT NULL)
  )
);

-- At most one active prerequisite per area, target and transition. A revoked
-- link stays in the history and can be declared again as a new row.
CREATE UNIQUE INDEX handover_execution_links_active ON handover_execution_links
  (site_id, dossier_id, scope_kind, scope_ref_id, target_kind, target_id, requirement) WHERE revoked_at IS NULL;
CREATE INDEX handover_execution_links_target ON handover_execution_links
  (site_id, target_kind, target_id, requirement) WHERE revoked_at IS NULL;
CREATE INDEX handover_execution_links_dossier ON handover_execution_links(site_id, dossier_id, created_at);

CREATE TABLE audit_events_081 (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  entity_type TEXT NOT NULL CONSTRAINT audit_events_entity_type_check CHECK (entity_type IN ('hse_event', 'certification', 'tool', 'site', 'hse_asset', 'hse_inspection', 'hse_inspection_template', 'inspection_finding', 'purchase_order', 'purchase_order_item', 'package', 'package_item', 'shipment', 'shipment_receipt', 'deviation', 'task', 'place', 'asset', 'wbs_place_link', 'handover_dossier', 'handover_revision', 'handover_attestation', 'handover_release', 'handover_release_state', 'handover_execution_link')),
  entity_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete', 'read', 'move', 'archive')),
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  changes TEXT NOT NULL
);
INSERT INTO audit_events_081 SELECT * FROM audit_events;
DROP TABLE audit_events;
ALTER TABLE audit_events_081 RENAME TO audit_events;
CREATE INDEX audit_events_site_at ON audit_events(site_id, at, id);
CREATE INDEX audit_events_site_entity ON audit_events(site_id, entity_type, entity_id, at, id);
