# Architecture — SiteAssistant (current state)

Status: **full application implemented and running** (101 migrations covering 001–108; numbers 039, 041–044, 046 and 092 are reserved and absent in both dialects). Actual stack verified; no framework, no ORM. Document aligned with the code on 2026-12-08; the increment list further down stops at 047 and is not exhaustive — for later increments the migration files and the user manual are the reference.

## What it is

Webapp for the site manager: connects planning, work performed, verification and the site diary, usable from a phone in the field. Not an ERP: the layer between the plan (SAP/P6/Excel) and the site's daily reality.

**Current scope:** site-manager core (WBS, attendance, progress, deviations, time bookings, cost impacts), plus compliance (tools, certifications, HSE), procurement and materials logistics, versioned diary, granular per-module access, local auth with passkeys, S3 attachments and an optional server-side AI assistant per site (increment 47).

## Actual stack

| Layer | Actual technology | Notes |
| --- | --- | --- |
| Frontend | Static SPA in `app/` (native HTML/CSS/JS, no framework) | views: Overview, Sites, Tasks (board/list), Project structure (tree), Diary; IT/EN |
| Backend | **Node.js 24 + `node:http`** (no framework) | `server/http.mjs`, `repository.mjs`, domain modules |
| Data access | **Plain `pg`** + `Storage` abstraction (SQLite/pg drivers, PGlite in tests, no ORM) | explicit SQL queries, versioned migration pairs, including 050 for invitations on this branch |
| Database | **PostgreSQL (Neon, `eu-central-1`)** in production; **SQLite** in development/tests | same contract via `Storage` |
| Identity | **Local**: email+password (`scrypt`), `HttpOnly` cookie sessions, **WebAuthn passkeys** (035), site roles (owner/editor/verifier/viewer), **per-module access per member** (023), self-service signup with approval | no OIDC provider for now |
| Files | **S3-compatible** object storage, configured through `S3_*` (no filesystem adapter) | hand-rolled SigV4 client (`node:crypto`), SHA-256 readback |
| Checks | Domain + integration tests (SQLite/PGlite and real pg), schema checks, browser regression | `npm test`, `npm run test:pg`, `npm run test:schema`, `npm run test:browser:c03` |

**Runtime dependencies: `pg` and `@simplewebauthn/server` only.** The backend deliberately has no framework/ORM.

## Flow

```mermaid
flowchart LR
    U[Browser: web interface] -->|HTTPS| A[API: node:http + pg]
    U -->|Login| A
    U -->|app shell + read cache| SW[Service Worker]
    U -->|write queue| IDB[(IndexedDB: queue + offline mirror)]
    IDB -->|Background Sync (network up)| A
    A --> P[(PostgreSQL / Neon)]
    A --> O[Object storage, S3-compatible]
```

The backend checks identity, site, role and module before every operation; DB and S3 credentials stay only on the server. The binding decision is made in the backend.

**Offline-first (increment 15, spec ready):** without a network the browser loads the app from the Service Worker cache, reads previously opened data and queues writes (tasks, diary, photos) in IndexedDB; when connectivity returns Background Sync replays the queue with idempotency (`Idempotency-Key`) and last-write-wins; transitions remain server-side. Replay verifies the current account with a fresh `api.me()` before each run and refuses when the scope, base URL or user changed, so a cached identity can never authorize queued work.

**Browser storage inventory (H3.8 part A):** every cookie, `localStorage`/`sessionStorage` key or prefix, IndexedDB database and object store, and cache-name prefix the PWA writes is declared once in `app/storage-manifest.mjs`, with purpose, scope, lifetime, data class, personal-data and credential flags. The cookie policy page (`/cookie-policy`) renders its cookie and local-storage rows from that module in both languages, and the coverage test fails when a literal storage key appears in `app/` without a declaration. The queued attachment Blob in `pending_ops` is declared with the same 15 MiB cap that the upload guard and `MAX_ATTACHMENT_BYTES` enforce.

