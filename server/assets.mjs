import { createHash, randomUUID } from 'node:crypto';
import { appendAuditEvent } from './audit.mjs';
import { idempotentResponse } from './idempotency.mjs';
import { requireModule } from './module-access.mjs';
import { activePlace, recordedPlacePath } from './places.mjs';
import { EDIT_ROLES, requireRole } from './repository.mjs';
import { checkSite, fail, instant, invalid, lockSite, requireUser, scopedReference, text, uuid, validateInput } from './place-asset-scope.mjs';

const transitions = {
  planned: ['installed', 'decommissioned'],
  installed: ['replaced', 'decommissioned'],
  replaced: [],
  decommissioned: [],
};
const fields = {
  tag: 'tag', name: 'name', category: 'category', status: 'status',
  serialNumber: 'serial_number', manufacturer: 'manufacturer', model: 'model',
  installedOn: 'installed_on', commissionedOn: 'commissioned_on', warrantyStart: 'warranty_start',
  warrantyEnd: 'warranty_end', warrantyProvider: 'warranty_provider',
};
const dateFields = new Set(['installedOn', 'commissionedOn', 'warrantyStart', 'warrantyEnd']);
const columns = Object.values(fields);
const calendarColumns = new Set([...dateFields].map(field => fields[field]));
const positionFields = ['placeId', 'validFrom', 'reason'];

function assetColumns(prefix = '') {
  return ['id', 'site_id', ...columns, 'archived_at', 'created_at', 'updated_at', 'revision'].map(column =>
    calendarColumns.has(column) ? `CAST(${prefix}${column} AS TEXT) AS ${column}` : `${prefix}${column}`).join(', ');
}

function date(value, field) {
  if (value === null) return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) {
    invalid(`${field} must be a calendar date (YYYY-MM-DD).`);
  }
  instant(`${value}T00:00:00.000Z`, field);
  return value;
}

function values(input, before = {}) {
  const asset = {};
  for (const [field, column] of Object.entries(fields)) {
    const value = Object.hasOwn(input, field) ? input[field] : before[column] ?? null;
    if (field === 'status') {
      asset.status = value ?? 'planned';
      if (!Object.hasOwn(transitions, asset.status) || (Object.hasOwn(input, field) && value === null)) invalid('Invalid asset status.');
    } else if (dateFields.has(field)) {
      asset[column] = date(value, field);
    } else {
      asset[column] = text(value, field, { optional: !['name', 'tag', 'category'].includes(field) });
    }
  }
  if (asset.warranty_start && asset.warranty_end && asset.warranty_end < asset.warranty_start) {
    fail(422, 'INVALID_WARRANTY_PERIOD', 'Warranty end must be on or after warranty start.');
  }
  if (asset.status === 'installed' && !asset.installed_on) {
    fail(422, 'INSTALLATION_DATE_REQUIRED', 'An installed asset requires installedOn.');
  }
  return asset;
}

function canHavePosition(status) {
  return status === 'planned' || status === 'installed';
}

const asIso = value => value instanceof Date ? value.toISOString() : value;

async function currentPosition(tx, assetId) {
  return await tx.get('SELECT * FROM asset_positions WHERE asset_id = ? AND valid_to IS NULL', assetId);
}

async function closePosition(tx, position, end) {
  if (!position) return;
  if (end <= asIso(position.valid_from)) {
    fail(409, 'POSITION_TIME_CONFLICT', 'The position must end after it began.');
  }
  await tx.run('UPDATE asset_positions SET valid_to = ? WHERE asset_id = ? AND valid_to IS NULL', end, position.asset_id);
}

async function setPosition(tx, asset, before, input, user, now) {
  const place = uuid(input.placeId, 'placeId');
  const at = input.validFrom === undefined ? now : instant(input.validFrom, 'validFrom');
  if (at > now) fail(422, 'POSITION_IN_FUTURE', 'Position start cannot be in the future.');
  const reason = text(input.reason, 'reason', { optional: true, max: 2000 });
  const path = await recordedPlacePath(tx, place, asset.site_id, user);
  if (before?.place_id === place) fail(409, 'POSITION_UNCHANGED', 'The asset already occupies this place.');
  await closePosition(tx, before, at);
  return await tx.get(`INSERT INTO asset_positions
    (asset_id, place_id, site_id, valid_from, created_by, reason, recorded_path)
    VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *`, asset.id, place, asset.site_id, at, user.id, reason, path);
}

