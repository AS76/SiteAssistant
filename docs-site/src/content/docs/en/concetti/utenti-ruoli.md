---
title: Users and roles
description: The per-site roles, how accounts are created and how memberships are managed.
---

Permissions in SiteAssistant are **per site**, not global: the same person can be `owner` on one site and `viewer` on another. Without membership, the site does not exist for that user.

## The roles

| Capability | owner | editor | verifier | viewer |
| :-- | :-: | :-: | :-: | :-: |
| View sites, tasks and diary | Yes | Yes | Yes | Yes |
| Create and move tasks | Yes | Yes | Yes | No |
| Record a contribution for today or the previous seven days | Yes | Yes | Yes | No |
| Record a contribution for an older date | With a reason | No | No | No |
| Correct a diary entry | Any entry | Own entries within seven days | Own entries within seven days | Own entries within seven days |
| View diary version history | Yes | Yes | Yes | Yes |
| Verify or reopen | Yes* | No | Yes* | No |
| Manage site members | Yes | No | No | No |
| Create new sites | Yes | No | No | No |
| Import a planning export from the interface | Yes | Yes | No | No |
| Import snapshots through dedicated endpoints — API only | Yes | No | No | No |
| Assign a progress type to an item | Yes | No | No | No |
| Record step completion | Yes | Yes | No | No |
| Declare the progress of an item | Yes | Yes | Only within the "own activities" perimeter | No |
| Verify or reject a progress declaration | Yes | Yes | No | No |
| Create or delete progress types — API only | Yes | No | No | No |
| Log hours on attendance and progress items | Yes | With Time entries and Worker names and individual hours access | No | No |
| Manage the tools register | Yes | Yes | No | No |
| Approve and apply tool company links | Yes | Yes | No | No |
| Activate tool company links or roll back a batch | Yes | No | No | No |
| Read the HSE register | Yes | Yes | Yes | No |
| Add, edit or delete HSE events | Yes | Yes | No | No |
| Set up HSE assets or record an inspection | Yes | Yes | No | No |
| Upload attachments on tasks, diary and HSE events | Yes | Yes | No | No |
| Create documents, revisions, issue and withdraw in the document register | With the `documents` module | With the `documents` module | No | No |
| Write the NCR register (quality) | With the `quality` module | With the `quality` module | No | No |
| Accept or reject a response and verify an NCR's resolution | Yes | Yes | With the `verify` capability | No |
| Create, close or cancel a WIR (quality) | With the `quality` module | With the `quality` module | No | No |
| Inspect a WIR and record its outcome | Yes | Yes | With the `verify` capability | No |
| Open the attachments of an HSE event | Yes | Yes | Yes | No |
| Delete an attachment — API only | Yes | Yes | No | No |
| Create cost impacts — API only | Yes | Yes | Yes | No |
| Move or close a cost impact | Yes | No | Yes | No |

> **HSE not in this release.** The HSE register, assets and inspections rows describe a feature **outside the initial scope** of this release: no role can use it and no preset or grant enables it. See [HSE](../../moduli/hse/). Certifications & training stays included, with the medical category excluded; legally valid certification management remains out of scope.

\* Only if designated verifier of the task, and never on their own work. An owner can verify tasks they are not the designated verifier of, but cannot verify what they executed themselves. A task assigned with a free name, with no linked account, can be reviewed by owners only.

A verifier declares progress only for the items in the "own activities" perimeter, derived at read time from the member–employee link and the assigned crew: without a link or without a crew the perimeter is empty. The author of a declaration can never verify it, owners included. See [REST API](../../riferimento/api/).

Diary actions require access to the **Diary** module. An author can still correct their own entry within the seven-day window if their role changes to `viewer`. An owner needs a reason to correct another author's entry, an entry without a linked author or an entry more than seven days old. See [Site diary](../../moduli/diario/#correcting-an-entry-and-viewing-its-history).

### Role assignments in shadow mode

The roles panel may show assignments recorded in **shadow mode** (labelled "Recorded (shadow)"): they are read-only and **do not change operational access**, which remains governed by site members until the authorization engine is activated.

## How an account is created

An account can be created in three ways:

1. **Personal invitation.** Access is granted by whoever administers the application: there is no public form to request an account. The recipient activates the account from the single-use invitation link and chooses their own password (see [Sign in and account](../../guida/accesso/)).
2. **Email invitation.** Someone with `invitations.manage` sends a single-use link. The account starts with zero sites by default. A site owner can assign a role later or include it in the invitation if they also have invitation permission.
3. **Administrator creation.** Whoever manages the server can create accounts and immediately assign them to a site with the `create-user` CLI:

```sh
npm run create-user -- \
  --email mario.rossi@example.com \
  --name "Mario Rossi" \
  --password-stdin \
  --site CANTIERE01 \
  --role editor
```

Main rules:

