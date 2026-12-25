---
title: Privacy and deployment responsibilities
description: Independent deployment, responsibility for personal data, and the current privacy-related capabilities of SiteAssistant.
---

> **Scope.** SiteAssistant is free and open-source software distributed for independent deployment. This page is not the deploying organisation's privacy notice, a compliance certification, or legal advice. **The project neither promises nor operates a public environment by default: a hosted demo, where an operator runs one, is operated by the operator who offers it and accepts synthetic data only; do not upload personal or contractual data.**

## Software that can be deployed in different countries

SiteAssistant can be downloaded, deployed and adapted under its [AGPL-3.0-only licence](https://github.com/AS76/SiteAssistant/blob/main/LICENSE). Its ordinary distribution model is not a centrally hosted SaaS service operated by the author on behalf of all adopting organisations.

Each deploying organisation must identify the laws applicable to its **actual processing**, assess the chosen infrastructure and suppliers, determine purposes and access permissions, and put appropriate safeguards in place **before** processing real personal data. The availability of the software and its open-source licence do not themselves provide a lawful basis.

The interface language (**IT/EN**), server location and application `jurisdiction` field **do not alone determine** which law applies. In the reviewed version the field supports only `IT` and `UK` for certain application functions. This is neither a legal certification nor a general jurisdiction engine. Organisations in other countries must determine which functions need adapting.

## Who decides what happens to the data?

| Situation | Responsibility to assess |
| --- | --- |
| An organisation that installs SiteAssistant and determines why and how personal data is used (controller of the instance) | It will normally act as a **controller** for those purposes, subject to its arrangements with others. |
| Clients, principal contractors and subcontractors participating in a project | They may act as separate controllers, joint controllers or in other capacities. Application role names do not determine legal roles. |
| A hosting provider, external administrator or support business processing data on another organisation's behalf | It may act as a **processor** when it processes personal data on the controller's behalf, including merely storing it (managed database, object storage, backups), with appropriate instructions and agreements; hosting the software alone is not enough. |
| An author or code maintainer who only publishes code | The maintainer is **not a controller, processor or DPO** for the data of independent installations: publishing the software is not the same as processing that data on the controller's behalf. |
| Any separate service with its own data and access, such as an evaluation installation operated by someone else | Responsibilities must be assessed **for that activity**, separately from code distribution. |

<!-- claim:maintainer-not-controller -->
In particular, the maintainer who distributes only code is not a controller, processor or DPO for the data of independent installations: publishing the software is not the same as processing the data of the people who install it.

The legal position follows the activities performed, not merely the wording of a contract, an `owner` role in the app, or the software licence.

## Controller identity, contacts and templates

<a id="controller-identity"></a>
### Controller identity and contact details

- The controller's identity and contact details, any DPO, supervisory authority, legal bases, rights channels and languages must be completed by the controller for its own installation; the project neither declares nor invents them.
- A DPO is named only if genuinely appointed under the applicable criteria.

<a id="controller-contacts"></a>
### Separate contacts

<!-- claim:privacy-contact-separate -->
The controller's privacy contact is separate from the technical, product and security contact: the technical channel does not receive data-subject rights requests.

- An Art. 28 processing agreement is needed when a provider processes personal data on the controller's behalf, including merely storing it (managed database, object storage, backups); the maintainer who only publishes code does not process that data merely by publishing it. It is not an automatic attachment to the software.

<a id="controller-templates"></a>
### IT/EN templates

- The IT/EN templates are in the repository, outside the published site content, are not published as a notice and contain `controller_to_confirm` cells: [Italian template](https://github.com/AS76/SiteAssistant/blob/main/docs-site/templates/titolare-privacy.md) and [English template](https://github.com/AS76/SiteAssistant/blob/main/docs-site/templates/titolare-privacy.en.md).
- No template may be published while unresolved `controller_to_confirm` cells remain or without the controller's review.

## What information can SiteAssistant contain?

<!-- claim:queued-blobs — the statement is the "Copies and metadata" bullet below -->
- **People and work:** accounts, names, contractors, roles, attendance, hours, assignments, action history and identifiers of people performing actions.
- **Invitations:** recipient email, inviter identity, language, any proposed site and role, delivery results and audit records. The database stores a token hash. The link is valid for **72 hours**, not 7 or 30 days; those are technical periods for other rules, not invitation validity. Invitation and audit records follow the deployment's retention policy. Source: `server/token-links.mjs:4` and `server/invitations.mjs:15,117`, checked on 2026-12-20.
- **Site records:** tasks, diary, WBS, progress, deviations, HSE, cost impacts and reports. Free-text fields may contain personal data even where that is not their intended purpose.
- **Potential health information:** the structured medical-check category is excluded from Certifications & training, but free text, outcomes, notes or photographs can still reveal health conditions, and no feature inspects content to detect them. Even a concise fitness-to-work outcome may require special safeguards.
- **Copies and metadata:** attachments, exports, backups, information stored by the browser and queued offline operations. Session records also retain IP address, user-agent and authentication metadata; audit records may include the actor, timestamp, previous and updated values of changed or deleted records, and access to HSE attachments. The PWA's offline copies include lists and attachment metadata, **not** the attached binary files. The exception is an attachment uploaded offline and not yet synchronised: the file stays in the browser's local database (IndexedDB), with no local encryption, during quarantine as well. Quarantine does not remove the queued operation or its attachment: they stay on the device until synchronisation, explicit discard or quarantine expiry (30 days).

Collect only what is necessary. Avoid diagnoses, medical reports or unnecessary clinical detail in operational notes.

The demo access log and the other entries documented by the project are in the [record of processing activities](../inventario-trattamenti/). The name, duration and attributes of the only verified application cookie are in the [technical cookie policy](../cookie-policy/).

## Where does the data go in an independent installation?

The application uses **SQLite by default** or optional PostgreSQL. The reviewed version does not require an author-operated central backend or send automatic telemetry or analytics to the project. **That does not make every feature local-only.**

<!-- claim:geocoding-no-fallback — the statement is the "Address search" row below -->
| Component | Current behaviour to consider |
| --- | --- |
| Database | Stored in the organisation's configured SQLite or PostgreSQL environment. |
| Attachments | Require configured S3-compatible object storage; the reviewed version has no automatic on-disk fallback. |
| Email | Invitations and password recovery use the configured mail service, which receives the recipient address and single-use link; no email contains a password and message acceptance does not guarantee delivery. |
| AI assistant | Optional: without a provider key it does not respond. When enabled, it sends questions and query results to a model service. The key is read from `ASSISTANT_API_KEY`; the legacy `DEEPSEEK_API_KEY` is read only as a fallback when the first is unset. With `ASSISTANT_API_KEY`, `ASSISTANT_BASE_URL` is required and the request fails without sending anything when it is missing; the **DeepSeek** default endpoint remains only for installations using `DEEPSEEK_API_KEY`. A compatible endpoint, including a self-hosted one, can be configured. Per-site activation requires a server-side processing disclosure in `ASSISTANT_DISCLOSURE_JSON` (provider, model, verified region, data categories, retention, usage and notice version), and the approved notice must carry the same version and one `services` row covering both provider and region. Before enabling, the owner sees these fields and must acknowledge them explicitly; the server computes a fingerprint of the disclosure and the resolved configuration (endpoint origin, model and routing, never the key) and blocks activation and chat when the authorization is missing, mismatched or ineligible. A site already enabled without an authorization row stays blocked until the owner authorizes it again. Changes to provider, model, region, categories, retention, usage, notice version or resolved configuration invalidate the authorization until a new acknowledgement; there is no automatic fallback to another provider, model, region, retention or notice version. The declaration is an operator attestation read by the software, not independent verification of the provider contract, data processing agreement (DPA), actual region or notice. The assistant is disabled for the whole instance with `ASSISTANT_INSTANCE_DISABLED=1` and, per site, by the site's own assistant switch, off by default; there is no per-user switch. `ASSISTANT_PROVIDER_JSON` is an optional JSON object for compatible provider routing: it is validated against a whitelist, cannot overwrite request parameters, and fails closed when malformed. It is not used by direct providers that do not support it. |
| Address search | It is disabled by default (`GEOCODE_PROVIDER=off`): no outbound requests and empty results; site, task and diary functions work without search. No service is contacted unless the operator explicitly selects a provider; `GOOGLE_MAPS_API_KEY` alone does not activate anything. With `GEOCODE_PROVIDER=nominatim` it queries **Nominatim** (OpenStreetMap data), sending the address text and the server User-Agent (not the browser IP); with `GEOCODE_PROVIDER=google` and `GOOGLE_MAPS_API_KEY` it uses **Google Maps**, sending the address query and the key (not the browser IP); `google` without a key fails closed as `off`. An error or an empty result is not passed to another service: there is no automatic fallback between Nominatim and Google Maps. An unknown value fails closed as `off`. `GEOCODE_PROVIDER=off` disables all external address lookups (zero outbound requests). |
| Reporting | May use an optional separate reporting database. |
| Offline use | With queued operations, signing out performs a local lock: it removes the copy and cache, quarantines the operations and attempts server sign-out when online. Operations can be recovered only after signing in with the original identity; the lock screen shows the remaining quarantine time (at most 30 days) and a discard command, and on expiry reopening the offline data deletes that scope's queue, copy and cache. Replay never uses a stored identity: it verifies the current account with the server before each run, so prefetch or synchronisation cannot overwrite the identity. The HttpOnly cookie cannot be revoked offline, so the server session remains valid until connectivity returns. Local encryption is not implemented. |

The deploying organisation must identify the suppliers it actually uses, their locations, contractual protections, access arrangements and possible international transfers. The configuration of any separate evaluation installation is **not** a required configuration for other installations.

### Privacy-relevant configuration variables

A variable that is unset or empty counts as absent. The repository's `.env.example` lists the placeholder values.

| Variable | Value when unset | Effect |
| --- | --- | --- |
| `INVITATIONS_OPEN` | closed | `1` or `true` allows creating new invitations |
| `ACCESS_REQUESTS_OPEN` | inert (forbidden legacy flag) | cannot reopen the public form: the flow is disabled in code, access is invite-only, and `1` or `true` is reported as a forbidden legacy flag |
| `PASSWORD_RESET_COOLDOWN_SECONDS` | `60` | non-negative integer: for that many seconds new requests do not rotate a valid reset link or send another email; `0` disables this cooldown, which is separate from rate limits |
| `ASSISTANT_INSTANCE_DISABLED` | off | `1` or `true` disables the assistant for the whole instance |
| `GEOCODE_PROVIDER` | `off` | `off` (default) disables address search; `nominatim` explicitly enables Nominatim; `google` explicitly requires `GOOGLE_MAPS_API_KEY` and otherwise fails closed to `off`; a key alone does not activate anything; an unknown value fails closed to `off` |
| `GOOGLE_MAPS_API_KEY` · `NOMINATIM_URL` | unset · public Nominatim instance | credentials or endpoint for the explicitly selected provider; the key alone does not activate search; no fallback between providers |
| `PRIVACY_CONFIG_JSON` · `PRIVACY_CONFIG_FILE` | unset | notice configuration; keep it outside the repository |
| `ASSISTANT_DISCLOSURE_JSON` | unset | AI processing disclosure as a closed JSON object; blank, invalid or not covered by the approved notice blocks activation and chat; keep it outside the repository |

## Notice status

The text of the notice pages is not written in the code: it comes from a configuration the organisation supplies to the installation. The inline configuration is passed through the `PRIVACY_CONFIG_JSON` environment variable (preferred for hosted installations); a file path remains supported with `PRIVACY_CONFIG_FILE` for local runs. The configuration must stay outside the repository.

The configuration declares a status, and the status decides what the site may show.

<!-- claim:notice-503-neutral -->
- **Example** (`example`): the configuration is missing or incomplete. The notice pages are not published: the response is `503`, the page shows a neutral message asking visitors to try again later and the URL is excluded from search engines. Missing field names remain in the internal validation and are not shown to visitors. Even in this state the application footer links the notice pages (which answer `503`) and the terms page: the `GET /api/notice-status` endpoint returns `{"privacy": false, "cookie": false, "contact": null}`.
- **Pending legal review** (`pending-legal-review`): the configuration is complete, but nobody has approved it yet. The notice is readable, carries a permanent banner stating it is not final, and is excluded from search engines.
- **Approved** (`approved`): requires who approved it, when, and the review reference. Only in this status is the notice presented as final, with version and update date.

A configuration that declares itself approved without those three references is treated as pending review: the software cannot claim an approval nobody gave. The status cannot be changed from the interface or with a request parameter.

Access is **by personal invitation** and the public form is disabled in code: `POST /api/auth/request` and `GET`/`POST /api/auth/request/decide` always answer `403` with the code `ACCESS_REQUESTS_CLOSED` before creating rows, sending email or consuming tokens, and no pending request can be decided; login, invitations, activation and password recovery do not depend on this closure. The closure does not depend on the notice status: it applies in `pending-legal-review`, `approved` and `example` states alike. The environment variable `ACCESS_REQUESTS_OPEN`, even set to `1` or `true`, is an inert forbidden legacy flag and cannot reopen the flow: invitations are the only onboarding. Pending legacy rows remain untouched; retention cleanup may still remove expired rows. No authenticated-reviewer flow exists today.

New invitation and password-recovery links carry the token in the URL fragment. The email service still receives the complete link; the browser keeps the bearer only in tab session state until success or expiry and removes it from the address and history before requests. This reduces exposure in server and proxy URL logs, but does not remove the link's bearer nature or the sensitivity of email, browser and provider storage. Legacy `?token=` links are accepted only for their already-issued TTL, with an 18 December 2026 23:59 UTC cutover and a maximum sunset of 21 December 2026 23:59 UTC (72 hours; 30 minutes for resets): legacy query redaction therefore remains necessary during compatibility. No token belongs in logs or audit details.

For password recovery the database stores only the grant hash and commits the grant and `password_reset.requested` before background delivery; the uniform response does not wait for the mail service. A definite failure writes `password_reset.delivery_failed` with detail limited to `{code}` and deletes only that grant; an unknown outcome writes `password_reset.delivery_unknown` and keeps the grant because the transport may already have accepted the message. Address, token, URL and body never enter these details. SMTP/relay acceptance does not guarantee mailbox delivery or exactly-once behaviour. If the process exits between commit and delivery, an undelivered link can remain valid for its 30-minute TTL; a request after cooldown rotates it, and there is no automatic retry or durable outbox.

Security rate limits are in-memory counters **per Node process**, cleared by a restart. The supported deployment is one Node process per application instance, with no cross-worker or cross-instance budget and no database or Redis limiter. With multiple processes or instances the operator must apply limits at an external reverse proxy or define a separate future implementation mandate, which is not implemented.

The invitation email and the activation page can show a link to a published notice, before the person chooses a password and therefore before the first data is entered. **The link appears only when `PRIVACY_NOTICE_URL` points to text that is actually published**: there is no default address, because the in-app notice answers `503` until it is publishable and no other page of this installation is a notice. While the variable is unset, or is not a valid `http`/`https` address, the email asks the recipient to request the notice from the administrator and the page shows no link: no link is better than a link to a page that is not the notice.

When the notice is published, the activation page also shows an **optional** checkbox by which the person states they have read it. That acknowledgement **is not consent and is not acceptance of the terms of use**: activation succeeds without ticking it, and nothing is recorded when no notice is published. When it is ticked, the installation writes a `privacy_notice_acknowledged` event in the authentication event log and an acknowledgement row (channel `activation`, version of the notice shown), without copying the notice text or adding personal data.

## Notice versions and re-acknowledgement

<!-- claim:notice-reack -->
<!-- claim:notice-consent -->
The notice configuration may declare `notice.changeClass` (`editorial`, `non_substantial`, `substantial`, `new_consent`) and an optional bounded `notice.changeSummary`. The class is a policy proposed by the operator or controller and read by the software, not a legal approval or a declaration of compliance. If the class is missing or unknown, the software treats it as `substantial` and fails closed instead of ignoring it. `editorial` and `non_substantial` changes do not block normal use. A `substantial` change requires acknowledgement of the current version before accessing site data: after authentication the server answers `409 PRIVACY_NOTICE_REACK_REQUIRED` for data APIs, read and write, including imports, exports, administration and the assistant, until the person confirms the exact version with an explicit checkbox; the check is server-side and cannot be bypassed offline. `new_consent` is distinct: the software answers `409 PRIVACY_CONSENT_REQUIRED` and does not record a generic acknowledgement or bundle it into the notice checkbox. It needs separate, specific, revocable consent: the configuration declares `notice.consent` with `version` (a bounded identifier equal to the current notice version), `purpose` (a bounded identifier) and an optional bounded `summary`. If this metadata is missing or invalid the flow fails closed (`503 PRIVACY_CONSENT_UNAVAILABLE`) and grants nothing; it is operator/controller policy, not a legal approval, and the software does not invent legal wording or claim compliance. Data APIs stay blocked with `409 PRIVACY_CONSENT_REQUIRED` until the signed-in person has an active grant for the exact version and purpose; `GET /api/privacy/notice` exposes the consent state (version, purpose, summary, state `pending`/`granted`/`withdrawn`, validity) without private data. `POST /api/privacy/consent` requires the current version and purpose and an explicit boolean `grant: true` or `withdraw: true`: stale values answer `409 PRIVACY_CONSENT_CHANGED`, missing/invalid fields `400 PRIVACY_CONSENT_INVALID`, a missing or non-boolean decision `400 PRIVACY_CONSENT_DECISION_REQUIRED`, a non-`new_consent` change `409 PRIVACY_CONSENT_NOT_REQUIRED`. A decision atomically appends one evidence row and one bounded authentication event (`privacy_consent_granted` or `privacy_consent_withdrawn`), is idempotent when it repeats the current state, a grant allows normal use and a withdrawal restores the block; consent changes no roles, sites or data. Sign-in, sign-out, session, notice pages and status, password change and recovery, health and static files stay available. Versions, acknowledgements and consent decisions are kept in append-only tables (`privacy_notice_versions`, `privacy_notice_acknowledgements`, `privacy_consent_events`) with version, class, date/time, user and channel or decision; rows are neither rewritten nor deleted. Acknowledging changes no roles, sites or data. `GET /api/privacy/notice`, `POST /api/privacy/notice/ack` and `POST /api/privacy/consent` are documented in the API reference.

## Invitations and single-account erasure

Creating new invitations is **suspended by default**: `POST /api/admin/invitations` returns `403` with the code `INVITATIONS_CLOSED`. It can be re-opened by setting the `INVITATIONS_OPEN` environment variable to `1` or `true`. Revoking, listing, retrying and activating existing invitations are not gated.

The public form to open an account is **disabled in code**: `POST /api/auth/request` and `GET`/`POST /api/auth/request/decide` always return `403` with the code `ACCESS_REQUESTS_CLOSED`, and no decision on pending requests can be taken. Access is by personal invitation, the only onboarding path. The `ACCESS_REQUESTS_OPEN` environment variable is an inert forbidden legacy flag: even set to `1` or `true` it cannot reopen the flow.

For a person, deleting the account is a manual on-demand operation: `scripts/erasure-request.mjs` accepts an email address or a user id. Without `--apply` the command plans counts and integrity blockers (account rows, work rows that require `--force-with-work`, attachment counts, pending-object deletions) without writing anything; `--dry-run` is implicit. With `--apply` it performs the deletion in a single transaction: `--apply` cannot be combined with `--dry-run`, and `--force-with-work` requires `--apply`. Authentication events are protected by **append-only** constraints: the command neither rewrites nor deletes their content. When an account is physically deleted, the foreign key permits only the `user_id → NULL` update on `auth_events`, leaving every other field unchanged; rows have no general editing path. Rows can be deleted after the configured period by privileged retention maintenance, with a **minimum 30 days** floor, excluding open investigations and preserving the event for still-pending object deletion. Sources: SQLite/PostgreSQL migrations `110_auth_events_retention`, `111_auth_events_user_fk` and `112_auth_events_prune_pending`, `scripts/retention-cleanup.mjs` and `scripts/retention-auth-events.mjs`, checked on 2026-12-20.

With `--mode tombstone` the account is not deleted but pseudonymised: the email becomes `erased-<uuid>@erased.invalid`, the name a fixed marker, the password is neutralised, the account is disabled, and sessions, credentials, permissions, memberships, role assignments and every other access-only row are removed in one transaction; work records, attachments and audit events keep the pseudonymous UUID as attribution and no S3 object or backup is deleted. The command refuses the last enabled owner of a site (`LAST_OWNER` with the site codes) and demo accounts (`DEMO_ACCOUNT`); repeating it on an already-pseudonymised account writes nothing and records no duplicate event. The controller's legal retention policy and decisions still govern.

For data-subject requests there is also a read-only report: `scripts/subject-report.mjs` selects the person by user email or user id, by registry person id (`--person`) or by employee number (`--employee-no`, optionally scoped with `--site`; an employee number matching several sites without a scope is refused with an opaque error). The command opens the local database read-only and returns per-table counts only, with the data-map class and purpose hints and the right categories (export, rectification, erasure, restriction); it never prints emails, names, file names, hashes, tokens or free text, and its fixed note states that it is not legal advice and not identity verification.

## Account restriction

<!-- claim:account-restriction -->
Account restriction is a reversible marker on a single user account (`users.restricted_at` and `users.restriction_reason`, migration 119), separate from deactivation and erasure. With `npm run admin -- restrict <email> <reason>` and `unrestrict <email> <reason>` an operator can block the account's access and all site and module authority, revoking active sessions and password-reset links without deleting or pseudonymising data, passwords, passkeys, memberships, permissions or work records. A restricted account cannot sign in with password or passkey, reuse a session, reset or change the password, be invited or exercise roles and permissions; the command requires a non-empty reason, refuses demo accounts and does not leave a site without an enabled and unrestricted owner (`LAST_OWNER`). Removing the restriction restores password sign-in, memberships, permissions and passkeys without recreating sessions or reset links; every effective transition records one `account.restrict` or `account.unrestrict` event with bounded detail. Account restriction covers user accounts only: it does not cover registry people, employees or workers, or contacts without an account, it is not a remote wipe of devices and it is not legal advice or a declaration of compliance.

## Product capabilities are not legal compliance

Per-site roles and per-module access are useful technical controls. They do **not** replace the organisation's determination of who may lawfully view each category of information. An `owner` can access **every module on their site** regardless of module-access switches; those switches do not restrict an owner. The reviewed version has no field-level permissions and no complete workflow for handling individuals' data protection requests.

Deleting a visible record does not necessarily remove the same information from histories, audit logs, exports, backups or devices. **There is not currently a comprehensive automatic retention, personal-data erasure or person-specific export facility.** Where such capabilities are needed, the organisation must implement and test appropriate procedures or technical changes, or limit the data it processes until the requirements are met.

Retention cleanup is a manual, on-demand procedure, not a scheduled process: it covers expired sessions (30 days), signup requests already decided (30 days), expired invitations that were never used and never revoked (30 days), signup requests still pending (7 days) and inactive demo accounts (30 days). Expired WebAuthn challenges (`webauthn_challenges`) are also covered on their existing protocol expiry, with no additional retention period. Inactive demo accounts are disabled, and their active sessions are revoked in the same operation; an account is excluded and counted separately when disabling it would leave a site without any enabled owner, including the case where every owner of that site is inactive. After a further 60 days from being disabled, accounts become candidates for permanent deletion, but the procedure only counts them: no account is ever removed. Authentication events are **included** in the cleanup: the `retention-cleanup` job applies a 90-day window on `auth_events` (with a 30-day floor at the database trigger level, not changeable), interrupted when an open investigation protects the event. The periods can be changed with `RETENTION_EXPIRED_SESSIONS_DAYS`, `RETENTION_SIGNUP_REQUESTS_DAYS`, `RETENTION_EXPIRED_INVITATIONS_DAYS`, `RETENTION_PENDING_SIGNUP_REQUESTS_DAYS`, `RETENTION_DEMO_ACCOUNT_INACTIVE_DAYS` and `RETENTION_DEMO_ACCOUNT_DELETION_GRACE_DAYS`; authentication events use `RETENTION_AUTH_EVENTS_DAYS` (default 90, with a 30-day floor at the schema level). Without the confirmation option the procedure is only a preview and changes nothing.

The retention plan separately counts eligible rows and rows protected by a legal hold for `audit_events` (proposed 365 days) and `assistant_usage` (proposed 90 days). Dry-run remains the default and deletes nothing; only explicit apply can delete rows beyond the cutoff that are still eligible and unheld, recounting them inside the transaction with limits configurable through `RETENTION_MAX_AUDIT_EVENTS` and `RETENTION_MAX_ASSISTANT_USAGE` (10000 each by default). The limit check is repeated in the same SQL statement as deletion: if a revocation meanwhile makes more rows eligible than the limit allows, the statement deletes none and the step is reported as skipped after a fresh count. For `assistant_usage`, the current UTC month is always preserved, even when a shorter configured window would make part of it eligible, because those rows feed monthly budget enforcement. For purchase orders that still exist and are not closed, only the `update` audit event containing the status transition to `template_generated` is preserved for later status reconstruction; other purchase-order audit rows and evidence for closed or deleted orders remain subject to the ordinary rules. Holds in `retention_legal_holds` are distinct from authentication investigations in `auth_event_investigations`: they cover one of the two categories, either category-wide or for one site only, and require a reason, legal basis, owner, review date and expiry. The mandatory review date is governance metadata and does not activate or deactivate a hold; an expired or revoked hold stops protecting rows. There is no scheduler: creation, review and revocation remain governance operations, and hold rows themselves are not deleted by this procedure. `idempotency_keys` is always excluded. Periods, limits and legal bases remain proposed values or decisions for the controller to confirm, not a declaration of compliance.

Use the [deployment checklist](../privacy-checklist/) to distinguish existing controls from decisions and outstanding work.

## Jurisdiction references

- [Italy and the European Union](../privacy-italia-ue/): EU GDPR and Italian context.
- [United Kingdom](../privacy-uk/): UK GDPR and UK context.
- **Other jurisdictions:** obtain an appropriate local assessment; documentation in English does not imply UK law applies.

## General sources

- [EU GDPR — official text](https://eur-lex.europa.eu/eli/reg/2016/679/oj)
- [EDPB — data controller or processor](https://www.edpb.europa.eu/sme/learn-the-basics/data-controller-or-data-processor_en)
- [ICO — controllers and processors](https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/controllers-and-processors/controllers-and-processors/what-are-controllers-and-processors/)

*Guidance; external sources reviewed on 20 November 2026. The technical statements are checked by the repository test `tests/docs-privacy-claims.test.mjs`, not pinned to a commit. Recheck actual product behaviour after significant software changes.*
