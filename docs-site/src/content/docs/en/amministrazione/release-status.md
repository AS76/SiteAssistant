---
title: Release status
description: Release candidate, preserved tags, required checks, and known limits.
---

# Release status

## Source of truth

- **Release candidate**: `v0.1.0-beta.2` — proposed new tag, **not created** (owner-gate)
- **Candidate application commit**: `127e8fefbd1d8d37b97ecc5aad105e2385fccc23` (PR #266 merge, 2026-12-11T13:44:07Z)
- **Previously published release**: `v0.1.0-beta` → `6abe52b` (2026-12-09T16:06:56Z) — **preserved, not renamed or republished**

## Checks

| Check | Outcome |
|---|---|
| Post-merge CI (Test SQLite/PGlite + PostgreSQL reale) | **success** (run 48794972311) |
| Codex review (PR head ae16a65c) | **clean** — has_unresolved_findings: false |
| Tree equivalence (head → merge) | **verified** — both tree=`a15717bb9cae980ac6948e70ea775ea92e7d5a52` |
| Railway deploy | **SUCCESS** — `6f3cebaa-31b4-4a9c-b2e1-9b99157771a5`, commitHash=`127e8fe` (2026-12-11T13:44:40Z) |
| Health live | **ok** — `{"status":"ok","auth_bypass":false}` |

## Known limitations — declared

1. **Service worker cache**: `siteassistant-v15-92` unchanged; `app.mjs` pre-cached cache-first → repeat visitors may remain on the pre-fix bundle; bump `VERSION` in a follow-up (out of scope).
2. **CLS**: 0.5211 (down from 0.9225) but above the "poor" 0.25 threshold; residual shift from FOOTER/banner.
3. **401 conflict via SW** (`offline-access-denied`) → logout without banner and badge cleared; live 401 (first `/api/auth/me`) → exact banner yes.
4. **PG flake**: 2 concurrent `POST /api/tasks` tests marginal under runner load; 10/10 isolation, recent CI green.
5. **Demo residual**: `12a0ff04` "Centrare il nastro di trasferimento" remains `in_progress` on demo server (sync test side-effect). No in_progress→todo transitions available; flag to demo seed owner.

## Owner decisions required (not yet requested)

- Confirm tag `v0.1.0-beta.2` on `127e8fe` (new tag — not retag)
- Accept FIX 2 (SW 401) and FIX 3 (CLS >0.25) lacune as UX-improvement
- Privacy #35 decisions, retention scheduler, iDrive lifecycle

## Status

**RELEASE CANDIDATE**, not RELEASE READY. Final, not release worthy.
