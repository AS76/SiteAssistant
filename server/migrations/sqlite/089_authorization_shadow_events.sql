-- Dedicated store for the shadow comparison between legacy authorization and the
-- site role projection. Observational only: no personal identifiers are recorded,
-- and audit_events intentionally stays untouched.
CREATE TABLE authorization_shadow_events (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  module TEXT NOT NULL,
  action TEXT NOT NULL,
  legacy_allowed INTEGER NOT NULL CHECK (legacy_allowed IN (0, 1)),
  shadow_allowed INTEGER NOT NULL CHECK (shadow_allowed IN (0, 1)),
  legacy_roles_count INTEGER NOT NULL,
  shadow_roles_count INTEGER NOT NULL,
  reason_code TEXT NOT NULL CHECK (reason_code IN ('LEGACY_ALLOWED_SHADOW_DENIED', 'LEGACY_DENIED_SHADOW_ALLOWED')),
  observed_at TEXT NOT NULL
);
CREATE INDEX authorization_shadow_events_site_observed
  ON authorization_shadow_events (site_id, module, observed_at);
