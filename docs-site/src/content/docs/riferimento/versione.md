---
title: Versione della demo
description: Quale applicazione è distribuita, quale documentazione la descrive e come verificare i due valori.
---

# Versione della demo

Questa pagina rende confrontabili la documentazione che stai leggendo e l’applicazione disponibile sulla demo.

Con il candidato release `v0.1.0-beta.2` (nuova release candidata — **in attesa di approvazione owner**, non rinominare o ripubblicare la release esistente `v0.1.0-beta`):

| Voce | Valore |
|---|---|
| Candidato release | `v0.1.0-beta.2` (nuovo tag proposto; non creato) |
| Commit applicativo del candidato | `127e8fe` (merge PR #266, 2026-12-11) |
| Asset statici | `siteassistant-v15-92` (invariata — cambio cache SW non ancora fatto) |
| Schema database | `112` (nel repository; l'applicazione applica le migrazioni all'avvio) |
| Documentazione versione | candidata al commit `127e8fe` (merge PR #266) |
| Release pubblicata precedente | `v0.1.0-beta` (`6abe52b`, 2026-12-09) |

> La release `v0.1.0-beta` (`6abe52b`) è preservata. La release `v0.1.0-beta.2` sarà un **nuovo** tag su `127e8fe`, non un retag. Conferma owner richiesta prima della pubblicazione.

## Come verificare

- Aprire `<URL_DEMO>/sw.js` e cercare `siteassistant-v15-92`, dove `<URL_DEMO>` è l’indirizzo della demo fornito dall’operatore.
- Aprire `<URL_API>/api/health`, dove `<URL_API>` è l’URL di base dell’API fornito dall’operatore insieme all’indirizzo della demo: deve rispondere `200` con `"status":"ok"` e `"auth_bypass":false`.
- Aprire la pagina [API REST](../../riferimento/api/) per il contratto pubblico.
- Aprire la pagina [Stato della release](../../amministrazione/release-status/) per la situazione corrente e i limiti noti.

## Perché è utile

La documentazione descrive un comportamento, non una data. Questo riquadro permette a chi prova la demo di capire subito se sta usando la versione descritta o una successiva, senza aprire il repository.
