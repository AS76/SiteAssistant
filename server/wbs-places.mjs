import { createHash, randomUUID } from 'node:crypto';
import { appendAuditEvent } from './audit.mjs';
import { idempotentResponse } from './idempotency.mjs';
import { requireModule } from './module-access.mjs';
import { fail, instant, invalid, lockSite, requireUser, text, uuid, validateInput } from './place-asset-scope.mjs';
import { activePlace, placeWriteRoles, recordedPlacePath } from './places.mjs';
import { requireRole } from './repository.mjs';
import { listWbs } from './wbs.mjs';

async function wbsNode(db, id) {
  const node = await db.get('SELECT id, site_id, archived_at, missing_from_source FROM project_structure WHERE id = ?', id);
  if (!node) fail(404, 'WBS_NOT_FOUND', 'WBS node not found.');
  return node;
}

async function linkForNode(db, node, id) {
  const link = await db.get('SELECT * FROM wbs_place_links WHERE site_id = ? AND wbs_id = ? AND id = ?', node.site_id, node.id, id);
  if (!link) fail(404, 'WBS_PLACE_LINK_NOT_FOUND', 'WBS–place link not found.');
  return link;
}

const iso = value => new Date(value).toISOString();

function validity({ includeHistory, asOf } = {}) {
  if (asOf == null) return includeHistory ? { sql: '', params: [] } : { sql: 'AND l.valid_to IS NULL', params: [] };
  // Normalize offset timestamps to UTC so SQLite can compare canonical strings.
  const parts = typeof asOf === 'string' && /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(asOf);
  if (!parts) invalid('as_of must be an ISO timestamp with a time zone.');
  const wallTime = instant(`${parts[1]}.${(parts[2] ?? '').padEnd(3, '0')}Z`, 'as_of');
  const at = instant(iso(`${wallTime.slice(0, -1)}${parts[3]}`), 'as_of');
  return { sql: 'AND l.valid_from <= ? AND (l.valid_to IS NULL OR l.valid_to > ?)', params: [at, at] };
}

function publicLink(row) {
  return { ...row, valid_from: iso(row.valid_from), valid_to: row.valid_to === null ? null : iso(row.valid_to),
    active: row.valid_to === null, recorded_path: JSON.parse(row.recorded_path) };
}

async function placeSummary(db, { id, site_id, name, kind, archived_at }, user, recordedPath) {
  const path = recordedPath ?? await recordedPlacePath(db, id, site_id, user, { includeArchived: true });
  return { id, name, kind, archived_at: archived_at === null ? null : iso(archived_at), path: JSON.parse(path) };
}

export async function listWbsPlaces(db, wbsId, options, user) {
  requireUser(user);
  const node = await wbsNode(db, uuid(wbsId, 'wbsId'));
  await requireRole(db, node.site_id, user);
  await requireModule(db, node.site_id, user, 'wbs');
  const { sql, params } = validity(options);
  const rows = await db.all(`SELECT l.*, p.name AS place_name, p.kind AS place_kind, p.archived_at AS place_archived_at
    FROM wbs_place_links l JOIN places p ON p.id = l.place_id AND p.site_id = l.site_id
    WHERE l.site_id = ? AND l.wbs_id = ? ${sql} ORDER BY l.valid_from DESC, l.id`,
  node.site_id, node.id, ...params);
  const summaries = new Map();
  const links = [];
  for (const { place_name, place_kind, place_archived_at, ...row } of rows) {
    if (!summaries.has(row.place_id)) {
      summaries.set(row.place_id, await placeSummary(db, {
        id: row.place_id, site_id: row.site_id, name: place_name, kind: place_kind, archived_at: place_archived_at,
      }, user));
    }
    links.push({ ...publicLink(row), place: summaries.get(row.place_id) });
  }
  return { links };
}

export async function listPlaceWbs(db, placeId, options, user) {
  requireUser(user);
  const place = await db.get('SELECT id, site_id FROM places WHERE id = ?', uuid(placeId, 'placeId'));
  if (!place) fail(404, 'PLACE_NOT_FOUND', 'Place not found.');
  await requireRole(db, place.site_id, user);
  await requireModule(db, place.site_id, user, 'wbs');
  const { sql, params } = validity(options);
  const rows = await db.all(`SELECT l.* FROM wbs_place_links l
    JOIN project_structure w ON w.id = l.wbs_id AND w.site_id = l.site_id
    WHERE l.site_id = ? AND l.place_id = ? ${sql} ORDER BY l.valid_from DESC, l.id`,
  place.site_id, place.id, ...params);
  if (rows.length === 0) return { links: [] };
  // Use effective WBS descriptions and levels, including local rename and move overrides.
  const nodes = await listWbs(db, { siteId: place.site_id, flat: true });
  const summaries = new Map(nodes.map(({ id, wbs_code, description, level, archived_at, missing_from_source, is_synthetic }) =>
    [id, { id, wbs_code, description, level, archived_at, missing_from_source, is_synthetic }]));
  return { links: rows.map(row => ({ ...publicLink(row), wbs: summaries.get(row.wbs_id) })) };
}

