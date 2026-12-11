---
title: Stato della release
description: Candidato al rilascio, tag preservati, controlli necessari e limiti noti.
---

# Stato della release

## Fonte di verità

- **Candidato release**: `v0.1.0-beta.2` — nuovo tag proposto, **non creato** (owner-gate)
- **Commit applicativo del candidato**: `127e8fefbd1d8d37b97ecc5aad105e2385fccc23` (merge PR #266, 2026-12-11T13:44:07Z)
- **Release pubblicata precedente**: `v0.1.0-beta` → `6abe52b` (2026-12-09T16:06:56Z) — **preservata, non rinominata o repubblicata**

## Controlli

| Check | Esito |
|---|---|
| CI post-merge (Test SQLite/PGlite + PostgreSQL reale) | **success** (run 48794972311) |
| Codex review (PR head ae16a65c) | **clean** — has_unresolved_findings: false |
| Tree equivalence (head → merge) | **verificata** — entrambi tree=`a15717bb9cae980ac6948e70ea775ea92e7d5a52` |
| Railway deploy | **SUCCESS** — `6f3cebaa-31b4-4a9c-b2e1-9b99157771a5`, commitHash=`127e8fe` (2026-12-11T13:44:40Z) |
| Health live | **ok** — `{"status":"ok","auth_bypass":false}` |

## Limiti noti — dichiarati

1. **Service worker cache**: `siteassistant-v15-92` invariata; `app.mjs` precachato cache-first → visitatori ricorrenti potrebbero restare sul bundle pre-fix; bump `VERSION` in un follow-up (fuori perimetro).
2. **CLS**: 0.5211 (down da 0.9225) ma sopra la soglia "poor" di 0.25; residuo shift dal FOOTER/banner.
3. **Conflitto 401 via SW** (`offline-access-denied`) → logout senza banner e badge azzerato; 401 live (primo `/api/auth/me`) → banner esatto sì.
4. **PG flake**: 2 test concorrenti `POST /api/tasks` marginali sotto carico runner; 10/10 isolamento, CI verdi recente.
5. **Task demo residuo**: `12a0ff04` "Centrare il nastro di trasferimento" resta `in_progress` sul server demo (effetto collaterale sync test). No transizioni `in_progress→todo` disponibili; da segnalare a chi cura il seed demo.

## Decisioni owner richieste (NON richieste ancora)

- Conferma tag `v0.1.0-beta.2` su `127e8fe` (nuovo tag — non retag)
- Accettare lacune FIX 2 (SW 401) e FIX 3 (CLS >0.25) come UX-improvement
- Decisioni privacy #35, retention scheduler, iDrive lifecycle

## Stato

**RELEASE CANDIDATE**, non RELEASE READY. Stato finale, non promozione.
