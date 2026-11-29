CREATE TABLE hse_inspection_items_with_evidence (
  id TEXT PRIMARY KEY NOT NULL,
  inspection_id TEXT NOT NULL REFERENCES hse_inspections(id),
  item_code TEXT NOT NULL,
  label TEXT NOT NULL,
  result TEXT NOT NULL CHECK (result IN ('ok', 'not_ok', 'na', 'not_verified')),
  note TEXT,
  position INTEGER NOT NULL,
  critical BOOLEAN,
  evidence_attachment_id TEXT REFERENCES attachments(id),
  UNIQUE (inspection_id, item_code)
);

INSERT INTO hse_inspection_items_with_evidence (id, inspection_id, item_code, label, result, note, position, critical)
  SELECT id, inspection_id, item_code, label, result, note, position, critical FROM hse_inspection_items;
DROP TABLE hse_inspection_items;
ALTER TABLE hse_inspection_items_with_evidence RENAME TO hse_inspection_items;
