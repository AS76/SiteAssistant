ALTER TABLE hse_inspection_items DROP CONSTRAINT hse_inspection_items_result_check;
ALTER TABLE hse_inspection_items ADD CONSTRAINT hse_inspection_items_result_check
  CHECK (result IN ('ok', 'not_ok', 'na', 'not_verified'));

ALTER TABLE hse_inspection_items ADD COLUMN evidence_attachment_id UUID REFERENCES attachments(id);
