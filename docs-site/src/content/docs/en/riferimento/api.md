---
title: REST API
description: Endpoint reference for those who integrate with or administer SiteAssistant.
---

:::tip[This page is for integrators]
If you only use the web app, you do not need this: it is the technical documentation of the HTTP interface the application uses behind the scenes, useful for those who integrate SiteAssistant or administer it from the server.
:::

The API is an HTTP service that the frontend calls directly. There are no API tokens: authentication uses the `sa_session` session cookie, obtained at sign-in and sent automatically by the browser.

**What this page covers.** Checked on 2026-12-22 against the current routes in `server/http.mjs`. This page documents the endpoint families for authentication and account, passkeys, sites and module access, places, assets, tasks, diary, WBS and attendance (schedule baselines and freezes, hours summary, workforce reconciliation), member–worker link, document register, progress, deviations, client messages, correspondence, NCR and WIR, ITP points, punch list, weekly commitments and PPC, handover dossier export, time entries, cost impacts, procurement and logistics, tools (with reconciliation), certifications and training, HSE, audit register, exceptions, overview and assistant, import status, planning import, attachments, request limits and errors.

**What this page does not cover.** The count is made on the distinct path patterns present in the `server/http.mjs` dispatcher (conditions on `path` and `method`, parameters normalised to `{id}`, query variants that change the response counted as separate patterns); a pattern counts as documented when it is declared on this page, in a table, in the prose or with a declared route prefix. Checked on 2026-12-22: of 315 patterns, 194 are documented on this page and 121 are not. The 121 break down as:

- People and companies registry, 10 collections under `/api/sites/{id}/` (people, companies, teams, affiliations, company-roles, team-memberships, account-links, authority-roles, authority-delegations, authority-snapshots): 42
- Reconciliation for tasks, deviations and HSE inspections (workforce and tools are documented): 20
- Handover (dossiers, attestations, releases, execution links): 17
- Supporting routes (assistant usage, `/api/audit` alias, account preferences, reauthentication, expiring certifications, latest deviation import, client-message `close-stuck`, evidence export, workforce review): 9
- Task and deviation detail sub-routes (acceptance, owner, attribution, events, `?include=` reads): 6
- Site roles and overrides: 4
- HSE findings: 4
- HSE inspection template catalogue: 4
- KPI catalogue: 3
- WBS–place links: 3
- HSE inspection sub-routes (status, history, evidence): 3
- Views: 2
- Active sessions: 2
- Address search: 1
- Jurisdictions: 1

## Authentication and account

| Method | Path | Access | Notes |
| :-- | :-- | :-- | :-- |
| GET | `/api/health` | none | Service status |
| GET | `/api/notice-status` | none | `Cache-Control: no-store`; `{ "privacy": bool, "cookie": bool, "contact": string \| null }`: whether the privacy and cookie notices are publishable; `contact` is the controller contact, only when publishable |
| GET | `/api/privacy/notice` | authenticated | `Cache-Control: no-store`; `{ version, changeClass, summary, requiresAck, acknowledged }`, and for `new_consent` also `consent: { version, purpose, summary, state, valid }` (`state`: `pending`, `granted`, `withdrawn`); `?lang=it\|en` localises the summary; reachable while a re-acknowledgement or consent is pending |
| POST | `/api/privacy/notice/ack` | authenticated | `{ version, acknowledge: true }` (`noticeVersion`/`notice_version` and `acknowledged` are also accepted); requires the exact current version and an explicit boolean; records row and event atomically and idempotently, changing no roles, sites or data; for `new_consent` answers `409 PRIVACY_CONSENT_REQUIRED` |
| POST | `/api/privacy/consent` | authenticated | `{ version, purpose, grant: true }` or `{ version, purpose, withdraw: true }`; exact current version and purpose and a single explicit boolean; atomically records a row in `privacy_consent_events` and a bounded authentication event, is idempotent and changes no roles, sites or data |
| POST | `/api/auth/login` | none | `{ email, password }`; sets the cookie |
| GET | `/api/auth/me` | authenticated | User, per-site roles and `modules`, the requester's own effective access per site |
| POST | `/api/auth/logout` | authenticated | Revokes the session |
| POST | `/api/auth/request` | none | Disabled in code: always answers `403 ACCESS_REQUESTS_CLOSED` before body, database or mail handling; `ACCESS_REQUESTS_OPEN` is an inert legacy flag and cannot reopen it |
| GET/POST | `/api/auth/request/decide` | none | Disabled in code: always answers `403 ACCESS_REQUESTS_CLOSED` before database lookup or token consumption; `ACCESS_REQUESTS_OPEN` is an inert legacy flag and cannot reopen it |
| POST | `/api/auth/password` | authenticated | Change password |
| POST | `/api/auth/forgot` | none | Reset password `{ email }`; new email links are `/api/auth/reset#token=…` |
| GET/POST | `/api/auth/reset` | reset token | GET renders the fragment handoff with no token in the HTML; POST consumes the token once. Legacy `?token=` is accepted only within its original TTL |
| POST | `/api/admin/invitations` | `invitations.manage` | `{ email, locale?, cantiere_id?, role? }` → `201` with invitation and delivery metadata |
| GET | `/attiva` | email link `/attiva#token=…` | Data- and token-free shell for the fragment handoff; legacy `?token=` is accepted only within its original TTL |
| POST | `/api/auth/activate/context` | invitation token | `{ token }` in the JSON body; returns verified locale and the notice-version-bound form, without email or token |
| POST | `/api/auth/activate` | invitation token | `{ token, password }` → `200` with `{ user }` and a session cookie |
| POST | `/api/admin/invitations/{id}/revoke` | `invitations.manage` | Revokes an outstanding invitation. Returns `200` with `id` and `revoked_at`, or `404` |

`POST /api/auth/login` counts failed password sign-ins for the same email and network address over a rolling **15-minute** window. A successful password sign-in clears the count. After **10 failures** within the window, the next request receives `429 RATE_LIMITED`. The `Retry-After` header and the numeric `retry_after` field in the JSON body both give the remaining wait in seconds. Passkey sign-in has a separate limit based on the number of requests.

Access is **by personal invitation** and there is no public form: `POST /api/auth/request` and `GET`/`POST /api/auth/request/decide` are disabled in code and always answer `403` with code `ACCESS_REQUESTS_CLOSED` before reading a body, querying the database, sending email or consuming tokens, regardless of the notice state, method or headers: no pending request can be approved or rejected and the applicant email is never disclosed. The environment variable `ACCESS_REQUESTS_OPEN` is an inert forbidden legacy flag: even set to `1` or `true` it cannot reopen the flow, because invitations are the only onboarding. `POST /api/auth/forgot` remains independent: it answers `202 accepted` even when the email does not match an account, and the response never reveals whether the address exists; if the email service is not configured, the uniform preflight response is `503` with code `MAIL_NOT_CONFIGURED`. Resets and password changes are rate-limited per network address and email address.

For an existing account the reset grant and `password_reset.requested` event commit before delivery; mail runs in the background and the `202` does not wait for SMTP or the relay. A definite failure appends `password_reset.delivery_failed` with only `{code}` and deletes only that exact grant; an unverifiable outcome appends `password_reset.delivery_unknown` and keeps the grant because the message may have been accepted. Details contain no address, token or URL. Mail-service acceptance does not guarantee mailbox delivery or exactly-once behaviour. If the process exits after commit but before delivery, the undelivered grant can remain valid for the rest of its 30-minute TTL; a later request after cooldown rotates it, and there is no automatic retry or durable outbox.

`PASSWORD_RESET_COOLDOWN_SECONDS` defaults to **60**, accepts non-negative integers and is disabled by `0`. During the window a new request does not rotate a valid link, send another email or add another `password_reset.requested` event; after cooldown or expiry the link rotates. The account row lock serializes concurrent requests. This cooldown is separate from rate limits, and the fragment link remains a single-use bearer.

New links carry the token in the fragment, which is not sent to the server in the HTTP URL. The CSP-hashed script stores it only in tab session state and removes it from the URL and history before requests; success or expiry clears it. Fragments reduce exposure in server and proxy logs, but **the link remains a single-use bearer token**: do not publish it and continue protecting email and browser data. Legacy `?token=` compatibility is not renewed: cutover **18 December 2026 23:59 UTC**, maximum sunset **21 December 2026 23:59 UTC** (72 hours), with reset links expiring naturally after 30 minutes. Review endpoints remain closed and generate no new links.

An invitation expires after **72 hours** and works once. `locale` accepts `it` or `en` after trimming whitespace and converting to lowercase. It defaults to `en` when omitted or blank. Accounts start with zero sites. To assign one, supply both the site UUID as `cantiere_id` and a site role as `role`. The inviter must own that site. SiteAssistant checks the inviter's authority again at activation and creates the account without membership if that authority has been lost.

The administration routes return `403` for authenticated users without the permission. Creation returns `409` when the account or an unexpired invitation already exists. Missing mail configuration returns `503 MAIL_NOT_CONFIGURED` and leaves no new invitation. A refusal or a failure before acceptance returns `503` with an error code and invitation metadata; an acceptance that cannot be verified returns `502 MAIL_OUTCOME_UNKNOWN`. Metadata includes `id`, `email`, `created_at`, `expires_at`, `locale`, `delivery_status`, `delivery_attempts`, `delivered_at`, `last_delivery_error`, `acceptance_state`, `acceptance_phase`, `acceptance_message_id` and `acceptance_at`. `delivery_status` stays for existing consumers: `sent` means the mail service accepted the message, not that it reached the recipient. `acceptance_*` describes acceptance and not final delivery; `delivered_at` is no longer written and stays empty until a separate flow ingests bounces. Use the CLI to retry a failed invitation or reissue one.

Activation requires at least **12 characters** and returns `410 INVITATION_UNAVAILABLE` for an unusable link. The browser form also asks for confirmation and redirects to the app with `303` after activation. Invitation routes have independent limits of **10 attempts per 15 minutes** per network address and per email when identifiable. A ticked acknowledgement at activation records an acknowledgement row in `privacy_notice_acknowledgements` with channel `activation` only when version and notice address are present; the authentication event remains recorded as before.

### Notice versions and re-acknowledgement

The notice configuration declares `notice.changeClass` (`editorial`, `non_substantial`, `substantial`, `new_consent`) and an optional bounded `notice.changeSummary`. The class is an operator- or controller-proposed policy, not a legal approval. A missing or unknown class is treated as `substantial` and fails closed. `editorial` and `non_substantial` do not block use. For a `substantial` change, after authentication the server answers `409 PRIVACY_NOTICE_REACK_REQUIRED` to data APIs, read and write, including imports, exports, administration and the assistant, until the person confirms the current version; the error carries no private data. `new_consent` is distinct: the answer is `409 PRIVACY_CONSENT_REQUIRED` and a generic acknowledgement is refused, because separate consent uses a dedicated flow rather than one bundled checkbox. The configuration must declare `notice.consent: { version, purpose, summary? }`: `version` is a bounded identifier equal to the current notice version, `purpose` a bounded identifier and `summary` optional bounded operator text; missing, malformed or mismatched metadata fails closed (`503 PRIVACY_CONSENT_UNAVAILABLE`) and grants nothing. They are operator or controller policy, not a legal approval or a declaration of compliance. In `new_consent` state `GET /api/privacy/notice` includes `consent: { version, purpose, summary, state, valid }` without private data; data APIs stay blocked with `409 PRIVACY_CONSENT_REQUIRED` until an active grant exists for the exact version and purpose. `POST /api/privacy/consent` requires `{ version, purpose, grant: true }` or `{ version, purpose, withdraw: true }`: a stale version or purpose answers `409 PRIVACY_CONSENT_CHANGED`, missing/invalid fields `400 PRIVACY_CONSENT_INVALID`, a missing or non-boolean decision (or both booleans) `400 PRIVACY_CONSENT_DECISION_REQUIRED`, a non-`new_consent` change `409 PRIVACY_CONSENT_NOT_REQUIRED`, an unapproved notice `503 PRIVACY_NOTICE_UNAVAILABLE`. A decision atomically appends one evidence row and one bounded authentication event (`privacy_consent_granted` or `privacy_consent_withdrawn`), is idempotent when it repeats the current state, a grant allows normal use and withdrawal restores the block. Sign-in, sign-out, `GET /api/auth/me`, preferences, password change and recovery, notice pages and status, health and static files remain reachable. Acknowledgement submits `{ version, acknowledge: true }`; a stale or missing version answers `409 PRIVACY_NOTICE_CHANGED`, a non-boolean acknowledgement `400 PRIVACY_NOTICE_ACKNOWLEDGEMENT_REQUIRED`, an unapproved notice `503 PRIVACY_NOTICE_UNAVAILABLE`. Repeating it is idempotent and duplicates neither row nor event. Tables `privacy_notice_versions`, `privacy_notice_acknowledgements` and `privacy_consent_events` (migration 118, with version, purpose, decision `grant`/`withdraw`, method, date/time and user) are append-only; there is no foreign key to versions, and neither acknowledgement nor consent grants roles or changes sites or data. The blocking banner in the interface cannot be bypassed offline: the service worker and the queue postpone replay until acknowledgement or consent is confirmed.

## Passkeys (WebAuthn)

The backend exposes the routes for **passkey** sign-in and the interface uses them: from the sign-in form you enter with **Sign in with a passkey** or **Use a passkey without email**, and the **Security** window in Settings lists, renames and deletes the account's passkeys. The service is not active until the server receives `WEBAUTHN_RP_ID` and `WEBAUTHN_ORIGIN`. Without those variables the routes answer `503 WEBAUTHN_NOT_CONFIGURED` and the application shows it as a message; the database tables added by the migration activate nothing on their own.

| Method | Path | Access | Notes |
| :-- | :-- | :-- | :-- |
| POST | `/api/auth/webauthn/register/options` | signed-in user | Registration options; the body is an empty JSON object |
| POST | `/api/auth/webauthn/register/verify` | signed-in user | Registers a passkey for the session user; answers `{ id, name }` |
| POST | `/api/auth/webauthn/login/options` | none | `{ email }` or `{ discoverable: true }` |
| POST | `/api/auth/webauthn/login/verify` | none | Verifies the passkey, sets the cookie and answers `{ user, assurance: "passkey" }` |
| GET | `/api/auth/credentials` | signed-in user | The user's passkeys: `id`, `credential_id`, `name`, `transports`, `created_at`, `last_used_at` |
| PATCH | `/api/auth/credentials/{id}` | signed-in user | `{ name }`, from 1 to 100 characters after trimming |
| DELETE | `/api/auth/credentials/{id}` | signed-in user | Deletes the passkey and revokes the sessions opened with it |

Registration and sign-in options return the browser options plus a server-generated `challenge_id`. The client must keep `challenge_id` separately: the credential response does not contain it. Verification is sent in the envelope `{ "challenge_id": "…", "response": { "id": "…", "response": {} } }`, where `response` is the complete browser response; without a UUID-shaped `challenge_id` or without `response.id` the answer is `400 VALIDATION_ERROR`. The challenge expires after **five minutes** and is consumed before cryptographic verification: an expired, already used or failed challenge answers `401 INVALID_CREDENTIALS`, without saying which. Registration excludes passkeys already enrolled by the user and requires user verification; sign-in verification requires the same verification and updates the credential counter, rejecting a counter that does not advance.

`login/options` accepts `{ email }` or `{ discoverable: true }`: the email never distinguishes upper and lower case, and an address without an account receives the same options shape, so the response never reveals whether the account exists. `login/verify` creates a session with `auth_method` `webauthn` and `assurance` `passkey`, lasting like the others: at most **7 absolute days**, with a new sign-in required after **12 hours without authenticated activity**, checked by the server. The cookie `Max-Age` remains 7 days but does not keep an idle session valid; the internal activity timestamp is not exposed. `DELETE` requires recent password confirmation, deletes even the last passkey when a usable `scrypt` password fallback remains, and revokes sessions opened with that passkey; the password allows sign-in and registration of another passkey. If no usable password fallback remains because the stored state is corrupt or uses an unsupported legacy algorithm, deleting the last passkey answers `409 LAST_CREDENTIAL`. Another user's passkey, or an identifier that is not a UUID, answers `404 NOT_FOUND` or `400 VALIDATION_ERROR`. The routes consume the general request limit; `login/options` and `login/verify` also consume the sign-in attempt limit.

`register/verify` rechecks the session that requested the enrollment: if it has been revoked or has expired, the answer is `401 AUTH_REQUIRED` and the passkey is not registered. `PATCH` and `DELETE` make the same check on the request's session. A `401` on `login/options`, `login/verify` or `register/verify` is not an expired session for the interface: the sign-in form and the **Security** window stay open and show the message, without taking you back to the sign-in screen.

## Sites

| Method | Path | Access | Notes |
| :-- | :-- | :-- | :-- |
| GET | `/api/sites` | authenticated | Only the sites you belong to |
| POST | `/api/sites` | owner | `code`, `name`, `location`, `start_date`, `end_date`, `jurisdiction`, `time_zone`, `day_cutoff_time` |
| GET | `/api/sites/{id}` | member | Site detail |
| PATCH | `/api/sites/{id}` | owner | Updates one or more of `jurisdiction`, `time_zone` and `day_cutoff_time` |
| PATCH | `/api/sites/{id}/assistant` | owner | Updates the assistant status and response timeout |
| GET | `/api/sites/{id}/assistant/authorization` | owner | Processing disclosure, eligibility, fingerprint and authorization status for the site |
| GET | `/api/sites/{id}/module-preset` | member | The site's module access preset |
| PUT | `/api/sites/{id}/module-preset` | owner | `{ preset }` with `minimal`, `standard` or `full`; updates the preset |
| GET | `/api/sites/{id}/members` | owner | Members and roles, with emails |
| POST | `/api/sites/{id}/members` | owner | `{ user_id, role }`; `role: null` removes |
| GET | `/api/sites/{id}/assignable` | owner/editor/verifier | Active members with `user_id`, `name` and `role`, without emails |
| GET | `/api/member-access?site_id=` | owner | Effective module access matrix, per member; the emails in the matrix stay reserved to the owner |
| PUT | `/api/member-access` | owner | `{ site_id, member_id, module, allowed }`; updates one access row |

