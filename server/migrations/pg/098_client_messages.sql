-- Client messages: one message belongs to one site, carries its own recipients
-- and a free reference to the site activity it talks about. Nothing is sent
-- here: the record and the recipients exist so the composer and the delivery
-- slice can build on a stable model.
--
-- Recipients live in their own table, not in a JSON column, because delivery
-- outcome is per recipient and adding it to a blob would be a migration anyway.
CREATE TABLE IF NOT EXISTS client_messages (
  id UUID PRIMARY KEY NOT NULL,
  site_id UUID NOT NULL REFERENCES sites(id),
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  locale TEXT NOT NULL CHECK (locale IN ('it', 'en')),
  activity_ref TEXT,
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  -- Optimistic concurrency: a partial update names the version it read, so a
  -- lost update becomes a conflict instead of silently restoring old fields.
  version INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS client_messages_site
  ON client_messages(site_id, created_at);

CREATE TABLE IF NOT EXISTS client_message_recipients (
  id UUID PRIMARY KEY NOT NULL,
  message_id UUID NOT NULL REFERENCES client_messages(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  name TEXT,
  kind TEXT NOT NULL DEFAULT 'to' CHECK (kind IN ('to', 'cc', 'bcc')),
  ordinal INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS client_message_recipients_message
  ON client_message_recipients(message_id, ordinal);

CREATE TABLE IF NOT EXISTS client_message_templates (
  id UUID PRIMARY KEY NOT NULL,
  site_id UUID NOT NULL REFERENCES sites(id),
  code TEXT NOT NULL,
  locale TEXT NOT NULL CHECK (locale IN ('it', 'en')),
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  UNIQUE (site_id, code, locale)
);
