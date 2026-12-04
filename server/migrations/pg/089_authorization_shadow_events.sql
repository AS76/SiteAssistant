-- Dedicated store for the shadow comparison between legacy authorization and the
-- site role projection. Observational only: no personal identifiers are recorded,
-- and audit_events intentionally stays untouched.
CREATE TABLE authorization_shadow_events (
  id UUID PRIMARY KEY NOT NULL,
  site_id UUID NOT NULL REFERENCES sites(id),
  module TEXT NOT NULL,
  action TEXT NOT NULL,
  legacy_allowed BOOLEAN NOT NULL,
  shadow_allowed BOOLEAN NOT NULL,
  legacy_roles_count INTEGER NOT NULL,
  shadow_roles_count INTEGER NOT NULL,
  reason_code TEXT NOT NULL CHECK (reason_code IN ('LEGACY_ALLOWED_SHADOW_DENIED', 'LEGACY_DENIED_SHADOW_ALLOWED')),
  observed_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX authorization_shadow_events_site_observed
  ON authorization_shadow_events (site_id, module, observed_at);
