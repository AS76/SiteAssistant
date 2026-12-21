# Handoff Pixel → OpenCode — <title>

- **Date:** YYYY-MM-DD
- **Author:** Pixel
- **Reviewer:** Cleo
- **Status:** draft | ready for implementation | blocked
- **Reference:** increment / issue / screen
- **Design system:** `docs/design-system.md` + `docs/design-system.tokens.json`

## 1. Goal and user outcome

What the person using the screen must achieve, in one verifiable sentence.
Do not describe the solution: describe the outcome.

## 2. Scope

- **In:** …
- **Out:** …

## 3. Screens and flow

| # | Screen | Primary action | Notes |
|---|---|---|---|
| 1 | | | |

## 4. Mandatory states

For each screen or component:

- **Default:**
- **Loading:** skeleton / spinner, what stays visible
- **Empty:** text, action, distinction from error
- **Error:** message, retry, data preserved
- **Offline / sync:** badge, queue, conflict
- **Disabled:** visible reason

## 5. Components and tokens

| Component | Variant | Tokens used | Notes |
|---|---|---|---|
| Button | primary / secondary | `--green`, `--line`, `--ink` | |
| Badge | state | existing variants | text + colour |
| Panel | | `--line`, `--shadow`, 12px radius | |

**No new tokens.** If an exception is needed, list it here with the reason and ask for approval.

## 6. Responsive

- **390px:** …
- **768px:** …
- **Desktop (>1150px):** …
- **Must never disappear:** state, primary action, identifier, blocking reason.

## 7. Accessibility

- Contrast: …
- Touch target: min 44×44 on coarse
- Focus: ring `#d89a44`, tab order
- Photo alternatives: …
- Announcements: error `role="alert"`, loading `aria-busy`
- Manual checks: keyboard, 200% zoom, 360px

## 8. Permissions and validations

| Action | Role | Constraint | Expected error |
|---|---|---|---|
| | | | |

Mandatory server-side rules (not UI only): …

## 9. Data and expected APIs

- Entities and fields:
- Endpoints and methods:
- Errors: 403 / 409 / 422
- Idempotency and offline queue:

## 10. Acceptance criteria

1. …
2. …

They must be verifiable without interpretation.

## 11. Open questions and decisions

- [ ] …

## 12. What is not included

…
