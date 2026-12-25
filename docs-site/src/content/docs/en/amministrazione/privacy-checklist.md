---
title: Deployment privacy checklist
description: A verifiable readiness method distinguishing current SiteAssistant capabilities, configuration tasks and gaps before handling real data.
---

> **Not a certificate.** This checklist helps the organisation operating an installation evaluate its deployment. Completing it does not itself prove legal compliance. The project neither promises nor operates a public environment by default: a hosted demo, where an operator runs one, is operated by the operator who offers it and accepts synthetic data only; do not upload real personal or contractual data.

## Record each decision

For every control, document an **owner, result, evidence, date, corrective action and sign-off**. Suggested results: *verified*, *needs work*, *not applicable with justification*, *not verified*. The absence of a button in the application does not cancel a legal obligation.

## Before processing real data

| Area | Question to resolve | Evidence to retain |
| --- | --- | --- |
| Purposes and responsibilities | Who determines purposes? What are the roles of clients, principal contractors, subcontractors and suppliers? | Responsibility map and relevant agreements. |
| Applicable law | Which countries and processing activities are involved? Could more than one law apply? | Dated legal assessment and references. |
| Data inventory | What is stored in each module, free-text field, image or PDF? Who can be identified? | Inventory by category, source and recipient. |
| Lawful basis and transparency | What justifies each purpose? Are appropriate notices provided? Is an additional condition needed for health data? | Purposes/bases register and notices. |
| Data minimisation | Are names, clinical details and photographs necessary? Can a less detailed status suffice? | Module-specific data entry rules. |
| Access | Do site/module permissions match actual entitlements? Have external users and owners been tested? | Permission tests, including exports and attachments. |
| Hosting and services | Who operates database, object storage, email, geocoding, AI, reporting and backups? Which services are required for enabled functions? | Data flow diagram and supplier inventory. |
| AI assistant | Does `ASSISTANT_DISCLOSURE_JSON` state provider, model, region, categories, retention, usage and version? Does one `services` row of the approved notice cover provider and region? Did the owner read and authorize it before activation? | Disclosure, authorized fingerprint, acknowledgement record and independent contract/DPA verification. |
| Transfers | Can suppliers or administrators access data from other countries? | Regions, agreements, safeguards and documented assessment. |
| Retention | What periods and deletion methods apply to records, sessions, audit, attachments, exports, browser cache and backups? | Retention plan with executed, tested controls. |
| Individual rights | How are relevant records located, collected, corrected, restricted or erased, where applicable? | Request handling procedure and trial results. |
| Security and incidents | How are incidents detected, communicated and recovered from? Is the [personal data breach procedure](../violazioni-dati/) approved? | Incident plan, breach register, logs, backup and restore tests. |
| DPIA | Does the processing create risks requiring a data protection impact assessment? | Screening and DPIA where required. |
| Production approval | Does the actual installation match the approved design? | Signed go/no-go record with known limitations. |

## Current limitations that require explicit treatment

**Retention.** Certain imported payloads have documented retention settings, but the available housekeeping script is **not scheduled automatically**. The reviewed version has no general retention or deletion mechanism covering all application records, sessions, audit logs and backup copies. The deploying organisation must set and demonstrate its own operational retention controls.

**Invitations and permissions.** SiteAssistant records the recipient email, inviter identity, language, any proposed site and role, delivery results and invitation and permission audit events. The mail service receives the address and the single-use link, valid for **72 hours** (`server/token-links.mjs:4`, checked on 2026-12-20): the 30-day retention cleanup is not link validity. The database stores the hash. Expiry, revocation and use invalidate the link. Records and audit remain available after these events. Set retention periods for these records, email providers, logs and backups. This feature schedules no automatic deletion.

**Password recovery and abuse limits.** The mail service receives the recipient address and reset bearer link in the fragment; the stored grant contains only the hash and mail starts after commit, with no delivery guarantee or automatic retry. The `password_reset.delivery_failed` and `password_reset.delivery_unknown` events contain only an outcome code, not the address, token or URL; include them in the auth-event retention assessment. Rate limits are local to one Node process and are not shared: the supported deployment is one process per instance, while multiple processes or instances require external reverse-proxy limits or a separate future implementation mandate that is not implemented.

