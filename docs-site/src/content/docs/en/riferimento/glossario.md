---
title: Glossary
description: Italian and English terminology used in SiteAssistant.
---

| Italiano | English | Meaning |
| :-- | :-- | :-- |
| Cantiere | Site | Organisational unit that collects tasks and diary |
| Attività | Task | Unit of work with a distinct executor and verifier |
| Tipo di attività | Task type | Task classification: ordinary (default) or corrective |
| Abilitazioni e formazione | Certifications & training | An employee's certification: licence, training or other attestation |
| Preavviso scadenze (giorni) | Expiry reminder window (days) | Days before expiry within which a certificate is “Expiring”; 0 turns the alerts off |
| HSE | HSE | Site register of near misses, accidents and observations, with no health data |
| Corrispondenza | Correspondence | An entry in the site's register of formal communications: RFI, instruction, notice, letter or transmittal |
| NCR | NCR | A nonconformance report in the quality register: it records a nonconformity against the requirement, with response, resolution verification and closure as distinct facts |
| Trasmittale | Transmittal | A correspondence listing the document revisions transmitted; the transmission snapshot names exactly the documents sent |
| Esecutore | Executor | The person who physically executes the task |
| Verificatore | Verifier | The person who checks and closes the work |
| Sottomissione | Submission | Move to `to_verify` with an execution note |
| Verifica | Verification | Approval that moves the task to `closed` |
| Blocco | Block | `blocked` status with a reason |
| Riapertura | Reopen | Return of a closed task to `in_progress` |
| Diario | Site diary / Logbook | Plan, actual results, blockers and next step per shift |
| Turno | Shift | Operational fraction: `day` or `night` |
| Giorno operativo | Operational day | Day starting at the cutoff time (default 06:00), not at midnight |
| Ora di taglio | Cutoff time | Local time separating two operational days |
| Struttura progetto | Project structure (WBS) | Work hierarchy imported from the Time Schedule, with local nodes and edits kept separate from the source |
| Padre sintetico | Synthetic parent | WBS item rebuilt because it was missing from the Time Schedule |
| Dipendente | Employee | Site personnel record (read-only projection) |
| Presenza | Work day | An employee's working day, with times and shift |
| Avanzamento di cantiere | Site progress | Imported progress item, linked to the WBS when the match is unique |
| Tipo di avanzamento | Progress type | Set of weighted steps defining how an item is measured |
| Peso dello step | Step weight | Percentage of an item assigned to a step; the total must be 100 |
| Storico avanzamento | Progress history | Append-only records the curves are calculated from |
| Ore pianificate | Planned hours | Expected hours for a progress item; when missing, those of the linked WBS node are used |
| Lavoro prodotto | Work produced | Panel with planned, produced and logged hours; technical names EV, PV, AC, CPI and SPI |
| Mappatura colonne | Column mapping | Aliases and identity fields configured per site and import family |
| Identità di riga | Row identity | Fields that identify a row between one import and the next |
| Import di pianificazione | Planning import | Upload of an xlsx export with preview and confirmation, with no deletions |
| Bundle completo | Complete bundle | A data load closed in full for one project scope; reporting shows the latest one for each scope |
| Stato importazioni | Import status | Read-only view with the counts of the latest complete bundle per scope |
| Assistente dati | Data assistant | Question panel over the site data, read-only |
| Impostazioni | Settings | Currency and separators for amounts and numbers, stored in the browser |
| Deviazione | Deviation | Imported deviation, with status, priority and dates |
| Consuntivazione ore | Time entries | View where the hours of an attendance day are assigned to a progress item |
| Ore registrate | Logged hours | Hours entered in the application, assigned to an attendance day and a progress item |
| Ore da export ERP | ERP booked hours | Hours already allocated in the planning export: the export snapshot, not current availability |
| Impatto economico | Cost impact | Internal claim linked to one or more deviations, with amount and result |
| Esito | Result | Closure of a cost impact: `settled`, `dropped` or `rejected` |
| Allegato | Attachment | File linked to a task, diary, site or HSE event |
| Invito personale | Personal invitation | Single-use invitation through which whoever administers the application opens an account |
| Ruolo di cantiere | Site role | `owner`, `editor`, `verifier`, `viewer` |
| Amministratore del cantiere | Site administrator | The site's `owner` role |
| Evidenza | Evidence | Text note accompanying the submission |
| Appartenenza | Membership | User-site link with a role |

The English terminology is what the interface uses when **EN** is selected; the technical values (`todo`, `in_progress`, `to_verify`, `closed`, `blocked`) stay identical in both languages.


## Group labels and individual record statuses

| Level | Label | Meaning |
| :-- | :-- | :-- |
| Indicator / KPI | Deviations in management | open + approved + in progress + work completed |
| Board column or group | To start | aggregate of `open` + `approved`; it is not a status |
| Individual record status | Open | only the `open` status |
| Individual record status | Approved / In progress / Work completed / Closed / Rejected | the individual record status |
| Progress report column | Open | all deviations not closed and not rejected, **including a missing status** |

**Deviations in management**, **To start** and **Open** are not interchangeable: the first is an indicator, the second a group, the third a status of the individual record.
