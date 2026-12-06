// The "own activities" perimeter of a site member, for Site Progress.
//
// The perimeter is derived, never stored: the member is linked to a workforce
// employee by the owner (site_member_workforce_links), the employee is
// attributed to a crew by the workforce projection (workforce_team_links), and
// the perimeter is the set of Site Progress items whose WBS node carries a
// current task assignment to that crew. No login, name, e-mail or free label is
// ever compared with an employee: without the explicit link there is no
// perimeter at all, and without a crew there is nothing to show.
//
// Fail-closed is the whole point: a missing link, a disappeared employee, a
// null team or an unknown member yields an empty list, never "everything".

import { RepositoryError } from './repository.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail = (status, message, code) => { throw new RepositoryError(status, message, code); };

function validId(value, field) {
  if (typeof value !== 'string' || !uuid.test(value)) fail(400, `${field} must be a UUID.`, 'VALIDATION_ERROR');
  return value.toLowerCase();
}

// The crew is read with the same provenance rules as member-workforce-links.mjs:
// the employee must still exist in the replaceable projection, and the stored
// team attribution must match the employee's current identity and source
// revision. A dangling employee UUID keeps the link but withholds the crew.
const PERIMETER_SELECT = `SELECT l.employee_id, t.team_id
  FROM site_member_workforce_links l
  LEFT JOIN employees e ON e.site_id = l.site_id AND e.id = l.employee_id
  LEFT JOIN workforce_source_versions v
    ON v.site_id = e.site_id AND v.employee_id = e.id AND v.closed_at IS NULL
  LEFT JOIN workforce_team_links t ON t.site_id = l.site_id AND t.employee_id = l.employee_id
    AND e.id IS NOT NULL
    AND (t.source_entity_key_id = e.source_entity_key_id
      OR (t.source_entity_key_id IS NULL AND e.source_entity_key_id IS NULL))
    AND (t.source_revision = v.source_revision
      OR t.source_revision IS NULL OR v.source_revision IS NULL)
  WHERE l.site_id = ? AND l.member_id = ?`;

// Resolves who the member is in workforce terms on this site. The membership is
// read from accessible_site_members, the same view the role gates use, so a
// login that cannot act on the site has no perimeter there either.
export async function memberProgressPerimeter(db, siteId, userId) {
  const site = validId(siteId, 'site_id');
  const member = validId(userId, 'user_id');
  const membership = await db.get(`SELECT user_id FROM accessible_site_members
    WHERE site_id = ? AND user_id = ?`, site, member);
  if (!membership) fail(404, 'Unknown site member.', 'MEMBER_NOT_FOUND');
  const link = await db.get(PERIMETER_SELECT, site, member);
  if (!link) return { linked: false, employeeId: null, teamId: null };
  return { linked: true, employeeId: link.employee_id, teamId: link.team_id ?? null };
}

// The WHERE fragment for queries whose site_progress_items alias is s. It is a
// correlated subquery, not a pre-fetched id list, so the perimeter composes with
// the site and WBS filters already in place. With no team the fragment is
// `1 = 0`: an absent perimeter selects nothing instead of everything.
//
// An assignment only counts while the site's task reconciliation is adopted and
// the crew is not archived, the same "current" rule task-reconciliation applies:
// rolling back a reconciliation batch disables adoption for the whole task
// module, and its remaining rows must stop selecting progress items too.
export function progressPerimeterClause(teamId) {
  if (teamId == null) return { sql: '1 = 0', values: [] };
  return {
    sql: `s.wbs_id IN (SELECT t.wbs_id FROM tasks t
      JOIN task_assignment_links l ON l.site_id = t.site_id AND l.task_id = t.id
      JOIN reconciliation_adoptions a ON a.site_id = l.site_id AND a.module = l.module
      LEFT JOIN registry_teams tm ON tm.site_id = l.site_id AND tm.id = l.team_id
      WHERE t.site_id = s.site_id AND t.wbs_id IS NOT NULL
        AND l.valid_to IS NULL AND l.team_id = ?
        AND a.enabled AND tm.archived_at IS NULL)`,
    values: [teamId],
  };
}
