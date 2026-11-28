import { randomUUID } from 'node:crypto';
import { requireModule } from './module-access.mjs';
import { recordedPlacePath } from './places.mjs';
import { EDIT_ROLES, requireRole } from './repository.mjs';
import { fail, lockSite, scopedReference, uuid, validateInput } from './place-asset-scope.mjs';

async function taskForLocation(db, id) {
  const task = await db.get('SELECT id, site_id, area FROM tasks WHERE id = ?', uuid(id, 'taskId'));
  if (!task) fail(404, 'TASK_NOT_FOUND', 'Task not found.');
  return task;
}

export async function taskLocationWriteScope(db, id, user, { lock = false } = {}) {
  const task = await taskForLocation(db, id);
  if (lock) await lockSite(db, task.site_id, user);
  else await requireRole(db, task.site_id, user, EDIT_ROLES);
  await requireModule(db, task.site_id, user, 'tasks');
  return task;
}

function publicLocation(row) {
  const { place_name, place_archived_at, asset_name, asset_tag, asset_status, asset_archived_at, ...link } = row;
  return {
    ...link,
    recorded_path: JSON.parse(link.recorded_path),
    place: { id: link.place_id, name: place_name, status: place_archived_at ? 'archived' : 'active' },
    asset: link.asset_id ? { id: link.asset_id, name: asset_name, tag: asset_tag, status: asset_status, archived_at: asset_archived_at } : null,
  };
}

async function locationRows(db, task, { currentOnly = false } = {}) {
  return await db.all(`SELECT l.*, p.name AS place_name, p.archived_at AS place_archived_at,
    a.name AS asset_name, a.tag AS asset_tag, a.status AS asset_status, a.archived_at AS asset_archived_at
    FROM task_locations l JOIN places p ON p.site_id = l.site_id AND p.id = l.place_id
    LEFT JOIN assets a ON a.site_id = l.site_id AND a.id = l.asset_id
    WHERE l.site_id = ? AND l.task_id = ? ${currentOnly ? 'AND l.ended_at IS NULL' : ''}
    ORDER BY l.version DESC`, task.site_id, task.id);
}

export async function listTaskLocations(db, id, user) {
  const task = await taskForLocation(db, id);
  await requireRole(db, task.site_id, user);
  await requireModule(db, task.site_id, user, 'tasks');
  const rows = (await locationRows(db, task)).map(publicLocation);
  return { area: task.area, current: rows.find(row => !row.ended_at) ?? null, history: rows.filter(row => row.ended_at) };
}

const asIso = value => value instanceof Date ? value.toISOString() : value;

async function endLocation(tx, link, user, at, action) {
  await tx.run('UPDATE task_locations SET ended_at = ?, ended_by = ?, end_action = ? WHERE id = ?',
    at, user.id, action, link.id);
}

// The caller holds the site lock shared with place, asset and membership mutations.
export async function setTaskLocation(tx, task, input, user) {
  validateInput(input, ['placeId', 'assetId', 'expectedLinkId']);
  const placeId = uuid(input.placeId, 'placeId');
  const assetId = input.assetId == null ? null : uuid(input.assetId, 'assetId');
  const [current] = await locationRows(tx, task, { currentOnly: true });
  if (Object.hasOwn(input, 'expectedLinkId')) {
    const expected = input.expectedLinkId === null ? null : uuid(input.expectedLinkId, 'expectedLinkId');
    if (expected !== (current?.id ?? null)) fail(409, 'TASK_LOCATION_CHANGED', 'The task location has changed.');
  }
  if (current?.place_id === placeId && current.asset_id === assetId) return publicLocation(current);

  // A change must explicitly target an active place and a usable asset in the same site.
  const path = JSON.parse(await recordedPlacePath(tx, placeId, task.site_id, user));
  if (assetId) {
    const asset = await scopedReference(tx, await tx.get('SELECT * FROM assets WHERE id = ?', assetId), task.site_id, user, 'Asset');
    if (asset.archived_at || !['planned', 'installed'].includes(asset.status)) {
      fail(409, 'TASK_LOCATION_ASSET_INACTIVE', 'The asset is no longer available for new links.');
    }
  }

  const latest = await tx.get(`SELECT version, linked_at, ended_at FROM task_locations
    WHERE site_id = ? AND task_id = ? ORDER BY version DESC LIMIT 1`, task.site_id, task.id);
  const now = new Date().toISOString();
  const previousAt = asIso(latest?.ended_at ?? latest?.linked_at);
  const at = previousAt && previousAt > now ? previousAt : now;
  if (current) await endLocation(tx, current, user, at, 'replaced');
  const site = await tx.get('SELECT name FROM sites WHERE id = ?', task.site_id);
  path.unshift({ id: task.site_id, kind: 'site', name: site.name });
  await tx.run(`INSERT INTO task_locations (id, site_id, task_id, version, place_id, asset_id, recorded_path, linked_at, linked_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  randomUUID(), task.site_id, task.id, (latest?.version ?? 0) + 1, placeId, assetId, JSON.stringify(path), at, user.id);
  const [saved] = await locationRows(tx, task, { currentOnly: true });
  return publicLocation(saved);
}

export async function removeTaskLocation(tx, task, id, user) {
  const link = await tx.get('SELECT id, linked_at, ended_at FROM task_locations WHERE site_id = ? AND task_id = ? AND id = ?',
    task.site_id, task.id, uuid(id, 'linkId'));
  if (!link) fail(404, 'TASK_LOCATION_NOT_FOUND', 'Task location link not found.');
  if (!link.ended_at) {
    const now = new Date().toISOString(), linkedAt = asIso(link.linked_at);
    await endLocation(tx, link, user, linkedAt > now ? linkedAt : now, 'removed');
  }
}
