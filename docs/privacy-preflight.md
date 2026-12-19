# Privacy preflight for self-hosted installations

Status: IMPLEMENTED — read-only checks, not legal advice and not an approval.
Scope: `scripts/privacy-check.mjs`, `server/data-map.mjs`, the `privacy:check` npm script and
`tests/privacy-check.test.mjs` plus `tests/data-map.test.mjs`.

## What it is

A self-hoster configures an installation once and then starts entering real data. Some of
that configuration is unsafe by default for a real installation, and some of it is legal
metadata that the software cannot produce on its own: the controller, the approved notice
and the retention decisions belong to the operator.

`npm run privacy:check` answers one question before that first real record: **is this
installation configured in the safe state, and does the approved notice disclose the
integrations that are actually switched on?** It reads the environment and the privacy
configuration, prints a machine-readable list of checks and exits with a code a script can
act on. It writes nothing, changes nothing and sends nothing.

It is not a data-map *classification* audit and not a legal review. A green run
means the configuration matches the expectations encoded here. It does not mean the
processing is lawful.

## Command

```sh
npm run privacy:check            # human-readable report
node scripts/privacy-check.mjs --json    # machine-readable result only
npm run privacy:check -- --strict        # any warning is blocking
```

The script has no dependency beyond Node.js. Exit codes:

| Code | Meaning |
| --- | --- |
| `0` | No blocking finding. Warnings without `--strict` do not block. |
| `1` | At least one `fail`, or any `warn` under `--strict`. |
| `2` | Usage error, such as an unknown argument. |

`--json` prints a single JSON document and nothing else, so its output can be piped. The
document has the stable shape `{ ok, strict, checks, summary }`, every check has the stable
shape `{ id, status, message }`, and the check order is fixed. No timestamp, host name or
measured value is included: the same inputs produce the same document.

## What it checks

Statuses are `pass`, `warn` and `fail`. A `fail` is an unsafe default; a `warn` is a
residual the operator has to decide or confirm, and `--strict` treats it as blocking.

| id | `fail` when | `warn` when |
| --- | --- | --- |
| `public_url` | `PUBLIC_URL` is missing, not `https:`, or carries a path, query, fragment or credentials | — |
| `environment` | `APP_ENV` is `demo`/`staging`, or `NODE_ENV` is set to anything but the exact string `production` | `NODE_ENV` is unset |
| `bind` | `HOST` is `0.0.0.0`/`::`/`*` without `TRUSTED_PROXY_IPS` | `HOST` is a specific non-loopback address without a trusted proxy |
| `auth_bypass` | `AUTH_BYPASS_USER` is configured, with or without the opt-in | `ALLOW_AUTH_BYPASS=1` without a bypass user |
| `onboarding_flags` | — | `INVITATIONS_OPEN` is set to `1` or `true` (case-insensitively), or the inert forbidden legacy flag `ACCESS_REQUESTS_OPEN` is set to `1` or `true`; the public access-request flow is disabled in code, access is invite-only, and neither value reopens it |
| `notice` | the notice is `example`, incomplete, pending review, approved without `PRIVACY_NOTICE_URL`, or published at a non-HTTPS URL | — |
| `notice_config_location` | `PRIVACY_CONFIG_FILE` points inside the repository, or `config/privacy.json` is tracked by git | — |
| `retention_categories` | one of `activeSessions`, `expiredSessions`, `authEvents`, `signupRequests`, `applicationLogs`, `backups` is absent | — |
| `integrations_disclosed` | AI inference is configured and no service row mentions AI | transactional email, object storage or address search is configured and not disclosed |
| `backup_retention` | — | `PRIVACY_BACKUP_ATTESTED` or `PRIVACY_RETENTION_SCHEDULED` is not `1` |
| `browser_proxy_logs` | — | the operator has not attested proxy log redaction |
| `data_map` | the data map is malformed (duplicate or unknown entries) or no longer covers the canonical schema (150 tables, every column, both directions) | entries marked `reviewRequired` still await controller confirmation |

The environment check compares `NODE_ENV` verbatim, exactly as the server does
(`process.env.NODE_ENV === 'production'`): `PRODUCTION` or a value with surrounding whitespace
is a failure, because the server's production behaviour would not be active. `APP_ENV` is
still compared case-insensitively. The onboarding check accepts the same truthy set as
`invitationsOpen()` and `accessRequestsOpen()` (`1` and `true`, trimmed and case-insensitive),
so the report cannot say closed while the server serves onboarding open.

