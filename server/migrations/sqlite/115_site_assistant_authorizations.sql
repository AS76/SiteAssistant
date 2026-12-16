-- H3-6c: per-site record of the AI disclosure/authorization the owner
-- acknowledged. One row per site, written atomically with the assistant toggle
-- and checked on every chat request. Stores the configuration fingerprint and
-- the acknowledged terms; no API key or credential ever lands here.
CREATE TABLE site_assistant_authorizations (
  site_id TEXT PRIMARY KEY NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  fingerprint TEXT NOT NULL CHECK (typeof(fingerprint) = 'text' AND length(fingerprint) = 64),
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  region TEXT NOT NULL,
  data_categories_json TEXT NOT NULL,
  retention TEXT NOT NULL,
  usage_terms TEXT NOT NULL,
  notice_version TEXT NOT NULL,
  authorized_by TEXT NOT NULL,
  authorized_at TEXT NOT NULL
);