**Bounded quarantine lease (H2.1 T8b):** quarantined offline state (queue, mirror, mappings, quarantine marker recorded as a `quarantine:<scope>` row in the mirror store) is retained for at most 30 days (`QUARANTINE_LEASE_MS`, injectable for tests). The device-lock and login screens show the remaining time and an explicit per-scope discard command for every quarantined scope with a marker, even when no device lock is persisted (for example after a fresh 401 or an online logout whose server revocation cleared the lock); explicit discard revalidates the active pointer and marker inside one readwrite transaction before deleting anything. When the lease expires, the next opening of the offline store evicts that scope only, including its scoped API data cache, and never another site's or user's data. Expiry runs only when the app opens the offline store on the device — it is not a server action and not a remote wipe. Legacy quarantined scopes without a marker are migrated conservatively: the lease prefers the newest valid stored operation time and falls back to the bounded migration date `LEGACY_LEASE_MIGRATION_EPOCH`; if that computed expiry has already elapsed at the first upgrade/maintenance run, that first open grants one final lease window and never evicts in the migration pass. Normal expiry applies after that marker is written.

## Site membership, module grants and role assignments

Live authorization and the historical layers are kept apart on purpose.

- **Module presets and the D5 default.** New product sites store `module_preset = 'minimal'` explicitly (`DEFAULT_MODULE_PRESET` in `server/module-access.mjs`), passed by `createSiteForUser` and the HTTP `POST /api/sites` entrypoint; the low-level `createSite()` keeps `standard` as its compatibility default for legacy internal and test fixtures and never reads the preset from the request body. For non-owner members without explicit rows, only `overview`, `sites`, `tasks` and `diary` are allowed; `standard` (every module except the strict `logistics`, `workforce_names`, `workforce_presence`, `documents` and `quality`) and `full` (all modules) remain selectable. Migration 113 (SQLite and PostgreSQL) backfills existing NULL presets to `standard` non-retroactively and changes no explicit preset or `member_module_access` row. `overview` and `sites` stay always allowed, and owners keep all modules.
- **Removing a live membership clears the explicit module grants.** `POST /api/sites/{id}/members` with `role: null` deletes, in the same transaction, the member's `member_module_access` rows for that site and the `site_members` row (the `site_member_workforce_links` foreign key cascades). Re-adding the same account starts again from the site preset: an old override is never revived. Owner-only permission, the site lock, validation and the self-removal guard are unchanged.
- **The member/module matrix is owner-only.** `GET /api/member-access?site_id=` lists every member with `email`, `name`, `role` and the effective modules, so it requires the `owner` role: an ordinary member receives `403 FORBIDDEN`. Writing a decision (`PUT /api/member-access`) was already owner-only. What a member needs to hide the modules that member may not use travels with the session instead: `GET /api/auth/me` returns `modules`, the requester's own effective decisions per site and nothing about other members.
- **Role assignments are a shadow/historical layer.** Rows in `site_role_assignments` are recorded, corrected and revoked for comparison, and they do not grant live access by themselves: membership plus module grant decide, and the shadow comparison only records divergence. A removal or a role change never rewrites an assignment.
- **One global serialization boundary for authority mutations.** Every authority-class write — account lifecycle (deactivation, restriction, unrestriction, reactivation, deletion, demo disable), permissions, invitation creation/activation/revocation/reissue, site creation and settings, memberships, roles, module access and permission overrides — runs its transaction through `withAuthMutation` (`server/auth-mutation-lock.mjs`). On PostgreSQL the first statement of the transaction takes a transaction-scoped exclusive advisory lock (`pg_advisory_xact_lock` with a fixed int4 namespace and `hashtext(current_schema())` as the key, so one boundary serializes each schema/installation without cross-schema contention), released automatically on commit and rollback, so two authority mutations can never interleave; on SQLite the single serialized connection already serializes every write and the helper falls back to a plain transaction. The per-user, per-site and per-invitation row locks remain as defense in depth. External mail delivery stays outside the boundary and outside the data transactions. The signup decision stays outside the class on purpose: its approve path grants only demo-sandbox membership to a brand-new account, its single-winner conditional update already elects one outcome, and its transaction must send mail inside itself — routing it through the global boundary would serialize every authority mutation behind the mail transport.

## Invitations and first sign-in

