-- F-04 B2: the access expiry of the ledger is enforced on the account.
--
-- users.access_expires_at carries the expiry copied, at activation, from the
-- invitation request that issued the invitation
-- (invitation_requests.access_expires_at). NULL means no expiry: accounts
-- created before the ledger and invitations with no linked request keep it
-- NULL and are not affected. Login, session creation and session
-- authentication read the column; the ledger sweep stays on the ledger and
-- writes nothing here, and no backfill is applied.
ALTER TABLE users ADD COLUMN access_expires_at TIMESTAMPTZ;
CREATE INDEX users_access_expires_at ON users (access_expires_at) WHERE access_expires_at IS NOT NULL;
