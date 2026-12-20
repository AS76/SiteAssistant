---
title: Record of processing activities
description: The processing activities the SiteAssistant project documents for its demo installation, with purposes, data, retention and measures. Includes the demo access log.
---

> **Scope.** This page lists the processing activities that the SiteAssistant project documents for its own demonstration installation. It is **not** the record of processing activities of the organisation that installs the software: that record is drawn up by the controller, who decides the purposes, the legal basis and the retention of its own data. See [Privacy and responsibilities](../privacy-responsabilita/) and the [deployment checklist](../privacy-checklist/).

## Documented activities

| Activity | Purpose | Personal data | Legal basis | Retention | Main measures | Source |
| --- | --- | --- | --- | --- | --- | --- |
| Accounts and invitations | Create and activate accounts, authenticate people, assign language, sites, roles and permissions, and manage access lifecycle | Email, name, account identifier, password and invitation-token hashes, passkey credentials, language, account status, inviter, any site and role, delivery outcomes | `controller_to_confirm`: the controller documents it for its own deployment | An invitation link is valid for **72 hours**: this is not the row's retention period. Expired, unused and unrevoked invitations become eligible after 30 days (default) for manual cleanup. Accounts and access follow the controller's policy and `scripts/erasure-request.mjs` | Passwords and tokens stored as hashes; passkeys; roles and restrictions; invitation and session revocation | **T1** |
| Authenticated sessions | Maintain, verify and revoke a session after password or passkey sign-in | Session-token hash, user, creation/expiry/revocation, last activity, method, truncated IP and user agent | `controller_to_confirm` | Absolute session limit of 7 days and idle expiry after 12 hours; expired or revoked rows become eligible after 30 days (default) for manual cleanup | Technical cookie limited to `/api`, HttpOnly, SameSite=Lax, Secure in production; random server token stored only as a hash | **T2** |
| Security, authentication and application logs | Know who signs in, when and with which failures; abuse prevention, diagnostics, reconstruction of operations and changes | User or actor identifier, date and time, truncated IP, user agent, outcome and reason class; action, entity and before/after values in `audit_events`, including HSE attachment access where recorded | For the demo access log, service security purpose declared by the demo installation's controller; the actual legal basis remains for the controller to confirm in its assessment | `auth_events`: 90-day default, 30-day floor in DB triggers, manual pruning excluding open investigations; `audit_events`: proposed 365-day default with any legal holds; no scheduler in the repository | IP truncated at ingest; no passwords or tokens in details; `auth_events` protected by append-only constraints with only the documented technical exceptions; audit separate from authentication events | **T3** |
| Operational content entered by evaluators | Evaluate the product and record tasks, diary entries, declared and verified progress, deviations, inspections, notes and other voluntary content in the demo configuration | Free text, names or references to executors and verifiers, identifiers of people declaring, verifying or changing records, assessments, percentages, dates and histories; possible personal data entered despite the instruction to use synthetic data | `controller_to_confirm` | No general automatic retention for all content; the controller defines periods and deletion. Pseudonymising an account does not delete work records or audit | Per-site/module roles; declaration kept separate from verification; histories and audit; prohibition on real data in the demo configuration | **T4** |
| Attachments and their copies | Link files to records, store them and make them available to authorised users; handle online and offline uploads | File content, filename, MIME type, size, content hash, linked site and entity, uploader, date and locations; possible personal or health data in files | `controller_to_confirm` | No general automatic lifecycle for object storage and backups; the controller defines and verifies retention and deletion. `scripts/erasure-request.mjs` covers only its documented scope | Metadata in DB and binaries in configured S3 storage; S3 credentials server-side only; role-based access; local copies of offline uploads included in the assessment | **T5** |
| Service communications | Send invitations, activation and password recovery and record transport outcome; not marketing | Recipient address, language, message content and single-use link, token/grant hash, attempts, delivery status and error, mail-service acceptance identifier and phase | `controller_to_confirm` | Invitation links 72 hours and reset links 30 minutes; rows retained under their respective rules. Retention for mailboxes, SMTP/relay servers and supplier logs must be defined with the controller | No passwords by email; tokens/grants stored as hashes in DB; bounded error details; SMTP acceptance distinguished from delivery; no marketing generated by these functions | **T6** |

