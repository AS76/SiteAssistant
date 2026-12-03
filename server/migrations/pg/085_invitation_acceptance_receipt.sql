-- Acceptance receipt for an invitation email.
--
-- The transport accepting a message (SMTP 250 after DATA, or the relay's
-- documented 202) is not delivery to the recipient: an asynchronous bounce is
-- a separate flow and is deliberately not classified here. These columns are
-- therefore named acceptance_* and must not be read as delivery. The legacy
-- delivery_status keeps its previous values for existing consumers and its
-- 'sent' value still means "the transport accepted the message".
ALTER TABLE invitations
  ADD COLUMN acceptance_state TEXT NOT NULL DEFAULT 'pending'
    CONSTRAINT invitations_acceptance_state_check
    CHECK (acceptance_state IN ('pending', 'accepted', 'rejected', 'unknown')),
  ADD COLUMN acceptance_phase TEXT
    CONSTRAINT invitations_acceptance_phase_check
    CHECK (acceptance_phase IN ('pre_acceptance', 'acceptance')),
  ADD COLUMN acceptance_message_id TEXT,
  ADD COLUMN acceptance_at TIMESTAMPTZ;

-- Backfill from the legacy outcome. Rows already marked 'sent' had recorded
-- transport acceptance, never proof of delivery; 'failed' never reached it.
UPDATE invitations SET acceptance_state = 'accepted', acceptance_phase = 'acceptance',
  acceptance_at = delivered_at
  WHERE delivery_status = 'sent';
UPDATE invitations SET acceptance_state = 'rejected', acceptance_phase = 'pre_acceptance'
  WHERE delivery_status = 'failed';
