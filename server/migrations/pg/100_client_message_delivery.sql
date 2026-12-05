-- Client message delivery: an approved message is handed to the mail transport
-- exactly once, and the outcome is recorded per recipient. Nothing is sent
-- unless the message reached approval; the module refuses every other state.
--
-- The message keeps the summary of the send, while the recipient rows keep what
-- was observed for each address: one accepted recipient and one refused one are
-- not the same fact, and the recipients are the record that separates them.
ALTER TABLE client_messages ADD COLUMN sent_at TIMESTAMPTZ;
ALTER TABLE client_messages ADD COLUMN sent_by UUID REFERENCES users(id);
-- unsent -> sending is the claim, still on the message; accepted, rejected and
-- unknown are the outcomes. A message that is sending is held by one sender.
ALTER TABLE client_messages ADD COLUMN delivery_state TEXT NOT NULL DEFAULT 'unsent'
  CONSTRAINT client_messages_delivery_state_check
  CHECK (delivery_state IN ('unsent', 'sending', 'accepted', 'rejected', 'unknown'));

ALTER TABLE client_message_recipients ADD COLUMN delivery_state TEXT NOT NULL DEFAULT 'unsent'
  CONSTRAINT client_message_recipients_delivery_state_check
  CHECK (delivery_state IN ('unsent', 'accepted', 'rejected', 'unknown'));
-- Counting attempts here, not on the message, keeps a per-address history
-- readable even when the message outcome is a single summary.
ALTER TABLE client_message_recipients ADD COLUMN delivery_attempts INTEGER NOT NULL DEFAULT 0;
-- The stable code of the failure, never the transport's own text.
ALTER TABLE client_message_recipients ADD COLUMN last_delivery_error TEXT;
-- The transport receipt, when the transport identified the accepted message.
ALTER TABLE client_message_recipients ADD COLUMN acceptance_message_id TEXT;
-- Set only when acceptance was observed; an unknown outcome leaves it null.
ALTER TABLE client_message_recipients ADD COLUMN delivered_at TIMESTAMPTZ;
