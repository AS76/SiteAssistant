---
title: Stato della release
description: Release stabile pubblicata, tag preservati, controlli necessari e limiti noti.
---

# Stato della release

> **Nota storica (2026-12-19).** I riferimenti alla demo descrivono lo stato alla data e non sono una dichiarazione sullo stato attuale di alcuna installazione.

## Fonte di verità

- **Release stabile pubblicata**: `v0.2.0` — rifinitura visiva Renaissance, 2026-12-12
- **Commit applicativo della release**: `e3132a15` — v0.1.1 (`e7ff44cf`) + refresh Rev2 (#290) + polish bloccante (#292)
- **Release precedente**: `v0.1.1` → `e7ff44cf` (2026-12-12) — **preservata integralmente**

## Controlli

| Check | Esito |
|---|---|
| CI su #290 e #292 (SQLite/PGlite, PostgreSQL reale, C03 browser, scan, pr-language, Changes) | **success** (stato al 2026-12-19, release v0.2.0) |
| Codex review su #290 e #292 | **clean** — nessun finding non risolto (stato al 2026-12-19, release v0.2.0) |
| Test locali | **3236 test, 3198 passati, 0 falliti**; `test:schema` 9/9; C03 online/offline PASS (stato al 2026-12-19, release v0.2.0) |
| Railway deploy | **SUCCESS** — la demo serve `siteassistant-v15-109` con il refresh Rev2 e il polish della card KPI/cover 320 (stato al 2026-12-19, release v0.2.0) |
| Health live | **ok** — `{"status":"ok","auth_bypass":false}` (stato al 2026-12-19, release v0.2.0) |
| Verifica indipendente Max desktop/mobile | **PASS** — card KPI Panoramica e cover 320 chiusi su `v15-109`; screenshot desktop/mobile e confronto beta.2 (stato al 2026-12-19, release v0.2.0) |
| Screenshot del manuale | **set di verifica Max** — 20 schermate su `v15-109`; il refresh completo del manuale non è stato eseguito in questa release (stato al 2026-12-19, release v0.2.0) |

## Limiti noti — da dichiarare nella release

1. **Dispositivi fisici iOS/Android**: non verificati; la verifica è su Chromium con viewport mobili.
2. **Safari**: non verificato in questa release.
3. **Contrasto misurato**: la palette segue la specifica AA/AAA, ma non è stato eseguito un audit strumentale completo.
4. **Badge residui**: in Avanzamento e Panoramica restano alcuni chip di fonte/livello senza glifo (es. «Non dichiarata», «Normale»); sono cosmetici e non cambiano la lettura.
5. **Ordinamento su telefono**: le tabelle diventano card e l'ordinamento da intestazione non è disponibile; si usano i menu sopra la tabella.
6. **Panoramica**: la pagina resta più alta della tavola Rev2 (2115 px a 1440); la densità è un follow-up, non un blocco della release.
7. **Privacy/Cookie**: `/privacy` e `/cookie-policy` rispondono 503 neutro finché l'informativa non è configurata; i link restano visibili.
8. **EN autenticato**: non verificato con le credenziali demo disponibili; la cover EN è verificata.

## Stato

**RELEASE READY** — `v0.2.0` pubblicata; verifica Max superata, screenshot di verifica disponibili. Restano i limiti dichiarati sopra.
