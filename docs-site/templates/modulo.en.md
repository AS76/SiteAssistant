# Module page template

Template file for every manual page that describes a view or a module
(`moduli/*` in the sidebar). Copy this file, fill in the sections in the given
order and delete the comments. The English page (`en/moduli/<slug>.mdx`) is a
faithful translation of the Italian page: same headings, same blocks, same
order.

Required frontmatter:

```yaml
---
title: <View name as it appears in the navigation>
description: <One sentence: what the view shows and who it is for.>
---
```

Mandatory minimum structure, in order:

1. **Purpose of the module.** Two to four lines: what the view does and which
   problem it removes for the user. No lists, no links.
2. **Audience.** The roles that use the view (owner, editor, verifier,
   viewer) and the roles that do not see it.
3. **Required permissions.** Module access or dedicated permission, with a
   link to [Module access](../src/content/docs/concetti/utenti-ruoli.md) and a note on who
   grants permissions. If the module is off by default, say it here.
4. **Prerequisites.** What must exist first: imports done, site settings,
   connection. If a prerequisite is missing, the page says what the
   interface shows.
5. **Operational flow.** Numbered steps, one action per step, with interface
   command names in bold. The page opens with a "What it is for: …" line only
   when the flow is not self-evident.
6. **Desktop and mobile screens.** Which screen and what it shows. One
   screenshot per main view, desktop and — if the view changes on a phone —
   mobile. Declare the original dimensions of the image.
7. **Limitations and known behaviour.** What the view does not do, offline
   limits, the messages of empty states and errors. Anything unverified stays
   out.
8. **Related links.** Two to six links: process guides (`src/content/docs/guida/`), other
   views (`src/content/docs/moduli/`), reference (`src/content/docs/riferimento/`, `src/content/docs/amministrazione/`). No
   decorative links.

## Tone and form

- Write to the reader, using "you". Short sentences, one idea per sentence.
- Bullet lists for properties and values; numbered lists only for sequential
  steps; tables only for permission tables or repetitive columns.
- Command and view names in bold, exactly as they appear in the interface.
  Technical names (`workforce_presence`) in backticks only at first
  occurrence, where the link to the code matters.
- Typical length: from half a page to one and a half rendered pages. If it
  needs more, the module should be split or the page is exhaustive for a
  stated reason.
- No promises: describe only behaviour verified in the code. If a feature is
  missing, write "not available".

## Distinction to respect

- **Process guide** (`src/content/docs/guida/`): the "when and why", the steps that cross
  several views, the operational-day context. It does not repeat screens.
- **Functional documentation** (`src/content/docs/moduli/`): the "how it works" of one view:
  permissions, flow, screens, limits. This page.
- **Reference** (`src/content/docs/riferimento/`, `src/content/docs/amministrazione/`): consult and search:
  API, glossary, product status, import. No narrative, no flow.
