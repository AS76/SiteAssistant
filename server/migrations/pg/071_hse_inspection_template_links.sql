ALTER TABLE hse_inspections ADD COLUMN template_id TEXT REFERENCES form_templates(id);
ALTER TABLE hse_inspections ADD COLUMN template_code TEXT;
ALTER TABLE hse_inspections ADD COLUMN template_version INTEGER;
ALTER TABLE hse_inspections ADD COLUMN template_content_hash TEXT;
ALTER TABLE hse_inspections ADD COLUMN frequency_verified BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE hse_inspections ADD COLUMN place_id UUID REFERENCES places(id);
ALTER TABLE hse_inspections ADD COLUMN installed_asset_id UUID REFERENCES assets(id);
ALTER TABLE hse_inspections ADD COLUMN legacy_source TEXT;
ALTER TABLE hse_inspections ADD COLUMN legacy_id TEXT;

ALTER TABLE hse_inspection_items ADD COLUMN critical BOOLEAN;
