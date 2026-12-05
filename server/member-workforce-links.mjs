// The explicit mapping between a site member (a login) and a workforce
// employee. It is declared by the site owner, one member and one employee at a
// time, and it is the only thing that can ever connect the two: no name, e-mail
// or imported label is compared here.
//
// A member with no row has no "own activities" perimeter. That is fail-closed
// by design: the perimeter is computed by the permission slice that reads this
// table, and an absent link grants nothing.
//
// The team is not stored: it is read from workforce_team_links for the same site
// and employee, so a crew change in the workforce projection is visible here
// without a second copy to keep aligned.

import { appendAuditEvent } from './audit.mjs';
import { RepositoryError, requireRole } from './repository.mjs';

// Writing and reading the mapping is an owner decision: an editor links nobody.
const OWNER = ['owner'];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const invalid = message => new RepositoryError(400, message, 'VALIDATION_ERROR');
const missingMember = () => new RepositoryError(404, 'Unknown site member.', 'MEMBER_NOT_FOUND');
const missingLink = () => new RepositoryError(404, 'Unknown member–workforce link.', 'MEMBER_WORKFORCE_LINK_NOT_FOUND');
// Two links would make "own activities" ambiguous, in both directions: one
// member cannot own two employees and one employee cannot answer to two
// members. It is a conflict with the existing mapping, not a broken request.
const duplicate = () => new RepositoryError(409,
  'The member or the employee is already linked on this site.', 'MEMBER_WORKFORCE_LINK_EXISTS');

function validId(value, field) {
  if (typeof value !== 'string' || !uuid.test(value)) throw invalid(`Invalid ${field}.`);
  return value.toLowerCase();
}

function requireUser(user) {
  if (!user?.id) throw new RepositoryError(401, 'Authentication required.', 'UNAUTHENTICATED');
}

// The link joined with the member it names and the crew the workforce
// projection attributes to that employee, if any. The team fields stay null
// when the employee has no team link, when the employee row itself has
// disappeared (an HR promotion deletes the projection row but deliberately
// keeps the link tables as provenance) or when the stored attribution no longer
// matches the employee's current identity and source revision. The historical
// mapping is kept either way: only the derived team is withheld, exactly as
// workforce-reconciliation.mjs declines to call a stale link current.
const LINK_SELECT = `SELECT l.site_id, l.member_id, l.employee_id, l.created_at, l.created_by,
    u.name AS member_name, u.email AS member_email,
    t.team_id AS team_id, t.team_label AS team_label
  FROM site_member_workforce_links l
  JOIN users u ON u.id = l.member_id
  LEFT JOIN employees e ON e.site_id = l.site_id AND e.id = l.employee_id
  LEFT JOIN workforce_source_versions v
    ON v.site_id = e.site_id AND v.employee_id = e.id AND v.closed_at IS NULL
  LEFT JOIN workforce_team_links t ON t.site_id = l.site_id AND t.employee_id = l.employee_id
    AND e.id IS NOT NULL
    AND (t.source_entity_key_id = e.source_entity_key_id
      OR (t.source_entity_key_id IS NULL AND e.source_entity_key_id IS NULL))
    AND (t.source_revision = v.source_revision
      OR t.source_revision IS NULL OR v.source_revision IS NULL)`;

async function readLink(db, site, member) {
  return await db.get(`${LINK_SELECT} WHERE l.site_id = ? AND l.member_id = ?`, site, member);
}

// The member must be a member of this site, otherwise the link would point at a
// login that cannot act here. A member of another site is not found, never a
// permission error: the foreign site is not confirmed to exist.
async function requireSiteMember(db, site, member) {
  const row = await db.get(`SELECT user_id FROM accessible_site_members
    WHERE site_id = ? AND user_id = ?`, site, member);
  if (!row) throw missingMember();
  return row;
}

export async function listMemberWorkforceLinks(db, siteId, user) {
  requireUser(user);
  const site = validId(siteId, 'site_id');
  await requireRole(db, site, user, OWNER);
  return await db.all(`${LINK_SELECT} WHERE l.site_id = ?
    ORDER BY lower(u.name), u.name, l.member_id`, site);
}

export async function createMemberWorkforceLink(db, siteId, { memberId, employeeId } = {}, user) {
  requireUser(user);
  const site = validId(siteId, 'site_id');
  const member = validId(memberId, 'member_id');
  const employee = validId(employeeId, 'employee_id');
  return await db.transaction(async tx => {
    await requireRole(tx, site, user, OWNER);
    await requireSiteMember(tx, site, member);
    // Existence is checked before the insert so the caller learns which mapping
    // conflicts instead of receiving a constraint failure. The insert still
    // refuses a concurrent duplicate: the two unique keys are the authority.
    if (await tx.get(`SELECT 1 FROM site_member_workforce_links
      WHERE site_id = ? AND member_id = ?`, site, member)) throw duplicate();
    if (await tx.get(`SELECT 1 FROM site_member_workforce_links
      WHERE site_id = ? AND employee_id = ?`, site, employee)) throw duplicate();
    const at = new Date().toISOString();
    const inserted = await tx.run(`INSERT INTO site_member_workforce_links
      (site_id, member_id, employee_id, created_at, created_by)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`, site, member, employee, at, user.id);
    if (Number(inserted?.rowCount ?? 1) === 0) throw duplicate();
    const row = await readLink(tx, site, member);
    // The entity is the link itself; its id is the member, because the table's
    // key is the pair and a member has at most one link per site.
    await appendAuditEvent(tx, {
      entityType: 'member_workforce_link', action: 'create', entityId: member,
      after: {
        site_id: row.site_id, member_id: row.member_id, employee_id: row.employee_id,
        created_at: row.created_at, created_by: row.created_by,
      },
      actor: user.id, at,
    });
    return row;
  });
}

export async function removeMemberWorkforceLink(db, siteId, memberId, user) {
  requireUser(user);
  const site = validId(siteId, 'site_id');
  const member = validId(memberId, 'member_id');
  return await db.transaction(async tx => {
    await requireRole(tx, site, user, OWNER);
    const existing = await tx.get(`SELECT site_id, member_id, employee_id, created_at, created_by
      FROM site_member_workforce_links WHERE site_id = ? AND member_id = ?`, site, member);
    if (!existing) throw missingLink();
    const removed = await tx.run(`DELETE FROM site_member_workforce_links
      WHERE site_id = ? AND member_id = ?`, site, member);
    if (Number(removed?.rowCount ?? 1) === 0) throw missingLink();
    // Revocation is immediate: the perimeter reads this table on every request,
    // so the next read after this commit sees no link at all.
    await appendAuditEvent(tx, {
      entityType: 'member_workforce_link', action: 'delete', entityId: member,
      before: existing, actor: user.id, at: new Date().toISOString(),
    });
    return { site_id: site, member_id: member };
  });
}