**Erasure and rights requests.** Some entities can be permanently deleted, some are only hidden while remaining in audit history, and others cannot be edited or deleted through normal application functions. There is no complete person-specific export or cross-system erasure workflow. Until such features are implemented and tested, appropriately authorised administration procedures and, where necessary, technical changes are required. Assess the applicable legal exceptions individually rather than promising automatic deletion.

<!-- claim:storage-quarantine -->
**Account restriction.** Account restriction (`restrict`/`unrestrict` from the CLI, `users.restricted_at` and `users.restriction_reason` columns) is a reversible technical control on a single user account: it blocks sign-in, sessions, password reset and site and module authority while preserving data, passwords, passkeys, memberships and permissions; it requires a reason, refuses demo accounts and protects the last enabled and unrestricted owner. It is not deletion or pseudonymisation, does not erase data from devices or backups, and does not cover registry people, employees/workers or contacts without an account: those need separate procedures and assessments, not a compliance claim.

**Offline devices.** Signing out removes the offline copy and the service-worker data cache. If changes are queued, signing out does **not** delete them: it quarantines them on the device, which stays locked for that user. The quarantine lasts at most 30 days: the remaining time is shown on the lock screen, with a command to discard them immediately. Scopes quarantined by earlier versions get one final 30-day retention period at the first reopening. Quarantined changes can be recovered or discarded only after signing in again with the same account. On expiry, reopening the app deletes that scope's queue, copy and data cache from the device; expiry applies only when the app reopens the offline data on the device, and it does not wipe a disconnected device from the server. Server session revocation is sent when the connection returns. Sync queued changes before signing out to avoid quarantine.

**Health data and free text.** The structured medical-check category is excluded from Certifications & training; free text, outcomes, notes and attachments in any module can still identify people or disclose health information, and no feature inspects file or text content to detect it. Do not upload medical reports, diagnoses or medical documents. Restrict such information until necessity, lawful basis, authorisations, retention and tested processes are in place.

**Permissions.** Four fixed roles and per-module controls are available, but a site's `owner` **is not restricted by module-access switches** and can access every module on that site. There are no field-level permissions. Review carefully who receives the `owner` role; technical visibility does not establish a legal right to access data.

**Versioned notice and acknowledgements.** The operator or controller declares `notice.changeClass` (`editorial`, `non_substantial`, `substantial`, `new_consent`) and an optional bounded `notice.changeSummary` in configuration; the class is an operator policy, not a legal approval. A missing or unknown class is treated as `substantial` and fails closed. `editorial` and `non_substantial` do not block use; `substantial` blocks data APIs with `409 PRIVACY_NOTICE_REACK_REQUIRED` until the signed-in person confirms the current version with an explicit checkbox; `new_consent` stays separate and is not recorded as a generic acknowledgement: it requires specific, revocable consent through `POST /api/privacy/consent`, with `notice.consent` metadata (version and purpose declared by the operator or controller) that fails closed when missing or invalid. Data APIs stay blocked with `409 PRIVACY_CONSENT_REQUIRED` until an active grant exists for the current version and purpose; withdrawal restores the block. Consent metadata is operator policy, not a legal approval or a declaration of compliance. Sign-in, sign-out, session, notice, password change and recovery, health and static files remain reachable. Versions, acknowledgements and consent decisions live in append-only tables and change no roles, sites or data. Configuration does not replace the controller's legal assessment.