Migration 050 adds `invitations` and `user_permissions` on SQLite and PostgreSQL. The migration starts with zero grants. A partial unique index permits one active grant per user and permission. Site membership continues to live in `site_members`. Invitation management routes check `invitations.manage` on each request. Site assignments require ownership at issuance and current ownership, an enabled account and the invitation permission at acceptance. Acceptance creates the user, any authorized membership, the session and the audit event in one transaction. The PWA shows an explicit no-site state in the profile language when the account has no memberships.

Invitation authority is rechecked live at activation and reissue. Every invitation, including an explicitly account-only invitation (`site_id IS NULL`), requires the original issuer to still be an enabled, unrestricted, non-demo account with active `invitations.manage`; a site-bound invitation additionally requires the original issuer's current active owner membership on that exact site, and the account plus intended membership are granted together or not at all. `reissueInvitation` rechecks the original creator and exact site before rotating the token or sending mail. `revokeInvitation` with an authenticated actor requires active `invitations.manage` and, for a site-bound invitation, current active owner membership on that site; the trusted server CLI revoke (`actor === null`) and the CLI-only same-token `retry` path remain explicit operator actions and do not accept a fabricated actor, while CLI reissue still enforces the original issuer checks. Stale authority at activation aborts the transaction with the generic unavailable response and leaves no account, membership, session, acknowledgement or audit success behind.

Server operators use `npm run admin -- grant invitations.manage <email>` or `npm run admin -- revoke invitations.manage <email>`. Repeating a command reports the resulting state and audits whether it changed. CLI audit records use `source: "cli"` and a null actor. A null `granted_by` denotes the trusted server operator. The same CLI adds `deactivate <email> [reason]` and `reactivate <email> [reason]` for non-demo accounts: deactivation sets `users.disabled_at` and revokes sessions, resets, passkeys, permission and module grants, memberships and the target's pending invitations in one transaction; it refuses to leave a site without an enabled owner (`LAST_OWNER`, with the site codes, no automatic transfer) and refuses demo accounts (`DEMO_ACCOUNT`). Reactivation clears `disabled_at` only. Repeating either command on an account already in the requested state reports `changed:false` and writes nothing; every committed transition writes one `account.deactivate` or `account.reactivate` event, and an unknown email writes one failure event with code `USER_NOT_FOUND`. The same CLI adds `restrict <email> <reason>` and `unrestrict <email> <reason>`: migration 119 adds nullable `users.restricted_at` and `users.restriction_reason` and rebuilds `accessible_site_members` to require `u.disabled_at IS NULL AND u.restricted_at IS NULL`. Restriction validates a non-empty sanitized reason (`REASON_REQUIRED`), sets the marker and reason, revokes every active session and deletes pending password resets in one transaction under `withAuthMutation`, preserving the password hash, passkeys, memberships, grants, business rows and attachments. Restricted accounts are excluded from active-account and authority checks (password/passkey login, session authentication, password reset/change, invitations, site and module authority, and enabled-owner guards); the last-owner guard counts only enabled, unrestricted owners and refuses to restrict the last one (`LAST_OWNER` with the site codes, no automatic transfer). Demo accounts are refused (`DEMO_ACCOUNT`), repeated commands are idempotent (`changed:false`, no event) and each committed transition writes one `account.restrict` (bounded detail `source`, `reason`, `changed`, `sessions_revoked`, `password_resets_removed`) or `account.unrestrict` (`source`, `reason`, `changed`) event. Unrestriction clears the two columns only and recreates no session, reset link or grant. Restriction covers user accounts only, not registry people, employees/workers or contacts without an account, and is not erasure or a remote wipe. The erasure side is `scripts/erasure-request.mjs`: default mode `erase` deletes the account and, with `--force-with-work`, its work rows and attachments as before; `--mode tombstone` pseudonymises the account in place (`erased-<uuid>@erased.invalid`, the fixed name marker `Erased account` because `users.name` is NOT NULL in the current schema, a neutralised password, `disabled_at` set) and removes every access-only row in one transaction under the auth-mutation boundary, while business rows, attachments, S3 objects, backups and the UUID attribution in `audit_events.actor` stay untouched; it refuses the last enabled owner (`LAST_OWNER` with the site codes) and demo accounts (`DEMO_ACCOUNT`), records exactly one `account.pseudonymised` event with bounded counts, and a repeated run reports `changed:false` without a duplicate event. Migration 085 adds the `acceptance_*` receipt columns on both dialects and backfills them from the legacy outcome of existing rows; it changes no historical value.

