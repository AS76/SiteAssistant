---
title: Correspondence
description: 'The site''s register of formal communications: RFIs, instructions, notices, letters and transmittals, with recorded transmissions.'
---

The **Correspondence** view is the site's register of formal communications: requests for information (RFIs), instructions, notices, letters and transmittals, incoming or outgoing. Every entry is a site record with a number, a subject, a counterparty and a status.

A transmission is a **recorded fact**: you note the channel, the registration timestamp and, when relevant, the effective instant asserted by whoever records it. It is not a claim that anything reached the counterparty, and the application sends no mail: the **Record transmission** control says exactly that, never "send".

The register lives inside the **Documents** module: the entry appears in navigation only for members granted that module, and the grant follows the [Module access](../../concetti/utenti-ruoli/#module-access) table. The module is off in the **Minimal** and **Standard** presets and needs an explicit check, while the **Full** preset grants it. Every member with the module can read; only site owners and editors write, other roles see the detail read-only. The view requires a connection: offline it shows a note and composes no forms.

## The list and the detail

1. Open **Correspondence** from the navigation, in the **Site** group.
2. The list shows the most recent entries with number, kind, subject, direction, counterparty, status and due date; the filters narrow it by kind and status. Past the 500 entries the page admits, the list says so instead of presenting a partial register as complete.
3. Click an entry to open its detail: head data, recipients, the documents listed for a transmittal, the event timeline, transmission snapshots and attachments.

Entries that require an answer and are still open carry an **Overdue** mark past their due date or a **Due soon** mark within the site's window (7 days by default, configurable through the API up to 365).

## Recording an entry

With **New correspondence** you record an entry: kind, number, subject, direction, counterparty, optional due date, whether it requires an answer, optional body and an optional already-issued document revision. Recipients are recorded with name, address and bucket (**To** or **Cc**); a transmittal needs at least one direct recipient.

The number must be unique on the site per kind: a duplicate is refused, not renumbered. Creation is itself the first recorded event of the timeline.

Until the entry has been transmitted or closed, the head stays editable: subject, counterparty, due date, answer requirement and body are corrected from the detail with **Edit**. On a transmittal the list of transmitted documents is rewritten whole before transmission.

## Recording the transmission and later events

- **Record transmission**: asks for the channel (email, PEC, portal, handover, post, other), an optional effective instant with an explicit offset and an optional note. Transmission happens once and writes an **immutable snapshot** of the content, recipients, listed documents and attachments, with its hash. On the head the content freezes: after the first transmission it changes no more, and an integration is a new correspondence linked to the previous one.
- **Record answer**: offered only when the entry requires an answer and is still open.
- **Close correspondence**: closes an open entry or one with a recorded answer.
- **Cancel correspondence**: requires a reason of at least 3 characters, which stays in the timeline.

Every write carries the version it read: if the entry changed in the meantime the detail reloads with a message, overwriting nothing. The timeline is append-only and every action leaves one audit row.

## Attachments and documents

A correspondence carries attachments up to 10 MiB — PDF, images, text, CSV/TSV, Office and OpenDocument documents, RTF, with the declared type and the extension required to match — uploaded and deleted by owners and editors while the entry is open: after transmission or closure the existing attachments stay downloadable but are not touched. The download travels with the session, as for documents.

A transmittal lists document revisions **already issued** on the site: the number and label of each revision are frozen in the list, and the transmission snapshot names exactly the documents sent. An RFI can instead reference a single optional revision.

See [REST API](../../riferimento/api/#correspondence-register) for the endpoints and [Product status](../../riferimento/stato-prodotto/) for known limits.
