import { randomUUID } from 'node:crypto';
import { appendAuditEvent } from './audit.mjs';
import { requireModule } from './module-access.mjs';
import { DEMO_ROLE, requireRole } from './repository.mjs';
import { checkSite, fail, invalid, lockSite, requireUser, scopedReference, text, uuid, validateInput } from './place-asset-scope.mjs';

const kinds = ['building', 'floor', 'zone', 'room'];
export const placeWriteRoles = ['owner', DEMO_ROLE];

async function placeById(db, id) {
  return await db.get('SELECT * FROM places WHERE id = ?', id);
}

export async function activePlace(db, id, siteId, user, { includeArchived = false } = {}) {
  const place = await scopedReference(db, await placeById(db, id), siteId, user, 'Place');
  if (place.archived_at && !includeArchived) fail(409, 'PLACE_ARCHIVED', 'The place is archived.');
  return place;
}

async function ancestors(db, place) {
  const path = [];
  for (let node = place; node; node = node.parent_id
    ? await db.get('SELECT * FROM places WHERE site_id = ? AND id = ?', place.site_id, node.parent_id) : null) {
    if (path.some(ancestor => ancestor.id === node.id)) fail(409, 'PLACE_CYCLE', 'The place hierarchy contains a cycle.');
    path.push({ id: node.id, kind: node.kind, name: node.name });
  }
  return path.reverse();
}

export async function recordedPlacePath(db, id, siteId, user, options) {
  return JSON.stringify(await ancestors(db, await activePlace(db, id, siteId, user, options)));
}

async function validateParent(tx, place, parentId, user) {
  if (parentId === null) return;
  const parent = await activePlace(tx, parentId, place.site_id, user);
  if ((await ancestors(tx, parent)).some(node => node.id === place.id)) {
    fail(409, 'PLACE_CYCLE', 'A place cannot move below itself or a descendant.');
  }
  if (kinds.indexOf(parent.kind) >= kinds.indexOf(place.kind)) {
    fail(422, 'PLACE_KIND_ORDER', 'The parent kind must precede the child kind.');
  }
}

function parentId(value) {
  return value == null ? null : uuid(value, 'parentId');
}

export async function listPlaces(db, { siteId, includeArchived = false, q, parentId: parentFilter, status, wbsId }, user) {
  requireUser(user);
  const site = uuid(siteId, 'siteId');
  await requireRole(db, site, user);

  const name = text(q, 'q', { optional: true });
  if (name?.includes('\0')) invalid('q must not contain a NUL character.');
  if (status != null && status !== 'active' && status !== 'archived') invalid('Invalid place status.');

  const clauses = ['site_id = ?'];
  const params = [site];
  if (wbsId != null) {
    await requireModule(db, site, user, 'wbs');
    const id = uuid(wbsId, 'wbs_id');
    await scopedReference(db, await db.get('SELECT site_id FROM project_structure WHERE id = ?', id), site, user, 'WBS node');
    clauses.push(`EXISTS (SELECT 1 FROM wbs_place_links l
      WHERE l.site_id = places.site_id AND l.place_id = places.id AND l.wbs_id = ? AND l.valid_to IS NULL)`);
    params.push(id);
  }
  if (name != null) {
    clauses.push("LOWER(name) LIKE LOWER(?) ESCAPE '!'");
    params.push(`%${name.replace(/[!%_]/g, character => `!${character}`)}%`);
  }
  if (parentFilter === 'root') {
    clauses.push('parent_id IS NULL');
  } else if (parentFilter != null) {
    const parent = uuid(parentFilter, 'parentId');
    await activePlace(db, parent, site, user, { includeArchived: true });
    clauses.push('parent_id = ?');
    params.push(parent);
  }
  if (status === 'archived') clauses.push('archived_at IS NOT NULL');
  if (status === 'active' || (status == null && !includeArchived)) clauses.push('archived_at IS NULL');

  return await db.all(`SELECT * FROM places WHERE ${clauses.join(' AND ')} ORDER BY name, id`, ...params);
}

async function readablePlace(db, id, user) {
  requireUser(user);
  const place = await db.get(`SELECT p.*, s.name AS site_name FROM places p
    JOIN sites s ON s.id = p.site_id
    WHERE p.id = ? AND EXISTS (
      SELECT 1 FROM accessible_site_members m WHERE m.site_id = p.site_id AND m.user_id = ?
    )`, uuid(id, 'id'), user.id);
  if (!place) fail(404, 'PLACE_NOT_FOUND', 'Place not found.');
  return place;
}

