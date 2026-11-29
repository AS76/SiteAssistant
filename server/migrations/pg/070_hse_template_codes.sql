CREATE TABLE form_template_codes (
  code TEXT PRIMARY KEY NOT NULL,
  created_at TIMESTAMPTZ NOT NULL
);

INSERT INTO form_template_codes (code, created_at)
SELECT code, MIN(created_at) FROM form_templates GROUP BY code;