The notice check calls `onboardingNotice()` from `server/privacy.mjs`: the same function the
server uses to open onboarding. The preflight does not reimplement that validation, so a
notice that passes here is exactly a notice that passes the server gate. The retention check
only looks at the presence of categories; it does not judge a period, because the period is
the controller's decision.

`idempotency_keys` is not a controller retention category: it is a functional replay cache, it
stays outside retention cleanup, and any external purge must respect the 30-day offline replay
window. Backups, restore, and their verification are deployment responsibilities and are not
claims made by the repository.

Integration disclosure matches the configured environment against the `services` rows of the
notice, case-insensitively, on each row's name and purpose. Two integrations follow the
server's own resolution rather than the variables alone:

- **Address search is off by default.** `server/geocode.mjs` activates no provider when
  `GEOCODE_PROVIDER` is unset or empty, regardless of `GOOGLE_MAPS_API_KEY`: a key alone is
  not authorization and the preflight reports address search as not configured. Explicit
  `GEOCODE_PROVIDER=off` (trimmed, case-insensitive) returns empty results with zero
  outbound requests, and an unknown non-empty value fails closed the same way; both are
  reported as not configured. Address search is configured only when the operator
  explicitly selects `nominatim`, or `google` together with `GOOGLE_MAPS_API_KEY`; explicit
  `google` without a key fails closed as `off`, and there is no automatic fallback between
  the two providers. When explicitly enabled, Nominatim receives the address text and the
  server User-Agent, and Google receives the address query and the key; neither receives
  the browser IP. When a configured provider has no service row disclosing it, the check
  warns: the residual blocks under `--strict` instead of passing silently.
- **AI inference is stricter.** When `ASSISTANT_API_KEY`, `DEEPSEEK_API_KEY` or
  `ASSISTANT_BASE_URL` is set and no service row mentions AI, the check fails rather than
  warns, because sending site data to an undisclosed provider is the case the notice exists
  to prevent.

### Assistant disclosure and site authorization

Separately from this preflight, the server evaluates the per-site assistant gate from
`ASSISTANT_DISCLOSURE_JSON`. The variable is one closed JSON object declaring `provider`,
`model`, `region`, `dataCategories`, `retention`, `usage` and `noticeVersion` (with an
optional `note`); any other key, a missing field, an oversized value, a control character
or a credential-like value makes the disclosure invalid. There are no defaults for any
field. The declaration is eligible only when the configured notice is approved and
published at an HTTPS `PRIVACY_NOTICE_URL`, its version equals `noticeVersion`, and one
`services` row covers the declared provider (name) and region (location) together. Matching
normalises case and diacritics and treats non-alphanumeric characters as word boundaries;
the configured value must be at least three characters, and a localised IT/EN service field
matches when either variant matches. Two unrelated rows do not cover the pair. The
declared `model` must also match the resolved runtime model exactly after trimming;
a mismatch makes the gate ineligible with `model-mismatch`.

The declaration and the resolved runtime configuration (endpoint origin, model and
provider-routing policy — never the API key) fold into a SHA-256 fingerprint. The owner
sees the provider, model, verified region, data categories, retention, usage and notice
version in the settings before enabling the site and must explicitly acknowledge them; the
settings interface leaves enabling disabled when the server reports the disclosure
ineligible, and shows a missing or stale authorization when applicable. The server is
authoritative: enabling and every chat request re-evaluate the gate before the budget read
and before any provider call, and fail closed with `409 ASSISTANT_AUTHORIZATION_REQUIRED`
or `409 ASSISTANT_AUTHORIZATION_STALE`. Sites already enabled without an authorization row
are blocked. Any material change in provider, model, region, data categories, retention,
usage, notice version or the resolved runtime invalidates the stored authorization until
the owner acknowledges again. There is no automatic fallback to another provider, model,
region, retention or notice version. Each accepted first authorization and reauthorization
is also appended to the append-only `site_assistant_authorization_history` table
(migration 116), which preserves every prior acknowledged snapshot, id and timestamp while
the current row moves to the latest one.

`ASSISTANT_DISCLOSURE_JSON` is an operator attestation read by the software. It is not
independent verification of the provider contract, data processing agreement (DPA),
actual processing region or published notice, and `privacy:check` does not validate the
disclosure, its fingerprint or its coverage by the notice; the server's activation and chat
gate does. The declaration stays outside the repository and contains no secret.

