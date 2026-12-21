# SiteAssistant — Design System

Stable reference for UI, UX and handoff. Source of the values: `app/styles.css` (`:root`). The values are exported in [`design-system.tokens.json`](design-system.tokens.json).

**Direction:** «Tavola di cantiere» — industrial, flat, mineral and graphite; IBM Plex Sans for interface and headings, IBM Plex Mono for codes and figures.

**Main rule:** no colour, font or radius outside these tokens. Exceptions are declared and approved, never introduced silently.

## 1. Tokens

### 1.1 Surfaces and ink

| Token | Value | Use |
|---|---|---|
| `--bg-canvas` | `#F2F1EC` | Page background (alias `--paper`) |
| `--bg-hero` | `#EFEFE5` | Public cover band |
| `--surface` | `#FCFBF8` | Cards, panels, dialogs, inputs |
| `--surface-2` | `#EAE8E0` | Table headers, demo/offline banners, row hover, selected rows |
| `--surface-3` | `#DFDDD3` | Subtle bands, secondary hover, neutral pills |
| `--shell-dark` | `#1C2421` | Desktop rail (≥1180px), cover masthead, login aside (aliases `--sidebar`, `--shell-context`) |
| `--shell-dark-2` | `#212F27` | Hero monitor and dark technical panels |
| `--shell-dark-elev` | `#354639` | Evidence card inside a dark panel |
| `--on-dark` | `#F5F6F0` | Primary text on dark surfaces |
| `--on-dark-muted` | `#CBD5CE` | Secondary text on dark surfaces |
| `--ink` | `#1A1D1F` | Primary text, headings, KPI values |
| `--ink-2` | `#4A5056` | Secondary text, labels, quiet actions (alias `--muted`) |
| `--ink-3` | `#61686F` | Tertiary metadata and placeholders at ≥12px; AA on both mineral surfaces |
| `--rule` | `#D5D4CC` | Panel borders, dividers, table rows (alias `--line`) |
| `--rule-2` | `#737A76` | Form controls, secondary buttons, non-text indicators (alias `--rule-strong`) |
| `--rule-dark` | `#526053` | Borders on `--shell-dark` / `--shell-dark-2` |

### 1.2 Semantic colours and focus

| Token | Value | Use |
|---|---|---|
| `--action` | `#154D45` | Primary action, active selection (alias `--green`, `--brick`) |
| `--action-deep` | `#0F3A34` | Hover/pressed primary action |
| `--action-tint` | `#E5F0ED` | `In corso`, selection tint |
| `--on-action` | `#FFFFFF` | Text on the primary action |
| `--hero-cta` | `#27382C` | Primary CTA on the public cover |
| `--on-hero-cta` | `#F7F8EF` | Text on the cover CTA |
| `--amber` | `#FFC866` | Priority signal on dark: active rail item, brand monogram, `DEMO` |
| `--amber-signal` | `#FFD076` | Priority border inside the dark monitor |
| `--amber-bg` | `#FBF3E4` | Priority block and attention notices (live-module compatibility pair) |
| `--amber-border` | `#8C421C` | 4px left border and priority tag on light (alias `--orange`) |
| `--amber-ink` | `#462A1A` | Text inside the amber block |
| `--warning` | `#A64B2A` | Warning semantics of the new shared primitives (badges, row variants) |
| `--warning-bg` | `#FDF1EC` | Warning badge background and blocked-action notes |
| `--verified` | `#155E42` | `Verificata` / released states, distinct from the interaction colour `--action` |
| `--verified-bg` | `#E7F4EE` | Verified badge background |
| `--review` | `#264785` | `Da verificare`, verification context, focus ring on light |
| `--review-bg` | `#EDF2FA` | Verification badge and informational notes |
| `--critical` | `#991B1B` | Blocker errors, destructive confirmation, `Bloccata` |
| `--critical-bg` | `#FEF2F2` | Critical badge and error banner |
| `--focus-light` | `#264785` | `outline` on light surfaces (alias of `--review`) |
| `--focus-dark` | `#FBBF24` | `outline` on rail, masthead and monitor |

The `--amber*` pair stays as the compatibility pair of the migrated live modules; `--warning` / `--warning-bg` is the destination pair for the new shared primitives. No rename happens in this release.

Historical aliases kept for incremental migration: `--paper`, `--muted`, `--line`, `--green`, `--pale`, `--orange`, `--brick`, `--brick-deep`, `--brick-tint`, `--sidebar`, `--shadow: none`. Compatibility aliases added with the 2026-12-21 palette alignment: `--rule-strong: var(--rule-2)` and `--shell-context: var(--shell-dark)`.

