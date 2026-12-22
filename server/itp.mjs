// Inspection and test plan register: hold and witness points.
//
// Verification and release are separate acts. Only a released hold stops
// blocking Site Progress declarations; a verified or rejected hold still
// blocks. Witness points share the evidence model but never enter that gate.
// Event history is append-only and every mutation has its ITP audit row in the
// same transaction. The linked progress row is the shared lock with
// declareProgress, preventing a declaration from racing a new hold or release.

import { randomUUID } from 'node:crypto';
import { appendAuditEvent } from './audit.mjs';
import { requireModule } from './module-access.mjs';
import { effectivePermissions, RepositoryError, requireRole } from './repository.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TYPES = ['hold', 'witness'];
const STATUSES = ['planned', 'ready', 'verified', 'released', 'rejected'];
const EVENTS = ['ready', 'notified', 'verified', 'released', 'rejected', 'waived'];
const WRITE_ROLES = ['owner', 'editor', 'site_manager'];
const LEGACY_VERIFY_ROLES = ['owner', 'editor'];
const MAX_CODE = 120;
const MAX_TITLE = 300;
const MAX_CRITERIA = 20000;
const MAX_NOTE = 5000;
const MIN_REASON = 3;
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;

const fail = (status, message, code) => { throw new RepositoryError(status, message, code); };
const unauthenticated = () => new RepositoryError(401, 'Authentication required.', 'UNAUTHENTICATED');
const notFound = () => new RepositoryError(404, 'ITP point not found.', 'ITP_POINT_NOT_FOUND');
const conflict = () => new RepositoryError(409, 'The ITP point was changed concurrently.', 'ITP_POINT_CONFLICT');
const invalidTransition = message => new RepositoryError(409, message, 'ITP_POINT_TRANSITION');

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

function iso(value) {
  if (value == null) return null;
  return value instanceof Date ? value.toISOString() : value;
}

async function findFor(db, id, userId) {
  return db.get(`SELECT p.* FROM itp_points p
    JOIN accessible_site_members m ON m.site_id = p.site_id AND m.user_id = ?
    WHERE p.id = ?`, userId, id);
}

// Both this register and declareProgress use this no-op row update. It is a
// portable row lock in PostgreSQL and a write-serialization point in SQLite.
export async function lockItpProgressItem(tx, itemId, siteId) {
  const locked = await tx.run('UPDATE site_progress_items SET id = id WHERE id = ? AND site_id = ?', itemId, siteId);
  if (Number(locked?.rowCount ?? 0) === 0) {
    fail(404, 'Site progress item not found.', 'SITE_PROGRESS_ITEM_NOT_FOUND');
  }
}

// Called only after lockItpProgressItem in the declaration transaction.
export async function assertItpProgressReleased(tx, itemId, siteId) {
  const blocking = await tx.get(`SELECT id FROM itp_points
    WHERE site_id = ? AND site_progress_item_id = ? AND type = 'hold' AND status <> 'released'
    LIMIT 1`, siteId, itemId);
  if (blocking) {
    fail(409, 'An ITP hold point blocks progress until it is released.', 'ITP_HOLD_POINT_BLOCKING');
  }
}

async function progressItemReference(tx, siteId, value) {
  const id = validId(value, 'site_progress_item_id');
  if (!await tx.get('SELECT id FROM site_progress_items WHERE id = ? AND site_id = ?', id, siteId)) {
    fail(404, 'Site progress item not found.', 'ITP_POINT_PROGRESS_ITEM_NOT_FOUND');
  }
  await lockItpProgressItem(tx, id, siteId);
  return id;
}

async function placeReference(tx, siteId, value) {
  if (value === undefined || value === null) return null;
  const id = validId(value, 'place_id');
  if (!await tx.get('SELECT id FROM places WHERE id = ? AND site_id = ? AND archived_at IS NULL', id, siteId)) {
    fail(404, 'Place not found.', 'ITP_POINT_PLACE_NOT_FOUND');
  }
  return id;
}

