---
title: Cantiere e giorno operativo
description: Cos'è un cantiere in SiteAssistant e come viene definito il giorno operativo.
---

Il **cantiere** è l'unità organizzativa di SiteAssistant: raccoglie attività, diario, luoghi, asset, anagrafica e tutti gli altri moduli. Ogni vista lavora sul **cantiere selezionato**, quello scelto nel selettore in intestazione (vedi [Funzioni comuni](../../guida/funzioni-comuni/)). La terminologia è nel [Glossario](../../riferimento/glossario/).

## Il cantiere

Un cantiere ha un **codice**, un **nome**, una località e le date di inizio e fine; porta inoltre una giurisdizione, un fuso orario (`time_zone`, predefinito **Europe/Rome**, **Europe/London** per i cantieri UK) e un'ora di taglio (`day_cutoff_time`, predefinita **06:00**), usata per il giorno operativo.

Le persone entrano nel cantiere come membri con un ruolo — `owner`, `editor`, `verifier`, `viewer` — e ogni membro può avere gli accessi per modulo concessi o negati dall'owner: vedi [Utenti e ruoli](../utenti-ruoli/). Senza un ruolo nel cantiere, il cantiere non esiste per quell'account.

## Il giorno operativo

Il giorno operativo non inizia a mezzanotte: inizia all'**ora di taglio** del cantiere nel suo fuso orario. Con l'impostazione predefinita, un istante prima delle 06:00 locali appartiene al giorno precedente. Il giorno operativo è calcolato dal server a partire da `time_zone` e `day_cutoff_time` del cantiere.

Nel diario il giorno operativo è l'etichetta **Giorno operativo** (**Operational day** in inglese).

## I turni

Ogni giorno operativo ha due turni, in orari locali del cantiere:

- **Turno diurno** (`day`): dall'**ora di taglio** del cantiere alle 18:00 locali — con il valore predefinito 06:00, quindi 06:00–18:00;
- **Turno notturno** (`night`): il resto della giornata, cioè dalle 18:00 all'ora di taglio del giorno successivo.

Se il cantiere imposta un'ora di taglio diversa, il confine tra i turni si sposta con essa: con taglio alle 08:00, le 07:30 sono ancora turno notturno.

Vale la regola **Un giorno operativo, due turni**: un contributo di diario per cantiere, giorno operativo e turno. Il turno notturno è associato al giorno che scegli, anche se termina dopo mezzanotte. Un secondo contributo per lo stesso cantiere, giorno e turno è rifiutato come duplicato. Vedi [Diario di cantiere](../../moduli/diario/).
