---
title: Feature matrix
description: Which features are available, which can be switched off per module or role, which are missing, and which release or pull request introduced them.
---

# Feature matrix

This page lists the features of the application with the module that governs them, their state, the known limits and — where it can be verified — the release or pull request that introduced them. It is not a roadmap: the **Absent** rows say what does not exist today.

For the meaning of roles and of the **Module access** table see [Users and roles](../../concetti/utenti-ruoli/#module-access). For the version values see [Installation version](../../riferimento/versione/).

## How to read the table

- **Module** — the key the application uses to decide whether a view is visible (`app/domain.mjs`, `visibleModules`). Some views share another view's module: it is written in brackets.
- **Always allowed** — the view stays visible to every member and has no checkbox in the **Module access** table.
- **Strict module** — the module is off by default: with the **Minimal** and **Standard** presets a member sees it only with an explicit tick from the owner, the **Full** preset grants it and the site owner always sees it.
- **Per role** — the feature exists but the actions depend on the member's role; the detail is in the **Known limits** column.
- **Introduced in** — `v0.2.0` means the feature was already in the stable release tag; `#NNN` is the later pull request; where the introduction cannot be verified the column stays «—».

## Features

| Feature | Module | State | Known limits | Introduced in |
|---|---|---|---|---|
| Overview | `overview` | Available · always allowed | Reads the aggregated data of the granted modules: if a member is excluded from a module, the Overview does not show that data | `v0.2.0` |
| Today (Site control) | `today` | Available · always allowed | Shows only the granted modules; the role queues and the quality signals came after the release | `v0.2.0` (role queues `#426`) |
| Sites | `sites` | Available · always allowed | Creation and the **Module access** table are owner-only; deletion and editing of name, dates or location do not exist | `v0.2.0` |
| Tasks | `tasks` | Available · per role | Owners, editors and verifiers write, viewers read; no editing or deletion; readable offline, changes stay queued | `v0.2.0` |
| Site diary | `diary` | Available · per role | Viewers do not write; corrections and history need a connection; entries cannot be deleted | `v0.2.0` |
| Site progress | `progress` | Available (Standard, Full) | Imported values stay read-only; declaration and verification need a connection; the author never verifies their own declaration | `v0.2.0` |
| Time entries | `bookings` | Available (Standard, Full) | Individual detail requires `workforce_names`; without that module only the summary by company, day or period remains | `v0.2.0` |
| Project structure (WBS) | `wbs` | Available (Standard, Full) | Synthetic nodes stay system-generated; the link to progress requires a unique area and section match | `v0.2.0` |
| Deviations | `deviations` | Available (Standard, Full) | Statuses and dates come from the source system and stay read-only; the **To reconcile** panel flags inconsistent dates | `v0.2.0` (task links `#420`) |
| Cost impacts | `impacts` | Available (Standard, Full) | Creation and amount updates are API-only; the interface keeps consultation and closure with an outcome | `v0.2.0` |
| Tools | `tools` | Available (Standard, Full) | Logical deletion: the row disappears from the views but stays in the audit register | `v0.2.0` |
| Certifications & training | `certifications` | Available · per role | Owners, editors and verifiers read, viewers do not; the "medical visit" category is excluded; logical deletion | `v0.2.0` |
| HSE | `hse` | Excluded in this release | Outside the initial scope: no preset, grant or role enables it; every endpoint answers `403 MODULE_FORBIDDEN`; existing data stays stored | `v0.2.0` |
| Logistics | `logistics` | Strict module | No deletion of purchase orders, packages, shipments and receipts; the view needs a connection | `v0.2.0` |
| Import status | `reporting` | Available (Standard, Full) | Read-only; requires a reporting database configured on the server and does not read the site modules | `v0.2.0` |
| Names and individual hours | `workforce_names` | Strict module | Without the module only totals by company, day or period are visible and the employee cannot be selected in Certifications & training | `v0.2.0` |
| Site attendance | `workforce_presence` | Strict module | Read-only on the current operational day; granted separately from hours | `v0.2.0` |
| Registry | `registry` | Per role and per module | Granted by the **Standard** and **Full** presets, not by **Minimal**, and excludable per member; the owner always sees it; the `demo_user` role does not see it | `v0.2.0` |
| Places | `places` | Available · always allowed | Linking to tasks requires owner or editor; the location hierarchy is outside the demo configuration scope | `v0.2.0` |
| Assets | `assets` | Available · always allowed | Writing requires `owner` or `editor` and the `assets_write` module, on by default but excludable per member | `v0.2.0` |
| Areas | `areas` | Available · always allowed | Show counts and the blocked-area mark when a blocking punch item is not in a terminal state | `v0.2.0` |
| Handover dossier | `handover` | Available · always allowed | The dossier export concerns a published revision, requires a connection, the attachment archive and the audit register, and is not a digital signature | `v0.2.0` (package `#396`, interface action `#402`) |
| Document register | `documents` | Strict module · per role | Only owners and editors write; writes are online only, never queued offline; 10 MiB per file with a type allowlist | `v0.2.0` |
| Correspondence | `documents` (view `correspondence`) | Strict module · per role | A transmission is a recorded fact, not a delivery; the view needs a connection | `v0.2.0` |
| NCR register | `quality` | Strict module · per role | Owners and editors write; acceptance, rejection and verification require the `verify` capability; verification requires a note and an attachment | `v0.2.0` |
| Work inspection requests (WIR) | `quality` (view `wirs`) | Strict module · per role | The request cannot be edited and attachments are frozen after the inspection; the list is limited to 500 rows | `v0.2.0` (link to ITP and progress `#391`, `#427`) |
| ITP points | `quality` (view `itp`) | Strict module · per role | An unreleased hold blocks the progress declarations on the linked item; release requires a linked WIR with outcome `passed` or `closed`; view is online only | `#383` (register), `#389` (view) |
| Punch list | `quality` (view `punch`) | Strict module · per role | A blocking punch item in a non-terminal state blocks release and use of the linked area; view is online only | `#392` (register), `#393` (view) |
| Weekly lookahead and PPC | `tasks` (view `lookahead`) | Available with `tasks` · per role | Owners and editors propose and publish, owners and verifiers close outcomes; one publication per site and week; PPC never treats zero as 100%; view is online only | `#395` (view), `#398` (actions), `#428`–`#430` (constraints and horizon) |
| Exceptions | `quality` (view `exceptions`) | Strict module | Seven cross-module rules, each reading its own module: without a data source the rule stays **Unavailable data** and never produces a false zero; view is online only | `#397` (aggregator), `#399` (view), `#418` (expired certifications), `#421` (rule catalog and coverage) |
| Client communication | no strict module | Available · per role | Online only; owners and editors compose and send for review, only the owner approves or rejects; sending happens once; text templates and the draft attachment stay API-only | `v0.2.0` |
| Data assistant | per site, no strict module | Off by default | Requires a configured provider, the processing disclosure and an approved notice; read-only; sends questions and results to the provider; there is no per-user switch | `v0.2.0` |
| Invitations and access governance | `invitations.manage` permission | Per role | No account receives the permission automatically; issuing an invitation requires an approved request; the link is single-use and lasts 72 hours | invitations `v0.2.0`; request ledger and mandatory approval `#408`–`#411`, `#419` |

## Absent in this version

| Feature | State | Notes |
|---|---|---|
| Notifications, calendar and maps | Absent | None of the three views exists |
| Photo archive by location | Absent | The pilot records it as friction; it does not pretend it exists |
| Connectors to the planning system or other systems | Absent | The application imports and does not write back to the source system |
| Signatures in the interface | Absent | Completion evidence is a text note |
| Server-generated site PDF reports | Absent | The PDF summary of the dossier export package is part of the dossier |
| Site deletion and editing of name, dates or location | Absent | Only creation exists |
| Editing or deleting tasks and deleting diary entries | Absent | Diary entries are corrected, not deleted |
| Site member management in the interface | API only | Roles and memberships are managed through the API, owner-only |
| Member–employee mapping | API only | The interface exposes neither the mapping nor the filter |
| Offline behaviour of the core module views | Absent | Deviations, Site progress, Time entries, Cost impacts, Tools, Certifications & training, HSE, Logistics, Correspondence, ITP points, Punch list, Weekly lookahead and Exceptions need a connection |

## Sources

- `app/domain.mjs` — `visibleModules`, the strict module set, the view-to-module aliases and the list of always-allowed views.
- `app/app.mjs` — `moduleVisible` and the per-role module resolution, including `owner` and `demo_user`.
- Manual pages: [Users and roles](../../concetti/utenti-ruoli/#module-access) and [Product status and known limits](../../riferimento/stato-prodotto/).
- Repository history: tag `v0.2.0` for the features already in the release and pull request numbers for the later ones.
