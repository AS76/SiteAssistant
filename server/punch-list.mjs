// Punch list register: localised operational leftovers on one place or asset.
//
// A blocking item in any non-terminal state (open, in_progress, resolved,
// verified) blocks release decisions and execution use on the exact same area
// reference; closed and rejected are terminal in this slice. Verification is
// independent from the resolver, history is append-only and every mutation
// writes its audit row in the same transaction. The lock is the site row
// no-op update shared with handover releases, without a write-role check.

import { randomUUID } from 'node:crypto';
import { appendAuditEvent } from './audit.mjs';
import { requireModule } from './module-access.mjs';
import { effectivePermissions, RepositoryError, requireRole } from './repository.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const PUNCH_SEVERITIES = ['blocking', 'major', 'minor'];
export const PUNCH_STATUSES = ['open', 'in_progress', 'resolved', 'verified', 'closed', 'rejected'];
export const PUNCH_NON_TERMINAL_STATUSES = ['open', 'in_progress', 'resolved', 'verified'];
export const PUNCH_EVENTS = ['created', 'started', 'resolved', 'verified', 'closed', 'rejected', 'verification_failed'];
const TRANSITION_EVENTS = PUNCH_EVENTS.filter(event => event !== 'created');
const WRITE_ROLES = ['owner', 'editor', 'site_manager'];
const LEGACY_VERIFY_ROLES = ['owner', 'editor'];
const MAX_TITLE = 300;
const MAX_DESCRIPTION = 20000;
const MAX_NOTE = 5000;
const MIN_REASON = 3;
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const fail = (status, message, code) => { throw new RepositoryError(status, message, code); };
const unauthenticated = () => new RepositoryError(401, 'Authentication required.', 'UNAUTHENTICATED');
const notFound = () => new RepositoryError(404, 'Punch item not found.', 'PUNCH_ITEM_NOT_FOUND');
const conflict = () => new RepositoryError(409, 'The punch item was changed concurrently.', 'PUNCH_ITEM_CONFLICT');
const invalidTransition = message => new RepositoryError(409, message, 'PUNCH_ITEM_TRANSITION');

function validId(value, field) {
  if (typeof value !== 'string' || !uuid.test(value)) fail(400, `Invalid ${field}.`, 'VALIDATION_ERROR');
  return value.toLowerCase();
}

function inputObject(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    fail(400, 'Expected a JSON object.', 'VALIDATION_ERROR');
  }
  return input;
}

function textValue(value, field, max) {
  if (typeof value !== 'string') fail(400, `${field} is required.`, 'VALIDATION_ERROR');
  const text = value.trim();
  if (!text) fail(400, `${field} is required.`, 'VALIDATION_ERROR');
  if (text.length > max) fail(400, `${field} is too long.`, 'VALIDATION_ERROR');
  if (!text.isWellFormed()) fail(400, `Invalid ${field}.`, 'VALIDATION_ERROR');
  return text;
}

function optionalText(value, field = 'note', max = MAX_NOTE) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') fail(400, `Invalid ${field}.`, 'VALIDATION_ERROR');
  const text = value.trim();
  if (!text) return null;
  if (text.length > max) fail(400, `${field} is too long.`, 'VALIDATION_ERROR');
  if (!text.isWellFormed()) fail(400, `Invalid ${field}.`, 'VALIDATION_ERROR');
  return text;
}

function enumValue(value, field, allowed) {
  const result = typeof value === 'string' ? value.trim().toLowerCase() : value;
  if (!allowed.includes(result)) fail(400, `${field} must be one of ${allowed.join(', ')}.`, 'VALIDATION_ERROR');
  return result;
}

function versionValue(value) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    fail(400, 'version must be a positive integer.', 'VALIDATION_ERROR');
  }
  return value;
}

function limitValue(value) {
  if (value === undefined || value === null || value === '') return DEFAULT_LIMIT;
  const limit = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    fail(400, `limit must be an integer between 1 and ${MAX_LIMIT}.`, 'VALIDATION_ERROR');
  }
  return limit;
}