Read-only data-subject reports (H3-4b) use `scripts/subject-report.mjs` over the reusable `server/subject-report.mjs`. The operator selects a user by email or id, a registry person by id (`--person`) or an employee by number (`--employee-no`, optionally site-scoped with `--site`; an unscoped number matching several sites is refused with an opaque 409 `AMBIGUOUS` naming no candidate). The command opens the configured database without migrations or writes and returns per-table counts only: direct foreign-key references — for the user root every single-column reference to `users` plus recipient rows matched on the account email, the `audit_events.actor` plain-text match and auth-event totals, for a person the declared composite `(site_id, person_id)` children, for an employee the direct children plus the documented workforce attribution columns (`site_member_workforce_links`, `workforce_*_links`, `workforce_source_versions`, which deliberately carry no employee foreign key) — one level deep, bounded and cycle-safe, with the data-map class, purpose and right-category hints (`export`, `rectify`, `erase`, `restriction`), attachment counts without locators, and linked account counts. No text search is ever performed, no email, name, file name, hash, token or free text is printed, and the fixed note disclaims legal advice and identity verification.

The API commits the invitation before attempting mail. A second transaction claims delivery and increments the attempt counter. The mail transport runs outside these transactions. The transport accepting the message — SMTP 250 after DATA, or the relay's documented 202 — records an acceptance receipt: `acceptance_state` (`accepted`, `rejected` or `unknown`), `acceptance_phase` (`pre_acceptance` or `acceptance`), `acceptance_message_id` and `acceptance_at`. The legacy `delivery_status` keeps its previous values for existing consumers and its `sent` value means the transport accepted the message, not that it was delivered. A transient failure before acceptance records `failed` with `MAIL_UNAVAILABLE` and stays retryable; a definitive refusal records `failed` with `MAIL_REJECTED`; an acceptance that cannot be verified records `unknown` with `MAIL_OUTCOME_UNKNOWN` while `delivery_status` stays `pending`. No verified-delivery flow exists, so `delivered_at` is no longer written and stays null for new invitations: an asynchronous bounce needs a separate ingestion and evidence flow and is never classified here. Commands under `npm run invitations --` are `list`, `retry <id|email>`, `reissue <id|email>` and `revoke <id|email>`. Mail commands use the configured mail service and HTTPS `PUBLIC_URL`.

`PUBLIC_URL` is a required HTTPS origin for every outbound link. There is no legacy default host: when it is absent, `createServer` still starts and login, sessions and the read-only API keep working, but invitations, access requests, password reset and mail links are disabled and fail closed. Those entry points answer 503 `PUBLIC_URL_MISSING` before writing any row or sending any mail, no `Access-Control-Allow-Origin` header is emitted for any origin, and the activation form rejects its POST with 403. An invalid value — non-HTTPS, or carrying a path, query or fragment — stops the server at construction. CORS is granted to exactly one origin: the configured `PUBLIC_URL`, and the historical frontend host is allowed only when it is that configured origin.

Onboarding additionally requires an approved privacy notice. `POST /api/auth/request`, `POST /api/admin/invitations`, `npm run invitations -- retry|reissue`, `GET /attiva` and `POST /api/auth/activate` call `onboardingNotice()` and proceed only when it returns `approved: true`: the configured notice is complete, its state is exactly `approved`, it carries a non-empty version, and `PRIVACY_NOTICE_URL` parses as an `https:` URL. Otherwise they answer 503 `PRIVACY_NOTICE_UNAVAILABLE` before reading the request body or the invitation token, before writing a row and before sending mail. The activation page renders the IT/EN explanation with no password form, and a blocked activation neither consumes the invitation nor creates a user or session. `pending-legal-review` keeps the notice page publishable but is not approval, so it does not open onboarding. Login, password recovery and password reset are not gated on the notice and stay available for existing accounts. This is a technical precondition, not a legal approval: the controller remains responsible for the notice text and for recording the approval. The notice renderer branches on `notice.scope` (`server/privacy.mjs`, `noticeScope()`): `demo` keeps the public-demo narrative, `instance` renders generic installation text with no synthetic-data claim and no dated demo state, an absent scope defaults to `instance`, and an unknown or non-string value fails validation closed (`example`, not publishable). The optional activation acknowledgement records `notice_url`, `notice_version` (the approved version the page displayed) and `source`, and only when a notice is published.