Every site declares a **jurisdiction**, `IT` or `UK`: it is the law that applies to the site and does not depend on the interface language. If `POST /api/sites` omits it the value is `IT`, which is also the value of rows created before the field existed. `GET /api/sites` and `GET /api/sites/{id}` return `jurisdiction`, `time_zone` and `day_cutoff_time`. Both are optional on creation. The default time zone is `Europe/Rome` for `IT` and `Europe/London` for `UK`. The default cutoff is `06:00`.

`PATCH /api/sites/{id}` is restricted to owners and accepts one or more of `jurisdiction` (`IT` or `UK`), `time_zone` (IANA identifier) and `day_cutoff_time` (local time in `HH:MM` format). Omitted fields keep their current values. An empty body, unknown field or invalid value returns `400 VALIDATION_ERROR`. Saving writes an `update` event with `entity_type` `site` to the audit log. The jurisdiction is set through the API.

Site list and detail responses include `assistant_enabled` (boolean) and `assistant_timeout_ms` (integer). The defaults are `false` and `20000`, including for sites that existed when the fields were introduced.

`PATCH /api/sites/{id}/assistant` requires a boolean `enabled` and accepts an optional integer `timeout_ms` between `5000` and `60000`, inclusive. Omit `timeout_ms` to keep the current timeout. An invalid body returns `400 VALIDATION_ERROR`. A caller without the owner role receives `403 FORBIDDEN`. The `200` response contains the updated site. A change to either value writes an `update` event with `entity_type` `site` to the audit log.

Enabling (`enabled: true` on a site that is off) and reauthorizing an already enabled site require the explicit processing-disclosure acknowledgement: besides `enabled` and any `timeout_ms`, the body must carry `fingerprint` (the SHA-256 fingerprint computed by the server), `noticeVersion` and `acknowledge: true`; fields other than `enabled`, `timeout_ms`, `fingerprint`, `noticeVersion` and `acknowledge` are rejected with `400 VALIDATION_ERROR`. If the notice or disclosure is missing or not configurable/covered by the approved notice, the answer is `409 ASSISTANT_AUTHORIZATION_REQUIRED`; if the fingerprint or version does not match the current configuration, the answer is `409 ASSISTANT_AUTHORIZATION_STALE`. A timeout-only save on an already enabled and currently authorized site needs no new acknowledgement. Disabling (`enabled: false`) needs no acknowledgement and accepts only `enabled` and `timeout_ms`; other fields return `400 VALIDATION_ERROR`. The server is authoritative: the interface alone is not enough, and a change in provider, model, region, data categories, retention, usage, notice version or resolved configuration (endpoint origin, model, routing) invalidates the authorization until a new acknowledgement, with no automatic fallback to another provider, model, region, retention or notice version.

`GET /api/sites/{id}/assistant/authorization` is restricted to owners and returns `{ eligible, reason, disclosure, noticeVersion, fingerprint, authorization }`. `disclosure` contains `provider`, `model`, `region`, `dataCategories`, `retention`, `usage`, `noticeVersion` and any `note`; when the configuration is ineligible `eligible` is `false`, `reason` names the cause and `disclosure` is `null`. `authorization` is `null` if the site never authorized, otherwise it contains `noticeVersion`, `authorizedAt`, `current` and `stale`. The response carries no keys, secrets or actor identifiers. Sites already enabled without an authorization row stay blocked from chat until the owner authorizes them again. The declaration in `ASSISTANT_DISCLOSURE_JSON` is an operator attestation read by the software, not independent verification of the provider contract, data processing agreement (DPA), actual region or notice.

`GET /api/member-access` is restricted to owners and returns `members`, each with `user_id`, `email`, `name`, `role` and `modules`, the map of modules with the effective value; any other role receives `403 FORBIDDEN`. Every member receives their own effective access from the session, in `modules` of `GET /api/auth/me`. Removing a member with `POST /api/sites/{id}/members` and `role: null` also clears their `member_module_access` rows: re-adding them starts again from the site preset. `PUT` accepts the modules `overview`, `tasks`, `deviations`, `diary`, `progress`, `bookings`, `wbs`, `impacts`, `tools`, `certifications`, `sites`, `logistics`, `reporting`, `workforce_names` and `workforce_presence`; `overview` and `sites` stay always allowed and an owner cannot exclude themselves, otherwise the answer is `400 ACCESS_INVALID`. The `hse` module is outside the initial scope: a row for it answers `400 ACCESS_INVALID` and its key stays fixed at `false` in every module map. An excluded module answers `403 MODULE_FORBIDDEN` on reads and writes; the Overview, the report and the assistant do not read excluded modules.