**Contrast, calculated on the token values (no WCAG certification claim; asserted in `tests/desktop-navigation.test.mjs`):** ink on canvas **14.98:1**; ink on hero **14.64:1**; ink on surface **16.36:1**; ink-2 on canvas **7.22:1**; ink-3 on canvas **4.99:1**; white on action **9.64:1**; cover text on cover CTA **11.63:1**; review on review-bg **8.04:1**; critical on critical-bg **7.60:1**; warning on warning-bg **5.18:1**; verified on verified-bg **6.85:1**; amber-border on amber-bg **6.54:1**; amber-ink on amber-bg **11.55:1**; on-dark on shell-dark **14.60:1**; on-dark on shell-dark-2 **12.88:1**. Control border `--rule-2` (`--rule-strong`) on surface **4.25:1** and focus ring `--focus-light` on `--amber-bg` **8.20:1**, both above the 3:1 non-text threshold.

### 1.3 Type, space and shape

- **Families:** IBM Plex Sans (interface and headings), IBM Plex Mono with `tabular-nums` (codes, dates, hours, money, counters). Both are self-hosted in `app/assets/fonts/`; no external font is loaded and the CSP is unchanged.
- **Scale:** hero `clamp(36px, 6.2vw, 76px)/0.98` 700 `-0.05em`; page `clamp(26px, 3vw, 34px)/1.08` 700 `-0.03em`; KPI `clamp(24px, 2.4vw, 32px)/1.1` 600 mono; section `19px/1.25` 700; subhead `11.5px/1.3` 700 uppercase `0.07em`; body `15px/1.5`; meta `12.5px/1.4`; badge `11.5px/1.2` 700. No operational label below 11px; table cells at least 13px desktop.
- **Spacing:** 4px scale — 4, 8, 12, 16, 20, 24, 32, 48.
- **Gutters:** `16px` below 640px, `24px` at 640–1179px, `clamp(24px, 2.4vw, 36px)` at ≥1180px.
- **Radii:** `--radius-sm: 3px` (badges, buttons, inputs, inline items), `--radius-md: 5px` (panels, cards, tables, monitor), `--radius-lg: 8px` (dialogs and overlays only; full-screen dialogs at ≤620px use 0). `--radius: 3px` remains the compatibility alias.
- **Elevation:** `--shadow: none` on base planes. Only overlays use `--shadow-overlay: 0 18px 42px rgba(24, 39, 31, 0.16)`.
- **Focus:** `outline: 2px solid var(--focus-light); outline-offset: 2px` on light; `var(--focus-dark)` on rail, masthead, monitor and login aside. Never `outline: none` without a replacement.

## 2. Components

### Shell and navigation
- Desktop rail ≥1180px: 224px, `--shell-dark`, brand monogram `S` in an amber square, `Oggi` first, then three `<details class="nav-group">` sections. Active item: amber text, amber left border 3px, `rgba(255,200,102,.12)` background, minimum 44px.
- Context topbar: `--surface`, 1px `--rule` bottom border. Site selector with a mono code pill; operational day with shift; actor and effective role; compact AI, settings (monoline SVG, no emoji), manual, language and sign-out.
- Mobile (<640px): fixed bottom bar 56px plus safe area, active item marked by a 2px `--action` top border. Labels stay on one line at 320px.
- Public cover uses the dark masthead (`html[data-session="none"]`) and the industrial hero.

### Buttons
- **Primary:** `--action` background and border, `#FFFFFF` text; hover `--action-deep`; minimum 48px on primary CTAs.
- **Secondary:** `--surface`, `--rule-2` border, `--ink` text; hover `--surface-2`.
- **Danger:** `--critical` text and border on `--critical-bg`.
- **Disabled:** opacity 0.5, `cursor: not-allowed`. One dominant action per view.

### Badge and state
- Base: 11.5px, 700, 3px radius, 1px border. Every state carries glyph + word: `○ Da fare`, `▶ In corso`, `◆ Da verificare`, `▲ Bloccata`, `✓ Chiusa`, `→ In arrivo`.
- Amber is for priority/attention; critical red for blockers and destructive outcomes; review blue for verification; green for positive operational states. Colour is never the only channel.
- Orthogonal states stay separate: record status, source/completeness, permission and offline sync.

### Panel, card and list
- 1px `--rule` border, `--radius-md`, `--surface`, no shadow. Header band `--surface-2`.
- Operational row: minimum 56px, 1px `--rule` separator, `--surface-2` hover.
- Priority block: `--amber-bg`, 1px `--rule`, 4px `--amber-border` left, title 18–22px, one primary CTA `Apri il blocco` at 48px.

### Table
- Header 11.5px, uppercase, `--surface-2`; cells 13px; numbers mono and tabular.
- Below 800px tables collapse into cards through `data-label`; only the owner permission matrix and print reports scroll horizontally.
- Sorting uses `<th scope="col" aria-sort>` with a `<button class="th-sort">` child, never `role="button"` on the cell.

### Form
- Visible label above the field; help text in `--ink-2`. Controls use `--rule-2`, `--radius-sm`, minimum 44px, and 16px text on phones to prevent iOS zoom.
- Errors sit under the field or in a `role="alert"` banner, with text and `aria-invalid` where applicable; the user's input is preserved.