function requireInstalledPosition(asset, position) {
  if (asset.status === 'installed' && !position) {
    fail(422, 'ASSET_POSITION_REQUIRED', 'An installed asset requires a current place.');
  }
}

async function writeWithTag(tx, write) {
  try {
    return await write();
  } catch (error) {
    if (tx.isUniqueViolation(error) &&
        (error.constraint === 'assets_site_active_tag' || error.message.includes('assets.site_id, assets.tag'))) {
      fail(409, 'DUPLICATE_ASSET_TAG', 'An active asset already uses this tag at the site.');
    }
    throw error;
  }
}

export async function listAssets(db, { siteId, includeArchived = false, asOf, tag, serial, status, placeId }, user) {
  requireUser(user);
  const site = uuid(siteId, 'siteId');
  await requireRole(db, site, user);
  const at = asOf == null ? null : instant(asOf, 'asOf');
  const validity = at === null ? 'p.valid_to IS NULL' : 'p.valid_from <= ? AND (p.valid_to IS NULL OR p.valid_to > ?)';
  const subtree = placeId == null ? null : uuid(placeId, 'placeId');
  if (subtree) await activePlace(db, subtree, site, user, { includeArchived: true });
  if (status != null && (typeof status !== 'string' || !Object.hasOwn(transitions, status))) invalid('Invalid asset status.');
  const filters = { tag: text(tag, 'tag', { optional: true }),
    serial_number: text(serial, 'serial', { optional: true }), status };
  const predicates = Object.entries(filters).filter(([, value]) => value != null);
  return await db.all(`${subtree ? `WITH RECURSIVE subtree(id) AS (
      SELECT id FROM places WHERE site_id = ? AND id = ?
      UNION
      SELECT p.id FROM places p JOIN subtree s ON p.parent_id = s.id WHERE p.site_id = ?
    )` : ''}
    SELECT ${assetColumns('a.')}, p.place_id, p.valid_from, p.valid_to, p.recorded_path
    FROM assets a LEFT JOIN asset_positions p ON p.asset_id = a.id AND ${validity}
    WHERE a.site_id = ? ${includeArchived ? '' : 'AND a.archived_at IS NULL'}
    ${predicates.map(([column]) => `AND a.${column} = ?`).join(' ')}
    ${subtree ? 'AND p.place_id IN (SELECT id FROM subtree)' : ''}
    ORDER BY a.tag, a.id`, ...(subtree ? [site, subtree, site] : []), ...(at === null ? [] : [at, at]), site,
    ...predicates.map(([, value]) => value));
}

const assetReadScope = `a.id = ? AND EXISTS (
  SELECT 1 FROM accessible_site_members m WHERE m.site_id = a.site_id AND m.user_id = ?
)`;

function requireReadableAsset(row) {
  if (!row) fail(404, 'ASSET_NOT_FOUND', 'Asset not found.');
  return row;
}

async function assetStatusHistory(db, asset) {
  const events = await db.all(`SELECT action, at, changes FROM audit_events
    WHERE site_id = ? AND entity_type = 'asset' AND entity_id = ? AND action IN ('create', 'update')
    ORDER BY at, CASE WHEN action = 'create' THEN 0 ELSE 1 END, id`, asset.site_id, asset.id);
  return events.flatMap(({ action, at, changes }) => {
    const event = JSON.parse(changes);
    if (!event.status) return [];
    const { from, to } = action === 'create' ? { from: null, to: event.status } : event.status;
    return [{ from, to, recordedAt: asIso(at), effectiveAt: event.effective_at?.to ?? null }];
  });
}

function tagTransferProposal(row) {
  return row.proposed_at == null ? null : { status: 'pending', tag: row.proposed_tag, proposedAt: asIso(row.proposed_at) };
}

