---
title: Offline behaviour and limits
description: What works without a connection and the limits of the application offline.
---

SiteAssistant is a Progressive Web App: the service worker caches the application shell and the GET responses of the **sites, tasks, diary, WBS and attachments** APIs of the active site. Attachment binaries and authentication endpoints are deliberately left out of the data cache.

## What works offline

- **Tasks and the diary remain available offline**, for reading and writing: changes go into a queue on the device (IndexedDB) and are sent when connectivity returns, with idempotency keys that prevent duplicates. You can queue: task creation, a status change, a diary contribution and an attachment (photo or PDF up to **15 MiB**; the file stays on the device until it syncs).
- The header shows **Offline · data saved on this device. Changes will be sent when connectivity returns.**, the **pending sync** count and the **Sync now** button. Outcomes are **Sync failed: check the data and server state.** and **Unconfirmed outcome: check the server before repeating.**, with the **Remove from queue** command to discard an operation.
- The **Today** view uses the data saved on the device; when none is saved it shows **Unavailable offline: no saved data for this site.** The WBS structure already read also stays available from the cache.

## What requires a connection

- The **Places**, **Assets**, **Registry**, **Handover dossier** and **Areas** views are online only, each with its own message — for example **Places are available when you are online.** For **Areas** the state is computed by the server on every request: offline it cannot be verified and no stored state is shown.
- **Progress declarations** also require a connection (**Progress declarations require a connection: offline you cannot declare or verify.**), as do HSE inspections and **client messages**.
- The **Access per module** table is not editable offline: the checkboxes are disabled until the app is connected.

## Limits

- If the service worker is not active on that page: **Offline features are unavailable on this page: the service worker is not active. The app works online.**
- If the local store is unavailable: **Offline storage unavailable: check browser space and permissions.**
- Signing out with queued operations asks you to sync first (**There are unsynchronised offline operations. Synchronise them before signing out, or cancel.**); when the identity changes, pending operations stay protected (**Device locked.**).
- Some failed operations stay pending review before resubmission: the location of a task created offline and the provenance of an attachment uploaded offline.
