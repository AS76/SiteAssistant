-- Lead time, in days, for certification expiry reminders.
--
-- The reminder window is a site setting: 0 disables the reminder list, and 5
-- is the default for sites that never choose a value. Status derivation for
-- the full certification list keeps its own client-supplied window.
ALTER TABLE sites ADD COLUMN certification_reminder_days INTEGER NOT NULL DEFAULT 5
  CONSTRAINT sites_certification_reminder_days_check CHECK (certification_reminder_days BETWEEN 0 AND 365);
