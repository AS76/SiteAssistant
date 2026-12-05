# KPI catalogue

A KPI in SiteAssistant is a **definition**, not a hardcoded column. Each definition
names a grain, a numerator and a denominator, all chosen from a closed set, so a
number can be explained to somebody who was not there when it was written.

## What a definition contains

| Field | Meaning |
|---|---|
| `code` | Stable identifier, unique per site, stored uppercase |
| `name` | What a human reads |
| `grain` | `site`, `section` or `wbs` — the level the KPI speaks about |
| `numerator` | One of `ev_hours`, `pv_hours`, `bac_hours`, `ac_hours`, `progress_weighted`, `items_without_hours` |
| `denominator` | One of `bac_hours`, `pv_hours`, `ac_hours`, `none` |

`numerator` and `denominator` cannot be the same block: a KPI that divides a value
by itself always reads 100% and would quietly look healthy.

## Computation

`computeKpi(db, { siteId, code, itemIds }, user)`:

1. resolves the definition, refusing an unknown or inactive one;
2. computes the building blocks **over the perimeter you pass** — the perimeter is
   never implicit, and a duplicated item is refused (`DUPLICATE_PERIMETER`) rather
   than counted twice;
3. divides, or returns `null` with a named reason.

Progress per item comes from the weighted steps already recorded
(`progress_types` → `progress_type_steps` → `site_progress_item_steps`), falling
back to the imported percentage when no type is assigned. Hours come from the
progress item, or from its WBS node when the item has none.

## HTTP contract

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/sites/:siteId/kpis` | list definitions |
| `POST` | `/api/sites/:siteId/kpis` | create a definition (owner/editor) |
| `GET` | `/api/sites/:siteId/kpis/:code` | read one definition |
| `POST` | `/api/sites/:siteId/kpis/:code/compute` | compute it over `{ "itemIds": [...] }` |

Authorization follows the rest of the API: a site role is required, and only
owner or editor may create a definition. Computing a KPI also needs the modules
the data lives in: `progress` for percentages and planned hours, and — when the
definition uses booked hours — `bookings` and `workforce_names`. A reader without
those modules gets `MODULE_FORBIDDEN` instead of an aggregate computed on data
they cannot otherwise see.

## Reasons instead of fake zeros

A KPI never reports `0` because it could not compute:

- `NUMERATOR_UNAVAILABLE:<block>` — the numerator has no data on this perimeter;
- `DENOMINATOR_UNAVAILABLE:<block>` — the denominator has no data;
- `DENOMINATOR_ZERO` — the denominator is a real zero (an item exists with planned
  hours set to zero);
- `DENOMINATOR_UNAVAILABLE:<block>` — the denominator is unknown: no item in the
  perimeter carries planned hours at all. That is not a zero, and reporting it as
  one would make a project look fully planned.

A result can be blocked for more than one reason at once, so `reasons` lists all of
them and `reason` is the first. Naming only one hides the other, and somebody
fixing the data would fix half the problem and come back.

Every result also carries `coverage`: the share of the perimeter that has both
usable hours and recorded progress. A KPI at 100% computed on 20% of the perimeter
is not the same statement as one computed on all of it, and the caller can see the
difference.

## Deliberate limits

- No free-text expression is evaluated: the blocks are enumerated in the schema, so
  a definition cannot become an injection point.
- No KPI is recomputed and stored: values are derived on request, so a definition
  change never rewrites history.
- Building blocks are hours-based only. Cost-based indices (CPI) stay out of scope
  until cost data is trustworthy.
- No UI in this slice: definitions and values are reachable through the HTTP API
  listed above.
