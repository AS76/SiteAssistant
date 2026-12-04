# Manual page review checklist

Walk through in order before publishing a new or revised page. The expected
structure is in the [template](./modulo.en.md); the style rules in the
[editorial guide](./guida-editoriale.en.md).

## Content

- [ ] The eight template sections are present and in order: purpose,
      audience, permissions, prerequisites, operational flow, screens,
      limitations and known behaviour, related links.
- [ ] Every statement is verified against the code on `main`: commands,
      permissions, limits, error messages and empty states really exist.
- [ ] Missing features are declared "not available", not hidden or promised.
- [ ] Quoted dates, days, amounts and calculations are correct; when two
      references contradict each other, the page flags it instead of picking
      one.
- [ ] No real data: demo sites and datasets only (`FITT-*`, `NL-IT-01`,
      `NL-UK-01`).

## Structure and style

- [ ] Stable, meaningful headings: anchors are cited by other pages.
- [ ] Bullet lists for properties, numbered only for sequential steps, tables
      only where they earn their place.
- [ ] Command names in bold and identical to the interface; technical names
      in backticks only where needed.
- [ ] Length within expectation: from half a page to one and a half rendered
      pages; when exceeded, there is a stated reason.
- [ ] Process guide, functional documentation and reference do not overlap:
      duplicates are replaced by links.

## IT/EN parity

- [ ] The IT+EN pair exists with the same slug and the same structure.
- [ ] The English page is a faithful translation: no extra sections, no
      content differences.
- [ ] Internal links in the English page point to English (or shared) pages,
      with no leftover Italian paths.

## Screenshots and build

- [ ] Screenshots use the `Shot` component with the file's original
      dimensions; images live in `public/images/2026-11/` (and `en/` for
      English) with synthetic data.
- [ ] No placeholders: where there is no image, the page says so in the PR.
- [ ] `npm ci` and `npm run build` pass, link check included, with the
      production `DOCS_SITE` and `DOCS_BASE`.
- [ ] The page is added to the sidebar only when every publishability
      criterion holds.
