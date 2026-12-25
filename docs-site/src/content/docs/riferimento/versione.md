---
title: Versione dell'installazione
description: Quale applicazione esegue l'installazione, quale documentazione la descrive e come verificare i due valori.
---

# Versione dell'installazione

Questa pagina rende confrontabili la documentazione che stai leggendo e l'installazione da cui la stai usando, il cui indirizzo è fornito da chi la gestisce.

Con la release stabile `v0.2.0` (tag creato il 2026-12-12):

| Voce | Valore |
|---|---|
| Release | `v0.2.0` (release stabile) |
| Commit applicativo della release | `e3132a15` (v0.1.1 `e7ff44cf` + refresh Rev2 #290 + polish #292) |
| Asset statici | `siteassistant-v15-149` (valore corrente in `app/sw.js`) |
| Schema database | `127` (ultima migrazione nel repository; l'applicazione applica le migrazioni all'avvio) |
| Documentazione della release | allineata al commit `e3132a15` |
| Release pubblicata precedente | `v0.1.1` (`e7ff44cf`, 2026-12-12) |

> La release `v0.1.1` (`e7ff44cf`) è preservata integralmente. `v0.2.0` è un **nuovo** tag sul commit del refresh Rev2, non un retag.

Le righe **Asset statici** e **Schema database** riportano i valori correnti del repository e possono essere successivi alla release pubblicata: la release resta `v0.2.0`. Un'installazione può eseguire una build successiva a quella della release, e i due valori servono proprio a capire quale.

## Come verificare

- Aprire `<URL_INSTALLAZIONE>/sw.js` e cercare `siteassistant-v15-149`, dove `<URL_INSTALLAZIONE>` è l'indirizzo dell'installazione fornito dall'operatore.
- Aprire `<URL_API>/api/health`, dove `<URL_API>` è l'URL di base dell'API fornito dall'operatore insieme all'indirizzo dell'installazione: deve rispondere `200` con `"status":"ok"` e `"auth_bypass":false`.
- Leggere lo schema applicato all'ambiente interrogando la tabella delle migrazioni, `select max(version) from schema_migrations` (con PostgreSQL la tabella sta nello schema configurato per la connessione): il numero nel repository è `127`, quello di un ambiente può essere uguale o inferiore, perché le migrazioni si applicano all'avvio.
- Aprire la pagina [API REST](../../riferimento/api/) per il contratto pubblico.
- Aprire la pagina [Stato della release](../../amministrazione/release-status/) per la situazione corrente e i limiti noti.
- Aprire la pagina [Matrice delle funzioni](../../riferimento/matrice-funzioni/) per sapere quali funzioni sono disponibili, disattivabili o assenti.

## Perché è utile

La documentazione descrive un comportamento, non una data. Questo riquadro permette a chi usa l'installazione di capire subito se sta usando la versione descritta o una successiva, senza aprire il repository.
