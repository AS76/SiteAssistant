-- Invitation governance ledger: access request -> approval -> issuance ->
-- expiry/revocation. Schema only (slice 1): the key handling, the HMAC
-- computation and the server-side access expiry enforcement are slice 2.
--
-- The ledger is separate from `invitations` because the invitation retention
-- purges expired, unused invitations; the ledger history survives that.
-- The invited person's email is never stored in clear: only the HMAC-SHA-256
-- of the normalized email (64 lowercase hex characters) and a key id are
-- stored. A keyed hash of an email is pseudonymisation, not anonymisation.
-- Approval is a human act recorded as references (approver_ref,
-- approval_ref), not as a foreign key to users; actors in the event trail
-- are plain text references with no foreign key to users, so account
-- erasure is never blocked by the ledger.
--
-- The head has no delete guard: the head is the only deletion entry point,
-- so a reset/rebuild keeps working.

CREATE TABLE invitation_requests (
  id TEXT PRIMARY KEY NOT NULL,
  status TEXT NOT NULL DEFAULT 'requested'
    CHECK (status IN ('requested', 'verified', 'approved', 'denied', 'issued',
      'activated', 'suspended', 'expired', 'revoked', 'access_expired')),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  requested_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  requester_kind TEXT NOT NULL CHECK (requester_kind IN ('owner_initiated', 'external_request')),
  requester_ref TEXT NOT NULL CHECK (length(trim(requester_ref)) BETWEEN 1 AND 200),
  subject_email_hmac TEXT NOT NULL
    CHECK (length(subject_email_hmac) = 64 AND subject_email_hmac NOT GLOB '*[^0-9a-f]*'),
  hmac_key_id TEXT NOT NULL CHECK (length(trim(hmac_key_id)) BETWEEN 1 AND 64),
  subject_organisation TEXT NOT NULL CHECK (length(trim(subject_organisation)) BETWEEN 1 AND 200),
  purpose TEXT NOT NULL CHECK (length(trim(purpose)) BETWEEN 1 AND 500),
  site_id TEXT NULL REFERENCES sites(id) ON DELETE SET NULL,
  site_role TEXT CHECK (site_role IN ('owner', 'editor', 'verifier', 'viewer')),
  approved_at TEXT NULL,
  approver_ref TEXT NULL CHECK (approver_ref IS NULL OR length(trim(approver_ref)) BETWEEN 1 AND 200),
  approval_ref TEXT NULL CHECK (approval_ref IS NULL OR length(trim(approval_ref)) BETWEEN 1 AND 500),
  approval_valid_until TEXT NULL,
  invitation_id TEXT NULL,
  access_expires_at TEXT NULL,
  revoked_at TEXT NULL,
  revoke_reason TEXT NULL CHECK (revoke_reason IS NULL OR length(trim(revoke_reason)) <= 500),
  CONSTRAINT invitation_requests_approval_requires
    CHECK (status NOT IN ('approved', 'issued', 'activated')
      OR (approved_at IS NOT NULL AND approver_ref IS NOT NULL AND approval_ref IS NOT NULL)),
  CONSTRAINT invitation_requests_revoked_requires
    CHECK (status <> 'revoked' OR revoked_at IS NOT NULL),
  CONSTRAINT invitation_requests_approval_validity
    CHECK (approval_valid_until IS NULL
      OR (approved_at IS NOT NULL AND approval_valid_until > approved_at))
);
CREATE UNIQUE INDEX invitation_requests_live_subject
  ON invitation_requests (subject_email_hmac)
  WHERE status IN ('requested', 'verified', 'approved', 'issued', 'activated', 'suspended');
CREATE INDEX invitation_requests_status ON invitation_requests (status, requested_at);
CREATE INDEX invitation_requests_access_due
  ON invitation_requests (access_expires_at)
  WHERE status IN ('activated', 'suspended');

-- The event trail is evidence: a later act is a new row, never a rewrite.
-- One deletion stays possible, and it is not a rewrite: removing the head
-- removes its own history through the cascade above.
CREATE TABLE invitation_request_events (
  id TEXT PRIMARY KEY NOT NULL,
  request_id TEXT NOT NULL REFERENCES invitation_requests(id) ON DELETE CASCADE,
  event TEXT NOT NULL
    CHECK (event IN ('requested', 'verified', 'approved', 'denied', 'issued', 'activated',
      'suspended', 'reinstated', 'expired', 'revoked', 'access_expired', 'approval_attempt_rejected')),
  actor_kind TEXT NOT NULL CHECK (actor_kind IN ('user', 'operator_cli', 'system')),
  actor_ref TEXT NULL CHECK (actor_ref IS NULL OR length(actor_ref) <= 200),
  at TEXT NOT NULL,
  note TEXT NULL CHECK (note IS NULL OR length(note) <= 1000),
  version INTEGER NOT NULL CHECK (version >= 1),
  UNIQUE (request_id, version)
);
CREATE INDEX invitation_request_events_request
  ON invitation_request_events (request_id, at, id);

CREATE TRIGGER invitation_request_events_no_update BEFORE UPDATE ON invitation_request_events
BEGIN SELECT RAISE(ABORT, 'invitation_request_events is append-only'); END;
CREATE TRIGGER invitation_request_events_no_delete BEFORE DELETE ON invitation_request_events
WHEN EXISTS (SELECT 1 FROM invitation_requests WHERE id = OLD.request_id)
BEGIN SELECT RAISE(ABORT, 'invitation_request_events is append-only'); END;

-- The head carries the identity of the request: status, approval and
-- revocation fields stay updatable, but these columns never change.
CREATE TRIGGER invitation_requests_identity_before_update
BEFORE UPDATE ON invitation_requests
WHEN OLD.id IS NOT NEW.id
  OR OLD.requested_at IS NOT NEW.requested_at
  OR OLD.requester_kind IS NOT NEW.requester_kind
  OR OLD.requester_ref IS NOT NEW.requester_ref
  OR OLD.subject_email_hmac IS NOT NEW.subject_email_hmac
  OR OLD.hmac_key_id IS NOT NEW.hmac_key_id
  OR OLD.subject_organisation IS NOT NEW.subject_organisation
  OR OLD.purpose IS NOT NEW.purpose
BEGIN
  SELECT RAISE(ABORT, 'invitation_requests identity columns are immutable');
END;