function instantValue(value, field) {
  if (typeof value !== 'string' || !ISO_INSTANT.test(value) || value.startsWith('0000') ||
      !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) {
    fail(400, `${field} must be a UTC timestamp in ISO format with milliseconds.`, 'VALIDATION_ERROR');
  }
  return value;
}

function iso(value) {
  if (value == null) return null;
  return value instanceof Date ? value.toISOString() : value;
}

function has(input, key) {
  return Object.hasOwn(input, key);
}

async function findFor(db, id, userId) {
  return db.get(`SELECT p.* FROM punch_items p
    JOIN accessible_site_members m ON m.site_id = p.site_id AND m.user_id = ?
    WHERE p.id = ?`, userId, id);
}

// The shared site row lock: release decisions and execution gates use the same
// no-op update. Authorization is checked separately, so a role holding verify
// without a write role is not excluded here.
export async function lockPunchSite(tx, siteId) {
  await tx.run('UPDATE sites SET id = id WHERE id = ?', siteId);
}

async function placeReference(tx, siteId, value) {
  const id = validId(value, 'place_id');
  if (!await tx.get('SELECT id FROM places WHERE id = ? AND site_id = ? AND archived_at IS NULL', id, siteId)) {
    fail(404, 'Place not found.', 'PUNCH_ITEM_PLACE_NOT_FOUND');
  }
  return id;
}

async function assetReference(tx, siteId, value) {
  const id = validId(value, 'asset_id');
  if (!await tx.get('SELECT id FROM assets WHERE id = ? AND site_id = ? AND archived_at IS NULL', id, siteId)) {
    fail(404, 'Asset not found.', 'PUNCH_ITEM_ASSET_NOT_FOUND');
  }
  return id;
}

async function teamReference(tx, siteId, value) {
  const id = validId(value, 'responsible_team_id');
  if (!await tx.get(`SELECT id FROM registry_teams
    WHERE id = ? AND site_id = ? AND archived_at IS NULL`, id, siteId)) {
    fail(404, 'Responsible team not found.', 'PUNCH_ITEM_TEAM_NOT_FOUND');
  }
  return id;
}

async function companyReference(tx, siteId, value) {
  const id = validId(value, 'responsible_company_id');
  if (!await tx.get(`SELECT id FROM registry_companies
    WHERE id = ? AND site_id = ? AND archived_at IS NULL`, id, siteId)) {
    fail(404, 'Responsible company not found.', 'PUNCH_ITEM_COMPANY_NOT_FOUND');
  }
  return id;
}

async function verificationCapability(db, siteId, user) {
  const member = await db.get('SELECT role FROM accessible_site_members WHERE site_id = ? AND user_id = ?',
    siteId, user.id);
  if (!member) throw notFound();
  if (LEGACY_VERIFY_ROLES.includes(member.role)) return true;
  return (await effectivePermissions(db, siteId, user)).includes('verify');
}

async function requireVerification(db, siteId, user) {
  if (!await verificationCapability(db, siteId, user)) {
    fail(403, 'Verification permission is required.', 'FORBIDDEN');
  }
}