Recipient categories depend on the row: authorised deployment users, administrators, database operator, S3 storage, SMTP/relay service, AI or address-search providers only when enabled, and recipients of exports or communications chosen by the controller. The controller completes its own record with actual suppliers, contractual roles, locations, transfers and legal bases: `controller_to_confirm` is a documentation reminder, not a legal basis or legal assessment by the project.

### Technical sources for the table

All code sources in the table and later technical statements were rechecked in the checkout on **2026-12-20**. These references identify technical behaviour; they do not approve the controller's purposes, legal bases or retention.

| Entry | Verified source |
| --- | --- |
| T1 | `server/data-map.mjs:1010–1026` (`invitations`) and `2240–2255` (`users`), `server/token-links.mjs:4`, `server/invitations.mjs:15,117–125,242–254`, `server/auth.mjs:142–156`, `server/retention.mjs:5–14,34–44`, `scripts/erasure-request.mjs`. |
| T2 | `server/auth.mjs:9–11,17,378–408,411–438` (TTL, hashes, metadata and cookie) and `server/data-map.mjs:1849–1864` (`sessions`); cleanup in `server/retention.mjs:5–14,34–44`. |
| T3 | `server/auth-events.mjs:4–39`, `server/data-map.mjs:137–188` (`audit_events`, `auth_events`), SQLite/PostgreSQL migrations `110_auth_events_retention`, `111_auth_events_user_fk` and `112_auth_events_prune_pending`, `server/retention.mjs:5–27`, `scripts/retention-cleanup.mjs` and `scripts/retention-auth-events.mjs`. |
| T4 | `server/data-map.mjs:551–610` (`deviations`, `diary` and versions), `1215–1264` (progress declarations and events), `2145–2161` (`tasks`) and the application entries in the same map; pseudonymisation and work-record retention in `scripts/erasure-request.mjs`. |
| T5 | `server/data-map.mjs:102–134` (`attachment_locations`, `attachments`), `server/s3.mjs`, `app/storage-manifest.mjs` (offline copies and attachments), `scripts/erasure-request.mjs`. |
| T6 | `server/auth-mail.mjs:25–39,51–86`, `server/invitations.mjs:117–125,133–181`, `server/token-links.mjs:4`, `server/data-map.mjs:1010–1026,1108–1126` (invitations and reset grants) and `server/retention.mjs:5–14`. |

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

### Meaning of the append-only constraint

The constraint prevents ordinary edits and deletion, but does not state that rows are kept forever. Migrations `110_auth_events_retention`, `111_auth_events_user_fk` and `112_auth_events_prune_pending`, in both dialects, define the only reviewed exceptions:

- the `ON DELETE SET NULL` foreign key can set `user_id` to `NULL` when the account is deleted, leaving event, outcome, IP, user agent, detail and timestamp unchanged;
- the retention procedure can delete rows beyond the cutoff (90-day default, 30-day floor), excluding events held by an open investigation;
- the `account.erasure_objects_pending` event, needed to resume failed object deletion, is not eligible for pruning at any age.

Sources and verification date are those for entry **T3**, including `scripts/retention-cleanup.mjs` and `scripts/retention-auth-events.mjs`, **2026-12-20**.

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

Review updated 2026-12-20. Technical statements refer to the code sources above and the existing checks in `tests/docs-privacy-claims.test.mjs`, not a commit reference that goes stale with every code change. Documenting the known technical categories does not certify that the controller's legal record is complete: actual recipients, legal bases, transfers and periods not fixed by code require its assessment.