### Notice change classification and re-acknowledgement

The notice configuration may declare `notice.changeClass` (`editorial`, `non_substantial`,
`substantial`, `new_consent`) and an optional bounded `notice.changeSummary`. The class is
an operator/controller policy and proposed label, not a legal approval, and `privacy:check`
does not judge it. The server treats a missing or unknown class as `substantial` and fails
closed: `editorial` and `non_substantial` do not block normal use, while a `substantial`
change answers `409 PRIVACY_NOTICE_REACK_REQUIRED` to domain APIs after authentication until
the signed-in person explicitly confirms the exact current version. Sign-in, sign-out,
session identity, notice pages/status, password change and recovery, health and static
assets stay available; imports, exports, administration, offline replay and the assistant
cannot bypass the gate. `new_consent` is distinct, answers `409 PRIVACY_CONSENT_REQUIRED` and is never recorded as a
generic notice acknowledgement or bundled into one checkbox. It uses a separate, specific and
revocable consent flow: the configuration declares `notice.consent: { version, purpose,
summary? }`, where `version` is a bounded identifier equal to the current `notice.version`,
`purpose` is a bounded identifier and the optional operator `summary` is bounded text. Missing,
malformed or mismatched metadata fails closed (`503 PRIVACY_CONSENT_UNAVAILABLE`) and never
grants anything; this metadata is operator/controller policy, not legal approval, and the
software does not invent legal wording or certify compliance. Domain APIs stay blocked with
`409 PRIVACY_CONSENT_REQUIRED` until the signed-in user has an active grant for the exact
current version and purpose. `GET /api/privacy/notice` reports `consent: { version, purpose,
summary, state, valid }` (state `pending`, `granted` or `withdrawn`) without private data.
`POST /api/privacy/consent` requires the exact current `version` and `purpose` plus an explicit
boolean `grant: true` or `withdraw: true`; stale values answer `409 PRIVACY_CONSENT_CHANGED`,
missing/invalid fields `400 PRIVACY_CONSENT_INVALID`, a bad or missing decision
`400 PRIVACY_CONSENT_DECISION_REQUIRED`, a non-`new_consent` change
`409 PRIVACY_CONSENT_NOT_REQUIRED`, and an unapproved notice `503 PRIVACY_NOTICE_UNAVAILABLE`.
Each decision appends one evidence row and one bounded `privacy_consent_granted` or
`privacy_consent_withdrawn` auth event atomically under `withAuthMutation`; repeating the
current decision is an idempotent no-op, a grant allows normal APIs, a withdrawal restores the
block, and consent changes no roles, sites or data. The UI replaces the consent placeholder
with a dedicated blocking form showing version, purpose, optional summary and state, with a
distinct consent checkbox and grant action, and a withdraw control in Settings when granted;
the gate cannot be bypassed offline.

Versions, acknowledgements and consent decisions are append-only rows in
`privacy_notice_versions`, `privacy_notice_acknowledgements` (migration 117) and
`privacy_consent_events` (migration 118 — user, notice version, purpose, decision
`grant`/`withdraw`, method and timestamp). Acknowledgement rows carry version, class, summary,
user, timestamp and method (`activation`, `invitation`, `reack`, `migration`); consent rows
preserve grant and withdrawal history and are never updated or deleted; there is no foreign
key to versions and no secret. Legacy acknowledgements can be backfilled only from real
`privacy_notice_acknowledged` authentication events carrying a user, version and valid
timestamp, dry-run first, without inventing versions. Acknowledging or deciding consent never
changes roles, sites or data. The demo pages describe the operator's classification and
acknowledgement practice; this preflight still does not provide legal advice or certify
compliance.

Only the missing integration labels are printed. The message names the integration, never the
variable value.

The data map (`server/data-map.mjs`) declares one entry per table of the canonical schema
(`tests/fixtures/migrations/sqlite.schema.json`), with its columns, classification, retention
key and erasure mode. The `data_map` check validates the map and cross-checks it against that
schema in both directions: a schema that gains a table or column, or a map that keeps a stale
one, fails the preflight. Classifications are conservative, candidate legal bases stay
`controller_to_confirm`, and entries awaiting controller confirmation are reported as a
warning: the map covers the schema, the controller owns the decisions.

