import { createHash, randomUUID } from 'node:crypto';
import { getAsset } from './assets.mjs';
import { idempotentResponse } from './idempotency.mjs';
import { moduleAllowed, requireModule } from './module-access.mjs';
import { getPlace, recordedPlacePath } from './places.mjs';
import { fail, lockSite, scopedReference, uuid, validateInput } from './place-asset-scope.mjs';
import { attachmentEntity, attachmentModules, attachmentRecord, DEMO_ROLE, EDIT_ROLES, publicAttachment, requireRole } from './repository.mjs';

export { idempotentResponse as commitUpload, replayIdempotentResponse as findUploadReplay } from './idempotency.mjs';

const evidenceAttachmentTypes = ['task', 'diary', 'site', 'deviation'];
const asIso = value => value instanceof Date ? value.toISOString() : value;

export function uploadProvenance(input) {
  const fields = ['source', 'reason'];
  const limits = { source: 80, reason: 1000 };
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || Object.keys(input).some(key => !fields.includes(key))
    || fields.some(key => typeof input[key] !== 'string' || !input[key].trim()
      || input[key].trim().length > limits[key] || !input[key].isWellFormed() || input[key].includes('\0'))) {
    fail(400, 'ATTACHMENT_PROVENANCE_REQUIRED', 'Provide the attachment source and the reason or phase.');
  }
  return { source: input.source.trim(), reason: input.reason.trim() };
}

export function evidenceTarget(input, { revision = false } = {}) {
  validateInput(input, ['placeId', 'assetId', ...(revision ? ['expectedLinkId'] : [])]);
  const target = {
    placeId: input.placeId == null ? null : uuid(input.placeId, 'placeId'),
    assetId: input.assetId == null ? null : uuid(input.assetId, 'assetId'),
  };
  if (!target.placeId && !target.assetId) fail(400, 'VALIDATION_ERROR', 'Choose a place or asset for the evidence.');
  if (Object.hasOwn(input, 'expectedLinkId')) {
    target.expectedLinkId = input.expectedLinkId === null ? null : uuid(input.expectedLinkId, 'expectedLinkId');
  }
  return target;
}

export async function authorizeEvidenceTarget(db, siteId, target, user) {
  if (target.assetId) {
    await requireModule(db, siteId, user, 'assets_write');
  } else {
    await requireRole(db, siteId, user, ['owner', DEMO_ROLE]);
  }
}

async function validateTarget(db, siteId, target, user) {
  const { placeId, assetId } = target;
  let path = [];
  if (placeId) {
    path = JSON.parse(await recordedPlacePath(db, placeId, siteId, user));
    const site = await db.get('SELECT name FROM sites WHERE id = ?', siteId);
    path.unshift({ id: siteId, kind: 'site', name: site.name });
  }
  if (assetId) {
    const row = await db.get('SELECT site_id, status, archived_at FROM assets WHERE id = ?', assetId);
    const asset = await scopedReference(db, row, siteId, user, 'Asset');
    if (asset.archived_at || !['planned', 'installed'].includes(asset.status)) {
      fail(409, 'ATTACHMENT_ASSET_INACTIVE', 'The asset is unavailable for new evidence links.');
    }
  }
  return JSON.stringify(path);
}

export async function prepareEvidenceTarget(db, siteId, target, user) {
  await authorizeEvidenceTarget(db, siteId, target, user);
  return await validateTarget(db, siteId, target, user);
}

export function evidenceReplay({ route, key, user, payload, status, authorizeReplay }) {
  return {
    route, status, authorizeReplay,
    key: key === undefined ? undefined : uuid(key, 'Idempotency-Key'),
    requestHash: key === undefined ? undefined : createHash('sha256').update(JSON.stringify([user.id, payload])).digest('hex'),
  };
}