### Empty, loading, error, offline
- **Empty:** shared `.empty` with a 28px glyph, 18px bold title, causal text in `--ink-2`, at most one primary action.
- **Loading:** `aria-busy="true"`, skeleton bars on `--surface-2` with reserved height; animation disabled under `prefers-reduced-motion`.
- **Error:** critical banner with explicit 404 / 403 / 409 / 401 / network wording and a working retry.
- **Offline:** persistent banner under the topbar: `▲ Modalità offline`, `▶ N modifiche in coda`, `◆ Esito non confermato`, review context in `--review-bg`.

### Dialog
- `--surface`, `--rule-2` border, `--radius-lg`, `--shadow-overlay`, backdrop `rgba(24,39,31,.48)`.
- Stable header with title and 44×44 close button across loading and loaded states; focus returns to the trigger; unsaved-draft guard preserved.

## 3. Responsive

| Breakpoint | Behaviour |
|---|---|
| ≥ 1180px | Fixed rail 224px; topbar shows site, operational day, actor/actions; actor name visible |
| 640–1179px | Topbar with brand/actions, site + operational day, horizontal navigation |
| < 640px | Bottom bar 56px + safe area; topbar brand/actions; site selector full width; KPI grid 2 columns |
| ≤ 520px | Module grids collapse; tables become cards; filters wrap; page title 26px |
| 320px | No horizontal page scroll; 6 bottom slots at 10.5px labels; 24–26px page title; KPI 2 columns |

What must never disappear on mobile: offline/sync state, status badge with text, the role's primary action, the record identifier, the reason for a block or a rejection.

## 4. Accessibility — non-negotiable rules

1. AA contrast: 4.5:1 for normal text, 3:1 for large text and graphic indicators.
2. Never communicate a state with colour alone: text, icon or shape is required.
3. Touch target ≥ 44×44 on pointer coarse; primary CTA 48px; no tabular data below 13px.
4. Visible focus on every interactive element; tab order = DOM order.
5. Errors and confirmations announced (`role="alert"`, `aria-live`), not only visual.
6. Photos: descriptive alt (what, where, when), not the file name.
7. Destructive actions: explicit confirmation or undo; never silent.
8. Viewport zoom must not be disabled.

## 5. What not to do

- Introduce new hex values, gradients, fonts or radii outside `:root`.
- Use `--ink-3` as the only carrier of essential text.
- Use `role="button"` on `<th>`.
- Reuse red/amber for decoration: they mean block or attention.
- Replace labels with icons only on touch.
- Hide filters or records without an alternative path.

## 6. Maintenance

1. The value is born in `app/styles.css` (`:root`).
2. `design-system.tokens.json` is regenerated from the same block.
3. Pixel owns semantics and usage; Codex implements values and consistency tests.
4. `tests/desktop-navigation.test.mjs` fails if CSS and JSON diverge or if a contrast pair drops below its threshold. The same suite checks the token values.
5. Every exception must be written in the "Approved exceptions" section with reason and date.

## Approved exceptions

- **Concept 04 palette alignment (2026-12-21, slice V1-A):** the palette moves to the Concept 04 values — `--bg-canvas #F2F1EC`, `--surface #FCFBF8`, `--surface-2 #EAE8E0`, `--surface-3 #DFDDD3`, `--shell-dark #1C2421`, `--ink #1A1D1F`, `--ink-2 #4A5056`, `--ink-3 #61686F`, `--rule #D5D4CC`, `--rule-2 #737A76`, `--on-dark #F5F6F0`, `--on-dark-muted #CBD5CE`, `--action #154D45`, `--action-deep #0F3A34`, `--action-tint #E5F0ED`, `--review #264785`, `--review-bg #EDF2FA`, `--critical #991B1B`, `--critical-bg #FEF2F2`, `--focus-light #264785`, `--focus-dark #FBBF24` — with new semantic pairs `--warning #A64B2A` / `--warning-bg #FDF1EC` and `--verified #155E42` / `--verified-bg #E7F4EE` (the `--amber*` pair is kept for the live modules), compatibility aliases `--rule-strong` and `--shell-context`, and `app/index.html` `theme-color` / web manifest aligned to `#F2F1EC` / `#154D45`. `--serif` stays IBM Plex Sans and `--text-page` is untouched (deferred to V2). Pre-existing hex values outside `:root` remain legacy until a dedicated cleanup sweep.
- **Operational modules migrated (2026-12-12, slice 2):** Tasks, Deviations, Diary, Progress, Settings and the secondary registers (WIR/NCR, HSE, documents, correspondence, tools, places, handover, import status) now resolve surfaces, tables, badges, toolbars and record cards to these tokens. Earlier module rules survive only where they describe layout; the semantic badge palettes are overridden by the shared badge layer. The print report and the hero grid texture stay as declared below.
- **Hero grid texture (2026-12-12):** the dark monitor keeps the 25px repeating grid from the approved reference; it is a texture inside an isolated panel, never a gradient on a content surface.
- **Legacy print rules (2026-12-12):** the printable report keeps its A4 black/white overrides, including `currentColor` bars, so it remains legible on paper.
