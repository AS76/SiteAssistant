---
title: Release status
description: Release candidate, preserved tags, required checks, and known limits.
---

# Release status

## Source of truth

- **Release candidate**: `v0.1.0-beta.2` — proposed new tag (owner-gate; not created)
- **Candidate application commit**: `345d33ea` (PR #269 merged, 2026-12-11T15:55:22Z) — PRs #266/267/268/269 all merged
- **Previously published release**: `v0.1.0-beta` → `6abe52b` (2026-12-09T16:06:56Z) — **preserved entirely**

## Checks

| Check | Outcome |
|---|---|
| Post-merge CI (Test SQLite/PGlite + PostgreSQL reale) | **success** (post-merge at 345d33ea) |
| Codex review (PR head f28ef6cb) | **clean** — has_unresolved_findings: false |
| Tree equivalence (head → merge) | **verified** — both `fbfa8a05b82657adace692569e24b240e1a8948c` (PR #269) |
| Railway deploy | **SUCCESS** — commitHash=`345d33ea` |
| Health live | **ok** — `{"status":"ok","auth_bypass":false}` |
| SW update cycle (real) | **verified** — v15-92 → v15-94 in ~2.5s; offline queue preserved; IndexedDB ops intact |

## Known limitations — declared (accepted by owner for beta)

1. **Service worker cache**: `siteassistant-v15-94` ✓ — repeat visitors receive the fixes via SW bump.
2. **CLS**: 0.4009 (post-revert) — improved from 0.9225 but above the "poor" 0.25 threshold; accepted by owner as UX-improvement. Residual shift from FOOTER/banner.
3. **Upload toast**: server-confirmed OK ("Attachment recorded"); uncertain OK ("Unconfirmed outcome"); evidence upload not idempotent silent (no false positive); accepted by owner.
4. **iOS/Android physical devices**: not verified — accepted by owner (only Chromium emulation).
5. **PG flake**: 2 concurrent `POST /api/tasks` marginal under runner load; 10/10 isolation; not blocking for beta.
6. **Runtime version endpoint**: absent — accepted by owner; identity via asset hashes.
7. **401 conflict via SW**: now verified OK (exact banner + badge preserved + ops intact).

## Owner decisions (2026-12-11)

- Acceptance of UX residuals (CLS, toast, iOS/Android, PG flake, absent runtime endpoint) — **accepted**
- Demo tasks 12a0ff04 / 773d0c20 / 0e654dcf / b0a4f56e — states preserved in private evidence; revert via normal seed demo cycle
- Privacy #35 — separate from the open-source software distribution decision
- v0.1.0-beta.2 tag — NEW tag on `345d33ea` (docs commit final target) — pending explicit owner confirmation

## Status

**RELEASE CANDIDATE** — not RELEASE READY until tag published. Final state of the stabilization mandate.
