---
title: Release status
description: Stable release candidate, preserved tags, required checks, and known limits.
---

# Release status

## Source of truth

- **Stable release published**: `v0.1.0` — tag created on 2026-12-12
- **Release application commit**: `43d4f9d3` — slice 1 (#279), slice 2 (#282), checkbox fix (#283), slice 4 (#284)
- **Previously published release**: `v0.1.0-beta.3` → `74460acd` (2026-12-12) — **preserved entirely**

## Checks

| Check | Outcome |
|---|---|
| CI on #279, #282, #283 and #284 (SQLite/PGlite, real PostgreSQL, C03 browser, scan, pr-language, Changes) | **success** |
| Codex review on #279, #282, #283 and #284 | **clean** — no unresolved findings |
| Local tests | **3232 tests, 3194 passed, 0 failed, 38 skipped**; `test:schema` 9/9 |
| Railway deploy | **SUCCESS** — the demo serves `siteassistant-v15-100` with the slice 2 CSS, the checkbox fix and the mobile table fixes |
| Live health | **ok** — `{"status":"ok","auth_bypass":false}` |
| Max independent desktop/mobile verification | **PASS** — 4 mobile defects closed on deploy `v15-100`; cosmetic residuals declared |
| Manual screenshots | **updated** — 64 IT/EN PNGs, build and link check green |

## Known limitations — to declare in the release

1. **Physical iOS/Android devices**: not verified; verification uses Chromium with mobile viewports.
2. **Safari**: not verified in this release.
3. **Measured contrast**: the palette follows the AA/AAA specification, but a full instrumented audit was not run.
4. **Residual badges**: in Site progress and Overview a few source/level chips still lack a glyph (e.g. "Undeclared", "Normal"); they are cosmetic and do not change the reading.
5. **Sorting on phones**: tables become cards and header sorting is unavailable; use the menus above the table.

## Status

**RELEASE READY** — `v0.1.0` published; Max verification passed, screenshots updated. The declared limits above remain.