## What it cannot verify

A green run says nothing about any of the following, and no wording in the output claims
otherwise:

- **Reverse proxy and access logs.** Whether a proxy or CDN logs `?token=…` from activation
  and reset links is outside the process. The `browser_proxy_logs` check records the
  operator's attestation, not the proxy's configuration.
- **Provider retention and transfers.** The notice states the provider, location and
  safeguards the controller declares. The preflight does not contact a provider, read a
  contract or verify a region.
- **Schedules.** `PRIVACY_RETENTION_SCHEDULED` records that a schedule exists. The repository
  ships no scheduler; the job is run from the operator's own cron or platform.
- **Backups.** `PRIVACY_BACKUP_ATTESTED` records that the operator verified backups and their
  retention. The preflight cannot inspect a backup, an object store or a restore.
- **Legal bases, accuracy and quality of the data.** These are the controller's assessment.
- **The data-map classifications.** Coverage and shape are checked; the chosen class, purpose,
  retention key and erasure mode of each entry stay the controller's decision.
- **The content of the notice file.** The location check inspects the path and the git index,
  never the file content, and no notice value is printed.
- **The AI disclosure and site authorizations.** The preflight does not read
  `ASSISTANT_DISCLOSURE_JSON`, compute its fingerprint or compare it with the notice
  `services` rows; the server's activation and chat gate does that at runtime. The
  operator's declaration remains an attestation, not independent verification of the
  provider contract, DPA, region or notice.

## Controller and operator inputs

The installer may set conservative technical defaults. It must not supply, guess or approve
legal content. [`.env.example`](../.env.example) holds placeholders only, and the preflight
reads the same variables from the process environment.

| Input | Supplied by | Purpose |
| --- | --- | --- |
| `PRIVACY_CONFIG_JSON` | controller / operator | The complete notice configuration, inline, outside the checkout |
| `PRIVACY_CONFIG_FILE` | controller / operator | The same configuration as a file outside the repository |
| `PRIVACY_NOTICE_URL` | controller / operator | The HTTPS address where the approved notice is published |
| `PRIVACY_BACKUP_ATTESTED=1` | operator | Backups and their retention were verified |
| `PRIVACY_RETENTION_SCHEDULED=1` | operator | A retention job is scheduled outside the repository |
| `PRIVACY_PROXY_LOG_REDACTION=1` | operator | Proxy access logs redact token query strings |
| `PUBLIC_URL`, `HOST`, `NODE_ENV`, `APP_ENV` | installer | Technical defaults: HTTPS origin, loopback bind, `NODE_ENV` exactly `production` |
| `INVITATIONS_OPEN`, `AUTH_BYPASS_USER`, `ALLOW_AUTH_BYPASS` | installer | Stay closed and empty on a real installation |
| `ACCESS_REQUESTS_OPEN` | — | Forbidden legacy flag, must stay unset: it is inert and cannot reopen the public access-request flow, which is disabled in code (invite-only); a truthy value is reported as a warn |
| `GEOCODE_PROVIDER`, `GOOGLE_MAPS_API_KEY`, `NOMINATIM_URL` | installer | Address-search provider: default `off` (zero outbound lookups); explicit `nominatim`, or `google` with a key, enables it; a key alone does not activate it and there is no fallback |
| `ASSISTANT_DISCLOSURE_JSON` | controller / operator | Operator attestation of the AI processing declaration checked by the server's activation and chat gate; keep it outside the repository |

The attestation variables are read for presence only: the preflight reports missing
attestations and never invents a period, a schedule or a backup policy.

## The rule the installer must not break

The installer may choose conservative defaults. It may not set `notice.state` to `approved`,
fill `approvedBy`, `approvedAt` or `reviewRef`, or publish a notice on the controller's
behalf. `approved` means the controller reviewed and accepted the text; an installer who
sets it turns a legal statement into a configuration flag. A self-hosted installation that
has no controller configuration of its own stays in the `example` state and publishes no
notice.

The same rule applies to the reverse direction: do not lower a conservative default to make
the preflight pass. Fix the configuration, or record the decision with the controller.

## Related documents

- [`docs/privacy-notice-states.md`](privacy-notice-states.md) — notice states, validation and
  the onboarding gate.
- [`config/privacy.example.json`](../config/privacy.example.json) — the synthetic example
  configuration, in the `example` state, that publishes nothing.
