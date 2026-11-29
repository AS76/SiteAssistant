CREATE TABLE form_templates (
  id TEXT PRIMARY KEY NOT NULL,
  code TEXT NOT NULL,
  version INTEGER NOT NULL,
  jurisdiction TEXT NOT NULL,
  language TEXT NOT NULL,
  scope_kind TEXT NOT NULL DEFAULT 'inspection',
  category TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  reference TEXT NOT NULL,
  source TEXT NOT NULL,
  reference_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft', 'approved', 'retired')),
  frequency_interval_months INTEGER NOT NULL,
  frequency_verified BOOLEAN NOT NULL DEFAULT FALSE,
  content_hash TEXT NOT NULL,
  approved_by_id UUID REFERENCES users(id),
  approved_at TIMESTAMPTZ,
  supersedes_id TEXT REFERENCES form_templates(id),
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  UNIQUE (code, version)
);

CREATE TABLE form_template_items (
  id TEXT PRIMARY KEY NOT NULL,
  template_id TEXT NOT NULL REFERENCES form_templates(id),
  code TEXT NOT NULL,
  position INTEGER NOT NULL,
  label TEXT NOT NULL,
  item_type TEXT NOT NULL DEFAULT 'conformity',
  critical BOOLEAN NOT NULL DEFAULT FALSE,
  na_allowed BOOLEAN NOT NULL DEFAULT TRUE,
  na_requires_reason BOOLEAN NOT NULL DEFAULT TRUE,
  evidence_required_on TEXT,
  guidance TEXT,
  UNIQUE (template_id, code),
  UNIQUE (template_id, position)
);

CREATE INDEX form_templates_code_version ON form_templates(code, version);
CREATE INDEX form_template_items_template_position ON form_template_items(template_id, position);