async function assetReplacementLinks(db, asset) {
  const rows = await db.all(`SELECT r.predecessor_id, r.effective_at, r.reason, r.proposed_tag, r.proposed_at,
    linked.id, linked.tag, linked.name FROM asset_replacements r
    JOIN assets linked ON linked.site_id = r.site_id AND linked.id =
      CASE WHEN r.predecessor_id = ? THEN r.successor_id ELSE r.predecessor_id END
    WHERE r.site_id = ? AND (r.predecessor_id = ? OR r.successor_id = ?)`, asset.id, asset.site_id, asset.id, asset.id);
  const links = { predecessor: null, successor: null };
  for (const row of rows) {
    const direction = row.predecessor_id === asset.id ? 'successor' : 'predecessor';
    links[direction] = { id: row.id, tag: row.tag, name: row.name, effectiveAt: asIso(row.effective_at),
      reason: row.reason, tagTransferProposal: tagTransferProposal(row) };
  }
  return links;
}

export async function getAsset(db, id, user) {
  requireUser(user);
  const row = requireReadableAsset(await db.get(`SELECT ${assetColumns('a.')}, s.name AS site_name,
    p.place_id, p.valid_from, p.reason, p.recorded_path,
    (SELECT COUNT(*) FROM asset_positions h WHERE h.asset_id = a.id AND h.valid_to IS NOT NULL) AS history_count
    FROM assets a JOIN sites s ON s.id = a.site_id
    LEFT JOIN asset_positions p ON p.asset_id = a.id AND p.valid_to IS NULL
    WHERE ${assetReadScope}`, uuid(id, 'id'), user.id));
  const { site_name, place_id, valid_from, reason, recorded_path, history_count, ...asset } = row;
  let currentPosition = null;
  if (place_id) {
    const path = JSON.parse(await recordedPlacePath(db, place_id, asset.site_id, user, { includeArchived: true }));
    currentPosition = { place_id, valid_from, valid_to: null, reason, recorded_path,
      path: [{ id: asset.site_id, kind: 'site', name: site_name }, ...path] };
  }
  const statusHistory = await assetStatusHistory(db, asset);
  const links = await assetReplacementLinks(db, asset);
  return { ...asset, currentPosition, historyCount: Number(history_count), statusHistory, ...links };
}

export async function listAssetPositions(db, id, user) {
  requireUser(user);
  const rows = await db.all(`SELECT p.place_id, p.valid_from, p.valid_to, p.reason, p.recorded_path
    FROM assets a LEFT JOIN asset_positions p ON p.asset_id = a.id
    WHERE ${assetReadScope} ORDER BY p.valid_from, p.place_id`, uuid(id, 'id'), user.id);
  requireReadableAsset(rows[0]);
  return rows.filter(row => row.place_id != null);
}

export async function listAssetHistory(db, id, user) {
  requireUser(user);
  const rows = await db.all(`SELECT e.action, e.at, e.changes, u.name AS actor_name
    FROM assets a LEFT JOIN audit_events e ON e.site_id = a.site_id AND e.entity_id = a.id
      AND e.entity_type = 'asset' AND e.action IN ('create', 'update', 'move', 'archive')
    LEFT JOIN users u ON u.id = e.actor
    WHERE ${assetReadScope} ORDER BY e.at DESC, e.id DESC`, uuid(id, 'id'), user.id);
  requireReadableAsset(rows[0]);
  return rows.filter(row => row.action != null).map(({ action, at, changes, actor_name }) => {
    const event = JSON.parse(changes);
    let kind = action;
    if (action === 'update') {
      if (event.status?.to === 'installed') kind = 'install';
      else if (event.status?.to === 'replaced') kind = 'replace';
      else if (event.status?.to === 'decommissioned') kind = 'decommission';
      else if (event.tag_transfer_proposed_at) kind = 'proposeTagTransfer';
    }
    const recordedAt = asIso(at);
    let effectiveAt = event.effective_at?.to ?? null;
    if (action === 'archive') effectiveAt = event.archived_at?.to ?? recordedAt;
    if (action === 'move') effectiveAt = event.valid_from?.to ?? null;
    // Position paths and linked assets are already resolved elsewhere on the card.
    const tracked = [...columns, 'tag_transfer_proposed_tag'].filter(field => Object.hasOwn(event, field));
    const changesByField = Object.fromEntries(tracked.map(field => [
      field, action === 'create' ? { from: null, to: event[field] } : event[field],
    ]));
    return {
      kind, actorName: actor_name, recordedAt, effectiveAt, reason: event.note ?? null, changes: changesByField,
    };
  });
}