The default access of members without a `member_module_access` row follows the site preset: `minimal` allows only `overview`, `sites`, `tasks` and `diary`; `standard` allows every module except the strict ones (`logistics`, `workforce_names`, `workforce_presence`, `documents`, `quality`); `full` allows them all. Strict modules therefore require an explicit grant with `allowed: true` outside the `full` preset; site owners always have access to all modules. An owner can grant access in [Module access](../../concetti/utenti-ruoli/#module-access) or through the API.

`GET /api/sites/{id}/module-preset` returns `{ site_id, preset }`; a new site stores `minimal`, and when no explicit value is present the response uses `minimal`. Migration 113 moved existing sites with a `NULL` preset to `standard` without touching explicit presets. `PUT /api/sites/{id}/module-preset` is restricted to owners and accepts `preset` with the values `minimal`, `standard` or `full`; an invalid body returns `400 VALIDATION_ERROR` and a caller without the owner role receives `403 FORBIDDEN`. The preset only defines the default access of members without a `member_module_access` row: explicit grants and denials are never changed. A change writes an `update` event with `entity_type` `site` to the audit log.

`PUT` also accepts the `assets_write` permission. This permission covers asset mutations only.

## Places

`GET /api/places` requires a UUID in `siteId` and returns a flat array of site rows ordered by `name` and then `id`. The array contains only matching rows. Each row includes `parent_id`, which is `null` for direct children of the site, and `archived_at`, which is `null` for active places.

| Optional parameter | Values and effect |
| :-- | :-- |
| `q` | Literal substring of the name, case-insensitive according to the database. From 1 to 200 characters, excluding NUL. Leading and trailing whitespace are trimmed. The characters `%` and `_` are literal. |
| `parentId` | The UUID of a place on the site selects its direct children. `root` selects direct children of the site. |
| `status` | `active` selects active places and `archived` selects archived places. |
| `includeArchived` | When `status` is omitted, `1` includes both states. The default returns active places only. |

Filters are combined. A malformed `q`, `parentId` or `status` returns `400 VALIDATION_ERROR`. A parent on another visible site returns `422 CROSS_SITE_REFERENCE`. A missing or inaccessible parent returns `404 REFERENCE_NOT_FOUND`.

All roles with access to the site can read the collection, `GET /api/places/{id}` and `GET /api/places/{id}/history`. Site owners can create, rename, move and archive places. A `demo_user` can perform these operations on sandbox sites they can access. Editors can manage the site's assets and links for which they have write permission in the originating module.

`POST /api/places` creates a place. `PATCH /api/places/{id}` accepts `name`, `parentId`, an optional `reason` and, if sent, the current `siteId`. To move a subtree, send the UUID of a new active parent on the same site or send `parentId: null` to attach it directly to the site. A cycle returns `409 PLACE_CYCLE` and incompatible type order returns `422 PLACE_KIND_ORDER`. The move and its audit event are atomic. Repeating a PATCH with values already saved returns the current row without adding an event.

`POST /api/places/{id}/archive` sets the archive status and retains the place and its history. Active children or open asset positions on the place block the operation with `409`. Asset operations manage asset positions, tags and lifecycle state.

## Assets

### Write revisions and replay

`GET /api/assets` and `GET /api/assets/{id}` expose `revision` as a positive integer. New records and records present when the latest applied migration ran start at `1`. To update an asset, send the `revision` read from its record in the JSON body. `PATCH /api/assets/{id}` and the `move`, `install`, `replace`, `archive`, and `tag-transfer-proposal` commands accept this field. An invalid value returns `400 VALIDATION_ERROR`. A write to an asset in the register with an outdated revision returns `409 ASSET_REVISION_CONFLICT`. Reload the record before submitting the operation again. The server also accepts requests without `revision` from earlier clients.

A new accepted write advances the revision by one. Replacement and recording the first tag transfer proposal advance the revision of both linked records. Creation, update, installation, replacement, transfer and archive return the resulting revision. When a repeat of an existing proposal is accepted, the response and current revision are retained. The proposal response keeps the format described below.

Send a UUID in the `Idempotency-Key` header to make a creation or write replayable. The key remains required for `install` and `replace` and is optional on the other listed routes, including `POST /api/assets`. To retry, use the same user, route, key and body, including the original revision. After checking current write permissions, the server returns the saved HTTP status and body before checking the current revision, including after a later edit or archive. Responses saved before the migration may omit `revision`. Reusing a key for a different request returns `409 IDEMPOTENCY_KEY_REUSED`. JSON field order is immaterial.

The revision, asset data, affected positions or links, audit event and replay response commit in one transaction. A failed attempt leaves the key available. Archiving preserves the operational status, and a tag transfer proposal keeps the tags on their respective records.

### Tracked changes

`GET /api/assets/{id}/history` returns `200` with the asset’s audit events, including for archived assets, newest by recording time first. Viewers and verifiers read the same history as editors and owners, with read-only access. Editors can change assets when they have `assets_write` access. The `demo_user` role is limited to eligible memberships on sandbox sites. An absent or inaccessible asset returns `404 ASSET_NOT_FOUND`.

Each event contains `kind`, `actorName`, `recordedAt`, `effectiveAt`, `reason` and `changes`. `kind` is one of `create`, `update`, `install`, `move`, `replace`, `decommission`, `archive` or `proposeTagTransfer`. `actorName` is the author’s display name or `null` if unavailable. `recordedAt` is the UTC audit timestamp. `effectiveAt` contains the explicit installation or replacement time, the start of the transfer interval, or the server-assigned decommissioning or archive time. It is `null` when the event has no recorded effective time. `reason` is the recorded reason, when present. `changes` contains tracked register fields as `{ from, to }` pairs and may be empty. Position paths and replacement links are available in their respective card sections. The history can be empty for assets without events.

Asset module error responses include `message` in Italian or English according to the account preference, or according to `lang` or `Accept-Language` when no preference is set. Clients can continue to use `code` and `error`.

### Atomic installation

`POST /api/assets/{id}/install` installs a planned asset. It requires a UUID in the `Idempotency-Key` header and a JSON body with `placeId` (the UUID of an active place at the same site), `effectiveAt` (a UTC timestamp in `YYYY-MM-DDTHH:mm:ss.sssZ` format) and an optional `reason`. The timestamp must be at or before the current time. The server returns `200` with the updated asset and derives `installed_on` from the UTC date of the event.

When the place changes, the server closes the previous interval and opens the next at the same instant. It retains the open interval if the place is the same. It opens an interval if the asset has no position. The `installed` status, position, audit event and replay response commit in one transaction. A date incompatible with the open interval returns `409 POSITION_TIME_CONFLICT`. An asset in a state other than `planned` returns `422 ASSET_STATUS_TRANSITION`. An archived asset returns `409 ASSET_ARCHIVED`.

The same user may retry with the same key and input values to receive the original response, including after archiving, while they still have write access. Reusing a key for a different request returns `409 IDEMPOTENCY_KEY_REUSED`. Use the atomic command when installation and placement are part of the same event. `PATCH /api/assets/{id}` and `POST /api/assets/{id}/move` remain available to existing clients.

Site owners and editors with `assets_write` permission can modify assets. An owner can revoke an editor's permission in site settings or through `PUT /api/member-access`. The permission follows the default for ordinary access grants, which allows existing editors. Viewers and verifiers have read access. A `demo_user` can operate on eligible sandbox sites.

`POST /api/assets/{id}/archive` archives the asset and closes any open position interval in the register. The asset retains its operational status and tag. Decommissioning is a separate event. `GET /api/assets?siteId={siteId}&includeArchived=1` includes archived assets. `GET /api/assets/{id}` exposes `archived_at` and `statusHistory`, with `from`, `to`, `recordedAt` and `effectiveAt` (`null` when the effective instant was unavailable). `GET /api/assets/{id}/positions` also returns closed intervals and recorded paths. The collection's `asOf` filter applies to positions.

### Replacement with a successor

`POST /api/assets/{id}/replace` requires a UUID `Idempotency-Key` and a body of `{ successorId, effectiveAt, reason }`. The outgoing asset must be installed and in the register. Select another existing asset at the same site as the successor. It must be planned or installed, available and without a predecessor. `effectiveAt` uses the UTC format `YYYY-MM-DDTHH:mm:ss.sssZ`. It must be at or before the current time and after the open position began, and must not predate installation or a preceding replacement in the chain. `reason` is required and accepts up to 2000 characters.

The `200` response contains the updated outgoing asset with `successorId` and `effectiveAt`. The server commits the link, `replaced` status, position closure, audit event and replay response in one transaction. Each record retains its serial number and tag. Manage the successor's position and status through their respective commands. Replays follow the same rules as `/install`. Use `/replace` to transition from `installed` to `replaced`. `PATCH /api/assets/{id}` rejects that transition with `422 ASSET_SUCCESSOR_REQUIRED`.

`GET /api/assets/{id}` exposes `predecessor` and `successor` after archiving as well. Each link contains `{ id, tag, name, effectiveAt, reason, tagTransferProposal }`. A missing link is `null`, including for assets replaced before links were introduced. A successor on another visible site returns `422 CROSS_SITE_REFERENCE`. A missing or inaccessible reference returns `404 REFERENCE_NOT_FOUND`. An unavailable or already linked successor returns `409 ASSET_SUCCESSOR_INACTIVE` or `409 ASSET_SUCCESSOR_LINKED`, respectively.

`POST /api/assets/{id}/tag-transfer-proposal` takes the UUID of the predecessor in the register and the body `{}`. It records a separate proposal for the existing link and returns `200` with `{ status: "pending", tag, proposedAt }`, visible in `tagTransferProposal` on both asset records. The field is `null` until a proposal exists. Repeating the action returns the saved proposal. Tag transfer requires separate approval.

## Tasks

| Method | Path | Access | Notes |
| :-- | :-- | :-- | :-- |
| GET | `/api/tasks?site_id=&status=&kind=` | member | Optional filters; `siteId` is accepted too |
| POST | `/api/tasks` | owner/editor/verifier | Supports `Idempotency-Key`; `kind` is `ordinary` (default) or `corrective` |
| GET | `/api/tasks/{id}` | member | Includes the event history |
| POST | `/api/tasks/{id}/transition` | owner/editor/verifier | `{ to, note?, reason? }` |

`POST /api/tasks` accepts the names `executor` and `verifier` together with the identifiers `executor_id` and `verifier_id`: the names stay on the task as a readable reference, the identifiers link it to accounts and are the ones that count for permissions. With identifiers, review and reopening belong to the designated verifier or an owner; without identifiers — a task assigned by free name — only owners can do it. Executor and verifier must remain two different people by identifier too, otherwise the answer is `400 SEPARATE_PEOPLE_REQUIRED`. `GET /api/sites/{id}/assignable` is the list the creation form uses: active members only, without emails, for owners, editors and verifiers; `/members` stays reserved to owners and keeps the emails.

### Task locations

| Method | Path | Response |
| :-- | :-- | :-- |
| GET | `/api/tasks/{id}/location` | `200` with `{ area, current, history }`. `current` is the primary link or `null`. `history` contains ended links, newest first. |
| PUT | `/api/tasks/{id}/location` | `200` with the saved link. Send `{ placeId, assetId?, expectedLinkId? }`. |
| DELETE | `/api/tasks/{id}/location?linkId={linkId}` | `204` after ending the specified link. Returns `204` if that link has already ended. |

The API uses the UUID of the place and of the optional asset, both within the task’s site. New links require an active place and an available planned or installed asset if one is selected. The user can explicitly choose a place that differs from the asset’s position. Each link has its own UUID, version, author, timestamps and `recorded_path` as an array of `{ id, kind, name }` nodes. History includes the `removed` or `replaced` end action and resolves references with their current names and statuses, including archived references and closed tasks.

A PUT of the same pair returns the existing link. To guard against concurrent changes, use `expectedLinkId` with the current link UUID or `null` for an empty slot. A stale precondition returns `409 TASK_LOCATION_CHANGED`. DELETE targets the specified UUID even after a replacement. PUT and DELETE accept `Idempotency-Key`. Replaying the same request and key returns the original response. Reusing the key for a different request returns `409 IDEMPOTENCY_KEY_REUSED`.

`POST /api/tasks` accepts optional `placeId` and `assetId` fields and returns `location` when it creates a link. The task and link are created in one transaction. The `area` text and WBS reference remain independent. Clients that send only `area` continue to use the same contract. A new attempt with an archived place or unavailable asset returns `409 PLACE_ARCHIVED` or `409 TASK_LOCATION_ASSET_INACTIVE`, respectively. A visible reference from another site returns `422 CROSS_SITE_REFERENCE`. A missing or inaccessible reference returns `404 REFERENCE_NOT_FOUND`.

Listing requires site membership and access to the Tasks module. Owners and editors with module access can change links, as can `demo_user` in sandbox sites. The selector uses `GET /api/places` with `status=active` and the `q` search filter. The queue preserves `area`, WBS and the draft contents when references need correction before replay.

## Diary

| Method | Path | Access | Notes |
| :-- | :-- | :-- | :-- |
| GET | `/api/diary?site_id=` | member | Site entries; `siteId` is accepted too |
| POST | `/api/diary` | owner/editor/verifier | One entry per site/date/shift |
| PATCH | `/api/diary/{id}` | owner or editor during the current operational day | Corrects content with a required reason |
| GET | `/api/diary/{id}/versions` | site member with diary access | Previous snapshots, newest first |

`POST /api/diary` uses the site's time zone and cutoff. Omit `operational_date` and `shift` to have the server assign both when it records the entry. If you supply a date and omit the shift, the server assigns the current shift. To record a specific date and shift, send `operational_date` in `YYYY-MM-DD` format and `shift` as `day` or `night`. Any supplied `time_zone` and `day_cutoff_time` must match the site settings, otherwise the response is `400 VALIDATION_ERROR`. The entry records both settings when it is created.

A correction accepts one or more of `plan`, `actual`, `impediments` and `next_step`. Every correction requires `motivation` with at least 10 characters after trimming, otherwise it returns `400 MOTIVATION_REQUIRED`. The operational date is fixed. At the next cutoff in the site’s current time zone an editor loses permission to correct the entry. Each correction archives the previous snapshot with its author (`author_id`), timestamp (`created_at`) and reason (`motivation`).

Both lists accept `site_id` and `siteId`, because tasks and diary historically used the second name. An unexpected query parameter is rejected with `400 VALIDATION_ERROR` instead of being ignored: a mistyped filter never returns an unfiltered list.

## Project structure (WBS) and attendance (HR)

These areas are exposed **read-only**. Importing snapshots through dedicated endpoints is reserved to owners; the planning import in the interface also covers Time schedule and work days (see [planning export import](#planning-export-import)).

| Method | Path | Access | Notes |
| :-- | :-- | :-- | :-- |
| GET | `/api/wbs?site_id=` | member | Structure tree |
| GET | `/api/wbs?site_id=&flat=1` | member | Flat table |
| GET | `/api/wbs/{id}` | member | Node with immediate children |
| POST | `/api/wbs/import` | owner | Promotes a Time Schedule snapshot |
| GET | `/api/employees?site_id=` | member with `workforce_names` | Site employees |
| GET | `/api/employees/{id}` | member with `workforce_names` | Employee with their work days |
| GET | `/api/work-days?site_id=&employee_id=&from=&to=` | member with `workforce_names` | Attendance filtered by range |
| POST | `/api/employees/import` | owner | Promotes an attendance snapshot |

The snapshot import through `POST /api/employees/import` classifies the shift using the local start time and the site's cutoff. The operational date and times are kept as supplied by the source.

### Schedule baselines and freezes

The current schedule stays editable through the WBS routes above. Baselines and freezes are a separate evidence layer, append-only: no import creates or updates them, and a correction is always a new numbered revision. Reads require access to the `wbs` module; declarations are reserved to owners.

| Method | Path | Access | Notes |
| :-- | :-- | :-- | :-- |
| GET | `/api/sites/{siteId}/schedule` | member | Digest and item count of the current schedule, original baseline, latest baseline, latest freeze and change flags |
| GET | `/api/sites/{siteId}/schedule/baselines` | member | Revision history, oldest first |
| POST | `/api/sites/{siteId}/schedule/baselines` | owner | `{kind: "original", label?, motivation?}` or `{kind: "revised", supersedes_id, label?, motivation}` |
| GET | `/api/sites/{siteId}/schedule/baselines/{id}` | member | Metadata and captured items |
| GET | `/api/sites/{siteId}/schedule/baselines/{id}/export` | member | Reproducible canonical JSON, with `X-Content-SHA256` |
| GET | `/api/sites/{siteId}/schedule/freezes` | member | Freeze history, oldest first |
| POST | `/api/sites/{siteId}/schedule/freezes` | owner | `{cutoff_at, time_zone, baseline_id?, kpi_rules, motivation, supersedes_id?}` |
| GET | `/api/sites/{siteId}/schedule/freezes/{id}` | member | Metadata, referenced baseline and captured items |
| GET | `/api/sites/{siteId}/schedule/freezes/{id}/export` | member | Reproducible canonical JSON, with `X-Content-SHA256` |

The first baseline is `original` (revision 0) and there is one per site. Every later baseline is `revised`: a fresh copy of the whole current schedule, numbered in sequence, motivated with non-empty text and tied to the latest one in `supersedes_id`; branching revisions are refused. The snapshot keeps the captured values and does not depend on the current rows: editing the schedule afterwards does not touch the baseline, and the API reports `matches_current` for every baseline and freeze.

A freeze is a declaration by the owner recording the cutoff (`cutoff_at`, a UTC instant no later than the declaration), the IANA time zone, the referenced baseline with its revision, the KPI rules supplied by the project manager and the current items with their count and a SHA-256 digest. The first freeze has no predecessor; a correction points in `supersedes_id` to the latest freeze, receives the next number and a new snapshot, and the previous freeze stays readable and exportable as it was. The increment does not reconstruct the historical schedule and does not evaluate the KPI rules: it records them.

Baseline and freeze exports are pure functions of the declaration and its captured rows, with no generation timestamp and no current-schedule values: repeating the download returns identical bytes and SHA-256 even after later edits and imports. Dedicated codes: `SCHEDULE_EMPTY`, `BASELINE_EXISTS`, `BASELINE_REQUIRED`, `BASELINE_REVISION_CONFLICT`, `FREEZE_EXISTS`, `FREEZE_REVISION_CONFLICT`, `FREEZE_NOT_FOUND`. Today the feature is reachable through the API only: the dedicated interface panel is still missing.

### Hours summary and site attendance

| Method | Path | Access | Notes |
| :-- | :-- | :-- | :-- |
| GET | `/api/workforce/summary?site_id=&group_by=&from=&to=` | member with `bookings` | Source hours grouped by `company`, `day` or `period` |
| GET | `/api/workforce/presence?site_id=&date=` | member with `workforce_presence` | Scheduled attendance for one operational day |

Both endpoints require `site_id` as a UUID and valid dates in `YYYY-MM-DD` format. The summary requires `group_by`, `from` and `to`. The inclusive range must span 1 to 366 days. Invalid parameters return `400 VALIDATION_ERROR`.

The summary returns an array of `group_key`, `work_time`, `open_hours` and `booked_hours` values. The key is the company (or `null` if unavailable), operational date or `from/to` range. A source total is `null` if any work day in the group lacks that value. An empty range returns an empty array.

Attendance requires `date` and returns `first_name`, `last_name`, `company`, `shift`, `start_time` and `finish_time` for work days linked to employees. The response contains no employee IDs or worked-hour totals.

### Linking employees to the registry

Routes start at `/api/sites/{siteId}/people-reconciliation/workforce`. The resource links a workforce row to the site registry person, with the same shape as the other registry links: the link does not create an employment relationship and does not touch hours, attendance or certificates. Access requires both modules, **Named individuals and individual hours** and **Registry**, and an owner or editor role: verifiers and viewers receive `403 WORKFORCE_FORBIDDEN`, including on the lists. Activation and rollback stay reserved to the owner. This part is **API only**: the interface does not expose the commands yet.

| Method and path | Access | Data |
| :-- | :-- | :-- |
| `POST /previews` | owner/editor | `{ occurrences: [{ recordId, field: "person" }] }`, 1 to 50 |
| `POST /adoption` | owner | Enables the links for the site |
| `POST /batches` | owner/editor | `{ batchId, decisions: [{ recordId, field: "person", revision, decision }] }` |
| `GET /batches?recordId=…`, `GET /batches/{batchId}` | owner/editor | Recent history and detail with snapshots |
| `POST /batches/{batchId}/apply` | owner/editor | Applies the recorded decisions and returns the outcomes |
| `POST /batches/{batchId}/rollback` | owner | `{ reason }`, compensation and site-wide deactivation |

The only reconcilable field is `person`. For each row the preview returns the linked person and the registry candidates — active people whose name equals or starts with the row's name, up to 50 — plus the `revision` digest, the employee number, first and last name, company, team and supervisor, the row's provenance (workbook import or typed promotion) and the current link. Hire and expiry dates from the source stay out of the link and do not appear in the response.

Each entry in `decisions` requires `action`: `unresolved` with `reason`, `create` with `name` and `reason`, or `link` with `id` and `revision`; `link` requires no reason. `create` answers `409 WORKFORCE_PERSON_AMBIGUOUS` when an active person with the same normalised name already exists. Decisions require an owner to have activated reconciliation for the site: without activation the response is `409 RECONCILIATION_DISABLED`. If the source row changes after the preview the request answers `409 RECONCILIATION_STALE`; if the chosen registry person changes, the batch outcome is `conflicting` with code `WORKFORCE_PERSON_CHANGED`. Reusing the same `batchId` with the same content returns the previous receipt; an occurrence that changed after the decision needs a new preview.

`apply` writes the link and a `workforce_person_link` row to the audit registry; `rollback` removes the link. The link keeps the employee number and identifier as provenance, with no foreign key to the employee row. If a later import deletes the employee row, the link is kept with its provenance, the registry person is untouched and a new preview for that occurrence answers `404 RECONCILIATION_SOURCE_NOT_FOUND`. If the row's source identity changes, the link is no longer current, the occurrence reopens with its suggested candidates and the previous row stays in the history. The link does not change the workforce row: name, company and hours stay those of the import.

## Member–workforce mapping

The link between a site member — an account with a role — and a workforce employee is an explicit row declared by the owner, one member and one employee at a time: no name or e-mail matching, so a person with the same name is never linked by itself. Only the owner reads and writes; the interface does not expose the commands yet. The mapping feeds today the `own=1` filter of the progress list (see [Site progress](#site-progress)); the interface exposes neither the mapping nor the filter. Without a link a member has no "own activities" perimeter at all: the absence is the default, not an error.

| Method | Path | Access | Notes |
| :-- | :-- | :-- | :-- |
| GET | `/api/sites/{siteId}/member-workforce-links` | owner | Links of the site, with the member's name and e-mail and the derived crew |
| PUT | `/api/sites/{siteId}/member-workforce-links/{memberId}` | owner | `{ employee_id }`: creates the member's link; an already linked member answers 409, so changing the employee means removing and creating the link again |
| DELETE | `/api/sites/{siteId}/member-workforce-links/{memberId}` | owner | Removes the link |

The member must belong to the site: a member of another site answers `404 MEMBER_NOT_FOUND`, not a refusal that would confirm the other site. A member has one link and one employee answers to one member in the same site: a second link on either side answers `409 MEMBER_WORKFORCE_LINK_EXISTS`. An unknown member or link answers `404` (`MEMBER_NOT_FOUND`, `MEMBER_WORKFORCE_LINK_NOT_FOUND`).

The row has no foreign key to the employee: an HR promotion that deletes the workforce projection keeps the mapping as provenance. The crew is not copied: it is read from the workforce attribution for the same site and employee, and the crew fields are `null` when the employee row is gone or the stored attribution no longer matches the source's current identity and revision. Every write leaves an audit row with `entity_type` `member_workforce_link`; the entry is hidden from register readings not aimed at an owner.

## Document register

The site's document register is a strict module: every request requires access to the `documents` module, granted only through the explicit tick in **Module access**. Only owners and editors write; the demo role never writes in the register. A document or a revision of another site answers `404 DOCUMENT_NOT_FOUND` or `404 DOCUMENT_REVISION_NOT_FOUND`, not "forbidden".

| Method | Path | Access | Notes |
| :-- | :-- | :-- | :-- |
| GET | `/api/documents?site_id=&limit=` | member with `documents` | Most recent documents, each with every revision and the file metadata. `limit` is an integer from 1 to 500, default 100. |
| POST | `/api/documents` | owner/editor with `documents` | `{ site_id, number, title, category, issuer }`; `number` is unique per site, `category` is `drawing`, `procedure`, `instruction`, `report` or `other` |
| GET | `/api/documents/{id}` | member with `documents` | Document with revisions newest first and the state of each |
| POST | `/api/documents/{id}/revisions` | owner/editor with `documents` | `{ title?, note?, label?, supersedes_revision_id? }`; a blank title inherits the document title; `supersedes_revision_id` must be the current revision |
| POST | `/api/documents/revisions/{id}/attachment` | owner/editor with `documents` | `{ filename, content_type, data_base64 }`; same rules as a client message document: 10 MiB, closed list of types, declared type and extension must agree |
| GET | `/api/documents/revisions/{id}/attachment` | member with `documents` | Download the revision's file |
| POST | `/api/documents/revisions/{id}/issue` | owner/editor with `documents` | `{ note? }`; issues the revision |
| POST | `/api/documents/{id}/withdraw` | owner/editor with `documents` | `{ reason }` of at least three characters; the document stays readable and refuses new revisions |

A revision is never rewritten: the state (`draft`, `issued`, `superseded`) is derived from append-only events, and issuing records who did it and when without touching the revision row or the file of the revision it replaces. Issuing requires a file (`409 DOCUMENT_REVISION_FILE_REQUIRED`) and applies only to the revision with the document's highest sequence (`409 DOCUMENT_REVISION_OUT_OF_ORDER`); an already issued revision answers `409 DOCUMENT_REVISION_ALREADY_ISSUED`, and changing the file after issuing answers `409 DOCUMENT_REVISION_FROZEN`. A withdrawn document answers `409 DOCUMENT_WITHDRAWN` to any new revision, issuing or repeated withdrawal. A number already used on the site answers `409 DOCUMENT_NUMBER_EXISTS`, a revision label already used on the document `409 DOCUMENT_REVISION_LABEL_EXISTS`. The texts carry their own limits: number 120, title 300, issuer 200, label 60, notes and reason 2000 characters.

A revision's file lives in the attachments table with `entity_type` `document_revision`: same bytes in the object store, same 10 MiB limit and same list of types as client message documents, and it is also readable through the general [Attachments](#attachments) routes. The upload answers `413 ATTACHMENT_TOO_LARGE` or `415 UNSUPPORTED_MEDIA_TYPE` like the other attachment writes, and an issued revision accepts neither replacement nor deletion of its file.

The document list is not paginated beyond `limit`: whoever wants everything asks for the server's maximum, and a trimmed response is not presented as the whole register.

Every revision also carries `issuedByName`, the name of whoever issued it (the actor of the issued event, not the author of the draft): it stays `null` on a draft and when the name is no longer available.

## Site progress

Progress items imported from the site system are visible in the **Site progress** view. Imported fields stay read-only; step completion is recorded in the application or via API.

| Method | Path | Access | Notes |
| :-- | :-- | :-- | :-- |
| GET | `/api/site-progress?site_id=&wbs_id=&include_descendants=true&own=` | member | `wbs_id` selects the exact node by default. `include_descendants=true` also includes descendants in the operational hierarchy. `own=1` narrows the list to the caller's derived perimeter (see below); `own=0` is the default and covers the whole site. Any other value answers `400 VALIDATION_ERROR`. `X-WBS-Scope` is `all`, `exact` or `subtree`. `X-Total-Count` counts items in that scope. |
| GET | `/api/site-progress/{id}` | member | Item with `booked_hours` (sum of hours logged in the app), `planned_hours` and its steps |
| PATCH | `/api/site-progress/{id}` | owner/editor | `{ planned_hours }`: updates the planned hours only |
| POST | `/api/site-progress/import` | owner | Promotes a progress snapshot |
| GET | `/api/progress-types?site_id=` | member | Site progress types |
| POST | `/api/progress-types` | owner | Creates a type; step weights must total 100 |
| DELETE | `/api/progress-types/{id}` | owner | Deletes an unassigned type |
| PATCH | `/api/site-progress/{id}/progress-type` | owner | Assigns or removes a type (`progress_type_id`) |
| PUT | `/api/site-progress/{id}/steps` | owner/editor | `{ steps: [{ step_id, percent }] }`; appends a history record |
| GET | `/api/site-progress/{id}/declarations` | member in perimeter | The item's open declaration; outside the perimeter answers `404` |
| POST | `/api/site-progress/{id}/declarations` | owner/editor/site_manager/supervisor/verifier | `{ percent, note?, version? }`; `version` is required to redeclare and a stale or missing version answers `409 PROGRESS_DECLARATION_CONFLICT` |
| POST | `/api/site-progress/declarations/{id}/reconcile` | owner/editor/site_manager | `{ decision: "verified"\|"rejected", verified_percent?, note?, version }`; the author can never reconcile their own declaration |
| GET | `/api/site-progress/declarations/{id}/events` | member in perimeter | Append-only history: `declared`, `redeclared`, `verified`, `rejected` |
| GET | `/api/progress/curve?site_id=&from=&to=` | member with `progress` | Curve by section and calendar day |

Each item reports description, PLC area, section, progress and planned progress, delta, assignee, planned and actual dates, expected delay, `planned_hours`, `booked_hours` and the `has_files`, `has_notes`, `has_deviations` flags. When the item is linked to a WBS node, the response also includes the node's `wbs_code` and `wbs_description`; without a link both fields are `null`. The item is linked to a WBS node only when PLC area and section identify **a single** node; in every other case the item stays unlinked. `planned_hours` is a number or `null`; when it is `null`, earned value uses the hours of the linked WBS node, when present.

With `own=1` the list narrows to the caller's "own activities" perimeter. The perimeter is never stored: it is derived at read time from the member–employee link declared by the owner and from the crew the workforce attributes to that employee, and it contains the progress items whose WBS node carries a site task still assigned to that crew (a valid assignment and a task module with adopted reconciliation, a non-archived crew). The perimeter composes with the `site_id` and `wbs_id` filters: one more conjunct, not a second query. The behaviour is fail-closed: without a link, with the employee gone from the workforce projection, without a crew or with an archived crew the list is empty, never "the whole site". A crew change or a closed assignment changes the perimeter at the next read, with no copies to keep aligned. The filter affects reading the list and the count only: the item detail and the writes (planned hours, steps, declarations) are not filtered.

The list and item detail also return verification fields. Both counts cover the item's site and WBS node and are `0` for an item without a node.

- `verification_open_tasks` counts tasks with status `to_verify`.
- `verification_conflict` is `true` when the effective `progress_pct` is exactly `100` and `verification_open_tasks` is greater than `0`.
- `open_verifications` is the legacy count, which also includes tasks with `acceptance_state = 'declared'`.

The conflict depends on the `to_verify` status: formal acceptance (`acceptance_state = 'accepted'`) is a separate record and is not the criterion for the warning. `open_verifications` is not a count of formal acceptances.

A progress type is a list of steps with a weight. The weights must total **100**, otherwise creation is rejected with `WEIGHTS_NOT_100`. When an item has a type assigned, the returned progress is `computed` (weighted average of the steps); with no recorded step it is `0`, not the imported value. Every `PUT` inserts a row in `progress_entries`: the history is never rewritten and the curves are calculated from it.

`GET /api/progress/curve` groups recordings and timestamped planned dates by calendar day in the site's time zone. A value stored as a date alone keeps its original day. If `to` is omitted, the range ends on the current local date. If `from` is omitted, the range covers 90 days inclusive. The range can cover up to 400 days. Supply date bounds in `YYYY-MM-DD` format.

`PATCH /api/site-progress/{id}` accepts only `{ planned_hours }`, with a number between **0** and **1000000** or `null` to fall back to the WBS node hours. Any other field is rejected with `VALIDATION_ERROR`; access is reserved to site owners and editors.

The progress declaration stays distinct from the imported value and from verification: declared and verified each keep their own author, instant and note, and no write touches the imported or the planned progress. An item has a single declaration and the read returns at most one row, with the names of who declared and who verified. A new declaration returns the state to `declared` and clears the previous verification, because the new numbers have not been verified. Every note is at most 2000 characters. Reconciliation accepts `decision` `verified` with a mandatory `verified_percent` (0–100) or `rejected`, which does not accept `verified_percent` and requires a `note` of at least three characters: the rejection stores neither who gave it nor a percentage, author, instant and reason live only in the history. A declaration whose item was retired by an import stays readable with its history, but a verification answers `409 PROGRESS_DECLARATION_ITEM_RETIRED`, and a write outside the "own activities" perimeter answers `403 PROGRESS_DECLARATION_OUTSIDE_PERIMETER`. The history (`events`) orders events by version, each with the starting and ending percentage, author, instant, note and version.

`GET /api/site-progress/status?site_id=&stagnation_days=` derives, for every item of the site, the declaration state without a status column: `undeclared`, `declared`, `verified` or `rejected`, with `stagnating: true` when a declared or rejected item has not moved for more days than the `stagnation_days` parameter (default 14, non-negative). A verified item never reads as stagnant, because the verification is a decision that closed it. The response carries the declared percentage, the verified percentage, the consolidated percentage — the verified one only when the current version is verified, otherwise the declared one —, the author and instant of the declaration and of the verification, the version and the instant of the last activity. The reads follow the same perimeters as the declarations: owners, editors and site managers read the whole site, other roles only the items in their "own activities" perimeter, and an out-of-perimeter item answers `404` as if it did not exist. It is a read: the endpoint writes no status.

## Deviations

Deviations come from the planning import and the interface consults them read-only. On top of the imported projection an internal workflow separates declaring the work completed from independent verification: the effective status is `workflow_status` when it exists, otherwise the source status (`imported_status` in the response), and internal writes never overwrite the imported values.

| Method | Path | Access | Notes |
| :-- | :-- | :-- | :-- |
| GET | `/api/deviations?site_id=&status=&priority=` | member | Site list, with optional filters |
| POST | `/api/deviations` | owner/editor | Creates a deviation: `{ site_id, title, problem_description?, priority?, assigned_to?, due_date? }` |
| GET | `/api/deviations/{id}` | member | Detail with the explicit links (`links`) |
| POST | `/api/deviations/import` | owner | Promotes a deviations snapshot |
| POST | `/api/deviations/{id}/transition` | see below | Internal status change |
| GET | `/api/deviations/{id}/due-date` | member | Original and current due date, declaration and closure dates, extensions |
| POST | `/api/deviations/{id}/due-date/extensions` | owner/editor or member | `{ due_date, reason }`: formal extension or informal commitment |
| GET | `/api/deviations/{id}/aging?site_id=` | member | Days overdue on the current due date |
| GET | `/api/deviations/reconciliation?site_id=` | member | Checks on the site's dates |

The allowed statuses are `open`, `approved`, `in_progress`, `work_completed`, `closed`, `rejected`. An unknown or missing source status stays empty (`null`) and is counted during the import: it is never interpreted as `open`. Links point to `site_progress_item`, `work_day`, `task` or `diary`; the import neither creates nor deletes them on its own.

The internal transitions follow the graph: from `open` to `approved` (approve), `in_progress` (start) or `rejected` (reject); from `approved` to `in_progress` or `rejected`; from `in_progress` to `work_completed` with the work declaration; from `work_completed` to `closed` with the verification, or back to `in_progress`; from `closed` and from `rejected` back to `in_progress` with the reopen. Approving, starting and declaring are reserved to owners and editors; verifying, rejecting and reopening to owners and verifiers. Whoever declared the work completed cannot verify or reject the same deviation. `note` is required for declaration, verification and rejection, `reason` for the reopen; the body accepts `{ to, note?, reason? }`. The declaration records `declared_completed_date`, the verified closure records `internal_closed_date`: they are two distinct facts, and `closed_date` stays the imported value, never rewritten. A transition run on a status that changed meanwhile answers `409 INVALID_TRANSITION`.

Creating through the API requires the `deviations` module and the owner or editor role. `due_date` is optional: when missing, the deadline is the current day in the site time zone plus the site reference `deviation_due_days` in calendar days, an integer from 0 to 365 settable with `PATCH /api/sites/{id}` (0 means the deviation is due the same day). An explicit date always wins over the reference. The response is `201`, with the created row and `due_day`, the resolved calendar day.

Due dates are calendar dates (`YYYY-MM-DD`), not instants: the server stores them as the site's local noon, so a daylight-saving change does not move the day, and `due_date_day` keeps the explicit day even if the site time zone changes later. There is no working calendar: Saturdays, Sundays and public holidays count like any other day. The current due date lives on `due_date`; the original one is derived from the first entry in the extension ledger and is never rewritten. Every extension appends one row with the start day, the proposed day, a mandatory reason, the author and the instant: an extension by an owner or editor is authorised, moves the current due date and writes an audit event; another member with module access can record an informal commitment, which stays in the history with `authorised: false` without moving the due date. An extension without a reason is rejected with `400 VALIDATION_ERROR` and writes nothing. Later imports update the source projection but never overwrite an internally extended due date. `GET /api/deviations/{id}/due-date` returns `original_due_date`, `current_due_date`, `declared_completed_date`, `closed_date` (internal closure), `source_closed_date` (imported) and the `history` ordered by instant and identifier, with the author's name.

`GET /api/deviations/{id}/aging?site_id=` computes `days_overdue` on every call from the current due date and today in the site time zone: it is positive only past the due date, is `0` otherwise, and no counter is stored, so a time-zone change or a later reading cannot return a stale value. The figure is descriptive: it attributes no fault and decides nothing about whether an informal commitment was kept.

`GET /api/deviations/reconciliation` returns `counts` and `items`. `counts` holds the two checks — `closed_without_date` and `close_before_approval` — and `items` one row per finding, with `kind`, `id`, `deviation_no`, `title`, `official_status` and `disagreement_days`. Access to the `deviations` module is required and `site_id` is mandatory: if it is missing or not a UUID the response is `400 VALIDATION_ERROR`. The checks compare the imported official dates and do not look at the internal statuses; `disagreement_days` stays `null` when the distance cannot be calculated.

## Client communication

Client communications are formal messages recorded on the site: subject, plain-text body, language, recipients with a bucket (to, cc, bcc) and a free reference to the site activity. The **Client communication** view of the interface covers the list, composing, review, approval and sending (see [Client communication](../../moduli/comunicazione-cliente/)); the attached document and the text templates stay API only. The function has no module key: it authorises by site role, every member reads, owners and editors write, send and cancel.

| Method | Path | Access | Notes |
| :-- | :-- | :-- | :-- |
| GET | `/api/sites/{siteId}/client-messages` | member | List for the site, newest first |
| POST | `/api/sites/{siteId}/client-messages` | owner/editor | Creates a message in draft state |
| GET | `/api/sites/{siteId}/client-messages/{id}` | member | Detail with state and delivery summary |
| PATCH | `/api/sites/{siteId}/client-messages/{id}` | owner/editor | Partial update; replaces the recipient set |
| DELETE | `/api/sites/{siteId}/client-messages/{id}` | owner/editor, owner only when cancelled | Deletes the message and its history |
| POST | `/api/sites/{siteId}/client-messages/{id}/transition` | see below | `{ to, note?, version? }`: review-lifecycle state change |
| POST | `/api/sites/{siteId}/client-messages/{id}/send` | owner/editor | Optional `{ version? }`: sends an approved message, once only |
| POST | `/api/sites/{siteId}/client-messages/{id}/retry` | owner/editor | Optional `{ version? }`: retries only the recipients whose delivery was rejected |
| GET | `/api/sites/{siteId}/client-messages/{id}/events` | member | State history, oldest first |
| GET | `/api/sites/{siteId}/client-messages/{id}/deliveries` | member | Delivery summary and outcome per recipient |
| POST | `/api/sites/{siteId}/client-messages/{id}/attachment` | owner/editor | Uploads the message document (base64); draft or rejected only |
| GET | `/api/sites/{siteId}/client-messages/{id}/attachment` | member | Downloads the document |
| DELETE | `/api/sites/{siteId}/client-messages/{id}/attachment` | owner/editor | Removes the document; draft or rejected only |
| GET | `/api/sites/{siteId}/client-message-templates` | member | Site templates, defaults merged under overrides |
| PUT | `/api/sites/{siteId}/client-message-templates` | owner/editor | `{ code, locale, subject, body }`: creates or replaces a site template |

The review lifecycle starts at `draft` and admits only these transitions: from `draft` to `in_review` (owner/editor), from `in_review` to `approved` (owner only), from `in_review` to `rejected` (owner only, with a note of at least 3 characters), from `rejected` back to `draft` (owner/editor, for rework), and from `draft`, `in_review` or `rejected` to `cancelled` (owner/editor). An editor cannot approve: the reviewer is not the author's proxy. Every transition appends one row to the message's history and writes its audit event in the same transaction; a transition executed on a state changed in the meantime answers `409 CLIENT_MESSAGE_TRANSITION`.

An approved message is frozen: no transition leaves it, and editing or deleting it answers `409 CLIENT_MESSAGE_LOCKED`. A change means a new message. In `in_review` edits are refused with the same code, because the reviewer must see exactly what was sent for review, addressees included.

Sending requires the `approved` state and happens once: the first caller that takes the claim wins, the second receives `409 CLIENT_MESSAGE_ALREADY_SENT`. Delivery is one message per recipient, so a bcc address never appears in the other recipients' headers. The outcome is recorded per recipient: `accepted` (the mail service accepted the message), `unknown` (acceptance could not be proven) or `rejected` (refused) with the code in `last_delivery_error`; `delivered_at` is written only for an accepted recipient. The message summary is `accepted` only if every recipient was: a mixed result stays `rejected` at message level, while the recipient rows say which addresses went through. A delivery recorded as `rejected` or `unknown` is not an HTTP error: the response is `200` with the outcome recorded. There is no retry: a rejected or unknown delivery closes the message, and a process interrupted after the claim leaves the message in `sending`, neither sent nor sendable again. A later bounce is not tracked: the outcome records what the mail service accepted, not what the mailbox received.

Text templates are per site and per locale (`progress_update` and `deviation_notice` have built-in Italian and English defaults); a placeholder with no value stays visible in the text instead of disappearing. The delivery report is not a read receipt: it records the transport's acceptance, not a person's approval.

A message carries **one document**, and only while it is draft or rejected: once it goes to review, is approved or is cancelled the document freezes with the message, and a write answers `409 CLIENT_MESSAGE_LOCKED`. Upload and removal belong to owners and editors; reading to every member of the site, after approval too. The limit is **10 MiB** with a closed list of declared types: PDF, raster images (png, jpeg, gif, webp, tiff, bmp), plain text, csv and tsv, Office documents (doc, docx, xls, xlsx, ppt, pptx), OpenDocument (odt, ods, odp) and rtf. Executables, compressed archives and SVG are not allowed, and the declared type must match the file name's extension: a mismatch answers `415 UNSUPPORTED_MEDIA_TYPE`, an oversized file `413 ATTACHMENT_TOO_LARGE`. A second upload replaces the first in the same transaction, and the replaced bytes are deleted only after the commit. If a published or superseded handover revision references the document, replacing it or deleting the message answers `409 HANDOVER_REVISION_IN_USE` and the file stays readable. The upload advances the message's `version` — the document is part of what the reviewer approves — and the response carries the `message_version` to use for later writes. The document is part of the message's trail: the upload writes an audit entry on the message and every download a read. The same attachment is also readable through the general [Attachments](#attachments) routes with `entity_type=client_message`; provenance and evidence links do not apply.

Main errors: `404 MESSAGE_NOT_FOUND` for an unknown message or one belonging to another site, `409 CLIENT_MESSAGE_LOCKED` for a write the state freezes, `409 CLIENT_MESSAGE_TRANSITION` for a transition the lifecycle does not allow, `409 CLIENT_MESSAGE_NOT_APPROVED` for a send before approval, `409 CLIENT_MESSAGE_ALREADY_SENT` and `409 CLIENT_MESSAGE_DELIVERY_CONFLICT` for a second send or a claim held by another sender, `409 MESSAGE_CONFLICT` for a stale `version`, `503 MAIL_NOT_CONFIGURED` when the server has no mail service configured (refused before the claim). A `site_id` in the body that disagrees with the path answers `400 VALIDATION_ERROR` before the message is touched.

## Correspondence register

The correspondence register keeps the site's formal communications: RFIs, instructions, notices, letters and transmittals, incoming or outgoing. A transmission is a recorded fact — the channel, the registration timestamp, the optional effective instant asserted by whoever records it — not a claim that anything reached the counterparty: no route sends mail. Every route requires the `documents` module; only owners and editors write, every member with the module reads. Writes are online only: the client does not queue these operations offline.

| Method | Path | Access | Notes |
| :-- | :-- | :-- | :-- |
| GET | `/api/correspondence?site_id=&kind=&status=&due=&limit=&now=&due_soon_days=` | member with `documents` | Newest-first list. `kind` is one of `rfi`, `instruction`, `notice`, `letter`, `transmittal`; `status` one of `open`, `answered`, `closed`, `cancelled`. `due=overdue` or `due=due_soon` filters open entries that require an answer (window `due_soon_days`, 7 by default, up to 365); `now` moves the reference day for tests. `limit` runs from 1 to **500** (default 100) and the response stays an array, with no pagination headers: past the page the list is declaredly partial. |
| POST | `/api/correspondence` | owner/editor | Records an entry: `{ site_id, kind, number, subject, direction, counterparty, response_required, body?, due_date?, document_revision_id?, amends_correspondence_id?, recipients? }`. `recipients` is a list of `{ kind: "to"\|"cc", name, email? }`; a transmittal requires at least one `to` recipient. `due_date` is a calendar date `YYYY-MM-DD`; `document_revision_id` must be a revision already issued on the site. `amends_correspondence_id` links an entry to the previous one it amends. Creation writes the first `recorded` event. A duplicate number for the same kind answers `409 CORRESPONDENCE_NUMBER_EXISTS`. |
| GET | `/api/correspondence/{id}` | member with `documents` | Detail with recipients, listed documents, events, snapshots and attachments. An entry of another site answers `404`. |
| PATCH | `/api/correspondence/{id}` | owner/editor | Edits the head: `{ version, subject?, body?, counterparty?, due_date?, response_required? }`. Allowed only before the first transmission and outside terminal states: otherwise `409 CORRESPONDENCE_ALREADY_TRANSMITTED` or `409 CORRESPONDENCE_LOCKED`. A stale `version` answers `409 CORRESPONDENCE_CONFLICT`. |
| POST | `/api/correspondence/{id}/events` | owner/editor | `{ event, version, channel?, effective_at?, note? }`. `event` is `transmitted`, `answered`, `closed` or `cancelled`. `transmitted` requires `channel` (`email`, `pec`, `portal`, `handover`, `post`, `other`), happens once and writes the immutable snapshot; `answered` is allowed only when `response_required` is on and the status is `open`; `cancelled` requires a `note` of at least 3 characters. `effective_at` is an ISO instant **with an explicit offset** (for example `2026-01-31T09:30+01:00`), normalized to UTC: a value without an offset answers `400 VALIDATION_ERROR`. |
| POST | `/api/correspondence/{id}/transmittal-items` | owner/editor | Only on a transmittal (`409 CORRESPONDENCE_NOT_TRANSMITTAL` elsewhere): `{ version, items }` with `items` equal to a list of `document_revision_id` values (UUIDs, or objects `{ document_revision_id }`). The list is rewritten whole; every revision must exist and be already issued on the site (`409 CORRESPONDENCE_REVISION_NOT_ISSUED`), duplicates answer `400`. |
| POST | `/api/correspondence/{id}/attachment` | owner/editor | Uploads an attachment with `Idempotency-Key`, as for document revisions. Allowed only before transmission and outside terminal states. Limit **10 MiB**, accepted types as for documents. |
| GET | `/api/correspondence/{id}/attachments/{attachmentId}` | member with `documents` | Downloads an attachment. |
| DELETE | `/api/correspondence/{id}/attachments/{attachmentId}` | owner/editor | Deletes an attachment; blocked after transmission or closure. |

An entry's head is editable only until the first transmission or closure: events and snapshots are append-only, and the snapshot written with the transmission — content, recipients, the ordered list of transmitted documents and the attachment manifest — is immutable, with its `snapshot_hash`. A later integration is a new entry linked through `amends_correspondence_id`, never a rewrite. Every write carries the `version` it read and a stale one answers `409 CORRESPONDENCE_CONFLICT`: nothing is overwritten. The timeline keeps `recorded_at`, written by the server, distinct from `effective_at`, asserted by whoever records: a backdated value never rewrites the registration. Every action writes an audit entry (`correspondence`, `correspondence_snapshot`, `correspondence_transmittal_item`); an entry of another site always answers `404`, not `403`.

## NCR register

The NCR register keeps a site's nonconformities against the specified requirement. Four facts stay distinct: recording a response, accepting it, verifying the resolution and closing the report. Accepting a response is not verifying that the works were corrected, and closing an NCR is not contractual acceptance of the works. Every route requires the `quality` module, off by default; only owners and editors write — the demo role is excluded — and accepting, rejecting and verifying the resolution require the verification permission: owners and editors always have it, other roles when they carry the `verify` capability of the role templates.

| Method | Path | Access | Notes |
| :-- | :-- | :-- | :-- |
| GET | `/api/quality/ncrs?site_id=&status=&severity=&place_id=&asset_id=&limit=` | member with `quality` | Newest-first list. `status` is one of `draft`, `issued`, `response_recorded`, `response_accepted`, `resolution_verified`, `closed`, `cancelled`; `severity` one of `low`, `medium`, `high`, `critical`. `limit` runs from 1 to **500** (default 100). |
| POST | `/api/quality/ncrs` | owner/editor with `quality` | Creates a draft: `{ site_id, title, description, severity, source?, external_reference?, place_id?, asset_id?, responsible_company_id? , responsible_company_name?, document_revision_id? }`. `source` is `internal` (default), `external`, `client` or `audit`. The responsible company is a registry company or, in its absence, a required free-text name; the written name is the snapshot at the act and is never rewritten. `document_revision_id` must be an already issued revision of the site. The number is progressive per site, allocated atomically, with visible number `NCR-0001`; a collision answers `409 QUALITY_NCR_NUMBER_EXISTS`. An unknown place or asset answers `404`. |
| GET | `/api/quality/ncrs/{id}` | member with `quality` | Detail with responses, events and attachments. An NCR of another site answers `404`. |
| PATCH | `/api/quality/ncrs/{id}` | owner/editor with `quality` | Edits the draft: `{ version, title?, description?, severity?, source?, external_reference?, place_id?, asset_id?, responsible_company_id?/responsible_company_name?, document_revision_id? }`. Admitted only in the `draft` state: elsewhere `409 QUALITY_NCR_LOCKED`. A stale `version` answers `409 QUALITY_NCR_CONFLICT`. |
| POST | `/api/quality/ncrs/{id}/events` | owner/editor; the verification events require the verification permission | `{ event, version, note?, ... }`. `event` is `issued`, `response_recorded`, `response_accepted`, `response_rejected`, `resolution_verified`, `closed` or `cancelled`. `issued` requires title, description, severity and responsible company (`409 QUALITY_NCR_INCOMPLETE` elsewhere). `response_recorded` records an immutable response with a `disposition` (`rework`, `repair`, `replace`, `reject`, `use_as_is`, `other`) and a required note; `use_as_is` also requires `technical_authorization_ref`. `response_accepted` and `response_rejected` require the verification permission and act on the current response: the author of a response cannot accept it (`409 QUALITY_NCR_SELF_ACCEPT`), a rejection leaves it in history and returns the head to `issued`, so the corrected response takes the next sequence number. `resolution_verified` requires at least one evidence attachment (`409 QUALITY_NCR_EVIDENCE_REQUIRED`), `resolution_evidence_note`, and the author of the accepted response cannot verify (`409 QUALITY_NCR_SELF_VERIFY`). `closed` follows the verification and is reserved to writers; `cancelled` is admitted outside the terminal states and requires a note. |
| GET | `/api/quality/ncrs/{id}/responses` | member with `quality` | The list of responses with their sequence numbers. |
| POST | `/api/quality/ncrs/{id}/attachment` | owner/editor with `quality` | Uploads an attachment with `Idempotency-Key`, as for document revisions. Limit **10 MiB**, accepted types as for the documents. Refused from resolution verification onward with `409 QUALITY_NCR_EVIDENCE_FROZEN`: the evidence is frozen. Every upload advances the NCR's version. |
| GET | `/api/quality/ncrs/{id}/attachments/{attachmentId}` | member with `quality` | Downloads an attachment, also after closure. |
| DELETE | `/api/quality/ncrs/{id}/attachments/{attachmentId}` | owner/editor with `quality` | Deletes an attachment; blocked from resolution verification onward with `409 QUALITY_NCR_EVIDENCE_FROZEN`. |

Events are append-only and carry the author, the instant and the report's version; every act writes one audit row. An entry of another site always answers `404`, not `403`.

## WIR register

The WIR register (*work inspection request*) asks for a piece of work to be inspected and records the outcome of that inspection. It is neither a progress declaration nor contractual acceptance: the request names the inspected place and, when the specification matters, the issued revision of the document that describes the work. The inspection is a separate act, carried out by another person: whoever requests cannot inspect their own request. The **Work inspection requests (WIR)** entry in the interface exposes the list, creation, detail, inspection, closure and cancellation; the routes remain those below.

Every route requires the `quality` module, off by default. Creation, closure and cancellation belong to owners, editors and site managers; the inspection requires the verification permission (owners and editors always have it, other roles when they carry the `verify` capability), while files stay reserved to owners and editors.

| Method | Path | Access | Notes |
| :-- | :-- | :-- | :-- |
| GET | `/api/quality/wirs?site_id=&status=&place_id=&limit=` | member with `quality` | Newest-first list. `status` is one of `requested`, `passed`, `failed`, `closed`, `cancelled`; `place_id` filters by place. `limit` runs from 1 to **500** (default 100). |
| POST | `/api/quality/wirs` | owner/editor/site manager with `quality` | Creates the request: `{ site_id, title, description, place_id, external_reference?, asset_id?, document_revision_id?, itp_point_code?, itp_point_id?, supersedes_wir_id? }`. `place_id` is required (400 without it, `404 QUALITY_WIR_PLACE_NOT_FOUND` when the place does not exist). `document_revision_id` must be an already issued revision of the site (`409 QUALITY_WIR_REVISION_NOT_ISSUED` otherwise). `itp_point_code` is free text, recorded as written; `itp_point_id` links the WIR to an ITP point of the same site (`404 QUALITY_WIR_ITP_POINT_NOT_FOUND`, `409 QUALITY_WIR_ITP_POINT_MISMATCH` when place or revision do not match the point's) and feeds its `wirs` projection and hold release. The number is progressive per site, allocated atomically, with visible number `WIR-0001`; a collision answers `409 QUALITY_WIR_NUMBER_EXISTS`. A revision or a superseded WIR of another site answers `404`. |
| GET | `/api/quality/wirs/{id}` | member with `quality` | Detail with events and attachments. A WIR of another site answers `404`. |
| POST | `/api/quality/wirs/{id}/events` | `inspected`: verification permission; `closed` and `cancelled`: owner/editor/site manager | `{ event, version, note?, outcome? }`. `event` is `inspected`, `closed` or `cancelled` — `requested` is written at creation only (`409 QUALITY_WIR_TRANSITION` otherwise). `inspected` requires `outcome` (`passed` or `failed`) and a note; a failure requires a reason of at least 3 characters and may link `quality_ncr_id`, an existing non-cancelled NCR of the same site (`409 QUALITY_WIR_NCR_INVALID` otherwise). The requester cannot inspect their own request (`409 QUALITY_WIR_SELF_INSPECT`). `closed` is admitted only from `passed`. `cancelled` is admitted only from `requested` — after the inspection the record is evidence — and requires a note. A stale `version` answers `409 QUALITY_WIR_CONFLICT`. |
| POST | `/api/quality/wirs/{id}/attachment` | owner/editor with `quality` | Uploads an attachment with `Idempotency-Key`, as for the NCR register. Limit **10 MiB**, accepted types as for the documents. Admitted only while the request is `requested`: after the inspection `409 QUALITY_WIR_EVIDENCE_FROZEN`. Every upload or deletion advances the WIR's version. |
| GET | `/api/quality/wirs/{id}/attachments/{attachmentId}` | member with `quality` | Downloads an attachment, also after the inspection. |
| DELETE | `/api/quality/wirs/{id}/attachments/{attachmentId}` | owner/editor with `quality` | Deletes an attachment; only while the request is `requested`, otherwise `409 QUALITY_WIR_EVIDENCE_FROZEN`. |

Events are append-only and carry the author, the instant and the request's version; every act writes one audit row. A WIR of another site always answers `404`, not `403`.

## ITP points (Inspection and Test Plan)

**ITP points** are the site's inspection and test point register: `hold` (blocking) and `witness` (attendance) points. Every route requires the `quality` module, off by default. Every site member with the module can read; owners, editors and site managers create and update. Verification, rejection, release and waiver require the verification permission (owners and editors always have it, other roles when they carry the `verify` capability) and a person other than the creator (`403 ITP_POINT_CREATOR_EXCLUDED`). A point or event of another site answers `404 ITP_POINT_NOT_FOUND`.

| Method | Path | Access | Notes |
| :-- | :-- | :-- | :-- |
| GET | `/api/quality/itp-points?site_id=&status=&type=&site_progress_item_id=&limit=` | member with `quality` | Newest-first list. Also accepts `siteId` and `siteProgressItemId`. `status` is one of `planned`, `ready`, `verified`, `released`, `rejected`; `type` is `hold` or `witness`. `limit` runs from 1 to **500** (default 100). |
| POST | `/api/quality/itp-points` | owner/editor/site manager with `quality` | Creates a point: `{ site_id, code, type, title, acceptance_criteria, site_progress_item_id?, place_id?, document_revision_id? }`. `code` and `title` allow up to 120 and 300 characters, `acceptance_criteria` up to 20000. For a `hold`, `site_progress_item_id` is required; for a `witness` it is optional. The place must be active and belong to the same site; the document revision must exist on the same site. The point starts `planned`, version 1. |
| GET | `/api/quality/itp-points/{id}` | member with `quality` | Detail with `events` ordered by version and linked `wirs` (a read-only projection with status and instants). |
| PATCH | `/api/quality/itp-points/{id}` | owner/editor/site manager with `quality` | `{ version, code?, title?, acceptance_criteria?, place_id?, document_revision_id? }`. Edits only a `planned` point (`409 ITP_POINT_LOCKED` otherwise) and cannot change `site_id`, `type`, `status` or `site_progress_item_id` (`409 ITP_POINT_LINK_IMMUTABLE` for the latter). If the point has linked WIRs, place and revision cannot change (`409 ITP_POINT_LINK_HAS_WIRS`). A stale version answers `409 ITP_POINT_CONFLICT`. |
| GET | `/api/quality/itp-points/{id}/events` | member with `quality` | Append-only history, ordered by version. |
| POST | `/api/quality/itp-points/{id}/events` | `ready`/`notified`: owner/editor/site manager; verification, release, rejection and waiver: verification permission | `{ event, version, note? }`. `event` is `ready`, `notified`, `verified`, `released`, `rejected` or `waived`. A stale version answers `409 ITP_POINT_CONFLICT`, a disallowed transition `409 ITP_POINT_TRANSITION`. |

The point starts `planned` and advances through `ready` → `verified` → `released`. A `hold` can be rejected from `ready` with a note of at least 3 characters (`rejected`); a `witness` can be notified from `ready` (`notified`, status unchanged) or waived from `ready` (`waived`, with a note of at least 3 characters, moving it to `released` without verification). `verified`, `released`, `rejected` and `waived` are reserved to the verification permission and to someone other than the creator. Releasing a `hold` requires the latest linked WIR to be `passed` or `closed` (`409 ITP_HOLD_WIR_REQUIRED`); verification and rejection do not unblock progress. Every point and event writes an `itp_point` audit row in the same transaction.

An unreleased `hold`, even when `verified` or `rejected`, blocks progress declarations and redeclarations on the linked item with `409 ITP_HOLD_POINT_BLOCKING`; a `witness` never blocks. Events are append-only and carry author, instant, note and version.

## Punch list

The **punch list** records leftover work on a site place or asset. Every route requires the `quality` module. Every member with the module can read; owners, editors and site managers create and update. Verification, closure, rejection and failed verification require the verification permission and a person other than the resolver (`409 PUNCH_ITEM_RESOLVER_EXCLUDED`). An item of another site answers `404 PUNCH_ITEM_NOT_FOUND`.

| Method | Path | Access | Notes |
| :-- | :-- | :-- | :-- |
| GET | `/api/quality/punch-items?site_id=&status=&severity=&place_id=&asset_id=&responsible_team_id=&responsible_company_id=&limit=` | member with `quality` | Newest-first list. Also accepts `siteId`, `placeId`, `assetId`, `responsibleTeamId` and `responsibleCompanyId`. `status` is one of `open`, `in_progress`, `resolved`, `verified`, `closed`, `rejected`; `severity` one of `blocking`, `major`, `minor`. `limit` runs from 1 to **500** (default 100). An unknown parameter answers `400 VALIDATION_ERROR`. |
| POST | `/api/quality/punch-items` | owner/editor/site manager with `quality` | Creates an item: `{ site_id, title, description, severity, place_id \| asset_id, responsible_team_id \| responsible_company_id, requested_at? }`. `title` allows up to 300 characters, `description` up to 20000. Exactly one active place or asset and exactly one active team or company from the same site are required. `requested_at` is a UTC ISO instant with milliseconds; when absent the creation instant counts. The item starts `open`, version 1. |
| GET | `/api/quality/punch-items/{id}` | member with `quality` | Detail with `events` ordered by version. |
| PATCH | `/api/quality/punch-items/{id}` | owner/editor/site manager with `quality` | `{ version, title?, description?, severity?, responsible_team_id?, responsible_company_id? }`. Edits only an `open` item (`409 PUNCH_ITEM_LOCKED` otherwise); area, `site_id`, `status` and `requested_at` are immutable (`409 PUNCH_ITEM_AREA_IMMUTABLE` for the area). Exactly one responsible party between team and company remains. Downgrading severity from `blocking` to `major` or `minor` requires the verification permission. A stale version answers `409 PUNCH_ITEM_CONFLICT`. |
| GET | `/api/quality/punch-items/{id}/events` | member with `quality` | Append-only history, ordered by version. |
| POST | `/api/quality/punch-items/{id}/events` | `started`/`resolved`: owner/editor/site manager; verification, closure, rejection and failed verification: verification permission | `{ event, version, note?, resolution_note? }`. `event` is `started`, `resolved`, `verified`, `verification_failed`, `closed` or `rejected` (`created` only at creation). A stale version answers `409 PUNCH_ITEM_CONFLICT`, a disallowed transition `409 PUNCH_ITEM_TRANSITION`. |

The cycle is `open` → `in_progress` (`started`) → `resolved` (`resolved`, with a required `resolution_note` or `note` up to 5000 characters) → `verified` → `closed`. From `resolved`, `verification_failed` with a note of at least 3 characters returns the item to `in_progress` and clears the resolution; from `open` or `in_progress`, `rejected` with a note of at least 3 characters closes the item as `rejected`. `closed` and `rejected` are terminal. Whoever resolved the item cannot verify, close, reject it or fail verification. Events are append-only and carry author, instant, note and version; every write writes a `punch_item` audit row in the same transaction.

A `blocking` item in a non-terminal state (`open`, `in_progress`, `resolved`, `verified`) blocks release decisions and execution use on the exact same area with `409 PUNCH_ITEM_BLOCKING`; `major` and `minor` never block, and `closed` and `rejected` stop blocking. Area counts are returned by `GET /api/sites/{id}/handover/areas`: each area exposes `punch` with `open`, `blocking_open` and `by_severity` (`blocking`, `major`, `minor`), computed over non-terminal items only, and a boolean `blocked_by_punch`. Non-terminal items are those in `open`, `in_progress`, `resolved` and `verified`; area keys are `place:{id}` and `asset:{id}`.

## Weekly commitments and PPC

**Weekly commitments** tie a site task to a verifiable promise. Every route requires the `tasks` module. Reading and PPC are open to every site member with the module; writes follow the roles below. A commitment of another site answers `404 COMMITMENT_NOT_FOUND`; a module not granted `403 MODULE_FORBIDDEN`, an insufficient role `403 FORBIDDEN`.

| Method | Path | Access | Notes |
| :-- | :-- | :-- | :-- |
| GET | `/api/sites/{siteId}/commitments?week_start=&from=&to=&status=&limit=` | member with `tasks` | Read-only list. `week_start` must be a Monday `YYYY-MM-DD`; `from` and `to` go together and bound the promised day. A date filter always keeps proposals without a promised day. `status` is one of `proposto`, `preso`, `mantenuto`, `mancato`, `annullato`; `limit` runs from 1 to **500** (default 500). |
| POST | `/api/sites/{siteId}/commitments` | owner/editor/demo user with `tasks` | Proposes a commitment: `{ task_id, result, criterion, promised_day?, responsible_kind?, responsible_name? }`. `result` and `criterion` are required (up to 4000 characters); `responsible_kind` is `crew` or `company` and goes with `responsible_name` (up to 300). The task must belong to the same site and must not be a disposable demo task (`409 TASK_NOT_PERSISTENT`). Starts `proposto`, version 1. |
| GET | `/api/sites/{siteId}/commitments/{id}` | member with `tasks` | Detail with task fields (`task_title`, `task_status`, `task_company`), `deadline_at` when there is a promised day and `events` ordered by instant. |
| POST | `/api/sites/{siteId}/commitments/{id}/take` | non-viewer member with `tasks`; transcribing for others requires owner/editor/demo user | `{ promised_day, confirmation_form, taken_by_id?, result?, criterion?, responsible_kind?, responsible_name? }`. `confirmation_form` is `structured_confirmation`, `diary_entry` or `attachment`. Taking moves the status to `preso` and fixes the operating calendar. Unless repeated, the responsible party stays the proposal's or is derived from the task company. A distinct available verifier (`owner` or `verifier` with the `tasks` module) is required, otherwise `409 VERIFIER_NOT_AVAILABLE`. |
| POST | `/api/sites/{siteId}/commitments/{id}/outcome` | cancelling a proposal: author or owner/editor/demo user; cancelling a taken promise and recording an outcome: owner/verifier | `{ outcome, ... }` with `outcome` `mantenuto`, `mancato` or `annullato`. `annullato` requires `reason_code` (and `reason_note` or `reason` for `other` and `to_determine`) and closes proposals and taken promises. `mancato` is admitted only after the deadline (`409 NOT_YET_MISSED`) and requires `reason_code`. `mantenuto` requires `confirmed_by_id`, `confirmed_at` with `Z` or an explicit offset and `confirmation_source`, without changing `confirmation_form` (`409 CONFIRMATION_FORM_LOCKED`). |
| POST | `/api/sites/{siteId}/commitments/weeks/{week}/publish` | owner/editor with `tasks` | Publishes the week starting on Monday `YYYY-MM-DD`: `{}`. Freezes into a snapshot the `preso` commitments with a promised day in `[week, week+7)`. A second publication of the same week answers `409 WEEK_ALREADY_PUBLISHED`. Answers `201` with `{ id, site_id, week_start, week_end, version, published_by_id, published_at, item_count }`. |
| GET | `/api/sites/{siteId}/commitments/weeks/{week}/ppc` | member with `tasks` | PPC of the week (Monday `YYYY-MM-DD`), computed on the published snapshot and the current outcomes. |

Reason codes are `predecessor_incomplete`, `materials`, `equipment`, `crew_availability`, `access_permit`, `decision_information`, `interference`, `environmental`, `priority_change`, `insufficient_confirmation`, `to_determine` and `other`; `other` and `to_determine` require a note. A commitment deadline is the opening cutoff of the operational day after the promised day, with time zone and cutoff fixed when taken. `mantenuto` requires a confirmation attributed to a site member other than the verifier and the taker, not in the future and before the deadline (`409 CONFIRMATION_IN_FUTURE`, `409 CONFIRMATION_LATE`, `409 CONFIRMATION_NOT_ADMISSIBLE`). Whoever took the promise cannot close it. The `POST` writes for proposal, taking, outcome and publication accept `Idempotency-Key` and replay the same receipt.

PPC is `100 × numerator / denominator` on the frozen snapshot: the numerator counts `mantenuto` commitments with an admissible confirmation, the denominator every snapshot entry. A zero denominator is not a 100%: the answer has `status: "not_applicable"`, `applicable: false`, `percentage: null`. Without a published snapshot the answer has `published: false`, `status: "no_plan"`. If the week has ended and outcomes remain open, the answer is `409 WEEK_OUTCOMES_OPEN` with the count and identifiers of open outcomes; otherwise the status is `provisional` or `consolidated` (`provisional` also while the week has not ended). The answer also exposes `numerator`, `denominator`, `percentage`, `open_outcomes`, `cancellations` by code and `added_after_publication` (`total`, `open`, `kept`): commitments taken after publication stay manageable but outside the denominator.

## Time entries

Hours are also logged from the **Time entries** view. All three endpoints require both `bookings` and `workforce_names` in addition to the site roles below.

| Method | Path | Access | Notes |
| :-- | :-- | :-- | :-- |
| GET | `/api/time-bookings?site_id=&site_progress_item_id=&work_day_id=` | member | Site list, with optional filters |
| POST | `/api/time-bookings` | owner/editor | `{ work_day_id, site_progress_item_id, hours }` |
| DELETE | `/api/time-bookings/{id}` | owner/editor | Deletes a time entry |

Hours are a finite, non-negative number. Attendance and progress item must belong to the **same site** (`TIME_BOOKING_SITE_MISMATCH`), and the same pair has a single time entry (`TIME_BOOKING_DUPLICATE`).

## Cost impacts

| Method | Path | Access | Notes |
| :-- | :-- | :-- | :-- |
| GET | `/api/cost-impacts?site_id=&status=` | member | Site list, with status filter |
| GET | `/api/cost-impacts/{id}` | member | Detail with the linked deviations |
| POST | `/api/cost-impacts` | owner/editor/verifier | `{ site_id, title, deviation_ids, claim_amount?, settlement_amount? }` |
| POST | `/api/cost-impacts/{id}/transition` | owner/verifier | `{ to, result?, claim_amount?, settlement_amount? }` |

An impact always starts `open`, requires a title and **at least one deviation** of the same site. The statuses are `open`, `notification_sent`, `submitted`, `closed`; the allowed moves are `open → notification_sent`, `notification_sent → submitted`, `submitted → closed` and `open → closed`. Closing requires a result among `settled`, `dropped` and `rejected` and records the closing date; amounts can be updated during the transition.

## Purchase orders

**Purchase orders** record what the site ordered from a supplier, with one line per ordered item, and follow its execution. They are managed in the **Procurement** view (see [Procurement](../../moduli/logistica/)) and through the API. The `logistics` module is required and is off by default (see [Sites](#sites)), while site owners always have it. With the module granted, every site role reads, `viewer` included; owners and editors write. The demo sites contain two orders per site, with lines in the four line statuses.

| Method | Path | Access | Notes |
| :-- | :-- | :-- | :-- |
| GET | `/api/purchase-orders?site_id=&status=` | member with the `logistics` module | Site list in creation order; optional status filter |
| POST | `/api/purchase-orders` | owner/editor | `{ siteId, poNo, supplierName, orderedOn, notes? }`; answers `201` |
| GET | `/api/purchase-orders/{id}` | member with the `logistics` module | Order with its lines in `items`, in `lineNo` order |
| PATCH | `/api/purchase-orders/{id}` | owner/editor | `{ supplierName?, orderedOn?, notes? }` |
| POST | `/api/purchase-orders/{id}/status` | owner/editor | `{ status, note? }` |
| POST | `/api/purchase-orders/{id}/items` | owner/editor | `{ lineNo?, materialNo?, description, unit?, quantity, wbsId? }`; answers `201` |
| PATCH | `/api/purchase-orders/{id}/items/{itemId}` | owner/editor | Updates only the fields sent for the line |
| POST | `/api/purchase-orders/{id}/items/{itemId}/status` | owner/editor | `{ status }` |

`site_id` is required and must be a UUID; the list accepts that name only, not `siteId`, and an unknown status answers `400 VALIDATION_ERROR`. `poNo` is required, up to 80 characters and **unique within the site** (`409 PO_DUPLICATE_NUMBER`). `supplierName` is required up to 200 characters, `orderedOn` is a `YYYY-MM-DD` date, `notes` reaches 10000 characters and an empty string means `null`. An order starts `open` and with no lines; `PATCH` changes supplier, date and notes and ignores the other fields: number and status are not changed there.

On lines, `description` is required up to 500 characters, `materialNo` reaches 10000, `unit` 20, and `quantity` is positive, up to **999999999.999**, with at most three decimals. `lineNo` is a positive integer and unique within the order (`409 PO_DUPLICATE_LINE`); when missing it is the last number plus one. `wbsId` is optional and must belong to the order's site.

Order statuses are `open`, `template_generated`, `in_execution`, `completed` and `not_relevant`; line statuses are `open`, `in_execution`, `completed` and `not_relevant`. Line transitions are `open → in_execution`, `in_execution → completed` and the step to `not_relevant` from a non-final status; a final line no longer changes and answers `409 PO_STATUS_CONFLICT`. `executionStartedOn`, `completedOn` and `notRelevantOn` are written by themselves with the day of the step, in UTC.

The order status updates by itself when its lines change: `in_execution` if at least one line is in execution, `not_relevant` if all are not relevant, `completed` if all are final, otherwise it stays `open` — or `template_generated` if the order has already been through that status. From the status route the order moves to `template_generated` only from `open`, to `completed` only when every line is final and to `not_relevant` only when every line is not relevant; `in_execution` is not set by hand. A final order no longer changes status, and `closedAt` is written only by the explicit closure.

Order transitions accept an optional `note`, which ends up in `changes.note` of the audit row. There are no `DELETE` routes: an order and its lines are not deleted. Dedicated codes: `PO_NOT_FOUND` (404), `PO_ITEM_NOT_FOUND` (404), `PO_DUPLICATE_NUMBER` (409), `PO_DUPLICATE_LINE` (409), `PO_STATUS_CONFLICT` (409).

## Packages

A **package** groups the lines of one order into a shipping unit and records how much of each was packed: it is the step between the order and the shipment. It is also read and written from the **Procurement** view, **Packages** tab (see [Procurement](../../moduli/logistica/#packages)); the same data stays available here. The `logistics` module is required, as for orders; every site role reads, `viewer` included, and owners and editors write.

| Method | Path | Access | Notes |
| :-- | :-- | :-- | :-- |
| GET | `/api/packages?site_id=&purchase_order_id=` | member with the `logistics` module | Site packages in creation order; optional filter by order |
| POST | `/api/packages` | owner/editor | `{ siteId, purchaseOrderId, packageNo?, notes?, items }`; answers `201` |
| GET | `/api/packages/{id}` | member with the `logistics` module | Package with its packed lines in `items` |
| POST | `/api/packages/{id}/close` | owner/editor | Closes the package; no body |

`site_id` is required and must be a UUID; `purchase_order_id` narrows the list to one order. `packageNo` is optional, up to 80 characters and **unique within the order**: when missing, the service assigns the first free number in the form `PKG-001`, `PKG-002` and so on, counting only the numbers already in that form. A number already used answers `409 PACKAGE_DUPLICATE_NUMBER`. `notes` reaches 10000 characters.

`items` is required and holds at least one `{ purchaseOrderItemId, quantityPacked }`: each order line appears **once** in the package and `quantityPacked` is positive, up to **999999999.999**, with at most three decimals. The line must belong to the given order, otherwise the answer is `404 PACKAGE_ITEM_NOT_FOUND`. The sum of the packed quantities of a line, across **all** the order's packages, cannot exceed the ordered quantity: a larger total answers `400 PACKAGE_QUANTITY_EXCEEDED` and leaves no partial rows. The package starts `open`.

The first package that packs a still `open` line moves it to `in_execution` with the day of the operation as `executionStartedOn`; lines already started, completed or not relevant do not change, and an existing start date stays as it is. After the insert the order status is recomputed with the same rules as orders. `POST /api/packages/{id}/close` moves the package to `closed` and writes `closedAt`; closing it again answers `409 PACKAGE_STATUS_CONFLICT`. There are no `DELETE` routes: a package is not deleted. Every package, every packed line and the possible line status change leave a row in the [audit register](#audit-register). Dedicated codes: `PACKAGE_NOT_FOUND` (404), `PACKAGE_ITEM_NOT_FOUND` (404), `PACKAGE_DUPLICATE_NUMBER` (409), `PACKAGE_STATUS_CONFLICT` (409), `PACKAGE_QUANTITY_EXCEEDED` (400).

## Shipments

A **shipment** groups one or more packages and follows their journey, with the receipts of what arrives. It is also read and written from the **Procurement** view, **Shipments** tab (see [Procurement](../../moduli/logistica/#shipments)); the same data stays available here. The `logistics` module is required; every site role reads, `viewer` included, and owners and editors write.

| Method | Path | Access | Notes |
| :-- | :-- | :-- | :-- |
| GET | `/api/shipments?site_id=&status=` | member with the `logistics` module | Site shipments in creation order; optional status filter |
| POST | `/api/shipments` | owner/editor | `{ siteId, shipmentNo, carrier?, shippedOn?, expectedOn?, notes?, packageIds }`; answers `201` |
| GET | `/api/shipments/{id}` | member with the `logistics` module | Shipment with `packages` and `receipts` |
| POST | `/api/shipments/{id}/status` | owner/editor | `{ status, note? }` |
| POST | `/api/shipments/{id}/receipts` | owner/editor | `{ purchaseOrderItemId, quantityReceived, note? }`; answers `201` |

`shipmentNo` is required, up to 80 characters and **unique within the site** (`409 SHIPMENT_DUPLICATE_NUMBER`); `carrier` reaches 200 characters, `notes` 10000. `shippedOn` and `expectedOn` are optional `YYYY-MM-DD` dates. `packageIds` is required, with at least one package, each once: the packages must belong to the shipment's site (`400 SHIPMENT_PACKAGE_SITE_MISMATCH`) and a package can be in **one** shipment only (`409 SHIPMENT_PACKAGE_TAKEN`). The shipment starts `planned`.

The statuses are `planned`, `in_transit`, `arrived` and `received`, and they advance **one step at a time**: a jump or a step back answers `409 SHIPMENT_STATUS_CONFLICT`. The step to `arrived` writes `arrivedOn` with the current day; `received` requires at least one receipt already recorded. The transition accepts an optional `note`, which ends up in `changes.note` of the audit row.

**Receipts** record how much of an ordered line arrived: `purchaseOrderItemId` must be a line **contained in one of the shipment's packages** — a `package_items` entry of those packages —, otherwise the answer is `404 SHIPMENT_ITEM_NOT_FOUND`; a shipment already `received` refuses new receipts with `409 SHIPMENT_STATUS_CONFLICT`. In addition `quantityReceived` is **non-negative** — zero is allowed — up to 999999999.999 with at most three decimals, and `note` is optional. A receipt does not change the ordered line's status: it stays a shipment record and is read in `receipts`. There are no `DELETE` routes: a shipment is not deleted and a receipt is not cancelled. Dedicated codes: `SHIPMENT_NOT_FOUND` (404), `SHIPMENT_ITEM_NOT_FOUND` (404), `SHIPMENT_DUPLICATE_NUMBER` (409), `SHIPMENT_PACKAGE_TAKEN` (409), `SHIPMENT_STATUS_CONFLICT` (409), `SHIPMENT_PACKAGE_SITE_MISMATCH` (400).

## Tools

The tools register is the same one managed from the **Tools** view. Reading is open to every member of the site; writing to owners and editors.

| Method | Path | Access | Notes |
| :-- | :-- | :-- | :-- |
| GET | `/api/tools?site_id=&company=` | member | Site register; optional, exact contractor filter |
| POST | `/api/tools` | owner/editor | `{ site_id, name, code?, company?, status?, location?, notes? }` |
| PATCH | `/api/tools/{id}` | owner/editor | Updates only the fields sent |
| DELETE | `/api/tools/{id}` | owner/editor | Deletes the row |

`name` is required, 1 to 120 characters. `code`, `company`, `location` and `notes` are free text, up to 10000 characters, and may be `null`. The status is `available`, `in_use`, `maintenance` or `retired`; when omitted on creation it is `available`. The list is sorted by contractor, with rows without a contractor last, then by name. Deletion is **logical**: `DELETE` removes the row from the list, from the filters and from later reads, but keeps it in the [audit register](#audit-register).

### Linking to the company registry

Routes start at `/api/sites/{siteId}/people-reconciliation/tools`. Access requires both Tools and Registry. The simulated demo role keeps text-based CRUD in its demo environment.

| Method and path | Access | Data |
| :-- | :-- | :-- |
| `POST /previews` | owner/editor/verifier/viewer | `{ occurrences: [{ recordId, field: "company" }] }` |
| `POST /adoption` | owner | Activates company links for the site |
| `POST /batches` | owner/editor | `{ batchId, decisions: [{ recordId, field: "company", revision, decision }] }` |
| `GET /batches?recordId=…`, `GET /batches/{batchId}` | owner/editor | Recent history and detail with snapshots |
| `POST /batches/{batchId}/apply` | owner/editor | Applies recorded decisions and returns outcomes |
| `POST /batches/{batchId}/rollback` | owner | `{ reason }`, compensates the batch and disables links for the site |

The read-only preview returns a `revision` digest and suggestions for up to 50 occurrences. Each decision includes `action` and `reason`. For `link`, send `companyId`, `companyRevision` and `relationship`. For `create`, send `name` and `relationship`. `unresolved` records the reason. The `relationship` values are `owner`, `custodian` and `supplier`.

Reuse the same `batchId` UUID and content to retry an approval. Applying again returns the previous receipt. The result reports changed and conflicting occurrences for further review. With adoption enabled and Registry access, `GET /api/tools` includes `company_id`, `company_label`, `company_relationship` and `company_archived_at`. `company` and the exact contractor filter keep their original meaning.

## Certifications & training

Employee certifications are managed from the **Certifications & training** view. Reading is open to owners, editors and verifiers; writing to owners and editors. The `viewer` role has no access: certifications are personal records and the response is `403 CERT_FORBIDDEN`.

| Method | Path | Access | Notes |
| :-- | :-- | :-- | :-- |
| GET | `/api/certifications?site_id=&employee_id=&category=&status=&within=` | owner/editor/verifier | List with the computed status and days left |
| GET | `/api/certifications?site_id=&summary=1` | owner/editor/verifier | Only the counts by status and the total |
| POST | `/api/certifications` | owner/editor | `{ siteId, employeeId, name, category?, issuer?, issuedOn?, expiresOn?, outcome?, notes? }` |
| PATCH | `/api/certifications/{id}` | owner/editor | Updates only the fields sent |
| DELETE | `/api/certifications/{id}` | owner/editor | Deletes the row |

`site_id` is required on the list. The category is `qualification`, `training` or `other`; when omitted on creation it is `other`. The structured `medical` category is excluded from this release: creating or updating a certification with `medical` and filtering by it return `400 CERT_INVALID`; legacy medical rows are preserved in the database but excluded from the list, the summary and the expiring endpoint, and reads or writes on them answer `404 CERT_NOT_FOUND`. The status is `expired`, `expiring`, `valid` or `no_expiry` and is **computed**, not stored: `within` is the threshold in days for “expiring” (default **30**, from 0 to 365) and `days_left` is the difference in days between expiry and today, negative for expired certificates and `null` for certificates without an expiry date.

`name` is required, 1 to 120 characters; `issuer` allows up to 200 characters, `outcome` up to 500 and `notes` up to 2000. `issued_on` and `expires_on` are `YYYY-MM-DD` dates and the expiry cannot precede the issue date. The `employee_id` must belong to the site. Deletion is **logical**: the row leaves the lists, the counters and the details and stays in the [audit register](#audit-register). Dedicated codes: `CERT_INVALID` (400), `CERT_FORBIDDEN` (403), `CERT_NOT_FOUND` (404).

## HSE

> **Not in this release.** Specialised HSE is **outside the initial scope**: no preset, no per-member grant and no role, owner and demo user included, can enable the `hse` module. Every endpoint of this area and of the following sections (assets, inspections, catalogue, reconciliation) answers `403 MODULE_FORBIDDEN` for every role. Existing rows and audit entries stay stored in the database, with no deletion. The interface offers no navigation entry and a deep link to the view shows an explicit notice.

The HSE register is managed from the **HSE** view. Reading is open to owners, editors and verifiers; writing to owners and editors. The `viewer` role has no access: the response is `403 HSE_FORBIDDEN`. The register is separate from the other modules and feeds neither the Overview nor the report.

| Method | Path | Access | Notes |
| :-- | :-- | :-- | :-- |
| GET | `/api/hse-events?site_id=&type=&severity=&from=&to=` | owner/editor/verifier | Site events, most recent first; optional filters |
| GET | `/api/hse-events?site_id=&summary=1` | owner/editor/verifier | Only the counts by type, by severity and the total |
| POST | `/api/hse-events` | owner/editor | `{ siteId, occurredOn, type, severity, eventNo?, location?, personsInvolved?, measures?, notes?, deviationId? }` |
| PATCH | `/api/hse-events/{id}` | owner/editor | Updates only the fields sent |
| DELETE | `/api/hse-events/{id}` | owner/editor | Deletes the row |

`site_id` is required on the list. `occurred_on` is required on creation and is a `YYYY-MM-DD` date; `type` is `near_miss`, `accident`, `observation`, `inspection` or `external_visit`; `severity` is `low`, `medium` or `high`. The two types `inspection` and `external_visit` are the ones the application writes by itself when an HSE inspection is recorded (see [HSE inspections](#hse-inspections)): on write, with `POST` and `PATCH`, only `near_miss`, `accident` and `observation` are accepted, and any other value returns `400 HSE_INVALID`. The manual entry form offers the same three types, while the **Type** filter of the view offers all five.

The `summary=1` reply counts all five types: `by_type` always carries `inspection` and `external_visit`, at zero when the site has no inspections, together with `by_severity` and `total`. The **Total** counter in the view counts every row, including those born from inspections. `event_no` is optional, up to 120 characters, and **unique within the site** when present. `location` allows up to 200 characters, `measures` and `notes` up to 2000; `persons_involved` is an integer between 0 and 2147483647 and accepts no names. `deviation_id` is optional and must belong to the same site. The register holds no health data and has no relation to employees: it records facts, locations, measures and a count of people. Deletion is **logical**: the row leaves the lists, the counters and the details and stays in the [audit register](#audit-register). An `event_no` already used **stays reserved even after the row is logically deleted**: reusing it on another event returns `400 HSE_INVALID`, because the number identifies one event and must not move to another. Events accept images and PDFs: access, rules and the read trail are in [Attachments](#attachments). Every row of the list also carries `inspection_id` and `asset_id`: they are the inspection and the subject the row was born from, and are `null` for the three manual types. The interface uses them for the **Open the inspection** command; filters, ordering and the summary do not change. Dedicated codes: `HSE_INVALID` (400), `HSE_FORBIDDEN` (403), `HSE_NOT_FOUND` (404).

## HSE assets and the inspection catalogue

**HSE assets** are what the site has to inspect: tools, site works and personal protective equipment. They are created and edited from the **Inspections** view of the HSE section; deletion is API only. Owners, editors and verifiers read. Owners and editors write. The `hse` module is required, on reads and writes alike: a member excluded from the module receives `403 MODULE_FORBIDDEN`.

| Method | Path | Access | Notes |
| :-- | :-- | :-- | :-- |
| GET | `/api/hse/assets?siteId=` | member | Site list, without the deleted rows |
| POST | `/api/hse/assets` | owner/editor | `{ siteId, templateCode, name, code?, notes?, toolId?, active? }` |
| PATCH | `/api/hse/assets/{id}` | owner/editor | Updates only the fields sent |
| DELETE | `/api/hse/assets/{id}` | owner/editor | Deletes the row |
| GET | `/api/hse/inspection-templates?siteId=` | member | Catalogue of the templates for the site's jurisdiction |

`siteId` is required and must be a UUID. `templateCode` is required and must belong to the catalogue of the **site's jurisdiction**: a template from the other jurisdiction returns `400 TEMPLATE_JURISDICTION_MISMATCH`, an unknown or missing code `400 VALIDATION_ERROR`. `name` is required, between 1 and 200 characters and **unique within the site** after trimming: a name already in use returns `409 DUPLICATE_ASSET_NAME`. `code` allows up to 60 characters, `notes` up to 2000, and an empty string becomes `null`. `active` is a boolean and is `true` when missing. `toolId` is optional and must reference a non-deleted tool of the **same site**.

`kind` and `category` are not sent: if they appear in the body they are ignored, because they are **derived from the template**. `kind` is `tool`, `site_work` or `ppe`; `category` is the template's (`lifting`, `lifting_accessories`, `ppe`, `scaffolding`). The list is ordered by category and name, excludes deleted rows and enriches each row with `templateTitle` and `jurisdiction`.

Every row of the list also states where the inspection stands, with four computed fields: `lastInspectionOn` is the date of the latest inspection, `lastOutcome` its outcome (`pass`, `pass_with_notes` or `fail`), `nextDueOn` its due date; all three are `null` when the asset has never been inspected. `status` sums the situation up in one value, in this order: `never` when there is no inspection, `failed` when the last outcome is `fail`, `overdue` when `nextDueOn` is earlier than today, `due_soon` when it falls within the next **30 days** (today included), `ok` in every other case, a positive outcome without a due date included. The "latest inspection" is the one with the later date, then the later creation time, then the higher identifier; dates are compared on the server calendar. The four fields are on the list only: `GET /api/hse/assets/{id}` returns the row without them. Deletion is **logical**: the row leaves the lists and later reads return `404 HSE_ASSET_NOT_FOUND`, but it stays in the audit register; the name becomes available again for a new asset and, to free the constraint, the deleted row is renamed to `<name> (deleted <id>)`.

The catalogue returns `{ jurisdiction, templates }`, with only the families of the site's jurisdiction. Each template has `code`, `jurisdiction`, `kind`, `category`, `title`, `reference`, `intervalMonths`, `draft` and `items`, where each item has `code` and `label`: they are **visual checks**, not instrumental tests.

| Code | Jurisdiction | Family | Interval | Reference |
| :-- | :-- | :-- | :-- | :-- |
| `it_lifting` | IT | Lifting equipment | 24 months | D.Lgs. 81/2008, Allegato VII |
| `it_ppe` | IT | Personal protective equipment | 12 months | D.Lgs. 81/2008, Titolo III, Capo II |
| `it_scaffolding` | IT | Scaffolding | 3 months | D.Lgs. 81/2008, Titolo IV |
| `uk_lifting` | UK | Lifting equipment | 12 months | LOLER 1998 |
| `uk_lifting_accessories` | UK | Lifting accessories | 6 months | LOLER 1998 |
| `uk_ppe` | UK | Personal protective equipment | 12 months | PPE at Work Regulations 1992 |
| `uk_scaffolding` | UK | Scaffolding | 3 months | Work at Height Regulations 2005 |

Today every template is `draft: true`: they are drafts, not yet enabled. Every site role can read the catalogue; a site that does not exist returns `404 SITE_NOT_FOUND`, and reading leaves no rows in the audit register. Dedicated asset codes: `VALIDATION_ERROR` (400), `TEMPLATE_JURISDICTION_MISMATCH` (400), `DUPLICATE_ASSET_NAME` (409), `HSE_ASSET_NOT_FOUND` (404).

## HSE inspections

An **HSE inspection** records the outcome of the checks on an HSE asset on a given date. One inspection is one row, and every template item is a row of its own: the inspection keeps the label of each check as it was in the template on the day it was filled in, so a later change to the template cannot rewrite a past inspection. They are recorded from the subject page in the interface **Inspections** view (see [HSE](../../moduli/hse/#recording-an-inspection)) and through the API; they are read from the API and from the subject page, which shows state, history and individual checks (see [HSE](../../moduli/hse/#opening-a-subject-state-history-and-checks)). Owners, editors and verifiers read. Owners and editors write. The `hse` module is required, on reads and writes alike.

| Method | Path | Access | Notes |
| :-- | :-- | :-- | :-- |
| GET | `/api/hse/inspections?siteId=&assetId=` | member | Site list, most recent inspection date first |
| POST | `/api/hse/inspections` | owner/editor | `{ siteId, assetId, performedOn, performedBy, performerRole?, mode, outcome, notes?, nextDueOn?, items }` |
| GET | `/api/hse/inspections/{id}` | member | Inspection with the check items and the asset |

`siteId` is required and must be a UUID. `assetId` is required: the asset must belong to the same site and must not be deleted, otherwise the response is `404 ASSET_NOT_FOUND`. `performedOn` is required and is a `YYYY-MM-DD` date. `performedBy` is required, between 1 and 200 characters after trimming; `performerRole` is optional. `mode` is `internal` or `external`, `outcome` is `pass`, `pass_with_notes` or `fail`: both are required. `notes` is optional.

`items` must contain **every template item exactly once**: a missing or repeated item returns `400 INSPECTION_ITEMS_INCOMPLETE`, a code the template does not have `400 INSPECTION_ITEMS_UNKNOWN`, a `result` other than `ok`, `not_ok` or `na` `400 VALIDATION_ERROR`. `label` and `position` are not sent: the label and the order are the template's. One rejected check cancels the whole inspection: no partial rows and no audit entries are left behind.

`nextDueOn` is optional. When it is missing, the due date is the inspection date plus the template interval, with the day clamped to the last day of the month when it does not exist (31 January plus 24 months is 31 January; 31 August plus 6 months is 28 February, or 29 in a leap year). `nextOn` is accepted as an alias; if both arrive with different values the response is `400 VALIDATION_ERROR`. An explicit `nextDueOn` counts as a choice: to keep the date computed from the template, omit the field.

`GET /api/hse/inspections` requires `siteId`; `assetId` narrows the list to one asset and must belong to the same site. `GET /api/hse/inspections/{id}` returns the row with `items`, in template order, and the asset. An inspection stays readable after the logical deletion of the asset: it is site history, not a property of the asset.

Recording an inspection also writes a **row in the HSE register**: type `inspection` for an internal check, `external_visit` for an external one; severity `high` for a `fail` outcome, `medium` for `pass_with_notes`, `low` for `pass`; `occurred_on` is the inspection date, `location` the asset code (its name when the code is missing) and `notes` the asset name followed by the template title. The row leaves `event_no`, `persons_involved`, `measures` and `deviation_id` at `null`, is created in the same transaction as the inspection, writes its own audit entry, and its identifier comes back on the inspection as `hse_event_id`. An `hseEventId` sent in the body is ignored: the register is not attached to an event chosen by the client. If either write or either audit entry fails, nothing is left behind: no register row, no inspection, no check items.

Inspections are neither edited nor deleted: there are no `PATCH` or `DELETE` routes, and a correction is a new inspection. Dedicated codes: `VALIDATION_ERROR` (400), `INSPECTION_ITEMS_INCOMPLETE` (400), `INSPECTION_ITEMS_UNKNOWN` (400), `ASSET_NOT_FOUND` (404), `INSPECTION_NOT_FOUND` (404).

## Audit register

Every creation, edit and deletion of an HSE event, a certificate, a tool from the register or an HSE asset, every HSE inspection recorded, every write on a purchase order or one of its lines, on a package, on a shipment or on a receipt — and every change of a site's jurisdiction — leaves a row in the audit register, written in the same transaction as the write: if the write fails, no trail is saved. In addition, every download of an attachment on an HSE event or inspection leaves a `read` row: it is written outside the download, so if it fails the file is served anyway and the error stays in the logs.

| Method | Path | Access | Notes |
| :-- | :-- | :-- | :-- |
| GET | `/api/audit-events?site_id=&entity_type=&entity_id=` | owner/verifier | Rows, most recent first, paged with `limit` and `offset` |

`site_id` is required; `entity_type` is `hse_event`, `certification`, `tool`, `hse_asset`, `hse_inspection`, `purchase_order`, `purchase_order_item`, `package`, `package_item`, `shipment`, `shipment_receipt`, `wbs`, `site`, `progress_declaration`, `document` or `document_revision`, and `entity_id` is the identifier of the row to trace. For `site` the row concerns the site itself: `entity_id` is its identifier and `site_id` coincides with it, and the only change traced today is the jurisdiction change. For `purchase_order_item` the `entity_id` is the line's own and `site_id` is the order's site, because the line has none of its own. Rows with `entity_type` `wbs` record the creation, edit and archiving of project structure nodes, including changes brought by imports when the persisted row really differs: re-reading identical values produces no events. Reading them requires access to the `wbs` module: without it, filtering by that type answers `403` and the rows stay out of unfiltered lists too. General access follows the site role: owners and verifiers read, editors and viewers do not, even when they are the ones writing the traced rows. There are no write routes: the register is append-only and cannot be edited or deleted through the API. An HSE inspection produces two `create` rows: one with `entity_type` `hse_inspection` and one with `entity_type` `hse_event`, for the register row born with the inspection. No route edits or deletes an inspection, so no `update` or `delete` rows appear with `entity_type` `hse_inspection`. Purchase orders, lines, packages, shipments and receipts are not deleted either: no `delete` rows appear for those `entity_type` values.

Among audit rows, `workforce_person_link` rows tighten reading further: even between owners and verifiers, only a site owner holding both modules, **Named individuals and individual hours** and **Registry**, reads them. An explicit request from a verifier, or from an owner without the two modules, answers `403`; in unfiltered lists the rows stay excluded for anyone without that role and those modules.

Rows with `entity_type` `progress_declaration` record the creation and the updates of progress declarations. Reading them requires access to the **Site progress** module: without it, filtering by that type answers `403` and the rows stay out of unfiltered lists too. A verifier reads only the rows for items in their "own activities" perimeter: in unfiltered lists the out-of-perimeter rows stay excluded.

Rows with `entity_type` `document` and `document_revision` record creation, issuing, withdrawal and revision additions of the document register. The register is a strict module and its audit follows the same rule: reading them requires access to the `documents` module, without it filtering by those types answers `403`, and unfiltered lists exclude the document rows, so the register's titles and issuers never leave the module.

Each row carries `entity_type`, `entity_id`, `action` (`create`, `update`, `delete`, `read`), `at`, `actor` — the identifier of the user who wrote —, `actor_name` — the user's name, taken from the users table and `null` when the user is no longer present — and `changes`, a JSON object. On `create` it holds the filled fields of the created row; on `delete` the whole row as it was before; on `update` only the fields that changed, as `{ "field": { "from": …, "to": … } }`, without `id`, `site_id`, `created_at`, `updated_at` and `deleted_at`. On `read` it holds `{ "attachment": { "id": …, "filename": … } }`, with `entity_type` `hse_event` or `hse_inspection` and the `entity_id` of the event or inspection: it describes only the object opened, with no copy of the row and no data about people. The metadata list (`GET /api/attachments`) does not write a read. An edit that changes no field is still recorded, with empty `changes`. Purchase order transitions also write the `note` sent into `changes`, when there is one.

The interface uses the same endpoint in the **Latest changes** panel of the HSE, Certifications & training and Tools views, with `limit=20` and no `entity_id`; further pages are read with `offset`. Reads of HSE event attachments appear in the panel as the `read` action, with the file name; reads of inspection attachments do not, because the panel filters events, and are read with `entity_type=hse_inspection`.

Deletion is therefore **logical** for the four deletable types — HSE events, certificates, tools from the register and HSE assets: the row disappears from the lists, the counters and the details and later reads return the module's “not found” code, but it stays readable in the audit register. Legacy medical certificates excluded by H3-6d are the exception: their rows and audit entries stay stored, but those entries are excluded from every register read and count, filtered or unfiltered, pagination included. Dedicated codes of the register: `AUDIT_INVALID` (400) for a non-UUID identifier, an unknown `entity_type` or invalid filters.

## Handover dossier export

| Method | Path | Access | Notes |
| :-- | :-- | :-- | :-- |
| GET | `/api/sites/{siteId}/handover/dossiers/{id}/export` | site member | Exports a published or superseded revision as a verifiable ZIP package. Accepts `lang` and `revisionId` only. |

`lang` is `it` (default) or `en`; another value, an unknown query parameter or a duplicate parameter answers `400 VALIDATION_ERROR`. Optional `revisionId` is the UUID of the revision to export; when absent the dossier's current published revision is used. A draft or a dossier without a published revision answers `409 HANDOVER_REVISION_NOT_PUBLISHED`, a missing revision or one from another dossier `404 HANDOVER_REVISION_NOT_FOUND`, a missing dossier or one from another site `404 HANDOVER_DOSSIER_NOT_FOUND`. Without a valid session the answer is `401`; a non-member of the site receives `403`. Every site role, including `viewer`, can export.

The `200` response is `application/zip` (`Content-Disposition: attachment; filename="handover-dossier-{revision}-{lang}.zip"`), with headers `X-Export-SHA256` (manifest SHA-256), `X-Export-Generated-At` (ISO instant), `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`. The package uses store-only ZIP without ZIP64 and contains `manifest.json`, `dossier.json`, `summary.pdf` in the requested language, `attestations/{3-digit position}-{id}.json` for every attestation and `attachments/{attachmentId}/{filename}` for visible attachments. The ZIP comment carries `export_id` and `generated_at`, which stay outside `manifest.json`; with the same data and language the manifest and content are reproducible. `manifest.json` includes the revision, hash verification state (`verified`, `invalid`, `not_verifiable_in_selection`), files, missing attachments, excluded restricted references, attestation summary, release decisions and state events. References the caller cannot read or from another site are excluded and counted in `restricted_refs_excluded`, without identifiers. Attachment digests are recomputed and a mismatch is declared as `digest_mismatch` without blocking the export; an object missing from storage is listed among unavailable attachments. A transient storage error answers `503 STORAGE_UNAVAILABLE`.

The limits are **5000 references**, **200 attachments** and **256 MiB** of attachments in total: exceeding them answers `413 HANDOVER_EXPORT_TOO_LARGE` with `limit` and `resource` (`refs`, `attachments` or `attachment_bytes`), before streaming or writing the audit. Before sending the response the server writes a `read` audit row on the dossier; if the audit is unavailable it answers `503 AUDIT_UNAVAILABLE` without sending the package. The export is neither a digital nor a qualified signature and computes no release state.

## Exceptions

| Method | Path | Access | Notes |
| :-- | :-- | :-- | :-- |
| GET | `/api/exceptions` | authenticated | Read-only aggregator of seven rules, on the given site or on all accessible sites. No writes and no rows created. |

Query parameters: `site_id` (or `siteId`, UUID), `rule`, `urgency` (`critical`, `high`, `attention`), `limit` (1–500, default 200), `include_future_planned` (boolean `true`/`false`/`1`/`0`, default `false`) and thresholds `ncr_days` (1–365, default 7), `wir_days` (0–365, default 0), `punch_days` (0–365, default 0), `correspondence_days` (1–365, default 7), `commitments_days` (7–90, default 14) and `attendance_grace_minutes` (0–720, default 0). An unknown parameter, malformed UUID, unknown `rule` or `urgency` or out-of-range integer answers `400 VALIDATION_ERROR`. An inaccessible site answers `404 SITE_NOT_FOUND`. Without `site_id` the scope covers every accessible site of the caller.

The `200` response contains `computedAt`, `scope: { siteId, accessibleSiteCount }`, `allClear`, `partialData`, `summary: { total, byUrgency, evaluatedRules, unavailableRules }`, `sites` (id, code, name, operational day) and `rules`. Each rule has `id`, `module`, `status` (`ok`, `partial` or `unavailable`), `unavailableReason`, `threshold`, `freshness`, `count` (`null` when unavailable, never an invented zero) and `items`. Each item has `id`, `siteId`, `siteCode`, `siteName`, `ruleId`, `module`, `urgency`, `reference`, `title`, `status`, `ageDays`, `ageKind`, `occurredAt`, `expectedOwner`, `target` and `meta`. `partialData` is `true` when at least one rule is not `ok`; `allClear` is true only without partial data, with `total` zero and at least one rule evaluated. Rules without the module granted in any site of the scope are omitted, not counted as zero. Items are ordered by urgency, descending age, rule priority (`itp_hold_blocking`, `punch_blocking_open`, `wir_pending_inspection`, `ncr_open_overdue`, `correspondence_unanswered_overdue`, `attendance_missing_operational_day`, `commitments_missed_no_reason`), site code and identifier; `limit` trims the combined list and per-rule counts reflect the returned items.

The seven rules:

- `ncr_open_overdue` (`quality`): NCRs not `closed`/`cancelled` with age since creation of at least `ncr_days`; critical urgency for critical severity or age of at least twice the threshold.
- `wir_pending_inspection` (`quality`): `requested` WIRs with age since request of at least `wir_days`; critical when linked to a `hold` ITP point or at least 3 days old.
- `itp_hold_blocking` (`quality`): `hold` ITP points not `released` in an active state (`ready`, `verified`, `rejected`) or `planned` with a past or missing planned start; future planned points are excluded by default unless `include_future_planned=true`. Critical for `rejected`, `verified` or past planned start.
- `punch_blocking_open` (`quality`): non-terminal `blocking` punch items with age since request of at least `punch_days`; critical when `open`/`in_progress` for more than 3 days or when the area is in the latest issued revision of a dossier (published or superseded, not a newer draft).
- `commitments_missed_no_reason` (`tasks`): `mancato` commitments with promised day in the `commitments_days` window and no reason, `to_determine` or `other` without a note; if the window contains no commitment the rule is `unavailable` with `no_commitments_in_window`.
- `attendance_missing_operational_day` (`workforce_presence`): an operational day with no `work_days` rows after the grace period (`attendance_grace_minutes`) from the start of the operational day; if no promoted HR source or `work_days` history exists the rule is `unavailable` with `hr_source_not_configured`. High urgency when more than 4 hours have passed or the previous operational day also has no attendance.
- `correspondence_unanswered_overdue` (`documents`): `open` correspondence with response required; it counts a passed due date, or with no due date an age from transmission (outgoing) or creation (incoming) of at least `correspondence_days`; critical beyond twice the threshold or when the due date passed at least `correspondence_days` ago.

## Overview and assistant

| Method | Path | Access | Notes |
| :-- | :-- | :-- | :-- |
| GET | `/api/dashboard?site_id=` | member | Four indicators, earned value, deviations by status, progress by section, hours per week |
| GET | `/api/dashboard/layout?site_id=` | member | Personal layout: `widgets` and `custom` |
| PUT | `/api/dashboard/layout` | member | `{ site_id, widgets }`; saves the personal layout |
| DELETE | `/api/dashboard/layout?site_id=` | member | Restores the default layout |
| GET | `/api/report?site_id=` | member | Two tables and an earned value block: progress and deviations by macro-area |
| POST | `/api/assistant/chat` | member of a site with the assistant on and authorized | `{ site_id, messages, view, language }`; read-only answer with citations |

The dashboard computes values from the site tables: deviations by status, average effective progress by section (with planned), hours per week, claim amounts and the `earnedValue` block. The per-section average also includes items without a progress type, using their imported value.

The assistant answers in the requested language (`it` or `en`) and cites records with `family`, `id` and `label`. The site's timeout covers all provider calls and data lookups needed to answer. Before the budget and before any provider call the server verifies that the processing disclosure is valid, covered by the approved notice and equal to the authorization stored for the site; otherwise it fails closed without sending data and with no fallback to another provider, model, region, retention or version. Questions asking to evaluate, rate, compare or rank individual worker performance are refused without calling the provider.

| Response | Condition |
| :-- | :-- |
| `409 ASSISTANT_DISABLED` | The assistant is off for the site. |
| `409 ASSISTANT_AUTHORIZATION_REQUIRED` | Owner authorization is missing, or the disclosure is invalid or not covered by the approved notice. |
| `409 ASSISTANT_AUTHORIZATION_STALE` | The authorization no longer matches the disclosure or the resolved configuration. |
| `504 ASSISTANT_TIMEOUT` | The response deadline expired. |
| `503 ASSISTANT_NOT_CONFIGURED` | The model provider is missing from the server configuration. |
| `503 ASSISTANT_AUTH` | The provider rejected authentication. |
| `429 ASSISTANT_RATE_LIMITED` | A request limit was reached. |
| `502 ASSISTANT_UNAVAILABLE` | The provider could not be reached or returned an error or invalid response. |

The Overview layout is personal per user and per site. `widgets` is a list of 1 to 11 distinct identifiers from the fixed catalogue: four indicators (`kpi_open_deviations`, `kpi_booked_hours`, `kpi_open_claims`, `kpi_settled_claims`) and seven panels (`deviations_by_status`, `progress_by_section`, `hours_by_week`, `earned_value`, `priority_work`, `daily_pulse`, `journal_today`). Without a saved layout the answer is the default with `custom: false`; an empty list, duplicates or unknown identifiers are rejected with `400 LAYOUT_INVALID`.

`/api/report` returns the data of the printable report: `site` with `code` and `name`, `generated_at` in UTC, `progress`, `deviations` and `earnedValue`. Each `progress` row has `area`, `items`, `actual`, `planned` and `source` (`computed`, `imported` or `mixed`); each `deviations` row has `area`, `total`, `open`, `closed` and `by_status` with `{ status, count }`. Deviations are grouped by PLC area (`plc_area`, otherwise `Senza sezione`) and sorted by total descending; `closed` adds `closed` and `rejected`, while a missing status stays open.

`earnedValue` has `available` (false when planned hours are missing, with `reason: "NO_PLANNED_HOURS"`), `bac_hours`, `ev_hours`, `pv_hours`, `ac_hours`, `cpi`, `spi`, `items_total`, `items_without_hours` and `by_section` (with `section`, `ev_hours`, `pv_hours`, `bac_hours` and `cpi`). BAC is the sum of the planned hours of the items or linked WBS nodes; `EV = BAC × actual progress / 100`, `PV = BAC × planned progress / 100`, `AC` is the sum of hours logged in the app; `CPI = EV / AC` and `SPI = EV / PV`, `null` when the denominator is zero or missing.

The dashboard includes `workDays` (only `operationalDate` and `workTime`, preserving `null`) and `hoursCoverage`: full-period hours logged in the app (`appBookedHours`), time entry operational date bounds (`bookedFrom`, `bookedTo`), workday count (`workDays`) and days with source hours (`sourceWorkDays`). `sourceWorkTime` is a total only when every workday has source hours; otherwise it is `null`. `knownSourceWorkTime` sums known days only, or is `null` when none are known. Each week in `hours` exposes `hours` for display and `hoursExact` for calculations: the window total is the sum of `hoursExact` over the displayed weeks. These facts cover all site workdays, including days without time entries. Missing hours are never replaced with zero. The KPI keeps the last six available weeks; the full-period total and hours outside the window are shown separately. `earnedValue` calculations are unchanged and use all app bookings. Source hours do not prove that all hours have been booked.

## Import status

**Import status** is a read-only summary of the latest complete bundle per project scope: it is the same content as the **Import status** view (see [Import status](../../moduli/reporting/)). The server derives the scope from the session and ignores query parameters such as `site_id`.

| Method | Path | Access | Notes |
| :-- | :-- | :-- | :-- |
| GET | `/api/reporting/overview` | member with the `reporting` module in at least one site | `{ configured, scopes }`; no parameters |

`configured` is `false` when the server has no reporting database connection (`REPORTING_DATABASE_URL` missing or blank): the answer is still `200`, with `scopes` empty, and no query runs. With the connection configured, `scopes` lists one item per authorized scope: `scopeId`, `projectReference` (`null` when absent), `exportDate` (`YYYY-MM-DD` or `null`), `loadedAt` (ISO 8601 or `null`), `counts` with the six families `employees`, `work_days`, `time_schedule`, `site_progress_items`, `daily_logs` and `deviations`, `totalRows` and `qualityIssues`.

Scoped access uses the trusted site-to-scope links already configured for WBS, workforce, progress and deviation imports. The caller needs reporting access in every site linked to a scope, including when several import families reference it. If no scope qualifies, the response is `200` with an empty `scopes` array and the reporting database is not queried. Global access requires a current site owner role and the authenticated user ID in the server’s comma-separated `REPORTING_GLOBAL_OWNER_IDS` setting. It is disabled by default.

The counts are non-negative integers and `totalRows` is their sum. The answer contains no detail rows, source payloads or load identifiers. Scopes are sorted by project reference and identifier, and the read runs in a single `REPEATABLE READ READ ONLY` transaction, so metadata and counts describe the same load.

The route accepts `GET` only: other methods answer `404`. Without a valid session the answer is `401`; if the module is not allowed in any of the member's sites it is `403 MODULE_FORBIDDEN`; if the reporting database does not answer it is `503 REPORTING_UNAVAILABLE`, with a generic message and no error details. There are no import-status export or write routes.

## Planning export import

| Method | Path | Access | Notes |
| :-- | :-- | :-- | :-- |
| POST | `/api/import/preview` | owner/editor | `{ site_id, family, filename, data_base64 }`; writes nothing |
| POST | `/api/import/apply` | owner/editor | Same as above, plus `preview_token` |
| GET | `/api/import-mappings?site_id=` | owner/editor | One entry per family: `family`, `aliases`, `identity`, `custom`, `columns`, `required`, `fields` |
| PUT | `/api/import-mappings` | owner/editor | `{ site_id, family, aliases, identity }`; saves or replaces the mapping |
| DELETE | `/api/import-mappings/{family}?site_id=` | owner/editor | Removes the saved mapping and returns to the defaults |
| GET | `/api/import/template?family=` | authenticated user | xlsx template for the family: canonical headers and one example row |

`family` is `employees`, `work_days`, `time_schedule`, `site_progress_items`, `deviations` or `daily_log`. The file is an xlsx up to **20 MiB**, sent in base64. The preview returns the `added`, `updated`, `unchanged`, `removed`, `rejected` counts, samples of rejected rows and a `preview_token` valid for **15 minutes**. The application checks that file, family, rows and mapping match the preview; missing rows are never deleted and the applied `removed` count is always zero.

`GET /api/import/template` returns an xlsx file (`application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`, downloaded as `SiteAssistant-<family>-modello.xlsx`) with a single sheet: the first row holds the canonical headers of the family, the second an example row with made-up values. It needs no `site_id` and neither reads nor writes site data: any authenticated session is enough, whatever the role. A missing or unknown family is rejected with `400 UNKNOWN_FAMILY`. The response is `Cache-Control: private, no-store`.

The mapping is per site and family and also applies to API calls: `aliases` maps each field to a list of alternative headers, `identity` lists in order the fields that identify the row. Aliases must be unique, non-empty and at most **80 characters**; `identity` must contain at least one field, without duplicates. An invalid mapping is rejected with `MAP_INVALID`; an alias and a canonical column disagreeing on the same field with `AMBIGUOUS_COLUMNS`. If the mapping changes after the preview, confirmation is rejected with `PREVIEW_MISMATCH` (409).

## Attachments

Attachments on **tasks, diary, deviations, HSE events and HSE inspections** can also be uploaded from the interface; for sites they stay API only. Removal is API only. `entity_type` is `task`, `diary`, `site`, `deviation`, `hse_event`, `hse_inspection` or `client_message`; an HSE event must exist and not be deleted, an HSE inspection must exist. For a client message the rules of the [Client communication](#client-communication) section apply: one document, 10 MiB, a wider list of types, writing reserved to owners and editors only while the message is draft or rejected.

| Method | Path | Access | Notes |
| :-- | :-- | :-- | :-- |
| POST | `/api/attachments` | owner/editor | Upload a file (base64) |
| GET | `/api/attachments?site_id=&entity_type=&entity_id=` | member; for `hse_event` owner/editor/verifier | Attachment metadata |
| GET | `/api/attachments/{id}` | member; for `hse_event` owner/editor/verifier | Download the bytes |
| DELETE | `/api/attachments/{id}` | owner/editor | Delete |

Attachments on an HSE event follow the register's rules: the HSE module is required and reading is open to owners, editors and verifiers; upload and deletion stay with owners and editors. A deleted event hides its attachments: the list does not return them and the download answers `404 HSE_NOT_FOUND`. Attachments on an HSE inspection follow the register’s role matrix and require the HSE module; upload and deletion also stay with owners and editors, and the list returns them only when the inspection exists in the same site. Every download of an HSE attachment — on an event or an inspection — writes a `read` row in the audit register, with the file id and name; if the write fails the download still works. The optional description in the upload form only feeds the warning in the interface: it is neither sent nor saved.

Files up to **15 MiB** are accepted, images or PDF only (`UNSUPPORTED_MEDIA_TYPE`, `ATTACHMENT_TOO_LARGE`). Upload and deletion are reserved to owners and editors; reading to all members, with the HSE exception above. Before registering the attachment the application reads the stored bytes back and compares the checksum: if it does not match, the file is removed and the response is `502`.

### Evidence provenance and links

For `task`, `diary`, `site` and `deviation`, `POST /api/attachments` requires `provenance: { "source": "file", "reason": "Installation check"}`. `source` (1–80 characters) is the declared origin and `reason` (1–1000) records the reason or phase. The interface distinguishes the file picker from the camera picker (`file`, `camera`). The server records `uploaded_by` from the session and `created_at` in UTC. Metadata for older files returns `provenance: null` when provenance was unrecorded. An incomplete new upload returns `400 ATTACHMENT_PROVENANCE_REQUIRED`.

An upload can include `location: { placeId, assetId }` with at least one active UUID from the same site. An explicit place can differ from the asset position, for example for a photo taken in the workshop. An asset-only link has an empty recorded path. With no explicit context, a new attachment on a task with a current location keeps the path already recorded on the task. For older files, reads use the task location valid at upload or its first recorded location if the upload predates it.

| Method | Path | Response |
| :-- | :-- | :-- |
| GET | `/api/places/{id}/evidence`, `/api/assets/{id}/evidence` | Array of visible attachments, each with `uploader_name` and a `locations` array of links to the record, including historical links |
| GET | `/api/attachments/{id}/location` | Object with `current`, `history` and `inherited`. `inherited` exposes readable context for older files |
| PUT | `/api/attachments/{id}/location` | Creates a revision with `placeId`, `assetId` and optional `expectedLinkId`. Pass an expected revision of `null` to check that there is no current link |
| DELETE | `/api/attachments/{id}/location?linkId={linkId}` | Ends the specified revision and returns `204` even if it had already ended |

Revisions expose the ID, version, `source` (`attachment` or `task`), `place_id`, `asset_id`, `recorded_path`, link time and author, any end event, and resolved references with current names and statuses. Archiving, installation and replacement keep the recorded path and file readable from the original record. Physical deletion of a file retained in history returns `409 ATTACHMENT_EVIDENCE_IN_USE`.

Reads on both cards and downloads enforce site membership and permissions on the owning module, including for viewers and verifiers. An explicit place-only link requires an owner or an eligible demo user. An explicit asset link, with an optional place, requires a write role and the `assets_write` permission, plus write access to the owning module. Demo users operate within their own sandbox.

To repeat `POST` or `PUT` after a lost response, send the same `Idempotency-Key` UUID and the same data. The server checks permissions and returns the saved response. Reusing the key for a different request returns `409 IDEMPOTENCY_KEY_REUSED`. A stale expected revision returns `409 ATTACHMENT_LOCATION_CHANGED`. A fresh request with an archived place or unavailable asset returns `409`. Cross-site references return `422` when visible to the user and `404` when inaccessible.

## Request limits and pagination

Every request to `/api/` consumes a one-minute sliding-window limit: **600 requests per minute per authenticated session** and **60 per minute per network address** for anonymous requests. The four authentication routes (`/api/auth/login`, `/api/auth/forgot`, `/api/auth/password`, `/api/auth/request`) have their own limiter and do not consume the general one. Past the limit the response is `429 RATE_LIMITED` with a `Retry-After` header in seconds; `X-RateLimit-Remaining` says how many requests are left in the window. The values are changed with the `RATE_LIMIT_USER_PER_MIN` and `RATE_LIMIT_ANON_PER_MIN` variables.

All counters are in memory and **per Node process**, cleared by a restart. The supported deployment is one Node process per application instance; there is no shared cross-worker or cross-instance budget and no database or Redis limiter. Multi-process or multi-instance operation needs external reverse-proxy limiting or a separate future implementation mandate, which is not implemented.

The **tasks**, **diary**, **deviations**, **site progress**, **time entries** and **audit register** lists accept `limit` (default **50**, maximum **200**) and `offset` (default 0). Non-integer or out-of-range values are rejected with `400 VALIDATION_ERROR`. The response stays an array; the total, the applied limit and the offset arrive in the `X-Total-Count`, `X-Limit` and `X-Offset` headers. The application asks for 200 rows on the views that load the whole list, so no view loses records.

## Errors

Error responses include the fields `{ "error": "message", "code": "CODE" }`. The most common codes: `VALIDATION_ERROR` (400), `INVALID_CREDENTIALS` (401), `FORBIDDEN` (403), `NOT_FOUND` (404), `DUPLICATE_SITE_CODE` and `DUPLICATE_DIARY` (409), `INVALID_TRANSITION` (409), `SEPARATE_PEOPLE_REQUIRED` (400), `NOTE_REQUIRED`/`REASON_REQUIRED` (400), `TIME_BOOKING_DUPLICATE` (409), `WEIGHTS_NOT_100` (400), `TOOL_INVALID` (400), `TOOL_FORBIDDEN` (403), `TOOL_NOT_FOUND` (404), `CERT_INVALID` (400), `CERT_FORBIDDEN` (403), `CERT_NOT_FOUND` (404), `HSE_INVALID` (400), `HSE_FORBIDDEN` (403), `HSE_NOT_FOUND` (404), `PO_NOT_FOUND`/`PO_ITEM_NOT_FOUND` (404), `PO_DUPLICATE_NUMBER`/`PO_DUPLICATE_LINE`/`PO_STATUS_CONFLICT` (409), `AUDIT_INVALID` (400), `FILE_TOO_LARGE` (413), `LINK_EXPIRED` (410), `MAP_INVALID` (400), `AMBIGUOUS_COLUMNS` (400), `PREVIEW_MISMATCH`/`PREVIEW_EXPIRED` (409), `ATTACHMENT_TOO_LARGE` (413), `UNSUPPORTED_MEDIA_TYPE` (415), `RATE_LIMITED` (429), `MAIL_NOT_CONFIGURED`/`MAIL_UNAVAILABLE` (503), `PRIVACY_NOTICE_UNAVAILABLE` (503), `PRIVACY_NOTICE_REACK_REQUIRED` (409), `PRIVACY_CONSENT_REQUIRED` (409), `PRIVACY_NOTICE_CHANGED` (409), `PRIVACY_NOTICE_ACKNOWLEDGEMENT_REQUIRED` (400), `ASSISTANT_NOT_CONFIGURED` (503), `WEBAUTHN_NOT_CONFIGURED` (503), `LAST_CREDENTIAL` (409, last passkey without a usable password fallback), `AUTH_REQUIRED` (401).

:::note
The API does not expose an OpenAPI schema: the tables above are the current contract. For the full data schema see `database/README.md` in the repository.
:::
