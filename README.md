# SiteAssistant

**Built on site. For people working on site.**

SiteAssistant is an open-source web application for people managing industrial installation and intralogistics sites. It brings tasks and independent verification, the daily site diary, project structure, progress, deviations, hours, safety records and reporting into one operational workspace.

It is **not an ERP or a replacement for project scheduling software**. It connects the plan to what actually happens on site.

![SiteAssistant desktop overview showing site indicators, deviations, progress and recorded hours](docs-site/public/images/2026-11/en/overview-desktop.png)

**[Demo access guide](https://as76.github.io/SiteAssistant/en/guida/accesso/)** · **[English user manual](https://as76.github.io/SiteAssistant/en/)** · **[Manuale italiano](https://as76.github.io/SiteAssistant/)** · **[Report an issue](https://github.com/AS76/SiteAssistant/issues)**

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

## Try the demo

**[Read the demo access guide](https://as76.github.io/SiteAssistant/en/guida/accesso/)**

Access to the hosted demo is **by invitation**. The deployment is intentionally incomplete compared with the current milestone, so its address is not published in this repository. Access is by personal invitation only; there is no public form to request an account. The hosted application uses **fictional operational data**, including two Northline pilot sites:

| Site | Demonstration scenario | Record language |
| --- | --- | --- |
| `NL-IT-01` | Northline Piacenza — intralogistics plant | Italian |
| `NL-UK-01` | Northline Midlands — intralogistics installation | English |

The interface can be switched between Italian and English independently of the language of imported or entered records.

### Access by invitation

The public demo does not provide unrestricted, immediate account creation, and there is no public form to request an account. Access is by personal invitation.

1. Use the personal invitation you received; the [demo access guide](https://as76.github.io/SiteAssistant/en/guida/accesso/) explains sign-in and activation. There is no public request form.
2. Open the invitation link within 72 hours and choose your own password.
3. Sign in with your email and password, or with a passkey if you register one.

**Invitation and site access are separate steps.** An invitation can grant a site membership at activation. A site owner can also assign access to existing demonstration sites. Invitations are not guaranteed to be granted.

For password recovery, passkeys and sessions, see **[Sign in and account](https://as76.github.io/SiteAssistant/en/guida/accesso/)**.

### Demo invitations and roles

Set `APP_ENV=demo` on an instance backed by a dedicated demo database. Migration 051 marks its existing sites as sandbox sites and changes existing `owner` memberships for accounts flagged `shared_demo` to `demo_user`. Accounts with individual logins can be converted explicitly with `npm run admin -- demo-user <email>`. Use `npm run admin -- demo-site <site-code>` to designate a synthetic site individually, then `npm run admin -- demo-user <email> <site-code>` to assign access there. New accounts can also be provisioned with `npm run create-user -- --email <email> --name <name> --site <site-code> --role demo_user`.

Invitations for sandbox sites default to `demo_user`. An invitation on the demo instance may omit the site so the recipient can create their first sandbox site. The `owner` role requires an explicit choice. Demo users can work in the assigned sandbox sites and create new ones. Membership administration, global permissions, site settings and promotion of centrally configured source runs are reserved for administrators.

**Italiano.** Impostare `APP_ENV=demo` sull’istanza con database dedicato alla demo. La migrazione 051 converte a `demo_user` le appartenenze `owner` degli account contrassegnati come `shared_demo`. Per gli account individuali usare `npm run admin -- demo-user <email>`. Gli inviti alla demo usano `demo_user` per impostazione predefinita e possono consentire al destinatario di creare il primo cantiere. Il ruolo consente di provare i moduli dei cantieri sandbox assegnati. La gestione degli utenti, dei permessi e delle impostazioni resta riservata agli amministratori.

### Demo data and privacy

Site records, people, companies and documents in the demonstration datasets are synthetic. However, the hosted service may process **real account, access-request, session and security-log data**; those are distinct from the fictional site records.

**Do not put real project information, confidential documents, personal or health records, contractual terms, or third-party credentials into the demo.** It is for evaluation and feedback, not production operations. See [Demo data](https://as76.github.io/SiteAssistant/en/guida/dati-dimostrativi/) and the applicable service privacy information.

## What is inside

Features are subject to the selected site's roles, module permissions and deployment configuration.

### Operations

| Area | Current capabilities |
| --- | --- |
| **Sites and access** | Site-specific memberships and roles (`owner`, `editor`, `verifier`, `viewer`); per-member module access |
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
| **Fitness** | Training, certifications and medical-check validity, expiry and computed status |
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

These credentials belong to the **local seeded dataset only**, **not** to the public hosted demo.

`npm run dev` serves the interface and API on the same origin. `npm start` starts the API alone, as used behind a production reverse proxy.

### Extended synthetic datasets

Northline provides two versioned reference sites for demos, user documentation and future IT/UK functional tests. The generator builds `NL-IT-01` (Italian) and `NL-UK-01` (English) from fictional data committed in the seed script. Each site has 44 diary entries, one attachment record per entry and nine memberships (three owners, one editor, one verifier and four viewers). The attachments contain synthetic metadata only. No files or storage objects exist for them, so downloads are unavailable.

1. Configure a dedicated demo database and apply the application migrations, including migration 055. Check the target in `DATA_DIR` (SQLite) or `DB_DRIVER=pg` and `DATABASE_URL` (PostgreSQL) before provisioning it.
2. Mark the database and apply Northline. Set `NORTHLINE_SEED_PASSWORD` before the first apply if fixture users need a known password. Otherwise each new user receives an unprinted random password. All fixture email addresses use `northline.invalid`.

   ```sh
   APP_ENV=demo node server/seed-demo.mjs --mark-demo-database
   node server/seed-northline.mjs
   APP_ENV=demo node server/seed-northline.mjs --apply
   # adopt the seed's own pre-existing rows after a restore, without touching them
   APP_ENV=demo node server/seed-northline.mjs --register-existing
   ```

The command without flags previews counts without opening the database. Reapplying preserves existing fixture rows and adds missing ones; when `DEMO_REFERENCE_DAY` moved since those rows were written, the apply rebuilds the Northline fixture in the same transaction instead, because the keys of the asset positions and of the task events embed a day and inserting on top would duplicate them. An apply also registers the seed's own rows that already existed, which a partial reset or a restored database can leave without a ledger entry: identity is the deterministic dataset key, never a business code, a membership or mere existence, and the rows themselves are not updated or reinserted. `--register-existing` performs the same backfill alone, reports the number of existing rows it adopted per table and is idempotent. All three commands require `APP_ENV=demo` and the database provisioning marker. Northline also refuses them when `NODE_ENV=production`. Its reset deletes the fixture sites and the rows of those sites the seed owns, including the fixture memberships and sessions. The demo accounts are global users: their ownership is deliberately not recorded in the ledger, because the seed deletes them by the deterministic fixture id only, and the classification report keeps them visible under a `global-untracked` status instead of counting them as fixture defects. Use a fresh demo database for a clean reference dataset.

The same provisioning marker is required for the independent FITT fixtures (`APP_ENV=demo npm run seed:demo`) and their manual reset (`APP_ENV=demo npm run seed:demo:reset`). Migration 055 creates the marker table empty on every installation. Remove the marker from any demo database copy repurposed for another environment before using that copy.

FITT provisioning refuses the legacy 054 ledger if it already contains records. That version could claim pre-existing records and omitted some dependent keys. Use a newly provisioned demo database, or preserve the old one and reconcile ownership from a trusted backup before provisioning. Apply leaves pre-existing site shells intact. Reset preserves site shells, copied login memberships and fixture users referenced by other records. References from other records can block a reset, which then rolls back in full.

### Database and deployment

PostgreSQL is supported by setting `DB_DRIVER=pg` and `DATABASE_URL`. The frontend is intended to share an origin with the API.

Authentication bypass (`AUTH_BYPASS_USER`) is reserved for local development. It is fail-closed: when the variable is absent, empty or whitespace, requests require a valid session. When it contains a user email, every non-excluded API request is authenticated as that user without a password or session. Startup rejects it when `NODE_ENV`, `APP_ENV`, `RAILWAY_ENVIRONMENT_NAME` or `RAILWAY_ENVIRONMENT` identifies production, demo or staging, but that guard is not a substitute for leaving the variable unset: a self-hosted instance with no environment marker can still enable the bypass if the variable is set. It is not a security control and must never be enabled on an exposed instance. `/api/auth/me` always requires a valid session, and the health endpoint exposes only a boolean bypass indicator. Keeping the bypass out of the public manual reduces discoverability; it does not reduce the risk.

Rate limiting uses the connection peer by default. Set `TRUSTED_PROXY_IPS` to the comma-separated IP addresses of controlled reverse proxies that append or overwrite `X-Forwarded-For`. Restrict direct access to the backend so clients cannot connect from a trusted address. This also applies when trusting a loopback proxy. The server walks the forwarded chain from right to left, stopping at the first address outside that list. Password login allows ten failures per account and fifty per client IP within fifteen minutes.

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

The documented retention period for authentication activity is 90 days. Migration 109 adds an
age-bounded pruning window to the otherwise append-only `auth_events` table: only rows older than
the cutoff and not held by an open investigation can be removed. The periodic job is
`node scripts/retention-cleanup.mjs` (dry-run by default; `--apply --confirm` to write). The
repository adds no scheduler; operations invokes the command from its existing schedule.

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
npm test
npm run test:schema
```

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

Generate the PostgreSQL snapshot against an isolated, already running PostgreSQL **16** test database. Set `DATABASE_URL_TEST` to that database in the shell and set `SA_TEST_DB` if its name differs from `siteassistant_test`.

```sh
DB_DRIVER=pg npm run migrations:schema -- pg16
npm run test:pg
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