export async function createAsset(db, input, user, key) {
  requireUser(user);
  validateInput(input, ['siteId', ...Object.keys(fields), ...positionFields]);
  const siteId = uuid(input.siteId, 'siteId');
  const asset = values(input);
  if (!canHavePosition(asset.status)) fail(422, 'ASSET_STATUS_TRANSITION', 'A new asset must be planned or installed.');
  if (input.placeId == null && (input.validFrom !== undefined || input.reason !== undefined)) {
    invalid('Position metadata requires placeId.');
  }
  requireInstalledPosition(asset, input.placeId);
  const { body } = await assetResponse(db, {
    route: 'POST /api/assets', key, user, payload: orderedFields(input), status: 201,
    authorizeReplay: () => authorizeSiteAssetWrite(db, siteId, user),
  }, async tx => {
    await lockSite(tx, siteId, user);
    await requireModule(tx, siteId, user, 'assets_write');
    const now = new Date().toISOString();
    const after = await writeWithTag(tx, () => tx.get(`INSERT INTO assets
      (id, site_id, ${columns.join(', ')}, created_at, updated_at)
      VALUES (?, ?, ${columns.map(() => '?').join(', ')}, ?, ?) RETURNING ${assetColumns()}`,
    randomUUID(), siteId, ...columns.map(column => asset[column]), now, now));
    const position = input.placeId == null ? null : await setPosition(tx, after, null, input, user, now);
    await appendAuditEvent(tx, { entityType: 'asset', action: 'create', after: { ...after,
      place_id: position?.place_id, valid_from: position?.valid_from }, actor: user.id, at: now, note: position?.reason });
    return after;
  });
  return body;
}

async function authorizeSiteAssetWrite(db, siteId, user) {
  await requireRole(db, siteId, user, EDIT_ROLES);
  await requireModule(db, siteId, user, 'assets_write');
}

async function authorizeAssetWrite(db, id, user, { lock = false } = {}) {
  const initial = await db.get('SELECT site_id FROM assets WHERE id = ?', id);
  if (!initial) fail(404, 'ASSET_NOT_FOUND', 'Asset not found.');
  if (!lock) return await authorizeSiteAssetWrite(db, initial.site_id, user);
  await lockSite(db, initial.site_id, user);
  await requireModule(db, initial.site_id, user, 'assets_write');
}

async function writableAsset(tx, id, user) {
  await authorizeAssetWrite(tx, id, user, { lock: true });
  const asset = requireReadableAsset(await tx.get(`SELECT ${assetColumns()} FROM assets WHERE id = ?`, id));
  if (asset.archived_at) fail(409, 'ASSET_ARCHIVED', 'The asset is archived.');
  return asset;
}

function orderedFields(input) {
  return Object.keys(input).sort().map(field => [field, input[field]]);
}

function assetResponse(db, { route, key, user, payload, status, authorizeReplay }, write) {
  const requestHash = key === undefined ? undefined : createHash('sha256')
    .update(JSON.stringify([user.id, ...payload])).digest('hex');
  return idempotentResponse(db, {
    route, key: key === undefined ? undefined : uuid(key, 'Idempotency-Key'), requestHash, status, authorizeReplay,
  }, write);
}

async function writeAsset(db, id, input, user, { key, method = 'POST', action = '', status = 200, fingerprint }, write) {
  requireUser(user);
  const assetId = uuid(id, 'id');
  const { revision } = input;
  if (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 1)) {
    invalid('revision must be a positive integer.');
  }
  // Preserve fingerprints of installation and replacement requests made before revisions were available.
  const payload = fingerprint ? (revision === undefined ? fingerprint : [...fingerprint, revision]) : orderedFields(input);
  return await assetResponse(db, {
    route: `${method} /api/assets/${assetId}${action}`, key, user, payload, status,
    authorizeReplay: () => authorizeAssetWrite(db, assetId, user),
  }, async tx => {
    const before = await writableAsset(tx, assetId, user);
    if (revision !== undefined && revision !== before.revision) {
      fail(409, 'ASSET_REVISION_CONFLICT', 'The asset has changed. Reload it before saving.');
    }
    return await write(tx, before);
  });
}

