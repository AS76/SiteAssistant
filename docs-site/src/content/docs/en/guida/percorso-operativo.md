---
title: "Operational path: from the shift to the handover"
description: A step by step path linking sign-in, tasks, progress, quality, deviations, weekly planning, exceptions and exports.
---

# Operational path: from the shift to the handover

SiteAssistant carries a site day from the first screen to the exports. This path complements [Path: from planning to actuals](../percorso-pianificazione/), which starts from the planning import: here you start from an already active account and cross quality and verification. Every step names the exact view of the application and the manual page that describes it.

The path is the same for every site; only the data and the granted modules change. If a view is missing, that module is not granted to your account: see [Module access](../../concetti/utenti-ruoli/#module-access).

## 1. Sign in with the invitation

View: activation page and **Sign in** form. Open the single-use link in the invitation email within **72 hours**, choose your password and activate the account; then sign in with email and password or with a passkey. Details: [First sign-in: four steps](../accesso/#first-sign-in-four-steps) and [If you received an invitation](../accesso/#if-you-received-an-invitation).

## 2. Open Today and the Overview

Views: **Today** (first screen, **Site control** hub) and **Overview**. Today shows the queues of your role — to verify, my tasks, site, quality — and only the modules granted to you; the Overview shows indicators, deviations and progress by section. Details: [Overview](../../moduli/panoramica/#operational-flow) and [Reading the Overview](../funzioni-comuni/#reading-the-overview).

## 3. Take charge of the tasks

View: **Tasks**, **Execution** hub. Create the task with a different executor and verifier, move it through the statuses and bring it to review: whoever executes does not close their own work. Details: [Create a task](../../moduli/attivita/#create-a-task), [Move a task forward](../../moduli/attivita/#move-a-task-forward) and [The review](../../moduli/attivita/#the-review).

## 4. Declare and verify progress

View: **Site progress**, **Execution** hub. In the item detail you declare the percentage, then a second person verifies or rejects it: no write touches the imported value and the author never verifies their own declaration. If an ITP hold is not released, the declaration on the linked item stays blocked. Details: [Progress declaration](../../moduli/avanzamento/#progress-declaration) and [Progress blocking](../../moduli/punti-itp/#progress-blocking).

## 5. Request and inspect a WIR, watch the ITP points

Views: **Work inspection requests (WIR)** and **ITP points**, **Assurance** hub. The request cannot be edited and attachments are frozen after the inspection; releasing a hold requires a linked WIR whose last outcome is `passed` or `closed`. Details: [WIR register](../../moduli/qualita/#wir-register) and [Link to WIRs](../../moduli/punti-itp/#link-to-wirs).

## 6. Handle nonconformances and punch items

Views: **Nonconformances (NCR)** and **Punch list**, **Assurance** hub. An NCR starts as a draft, receives a response, is accepted or rejected by whoever carries the `verify` capability and is then verified and closed; a blocking punch item in a non-terminal state blocks release and use of the linked area. Details: [Acceptance, verification and closure](../../moduli/qualita/#acceptance-verification-and-closure) and [Blocking release and use of the area](../../moduli/rimanenze/#blocking-release-and-use-of-the-area).

## 7. Reconcile the deviations

View: **Deviations**, **Execution** hub. Statuses and dates come from the source system and are not rewritten: the **To reconcile** panel flags closures without a date and closures before approval. Details: [To reconcile](../../moduli/deviazioni/#to-reconcile).

## 8. Plan the week and read the PPC

View: **Weekly lookahead**, **Site control** hub. A commitment is proposed, a non-viewer member takes it, the outcome is closed with a structured cause and the week is published once per site and week; the PPC is computed from the published snapshot and never treats zero as 100%. Details: [Publishing the week](../../moduli/lookahead/#publishing-the-week) and [The PPC](../../moduli/lookahead/#the-ppc).

## 9. Check the exceptions

View: **Exceptions**, **Site control** hub. Seven cross-module rules, each reading its own module: if the data source is missing the rule stays **Unavailable data** and never produces a false zero. Details: [The seven rules](../../moduli/eccezioni/#the-seven-rules) and [Unavailable data, never a false zero](../../moduli/eccezioni/#unavailable-data-never-a-false-zero).

## 10. Export and hand over

Views: **Site report** (reached from the Overview and from Site progress) and **Handover dossier**, **Assurance** hub. Export the two report tables as CSV and print the PDF with the browser; from the dossier download the package of the published revision, which is not a digital signature. Details: [Exports and printing](../funzioni-comuni/#exports-and-printing), [Exporting both tables as CSV](../../moduli/avanzamento/#exporting-both-tables-as-csv) and [Downloading the dossier](../../moduli/fascicolo-consegna/#downloading-the-dossier).

## Where the path ends

To see what is available, switchable off or absent see the [Feature matrix](../../riferimento/matrice-funzioni/); for the known limits of the version see [Product status and known limits](../../riferimento/stato-prodotto/).
