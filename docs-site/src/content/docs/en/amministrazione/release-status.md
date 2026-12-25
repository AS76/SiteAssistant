---
title: Release status
description: Published stable release, preserved tags, required checks, and known limits.
---

# Release status

> **Historical note (2026-12-19).** References to the demo describe the state at that date and are not a statement about the current state of any installation.

## Source of truth

- **Stable release published**: `v0.2.0` — Renaissance visual refresh, 2026-12-12
- **Release application commit**: `e3132a15` — v0.1.1 (`e7ff44cf`) + Rev2 refresh (#290) + blocking polish (#292)
- **Previous release**: `v0.1.1` → `e7ff44cf` (2026-12-12) — **preserved entirely**

## Checks

| Check | Outcome |
|---|---|
| CI on #290 and #292 (SQLite/PGlite, real PostgreSQL, C03 browser, scan, pr-language, Changes) | **success** (state as of 2026-12-19, release v0.2.0) |
| Codex review on #290 and #292 | **clean** — no unresolved findings (state as of 2026-12-19, release v0.2.0) |
| Local tests | **3236 tests, 3198 passed, 0 failed**; `test:schema` 9/9; C03 online/offline PASS (state as of 2026-12-19, release v0.2.0) |
| Railway deploy | **SUCCESS** — the demo serves `siteassistant-v15-109` with the Rev2 refresh and the KPI/cover polish (state as of 2026-12-19, release v0.2.0) |
| Live health | **ok** — `{"status":"ok","auth_bypass":false}` (state as of 2026-12-19, release v0.2.0) |
| Max independent desktop/mobile verification | **PASS** — Overview KPI card and 320 cover closed on `v15-109`; desktop/mobile screenshots and beta.2 comparison (state as of 2026-12-19, release v0.2.0) |
| Manual screenshots | **Max verification set** — 20 screenshots on `v15-109`; the full manual refresh was not run in this release (state as of 2026-12-19, release v0.2.0) |

## Known limitations — to declare in the release

1. **Physical iOS/Android devices**: not verified; verification uses Chromium with mobile viewports.
2. **Safari**: not verified in this release.
3. **Measured contrast**: the palette follows the AA/AAA specification, but a full instrumented audit was not run.
4. **Residual badges**: in Site progress and Overview a few source/level chips still lack a glyph (e.g. "Undeclared", "Normal"); they are cosmetic and do not change the reading.
5. **Sorting on phones**: tables become cards and header sorting is unavailable; use the menus above the table.
6. **Overview**: the page remains taller than the Rev2 board (2115 px at 1440); density is a follow-up, not a release blocker.
7. **Privacy/Cookie**: `/privacy` and `/cookie-policy` return a neutral 503 until the notice is configured; links stay visible.
8. **Authenticated EN**: not verified with the available demo credentials; the EN cover is verified.

## Status

**RELEASE READY** — `v0.2.0` published; Max verification passed, verification screenshots available. The declared limits above remain.