async function revisionReference(tx, siteId, value) {
  if (value === undefined || value === null) return null;
  const id = validId(value, 'document_revision_id');
  if (!await tx.get('SELECT id FROM document_revisions WHERE id = ? AND site_id = ?', id, siteId)) {
    fail(404, 'Document revision not found.', 'ITP_POINT_REVISION_NOT_FOUND');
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

function requireDifferentCreator(row, user) {
  if (row.created_by === user.id) {
    fail(403, 'The creator of an ITP point cannot verify, reject or release it.', 'ITP_POINT_CREATOR_EXCLUDED');
  }
}

async function lockPointProgressItem(tx, row) {
  if (row.site_progress_item_id != null) await lockItpProgressItem(tx, row.site_progress_item_id, row.site_id);
}

function publicHead(row) {
  return {
    id: row.id,
    siteId: row.site_id,
    code: row.code,
    type: row.type,
    title: row.title,
    acceptanceCriteria: row.acceptance_criteria,
    placeId: row.place_id,
    siteProgressItemId: row.site_progress_item_id,
    documentRevisionId: row.document_revision_id,
    status: row.status,
    version: Number(row.version),
    createdBy: row.created_by,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    verifiedBy: row.verified_by,
    verifiedAt: iso(row.verified_at),
    releasedBy: row.released_by,
    releasedAt: iso(row.released_at),
    rejectedBy: row.rejected_by,
    rejectedAt: iso(row.rejected_at),
  };
}

function publicEvent(row) {
  return {
    id: row.id,
    pointId: row.point_id,
    event: row.event,
    actorId: row.actor_id,
    at: iso(row.at),
    note: row.note,
    version: Number(row.version),
  };
}

async function readEvents(db, pointId) {
  return (await db.all(`SELECT id, point_id, event, actor_id, at, note, version
    FROM itp_point_events WHERE point_id = ? ORDER BY version, id`, pointId)).map(publicEvent);
}

// Linked WIRs remain rows of their own register. This is only a read projection:
// no WIR state, inspection or attachment is copied into the ITP record.
async function readWirs(db, row) {
  const wirs = await db.all(`SELECT id, number, display_number, title, status, requested_at, inspected_at
    FROM quality_wirs WHERE site_id = ? AND itp_point_id = ?
    ORDER BY created_at DESC, id DESC`, row.site_id, row.id);
  return wirs.map(wir => ({
    id: wir.id,
    number: Number(wir.number),
    displayNumber: wir.display_number,
    title: wir.title,
    status: wir.status,
    requestedAt: iso(wir.requested_at),
    inspectedAt: iso(wir.inspected_at),
  }));
}

async function readPoint(db, row) {
  const [events, wirs] = await Promise.all([readEvents(db, row.id), readWirs(db, row)]);
  return { ...publicHead(row), events, wirs };
}

export async function createItpPoint(db, input = {}, user) {
  if (!user?.id) throw unauthenticated();
  const payload = inputObject(input);
  const siteId = validId(payload.site_id, 'site_id');
  const code = textValue(payload.code, 'code', MAX_CODE);
  const type = enumValue(payload.type, 'type', TYPES);
  const title = textValue(payload.title, 'title', MAX_TITLE);
  const acceptanceCriteria = textValue(payload.acceptance_criteria, 'acceptance_criteria', MAX_CRITERIA);
  if (type === 'hold' && (payload.site_progress_item_id === undefined || payload.site_progress_item_id === null)) {
    fail(400, 'site_progress_item_id is required for a hold point.', 'VALIDATION_ERROR');
  }

  try {
    return await db.transaction(async tx => {
      await requireRole(tx, siteId, user, WRITE_ROLES);
      await requireModule(tx, siteId, user, 'quality');
      const itemId = payload.site_progress_item_id === undefined || payload.site_progress_item_id === null
        ? null : await progressItemReference(tx, siteId, payload.site_progress_item_id);
      const placeId = await placeReference(tx, siteId, payload.place_id);
      const revisionId = await revisionReference(tx, siteId, payload.document_revision_id);
      const id = randomUUID(), at = new Date().toISOString();
      await tx.run(`INSERT INTO itp_points
        (id, site_id, code, type, title, acceptance_criteria, place_id, site_progress_item_id,
         document_revision_id, status, version, created_by, created_at, updated_at,
         verified_by, verified_at, released_by, released_at, rejected_by, rejected_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'planned', 1, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, NULL)`,
      id, siteId, code, type, title, acceptanceCriteria, placeId, itemId, revisionId, user.id, at, at);
      await tx.run(`INSERT INTO itp_point_events
        (id, point_id, site_id, event, actor_id, at, note, version)
        VALUES (?, ?, ?, 'created', ?, ?, NULL, 1)`, randomUUID(), id, siteId, user.id, at);
      const after = await tx.get('SELECT * FROM itp_points WHERE id = ?', id);
      await appendAuditEvent(tx, {
        entityType: 'itp_point', action: 'create', after, actor: user.id, at, note: `Created ${code}`,
      });
      return readPoint(tx, after);
    });
  } catch (error) {
    if (db.isUniqueViolation(error)) throw conflict();
    throw error;
  }
}

export async function listItpPoints(db, siteId, user, {
  status, type, siteProgressItemId, limit,
} = {}) {
  if (!user?.id) throw unauthenticated();
  const site = validId(siteId, 'site_id');
  await requireModule(db, site, user, 'quality');
  const clauses = ['site_id = ?'], values = [site];
  if (status !== undefined && status !== null && status !== '') {
    clauses.push('status = ?'); values.push(enumValue(status, 'status', STATUSES));
  }
  if (type !== undefined && type !== null && type !== '') {
    clauses.push('type = ?'); values.push(enumValue(type, 'type', TYPES));
  }
  if (siteProgressItemId !== undefined && siteProgressItemId !== null && siteProgressItemId !== '') {
    clauses.push('site_progress_item_id = ?'); values.push(validId(siteProgressItemId, 'site_progress_item_id'));
  }
  const rows = await db.all(`SELECT * FROM itp_points WHERE ${clauses.join(' AND ')}
    ORDER BY created_at DESC, id DESC LIMIT ?`, ...values, limitValue(limit));
  return rows.map(publicHead);
}

export async function getItpPoint(db, id, user) {
  if (!user?.id) throw unauthenticated();
  const pointId = validId(id, 'point id');
  const row = await findFor(db, pointId, user.id);
  if (!row) throw notFound();
  await requireModule(db, row.site_id, user, 'quality');
  return readPoint(db, row);
}

export async function listItpPointEvents(db, id, user) {
  if (!user?.id) throw unauthenticated();
  const pointId = validId(id, 'point id');
  const row = await findFor(db, pointId, user.id);
  if (!row) throw notFound();
  await requireModule(db, row.site_id, user, 'quality');
  return readEvents(db, pointId);
}

export async function updateItpPoint(db, id, input = {}, user) {
  if (!user?.id) throw unauthenticated();
  const pointId = validId(id, 'point id');
  const payload = inputObject(input);
  const version = versionValue(payload.version);
  if (Object.hasOwn(payload, 'site_progress_item_id')) {
    fail(409, 'The Site Progress association of an ITP point is immutable.', 'ITP_POINT_LINK_IMMUTABLE');
  }
  for (const field of ['site_id', 'type', 'status']) {
    if (Object.hasOwn(payload, field)) fail(400, `${field} is immutable.`, 'VALIDATION_ERROR');
  }
  const code = Object.hasOwn(payload, 'code') ? textValue(payload.code, 'code', MAX_CODE) : undefined;
  const title = Object.hasOwn(payload, 'title') ? textValue(payload.title, 'title', MAX_TITLE) : undefined;
  const criteria = Object.hasOwn(payload, 'acceptance_criteria')
    ? textValue(payload.acceptance_criteria, 'acceptance_criteria', MAX_CRITERIA) : undefined;
  const placeProvided = Object.hasOwn(payload, 'place_id');
  const revisionProvided = Object.hasOwn(payload, 'document_revision_id');
  if ([code, title, criteria].every(value => value === undefined) && !placeProvided && !revisionProvided) {
    fail(400, 'No ITP point field was supplied.', 'VALIDATION_ERROR');
  }

  try {
    return await db.transaction(async tx => {
      const row = await findFor(tx, pointId, user.id);
      if (!row) throw notFound();
      await requireRole(tx, row.site_id, user, WRITE_ROLES);
      await requireModule(tx, row.site_id, user, 'quality');
      await lockPointProgressItem(tx, row);
      if (Number(row.version) !== version) throw conflict();
      if (row.status !== 'planned') {
        fail(409, 'Only a planned ITP point can be edited.', 'ITP_POINT_LOCKED');
      }
      const placeId = placeProvided ? await placeReference(tx, row.site_id, payload.place_id) : row.place_id;
      const revisionId = revisionProvided
        ? await revisionReference(tx, row.site_id, payload.document_revision_id) : row.document_revision_id;
      const referenceChanged = (placeProvided && placeId !== row.place_id)
        || (revisionProvided && revisionId !== row.document_revision_id);
      if (referenceChanged) {
        // Serialize reference edits with WIR creation, which locks the site
        // before checking the point's place and revision.
        await tx.run('UPDATE sites SET id = id WHERE id = ?', row.site_id);
        const linkedWir = await tx.get(`SELECT id FROM quality_wirs
          WHERE site_id = ? AND itp_point_id = ? LIMIT 1`, row.site_id, pointId);
        if (linkedWir) {
          fail(409, 'An ITP point with linked WIRs cannot change its place or document revision.',
            'ITP_POINT_LINK_HAS_WIRS');
        }
      }
      const at = new Date().toISOString();
      const updated = await tx.run(`UPDATE itp_points
        SET code = ?, title = ?, acceptance_criteria = ?, place_id = ?, document_revision_id = ?,
          version = version + 1, updated_at = ?
        WHERE id = ? AND site_id = ? AND version = ?`,
      code ?? row.code, title ?? row.title, criteria ?? row.acceptance_criteria, placeId, revisionId,
      at, pointId, row.site_id, version);
      if (Number(updated?.rowCount ?? 0) === 0) throw conflict();
      const after = await tx.get('SELECT * FROM itp_points WHERE id = ? AND site_id = ?', pointId, row.site_id);
      await appendAuditEvent(tx, {
        entityType: 'itp_point', action: 'update', before: row, after, actor: user.id, at, note: `Updated ${row.code}`,
      });
      return readPoint(tx, after);
    });
  } catch (error) {
    if (db.isUniqueViolation(error)) throw conflict();
    throw error;
  }
}

export async function recordItpPointEvent(db, id, input = {}, user) {
  if (!user?.id) throw unauthenticated();
  const pointId = validId(id, 'point id');
  const payload = inputObject(input);
  const event = enumValue(payload.event, 'event', EVENTS);
  const version = versionValue(payload.version);
  const note = ['rejected', 'waived'].includes(event)
    ? textValue(payload.note, 'note', MAX_NOTE) : optionalText(payload.note);
  if (['rejected', 'waived'].includes(event) && note.length < MIN_REASON) {
    fail(400, `A reason of at least ${MIN_REASON} characters is required.`, 'VALIDATION_ERROR');
  }

  try {
    return await db.transaction(async tx => {
      const row = await findFor(tx, pointId, user.id);
      if (!row) throw notFound();
      await requireModule(tx, row.site_id, user, 'quality');
      await lockPointProgressItem(tx, row);
      if (Number(row.version) !== version) throw conflict();

      if (event === 'ready') {
        await requireRole(tx, row.site_id, user, WRITE_ROLES);
        if (row.status !== 'planned') throw invalidTransition(`A ${row.status} ITP point cannot become ready.`);
      } else if (event === 'notified') {
        await requireRole(tx, row.site_id, user, WRITE_ROLES);
        if (row.type !== 'witness') throw invalidTransition('Only a witness point can be notified.');
        if (row.status !== 'ready') throw invalidTransition(`A ${row.status} witness point cannot be notified.`);
      } else {
        await requireVerification(tx, row.site_id, user);
        requireDifferentCreator(row, user);
        if (event === 'verified' && row.status !== 'ready') {
          throw invalidTransition(`A ${row.status} ITP point cannot be verified.`);
        }
        if (event === 'rejected' && row.status !== 'ready') {
          throw invalidTransition(`A ${row.status} ITP point cannot be rejected.`);
        }
        if (event === 'released' && row.status !== 'verified') {
          throw invalidTransition(`A ${row.status} ITP point cannot be released.`);
        }
        if (event === 'waived') {
          if (row.type !== 'witness') throw invalidTransition('A hold point cannot be waived.');
          if (row.status !== 'ready') throw invalidTransition(`A ${row.status} witness point cannot be waived.`);
        }
      }

      if (event === 'released' && row.type === 'hold') {
        // Keep the established lock order: the progress item was locked above,
        // then the site row shared with WIR creation and inspection serializes
        // the release decision with the latest linked WIR state.
        await tx.run('UPDATE sites SET id = id WHERE id = ?', row.site_id);
        const latestWir = await tx.get(`SELECT status FROM quality_wirs
          WHERE site_id = ? AND itp_point_id = ?
          ORDER BY created_at DESC, id DESC LIMIT 1`, row.site_id, pointId);
        if (!latestWir || !['passed', 'closed'].includes(latestWir.status)) {
          fail(409, 'Releasing a hold requires its latest linked WIR to be passed or closed.',
            'ITP_HOLD_WIR_REQUIRED');
        }
      }

      const at = new Date().toISOString();
      const nextStatus = event === 'notified' ? row.status : event === 'waived' ? 'released' : event;
      const verified = event === 'verified' || row.status === 'verified' || row.verified_by !== null;
      const released = nextStatus === 'released';
      const rejected = nextStatus === 'rejected';
      const updated = await tx.run(`UPDATE itp_points
        SET status = ?, verified_by = ?, verified_at = ?, released_by = ?, released_at = ?,
          rejected_by = ?, rejected_at = ?, version = version + 1, updated_at = ?
        WHERE id = ? AND site_id = ? AND version = ?`,
      nextStatus,
      event === 'verified' ? user.id : verified ? row.verified_by : null,
      event === 'verified' ? at : verified ? row.verified_at : null,
      released ? user.id : null, released ? at : null,
      rejected ? user.id : null, rejected ? at : null,
      at, pointId, row.site_id, version);
      if (Number(updated?.rowCount ?? 0) === 0) throw conflict();
      const nextVersion = version + 1;
      await tx.run(`INSERT INTO itp_point_events
        (id, point_id, site_id, event, actor_id, at, note, version)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      randomUUID(), pointId, row.site_id, event, user.id, at, note, nextVersion);
      const after = await tx.get('SELECT * FROM itp_points WHERE id = ? AND site_id = ?', pointId, row.site_id);
      await appendAuditEvent(tx, {
        entityType: 'itp_point', action: 'update', before: row, after, actor: user.id, at,
        note: `${event} ${row.code}`,
      });
      return readPoint(tx, after);
    });
  } catch (error) {
    if (db.isUniqueViolation(error)) throw conflict();
    throw error;
  }
}
