# Member–workforce links

A site member is a login with a role on a site. A workforce employee is a row of
the replaceable workforce projection. This slice adds the **explicit mapping**
between the two: one member and one employee at a time, declared by the site
owner. Nothing else connects them.

There is no matching step. A name, an e-mail or an imported label is never
compared with another table to guess who a login is; an employee nobody linked
stays unlinked. A member with no row has **no "own activities" perimeter at
all** — that fail-closed default is the reason the mapping is explicit, and an
absent link must never be read as a partial match.

## The model

| Table | What it holds |
|---|---|
| `site_member_workforce_links` | `site_id`, `member_id` (the `user_id` of `site_members`), `employee_id`, `created_at`, `created_by` |

The key is `(site_id, member_id)`: a member has at most one link per site. The
second unique key is `(site_id, employee_id)`: an employee answers to at most
one member per site. Without both, "own activities" would be ambiguous in both
directions.

`member_id` has a composite foreign key to `site_members(site_id, user_id)`
with `ON DELETE CASCADE`, so removing a membership removes its link with it. The
employee UUID deliberately has **no foreign key**, for the same reason as
`workforce_person_links`: a projection import may delete the employee, and the
UUID is provenance that is allowed to dangle.

The crew is **not copied** into this table. It is derived on read from
`workforce_team_links` for the same `site_id` and `employee_id`, so a change in
the workforce projection is visible here without a second copy to keep aligned.
An employee with no team link, or whose provenance has disappeared, returns
`team_id: null` and `team_label: null` rather than a guess.

## Who may do what

Reading and writing the mapping is an **owner** decision on the site. The role
is read from `accessible_site_members`, never from a parameter or a payload: an
editor links nobody, and a viewer neither links nor lists.

A member of another site is not found, never a permission error: the foreign
site is not confirmed to exist by the answer. Over HTTP the site is always the
one in the path; a write whose body carries a `site_id` that disagrees with the
path is refused with `400 VALIDATION_ERROR` before the module is called.

## HTTP contract

| Method | Path | Who | What |
|---|---|---|---|
| `GET` | `/api/sites/{siteId}/member-workforce-links` | owner | The site's links, with the member and the derived team |
| `PUT` | `/api/sites/{siteId}/member-workforce-links/{memberId}` | owner | Declare the mapping, body `{ employee_id }` |
| `DELETE` | `/api/sites/{siteId}/member-workforce-links/{memberId}` | owner | Revoke it |

`PUT` answers `201` with the created link. `DELETE` answers `200` with
`{ site_id, member_id }`.

Each listed row carries `site_id`, `member_id`, `member_name`, `member_email`,
`employee_id`, `team_id`, `team_label`, `created_at` and `created_by`.

## Errors

| Situation | Status | Code |
|---|---|---|
| Missing or malformed site, member or employee id | `400` | `VALIDATION_ERROR` |
| Body `site_id` disagrees with the path | `400` | `VALIDATION_ERROR` |
| Caller is not an owner of the site | `403` | `FORBIDDEN` |
| The member is not a member of this site | `404` | `MEMBER_NOT_FOUND` |
| No link for that member | `404` | `MEMBER_WORKFORCE_LINK_NOT_FOUND` |
| The member or the employee is already linked | `409` | `MEMBER_WORKFORCE_LINK_EXISTS` |

A duplicate is a conflict with the existing mapping, not a constraint failure:
the module checks both unique keys before the insert and still refuses a
concurrent duplicate, so a race never surfaces as a `500`.

## Revocation

There is no soft-delete state. Removing the link deletes the row in the same
transaction that writes the audit event, and the perimeter reads this table on
every request, so the next read after the commit sees no link at all.

## Audit

Creation and removal append one `audit_events` row each, entity type
`member_workforce_link`, in the same transaction as the mapping write. The
entity id is the member, because the table's key is the pair and a member has at
most one link per site; the snapshot contains the persisted columns only, never
the joined name or team.

The mapping names both a login and a workforce person, so its events are
withheld from every role except the site owner, in filtered and unfiltered audit
listings alike.

## What this slice does not do

- The **WBS filter** and the **"own activities" permission** are the next shard.
  This slice only stores and serves the mapping; no task, deviation or WBS
  query reads it yet, and an empty mapping grants nothing.
- There is no interface for the mapping: it is reachable through the API only.
- Nothing is written back to the workforce projection, and no link is inferred
  from an import.
