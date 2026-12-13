---
title: Versione della demo
description: Quale applicazione è distribuita, quale documentazione la descrive e come verificare i due valori.
---

# Versione della demo

Questa pagina rende confrontabili la documentazione che stai leggendo e l’applicazione disponibile sulla demo.

Con la release stabile `v0.2.0` (tag creato il 2026-12-12):

| Voce | Valore |
|---|---|
| Release | `v0.2.0` (release stabile) |
| Commit applicativo della release | `e3132a15` (v0.1.1 `e7ff44cf` + refresh Rev2 #290 + polish #292) |
| Asset statici | `siteassistant-v15-109` |
| Schema database | `112` (nel repository; l'applicazione applica le migrazioni all'avvio) |
| Documentazione versione | allineata al commit `e3132a15` |
| Release pubblicata precedente | `v0.1.1` (`e7ff44cf`, 2026-12-12) |

> La release `v0.1.1` (`e7ff44cf`) è preservata integralmente. `v0.2.0` è un **nuovo** tag sul commit del refresh Rev2, non un retag.

## Come verificare

- Aprire `<URL_DEMO>/sw.js` e cercare `siteassistant-v15-109`, dove `<URL_DEMO>` è l’indirizzo della demo fornito dall’operatore.
- Aprire `<URL_API>/api/health`, dove `<URL_API>` è l’URL di base dell’API fornito dall’operatore insieme all’indirizzo della demo: deve rispondere `200` con `"status":"ok"` e `"auth_bypass":false`.
- Aprire la pagina [API REST](../../riferimento/api/) per il contratto pubblico.
- Aprire la pagina [Stato della release](../../amministrazione/release-status/) per la situazione corrente e i limiti noti.

## Perché è utile

La documentazione descrive un comportamento, non una data. Questo riquadro permette a chi prova la demo di capire subito se sta usando la versione descritta o una successiva, senza aprire il repository.