Cookie-authenticated authentication writes are origin-bound. `POST /api/auth/login`, `POST /api/auth/logout`, `POST /api/auth/password` and `POST /api/auth/reauthenticate` are checked before the body is read: a `Sec-Fetch-Site` header other than `same-origin`, or an `Origin` header that does not equal the configured `PUBLIC_URL`, is answered with 403 `FORBIDDEN` and no session, password or cookie change. Requests that send neither header — API scripts, server-to-server clients and the test fixtures — keep working, and an installation without `PUBLIC_URL` approves no browser origin at all. Read-only routes, the other APIs and the activation form keep their own existing checks.

Changing the password from a signed-in session rotates that session's bearer. `POST /api/auth/password` verifies the current password inside the same write transaction that updates `password_hash`, replaces the `token_hash` of the session that made the request, marks that session reauthenticated at the change instant, revokes every other session of the account and deletes its password-reset grants. The response sets the new bearer in the usual `HttpOnly` cookie: the cookie sent with the change stops matching a session immediately, a browser stores the replacement without any further step, and other devices are signed out. A password change is itself fresh proof of the account holder, so the rotated session carries the new `reauthenticated_at`. A failed attempt — wrong current password, a new password outside 12–1024 characters or equal to the current one, or a revoked or expired session — rotates no bearer, revokes no session and consumes no reset grant.

Reauthentication rotates the bearer as well as recording the instant. `POST /api/auth/reauthenticate` verifies the account password, then updates the session that made the request — same session id, same creation instant and same expiry — with `reauthenticated_at` and a new `token_hash`, and returns only `{ reauthenticated_at }`. The bearer is generated by the route, stored there in the usual `HttpOnly` cookie and never returned by the password-handling function. The cookie used for the confirmation stops matching a session immediately, while a browser adopts the replacement without any further step. A wrong password, a revoked session, an expired session or a disabled account rotates nothing and sets no cookie. The step-up confirmation is fresh proof of the account holder, and it belongs to the same T5 scope as the password rotation: idle timeout, the user-facing device list and passkey-based account recovery remain separate and are not implemented.

Passkey enrollment and credential deletion require fresh proof of the account holder: an ordinary session is not enough, because a stolen cookie would otherwise be able to add an authenticator or remove an existing one. Both actions read the session row (`revoked_at IS NULL`, `expires_at > now`) and require `reauthenticated_at` within a five-minute window — a policy value, not a legal claim — set by `POST /api/auth/reauthenticate`; without it they answer 403 `REAUTHENTICATION_REQUIRED`, and registration re-checks the window inside the write transaction. Renaming a credential and reading the list still work with a plain session, and normal passkey login is unchanged. A registration challenge is bound to the session that requested it: its hash is stored as `session:<session-id>:<sha256-hex>`, so the same account in another session cannot consume it. That prefix is a temporary transport inside the existing column and needs no migration; the raw challenge is never stored or logged.

`AUTH_BYPASS_USER` requires the explicit opt-in `ALLOW_AUTH_BYPASS=1`. Without it the server refuses to start when the variable names a user; with it the bypass still cannot run in production, demo or staging, which are refused regardless of the opt-in. An empty or absent variable needs no opt-in and changes nothing.

Each retry replaces the hash on the same failed invitation and preserves the expiry. A pending invitation may have been interrupted before sending or after the transport accepted it; `acceptance_state` distinguishes `pending`, `accepted`, `rejected` and `unknown`. Use `reissue` to atomically revoke the outstanding invitation and replace it with a new link and expiry, including when acceptance is `unknown`: that message is not resent automatically because it may already have been accepted. This manual recovery leaves at most one valid link even if an earlier email arrives. Configure any reverse proxy and request tracing to omit query strings or redact the token on `/attiva`, and omit activation request bodies. Activation pages set no-store and no-referrer headers.