- the password is read from a TTY or from `--password-stdin`, **never** as an argument;
- at least **12 characters**;
- the email is normalised to lowercase;
- `--site` and `--role` must be given together; the site code must exist;
- the allowed roles are `owner`, `editor`, `verifier`, `viewer`.

Capabilities marked **API only** are used by calling the endpoints described in [REST API](../../riferimento/api/).

The import from the interface is described in [Import a planning export](../../amministrazione/import-pianificazione/). Cost impact transitions and closure with a result are also available in the impact detail.

## Sending and revoking invitations

Accounts start without `invitations.manage`. It allows invitation administration. Site roles and access come from membership. Server operators grant and revoke the permission through the CLI.

```sh
npm run admin -- grant invitations.manage operator@example.invalid
npm run admin -- revoke invitations.manage operator@example.invalid
```

Send the invitation with `POST /api/admin/invitations` and choose `locale: "it"` or `"en"`. The link expires after **72 hours**. Use `POST /api/admin/invitations/{id}/revoke` to invalidate it before activation. See the [REST API](../../riferimento/api/#authentication-and-account).

```sh
npm run invitations -- list
npm run invitations -- retry <id|email>
npm run invitations -- reissue <id|email>
npm run invitations -- revoke <id|email>
```

`list` shows unused, unrevoked and unexpired invitations with the acceptance state (`acceptance_state`), the Message-ID and the acceptance time. `retry` retries a failed delivery with a fresh link for the same invitation. `reissue` revokes the outstanding invitation and creates another with a fresh 72-hour window. Use it when sending was interrupted and the status stays `pending`, or when `acceptance_state` is `unknown`: the mail service may have accepted that message, so it is not resent automatically. `revoke` invalidates the link. Configure the mail service and the HTTPS public URL (`PUBLIC_URL`) before sending through the CLI.

Acceptance is not delivery: `accepted` means the mail service took responsibility for the message. A later bounce needs a separate flow and is never classified as delivered.

`PUBLIC_URL` must be a single HTTPS origin — scheme, host and optional port — with no path, query or fragment: any other value prevents the server from starting. When the variable is missing, the server starts on a legacy address and, in production, logs the error: invitation links would point to the wrong place. If someone opens an invitation link from an address other than the configured one, the activation page says that the link was built on a different address and asks for a new invitation.

## Managing members

Listing and editing **roles** is done via API (`GET`/`POST /api/sites/{id}/members`) and is reserved to **owners**. In this version the interface has **no** dedicated roles screen. An owner cannot remove or demote themselves.

**Module access**, on the other hand, is managed from the interface: see the next section.

## Linking existing tasks to people

What it is for: giving an account to tasks created when the form accepted only a hand-typed name.

The person identifiers existed from the authentication work onwards and permissions already used them, but the creation form never filled them: older tasks carry names only. The following command links them, without touching the names, the history or who submitted the task:

```sh
node server/recognise-responsibles.mjs --site <site_id>
node server/recognise-responsibles.mjs --site <site_id> --apply
```

`--site` wants the site identifier, not the site code.

- **Dry run first.** Without `--apply` the command writes nothing: it prints the `matched`, `unmatched` and `ambiguous` counts and the list of ambiguous cases. The counts are per assignment field, executor and verifier, so one task can contribute twice.
- **Exact matches only.** A name is linked when, after collapsing spaces and ignoring case, it matches a single active member with a suitable role: `owner`, `editor` or `verifier` for the executor, `owner` or `verifier` for the verifier.
- **Ambiguous and missing names stay.** Two members with the same name, or no member with that name, leave the task as it is: `--apply` does not guess.
- **Repeatable.** Fields already linked are skipped, so running the command again changes nothing.
- **Existing database.** The command opens the database already in place — `DATA_DIR` for SQLite, `DATABASE_URL` with `DB_DRIVER=pg` — and never runs migrations.

## Module access

What it is for: limiting what a member sees without changing their role.

In the **Sites** view, below the site cards, an owner finds the **Module access** table for the selected site: one row per member and one column per module. Clear the tick to exclude that member from the module. The change is saved immediately and applies to that site only.

- **Default access.** Defaults depend on the site preset for members without an explicit tick: **Minimal** enables only Overview, Sites, Tasks and Diary; **Standard** enables every module except those requiring an explicit tick; **Full** enables them all. **Procurement**, **Worker names and individual hours**, **Site attendance**, the **Document register** and the **Quality registers (NCR and WIR)** require an explicit grant for each member who is not an owner outside the Full preset.
- **Always allowed.** **Overview** and **Sites** stay available to every member. Site administrator rows are locked, so no site administrator can lock themselves out of a module. **Today**, the first screen on a phone, has no checkbox either: it only shows the modules you are allowed.
- **Procurement (`logistics`).** It is the **Procurement** entry in the **Management** group and it has its own column in the table. It stays off in the Minimal and Standard presets: in those presets a member sees it only when an owner ticks it, from the table or with `PUT /api/member-access`; the Full preset grants it, while a site owner always sees it. It serves the procurement view, with its orders and packages, and the order, package and shipment endpoints. See [Procurement](../../moduli/logistica/) and [REST API](../../riferimento/api/#purchase-orders).
- **Worker names and individual hours (`workforce_names`).** This checkbox grants access to employee records and individual work days. With **Time entries** enabled, it opens the time entry detail. With the checkbox cleared, **Time entries** shows imported hours summarised by company, day or period. It also enables employee selection in **Certifications & training**. See [Time entries](../../moduli/prenotazioni-ore/) and [Certifications & training](../../moduli/idoneita/).
- **Document register (`documents`).** It is the **Documents** entry in the navigation and it has its own column in the table. It stays off in the Minimal and Standard presets: in those presets a member sees it only when an owner ticks it, while a site owner always sees it; the Full preset grants it. It serves the document register view, with its revisions and files, and the document endpoints. Only owners and editors write. See [Document register](../../moduli/documenti/) and [REST API](../../riferimento/api/#document-register).
- **Quality registers: NCR and WIR (`quality`).** It is the module behind the **Nonconformances (NCR)** entry and the **Work inspection requests (WIR)** entry, with its own column in the table. It stays off by default: the **Minimal** and **Standard** presets do not grant it, the **Full** one does; the owner grants it from the table or with `PUT /api/member-access`. It serves the nonconformance register view and the work inspection request view, with list, detail, events, inspection, closure and attachments, and the corresponding endpoints. Only owners and editors write; accepting, rejecting and verifying an NCR, and inspecting a WIR, additionally require the verification permission, which owners and editors always hold and other roles carry with the `verify` capability. See [Quality registers](../../moduli/qualita/) and [REST API](../../riferimento/api/#wir-register).
- **Site attendance (`workforce_presence`).** This checkbox opens a read-only view of worker names, companies, shifts and scheduled times for the current operational day. Grant it independently of the hours permissions. See [Site attendance](../../moduli/presenze/).
- **Import status (`reporting`).** It is the **Import status** entry in the **Management** group and it has its own column in the table. It is on in the **Standard** and **Full** presets, not in **Minimal**: an owner clears or grants it like the other modules. It serves the view that summarises the latest complete bundle per scope, with counts by family; it is read-only and needs the reporting database connection configured on the server. See [Import status](../../moduli/reporting/) and [REST API](../../riferimento/api/#import-status).
- **What changes for the member.** The module entry disappears from the navigation and a direct link shows **Module unavailable**. API requests answer `403 MODULE_FORBIDDEN`, on reads and writes alike.
- **Module access preset.** In **Settings** the owner can choose a default preset for the site: **Minimal** (Overview, Sites, Tasks and Diary only), **Standard** (every module except those requiring an explicit tick, as before presets existed) or **Full** (all modules). The preset only defines the default access of members without an explicit tick: decisions already recorded in the table are never changed; a new site starts on **Minimal**, while existing sites without a preset were moved to **Standard** by migration 113. See [Settings](../../guida/impostazioni/#site-settings) and [REST API](../../riferimento/api/#sites).
- **Aggregate data.** The Overview reads deviations, progress, hours, project structure and impacts; the report reads deviations, progress, hours and project structure. If you exclude one of these modules from a member, their Overview cannot show the aggregate data. Reporting reads a separate database, not the site modules: excluding a module does not change its counts.
- **Online only.** The table cannot be edited offline: the boxes are disabled until the application is connected.

Module access adds to the role permissions and never widens them: a `viewer` who keeps a module still cannot write.

The table shows every member's name and email: only an **owner** sees it, and the API answers `403 FORBIDDEN` to the other roles. Each member receives their own effective access from their session instead, so the navigation hides the modules they may not use. Removing a member from the site also clears their explicit ticks: re-adding them starts again from the site preset and never revives the old access.

## Identity and security

Passwords are stored with `scrypt`; sessions are described in [Sign in and account](../../guida/accesso/). There is no autonomous password recovery beyond the "Forgot password" flow described on the same page.

**Passkey** sign-in is optional and every user manages their own from the **Security** window in Settings: adding, renaming and deleting apply only to the account of whoever asks. On the server passkeys require `WEBAUTHN_RP_ID` and `WEBAUTHN_ORIGIN`: without those variables the routes answer `503 WEBAUTHN_NOT_CONFIGURED` and the application says passkeys are not configured, leaving the password as the only way in. Every passkey, including the last, can be deleted after recent password confirmation; the password remains available to sign in and register another passkey. Deletion revokes sessions opened with that passkey. If no usable password fallback remains because the stored state is corrupt or uses an unsupported legacy algorithm, the defensive refusal is `409 LAST_CREDENTIAL`.
