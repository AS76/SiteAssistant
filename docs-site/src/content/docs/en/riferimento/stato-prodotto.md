---
title: Product status
description: What is available today, what is missing and which limits to know before using it.
---

This page describes the currently published version. It is deliberately explicit about what does not exist, to avoid wrong expectations on site.

## Available in the interface

- Sign-in with email and password, sessions lasting at most 7 absolute days and requiring a new sign-in after 12 hours without authenticated activity, checked on the server.
- Access by personal invitation, and password reset.
- Per-site roles: `owner`, `editor`, `verifier`, `viewer`.
- Per-site module access preset: **Minimal**, **Standard** or **Full**, chosen by the owner in **Settings**. The preset only defines the default access of members without an explicit decision in the [Module access](../../concetti/utenti-ruoli/#module-access) table. A new site starts on **Minimal**; existing sites without a preset were moved to **Standard** by migration 113.
- Site creation reserved to owners; unique code.
- Tasks with separate executor and verifier, priority, due date, area, company and ordinary or corrective type; the **Light tasks** view closes and reopens ordinary ones with a single command.
- Status transitions with notes, reasons and history. From the task details you can verify, reject or resume work when the button is available.
- Separate review: whoever executes cannot close their own work.
- Diary per operational day and shift, with plan, actual results, blockers and next step. You can record past shifts, correct entries and view their history online according to the [Diary permissions](../../moduli/diario/).
- Photos and PDFs attached to tasks, diary entries and deviations, including drag and drop from the desktop, up to 15 MiB per file; HSE events accept photos and PDFs from the edit window.
- **Project structure (WBS)** operational view: tree and flat table, node editing, task links and reconciliation with the source export; synthetic nodes remain system-generated.
- **Overview**, **Deviations**, **Client communication**, **Site progress**, **Time entries**, **Site attendance**, **Places**, **Assets**, **Areas**, **Registry**, **Handover dossier** and **Cost impacts** views. Overview, Places, Assets, Areas and Handover dossier are always present in the navigation; Site attendance and Registry appear only when the module is granted.
- **Client communication** view: the list of messages to the client, with composing, review, approval, one-time sending and the outcome per recipient. It follows the server's rules: owners and editors compose and submit for review, only the owner approves or rejects with a reason, an approved message is frozen. It requires a connection: offline you neither compose nor send. See [Client communication](../../moduli/comunicazione-cliente/).
- **Documents** view: the site's document register with immutable revisions, issuing and withdrawal. The `documents` module is off in the **Minimal** and **Standard** presets, granted by **Full**, and is granted from the **Module access** table; members with the module read it, owners and editors write. It requires a connection. See [Document register](../../moduli/documenti/).
- **Correspondence** view: the site's register of formal communications — RFIs, instructions, notices, letters and transmittals, incoming or outgoing — with recorded transmissions, immutable snapshots and flagged deadlines. A transmission is a recorded fact, not a send: the application dispatches no mail. It lives in the `documents` module, off in the **Minimal** and **Standard** presets and granted by **Full**: every member with the module can read, only owners and editors write. It requires a connection. See [Correspondence](../../moduli/corrispondenze/).
- **Tools** view: a register by contractor, status and location, with create, edit and delete in the interface.
- **Certifications & training** view: employee qualifications, training courses and other certificates, with expiry, days left and a computed status; owners, editors and verifiers read it, owners and editors write. A read-only panel flags expiring certifications; the expiry reminder window is configurable by the owner in **Settings** (5 days by default, 0 disables the alerts) and the counters, the **Status** column and the panel all follow the same window. The structured **medical** category is excluded from this release: the category menu offers qualification, training and other, legacy medical rows are preserved in the database but not shown, and nothing is deleted automatically.
- **HSE** view: a separate register of near misses, accidents and observations, with date, type, severity, location, a count of people involved and measures; no health data. Owners, editors and verifiers read it, owners and editors write; saved events accept attachments and every opening of an HSE attachment stays in the audit register. **Outside the initial scope in this release**: no role can enable it and every endpoint of the area answers `403 MODULE_FORBIDDEN`; existing data stays stored. See [HSE](../../moduli/hse/).
- **Procurement** view: site purchase orders with supplier, date, lines, quantities, statuses and a link to the project structure, with creation, editing and status changes; the **Packages** and **Shipments** tabs show the packed units and the shipments with their receipts. The `logistics` module is off in the **Minimal** and **Standard** presets, granted by **Full**, and is granted in the **Module access** table; every member with the module reads, owners and editors write. The demo sites contain two orders per site.
- **Reporting** view: a read-only summary of the latest complete bundle per project scope, with counts by family, declared export date, load date and time and quality issues; counts only, with no detail rows. The `reporting` module is on in the **Standard** and **Full** presets, not in **Minimal**, and is cleared or granted in the **Module access** table; every role reads, no role writes. It needs the reporting database connection configured on the server.
- Site progress with weighted step types: weights must total 100; completion is recorded in the application. Each item has **planned hours** of its own or from the linked WBS node.
- **Progress declaration** in the item detail: the worker declares a percentage, a second person verifies or rejects, and no write touches the imported value. Owners and editors declare on any item, a verifier only within the "own activities" perimeter; the author never verifies their own declaration. The feature requires a connection. In the list every row carries a status badge (undeclared, declared, verified, rejected, stagnant for at least 14 days) with a summary line above the table. See [Site progress](../../moduli/avanzamento/#progress-declaration).
- **Work produced** on the Overview and in the report: planned to date, produced, logged hours, efficiency and schedule adherence, calculated from planned hours and logged hours.
- Overview with four indicators, a deviations donut, progress by section, hours per week and a **Work produced** panel.
- planning export import from the interface, with preview and confirmation, for six data families and with per-site column mapping.
- Read-only data assistant, with record citations. The owner can enable it for each site and set the response timeout. See [Assistant settings](../../guida/impostazioni/#assistant).
- Settings for currency, decimals and separators on amounts. Owners can also set the site's time zone and operational day start.
- Sortable tables, optional column filters and cards on phones.
- Mobile navigation with a bottom bar.
- Desktop navigation organised in five hubs: **Site control**, **Execution**, **Assurance**, **Logistics** and **Documents & Governance**; **Sites** and **Import status** are reached from the site selector, the Overview or Settings, not from the hubs.
- Tasks and diary are available to read offline. Task changes and new diary contributions stay queued until synchronisation. Diary corrections and history require a connection.
- Overview, board, list with filters, CSV export, diary printing.
- Italian/English interface and responsive layout.

- **NCR register (quality)**: the **Nonconformances (NCR)** view covers the list with status and severity filters, draft creation and editing, immutable responses, accepting or rejecting, resolving with a note and a mandatory attachment, closing and cancelling, and attachments. The `quality` module is off by default: the **Minimal** and **Standard** presets do not grant it, the **Full** one does; the column is in the **Module access** table. Owners and editors write, and verification also belongs to whoever carries the `verify` capability. See [NCR register](../../moduli/qualita/).
- **Work inspection requests (WIR)**: the **Work inspection requests (WIR)** entry covers a list with status and place filters (at most 500), creation with a required place, a detail view with events and attachments, inspection with outcome and note, linking an NCR on failure, closure and cancellation. The request is not editable; after the inspection attachments are frozen. Same `quality` module, off in the **Minimal** and **Standard** presets and granted by **Full**; owners, editors and site managers create, close and cancel, and inspection belongs to whoever carries the `verify` capability. See [Quality registers](../../moduli/qualita/#wir-register).
- **ITP points (quality)**: the **ITP points** entry in the **Assurance** hub keeps hold and witness points with states `planned`, `ready`, `verified`, `released` and `rejected`, acceptance criteria, place, document revision, linked activity and linked WIRs. Verification, release, rejection and waiver require the `verify` capability and belong to a person other than the creator; an unreleased hold blocks progress declarations on the linked item and release requires a linked WIR whose latest outcome is `passed` or `closed`. A witness never blocks. Same `quality` module, off in the **Minimal** and **Standard** presets and granted by **Full**; the view requires a connection. See [ITP points](../../moduli/punti-itp/).
- **Punch list (quality)**: the **Punch list** entry in the **Assurance** hub keeps leftover work on a place or asset with severity `blocking`, `major` or `minor` and states `open`, `in_progress`, `resolved`, `verified`, `closed` and `rejected`. A blocking item in a non-terminal state blocks release and use of the linked area; the Areas view shows its counts and the area-blocked badge. Same `quality` module, off in the **Minimal** and **Standard** presets and granted by **Full**; the view requires a connection. See [Punch list](../../moduli/rimanenze/).
- **Weekly lookahead and PPC**: the **Weekly lookahead** entry in the **Site control** hub presents the Monday-to-Monday week computed on the operational day, proposes commitments (`proposto`), lets a non-viewer member take them (`preso`), closes outcomes (`mantenuto`, `mancato`, `annullato`) with structured causes and publishes once per site and week a snapshot. The PPC is computed from the snapshot and the current outcomes of the frozen cohort, distinguishes "No published plan", "Not applicable · 0/0", "Provisional" and "Consolidated", and never treats zero as 100%. Anyone with the `tasks` module reads; owners and editors propose and publish, owners and verifiers close; the view requires a connection. See [Weekly lookahead and PPC](../../moduli/lookahead/).
- **Exceptions**: the **Exceptions** entry in the **Site control** hub is a read-only aggregator of the seven cross-module rules — open NCRs past threshold, WIRs awaiting inspection, unreleased ITP holds, open blocking punch items, missed commitments without reason, missing attendance on the operational day and unanswered correspondence — scoped to the active site or all accessible sites, with rule and urgency filters, default thresholds and manual refresh. A rule without a data source stays **Data unavailable** with its reason and never produces a false zero; partial coverage prevents the calm banner. Each rule reads its own module; the view requires a connection. See [Exceptions](../../moduli/eccezioni/).
- **Handover dossier export**: from the dossier detail **Export dossier** produces a ZIP of the selected revision or of the current published revision, with `manifest.json`, `dossier.json`, `summary.pdf`, attestations and visible attachments; the preview shows file name, **Manifest SHA-256** and generation instant. A draft revision or a dossier without a published revision answers `409 HANDOVER_REVISION_NOT_PUBLISHED`; export requires a connection, available attachment storage and audit log, and is not a digital signature. See [Handover dossier](../../moduli/fascicolo-consegna/#downloading-the-dossier).

## Available only via API (not in the interface)

- Managing site members.
- Importing snapshots through dedicated endpoints (in addition to the planning import in the interface): WBS, attendance, progress and deviations.
- Creating and deleting progress types and their weights.
- **Cost impacts**: viewing and closing with a result are also available in the interface; creating an impact and updating amounts stay API only.
- **Site attachments** and **attachment deletion**: uploading to a site and removal stay API only.
- **Linking employees to the registry**: workforce rows link to registry people through the API, with preview, decisions, apply and rollback; the interface does not expose the commands yet. Available to owners and editors holding both modules.
- **Client communication**: the **Client communication** screen covers composing, review, approval and sending; text templates and the document attached to the draft stay API only, and the screen does not show the attachment yet. A message starts as a draft, only an owner approves or rejects it, an approved message is frozen and sending happens once with an outcome per recipient; a rejected delivery is retried only by an explicit call from a person, with **Retry**, which reaches only the refused addresses, while an unknown outcome is never resent because the message may already have arrived.
- **Member–workforce mapping**: the link between a site account and a workforce employee is a row declared by the owner, with no name or address matching; the crew is read from the workforce attribution. The first function using it is the `own=1` filter of the progress list via API; the interface exposes neither the mapping nor the filter.

## Not available

- Deleting sites and editing their names, dates or locations.
- Editing or deleting tasks and deleting diary entries.
- Editing or deleting imported data: progress, deviations and attendance stay read-only, except the planned hours of progress items.
- Deleting purchase orders, packages, shipments and receipts.
- Acceptance criteria, long descriptions and checklists on tasks.
- Signatures in the interface.
- Notifications, calendar and maps.
- Offline operation of the core module views (Deviations, Site progress, Time entries, Cost impacts, Tools, Certifications & training, HSE, Procurement, Correspondence, ITP points, Punch list, Weekly lookahead, Exceptions): they require a connection.
- Connectors to ERP, Primavera P6 or other systems.
- Server-generated site PDF reports: the PDF summary in the handover dossier export package is part of the dossier.

## Limits to know

- The completion evidence is a **text note**, not an attachment.
- The executor and verifier are entered as **free-text names**, not linked to accounts.
- Site dates are descriptive: they do not prevent entries outside the range.
- Each diary entry keeps the site's time zone and cutoff recorded when it was created.
- Printing uses the browser: the appearance depends on the browser and the chosen margins.
- The language switch translates the interface, not the entered content.
- Internal attachments in the interface and via API are limited to **15 MiB** and to images and PDF only; the document of a client message and the file of a document register revision have a **10 MiB** limit and a wider list of types, and for the register the upload happens from the interface or via API.
- The planning import does not delete rows missing from the file and cannot be undone from the interface.
- The column mapping is per site and family: it is not inherited across sites and does not add fields to the model.
- The currency in Settings changes the symbol and format, it does not convert amounts.
- The import preview is valid for 15 minutes: after that, it must be repeated. Changing the file or the mapping invalidates it immediately.
- The data assistant is off by default. It uses the selected site's data and needs a connection and a model provider configured on the server. The model receives only the structured fields of the records: people's names and the free text of the diary stay on the server, and a notice in the panel states what is sent and what must not be typed.
- The link between progress and WBS exists only with a unique match of PLC area and section: without a match the item stays unlinked.
- Deleting tools, certificates and HSE events is **logical**: the row disappears from the views, the counters and the details but stays in the audit register with author and date, readable from the **Latest changes** panel of the three views and through the API by owners and verifiers. Certifications stay restricted to owners, editors and verifiers: the `viewer` role does not read them. People involved in HSE events are **a number only**: the register holds no names and no health data and is not linked to the employee record.
- Deviation statuses come from the source system; an unrecognised status stays empty instead of being interpreted.

:::caution[Data]
The current version is a demo configuration with test data. Do not enter confidential information, credentials or contractual data.
:::

## How this documentation is updated

The pages live in the repository, under `docs-site/`, and are published automatically on every change to `main`. If a feature changes, the page describing it changes. The translated English pages are kept aligned with the Italian version.