export async function installAsset(db, id, input, user, key) {
  requireUser(user);
  const assetId = uuid(id, 'id');
  validateInput(input, ['placeId', 'effectiveAt', 'reason', 'revision']);
  const placeId = uuid(input.placeId, 'placeId');
  const effectiveAt = instant(input.effectiveAt, 'effectiveAt');
  const reason = text(input.reason, 'reason', { optional: true, max: 2000 });
  return await writeAsset(db, assetId, input, user, {
    action: '/install', key: uuid(key, 'Idempotency-Key'), fingerprint: [placeId, effectiveAt, reason],
  }, async (tx, before) => {
    if (before.status !== 'planned') fail(422, 'ASSET_STATUS_TRANSITION', 'Only a planned asset can be installed.');
    const now = new Date().toISOString();
    if (effectiveAt > now) fail(422, 'POSITION_IN_FUTURE', 'Installation cannot be in the future.');
    const position = await currentPosition(tx, assetId);
    if (position && effectiveAt < asIso(position.valid_from)) {
      fail(409, 'POSITION_TIME_CONFLICT', 'Installation cannot predate the current position.');
    }
    let destination = position;
    if (position?.place_id === placeId) {
      await activePlace(tx, placeId, before.site_id, user);
    } else {
      destination = await setPosition(tx, before, position, { placeId, validFrom: effectiveAt, reason }, user, now);
    }
    const after = await tx.get(`UPDATE assets SET status = 'installed', installed_on = ?, updated_at = ?, revision = revision + 1
      WHERE id = ? RETURNING ${assetColumns()}`, effectiveAt.slice(0, 10), now, assetId);
    await appendAuditEvent(tx, { entityType: 'asset', action: 'update',
      before: { ...before, place_id: position?.place_id ?? null, valid_from: position?.valid_from ?? null, effective_at: null },
      after: { ...after, place_id: destination.place_id, valid_from: destination.valid_from, effective_at: effectiveAt },
      actor: user.id, at: now, note: reason });
    return after;
  });
}

export async function replaceAsset(db, id, input, user, key) {
  requireUser(user);
  const assetId = uuid(id, 'id');
  validateInput(input, ['successorId', 'effectiveAt', 'reason', 'revision']);
  const successorId = uuid(input.successorId, 'successorId');
  const effectiveAt = instant(input.effectiveAt, 'effectiveAt');
  const reason = text(input.reason, 'reason', { max: 2000 });
  return await writeAsset(db, assetId, input, user, {
    action: '/replace', key: uuid(key, 'Idempotency-Key'), fingerprint: [successorId, effectiveAt, reason],
  }, async (tx, before) => {
    if (before.status !== 'installed') fail(422, 'ASSET_STATUS_TRANSITION', 'Only an installed asset can be replaced.');
    if (successorId === assetId) fail(422, 'ASSET_SUCCESSOR_SELF', 'An asset cannot replace itself.');
    const successor = await scopedReference(tx, await tx.get('SELECT site_id, status, archived_at FROM assets WHERE id = ?', successorId),
      before.site_id, user, 'Successor asset');
    if (successor.archived_at || !canHavePosition(successor.status)) {
      fail(409, 'ASSET_SUCCESSOR_INACTIVE', 'The successor must be a planned or installed asset in the register.');
    }
    if (await tx.get('SELECT 1 FROM asset_replacements WHERE site_id = ? AND successor_id = ?', before.site_id, successorId)) {
      fail(409, 'ASSET_SUCCESSOR_LINKED', 'The successor already replaces another asset.');
    }
    const now = new Date().toISOString();
    if (effectiveAt > now) fail(422, 'POSITION_IN_FUTURE', 'Replacement cannot be in the future.');
    const position = await currentPosition(tx, assetId);
    requireInstalledPosition(before, position);
    const installedAt = (await assetStatusHistory(tx, before)).at(-1)?.effectiveAt;
    const incoming = await tx.get('SELECT effective_at FROM asset_replacements WHERE site_id = ? AND successor_id = ?', before.site_id, assetId);
    if (effectiveAt.slice(0, 10) < before.installed_on || (installedAt && effectiveAt < installedAt) ||
        (incoming && effectiveAt < asIso(incoming.effective_at))) {
      fail(409, 'ASSET_REPLACEMENT_TIME_CONFLICT', 'Replacement cannot predate installation or the preceding replacement.');
    }
    await closePosition(tx, position, effectiveAt);
    const after = await tx.get(`UPDATE assets SET status = 'replaced', updated_at = ?, revision = revision + 1
      WHERE id = ? RETURNING ${assetColumns()}`, now, assetId);
    await tx.run(`INSERT INTO asset_replacements (site_id, predecessor_id, successor_id, effective_at, reason)
      VALUES (?, ?, ?, ?, ?)`, before.site_id, assetId, successorId, effectiveAt, reason);
    await tx.run('UPDATE assets SET revision = revision + 1 WHERE id = ?', successorId);
    await appendAuditEvent(tx, { entityType: 'asset', action: 'update',
      before: { ...before, place_id: position.place_id, valid_to: null, successor_id: null, effective_at: null },
      after: { ...after, place_id: null, valid_to: effectiveAt, successor_id: successorId, effective_at: effectiveAt },
      actor: user.id, at: now, note: reason });
    return { ...after, successorId, effectiveAt };
  });
}

