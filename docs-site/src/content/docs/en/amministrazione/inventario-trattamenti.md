---
title: Record of processing activities
description: The processing activities the SiteAssistant project documents for its demo installation, with purposes, data, retention and measures. Includes the demo access log.
---

> **Scope.** This page lists the processing activities that the SiteAssistant project documents for its own demonstration installation. It is **not** the record of processing activities of the organisation that installs the software: that record is drawn up by the controller, who decides the purposes, the legal basis and the retention of its own data. See [Privacy and responsibilities](../privacy-responsabilita/) and the [deployment checklist](../privacy-checklist/).

## Documented activities

| Activity | Purpose | Personal data | Legal basis | Retention | Main measures |
| --- | --- | --- | --- | --- | --- |
| Demo access log | Knowing who enters the demo, when, how often and with which failures; service security | User identifier, date and time, truncated IP address, user agent, failure reason class | Declared by the demo installation's controller as a service security purpose (see below) | 90 days with a 30-day floor at the database trigger level; manual pruning via `retention-cleanup`; no scheduler | IP truncated at ingest; no password or token; no browser tracker |

## Demo access log

### Why it exists

To know who enters the demo, when and how often, and to tell normal use apart from abusive access, without introducing an external analytics platform. The data stays in the application database and does not feed browser trackers.

### Events recorded

- `login.success` — successful sign-in, with password or passkey.
- `login.failure` — failed sign-in, with the **reason class** (for example wrong credentials or a lockout after too many attempts). The typed password is never recorded.
- `logout` — explicit sign-out.
- `session.expired` — expired session.
- `activation.used` — completed invitation activation.
- `invitation.sent` — invitation sent.
- `invitation_accepted` — the mail service accepted the message; this is not delivery to the recipient.
- `invitation_delivery_failed` — refused or failed before acceptance.
- `invitation_delivery_unknown` — acceptance could not be verified; the message may have been accepted.
- `password_reset.requested` — password-recovery grant committed; this does not prove email delivery.
- `password_reset.delivery_failed` — reset delivery failed before acceptance; detail contains only `{code}` and the exact grant is deleted.
- `password_reset.delivery_unknown` — reset acceptance could not be verified; detail contains only `{code}` and the grant remains because the message may have been accepted.
- `password_reset.completed` — reset link used to change the password.
- `invitation.used` — invitation used.

For each event the log keeps the user where one exists, the date and time, the truncated IP address, the user agent (up to 1000 characters) and a technical detail field with the sign-in method or the reason class. **No password, no invitation token and no secret is ever written to the log.**

### Measure on the IP address

The address is truncated at the time of recording; it is not stored in full and reduced later:

- **IPv4**: the first three blocks are kept, for example `203.0.113.0` (that is, /24).
- **IPv6**: the /48 prefix is kept.

Truncation is a reduction, not anonymisation. An unsalted hash of the address would be reversible by guessing across the IPv4 space and would not make the address unidentifiable: that is why the project declares truncation and does not use a hash.

### Retention and deletion

- **90 days** is the declared retention period for the log (default `RETENTION_AUTH_EVENTS_DAYS`), with a **30-day floor** at the trigger DB level that cannot be bypassed; it is fixed at the schema level.
- Pruning is manual and on-demand: `retention-cleanup` removes events older than the threshold, interrupted when an open investigation protects the event. Without `--apply` the procedure is only a preview.
- Events are **not deleted automatically**: they remain for the declared window; after it, the job removes them, but this is manual and not automatic in the repository — no scheduler.

### Legal basis

The declared purpose is service security and measuring use of the demo. The legal characterisation — for example the controller's legitimate interest — must be confirmed by the installation's controller in its own privacy assessment: the software does not assign legal bases automatically and this page is not legal advice.

### Where the data is and how to read it

The log is the `auth_events` table in the application database (SQLite or PostgreSQL). The aggregate report is produced from the command line, read-only:

```bash
npm run stats -- --from 2026-11-01 --to 2026-11-30
```

The report contains the total number of successful accesses, distinct users, accesses per day, the last access per user and the number of failures.

### Technical references

- Migration `052_auth_activity` for SQLite and PostgreSQL: the `sessions.expiry_logged_at` column and the index on login events in `auth_events`.
- `server/auth-events.mjs`: event recording and IP truncation.
- `server/stats.mjs`: read-only aggregate report.
- Commit `5b2727d` (PR #49), which introduced the log.
- Work cards: this inventory entry, and the access log with its CLI report.

How a person signs in to the demo is described in [Sign in and account](../../guida/accesso/).

### Status and date

Review updated 2026-12-14. The technical statements on this page are checked by the repository test `tests/docs-privacy-claims.test.mjs`, not pinned to a commit, which goes stale with every code change. Later inventory entries are added with the same structure: purpose, data, legal basis, retention, measures and verifiable references.