async function writeResponse(db, { wbsId, linkId, payload, user, key }, write) {
  const route = `POST /api/wbs/${wbsId}/places${linkId ? `/${linkId}/unlink` : ''}`;
  const requestHash = key === undefined ? undefined : createHash('sha256')
    .update(JSON.stringify([user.id, payload])).digest('hex');
  const target = async connection => {
    if (!linkId) return await wbsNode(connection, wbsId);
    const node = await connection.get(`SELECT w.id, w.site_id FROM wbs_place_links l
      JOIN project_structure w ON w.id = l.wbs_id AND w.site_id = l.site_id
      WHERE l.id = ? AND l.wbs_id = ?`, linkId, wbsId);
    if (!node) fail(404, 'WBS_PLACE_LINK_NOT_FOUND', 'WBS–place link not found.');
    return node;
  };
  return await idempotentResponse(db, {
    route, key: key === undefined ? undefined : uuid(key, 'Idempotency-Key'), requestHash, status: linkId ? 200 : 201,
    authorizeReplay: async () => {
      const node = await target(db);
      await requireRole(db, node.site_id, user, placeWriteRoles);
      await requireModule(db, node.site_id, user, 'wbs');
    },
  }, async tx => {
    const initial = await target(tx);
    await lockSite(tx, initial.site_id, user, placeWriteRoles);
    await requireModule(tx, initial.site_id, user, 'wbs');
    return await write(tx, linkId ? initial : await wbsNode(tx, wbsId));
  });
}

function reasonText(value, optional = false) {
  const reason = text(value, 'reason', { optional, max: 2000 });
  if (reason?.includes('\0')) invalid('reason must not contain a NUL character.');
  return reason;
}

export async function linkWbsPlace(db, wbsId, input, user, key) {
  requireUser(user);
  wbsId = uuid(wbsId, 'wbsId');
  validateInput(input, ['placeId', 'reason']);
  const placeId = uuid(input.placeId, 'placeId');
  const reason = reasonText(input.reason, !Object.hasOwn(input, 'reason'));
  return await writeResponse(db, { wbsId, payload: [placeId, reason], user, key }, async (tx, node) => {
    if (node.archived_at || node.missing_from_source) fail(409, 'WBS_NOT_LINKABLE', 'The WBS node is archived or missing from its source.');
    const place = await activePlace(tx, placeId, node.site_id, user);
    const previous = await tx.get(`SELECT version, valid_to FROM wbs_place_links
      WHERE site_id = ? AND wbs_id = ? AND place_id = ? ORDER BY version DESC LIMIT 1`, node.site_id, node.id, placeId);
    if (previous?.valid_to === null) fail(409, 'WBS_PLACE_LINK_EXISTS', 'The WBS–place link already exists.');
    const version = (previous?.version ?? 0) + 1;
    const at = previous?.valid_to ? iso(Math.max(Date.now(), new Date(previous.valid_to).getTime())) : iso(Date.now());
    const path = await recordedPlacePath(tx, placeId, node.site_id, user);
    const row = await tx.get(`INSERT INTO wbs_place_links
      (id, site_id, wbs_id, place_id, version, valid_from, created_by, reason, provenance, recorded_path)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'explicit', ?)
      ON CONFLICT (site_id, wbs_id, place_id) WHERE valid_to IS NULL DO NOTHING RETURNING *`,
    randomUUID(), node.site_id, node.id, placeId, version, at, user.id, reason, path);
    if (!row) fail(409, 'WBS_PLACE_LINK_EXISTS', 'The WBS–place link already exists.');
    await appendAuditEvent(tx, { entityType: 'wbs_place_link', action: 'create', after: row, actor: user.id, at });
    return { ...publicLink(row), place: await placeSummary(tx, place, user, path) };
  });
}

export async function unlinkWbsPlace(db, wbsId, linkId, input, user, key) {
  requireUser(user);
  wbsId = uuid(wbsId, 'wbsId');
  linkId = uuid(linkId, 'linkId');
  validateInput(input, ['reason', 'expectedLinkId', 'expectedVersion']);
  const reason = reasonText(input.reason);
  const expectedLinkId = input.expectedLinkId === undefined ? undefined : uuid(input.expectedLinkId, 'expectedLinkId');
  const { expectedVersion } = input;
  if (expectedVersion !== undefined && (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1)) {
    invalid('expectedVersion must be a positive integer.');
  }
  return await writeResponse(db, { wbsId, linkId, payload: [reason, expectedLinkId, expectedVersion], user, key }, async (tx, node) => {
    const current = await linkForNode(tx, node, linkId);
    if (current.valid_to !== null) fail(409, 'WBS_PLACE_LINK_NOT_ACTIVE', 'The WBS–place link is already closed.');
    if ((expectedLinkId !== undefined && expectedLinkId !== current.id) ||
        (expectedVersion !== undefined && expectedVersion !== current.version)) {
      fail(409, 'WBS_PLACE_LINK_CHANGED', 'The WBS–place link has changed.');
    }
    // Respect the strict interval even when link and unlink occur in the same millisecond.
    const at = iso(Math.max(Date.now(), new Date(current.valid_from).getTime() + 1));
    const row = await tx.get(`UPDATE wbs_place_links SET valid_to = ?, ended_by = ?, end_reason = ?
      WHERE id = ? AND site_id = ? AND valid_to IS NULL RETURNING *`, at, user.id, reason, linkId, node.site_id);
    if (!row) fail(409, 'WBS_PLACE_LINK_NOT_ACTIVE', 'The WBS–place link is already closed.');
    await appendAuditEvent(tx, { entityType: 'wbs_place_link', action: 'delete', before: row, actor: user.id, at, note: reason });
    return publicLink(row);
  });
}
