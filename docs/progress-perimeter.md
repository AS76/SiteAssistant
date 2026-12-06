# Progress perimeter: a member's own activities

Site Progress can be read for one member's **own activities**. The perimeter is
derived on every request, never stored, from two explicit links and the current
task attribution:

1. the owner declared which workforce employee a site member is
   (`site_member_workforce_links`, migration 101);
2. the workforce projection attributes that employee to a crew
   (`workforce_team_links`, migration 091);
3. the perimeter is the Site Progress items whose `wbs_id` appears among the
   tasks of the site with a **current** task assignment (`valid_to IS NULL`) to
   that crew.

Nothing else connects a login to work. `assigned_to`, a name, an e-mail or a
free label are never compared with an employee or a team: a member with no
declared link has no perimeter at all.

## Fail-closed by design

Every missing piece selects nothing; none of them means "everything":

| Situation | `linked` | `employeeId` | `teamId` | List |
|---|---|---|---|---|
| No link for the member | `false` | `null` | `null` | empty |
| The employee row has disappeared from the projection | `true` | the UUID | `null` | empty |
| No team link, or a team link with a null `team_id` | `true` | the UUID | `null` | empty |
| Crew present, no current task assigned to it | `true` | the UUID | the UUID | empty |

An empty list is a normal answer, not an error. The employee UUID survives an HR
promotion that deletes the replaceable projection row: the link stays as
provenance, but the derived crew is withheld, exactly as the member–workforce
mapping does.

The crew is read with the same provenance rules as the mapping: the employee
must still exist, and the team attribution must match the employee's current
source identity and revision. A stale attribution is not called current.

## How it is computed

`server/progress-perimeter.mjs` exposes two functions:

- `memberProgressPerimeter(db, siteId, userId)` returns
  `{ linked, employeeId, teamId }`. The membership is read from
  `accessible_site_members`, the same view the role gates use; a login that is
  not a member of the site answers `404 MEMBER_NOT_FOUND`.
- `progressPerimeterClause(teamId)` returns the SQL fragment and its bind values
  to place inside the `WHERE` of a query whose `site_progress_items` alias is
  `s`. It is a correlated subquery over `tasks` and
  `task_assignment_links`, not a pre-fetched list of ids, so it composes with the
  site and WBS filters already in place:

  ```sql
  s.wbs_id IN (SELECT t.wbs_id FROM tasks t
    JOIN task_assignment_links l ON l.site_id = t.site_id AND l.task_id = t.id
    WHERE t.site_id = s.site_id AND t.wbs_id IS NOT NULL
      AND l.valid_to IS NULL AND l.team_id = ?)
  ```

  With no team the fragment is `1 = 0` and binds nothing.

## HTTP contract

`GET /api/site-progress` accepts `own`:

| Value | Effect |
|---|---|
| absent | the whole site, exactly as before |
| `0` | the whole site, exactly as before |
| `1` | only the caller's derived perimeter |
| anything else | `400 VALIDATION_ERROR` |

`own=1` still requires the usual site role and the `progress` module access. It
narrows the same one query used by the list and the count: there is no second
query, and `X-Total-Count` reflects the filtered set.

`own=1` is a valid value for every role, including a viewer: a member without a
link or a crew simply receives an empty page instead of an error.

## What this slice does not do

- **Writing is not filtered yet.** `PATCH /api/site-progress/{id}` and every
  declaration path keep their existing role checks; `own` only affects reads.
  The write-side enforcement is a separate change.
- There is no interface: the filter is reachable through the API only.
- No link, crew or perimeter is invented, inferred or cached; an import never
  creates any of them.
