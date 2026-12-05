# Deviation due dates, extensions and history

This document describes the explicit deadline added to deviations by migration
096. The deadline is an internal fact, separate from the imported source
projection and from the informal promises people make on site.

## Calendar dates, not instants

A due date is a calendar day (`YYYY-MM-DD`) in the site time zone. The server
converts it to a local-noon instant for storage, because local noon exists on
every day, including the days where a daylight-saving change removes midnight.
"Days overdue" is computed by comparing date-only values in the site time zone,
so a 23-hour or 25-hour day never changes the result by one day.

There is no working calendar and no business-day arithmetic: Saturdays, Sundays
and public holidays are calendar days like any other. The site owns its calendar;
the application does not infer one.

## Site reference lead time

`sites.deviation_due_days` is an integer from 0 to 365. Migration 096 sets the
reference default to 7 days for sites that never choose a value. Zero is a real
choice: a new deviation is due on the same calendar day.

The reference is used only when the operator does not supply an explicit
`due_date`. An explicit date always wins. The value is configured through the
existing site settings API:

```http
PATCH /api/sites/{siteId}
Content-Type: application/json

{ "deviation_due_days": 10 }
```

The response of `GET /api/sites` includes the setting.

## Creating a deviation

```http
POST /api/deviations
Content-Type: application/json

{
  "site_id": "00000000-0000-4000-8000-000000000001",
  "title": "Synthetic example deviation",
  "problem_description": "Synthetic description",
  "due_date": "2026-07-10"
}
```

`due_date` is optional. When omitted, the server resolves today in the site time
zone and adds `deviation_due_days` calendar days. The response is `201` and
contains the stored row plus `due_day`, the resolved calendar day. Only owners,
editors and the demo role may create a deviation, and the `deviations` module
must be enabled for the site.

## Original and current due date

The current value lives on `deviations.due_date`, so existing readers keep
working. The original value is derived from the first entry in
`deviation_due_history.from_date`; when there is no ledger entry yet, the current
value is also the original. Extensions never rewrite the original date.

The ledger is append-only. A correction is a new extension, never an update or a
delete. Both dialects enforce this with database triggers.

## Extension ledger

Every change after creation writes one row:

| Column | Meaning |
| --- | --- |
| `id` | Ledger entry identifier. |
| `site_id`, `deviation_id` | Scope and owner of the entry. |
| `from_date` | Calendar day in force before the entry. |
| `to_date` | Calendar day proposed by the entry. |
| `reason` | Required, non-empty explanation. |
| `author_id` | Authenticated author of the entry. |
| `at` | Server instant when the entry was recorded. |
| `authorised` | `true` when the entry moved the deadline; `false` for an informal commitment. |

An owner or editor records an authorised extension. Any other site member with
access to the deviation can record an informal commitment: it is stored with the
same reason, author and instant, but `authorised` is `false` and the current due
date does not move. The distinction is explicit in the data, not inferred from
the wording of the reason.

```http
POST /api/deviations/{deviationId}/due-date/extensions
Content-Type: application/json

{
  "due_date": "2026-07-20",
  "reason": "Synthetic supplier delay"
}
```

The reason is mandatory for both an authorised extension and an informal
commitment. A blank or whitespace-only reason is rejected with
`400 VALIDATION_ERROR`, and nothing is written.

An authorised change also writes an audit event on the deviation. The ledger
itself remains the complete due-date history, including informal commitments.

## Reading the history

```http
GET /api/deviations/{deviationId}/due-date
```

The response contains:

- `site_id`, `deviation_id`;
- `original_due_date` and `current_due_date`;
- `declared_completed_date`, `closed_date` (internal closure) and
  `source_closed_date` (imported projection);
- `history`, ordered by `at` and then `id`, with the author name resolved from
  the immutable `author_id`.

Any site member who can read the `deviations` module can read the history.

## Declared done versus formal closure

`deviations.declared_completed_date` records the day the internal workflow
declared the work complete (`declare` transition). `deviations.internal_closed_date`
records the formal closure after independent verification (`verify` transition);
`deviations.closed_date` remains the imported source value and is never
overwritten by the internal workflow.
Declaring completion never sets the closure date, and closing never rewrites the
declaration. The values come from the workflow events, not from free-text notes.

The explicit calendar day is also stored in `deviations.due_date_day`, so a
later site time-zone change cannot silently move the deadline or its aging.

## Aging

```http
GET /api/deviations/{deviationId}/aging?site_id={siteId}
```

`days_overdue` is derived on every call from the current due date and today in
the site time zone. It is positive only after the due date; a deviation due
today or in the future reports `0`. No counter is stored, so changing the site
time zone or reading the record later cannot return a stale aging value.

Aging is descriptive: it never infers fault, blame or a missed commitment. The
informal commitment stays visible in the history without becoming an authorised
deadline.

## Verification

The targeted suites are:

```sh
node --test tests/deviation-due-dates.test.mjs
node --test tests/deviations.test.mjs
node tests/check-discovery.mjs
```

They run on SQLite and on PGlite/PostgreSQL. The tests cover the site default,
explicit dates, original/current preservation, mandatory reasons, informal
commitments, immutability, declaration versus closure, leap day, year end and
daylight-saving boundaries.