<!-- claim:per-site-ai -->
**AI and external suppliers.** The AI assistant is not required for a basic installation. When enabled, it sends prompts and returned record data to its model provider; the key is read from `ASSISTANT_API_KEY` (the legacy `DEEPSEEK_API_KEY` is only a fallback), and with it `ASSISTANT_BASE_URL` is required: without that endpoint the request fails and sends nothing. The **DeepSeek** default endpoint remains only for installations using `DEEPSEEK_API_KEY`. A different compatible endpoint can be configured. Per-site activation requires a server-side processing disclosure in `ASSISTANT_DISCLOSURE_JSON` (provider, model, verified region, data categories, retention, usage and notice version): the owner sees these fields before enabling, must acknowledge them explicitly, and the enable control stays disabled when the server reports the configuration ineligible; an already enabled site without an authorization or with a stale one shows the missing or stale status and stays blocked until the owner authorizes it again. The check is server-side, before the budget and before any provider call: if the disclosure is missing or not covered by the approved notice, if the authorization is missing or mismatched, or if chat is not authorized, the answer is `409` with `ASSISTANT_AUTHORIZATION_REQUIRED` or `ASSISTANT_AUTHORIZATION_STALE` and no data leaves. Any change to provider, model, region, categories, retention, usage, notice version or resolved configuration (endpoint origin, model, routing) invalidates the authorization until a new acknowledgement; there is no automatic fallback to another provider, model, region, retention or notice version. The declaration is an operator attestation read by the software, not independent verification of the provider contract, data processing agreement (DPA), actual region or notice. The assistant also refuses requests to evaluate, rate, compare or rank individual worker performance before calling the provider. It can be disabled for the whole instance with `ASSISTANT_INSTANCE_DISABLED=1`, or by removing the key from the server configuration and restarting the service. Each site has its own assistant switch, off by default, which its owner can change; there is no per-user switch. Assess the provider, data categories, purpose, international transfers and retention **before** using it with personal data. SMTP and object storage may involve third parties; address search is disabled by default (`GEOCODE_PROVIDER=off`): no external request leaves the server unless the operator explicitly selects a provider, and `GOOGLE_MAPS_API_KEY` alone does not activate anything. With `GEOCODE_PROVIDER=nominatim` it sends the address text and the server User-Agent to **Nominatim** (OpenStreetMap data); with `GEOCODE_PROVIDER=google` and `GOOGLE_MAPS_API_KEY` it sends the address query and the key to **Google Maps** (not the browser IP); `google` without a key fails closed as `off`; there is no automatic fallback between the two. Site, task and diary functions work without search; `GEOCODE_PROVIDER=off` makes no external requests.

**Exports.** Selected views offer CSV and browser print functions; a separate evidence-register CSV export (`GET /api/sites/{site_id}/evidence-export`) is also available within its data and module scope. None is a complete site-wide export or a person-specific export.

## M6 — Controller roles and contacts

The maintainer who only publishes code is not a controller, processor or DPO for the data of independent installations. Before publishing an instance privacy notice, verify:

- [ ] the controller's identity and contact details;
- [ ] any genuinely appointed DPO;
- [ ] supervisory authority;
- [ ] legal bases;
- [ ] rights channels and languages;
- [ ] separation between the controller's privacy contact and the technical/product/security contact;
- [ ] any DPA where a provider processes personal data on the controller's behalf, including merely storing it (managed database, object storage, backups);
- [ ] absence of `controller_to_confirm` cells in the published text.

The templates to complete are in the repository, outside the published manual: [Italian template](https://github.com/AS76/SiteAssistant/blob/main/docs-site/templates/titolare-privacy.md) and [English template](https://github.com/AS76/SiteAssistant/blob/main/docs-site/templates/titolare-privacy.en.md).

## Configuration preflight

**Before using real data**, run `npm run privacy:check -- --strict` in the installation's repository and resolve every `fail` and `warn`. The check reads the configuration and the approved notice; it does not verify providers, contracts, backups or proxy logs. A green run is not a legal attestation. See the [privacy preflight](https://github.com/AS76/SiteAssistant/blob/main/docs/privacy-preflight.md).

## Go/no-go decision

An installation can only be assessed against the **actual data and features in scope**. If a necessary personal-data control is missing, the organisation can limit the module or data, introduce a verified administrative/technical procedure, or postpone real-data use until the requirement is met.

Do not label a gap “compliant because it is the customer's responsibility”: an organisation's legal responsibilities do not make missing technical capabilities adequate by default.

## Related guides

- [Privacy and responsibilities](../privacy-responsabilita/)
- [Italy / EU](../privacy-italia-ue/)
- [United Kingdom](../privacy-uk/)
- [Personal data breach procedure](../violazioni-dati/)
- [Technical cookie policy](../cookie-policy/)
- [Data assistant](../../guida/assistente-ai/)

*Project methodology, 20 November 2026. The technical statements on this page are checked by the repository test `tests/docs-privacy-claims.test.mjs`, not pinned to a commit: a commit identifier goes stale with every code change. Seek jurisdiction-specific professional advice where needed.*