## Authentication activity

The append-only `auth_events` table records `login.success`, `login.failure`, `logout`, `session.expired`, `activation.used`, `invitation.sent` and `invitation.used`, plus the account lifecycle transitions `account.deactivate`, `account.reactivate` and `account.pseudonymised` (CLI only). Password and passkey failures carry a reason class. An unidentified account has a null `user_id`. Rate-limited password attempts can reuse an account ID from a recent failure without querying the account. For invitation delivery the user is the sending administrator, when applicable. Sending from the server CLI has no HTTP metadata or authenticated actor. `invitation_accepted` is recorded when the mail transport accepts the message; `invitation_delivery_failed` and `invitation_delivery_unknown` record the negative and uncertain outcomes. Acceptance is not final delivery: a later bounce is a separate flow and is not recorded as an accepted or delivered invitation.

The server stores only the IPv4 `/24` network address or the IPv6 `/48` prefix in new authentication events and sessions. Each event stores a UTC timestamp and the User-Agent when available. Migration 052 adds the report index and the marker that lets the server record one expiry event when an expired session is presented. It leaves historical data intact. Authentication activity has a documented retention period of **90 days**. Migration 109 replaces the unconditional append-only DELETE refusal with an age window: rows older than the cutoff and not held by an open investigation can be pruned, while recent rows, held rows, UPDATE and TRUNCATE remain impossible. `node scripts/retention-cleanup.mjs` runs every step in dry-run by default and applies only with `--apply --confirm`; operations invokes it from the existing schedule, and the repository adds no scheduler of its own.

## Implemented modules (core)

| Module | App table | Migration | Status |
| --- | --- | --- | --- |
| Sites | `sites` | 001 | ✅ UI |
| Tasks (state machine) | `tasks`, `task_events` | 001, 004 | ✅ UI (board/list) |
| Diary (operational day) | `diary` | 001, 002 | ✅ UI |
| Authentication | `users`, `sessions`, `site_members` | 005 | ✅ UI (login) |
| Self-service signup | `signup_requests` | 006 | ✅ API |
| Attachments | `attachments` | 007 | ✅ API |
| WBS | `project_structure` | 008 | ✅ UI (tree) |
| Attendance | `employees`, `work_days` | 009 | ✅ API |
| Progress | `site_progress_items` | 010 | ✅ UI (bars, weighted steps, planned hours) |
| Deviations | `deviations`, `deviation_links` | 011 | ✅ UI (board, detail, reconciliation) |
| Time bookings | `time_bookings` | 012 | ✅ UI (source and app hours, variance) |
| Cost impacts | `cost_impacts`, `cost_impact_deviations` | 013 | ✅ UI |

**Beyond the core (later increments):** tools (018), certifications (019), dashboard layouts (022), **granular per-module access per member (023)** — `logistics`, `workforce_names` and `workforce_presence` are *strict* modules, visible only when explicitly granted — HSE events/assets/inspections (024–031), audit trail (025–026), procurement and logistics: purchase orders, packages, shipments (032–034), WebAuthn passkeys (035), operational WBS (036–037), identity evidence (038), site time zone (040), **versioned diary (045)**, and the **optional server-side AI assistant per site** (increment 47, migration 047): read-only proxy to the model, site-scoped, key never reaches the browser.

**Current UI:** Overview (widgets configurable per user), Sites, Tasks (board, list, lightweight view), Project structure (WBS), Diary, Progress, Deviations (with reconciliation panel), Time bookings, Cost impacts, Equipment, Fitness for work, HSE, Printable report. The frontend also exposes the manual link and works offline for tasks and diary, with a write queue synchronized when the network returns.

## Operational-day rule

`operational_date` with a configurable cutoff (default 06:00, `Europe/Rome` time zone): operational day D runs from 06:00 on D to 05:59 on D+1; the night shift belongs to the day on which it started. Pure `operationalDate` function (Node `Intl`) + DST tests.

