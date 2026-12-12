---
title: Stato della release
description: Candidato al rilascio stabile, tag preservati, controlli necessari e limiti noti.
---

# Stato della release

## Fonte di verità

- **Release stabile pubblicata**: `v0.1.1` — patch sul fix della colonna data in Oggi, 2026-12-12
- **Commit applicativo della release**: `e7ff44cf` — v0.1.0 (`43d4f9d3`) + fix Oggi (#286) + service worker (#287)
- **Release precedente**: `v0.1.0` → `43d4f9d3` (2026-12-12) — **preservata integralmente**

## Controlli

| Check | Esito |
|---|---|
| CI su #279, #282, #283, #284, #286 e #287 (SQLite/PGlite, PostgreSQL reale, C03 browser, scan, pr-language, Changes) | **success** |
| Codex review su #279, #282, #283, #284, #286 e #287 | **clean** — nessun finding non risolto |
| Test locali | **3232 test, 3194 passati, 0 falliti, 38 skipped**; `test:schema` 9/9 |
| Railway deploy | **SUCCESS** — la demo serve `siteassistant-v15-101` con il CSS della slice 2, i fix mobile e la colonna data di Oggi |
| Health live | **ok** — `{"status":"ok","auth_bypass":false}` |
| Verifica indipendente Max desktop/mobile | **PASS** — 4 difetti mobile chiusi e colonna data di Oggi verificata su `v15-101` |
| Screenshot del manuale | **aggiornati** — 64 PNG IT/EN, build e link check verdi |

## Limiti noti — da dichiarare nella release

1. **Dispositivi fisici iOS/Android**: non verificati; la verifica è su Chromium con viewport mobili.
2. **Safari**: non verificato in questa release.
3. **Contrasto misurato**: la palette segue la specifica AA/AAA, ma non è stato eseguito un audit strumentale completo.
4. **Badge residui**: in Avanzamento e Panoramica restano alcuni chip di fonte/livello senza glifo (es. «Non dichiarata», «Normale»); sono cosmetici e non cambiano la lettura.
5. **Ordinamento su telefono**: le tabelle diventano card e l'ordinamento da intestazione non è disponibile; si usano i menu sopra la tabella.

## Stato

**RELEASE READY** — `v0.1.1` pubblicata; verifica Max superata, screenshot aggiornati. Restano i limiti dichiarati sopra.
