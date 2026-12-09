---
title: Versione della demo
description: Quale applicazione è distribuita, quale documentazione la descrive e come verificare i due valori.
---

# Versione della demo

Questa pagina rende confrontabili la documentazione che stai leggendo e l’applicazione disponibile sulla demo.

Alla data del **9 dicembre 2026**, con la pubblicazione della release `v0.1.0-beta`:

| Voce | Valore |
|---|---|
| Release pubblicata | `v0.1.0-beta` |
| Commit applicativo della release | `6abe52b` |
| Asset statici | `siteassistant-v15-92` |
| Schema database | `108` (nel repository; l'applicazione applica le migrazioni all'avvio) |
| Documentazione aggiornata al commit | `6abe52b` (alla pubblicazione della release) |

## Come verificare

- Aprire `<URL_DEMO>/sw.js` e cercare `siteassistant-v15-92`, dove `<URL_DEMO>` è l’indirizzo della demo fornito dall’operatore.
- Aprire `<URL_API>/api/health`, dove `<URL_API>` è l’URL di base dell’API fornito dall’operatore insieme all’indirizzo della demo: deve rispondere `200` con `"status":"ok"` e `"auth_bypass":false`.
- Aprire la pagina [API REST](../../riferimento/api/) per il contratto pubblico.

Se i valori non coincidono, la demo è stata aggiornata dopo questa pagina: la release più recente prevale. La pagina viene aggiornata al momento della release, senza un nuovo sistema di versionamento.

## Perché è utile

La documentazione descrive un comportamento, non una data. Questo riquadro permette a chi prova la demo di capire subito se sta usando la versione descritta o una successiva, senza aprire il repository.