export async function proposeAssetTagTransfer(db, id, input, user, key) {
  validateInput(input, ['revision']);
  const { body } = await writeAsset(db, id, input, user, { action: '/tag-transfer-proposal', key }, async (tx, asset) => {
    const link = await tx.get(`SELECT successor_id, proposed_tag, proposed_at FROM asset_replacements
      WHERE site_id = ? AND predecessor_id = ?`, asset.site_id, asset.id);
    if (!link) fail(409, 'ASSET_REPLACEMENT_REQUIRED', 'A replacement link is required to propose passing the tag.');
    if (link.proposed_at) return tagTransferProposal(link);
    const now = new Date().toISOString();
    const proposal = await tx.get(`UPDATE asset_replacements SET proposed_tag = ?, proposed_at = ?
      WHERE site_id = ? AND predecessor_id = ? RETURNING proposed_tag, proposed_at`, asset.tag, now, asset.site_id, asset.id);
    await tx.run('UPDATE assets SET revision = revision + 1 WHERE id IN (?, ?)', asset.id, link.successor_id);
    await appendAuditEvent(tx, { entityType: 'asset', action: 'update',
      before: { ...asset, tag_transfer_proposed_tag: null, tag_transfer_proposed_at: null },
      after: { ...asset, revision: asset.revision + 1, tag_transfer_proposed_tag: proposal.proposed_tag, tag_transfer_proposed_at: now },
      actor: user.id, at: now });
    return tagTransferProposal(proposal);
  });
  return body;
}

export async function updateAsset(db, id, input, user, key) {
  validateInput(input, ['siteId', ...Object.keys(fields), 'reason', 'revision']);
  const { body } = await writeAsset(db, id, input, user, { method: 'PATCH', key }, async (tx, before) => {
    checkSite(input, before.site_id);
    const asset = values(input, before);
    const reason = text(input.reason, 'reason', { optional: true, max: 2000 });
    if (asset.status !== before.status && !transitions[before.status].includes(asset.status)) {
      fail(422, 'ASSET_STATUS_TRANSITION', 'Invalid asset status transition.');
    }
    if (before.status !== 'replaced' && asset.status === 'replaced') {
      fail(422, 'ASSET_SUCCESSOR_REQUIRED', 'Use the replacement command to specify a successor and effective date.');
    }
    if (before.status === 'planned' && asset.status === 'decommissioned' && !reason) {
      fail(422, 'ASSET_TRANSITION_REASON_REQUIRED', 'Cancelling a planned asset requires a reason.');
    }
    const position = await currentPosition(tx, before.id);
    requireInstalledPosition(asset, position);
    const now = new Date().toISOString();
    const closesPosition = position && !canHavePosition(asset.status);
    const decommissionedAt = asset.status === 'decommissioned' && before.status !== asset.status ? now : null;
    if (closesPosition) await closePosition(tx, position, now);
    const after = await writeWithTag(tx, () => tx.get(`UPDATE assets SET
      ${columns.map(column => `${column} = ?`).join(', ')}, updated_at = ?, revision = revision + 1
      WHERE id = ? RETURNING ${assetColumns()}`,
    ...columns.map(column => asset[column]), now, before.id));
    await appendAuditEvent(tx, { entityType: 'asset', action: 'update',
      before: { ...before, place_id: position?.place_id ?? null, effective_at: null },
      after: { ...after, place_id: closesPosition ? null : position?.place_id ?? null, effective_at: decommissionedAt },
      actor: user.id, at: now, note: reason });
    return after;
  });
  return body;
}

