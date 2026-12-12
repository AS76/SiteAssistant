---
title: Stato della release
description: Candidato al rilascio stabile, tag preservati, controlli necessari e limiti noti.
---

# Stato della release

## Fonte di verità

- **Release stabile pubblicata**: `v0.1.0` — tag creato il 2026-12-12
- **Commit applicativo della release**: `43d4f9d3` — slice 1 (#279), slice 2 (#282), fix checkbox (#283), slice 4 (#284)
- **Release pubblicata precedente**: `v0.1.0-beta.3` → `74460acd` (2026-12-12) — **preservata integralmente**

## Controlli

| Check | Esito |
|---|---|
| CI su #279, #282, #283 e #284 (SQLite/PGlite, PostgreSQL reale, C03 browser, scan, pr-language, Changes) | **success** |
| Codex review su #279, #282, #283 e #284 | **clean** — nessun finding non risolto |
| Test locali | **3232 test, 3194 passati, 0 falliti, 38 skipped**; `test:schema` 9/9 |
| Railway deploy | **SUCCESS** — la demo serve `siteassistant-v15-100` con il CSS della slice 2, il fix checkbox e i fix mobile |
| Health live | **ok** — `{"status":"ok","auth_bypass":false}` |
| Verifica indipendente Max desktop/mobile | **PASS** — 4 difetti mobile chiusi sul deploy `v15-100`; residui cosmetici dichiarati |
| Screenshot del manuale | **aggiornati** — 64 PNG IT/EN, build e link check verdi |

## Limiti noti — da dichiarare nella release

1. **Dispositivi fisici iOS/Android**: non verificati; la verifica è su Chromium con viewport mobili.
2. **Safari**: non verificato in questa release.
3. **Contrasto misurato**: la palette segue la specifica AA/AAA, ma non è stato eseguito un audit strumentale completo.
4. **Badge residui**: in Avanzamento e Panoramica restano alcuni chip di fonte/livello senza glifo (es. «Non dichiarata», «Normale»); sono cosmetici e non cambiano la lettura.
5. **Ordinamento su telefono**: le tabelle diventano card e l'ordinamento da intestazione non è disponibile; si usano i menu sopra la tabella.

## Stato

**RELEASE READY** — `v0.1.0` pubblicata; verifica Max superata, screenshot aggiornati. Restano i limiti dichiarati sopra.
