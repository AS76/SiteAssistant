-- H3-5C: bounded, expiring legal holds for retention-eligible audit and AI usage rows.
-- A NULL site covers the whole category; a non-NULL site covers only that site.
-- Review metadata is mandatory but does not activate or deactivate a hold.
CREATE TABLE retention_legal_holds (
  id TEXT PRIMARY KEY NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('audit_events', 'assistant_usage')),
  site_id TEXT REFERENCES sites(id),
  reason TEXT NOT NULL CHECK (length(trim(reason)) > 0 AND length(reason) <= 2000),
  legal_basis TEXT NOT NULL CHECK (length(trim(legal_basis)) > 0 AND length(legal_basis) <= 2000),
  owner TEXT NOT NULL CHECK (length(trim(owner)) > 0 AND length(owner) <= 320),
  review_at TEXT NOT NULL CHECK (length(trim(review_at)) > 0),
  expires_at TEXT NOT NULL CHECK (length(trim(expires_at)) > 0),
  created_at TEXT NOT NULL CHECK (length(trim(created_at)) > 0),
  revoked_at TEXT,
  revocation_reason TEXT,
  CHECK (expires_at > created_at),
  CHECK (review_at >= created_at AND review_at <= expires_at),
  CHECK (
    (revoked_at IS NULL AND revocation_reason IS NULL)
    OR (revoked_at IS NOT NULL AND revocation_reason IS NOT NULL
      AND length(trim(revocation_reason)) > 0 AND length(revocation_reason) <= 2000)
  )
);
CREATE INDEX retention_legal_holds_active_lookup
  ON retention_legal_holds (category, site_id, expires_at)
  WHERE revoked_at IS NULL;
