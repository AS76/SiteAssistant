---
title: Stato della release
description: Candidato al rilascio, tag preservati, controlli necessari e limiti noti.
---

# Stato della release

## Fonte di verità

- **Candidato release**: `v0.1.0-beta.2` — nuovo tag proposto (owner-gate; non creato)
- **Commit applicativo del candidato**: `345d33ea` (merge PR #269, 2026-12-11T15:55:22Z) — PR #266/267/268/269 tutti merged
- **Release pubblicata precedente**: `v0.1.0-beta` → `6abe52b` (2026-12-09T16:06:56Z) — **preservata integralmente**

## Controlli

| Check | Esito |
|---|---|
| CI post-merge (Test SQLite/PGlite + PostgreSQL reale) | **success** (post-merge a 345d33ea) |
| Codex review (PR head f28ef6cb) | **clean** — has_unresolved_findings: false |
| Tree equivalence (head → merge) | **verificata** — entrambe `fbfa8a05b82657adace692569e24b240e1a8948c` (PR #269) |
| Railway deploy | **SUCCESS** — commitHash=`345d33ea` |
| Health live | **ok** — `{"status":"ok","auth_bypass":false}` |
| SW update cycle (real) | **verificato** — v15-92 → v15-94 in ~2.5s; coda offline preserved; op IndexedDB intatte |

## Limiti noti — dichiarati (accettati dal owner per la beta)

1. **Service worker cache**: `siteassistant-v15-94` ✓ — visitatori ricorrenti ricevono i fix via bump SW.
2. **CLS**: 0.4009 (post-revert) — migliorato da 0.9225 ma sopra soglia "poor" 0.25; accettato dal owner come UX-improvement. Residuo dal FOOTER/banner.
3. **Upload toast**: server-confirmed path OK ("Allegato registrato"); uncertain path OK ("Esito non confermato"); evidência upload non idempotente silenzioso (nessun falso positivo); accettato dal owner.
4. **iOS/Android fisici**: non verificati — accettato dal owner (solo emulazione Chromium).
5. **PG flake**: 2 test concorrenti marginali sotto carico runner; 10/10 isolamento; non bloccante per beta.
6. **Runtime version endpoint**: assente — accettato dal owner; identity via asset hashes.
7. **Conflitto 401 via SW**: ora verificato OK (banner esatto + badge preserved + ops intatte).

## Decisioni owner (2026-12-11)

- Accettazione residui UX (CLS, toast, iOS/Android, PG flake, assenza endpoint version) — **accettati**
- Demo tasks 12a0ff04 / 773d0c20 / 0e654dcf / b0a4f56e — stati conservati nelle evidenze private; ripristino via normale ciclo seed demo
- Privacy #35 — separata da decisione tecnica di distribuzione del software open source
- Tag v0.1.0-beta.2 — NEW tag su `345d33ea` + docs commit (da pubblicare come pre-release) — pending conferma esplicita owner

## Stato

**RELEASE CANDIDATE** — non RELEASE READY fino a pubblicazione del tag. Stato finale del mandato di stabilizzazione.
