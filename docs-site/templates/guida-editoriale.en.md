# Manual editorial guide

Short rules for writing and reviewing SiteAssistant manual pages
(`docs-site/`). They apply to Italian and English; the English pages are a
faithful translation of the Italian ones, not rewrites. The structure template
for module pages is [modulo.en.md](./modulo.en.md).

## Tone and register

- Direct, concrete, present tense. Write to the reader as "you".
- No marketing, no quality adjectives, no confident sentences about future
  features. A missing feature is declared "not available".
- Command titles reproduce the interface label, with the app's casing.
- Every paragraph has a job: explain, give a step, state a limit. Cut the
  superfluous, not the context.

## Length and form

- Module page: from half a page to one and a half rendered pages.
- Bullet lists for properties; numbered lists only for sequential steps.
- Tables only for permissions or repetitive columns.
- One level of sub-sections where possible; stable headings, because anchors
  are cited by other pages: changing them breaks links.

## Screenshots

- Synthetic data only: screenshots of the demo environment (`FITT-*`,
  `NL-IT-01`, `NL-UK-01` sites), never real data, never real people or
  company names.
- Images live in `public/images/2026-11/` and, for English, in
  `public/images/2026-11/en/`; the `Shot` component checks that the declared
  dimensions match the file.
- A screenshot shows a whole view, with a caption saying what to look at. No
  ambiguous crops, no hand-drawn mockups.
- If a screenshot is not available, the page ships without an image and says
  so in the PR; never a placeholder image.

## Publishability criteria for a page

A page enters the sidebar only when:

1. the eight sections of the template are complete, without placeholders;
2. the IT+EN pair exists with identical structure;
3. every statement is verified against the code on `main`;
4. `npm run build` passes, link check included.

Until all four hold, the page stays a skeleton outside the navigation.

## Process guide, functional documentation, reference

Three different objects, three folders, no overlap:

| Type | Folder | Answers | Contains |
| :-- | :-- | :-- | :-- |
| Process guide | `guida/` | When and why | Paths crossing several views, operational-day context, mobile guide |
| Functional documentation | `moduli/` | How one view works | Purpose, audience, permissions, prerequisites, flow, screens, limits |
| Reference | `riferimento/`, `amministrazione/` | Exact data to look up | API, glossary, product status, import, privacy |

A section belongs to one place only: when a flow step repeats the description
of a view, link to it instead of duplicating.

## Review checklist

The reviewer's checklist is in
[checklist-revisione.en.md](./checklist-revisione.en.md).
