# Audit — Modern Web Guidance applied to the SiteAssistant frontend

Date: 2026-11-15 · Author: Cleo · Scope: `app/` (vanilla JS, single dependency `pg` on the server side)
Source of the recommendations: Modern Web Guidance, Chrome team — guides `dialog`, `html`, `accessibility` (consulted via CLI, no skill installed).

## Method

1. `legacy-scan app` → **0 findings** across 33 guides (no legacy pattern detected).
2. Reading the `dialog` and `accessibility` guides and comparing them with the real implementation (`app/app.mjs`, `app/index.html`, `app/styles.css`).
3. Severity classification with Jev (`decision_evaluate`), recorded in `vps-ops/state/jev-verdicts.jsonl`.

A correct base worth acknowledging: `<dialog id="modal" aria-labelledby="modal-title">` without `role="dialog"` or `aria-modal`, opened with `showModal()`, a close button with `aria-label`, and focus return handled by the browser. Most of it is in order.

## Findings

### R1 — Chained scrolling behind the modal (improvement, low cost)

The guide marks two CSS rules as **mandatory**, and both are missing from `styles.css`:

```css
dialog:modal { overscroll-behavior: contain; }
dialog::backdrop { overflow: hidden; overscroll-behavior: contain; }
```

Without them, a scroll gesture over the backdrop or inside the dialog scrolls the page underneath. It shows mostly on mobile and with long content.

**Impact**: annoyance, no blocker. **Cost**: 4 lines of CSS. **Reference**: `dialog` guide, section "Prevent page scroll under modal".

### R2 — Esc discards typed data without warning (high priority)

`app/app.mjs:2865` intercepts `cancel` only to increment `modalVersion`; it does not block the close and does not warn. A user filling a long form (HSE event, certification) who presses Esc **loses what was typed** with no confirmation.

The guide indicates the solution: `closedby="none"` plus a confirmation path, or `requestClose()` with a "dirty form" check.

**Impact**: loss of the user's work; recoverable by retyping, so it does not block the flow, but it is the most serious of the three findings.
**Method note**: Jev returned `blocking` 0.69 with 0.53 confidence. I classified it as **non-blocking, high priority**: the damage is real but does not prevent completing the task. Divergent verdict recorded (`changed_decision: true`), evidence prevails.

### R3 — Initial focus not guaranteed in dialogs without fields (medium priority)

`showModal()` (`app/app.mjs:2393-2401`) moves focus to the first field, when one exists. In dialogs **without fields** — delete confirmations, loading states — focus stays where it was, and in destructive confirmations it does not land on the safe action (Cancel) as the guide recommends.

**Impact**: keyboard and screen-reader users have no clear starting point. **Cost**: a few lines (`autofocus` on the Cancel button, focus on the container for loading states).

## What is not a problem

- `role="dialog"` and `aria-modal`: correctly absent (the modal `<dialog>` provides them).
- Opening with `showModal()`: correct.
- Field labels, `required`, `autocomplete`, `aria-describedby` on hints: present.
- `legacy-scan`: zero obsolete patterns.

## Proposed intervention (not applied)

| Finding | Owner | Cost | Risk |
|---|---|---|---|
| R1 overscroll | Codex, CSS patch | 4 lines | none |
| R2 Esc + dirty form | Codex, with a dedicated test | ~40 lines + 2 tests | medium: touches the close cycle of every dialog |
| R3 focus | Codex | ~15 lines | low |

R2 must ship with a test that opens a form, types a value, presses Esc and verifies the content survives. Without that test it is a change that looks harmless and breaks daily use.

## Sources consulted

- `npx modern-web-guidance@latest legacy-scan app` → 0 findings
- `dialog` guide (rules 1-3, close, focus, overscroll)
- `accessibility` guide (named control via `search`)
