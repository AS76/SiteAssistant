# SiteAssistant

**Built on site. For people working on site.**

SiteAssistant is an open-source web application for people managing industrial installation and intralogistics sites. It brings tasks and independent verification, the daily site diary, project structure, progress, deviations, hours, safety records and reporting into one operational workspace.

It is **not an ERP or a replacement for project scheduling software**. It connects the plan to what actually happens on site.

![SiteAssistant desktop overview showing site indicators, deviations, progress and recorded hours](docs-site/public/images/2026-11/en/overview-desktop.png)

**[English user manual](https://as76.github.io/SiteAssistant/en/)** · **[Manuale italiano](https://as76.github.io/SiteAssistant/)** · **[Report an issue](https://github.com/AS76/SiteAssistant/issues)**

## Why SiteAssistant exists

On industrial sites, information is often scattered: schedules in one system, contractor hours in spreadsheets, deviations in email, and evidence across different files and applications. The person coordinating the site must reconstruct what was planned, what actually happened, who was responsible, and what has been verified.

SiteAssistant comes from direct experience managing industrial automation and intralogistics sites. Its purpose is to make daily work **easier to coordinate, verify and reconstruct**, without pretending to replace engineering, purchasing, accounting or enterprise planning systems.

## Who it is for

- **Site Managers and Installation Managers:** coordinate contractors, priorities and site execution.
- **Supervisors and Team Leaders:** follow work, capture updates and identify blockers.
- **Verifiers and commissioning personnel:** check completed activities and preserve traceability.
- **Project and Operations Managers:** review progress, delays and exceptions.
- **Site administrators and authorised contractors:** work within the roles and modules assigned to them.

The primary focus is industrial automation and intralogistics, although some workflows may apply to other installation environments.

## Hosted evaluation status

The project neither promises nor operates a public evaluation environment by default. A hosted demo, where one is made available, is operated by whoever makes it available and accepts only synthetic data. SiteAssistant is not ready for production use. Do not submit real project information, confidential documents, personal or health records, contractual terms, or third-party credentials to an installation you do not control or operate.

## Privacy roles

- The person or organisation that installs and operates an instance is normally the **controller** for the data of that instance.
- The maintainer who only publishes the code is **not a controller, processor or DPO** for the data of independent installations.
- For any processing the project itself performs (repository, documentation site, community channels), the controller's identity and contact are not declared until verified.
- The technical, product and security contact is separate from the controller's privacy contact for an installation.
- Templates for the controller's privacy notice are in the repository, outside the published user manual, and must be completed and reviewed by the controller: [Italian template](https://github.com/AS76/SiteAssistant/blob/main/docs-site/templates/titolare-privacy.md) and [English template](https://github.com/AS76/SiteAssistant/blob/main/docs-site/templates/titolare-privacy.en.md). They contain `controller_to_confirm` cells and are not publishable as they are.

## What is inside

Features are subject to the selected site's roles, module permissions and deployment configuration.

### Operations

| Area | Current capabilities |
| --- | --- |
| **Sites and access** | Site-specific memberships and roles (`owner`, `editor`, `verifier`, `viewer`); per-member module access; new sites default to the minimal module preset (`overview`, `sites`, `tasks`, `diary`), with `standard` and `full` selectable |
| **Tasks and verification** | Executor and verifier kept separate; ordinary or corrective tasks; status transitions, notes and history |
| **Light tasks** | Simplified ordinary-task view with close/reopen actions |
| **Site diary** | Daily plan, actual work, impediments and next steps by operational day and shift |
| **Evidence** | Images and PDFs attached to supported tasks, diary entries, deviations and HSE events |
| **Views** | Personal or shared saved filters, sorting and visible columns |

### Planning and progress

| Area | Current capabilities |
| --- | --- |
| **WBS** | Hierarchical tree and flat table; operational edits with source provenance and reconciliation |
| **Site progress** | Weighted completion steps and recorded progress; planned hours at item or linked-WBS level |
| **Earned value** | EV, PV, AC, CPI and SPI expressed in hours |
| **Progress views** | Curves and indicators derived from recorded site data |

### Monitoring and control

| Area | Current capabilities |
| --- | --- |
| **Deviations** | Status, history, links and read-only checks for inconsistent source chronologies |
| **Time bookings** | Worked, source-booked and app-booked hours with signed variance |
| **Cost impacts** | Monitoring of cost effects and supported status/closure actions |
| **Reports** | Printable site summary with progress and deviations; CSV exports |
| **Import status** | Read-only summary of source bundles and quality issues, when the reporting service is configured |

### Safety, people and equipment

| Area | Current capabilities |
| --- | --- |
| **HSE** | Near misses, accidents, observations, severity, location, measures and number of people involved |
| **Fitness** | Training and certifications with expiry and computed status; the structured medical category is excluded from this release |
| **Tools** | Contractor equipment register with status and location |
| **Audit trail** | Change history and logical deletion for supported records |

The HSE register's structured fields are not designed to collect names or medical diagnoses. **Free text and attachments can still contain sensitive information if users provide it.** SiteAssistant does not replace statutory HSE procedures, formal certification systems or professional judgement.

### Procurement and administration

- **Procurement:** purchase orders, line items, packages, shipments and receipts; the module is optional and access-controlled.
- **Authentication:** email/password sessions, optional WebAuthn passkeys, access by personal invitation and password recovery.
- **Imports:** planning exports with preview, confirmation and per-site column mapping.
- **API:** paginated REST endpoints with authorisation and rate limits.
- **Data assistant:** read-only answers grounded in site records, with record citations.

Some operations are exposed **only through the API**; a module being present does not imply that every create, edit, delete or approval flow is available in the interface. The [product status page](https://as76.github.io/SiteAssistant/en/note/rilascio/) describes the current boundaries.

## Designed for work on site

SiteAssistant has an Italian/English responsive interface, an installable Progressive Web App (PWA), mobile bottom navigation, touch-oriented views and a **Today** screen highlighting operational priorities.

![SiteAssistant Today screen on a phone, with operational priorities and quick actions](docs-site/public/images/2026-11/en/today-mobile.png)

**Offline support is limited to tasks and the site diary:** changes can be queued and synchronised when the connection returns. Other core modules require a network connection. Switching UI language does **not** translate user-entered or imported site records.

**Offline quarantine lease (T8b).** Signing out (or a fresh 401) with unsynchronised queued operations quarantines them under their original user/site/base-URL scope on the device and locks it. The quarantine is bounded by a 30-day lease recorded in the offline store: during the lease the queue, its mirror copy, identifier mappings and, for queued attachments, the blob itself stay on the device; the lock and login screens show the remaining time and an explicit **discard** command for every quarantined scope with a marker, even when no device lock is stored, and discard revalidates the active pointer and marker before deleting exactly that scope. When the lease expires, the next opening of the offline store deletes that scope's queue, mappings, mirror state, quarantine marker and scoped API data cache (active pointer included only when it points to that exact scope). Expiry runs only when the app reopens the offline store on the device — it is never a server action and never wipes a disconnected device. Replay always verifies the current account with `api.me()` and never uses a cached identity, so prefetch/replay cannot overwrite the identity boundary. Legacy quarantined scopes without lease metadata are migrated conservatively: the lease prefers the newest valid stored operation time, falling back to the bounded migration date; if that computed expiry has already elapsed at the first upgrade/maintenance run, that first open grants one final lease window and never evicts in the migration pass. Normal expiry applies after that marker is written.

For actual workflows and screenshots, use the [English user manual](https://as76.github.io/SiteAssistant/en/) or [manuale italiano](https://as76.github.io/SiteAssistant/).

## Current status and limitations

**SiteAssistant is a working demo, not a production-ready product.** Its functional modules and automated tests do not by themselves establish suitability for contractual, safety-critical or regulated use.

Important limitations include:

- It complements existing ERP and planning systems; there are **no built-in ERP or Primavera P6 connectors**.
- Imported rows generally require re-import or reconciliation; they are not continuously synchronised with the source.
- Editing, deletion and member-management capabilities vary by module; some are **API-only**.
- Reports are printed through the browser; **server-generated PDFs are not available**.
- Offline support is **not** universal.
- Verification, HSE, fitness and compliance workflows must be assessed against the real organisation's procedures and legal responsibilities.
- A change in display currency changes the symbol and formatting, **not** the underlying amount or exchange rate.

For the complete list of what is available in the interface, available only through the API, or not yet implemented, consult **[Product status and known limitations](https://as76.github.io/SiteAssistant/en/note/rilascio/)**.

## Run it locally

### Requirements

- **Node.js 24** and npm
- SQLite is the default database; no external database is required for local development

### Quick start

```sh
git clone https://github.com/AS76/SiteAssistant.git
cd SiteAssistant
npm ci
npm run seed
npm run dev
```

Open **http://localhost:8787**. The basic seed creates **four fictional users and two sites** in non-production environments.

Local development account:

| Field | Value |
| --- | --- |
| Email | `owner@example.invalid` |
| Password | `Local-owner-5b!` |

These credentials belong to the **local seeded dataset only**, **not** to any other installation.

`npm run dev` serves the interface and API on the same origin. `npm start` starts the API alone, as used behind a production reverse proxy.

### Extended synthetic datasets

Northline provides two versioned reference sites for demos, user documentation and future IT/UK functional tests. The generator builds `NL-IT-01` (Italian) and `NL-UK-01` (English) from fictional data committed in the seed script. Each site has 44 diary entries, one attachment record per entry and nine memberships (three owners, one editor, one verifier and four viewers). Each attachment row declares synthetic bytes in the seed (one-page PDF diary entries and text placeholders for quality and issued documents); by default only the metadata row is persisted, and a storage object exists only after `--upload-attachments` writes it to S3.

`npm run demo:rebuild` provisions the complete synthetic demo in one audited command, from an empty database: FITT (five sites) and then Northline (two sites), followed by the canonical manifest.

```sh
APP_ENV=demo DEMO_REFERENCE_DAY=2026-12-08 npm run demo:rebuild -- --manifest demo-manifest.json
# check an existing database against the recorded manifest, without writing
APP_ENV=demo npm run demo:rebuild -- --verify demo-manifest.json
# retry the attachment upload on an existing marked demo, without rebuilding it
APP_ENV=demo DEMO_REFERENCE_DAY=2026-12-08 npm run demo:rebuild -- --upload-attachments-only
```

- **Precondition — empty.** `sites`, `users`, `demo_seed_records` and every other business, audit and authentication table must be empty, and no provisioning marker may exist. The command never adopts or registers existing rows: an occupied database is refused before anything is written, including the HSE catalogue and the migrations. A database from before migration 055 keeps a legacy 054 ledger and is refused for the same reason.
- **Environment.** The command requires `APP_ENV=demo` and refuses `NODE_ENV=production` before any write. `DEMO_REFERENCE_DAY` pins one day for both generators and for the manifest; without it each generator keeps its own fixed fallback day.
- **Target.** SQLite is the default: an explicit `--database <path>` must be a non-empty pathname, an empty `DATA_DIR` is ignored rather than opening a temporary database, and the fallback is `./data/app.db`. A missing file, or an existing file without any table, is created and migrated; a file that already holds tables is opened without migrations, so a refusal never follows a write, and it must already carry the schema. With `DB_DRIVER=pg` and `DATABASE_URL` the target is inspected, never prepared: it is opened with `migrate: false, initializeSchema: false`, a missing schema fails with "apply the migrations first" without a write, and the empty check runs before any catalogue seed or migration. The base seed (`npm run seed`) and any previous demo are never involved.
- **Order.** FITT first, then Northline, in a single transaction together with the provisioning marker on `demo_seed_environment` (migration 055).
- **Manifest.** `--manifest <path>` writes the canonical manifest atomically after the apply. It records the dialect, the seed checkout revision and the reference day; two independent rebuilds on the same dialect and revision produce the same aggregate digest. `--json` emits a machine report with the per-generator counts, the database totals and the manifest path.
- **Failure cleanup.** The marker and both applies run in one transaction. If it fails, an existing database stays unmarked and unchanged, and a SQLite file the command created is removed with its `-wal`/`-shm` sidecars. Steps after the commit never remove a complete database.
- **Attachments are metadata-only by default.** Both generators persist one attachment row per declared media item, with a deterministic filename, synthetic bytes (Northline diary entries are one-page PDFs accepted by the diary register; other attachments are text placeholders), size, `content_sha256` and a `synthetic/<dataset>/...` storage locator. `--upload-attachments` uploads both the Northline and the FITT bytes to the configured S3 storage through one shared materialiser. Without `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY` and `S3_SECRET_KEY` it fails with `STORAGE_NOT_CONFIGURED` before any object is written and keeps every committed row, so the demo metadata stays intact and a later run can retry. There is no disk fallback.
- **Retrying an upload does not rebuild.** `--upload-attachments-only` opens an existing marked demo in read-only mode, requires the provisioning marker, the reference day and the FITT attachment rows, validates the declared objects and uploads both datasets. It accepts `--database`/`DATA_DIR` for SQLite or `DB_DRIVER=pg` with `DATABASE_URL`; `DEMO_REFERENCE_DAY` must name the day used to provision the demo, because Northline locators and bytes depend on it. It cannot be combined with `--verify`, `--manifest` or `--upload-attachments`. A database without the marker, the reference day or FITT attachment rows is refused before any object is written.

FITT accounts are complete: the FITT apply provisions one deterministic synthetic owner for each of the five sites (`fitt-01@fitt.invalid` through `fitt-05@fitt.invalid`, named `Synthetic owner FITT-0N`, `password_algo` `scrypt`) with the `owner` role on its own site. The rebuild creates them from an empty database, without `server/seed.mjs` and without any pre-existing user, and a reapply never duplicates them. Set `DEMO_FITT_PASSWORD` before the first apply to give the owners a known password; when it is absent each apply draws an unprinted random password, and the manifest still matches because `password_hash` is excluded from it. FITT media (H4-4) are complete too: every media entry has one attachment row at `synthetic/fitt/<site>/<kind>/<name>`, owned by that site's synthetic owner. The body is a synthetic text placeholder that names the file and its prompt; it is not a photograph and contains no personal data. FITT attachments stay metadata-only until `--upload-attachments` writes those exact bytes. On PostgreSQL the command inspects an already migrated empty target and never creates its schema; migrations remain a preparation step. The `Demo rebuild (PostgreSQL reale)` CI job exercises the opt-in rebuild test against a dedicated PostgreSQL 16 database, so real-PostgreSQL rebuild evidence is recorded on every run of that job.

The individual commands remain available. Set `NORTHLINE_SEED_PASSWORD` before the first apply if fixture users need a known password; otherwise each new user receives an unprinted random password. `DEMO_FITT_PASSWORD` is the same switch for the five deterministic FITT owners, and it is optional for the same reason. All fixture email addresses use synthetic `.invalid` domains (`northline.invalid`, `fitt.invalid`, `example.invalid`).

```sh
APP_ENV=demo node server/seed-demo.mjs --mark-demo-database
node server/seed-northline.mjs
APP_ENV=demo node server/seed-northline.mjs --apply
# adopt the seed's own pre-existing rows after a restore, without touching them
APP_ENV=demo node server/seed-northline.mjs --register-existing
```

The command without flags previews counts without opening the database. The first apply on an empty fixture ledger records a deterministic `fgate-v1:<sha256>` fingerprint of the generation sources and explicit `DEMO_REFERENCE_DAY` in the existing provisioning marker. A subsequent apply is allowed only with that same fingerprint: it inserts missing fixtures and ledger registrations but never updates existing fixture rows, so user edits, declarations, attachments and operational links survive. An incompatible or legacy un-fingerprinted seeded database is refused before any write, with instructions to rebuild explicitly; the fingerprint never reads database content, git HEAD or the manifest seed version. `--register-existing` performs the ledger backfill alone, reports the number of existing rows adopted per table and is idempotent. All commands require `APP_ENV=demo` and the provisioning marker and are refused in production.

To change the recipe or anchor, use `npm run demo:rebuild` on an empty target. On a disposable populated demo, the alternative is an explicit `seed-demo.mjs --reset-apply` followed by `seed-northline.mjs --reset-apply`, both with the same environment and anchor; never rely on ordinary apply to upgrade in place. Reset/rebuild returns removed and reinserted fixture rows to their seeded values, including discarding edits to those fixture rows, while non-fixture rows survive and dependency safety rules still apply. The separate plain Northline reset deletes fixture sites and seed-owned rows, including fixture memberships and sessions; Northline accounts remain outside the ledger and visible as `global-untracked`. The FITT owners and evidence account follow the ledger exception described above. See [Fingerprint-gated apply and explicit rebuild](docs/demo-seed-reconciliation.md#fingerprint-gated-apply-and-explicit-rebuild) for the complete compatibility and preservation contract.

The same provisioning marker is required for the independent FITT fixtures (`APP_ENV=demo npm run seed:demo`) and their manual reset (`APP_ENV=demo npm run seed:demo:reset`). Migration 055 creates the marker table empty on every installation. Remove the marker from any demo database copy repurposed for another environment before using that copy. The canonical manifest is the evidence artifact of the rebuild — it is not a legal or retention claim, and `npm run demo:manifest` can still record or verify one against an already provisioned database.

**Runtime boundary.** A database that carries the `demo_seed_environment` marker holds synthetic demo data: the server refuses to start against it with `NODE_ENV=production`, and it is served only with `APP_ENV=demo`. Before exposing a demo, run `node scripts/demo-identity-hygiene.mjs --check`: the read-only audit reports sandbox sites with a non-synthetic member or without an active synthetic owner, prints site codes and violation categories only — never emails or user identifiers — and exits 0 only on a clean dataset.

FITT provisioning refuses the legacy 054 ledger if it already contains records. That version could claim pre-existing records and omitted some dependent keys. Use a newly provisioned demo database, or preserve the old one and reconcile ownership from a trusted backup before provisioning. Apply leaves pre-existing site shells intact. Reset preserves site shells, copied login memberships and fixture users referenced by other records. The five synthetic FITT owners and every person-created account are global users: the ledger records the owners under their deterministic ids so a reapply recognises them, but reset never deletes them — it removes only the evidence account, by its deterministic id. References from other records can block a reset, which then rolls back in full.

### Database and deployment

PostgreSQL is supported by setting `DB_DRIVER=pg` and `DATABASE_URL`. The frontend is intended to share an origin with the API.

Authentication bypass (`AUTH_BYPASS_USER`) is reserved for local development and requires the explicit opt-in `ALLOW_AUTH_BYPASS=1`: a configured user is refused at startup unless that flag is exactly `1`, and an absent, empty or whitespace value stays fail-closed, so requests require a valid session. Startup also rejects it in production, demo and staging regardless of the opt-in, whether the environment is declared through `NODE_ENV`, `APP_ENV`, `RAILWAY_ENVIRONMENT_NAME` or `RAILWAY_ENVIRONMENT`; that guard is not a substitute for leaving the variable unset, because a self-hosted instance with no environment marker and the opt-in in place can still enable the bypass. When active, every non-excluded API request authenticates as that user without a password or session. `/api/auth/me` always requires a valid session, and the health endpoint exposes only a boolean bypass indicator. It is not a security control and must never be enabled on an exposed instance. Keeping the bypass out of the public manual reduces discoverability; it does not reduce the risk.

`PUBLIC_URL` must be the HTTPS origin users actually visit, for example `https://example.com`; a non-HTTPS value, or one carrying a path, query or fragment, stops the server at startup. It is required for invitations, password reset and mail links, and there is no legacy fallback host. Without it those flows fail closed and answer 503 `PUBLIC_URL_MISSING` before writing a row or sending mail; the legacy access-request endpoints remain closed in code and answer 403 `ACCESS_REQUESTS_CLOSED` regardless of `PUBLIC_URL`. Browser authentication writes — login, logout, password change and reauthenticate — are also rejected with 403 `FORBIDDEN` unless their `Origin` matches `PUBLIC_URL`, and an installation without `PUBLIC_URL` approves no browser origin at all. Login, sessions and the read-only API keep working without it.

New reset and invitation links carry the bearer in the URL fragment, not the query. The CSP-hashed page script moves it into tab-scoped state and removes it from URL history before posting; invitation context uses a bounded same-origin JSON body. GET HTML contains no bearer and no invitation applicant data. Legacy query links work only for their original TTL, ending no later than the documented 2026-12-21T23:59:59Z compatibility sunset (30 minutes for resets, at most 72 hours for invitations). Keep redacting legacy query strings and activation bodies in proxy/tracing configuration. Fragments keep a bearer out of server/proxy request URLs; they do not make links bearer-free.

`POST /api/auth/forgot` commits the reset grant and `password_reset.requested` before building and sending the email in a background task; slow SMTP or relay acceptance never holds the uniform `202 accepted` response. Missing mail configuration is still a uniform preflight `503 MAIL_NOT_CONFIGURED`. A definite transport failure records `password_reset.delivery_failed` with only `{code}` and deletes only that exact grant. An unverifiable outcome records `password_reset.delivery_unknown` and keeps the grant because the message may have been accepted. Neither detail contains an address, token or URL. SMTP/relay acceptance and these audits do not guarantee mailbox delivery or exactly-once behaviour. If the process exits after commit but before delivery, the undelivered grant can remain valid for the rest of its 30-minute TTL; a request after the cooldown rotates it, and there is no retry daemon or durable outbox.

Within the default **60-second** reset cooldown (`PASSWORD_RESET_COOLDOWN_SECONDS`, a non-negative integer; `0` disables it), another request for the same account leaves a valid grant unchanged and sends no new email or requested event. The account row lock serializes concurrent requests so this does not repeatedly invalidate newly issued links. This cooldown is separate from the request rate limiter.

Onboarding also requires an approved privacy notice published at an HTTPS address. Invitation creation, the `retry` and `reissue` invitation commands, and account activation answer 503 `PRIVACY_NOTICE_UNAVAILABLE` unless the configured notice is complete, its state is `approved`, and `PRIVACY_NOTICE_URL` is an HTTPS URL. Access is invite-only: the legacy public access-request endpoints (`POST /api/auth/request` and `GET`/`POST /api/auth/request/decide`) are disabled in code and always answer 403 `ACCESS_REQUESTS_CLOSED` before notice, body, database, token or mail handling; `ACCESS_REQUESTS_OPEN` is an inert forbidden legacy flag and cannot reopen them. `pending-legal-review` is enough to publish the notice page but not to onboard. This is a technical gate, not a legal approval, and existing users keep signing in and recovering their password. The rendered text follows `notice.scope`: `demo` publishes the public-demo narrative, `instance` publishes generic installation text, a missing scope means `instance`, and any other value is not publishable. When the optional acknowledgement on the activation page is used, the event records the displayed `notice_version` together with the notice URL and an acknowledgement row is appended with method `activation` only when a real version and notice URL are present.

Notice versions and acknowledgements are classified through `notice.changeClass` (`editorial`, `non_substantial`, `substantial`, `new_consent`) and an optional bounded `notice.changeSummary` in the privacy configuration. The class is an operator/controller policy, not a legal approval. A missing or unknown class fails closed as `substantial`. `editorial` and `non_substantial` do not block normal use; a `substantial` change blocks domain APIs after sign-in with `409 PRIVACY_NOTICE_REACK_REQUIRED` until the person confirms the exact current version with an explicit checkbox, while login/logout/session identity, notice pages and status, password change and recovery, health and static assets remain reachable. `new_consent` is distinct and is never recorded as a generic notice acknowledgement: `POST /api/privacy/notice/ack` is refused with `409 PRIVACY_CONSENT_REQUIRED`, and domain APIs stay blocked with the same code until the signed-in user has an active consent grant for the exact current notice version and operator-declared purpose. Separate consent metadata is declared in configuration as `notice.consent: { version, purpose, summary? }`: `version` must be a bounded identifier equal to the current `notice.version`, `purpose` is a bounded identifier and the optional operator `summary` is bounded text, never invented legal wording. Missing, malformed or mismatched metadata fails closed (`503 PRIVACY_CONSENT_UNAVAILABLE` when unavailable) and never silently grants consent; consent metadata is operator/controller policy, not legal approval or a compliance claim. Authenticated `GET /api/privacy/notice` returns `{ version, changeClass, summary, requiresAck, acknowledged }`, and for `new_consent` also `consent: { version, purpose, summary, state, valid }` where `state` is `pending`, `granted` or `withdrawn`. `POST /api/privacy/consent` requires the exact current `version` and `purpose` plus an explicit boolean `grant: true` or `withdraw: true` (not both); a stale version or purpose answers `409 PRIVACY_CONSENT_CHANGED`, missing/invalid fields `400 PRIVACY_CONSENT_INVALID`, a missing or non-boolean decision `400 PRIVACY_CONSENT_DECISION_REQUIRED`, a non-`new_consent` change `409 PRIVACY_CONSENT_NOT_REQUIRED` and an unapproved notice `503 PRIVACY_NOTICE_UNAVAILABLE`. A decision appends one evidence row and one bounded `privacy_consent_granted` or `privacy_consent_withdrawn` auth event atomically under `withAuthMutation`; repeating the current decision is an idempotent no-op, a grant allows normal APIs per the gate rules, a withdrawal restores the block, and consent changes no roles, sites or data. `POST /api/privacy/notice/ack` requires `{ version, acknowledge: true }` (also accepting `noticeVersion`/`notice_version` and `acknowledged`), records the acknowledgement row and auth event atomically and idempotently, rejects stale versions and changes no roles, sites or data. Offline replay, imports, exports, administration and the assistant cannot bypass either gate. Migration 117 adds the append-only `privacy_notice_versions` and `privacy_notice_acknowledgements` tables; acknowledgement history is preserved, and legacy acknowledgements may be backfilled only from real `privacy_notice_acknowledged` authentication events with user, version and valid timestamp evidence (dry-run first), never inventing versions. Migration 118 adds the append-only `privacy_consent_events` table (user, notice version, purpose, decision `grant`/`withdraw`, method, timestamp), whose history is never updated or deleted.

Before an installation is used with real data, run `npm run privacy:check` and read the [privacy preflight](docs/privacy-preflight.md). It is a read-only check over the environment and the approved notice, it exits non-zero on an unsafe default (`--strict` also on a residual warning), and it never approves a notice on the controller's behalf.

### Privacy and onboarding variables

Each variable is closed, off or unset unless the operator sets it. An empty or whitespace-only value counts as unset. `privacy:check` reads the same defaults.

| Variable | Default when unset | Effect |
| --- | --- | --- |
| `INVITATIONS_OPEN` | closed | `1` or `true` allows creating invitations |
| `ACCESS_REQUESTS_OPEN` | inert (forbidden legacy flag) | Inert legacy configuration: the public access-request flow is disabled in code, invitations are the only onboarding, and `1`/`true` cannot reopen it; `privacy:check` reports a truthy value as a forbidden legacy flag warn |
| `ASSISTANT_INSTANCE_DISABLED` | off | `1` or `true` disables the assistant for the whole instance, before the per-site switch is read |
| `GEOCODE_PROVIDER` | `off` | `off` (default) disables address search (empty results, zero outbound requests); `nominatim` explicitly enables Nominatim; `google` explicitly requires `GOOGLE_MAPS_API_KEY` and otherwise fails closed to `off`; a key alone never activates it and an unknown non-empty value fails closed like `off` |
| `GOOGLE_MAPS_API_KEY` · `NOMINATIM_URL` | unset · public Nominatim | credentials/endpoint for the explicitly selected provider; the key alone does not activate search; no fallback between providers |
| `PRIVACY_CONFIG_JSON` · `PRIVACY_CONFIG_FILE` | unset | notice configuration; keep it outside the repository |
| `ASSISTANT_DISCLOSURE_JSON` | unset | operator attestation of the AI processing (provider, model, verified region, data categories, retention, usage, notice version); a missing or invalid value blocks enabling and chat fail-closed |

The assistant also has a per-site switch (`sites.assistant_enabled`, off by default, changed by the site owner); there is no per-user switch. Enabling it requires a server-side authorization gate: a valid `ASSISTANT_DISCLOSURE_JSON`, an approved privacy notice whose version matches the disclosure and whose `services` row covers the declared provider and region, and the owner's explicit acknowledgement of the server-computed fingerprint. Existing sites already marked enabled without such an authorization row are blocked until the owner re-acknowledges. Address search is off by default: no outbound request leaves the server unless the operator explicitly sets `GEOCODE_PROVIDER=nominatim`, or `GEOCODE_PROVIDER=google` together with `GOOGLE_MAPS_API_KEY`. A key alone does not activate it, explicit `google` without a key fails closed to `off`, and there is no automatic fallback between the two providers. When off, the search UI remains present and returns no results; essential site, task and diary functions work without geocoding. When explicitly enabled, Nominatim receives the address text and the server User-Agent, and Google receives the address query and the key; neither receives the browser IP, because requests leave from the server. The `.env.example` file lists the placeholder for each variable.

Rate limiting uses the connection peer by default. Set `TRUSTED_PROXY_IPS` to the comma-separated IP addresses of controlled reverse proxies that append or overwrite `X-Forwarded-For`. Restrict direct access to the backend so clients cannot connect from a trusted address. This also applies when trusting a loopback proxy. The server walks the forwarded chain from right to left, stopping at the first address outside that list. Password login allows ten failures per account and fifty per client IP within fifteen minutes. All counters are per Node process and reset on restart. The supported deployment is one Node process per application instance; there is no cross-worker or cross-instance budget. Multi-process/instance operation requires external reverse-proxy limiting or a separate future implementation mandate (no database or Redis limiter is implemented).

See [technical architecture](docs/architecture.md), the files under [`docs/`](docs/) and the API reference for implementation and deployment considerations.

### Assistant usage and monthly limits

The Overview shows each site's estimated assistant cost for the current calendar month in UTC. The summary is available to site owners through `GET /api/assistant/usage?site_id=<uuid>`. It marks attention at 10 USD, critical at 18 USD and blocks new provider calls at 25 USD. A call admitted below the limit can push the total above it. The assistant becomes eligible again when the new UTC month starts.

Migration 053 records the time, user ID, site ID, model, token counts and estimated cost for each provider call, including calls made while the assistant uses tools. The record contains no prompts or replies. Calls with missing usage or pricing appear as unpriced in the summary, and only known costs count toward the limit. Records have no automatic expiry.

Set `ASSISTANT_PRICES_USD_PER_TOKEN` on the server to override or add model entries. Each entry takes non-negative `input` and `output` prices in USD per token, with up to nine decimal places. For example:

```sh
ASSISTANT_PRICES_USD_PER_TOKEN='{"example-model":{"input":0.00000030,"output":0.00000120}}'
```

Defaults in [`config/assistant-prices.json`](config/assistant-prices.json) use the provider's peak rates and apply the cache-miss input price to all input tokens. Per million input/output tokens they are 0.30/1.20 USD for `deepseek-flash` and 1.32/3.96 USD for `deepseek-v4-pro`. The estimate first looks up the model reported by the provider, then the requested model name to account for aliases. Price changes apply to future calls. [DeepSeek pricing](https://api-docs.deepseek.com/quick_start/pricing/)

### Assistant provider configuration

The assistant is optional and reads its configuration from the server environment. No key is stored in the repository, sent to the browser or written to the database.

| Variable | Purpose |
| --- | --- |
| `ASSISTANT_API_KEY` | Provider key used by the server. This is the name to use. |
| `DEEPSEEK_API_KEY` | Legacy name, read only when `ASSISTANT_API_KEY` is unset, so installations configured before the rename keep working. |
| `ASSISTANT_BASE_URL` | OpenAI-compatible base URL without a trailing slash. Required when the key comes from `ASSISTANT_API_KEY`; without it the assistant returns a configuration error and sends nothing. Only the legacy `DEEPSEEK_API_KEY` keeps the `https://api.deepseek.com` default. |
| `ASSISTANT_MODEL` | Model name sent in each request. Default: `deepseek-flash`. |
| `ASSISTANT_PRICES_USD_PER_TOKEN` | Optional JSON override of the per-token prices used by the monthly estimate. A call to an unpriced model is recorded as unpriced and does not count toward the limit. |
| `ASSISTANT_PROVIDER_JSON` | Optional provider-routing object for gateways that support it. |
| `ASSISTANT_DISCLOSURE_JSON` | Operator attestation of the processing declaration. Blank or absent blocks the assistant; unknown keys, oversized values, control characters and credential-like values are rejected. It contains no API key or URL. |

#### Assistant disclosure and site authorization (H3-6c)

Migration 115 adds `site_assistant_authorizations`, one row per site recording the acknowledged fingerprint, disclosure fields, notice version, authorizer and time; it stores no credential. Migration 116 adds the append-only `site_assistant_authorization_history`: every accepted first authorization and reauthorization appends a new snapshot (unique id, fingerprint, disclosure fields, authorizer and time) in the same transaction that updates the current row, and prior snapshots are never overwritten or deleted while the site exists. The gate is evaluated on the server and fails closed: it is checked before the assistant budget and before any provider call, and it is never enforced only in the browser. A disclosure is a closed JSON object with `provider`, `model`, `region`, `dataCategories`, `retention`, `usage` and `noticeVersion` (plus optional `note`). There is no default provider, model, region, retention or usage text. The approved notice must be approved (`onboardingNotice().approved`), carry the same version as `noticeVersion`, and have one `services` row whose name and location cover the declared provider and region; two unrelated rows do not cover the pair. The declared `model` must also exactly match the resolved runtime model (trimmed), otherwise the gate is ineligible with `model-mismatch`.

The declaration and the resolved runtime — endpoint origin, model and provider routing policy, never the API key — fold into a SHA-256 fingerprint. Site activation stores it with the owner's acknowledgement (`enabled: true`, `fingerprint`, `noticeVersion`, `acknowledge: true`); the owner reads the current disclosure and fingerprint from `GET /api/sites/{id}/assistant/authorization` and the settings UI shows the fields with an acknowledgement checkbox. Any material change in the declaration (provider, model, region, data categories, retention, usage, notice version or note) or in the resolved runtime (endpoint origin, model, provider routing) changes the fingerprint; chat then fails with `409 ASSISTANT_AUTHORIZATION_STALE` until the owner re-acknowledges. There is no silent fallback to another provider, region, model, retention or notice version. A timeout-only change on an already enabled site does not require a new acknowledgement; disabling requires no acknowledgement but re-enabling does. Existing enabled sites without an authorization row, and sites enabled by a direct database update, fail closed with `409 ASSISTANT_AUTHORIZATION_REQUIRED`.

The operator's declaration is an attestation read by the software, not an independent verification of the provider contract, data processing agreement, region or notice. The gate is a technical control, not a legal compliance statement.

The assistant also refuses automated individual performance evaluation, rating, comparison or ranking of workers, crews or individuals before any provider call in both Italian and English, and states the exclusion in its system prompt.

The demo instance points at the regional EU endpoint: `ASSISTANT_BASE_URL=https://api.eu.mistral.ai/v1` with `ASSISTANT_MODEL=ministral-3b-2512`. The key belongs to that installation only, is set as a service variable and never in the checkout. A key read from `ASSISTANT_API_KEY` is sent only to the configured base URL: if `ASSISTANT_BASE_URL` is missing the request fails with `ASSISTANT_NOT_CONFIGURED` before anything leaves the server, and there is no provider or region fallback: if the endpoint rejects the key or cannot be reached, the request fails with the existing `ASSISTANT_AUTH` or `ASSISTANT_UNAVAILABLE` error, and the endpoint and model stay as configured.

Every request adds the site's current calendar date and IANA time zone to the system prompt. Relative periods are resolved on the server: `today` is that date, `this_week` runs Monday to Sunday in the site time zone, and the model does not compute dates. Timestamp columns such as a deviation's creation date are filtered on the half-open interval of that calendar day in the site zone, not on a date string. Answers about the existence, absence, count or status of site data must rest on a tool result for that site, that record family, those filters and that period: a search on another family, without the status the question asked for, or outside the requested window cannot support either an absence or a count. An unrestricted question needs an unrestricted query, because a count narrowed to one status, one period or a text filter the question did not ask for cannot prove a site-wide absence; grouped counts that list every status do establish the requested status, including a zero one. Every record family and every requested status or period the question names must be queried before an absence can be stated. A factual follow-up that names no family is resolved against the nearest earlier question, and a question naming several periods is answered by one result per period. A subject the tools cannot read, such as inspections or certifications, is never answered from another family. A status phrase such as "in progress" does not turn a task question into a progress question. A pertinent search that returns no rows is answered with `non risulta nei dati di questo cantiere` (`no such data in this site`); a failing or non-pertinent tool with `non ho potuto verificarlo` (`I could not verify it`). How-to questions about a screen can still be answered directly. The per-user window, the four tool rounds, the site and module checks and the monthly budget are unchanged.

On Railway, set these variables on the service, redeploy or restart it, then check the assistant from a site that has it enabled. Rotate a leaked key at the provider; a key pasted into an issue, a commit or a chat is compromised by definition.

### Authentication activity

Run the report from the server environment after the application has applied migration 052.

```sh
npm run stats -- --from 2026-11-01 --to 2026-11-07
```

You can also invoke the script directly.

```sh
node server/stats.mjs --from 2026-11-01 --to 2026-11-07
```

The JSON report includes both dates in UTC and returns the number of successful accesses, distinct users, accesses on each day with activity, the last access per user within the range, and login failures. Password sign-ins, passkey sign-ins and first-time invitation activations each count once when they create a session. The command reads the configured database (`DATA_DIR` for SQLite or `DB_DRIVER=pg` and `DATABASE_URL` for PostgreSQL).

The documented retention period for authentication activity is 90 days. Migration 110 adds an
age-bounded pruning window to the otherwise append-only `auth_events` table: only rows older than
the cutoff and not held by an open investigation can be removed. Migration 112 adds one permanent
exception: an unresolved `account.erasure_objects_pending` event survives pruning at any age,
because it is the retry handle for a failed object cleanup, and the privileged maintenance script
applies the same predicate as the normal pruning path. The periodic job is
`node scripts/retention-cleanup.mjs` (dry-run by default; `--apply --confirm` to write). The
repository adds no scheduler; operations invokes the command from its existing schedule.

### Account deactivation and reactivation

Server operators can suspend and restore non-demo accounts from the server CLI, without an HTTP surface:

```sh
npm run admin -- deactivate owner@example.invalid "Off the project"
npm run admin -- reactivate owner@example.invalid
```

Deactivation is one transaction: it sets `users.disabled_at`, revokes every session, deletes password resets, WebAuthn credentials and challenges, revokes the active `invitations.manage` permission, removes site memberships and module overrides, and revokes pending invitations issued by the account. Used or already revoked invitations are never touched, and the password hash is kept: **reactivation restores the identity and nothing else** — memberships, module grants, permissions, passkeys, reset links and sessions are not recreated, and nothing is read back from cache or audit history. Before changing anything, the command checks the last enabled owner per site: if the target is the last enabled `owner` of one or more sites it fails with `LAST_OWNER` and the site codes, and ownership must be transferred first; it never transfers ownership itself. Demo (`demo_sandbox`) accounts are refused with `DEMO_ACCOUNT`; their lifecycle stays with the demo retention policy. Repeating a command on an account that already has the requested state reports `changed:false` and changes nothing. Each committed transition writes exactly one `account.deactivate` or `account.reactivate` row in `auth_events` with a bounded detail payload (`source`, `reason`, `changed`, `sites_revoked`, `sessions_revoked`, `credentials_removed`, `memberships_removed`, `grants_removed` — never the email, tokens, credential ids or IP); an attempt that changes no state writes no event, and an unknown email writes one failure event with code `USER_NOT_FOUND`. Deactivation does not reach data a user already downloaded: browser-side, quarantined offline state is bounded by the **T8b 30-day quarantine lease** (see Offline support below), which expires only when the app reopens the offline store on that device; it is not a server wipe of a disconnected device.

### Account restriction

Server operators can temporarily restrict a non-demo user account without deleting its data:

```sh
npm run admin -- restrict owner@example.invalid "Safety review"
npm run admin -- unrestrict owner@example.invalid "Review complete"
```

Both commands require a non-empty reason (trimmed, at most 200 characters); a missing or blank reason is refused with `REASON_REQUIRED`. Restriction is one transaction: it sets `users.restricted_at` and `users.restriction_reason` (migration 119), revokes every active session and deletes pending password resets, while the password hash, passkeys, memberships, module grants, permissions, business rows and attachments are preserved. While `restricted_at` is set the account fails closed in active-account and authority checks: password and passkey login, session authentication, password reset and change, invitations, site/module authority and active-owner counts treat it as absent. The command refuses to leave a site without an enabled and unrestricted owner (`LAST_OWNER` with the site codes, no automatic transfer), refuses demo accounts (`DEMO_ACCOUNT`) and audits an unknown email as `USER_NOT_FOUND`. Repeating a command on an account already in the requested state reports `changed:false` and writes no event. Unrestriction clears the two columns only: sessions and reset links are not recreated; password login, memberships, grants and passkeys work again. Each committed transition writes exactly one `account.restrict` or `account.unrestrict` row in `auth_events` with a bounded detail payload (`source`, `reason`, `changed`; restriction also records `sessions_revoked` and `password_resets_removed`; never the email, tokens or credential ids). Restriction covers user accounts only: it does not restrict registry people, employees/workers or contacts without an account, does not erase or pseudonymise data, and is not a remote wipe of browsers or offline stores. It is reversible and separate from deactivation and erasure.

### Account erasure and tombstone

`scripts/erasure-request.mjs <email|user-id>` is the single-account erasure operator command. The default mode (`erase`, unchanged) plans and — with `--apply` — deletes the account and, with `--force-with-work`, its work rows and attachments, deleting the S3 objects afterwards; a dry run writes nothing and `--apply` and `--dry-run` cannot be combined. `--mode tombstone` is the alternative for accounts whose work is append-only history: in one transaction under the auth-mutation boundary it pseudonymises the account in place — the email becomes `erased-<uuid>@erased.invalid`, the name the fixed marker `Erased account` (the `users.name` column is NOT NULL in the current schema, so the marker is set instead of null; the limitation is documented, not hidden), the password is neutralised and `disabled_at` is set — and removes every access-only row: sessions, WebAuthn credentials and challenges, password resets, permission and module grants, memberships, view settings, dashboard layouts, role assignments and permission overrides, registry account links (revoked, and deleted only when no append-only row references them), invitations created by the account or addressed to its old email, and signup requests for that email. Business rows, attachments, audit events and S3 objects are never touched: the user UUID stays as attribution in every work row and in `audit_events.actor`. Exactly one `account.pseudonymised` event is recorded with bounded counts only; repeating the command on an already-tombstoned account reports `changed:false` and records nothing. Like deactivation, tombstone refuses the last enabled owner of a site (`LAST_OWNER` with the site codes, no automatic transfer) and demo accounts (`DEMO_ACCOUNT`). Legal retention obligations and backups remain governed by the controller's policy; the command deletes no backups and no objects.

### Data-subject report

`npm run subject-report` (`scripts/subject-report.mjs`) is the read-only report for data-subject requests. Select the subject by user email or user id, by registry person id (`--person <uuid>`), or by employee number (`--employee-no <value>`, optionally scoped with `--site <code|uuid>`); the selectors are mutually exclusive, and an employee number that matches several sites without a scope is refused with an opaque 409 `AMBIGUOUS` that names no candidate. `--json` emits the stable JSON shape. The command opens the configured database read-only (`DATA_DIR` for SQLite, or `DB_DRIVER=pg` and `DATABASE_URL` for PostgreSQL; no migrations, no writes, no S3) and reports per-table row counts through declared foreign keys and the documented workforce attribution columns only — never a text search — with the data-map class, purpose and right-category hints (`export`, `rectify`, `erase`, `restriction`), attachment counts without locators, audit-actor matches and authentication-event totals (total, within window, purge-eligible). It prints no emails, names, file names, hashes, tokens or free text, and its fixed note states that it is not legal advice and not identity verification. Person and employee roots list direct references one level deep, bounded and cycle-safe.

### Import payload retention

Run the preview against the intended database (`DATA_DIR` for SQLite, or `DB_DRIVER=pg` and `DATABASE_URL` for PostgreSQL).

```sh
npm run retention -- --dry-run --from 2026-11-26
```

The command defaults to dry-run. `--from YYYY-MM-DD` sets the reference to midnight UTC on that date. By default it uses the current time. The report gives the applied windows and the numbers of expired, deletable and excluded payloads for each import family.

The [policy file](config/import-retention.json) defaults to 90 days overall and 30 days for `employees` and `work_days`. Each payload uses the shortest applicable window from the global default and the family and site overrides. Approved exceptions protect matching payloads until midnight UTC on their `until` date.

**Obtain Product Owner approval before running `--apply` on real data.** Run it manually with `npm run retention -- --apply`, adding the same `--from` date if you used one for the preview. The command rejects invalid policies and clears only eligible file payloads, preserving the import receipts and identity bindings. Retention has no scheduler.

## Development and testing

```sh
npm ci
npm run test:schema
```

In local only perimeter tests are run, always by explicit file list: `node --test tests/<file>.test.mjs` (several files may be listed) or `node --test --test-name-pattern "<name>" tests/<file>.test.mjs`. The complete suite (all test files) is run by CI only (`ci.yml`, in shards); in local it is run only for a declared regression, with the explicit scripts `npm run test:ci` (and `npm run test:ci:pg` on real PostgreSQL). `npm test` and `npm run test:pg` remain aliases of the complete suite.

The browser regression test is available separately:

```sh
npm run test:browser:c03
```

Browser testing requires Playwright and Chromium dependencies. CI includes the SQLite/PGlite suite, a real PostgreSQL suite, the C03 browser regression job and a content scan. Check the **[latest GitHub Actions results](https://github.com/AS76/SiteAssistant/actions)** for current status rather than treating historical test counts as permanent.

Successful tests provide evidence for the behaviours covered; they are **not** a certification of production readiness.

### Migration manifest and catalog snapshots

After appending a migration in both dialects, regenerate the manifest and SQLite snapshot from the repository root.

```sh
npm run migrations:manifest
npm run migrations:schema -- sqlite
```

The manifest records each version, filename and SHA-256 for both dialects in version order. Only CRLF is normalized to LF before hashing. The SQLite snapshot comes from Node 24's bundled SQLite on a newly migrated database. PGlite checks migration execution and the common table, view and column layout with SQLite.

`@electric-sql/pglite` 0.6.3 embeds PostgreSQL 19.0. Treat PGlite as a fast test-development engine, not as a PostgreSQL 16 oracle: it checks migration execution and the common table, view and column layout with SQLite, plus the inspection-table subset against `pg16.schema.json`. It does not prove full catalogue parity with PostgreSQL 16. The real `postgres:16` CI job remains authoritative for the complete suite on real PostgreSQL; the exact PostgreSQL 16 catalogue comparison is skipped without a real PostgreSQL 16 database.

Generate the PostgreSQL snapshot against an isolated, already running PostgreSQL **16** test database. Set `DATABASE_URL_TEST` to that database in the shell and set `SA_TEST_DB` if its name differs from `siteassistant_test`.

```sh
DB_DRIVER=pg npm run migrations:schema -- pg16
npm run test:ci:pg
```

The generator checks the server major version and cleans up its temporary schema. The first real PostgreSQL 16 capture is pending. The real PostgreSQL job exercises the committed chain and compares it with the ordinary database opening path. The exact comparison runs once `pg16.schema.json` is present.

Review the diff in `tests/fixtures/migrations/` alongside the matching SQL changes. Manifest entries may only be appended. Each snapshot key names the affected object. The comparison reports missing, added and changed objects. A data-only migration should leave both catalog snapshots unchanged and should have a populated upgrade fixture that verifies the backfill. For structural changes, check each affected object's columns, constraints, index definitions, views, triggers and functions against the migration's intent.

CI reads the manifest and available baseline snapshots from the pull request base or the pre-push commit on `main`. It checks the unchanged manifest prefix and compares the catalog immediately after that prefix commits. With an empty tail, CI also requires identical baseline snapshot files. The initial manifest bootstrap is tied to the introducing commit's base and requires unchanged migration sources.

### Repository structure

| Path | Purpose |
| --- | --- |
| [`app/`](app/) | Static frontend, styles, localisation and offline support |
| [`server/`](server/) | API, authentication and domain services |
| [`database/`](database/) | Database resources |
| [`tests/`](tests/) | Automated application and regression tests |
| [`docs/`](docs/) | Technical architecture and development documentation |
| [`docs-site/`](docs-site/) | Bilingual published user manual |
| [`.github/workflows/`](.github/workflows/) | CI, publishing and repository automation |

Repository and technical documentation are written in **English**. The published user manual is intentionally available in **English and Italian**.

## Documentation

| Resource | English | Italiano |
| --- | --- | --- |
| User manual | [Open](https://as76.github.io/SiteAssistant/en/) | [Apri](https://as76.github.io/SiteAssistant/) |
| Sign in and account | [Open](https://as76.github.io/SiteAssistant/en/guida/accesso/) | [Apri](https://as76.github.io/SiteAssistant/guida/accesso/) |
| REST API reference | [Open](https://as76.github.io/SiteAssistant/en/riferimento/api/) | [Apri](https://as76.github.io/SiteAssistant/riferimento/api/) |
| Product status | [Open](https://as76.github.io/SiteAssistant/en/note/rilascio/) | [Apri](https://as76.github.io/SiteAssistant/note/rilascio/) |

The user manual lives in `docs-site/`. Its content is reviewed through the repository workflow; GitHub Actions builds and publishes the documentation when relevant changes reach `main`.

Handover delivery documentation, its attestations and the explicit release decision (three outcomes, conditions, perimeter, users, validity and residual actions) are described in [`docs/handover-attestations.md`](docs/handover-attestations.md) and [`docs/handover-releases.md`](docs/handover-releases.md). The typed links between the released scope and WBS, tasks and deviations are described in [`docs/handover-execution.md`](docs/handover-execution.md), and the field view of the effective state and conditions of the areas in [`docs/handover-areas.md`](docs/handover-areas.md).

## Contributing

Contributions are welcome from **developers, site professionals, testers and technical writers**. A reproducible bug report, a clear account of a difficult site workflow, an accessibility finding or a tested improvement can be as useful as a code change.

Please read **[CONTRIBUTING.md](CONTRIBUTING.md)**. Use [GitHub Issues](https://github.com/AS76/SiteAssistant/issues) for actionable problems and the repository's discussion and pull-request process for proposals and changes.

SiteAssistant is an **independent project** and is not affiliated with, endorsed by or supplied by any industrial automation, ERP or project-management vendor.

## Security

Security issues are handled privately. Please read [SECURITY.md](SECURITY.md) and do not open a public issue for vulnerabilities.

## License

SiteAssistant is licensed under the **GNU Affero General Public License v3.0 only** (`AGPL-3.0-only`).

The license allows use, study, modification and redistribution subject to its terms. If you modify the program and make the modified version available for users to interact with over a network, AGPLv3 includes an obligation to offer those users the Corresponding Source of that version.

Read the full terms in **[LICENSE](LICENSE)**.

---

**SiteAssistant — Built on site. For people working on site.**