async function insertLocation(db, file, { version, placeId, assetId, path, source, at, user }) {
  await db.run(`INSERT INTO attachment_locations
    (id, site_id, attachment_id, version, source, place_id, asset_id, recorded_path, linked_at, linked_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  randomUUID(), file.site_id, file.id, version, source, placeId, assetId, path, at, user.id);
}

export async function recordUploadLocation(tx, file, target, user) {
  const at = asIso(file.created_at);
  if (target) {
    const path = await prepareEvidenceTarget(tx, file.site_id, target, user);
    await insertLocation(tx, file, { ...target, version: 1, path, source: 'attachment', at, user });
  } else if (file.entity_type === 'task') {
    const ownerLocation = await tx.get(`SELECT place_id, asset_id, recorded_path FROM task_locations
      WHERE site_id = ? AND task_id = ? AND ended_at IS NULL`, file.site_id, file.entity_id);
    if (ownerLocation) {
      await insertLocation(tx, file, { version: 1, source: 'task', placeId: ownerLocation.place_id,
        assetId: ownerLocation.asset_id, path: ownerLocation.recorded_path, at, user });
    }
  }
}

const currentWhere = 'site_id = ? AND attachment_id = ? AND ended_at IS NULL';
const currentLocation = (db, file) => db.get(`SELECT * FROM attachment_locations WHERE ${currentWhere}`, file.site_id, file.id);
const knownOwners = `(
  (a.entity_type = 'task' AND EXISTS (SELECT 1 FROM tasks t WHERE t.site_id = a.site_id AND t.id = a.entity_id))
  OR (a.entity_type = 'diary' AND EXISTS (SELECT 1 FROM diary d WHERE d.site_id = a.site_id AND d.id = a.entity_id))
  OR (a.entity_type = 'site' AND a.entity_id = a.site_id)
  OR (a.entity_type = 'deviation' AND EXISTS (SELECT 1 FROM deviations d WHERE d.site_id = a.site_id AND d.id = a.entity_id))
)`;
// An older upload follows the owner's placement at upload, or its first recorded
// placement if the upload predates the task's location history.
const legacyTaskLocation = `a.entity_type = 'task' AND a.provenance_source IS NULL
  AND l.site_id = a.site_id AND l.task_id = a.entity_id
  AND ((l.linked_at <= a.created_at AND (l.ended_at IS NULL OR a.created_at < l.ended_at))
    OR (l.version = 1 AND a.created_at < l.linked_at))`;

const locationFields = ['id', 'version', 'source', 'place_id', 'asset_id', 'recorded_path',
  'linked_at', 'linked_by', 'ended_at', 'ended_by', 'end_action'];
const resolvedContext = `p.name AS place_name, p.archived_at AS place_archived_at,
  asset.name AS asset_name, asset.tag AS asset_tag, asset.status AS asset_status, asset.archived_at AS asset_archived_at`;
const joinContext = `LEFT JOIN places p ON p.site_id = l.site_id AND p.id = l.place_id
  LEFT JOIN assets asset ON asset.site_id = l.site_id AND asset.id = l.asset_id`;

function publicLocation(row) {
  return {
    id: row.id, version: row.version, source: row.source,
    place_id: row.place_id, asset_id: row.asset_id, recorded_path: JSON.parse(row.recorded_path),
    linked_at: asIso(row.linked_at), linked_by: row.linked_by,
    ended_at: asIso(row.ended_at), ended_by: row.ended_by, end_action: row.end_action,
    place: row.place_id ? { id: row.place_id, name: row.place_name, status: row.place_archived_at ? 'archived' : 'active' } : null,
    asset: row.asset_id ? { id: row.asset_id, name: row.asset_name, tag: row.asset_tag,
      status: row.asset_status, archived_at: asIso(row.asset_archived_at) } : null,
  };
}

async function evidenceFile(db, id, user, roles) {
  const file = await attachmentRecord(db, uuid(id, 'id'), user, roles);
  if (!evidenceAttachmentTypes.includes(file.entity_type)) fail(404, 'ATTACHMENT_NOT_FOUND', 'Attachment not found.');
  if (file.entity_type === 'task' || file.entity_type === 'diary') await attachmentEntity(db, file, user, roles);
  return file;
}

async function readLocations(db, file) {
  const columns = locationFields.map(field => `l.${field}`).join(', ');
  return await db.all(`SELECT ${columns}, ${resolvedContext}
    FROM attachment_locations l ${joinContext}
    WHERE l.site_id = ? AND l.attachment_id = ? ORDER BY l.version DESC`, file.site_id, file.id);
}

export async function listAttachmentLocations(db, id, user) {
  const file = await evidenceFile(db, id, user);
  const rows = (await readLocations(db, file)).map(publicLocation);
  const inherited = await db.all(`SELECT l.id, l.version, 'task' AS source, l.place_id, l.asset_id,
    l.recorded_path, l.linked_at, l.linked_by, l.ended_at, l.ended_by, l.end_action, ${resolvedContext}
    FROM attachments a JOIN task_locations l ON ${legacyTaskLocation} ${joinContext}
    WHERE a.site_id = ? AND a.id = ? ORDER BY l.version DESC`, file.site_id, file.id);
  return { current: rows.find(row => row.ended_at === null) ?? null,
    history: rows.filter(row => row.ended_at !== null), inherited: inherited.map(publicLocation) };
}

async function finishLocation(tx, link, action, user) {
  const at = [new Date().toISOString(), asIso(link.linked_at)].sort().at(-1);
  await tx.run('UPDATE attachment_locations SET ended_at = ?, ended_by = ?, end_action = ? WHERE id = ?',
    at, user.id, action, link.id);
  return at;
}

async function authorizeExistingTarget(db, file, link, user) {
  if (link?.source === 'attachment') await authorizeEvidenceTarget(db, file.site_id, { assetId: link.asset_id }, user);
}

export async function setAttachmentLocation(db, id, input, user, key) {
  const file = await evidenceFile(db, id, user, EDIT_ROLES);
  const target = evidenceTarget(input, { revision: true });
  const authorizeReplay = async () => {
    await evidenceFile(db, file.id, user, EDIT_ROLES);
    await authorizeEvidenceTarget(db, file.site_id, target, user);
  };
  return await idempotentResponse(db, evidenceReplay({
    route: `PUT /api/attachments/${file.id}/location`, key, user, payload: target, status: 200, authorizeReplay,
  }), async tx => {
    await lockSite(tx, file.site_id, user);
    await evidenceFile(tx, file.id, user, EDIT_ROLES);
    await authorizeEvidenceTarget(tx, file.site_id, target, user);
    const current = await currentLocation(tx, file);
    await authorizeExistingTarget(tx, file, current, user);
    if (target.expectedLinkId !== undefined && target.expectedLinkId !== (current?.id ?? null)) {
      fail(409, 'ATTACHMENT_LOCATION_CHANGED', 'The evidence location has changed.');
    }
    if (current?.source !== 'attachment' || current.place_id !== target.placeId || current.asset_id !== target.assetId) {
      const path = await validateTarget(tx, file.site_id, target, user);
      const latest = await tx.get(`SELECT version, ended_at FROM attachment_locations
        WHERE site_id = ? AND attachment_id = ? ORDER BY version DESC LIMIT 1`, file.site_id, file.id);
      const at = current ? await finishLocation(tx, current, 'replaced', user)
        : [new Date().toISOString(), asIso(latest?.ended_at) ?? ''].sort().at(-1);
      await insertLocation(tx, file, { ...target, version: (latest?.version ?? 0) + 1, source: 'attachment', path, at, user });
    }
    return publicLocation((await readLocations(tx, file))[0]);
  });
}

export async function removeAttachmentLocation(db, id, linkId, user) {
  const file = await evidenceFile(db, id, user, EDIT_ROLES);
  const linkKey = uuid(linkId, 'linkId');
  await db.transaction(async tx => {
    await lockSite(tx, file.site_id, user);
    await evidenceFile(tx, file.id, user, EDIT_ROLES);
    const link = await tx.get('SELECT * FROM attachment_locations WHERE site_id = ? AND attachment_id = ? AND id = ?',
      file.site_id, file.id, linkKey);
    if (!link) fail(404, 'ATTACHMENT_LOCATION_NOT_FOUND', 'Evidence location not found.');
    await authorizeExistingTarget(tx, file, link, user);
    if (!link.ended_at) await finishLocation(tx, link, 'removed', user);
  });
}

export async function attachmentHasHistory(db, file) {
  if (await db.get('SELECT 1 FROM attachment_locations WHERE site_id = ? AND attachment_id = ? LIMIT 1', file.site_id, file.id)) return true;
  return file.entity_type === 'task' && file.provenance_source === null && Boolean(await db.get(`SELECT 1
    FROM attachments a JOIN task_locations l ON ${legacyTaskLocation} WHERE a.site_id = ? AND a.id = ? LIMIT 1`, file.site_id, file.id));
}

export async function listRecordEvidence(db, type, id, user) {
  const record = type === 'place' ? await getPlace(db, id, user) : await getAsset(db, id, user);
  const site = record.site_id;
  const reference = type === 'place' ? 'place_id' : 'asset_id';
  const visibleOrigins = [];
  for (const origin of evidenceAttachmentTypes) {
    if (await moduleAllowed(db, site, user, attachmentModules[origin])) visibleOrigins.push(origin);
  }
  if (!visibleOrigins.length) return [];
  const columns = locationFields.map(field => `l.${field} AS location_${field}`).join(', ');
  const rows = await db.all(`WITH links AS (
      SELECT site_id, attachment_id, ${locationFields.join(', ')} FROM attachment_locations WHERE site_id = ? AND ${reference} = ?
      UNION ALL
      SELECT a.site_id, a.id, l.id, l.version, 'task', l.place_id, l.asset_id, l.recorded_path,
        l.linked_at, l.linked_by, l.ended_at, l.ended_by, l.end_action
      FROM task_locations l JOIN attachments a ON ${legacyTaskLocation}
      WHERE l.site_id = ? AND l.${reference} = ?
    )
    SELECT a.*, u.name AS uploader_name, ${columns}, ${resolvedContext}
    FROM links l JOIN attachments a ON a.site_id = l.site_id AND a.id = l.attachment_id
    LEFT JOIN users u ON u.id = a.uploaded_by ${joinContext}
    WHERE a.entity_type IN (${visibleOrigins.map(() => '?').join(', ')}) AND ${knownOwners}
    ORDER BY a.created_at DESC, a.id, l.linked_at DESC, l.version DESC, l.id`, site, record.id, site, record.id, ...visibleOrigins);

  const files = new Map();
  for (const row of rows) {
    const { place_name, place_archived_at, asset_name, asset_tag, asset_status, asset_archived_at, uploader_name, ...file } = row;
    const location = Object.fromEntries(locationFields.map(field => {
      const key = `location_${field}`;
      const value = file[key];
      delete file[key];
      return [field, value];
    }));
    if (!files.has(row.id)) files.set(row.id, { ...publicAttachment(file), uploader_name, locations: [] });
    files.get(row.id).locations.push(publicLocation({ ...location, place_name, place_archived_at, asset_name, asset_tag, asset_status, asset_archived_at }));
  }
  return [...files.values()];
}