export async function getPlace(db, id, user) {
  const { site_name: siteName, ...place } = await readablePlace(db, id, user);
  const path = JSON.parse(await recordedPlacePath(db, place.id, place.site_id, user, { includeArchived: true }));
  const counts = await db.get(`WITH RECURSIVE subtree(id) AS (
    SELECT id FROM places WHERE site_id = ? AND id = ?
    UNION
    SELECT p.id FROM places p JOIN subtree s ON p.parent_id = s.id WHERE p.site_id = ?
  )
  SELECT (
    SELECT COUNT(*) FROM places WHERE site_id = ? AND parent_id = ? AND archived_at IS NULL
  ) AS active_children, (
    SELECT COUNT(*) FROM asset_positions p JOIN subtree s ON p.place_id = s.id
    WHERE p.site_id = ? AND p.valid_to IS NULL
  ) AS current_assets`, place.site_id, place.id, place.site_id, place.site_id, place.id, place.site_id);
  return {
    ...place,
    status: place.archived_at ? 'archived' : 'active',
    path: [{ id: place.site_id, kind: 'site', name: siteName }, ...path],
    dependencies: { activeChildren: Number(counts.active_children), currentAssets: Number(counts.current_assets) },
  };
}

export async function listPlaceHistory(db, id, user) {
  const place = await readablePlace(db, id, user);
  const events = await db.all(`SELECT id, action, at, actor, changes FROM audit_events
    WHERE site_id = ? AND entity_type = 'place' AND entity_id = ? ORDER BY at, id`, place.site_id, place.id);
  return events.map(event => ({ ...event, changes: JSON.parse(event.changes) }));
}

export async function createPlace(db, input, user) {
  requireUser(user);
  validateInput(input, ['siteId', 'parentId', 'kind', 'name']);
  const siteId = uuid(input.siteId, 'siteId');
  const name = text(input.name, 'name');
  if (!kinds.includes(input.kind)) invalid('kind must be building, floor, zone or room.');
  const parent = parentId(input.parentId);
  return await db.transaction(async tx => {
    await lockSite(tx, siteId, user, placeWriteRoles);
    const id = randomUUID();
    await validateParent(tx, { id, site_id: siteId, kind: input.kind }, parent, user);
    const now = new Date().toISOString();
    const after = await tx.get(`INSERT INTO places (id, site_id, parent_id, kind, name, created_at, updated_at, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`, id, siteId, parent, input.kind, name, now, now, user.id);
    await appendAuditEvent(tx, { entityType: 'place', action: 'create', after, actor: user.id, at: now });
    return after;
  });
}

async function writePlace(db, id, user, write) {
  requireUser(user);
  const placeId = uuid(id, 'id');
  const initial = await placeById(db, placeId);
  if (!initial) fail(404, 'PLACE_NOT_FOUND', 'Place not found.');
  return await db.transaction(async tx => {
    await lockSite(tx, initial.site_id, user, placeWriteRoles);
    return await write(tx, await activePlace(tx, placeId, initial.site_id, user));
  });
}

export async function updatePlace(db, id, input, user) {
  validateInput(input, ['siteId', 'name', 'parentId', 'reason']);
  return await writePlace(db, id, user, async (tx, before) => {
    checkSite(input, before.site_id);
    const name = Object.hasOwn(input, 'name') ? text(input.name, 'name') : before.name;
    const parent = Object.hasOwn(input, 'parentId') ? parentId(input.parentId) : before.parent_id;
    const reason = text(input.reason, 'reason', { optional: true, max: 2000 });
    const moved = parent !== before.parent_id;
    if (moved) await validateParent(tx, before, parent, user);
    if (!moved && name === before.name) return before;
    const now = new Date().toISOString();
    const after = await tx.get('UPDATE places SET name = ?, parent_id = ?, updated_at = ? WHERE id = ? RETURNING *',
      name, parent, now, before.id);
    await appendAuditEvent(tx, { entityType: 'place', action: moved ? 'move' : 'update',
      before, after, actor: user.id, at: now, note: reason });
    return after;
  });
}

export async function archivePlace(db, id, input, user) {
  validateInput(input, ['reason']);
  const reason = text(input.reason, 'reason', { optional: true, max: 2000 });
  return await writePlace(db, id, user, async (tx, before) => {
    if (await tx.get('SELECT 1 FROM places WHERE site_id = ? AND parent_id = ? AND archived_at IS NULL',
      before.site_id, before.id)) {
      fail(409, 'PLACE_HAS_ACTIVE_CHILDREN', 'The place has active children.');
    }
    if (await tx.get('SELECT 1 FROM asset_positions WHERE site_id = ? AND place_id = ? AND valid_to IS NULL',
      before.site_id, before.id)) {
      fail(409, 'PLACE_HAS_CURRENT_ASSETS', 'The place has assets with a current position.');
    }
    const now = new Date().toISOString();
    const after = await tx.get('UPDATE places SET archived_at = ?, updated_at = ? WHERE id = ? RETURNING *',
      now, now, before.id);
    await appendAuditEvent(tx, { entityType: 'place', action: 'archive', before, after, actor: user.id, at: now, note: reason });
    return after;
  });
}