## Ingest

The importer accepts six families of planning exports — employees, attendance, work schedule,
progress items, deviations, daily log — mapped into `source_snapshot` and promoted to `app`
**idempotently** through explicit bindings (`wbs_import_sources`, `hr_import_sources`, …).

Identity: `source_uuid ↔ internal_id` via `ingest.entity_keys`; immutable imported rows; internal
annotations tied to persistent identity; reporting on the latest complete bundle.

The repository and the demo run on **synthetic data only**. The public import contract is described
in `planning-import.md`; site-specific mapping profiles are runtime configuration and are not part
of the repository.

### Import payload retention

`npm run retention -- [--dry-run|--apply] [--from YYYY-MM-DD]` uses the configured database and the policy in [`config/import-retention.json`](../config/import-retention.json). Dry-run is the default. The reference is the current time or midnight UTC on the `--from` date. Both modes report `expired`, `deletable` and `excluded` by family and effective window. The command runs on demand against an existing database.

A payload expires when its age from `created_at` strictly exceeds its window in 24-hour days. The default is 90 days, with 30-day family overrides for `employees` and `work_days`. The effective window is the minimum of the default and any applicable family and site overrides. A valid exception protects a site or a specific family at that site until midnight UTC on its `until` date. Invalid policy files stop the command before it opens the database.

**Obtain Product Owner approval before using `--apply` on real data.** Apply clears `planning_import_runs.file_data` for expired payloads without an active exception in one transaction. Import receipts, hashes, metadata and identity bindings are preserved. There is no automated retention job. See the [import specification](planning-import.md#payload-retention--increment-31) for policy fields and report details.

## Hosting and deployment

- **Demo**: **Railway** (app + PostgreSQL in the same project), served on the provider's own hostname. DNS for the custom domain is not switched yet: it still points to the VPS.
- **Backend (historical production)**: systemd `siteassistant-api` on the VPS, behind Traefik on a `api.<domain>` host. Restart = migrations applied to Neon.
- **Database**: **Neon** (`eu-central-1`), TLS, for the VPS production; the Railway demo uses its own PostgreSQL; local PostgreSQL only for tests (`test:pg`).
- **Frontend**: nginx container, `<domain>` host with basic auth.
- **Files**: any S3-compatible store, reached through the same `S3_*` variables. The hosted demo uses a dedicated bucket in the provider's object storage, separate from the backup bucket, in a European region; the VPS deployment uses iDrive e2.
- **Manual**: `docs-site/` (Astro+Starlight) → GitHub Pages (`as76.github.io/SiteAssistant`), rebuilt and published by the docs workflow on every change to `main`; the content itself is edited by hand.
- **CI**: four workflows — `ci.yml` (jobs: SQLite/PGlite, real PostgreSQL, browser C03), `content-scan.yml`, `docs-freshness.yml` (weekly), `docs.yml`. All three `ci.yml` jobs must be green; the C03 fixture grants `workforce_names` explicitly to the roles that need named hours, and the viewer asserts the 403 denial.

Development/staging/production have separate databases, credentials and buckets. Only synthetic data in the public repo.

## Known limits

- **Verification of a task created with only a name.** A task without `executor_id`/`verifier_id`
  can be verified **only by an owner**: the typed name is not an identity, so it cannot
  authorize anyone. The interface allows members to be selected to avoid this case; for
  subcontractors without an account the name remains the only option, and verification goes through the owner.
- **Deviations reconciliation is read-only.** It compares the official dates
  (`closed_without_date`, `close_before_approval`); status changes keep an append-only
  history with provenance, they do not rewrite imported state.
- **No real ingest.** Import uses manually uploaded exports, not a connection to the
  planning system.

## Next steps

1. **Real ingest** (#5) and, afterwards, reporting views (#6) and area scope (#48).
2. **UX review** of mobile/desktop flows (#7) after the first weeks of use.
3. Logistics/procurement (#30): implemented (032–034); mobile UX review and real ingest remain open.
4. Corporate access: possible OIDC/SAML SSO, not a second OAuth provider (#1 closed).

Scope decisions remain documented in the vault (blueprint/kanban), not here.