export async function archiveAsset(db, id, input, user, key) {
  validateInput(input, ['reason', 'revision']);
  const reason = text(input.reason, 'reason', { optional: true, max: 2000 });
  const { body } = await writeAsset(db, id, input, user, { action: '/archive', key }, async (tx, before) => {
    const now = new Date().toISOString();
    const position = await currentPosition(tx, before.id);
    // The open register interval ends at archival. The last operational state remains on the record.
    await closePosition(tx, position, now);
    const after = await tx.get(`UPDATE assets SET archived_at = ?, updated_at = ?, revision = revision + 1
      WHERE id = ? RETURNING ${assetColumns()}`, now, now, before.id);
    const replacement = await tx.get(`SELECT successor_id, proposed_tag FROM asset_replacements
      WHERE site_id = ? AND predecessor_id = ? AND proposed_at IS NOT NULL`, before.site_id, before.id);
    if (replacement) {
      const successor = await tx.get(`SELECT ${assetColumns()} FROM assets WHERE site_id = ? AND id = ?`,
        before.site_id, replacement.successor_id);
      if (successor && !successor.archived_at) {
        // Apply the tag captured in the proposal, not the predecessor's current tag: a later edit must
        // not silently transfer a value nobody approved.
        const proposedTag = replacement.proposed_tag;
        if (proposedTag != null && successor.tag !== proposedTag) {
          const transferred = await writeWithTag(tx, () => tx.get(`UPDATE assets SET tag = ?, updated_at = ?, revision = revision + 1
            WHERE id = ? RETURNING ${assetColumns()}`, proposedTag, now, successor.id));
          await appendAuditEvent(tx, { entityType: 'asset', action: 'update', before: successor, after: transferred,
            actor: user.id, at: now });
        }
        await tx.run(`UPDATE asset_replacements SET proposed_tag = NULL, proposed_at = NULL
          WHERE site_id = ? AND predecessor_id = ?`, before.site_id, before.id);
      }
    }
    await appendAuditEvent(tx, { entityType: 'asset', action: 'archive', before: { ...before, place_id: position?.place_id ?? null },
      after: { ...after, place_id: null }, actor: user.id, at: now, note: reason });
    return after;
  });
  return body;
}

export async function moveAsset(db, id, input, user, key) {
  validateInput(input, [...positionFields, 'revision']);
  const { body } = await writeAsset(db, id, input, user, { action: '/move', key, status: 201 }, async (tx, asset) => {
    if (!canHavePosition(asset.status)) fail(409, 'ASSET_STATUS_POSITION', 'This asset status cannot have a current position.');
    const before = await currentPosition(tx, asset.id);
    const now = new Date().toISOString();
    const after = await setPosition(tx, asset, before, input, user, now);
    const { revision } = await tx.get('UPDATE assets SET updated_at = ?, revision = revision + 1 WHERE id = ? RETURNING revision', now, asset.id);
    await appendAuditEvent(tx, { entityType: 'asset', action: 'move',
      before: { ...asset, place_id: before?.place_id ?? null, valid_from: before?.valid_from ?? null },
      after: { ...asset, revision, place_id: after.place_id, valid_from: after.valid_from },
      actor: user.id, at: now, note: after.reason });
    return { ...after, revision };
  });
  return body;
}