function publicHead(row) {
  return {
    id: row.id,
    siteId: row.site_id,
    placeId: row.place_id,
    assetId: row.asset_id,
    areaKey: row.place_id ? `place:${String(row.place_id).toLowerCase()}`
      : `asset:${String(row.asset_id).toLowerCase()}`,
    title: row.title,
    description: row.description,
    severity: row.severity,
    responsibleTeamId: row.responsible_team_id,
    responsibleCompanyId: row.responsible_company_id,
    requestedAt: iso(row.requested_at),
    status: row.status,
    version: Number(row.version),
    resolutionNote: row.resolution_note,
    resolvedBy: row.resolved_by,
    resolvedAt: iso(row.resolved_at),
    verifiedBy: row.verified_by,
    verifiedAt: iso(row.verified_at),
    closedBy: row.closed_by,
    closedAt: iso(row.closed_at),
    rejectedBy: row.rejected_by,
    rejectedAt: iso(row.rejected_at),
    rejectionNote: row.rejection_note,
    createdBy: row.created_by,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function publicEvent(row) {
  return {
    id: row.id,
    itemId: row.item_id,
    event: row.event,
    actorId: row.actor_id,
    at: iso(row.at),
    note: row.note,
    version: Number(row.version),
  };
}

async function readEvents(db, itemId) {
  return (await db.all(`SELECT id, item_id, event, actor_id, at, note, version
    FROM punch_item_events WHERE item_id = ? ORDER BY version, id`, itemId)).map(publicEvent);
}

async function readItem(db, row) {
  const events = await readEvents(db, row.id);
  return { ...publicHead(row), events };
}

export async function createPunchItem(db, input = {}, user) {
  if (!user?.id) throw unauthenticated();
  const payload = inputObject(input);
  const siteId = validId(payload.site_id, 'site_id');
  const title = textValue(payload.title, 'title', MAX_TITLE);
  const description = textValue(payload.description, 'description', MAX_DESCRIPTION);
  const severity = enumValue(payload.severity, 'severity', PUNCH_SEVERITIES);
  const placeProvided = payload.place_id !== undefined && payload.place_id !== null;
  const assetProvided = payload.asset_id !== undefined && payload.asset_id !== null;
  if (placeProvided === assetProvided) {
    fail(400, 'Exactly one of place_id or asset_id is required.', 'VALIDATION_ERROR');
  }
  const teamProvided = payload.responsible_team_id !== undefined && payload.responsible_team_id !== null;
  const companyProvided = payload.responsible_company_id !== undefined && payload.responsible_company_id !== null;
  if (teamProvided === companyProvided) {
    fail(400, 'Exactly one of responsible_team_id or responsible_company_id is required.', 'VALIDATION_ERROR');
  }
  const requestedAt = payload.requested_at === undefined || payload.requested_at === null
    ? null : instantValue(payload.requested_at, 'requested_at');

  return await db.transaction(async tx => {
    await requireRole(tx, siteId, user, WRITE_ROLES);
    await requireModule(tx, siteId, user, 'quality');
    await lockPunchSite(tx, siteId);
    // Recheck after the shared site lock so a concurrent role downgrade or
    // module revocation cannot slip a write through the first check.
    await requireRole(tx, siteId, user, WRITE_ROLES);
    await requireModule(tx, siteId, user, 'quality');
    const placeId = placeProvided ? await placeReference(tx, siteId, payload.place_id) : null;
    const assetId = assetProvided ? await assetReference(tx, siteId, payload.asset_id) : null;
    const teamId = teamProvided ? await teamReference(tx, siteId, payload.responsible_team_id) : null;
    const companyId = companyProvided ? await companyReference(tx, siteId, payload.responsible_company_id) : null;
    const id = randomUUID(), at = new Date().toISOString();
    await tx.run(`INSERT INTO punch_items
      (id, site_id, place_id, asset_id, title, description, severity,
       responsible_team_id, responsible_company_id, requested_at, status, version,
       resolution_note, resolved_by, resolved_at, verified_by, verified_at,
       closed_by, closed_at, rejected_by, rejected_at, rejection_note,
       created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', 1,
        NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, ?, ?, ?)`,
    id, siteId, placeId, assetId, title, description, severity, teamId, companyId,
    requestedAt ?? at, user.id, at, at);
    await tx.run(`INSERT INTO punch_item_events
      (id, item_id, site_id, event, actor_id, at, note, version)
      VALUES (?, ?, ?, 'created', ?, ?, NULL, 1)`, randomUUID(), id, siteId, user.id, at);
    const after = await tx.get('SELECT * FROM punch_items WHERE id = ?', id);
    await appendAuditEvent(tx, {
      entityType: 'punch_item', action: 'create', after, actor: user.id, at, note: 'Created punch item',
    });
    return readItem(tx, after);
  });
}

export async function listPunchItems(db, siteId, user, {
  status, severity, placeId, assetId, responsibleTeamId, responsibleCompanyId, limit,
} = {}) {
  if (!user?.id) throw unauthenticated();
  const site = validId(siteId, 'site_id');
  await requireModule(db, site, user, 'quality');
  const clauses = ['site_id = ?'], values = [site];
  if (status !== undefined && status !== null && status !== '') {
    clauses.push('status = ?'); values.push(enumValue(status, 'status', PUNCH_STATUSES));
  }
  if (severity !== undefined && severity !== null && severity !== '') {
    clauses.push('severity = ?'); values.push(enumValue(severity, 'severity', PUNCH_SEVERITIES));
  }
  if (placeId !== undefined && placeId !== null && placeId !== '') {
    clauses.push('place_id = ?'); values.push(validId(placeId, 'place_id'));
  }
  if (assetId !== undefined && assetId !== null && assetId !== '') {
    clauses.push('asset_id = ?'); values.push(validId(assetId, 'asset_id'));
  }
  if (responsibleTeamId !== undefined && responsibleTeamId !== null && responsibleTeamId !== '') {
    clauses.push('responsible_team_id = ?'); values.push(validId(responsibleTeamId, 'responsible_team_id'));
  }
  if (responsibleCompanyId !== undefined && responsibleCompanyId !== null && responsibleCompanyId !== '') {
    clauses.push('responsible_company_id = ?'); values.push(validId(responsibleCompanyId, 'responsible_company_id'));
  }
  const rows = await db.all(`SELECT * FROM punch_items WHERE ${clauses.join(' AND ')}
    ORDER BY created_at DESC, id DESC LIMIT ?`, ...values, limitValue(limit));
  return rows.map(publicHead);
}

export async function getPunchItem(db, id, user) {
  if (!user?.id) throw unauthenticated();
  const itemId = validId(id, 'punch item id');
  const row = await findFor(db, itemId, user.id);
  if (!row) throw notFound();
  await requireModule(db, row.site_id, user, 'quality');
  return readItem(db, row);
}

export async function listPunchItemEvents(db, id, user) {
  if (!user?.id) throw unauthenticated();
  const itemId = validId(id, 'punch item id');
  const row = await findFor(db, itemId, user.id);
  if (!row) throw notFound();
  await requireModule(db, row.site_id, user, 'quality');
  return readEvents(db, itemId);
}

export async function updatePunchItem(db, id, input = {}, user) {
  if (!user?.id) throw unauthenticated();
  const itemId = validId(id, 'punch item id');
  const payload = inputObject(input);
  const version = versionValue(payload.version);
  if (has(payload, 'place_id') || has(payload, 'asset_id')) {
    fail(409, 'The area of a punch item is immutable.', 'PUNCH_ITEM_AREA_IMMUTABLE');
  }
  for (const field of ['site_id', 'status', 'requested_at']) {
    if (has(payload, field)) fail(400, `${field} is immutable.`, 'VALIDATION_ERROR');
  }
  const title = has(payload, 'title') ? textValue(payload.title, 'title', MAX_TITLE) : undefined;
  const description = has(payload, 'description')
    ? textValue(payload.description, 'description', MAX_DESCRIPTION) : undefined;
  const severity = has(payload, 'severity')
    ? enumValue(payload.severity, 'severity', PUNCH_SEVERITIES) : undefined;
  const teamProvided = has(payload, 'responsible_team_id');
  const companyProvided = has(payload, 'responsible_company_id');
  if ([title, description, severity].every(value => value === undefined) && !teamProvided && !companyProvided) {
    fail(400, 'No punch item field was supplied.', 'VALIDATION_ERROR');
  }

  try {
    return await db.transaction(async tx => {
      const initial = await findFor(tx, itemId, user.id);
      if (!initial) throw notFound();
      await requireRole(tx, initial.site_id, user, WRITE_ROLES);
      await requireModule(tx, initial.site_id, user, 'quality');
      await lockPunchSite(tx, initial.site_id);
      const row = await findFor(tx, itemId, user.id);
      if (!row) throw notFound();
      await requireRole(tx, row.site_id, user, WRITE_ROLES);
      await requireModule(tx, row.site_id, user, 'quality');
      if (Number(row.version) !== version) throw conflict();
      if (row.status !== 'open') {
        fail(409, 'Only an open punch item can be edited.', 'PUNCH_ITEM_LOCKED');
      }
      const nextTeam = teamProvided
        ? (payload.responsible_team_id === null || payload.responsible_team_id === undefined
          ? null : await teamReference(tx, row.site_id, payload.responsible_team_id))
        : row.responsible_team_id;
      const nextCompany = companyProvided
        ? (payload.responsible_company_id === null || payload.responsible_company_id === undefined
          ? null : await companyReference(tx, row.site_id, payload.responsible_company_id))
        : row.responsible_company_id;
      if ((nextTeam !== null) === (nextCompany !== null)) {
        fail(400, 'Exactly one of responsible_team_id or responsible_company_id is required.', 'VALIDATION_ERROR');
      }
      if (severity !== undefined && row.severity === 'blocking' && severity !== 'blocking') {
        await requireVerification(tx, row.site_id, user);
      }
      const at = new Date().toISOString();
      const updated = await tx.run(`UPDATE punch_items
        SET title = ?, description = ?, severity = ?, responsible_team_id = ?, responsible_company_id = ?,
          version = version + 1, updated_at = ?
        WHERE id = ? AND site_id = ? AND version = ?`,
      title ?? row.title, description ?? row.description, severity ?? row.severity,
      nextTeam, nextCompany, at, itemId, row.site_id, version);
      if (Number(updated?.rowCount ?? 0) === 0) throw conflict();
      const after = await tx.get('SELECT * FROM punch_items WHERE id = ? AND site_id = ?', itemId, row.site_id);
      await appendAuditEvent(tx, {
        entityType: 'punch_item', action: 'update', before: row, after, actor: user.id, at,
        note: 'Updated punch item',
      });
      return readItem(tx, after);
    });
  } catch (error) {
    if (db.isUniqueViolation(error)) throw conflict();
    throw error;
  }
}

export async function recordPunchItemEvent(db, id, input = {}, user) {
  if (!user?.id) throw unauthenticated();
  const itemId = validId(id, 'punch item id');
  const payload = inputObject(input);
  const event = enumValue(payload.event, 'event', PUNCH_EVENTS);
  if (event === 'created') {
    throw invalidTransition('A punch item is created only through creation.');
  }
  if (!TRANSITION_EVENTS.includes(event)) throw invalidTransition('Unsupported punch item event.');
  const version = versionValue(payload.version);
  let note = null;
  let resolutionNote = null;
  if (event === 'resolved') {
    resolutionNote = textValue(payload.resolution_note ?? payload.note, 'resolution_note', MAX_NOTE);
    note = resolutionNote;
  } else if (event === 'rejected') {
    note = textValue(payload.note ?? payload.rejection_note, 'note', MAX_NOTE);
    if (note.length < MIN_REASON) {
      fail(400, `A reason of at least ${MIN_REASON} characters is required.`, 'VALIDATION_ERROR');
    }
  } else if (event === 'verification_failed') {
    note = textValue(payload.note, 'note', MAX_NOTE);
    if (note.length < MIN_REASON) {
      fail(400, `A reason of at least ${MIN_REASON} characters is required.`, 'VALIDATION_ERROR');
    }
  } else {
    note = optionalText(payload.note, 'note', MAX_NOTE);
  }

  try {
    return await db.transaction(async tx => {
      const initial = await findFor(tx, itemId, user.id);
      if (!initial) throw notFound();
      await requireModule(tx, initial.site_id, user, 'quality');
      await lockPunchSite(tx, initial.site_id);
      const row = await findFor(tx, itemId, user.id);
      if (!row) throw notFound();
      await requireModule(tx, row.site_id, user, 'quality');
      if (Number(row.version) !== version) throw conflict();

      let status = row.status;
      let resolvedNote = row.resolution_note, resolvedBy = row.resolved_by, resolvedAt = row.resolved_at;
      let verifiedBy = row.verified_by, verifiedAt = row.verified_at;
      let closedBy = row.closed_by, closedAt = row.closed_at;
      let rejectedBy = row.rejected_by, rejectedAt = row.rejected_at, rejectionNote = row.rejection_note;
      const at = new Date().toISOString();

      if (event === 'started') {
        await requireRole(tx, row.site_id, user, WRITE_ROLES);
        if (row.status !== 'open') throw invalidTransition(`A ${row.status} punch item cannot start.`);
        status = 'in_progress';
      } else if (event === 'resolved') {
        await requireRole(tx, row.site_id, user, WRITE_ROLES);
        if (!['open', 'in_progress'].includes(row.status)) {
          throw invalidTransition(`A ${row.status} punch item cannot be resolved.`);
        }
        status = 'resolved';
        resolvedNote = resolutionNote; resolvedBy = user.id; resolvedAt = at;
      } else if (event === 'verified') {
        await requireVerification(tx, row.site_id, user);
        if (row.status !== 'resolved') {
          throw invalidTransition(`A ${row.status} punch item cannot be verified.`);
        }
        if (row.resolved_by === user.id) {
          fail(409, 'The resolver of a punch item cannot verify, close, reject or fail verification.',
            'PUNCH_ITEM_RESOLVER_EXCLUDED');
        }
        status = 'verified'; verifiedBy = user.id; verifiedAt = at;
      } else if (event === 'closed') {
        await requireVerification(tx, row.site_id, user);
        if (row.status !== 'verified') {
          throw invalidTransition(`A ${row.status} punch item cannot be closed without verification.`);
        }
        if (row.resolved_by === user.id) {
          fail(409, 'The resolver of a punch item cannot verify, close, reject or fail verification.',
            'PUNCH_ITEM_RESOLVER_EXCLUDED');
        }
        status = 'closed'; closedBy = user.id; closedAt = at;
      } else if (event === 'rejected') {
        await requireVerification(tx, row.site_id, user);
        if (!['open', 'in_progress'].includes(row.status)) {
          throw invalidTransition(`A ${row.status} punch item cannot be rejected.`);
        }
        if (row.resolved_by === user.id) {
          fail(409, 'The resolver of a punch item cannot verify, close, reject or fail verification.',
            'PUNCH_ITEM_RESOLVER_EXCLUDED');
        }
        status = 'rejected'; rejectedBy = user.id; rejectedAt = at; rejectionNote = note;
      } else if (event === 'verification_failed') {
        await requireVerification(tx, row.site_id, user);
        if (row.status !== 'resolved') {
          throw invalidTransition(`A ${row.status} punch item has no verification to fail.`);
        }
        if (row.resolved_by === user.id) {
          fail(409, 'The resolver of a punch item cannot verify, close, reject or fail verification.',
            'PUNCH_ITEM_RESOLVER_EXCLUDED');
        }
        status = 'in_progress';
        resolvedNote = null; resolvedBy = null; resolvedAt = null;
        verifiedBy = null; verifiedAt = null;
      }

      const updated = await tx.run(`UPDATE punch_items
        SET status = ?, resolution_note = ?, resolved_by = ?, resolved_at = ?,
          verified_by = ?, verified_at = ?, closed_by = ?, closed_at = ?,
          rejected_by = ?, rejected_at = ?, rejection_note = ?,
          version = version + 1, updated_at = ?
        WHERE id = ? AND site_id = ? AND version = ?`,
      status, resolvedNote, resolvedBy, resolvedAt, verifiedBy, verifiedAt,
      closedBy, closedAt, rejectedBy, rejectedAt, rejectionNote,
      at, itemId, row.site_id, version);
      if (Number(updated?.rowCount ?? 0) === 0) throw conflict();
      const nextVersion = version + 1;
      await tx.run(`INSERT INTO punch_item_events
        (id, item_id, site_id, event, actor_id, at, note, version)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      randomUUID(), itemId, row.site_id, event, user.id, at, note, nextVersion);
      const after = await tx.get('SELECT * FROM punch_items WHERE id = ? AND site_id = ?', itemId, row.site_id);
      await appendAuditEvent(tx, {
        entityType: 'punch_item', action: 'update', before: row, after, actor: user.id, at,
        note: `${event} punch item`,
      });
      return readItem(tx, after);
    });
  } catch (error) {
    if (db.isUniqueViolation(error)) throw conflict();
    throw error;
  }
}

// --- Counts and blocking predicate -----------------------------------------

function emptyAreaCounts() {
  return { open: 0, blocking_open: 0, by_severity: { blocking: 0, major: 0, minor: 0 } };
}

export async function readPunchAreaCounts(db, siteId) {
  const rows = await db.all(`SELECT place_id, asset_id, severity, COUNT(*) AS total
    FROM punch_items
    WHERE site_id = ? AND status NOT IN ('closed', 'rejected')
    GROUP BY place_id, asset_id, severity`, siteId);
  const byArea = new Map();
  for (const row of rows) {
    const key = row.place_id ? `place:${String(row.place_id).toLowerCase()}`
      : `asset:${String(row.asset_id).toLowerCase()}`;
    const counts = byArea.get(key) ?? emptyAreaCounts();
    const total = Number(row.total);
    counts.open += total;
    counts.by_severity[row.severity] += total;
    if (row.severity === 'blocking') counts.blocking_open += total;
    byArea.set(key, counts);
  }
  return byArea;
}

export function punchAreaCounts(map, kind, id) {
  if (kind !== 'place' && kind !== 'asset') return emptyAreaCounts();
  const found = map.get(`${kind}:${String(id).toLowerCase()}`);
  return found ? {
    open: found.open,
    blocking_open: found.blocking_open,
    by_severity: { ...found.by_severity },
  } : emptyAreaCounts();
}

export async function blockingPunchItemForArea(db, siteId, kind, id) {
  if (kind !== 'place' && kind !== 'asset') return null;
  const column = kind === 'place' ? 'place_id' : 'asset_id';
  return await db.get(`SELECT id FROM punch_items
    WHERE site_id = ? AND ${column} = ? AND severity = 'blocking'
      AND status NOT IN ('closed', 'rejected')
    ORDER BY created_at, id LIMIT 1`, siteId, String(id).toLowerCase()) ?? null;
}

export async function assertPunchAreaUnblocked(db, siteId, kind, id) {
  if (await blockingPunchItemForArea(db, siteId, kind, id)) {
    fail(409, 'A blocking punch item is open for this area.', 'PUNCH_ITEM_BLOCKING');
  }
}

export async function assertNoBlockingPunchItems(db, siteId, areas) {
  for (const area of areas) await assertPunchAreaUnblocked(db, siteId, area.kind, area.id);
}

export async function punchCountsByArea(db, { siteId } = {}, user) {
  if (!user?.id) throw unauthenticated();
  const site = validId(siteId, 'siteId');
  await requireModule(db, site, user, 'quality');
  const map = await readPunchAreaCounts(db, site);
  return {
    site_id: site,
    computed_at: new Date().toISOString(),
    areas: Object.fromEntries(map),
  };
}

export async function punchExceptionCounts(db, { siteId } = {}, user) {
  if (!user?.id) throw unauthenticated();
  const site = validId(siteId, 'siteId');
  await requireModule(db, site, user, 'quality');
  const rows = await db.all(`SELECT status, severity, COUNT(*) AS total FROM punch_items
    WHERE site_id = ? GROUP BY status, severity`, site);
  const byStatus = Object.fromEntries(PUNCH_STATUSES.map(status => [status, 0]));
  const bySeverity = Object.fromEntries(PUNCH_SEVERITIES.map(severity => [severity, 0]));
  let total = 0, open = 0, terminal = 0, blockingOpen = 0;
  for (const row of rows) {
    const count = Number(row.total);
    total += count;
    byStatus[row.status] += count;
    if (PUNCH_NON_TERMINAL_STATUSES.includes(row.status)) {
      open += count;
      bySeverity[row.severity] += count;
      if (row.severity === 'blocking') blockingOpen += count;
    } else {
      terminal += count;
    }
  }
  const areaMap = await readPunchAreaCounts(db, site);
  return {
    site_id: site,
    computed_at: new Date().toISOString(),
    total,
    open,
    terminal,
    blocking_open: blockingOpen,
    by_severity: bySeverity,
    by_status: byStatus,
    areas: Object.fromEntries(areaMap),
  };
}
