-- Supervisor progress declarations on Site Progress items. A declaration is the
-- supervisor's own statement and stays distinct from the imported progress
-- value and from the site's verification: imported columns are never rewritten
-- here, and a verification is recorded on the declaration, not folded back into
-- the import.
--
-- One open declaration per item, carrying the version the caller must name on
-- every later write. History is append-only and the cross-entity audit event is
-- written in the same transaction as the change it describes.
--
-- The item reference cascades: an import that retires a projection row removes
-- its declaration and that declaration's history. The projection is replaceable
-- by design, and a declaration about a row that no longer exists cannot be
-- displayed or verified; the import records an audit delete event for each one,
-- so the evidence of the declaration survives its row.
CREATE TABLE progress_declarations (
  id UUID PRIMARY KEY NOT NULL,
  site_id UUID NOT NULL REFERENCES sites(id),
  site_progress_item_id UUID NOT NULL REFERENCES site_progress_items(id) ON DELETE CASCADE,
  declared_percent NUMERIC NOT NULL CHECK (declared_percent >= 0 AND declared_percent <= 100),
  declared_by UUID NOT NULL REFERENCES users(id),
  declared_at TIMESTAMPTZ NOT NULL,
  note TEXT,
  state TEXT NOT NULL DEFAULT 'declared' CHECK (state IN ('declared', 'verified', 'rejected')),
  verified_percent NUMERIC NULL CHECK (verified_percent IS NULL OR (verified_percent >= 0 AND verified_percent <= 100)),
  verified_by UUID NULL REFERENCES users(id),
  verified_at TIMESTAMPTZ NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  UNIQUE (site_id, site_progress_item_id)
);

CREATE TABLE progress_declaration_events (
  id UUID PRIMARY KEY NOT NULL,
  declaration_id UUID NOT NULL REFERENCES progress_declarations(id) ON DELETE CASCADE,
  site_id UUID NOT NULL REFERENCES sites(id),
  event TEXT NOT NULL CHECK (event IN ('declared', 'redeclared', 'verified', 'rejected')),
  from_percent NUMERIC NULL,
  to_percent NUMERIC NULL,
  actor_id UUID NOT NULL REFERENCES users(id),
  at TIMESTAMPTZ NOT NULL,
  note TEXT NULL,
  version INTEGER NOT NULL
);
CREATE INDEX progress_declaration_events_declaration
  ON progress_declaration_events(declaration_id, at);

-- History is evidence: a later act is a new row, never a rewrite. One deletion
-- stays possible, and it is not a rewrite: removing the declaration removes its
-- own history through the cascade above. The function therefore refuses to
-- delete a row while the declaration it belongs to still exists.
CREATE FUNCTION progress_declaration_events_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM progress_declarations WHERE id = OLD.declaration_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'progress_declaration_events is append-only';
END;
$$;
CREATE TRIGGER progress_declaration_events_no_mutation BEFORE UPDATE OR DELETE ON progress_declaration_events
FOR EACH ROW EXECUTE FUNCTION progress_declaration_events_append_only();
CREATE TRIGGER progress_declaration_events_no_truncate BEFORE TRUNCATE ON progress_declaration_events
FOR EACH STATEMENT EXECUTE FUNCTION progress_declaration_events_append_only();

-- The declaration is also a cross-entity audit act: widen the entity type list,
-- keeping every existing row, as 094, 099 and 101 did.
ALTER TABLE audit_events DROP CONSTRAINT audit_events_entity_type_check;
ALTER TABLE audit_events ADD CONSTRAINT audit_events_entity_type_check
  CHECK (entity_type IN ('hse_event', 'certification', 'tool', 'site', 'hse_asset', 'hse_inspection', 'hse_inspection_template', 'inspection_finding', 'purchase_order', 'purchase_order_item', 'package', 'package_item', 'shipment', 'shipment_receipt', 'deviation', 'task', 'place', 'asset', 'wbs_place_link', 'handover_dossier', 'handover_revision', 'handover_attestation', 'handover_release', 'handover_release_state', 'handover_execution_link', 'workforce_person_link', 'workforce_company_link', 'workforce_team_link', 'site_role_assignment', 'wbs', 'client_message', 'member_workforce_link', 'progress_declaration'));
