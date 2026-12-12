---
title: Versione della demo
description: Quale applicazione è distribuita, quale documentazione la descrive e come verificare i due valori.
---

# Versione della demo

Questa pagina rende confrontabili la documentazione che stai leggendo e l’applicazione disponibile sulla demo.

Con la release stabile `v0.1.0` (tag creato il 2026-12-12):

| Voce | Valore |
|---|---|
| Release | `v0.1.0` (tag stabile) |
| Commit applicativo della release | `43d4f9d3` (slice 1 #279, slice 2 #282, fix checkbox #283, slice 4 #284) |
| Asset statici | `siteassistant-v15-100` |
| Schema database | `112` (nel repository; l'applicazione applica le migrazioni all'avvio) |
| Documentazione versione | allineata al commit `43d4f9d3` |
| Release pubblicata precedente | `v0.1.0-beta.3` (`74460acd`, 2026-12-12) |

> La release `v0.1.0-beta.3` (`74460acd`) è preservata integralmente. `v0.1.0` è un **nuovo** tag su `43d4f9d3`, non un retag. La verifica Max e l'aggiornamento degli screenshot sono completati.

## Come verificare

- Aprire `<URL_DEMO>/sw.js` e cercare `siteassistant-v15-100`, dove `<URL_DEMO>` è l’indirizzo della demo fornito dall’operatore.
- Aprire `<URL_API>/api/health`, dove `<URL_API>` è l’URL di base dell’API fornito dall’operatore insieme all’indirizzo della demo: deve rispondere `200` con `"status":"ok"` e `"auth_bypass":false`.
- Aprire la pagina [API REST](../../riferimento/api/) per il contratto pubblico.
- Aprire la pagina [Stato della release](../../amministrazione/release-status/) per la situazione corrente e i limiti noti.

## Perché è utile

La documentazione descrive un comportamento, non una data. Questo riquadro permette a chi prova la demo di capire subito se sta usando la versione descritta o una successiva, senza aprire il repository.
