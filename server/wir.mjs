// Quality and acceptance: the work inspection request register.
//
// A WIR asks for a piece of work to be inspected and records the outcome of
// that inspection. It is not a progress declaration and it is not contractual
// acceptance: the request names the place and, when the specification matters,
// the exact issued revision of the document that describes the work. The
// inspection is a separate act by another person holding the verification
// capability; the requester cannot inspect their own request.
//
// The database owns the per-site progressive number: one atomic counter
// statement per create, in the same transaction as the insert. Events are
// append-only, every write carries the version it read, and the file set is
// frozen from the inspection act onwards, because the inspected state is
// evidence.

import { randomUUID } from 'node:crypto';
import { appendAuditEvent } from './audit.mjs';
import { requireModule } from './module-access.mjs';
import {
  createAttachment, deleteAttachment, effectivePermissions, getAttachment, publicAttachment,
  RepositoryError, requireRole,
} from './repository.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUSES = ['requested', 'passed', 'failed', 'closed', 'cancelled'];
const OUTCOMES = ['passed', 'failed'];
// Every event the history admits. The creation writes the 'requested' event;
// the act endpoint admits the three later ones.
const EVENTS = ['requested', 'inspected', 'closed', 'cancelled'];
// Owner and editor request inspections in this slice; the demo role is
// deliberately absent because a demonstration membership is not a requester.
// A Site Manager is the S1 role assignment, which the module resolves through
// the same assignment-backed capability as the NCR register.
const REQUESTER_ROLES = ['owner', 'editor', 'site_manager'];
// Legacy memberships already hold the S1 'verify' capability; a Site Manager
// receives it through site_role_assignments/role_templates.
const LEGACY_VERIFY_ROLES = ['owner', 'editor'];
const VERIFY_CAPABILITY = 'verify';
const MAX_TITLE = 300;
const MAX_DESCRIPTION = 20000;
const MAX_REFERENCE = 300;
const MAX_ITP_POINT = 120;
const MAX_NOTE = 5000;
const MIN_FAILURE_REASON = 3;
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;

const fail = (status, message, code) => { throw new RepositoryError(status, message, code); };
const unauthenticated = () => new RepositoryError(401, 'Authentication required.', 'UNAUTHENTICATED');
const notFound = () => new RepositoryError(404, 'WIR not found.', 'QUALITY_WIR_NOT_FOUND');
const conflict = () => new RepositoryError(409, 'The WIR was changed concurrently.', 'QUALITY_WIR_CONFLICT');
const invalidTransition = message => new RepositoryError(409, message, 'QUALITY_WIR_TRANSITION');
const frozen = () => new RepositoryError(409, 'The evidence of this WIR is frozen.', 'QUALITY_WIR_EVIDENCE_FROZEN');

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

function optionalText(value, field, max) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') fail(400, `Invalid ${field}.`, 'VALIDATION_ERROR');
  const text = value.trim();
  if (!text) return null;
  if (text.length > max) fail(400, `${field} is too long.`, 'VALIDATION_ERROR');
  if (!text.isWellFormed()) fail(400, `Invalid ${field}.`, 'VALIDATION_ERROR');
  return text;
}

function enumValue(value, field, allowed, message) {
  const result = typeof value === 'string' ? value.trim().toLowerCase() : value;
  if (!allowed.includes(result)) fail(400, message ?? `${field} is invalid.`, 'VALIDATION_ERROR');
  return result;
}

function statusValue(value) {
  return enumValue(value, 'status', STATUSES, `status must be one of ${STATUSES.join(', ')}.`);
}

function outcomeValue(value) {
  return enumValue(value, 'outcome', OUTCOMES, 'outcome must be passed or failed.');
}

function eventValue(value) {
  return enumValue(value, 'event', EVENTS, `event must be one of ${EVENTS.join(', ')}.`);
}

function versionValue(value) {
  const version = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(version) || version < 1) {
    fail(400, 'version must be a positive integer.', 'VALIDATION_ERROR');
  }
  return version;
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
  return db.get(`SELECT w.* FROM quality_wirs w
    JOIN accessible_site_members m ON m.site_id = w.site_id AND m.user_id = ?
    WHERE w.id = ?`, userId, id);
}

async function lockSite(tx, siteId) {
  // The site row is the shared serialization point for numbering, version
  // changes and the attachment set.
  await tx.run('UPDATE sites SET id = id WHERE id = ?', siteId);
}

async function lockSiteOfWir(tx, id) {
  const row = await tx.get('SELECT site_id FROM quality_wirs WHERE id = ?', id);
  if (!row) throw notFound();
  await lockSite(tx, row.site_id);
  return row.site_id;
}

// The place is mandatory: a WIR without a place cannot be inspected.
async function requiredPlace(tx, siteId, value) {
  const id = validId(value, 'place_id');
  if (!await tx.get(`SELECT id FROM places
    WHERE site_id = ? AND id = ? AND archived_at IS NULL`, siteId, id)) {
    fail(404, 'Place not found.', 'QUALITY_WIR_PLACE_NOT_FOUND');
  }
  return id;
}

async function assetValue(tx, siteId, value) {
  if (value === undefined || value === null) return null;
  const id = validId(value, 'asset_id');
  if (!await tx.get(`SELECT id FROM assets
    WHERE site_id = ? AND id = ? AND archived_at IS NULL`, siteId, id)) {
    fail(404, 'Asset not found.', 'QUALITY_WIR_ASSET_NOT_FOUND');
  }
  return id;
}

// The revision must exist on this site and already be issued. A revision of
// another site is a 404 before its state is judged.
async function issuedRevision(tx, siteId, value) {
  if (value === undefined || value === null) return null;
  const id = validId(value, 'document_revision_id');
  const revision = await tx.get('SELECT id FROM document_revisions WHERE site_id = ? AND id = ?', siteId, id);
  if (!revision) fail(404, 'Document revision not found.', 'QUALITY_WIR_REVISION_NOT_FOUND');
  if (!await tx.get("SELECT 1 FROM document_revision_events WHERE revision_id = ? AND event = 'issued' LIMIT 1", id)) {
    fail(409, 'The document revision has not been issued.', 'QUALITY_WIR_REVISION_NOT_ISSUED');
  }
  return id;
}

// A previous WIR of another site is a 404, not a 403 that confirms it exists.
async function supersededWir(tx, siteId, value) {
  if (value === undefined || value === null) return null;
  const id = validId(value, 'supersedes_wir_id');
  if (!await tx.get('SELECT id FROM quality_wirs WHERE site_id = ? AND id = ?', siteId, id)) {
    fail(404, 'Superseded WIR not found.', 'QUALITY_WIR_SUPERSEDES_NOT_FOUND');
  }
  return id;
}

// A WIR may optionally provide evidence for any hold or witness point on the
// same site. References explicitly present on the point must match exactly;
// blank point references impose no constraint on the WIR.
async function linkedItpPoint(tx, siteId, value, placeId, revisionId) {
  if (value === undefined || value === null) return null;
  const id = validId(value, 'itp_point_id');
  const point = await tx.get(`SELECT id, place_id, document_revision_id FROM itp_points
    WHERE site_id = ? AND id = ?`, siteId, id);
  if (!point) fail(404, 'ITP point not found.', 'QUALITY_WIR_ITP_POINT_NOT_FOUND');
  if ((point.place_id !== null && point.place_id !== placeId)
    || (point.document_revision_id !== null && point.document_revision_id !== revisionId)) {
    fail(409, 'The WIR place or document revision does not match the ITP point.',
      'QUALITY_WIR_ITP_POINT_MISMATCH');
  }
  return id;
}

// The linked NCR is of the same site and still live: a cancelled nonconformance
// is not a record a failed inspection can be attached to.
async function linkedNcr(tx, siteId, value) {
  const id = validId(value, 'quality_ncr_id');
  const ncr = await tx.get('SELECT id, status FROM quality_ncrs WHERE site_id = ? AND id = ?', siteId, id);
  if (!ncr || ncr.status === 'cancelled') {
    fail(409, 'The linked NCR must be an existing, non-cancelled NCR of this site.',
      'QUALITY_WIR_NCR_INVALID');
  }
  return id;
}

// Same mechanism as the NCR register: legacy owner/editor hold the capability,
// a Site Manager receives it from the S1 role template.
async function verificationCapability(db, siteId, user) {
  const member = await db.get('SELECT role FROM accessible_site_members WHERE site_id = ? AND user_id = ?',
    siteId, user.id);
  if (!member) throw notFound();
  if (LEGACY_VERIFY_ROLES.includes(member.role)) return true;
  const permissions = await effectivePermissions(db, siteId, user);
  return permissions.includes(VERIFY_CAPABILITY);
}

async function requireVerification(db, siteId, user) {
  if (!await verificationCapability(db, siteId, user)) {
    fail(403, 'Verification permission is required.', 'FORBIDDEN');
  }
}

async function readEvents(db, id) {
  return db.all(`SELECT id, event, actor_id, at, note, version
    FROM quality_wir_events WHERE wir_id = ? ORDER BY at, id`, id);
}

async function readAttachments(db, id) {
  return db.all(`SELECT * FROM attachments
    WHERE entity_type = 'quality_wir' AND entity_id = ? ORDER BY created_at, id`, id);
}

function publicHead(row) {
  return {
    id: row.id,
    siteId: row.site_id,
    number: Number(row.number),
    displayNumber: row.display_number,
    externalReference: row.external_reference,
    title: row.title,
    description: row.description,
    placeId: row.place_id,
    assetId: row.asset_id,
    documentRevisionId: row.document_revision_id,
    itpPointCode: row.itp_point_code,
    itpPointId: row.itp_point_id,
    requestedById: row.requested_by_id,
    requestedAt: iso(row.requested_at),
    inspectorId: row.inspector_id,
    inspectedAt: iso(row.inspected_at),
    outcomeNote: row.outcome_note,
    qualityNcrId: row.quality_ncr_id,
    supersedesWirId: row.supersedes_wir_id,
    status: row.status,
    version: Number(row.version),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function publicEvent(row) {
  return {
    id: row.id,
    event: row.event,
    actorId: row.actor_id,
    at: iso(row.at),
    note: row.note,
    version: Number(row.version),
  };
}

async function readWir(db, row) {
  const [events, attachments] = await Promise.all([
    readEvents(db, row.id), readAttachments(db, row.id),
  ]);
  return {
    ...publicHead(row),
    events: events.map(publicEvent),
    attachments: attachments.map(publicAttachment),
  };
}

export async function createWir(db, input = {}, user) {
  if (!user?.id) throw unauthenticated();
  const payload = inputObject(input);
  const siteId = validId(payload.site_id, 'site_id');
  const title = textValue(payload.title, 'title', MAX_TITLE);
  const description = textValue(payload.description, 'description', MAX_DESCRIPTION);
  const externalReference = optionalText(payload.external_reference, 'external_reference', MAX_REFERENCE);
  const placeValue = payload.place_id === undefined || payload.place_id === null
    ? null : validId(payload.place_id, 'place_id');
  if (placeValue === null) fail(400, 'place_id is required.', 'VALIDATION_ERROR');
  const assetId = payload.asset_id === undefined || payload.asset_id === null
    ? null : validId(payload.asset_id, 'asset_id');
  const revisionId = payload.document_revision_id === undefined || payload.document_revision_id === null
    ? null : validId(payload.document_revision_id, 'document_revision_id');
  const supersedesId = payload.supersedes_wir_id === undefined || payload.supersedes_wir_id === null
    ? null : validId(payload.supersedes_wir_id, 'supersedes_wir_id');
  // The legacy code remains free text. The optional durable link is independent
  // and, when both are sent, the id drives ITP reads and the hold release gate.
  const itpPointCode = optionalText(payload.itp_point_code, 'itp_point_code', MAX_ITP_POINT);
  const itpPointId = payload.itp_point_id === undefined || payload.itp_point_id === null
    ? null : validId(payload.itp_point_id, 'itp_point_id');

  try {
    return await db.transaction(async tx => {
      await lockSite(tx, siteId);
      await requireRole(tx, siteId, user, REQUESTER_ROLES);
      await requireModule(tx, siteId, user, 'quality');
      const place = await requiredPlace(tx, siteId, placeValue);
      const asset = await assetValue(tx, siteId, assetId);
      const revision = await issuedRevision(tx, siteId, revisionId);
      const supersedes = await supersededWir(tx, siteId, supersedesId);
      const itpPoint = await linkedItpPoint(tx, siteId, itpPointId, place, revision);

      // One atomic statement, inside the write transaction: a concurrent create
      // either allocates the next number or waits; no read-then-max exists.
      const counter = await tx.get(`INSERT INTO quality_wir_counters (site_id, last_number)
        VALUES (?, 1)
        ON CONFLICT (site_id) DO UPDATE SET last_number = quality_wir_counters.last_number + 1
        RETURNING quality_wir_counters.last_number`, siteId);
      const number = Number(counter.last_number);
      const displayNumber = `WIR-${String(number).padStart(4, '0')}`;
      const id = randomUUID();
      const at = new Date().toISOString();
      await tx.run(`INSERT INTO quality_wirs
        (id, site_id, number, display_number, external_reference, title, description,
         place_id, asset_id, document_revision_id, itp_point_code, itp_point_id, requested_by_id,
         requested_at, inspector_id, inspected_at, outcome_note, quality_ncr_id,
         supersedes_wir_id, status, version, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?,
          'requested', 1, ?, ?)`,
      id, siteId, number, displayNumber, externalReference, title, description,
      place, asset, revision, itpPointCode, itpPoint, user.id, at, supersedes, at, at);
      const after = await tx.get('SELECT * FROM quality_wirs WHERE id = ?', id);
      // One act, one audit row: the creation is also the 'requested' event.
      await tx.run(`INSERT INTO quality_wir_events
        (id, wir_id, site_id, event, actor_id, at, note, version)
        VALUES (?, ?, ?, 'requested', ?, ?, NULL, 1)`, randomUUID(), id, siteId, user.id, at);
      await appendAuditEvent(tx, {
        entityType: 'quality_wir', action: 'create', after, actor: user.id, at,
        note: `Created ${displayNumber}`,
      });
      return readWir(tx, after);
    });
  } catch (error) {
    if (db.isUniqueViolation(error)) {
      fail(409, 'The WIR number was allocated concurrently.', 'QUALITY_WIR_NUMBER_EXISTS');
    }
    throw error;
  }
}

export async function listWirs(db, siteId, user, { status, placeId, limit } = {}) {
  if (!user?.id) throw unauthenticated();
  const site = validId(siteId, 'site_id');
  await requireModule(db, site, user, 'quality');
  const clauses = ['site_id = ?'], values = [site];
  if (status !== undefined && status !== null && status !== '') {
    clauses.push('status = ?'); values.push(statusValue(status));
  }
  if (placeId !== undefined && placeId !== null && placeId !== '') {
    clauses.push('place_id = ?'); values.push(validId(placeId, 'place_id'));
  }
  const rows = await db.all(`SELECT * FROM quality_wirs WHERE ${clauses.join(' AND ')}
    ORDER BY created_at DESC, id DESC LIMIT ?`, ...values, limitValue(limit));
  return rows.map(publicHead);
}

export async function getWir(db, id, user) {
  if (!user?.id) throw unauthenticated();
  const wirId = validId(id, 'wir id');
  const row = await findFor(db, wirId, user.id);
  if (!row) throw notFound();
  await requireModule(db, row.site_id, user, 'quality');
  return readWir(db, row);
}

export async function recordWirEvent(db, id, input = {}, user) {
  if (!user?.id) throw unauthenticated();
  const wirId = validId(id, 'wir id');
  const payload = inputObject(input);
  const event = eventValue(payload.event);
  const version = versionValue(payload.version);

  // The inspection act carries the outcome and its note; a failure needs a
  // reason, not a label. Cancellation needs its reason too. Closing needs none.
  let outcome = null;
  let note = null;
  if (event === 'inspected') {
    outcome = outcomeValue(payload.outcome);
    note = textValue(payload.note, 'note', MAX_NOTE);
    if (outcome === 'failed' && note.length < MIN_FAILURE_REASON) {
      fail(400, `A failure needs a reason of at least ${MIN_FAILURE_REASON} characters.`, 'VALIDATION_ERROR');
    }
  } else if (event === 'cancelled') {
    note = textValue(payload.note, 'note', MAX_NOTE);
  } else {
    note = optionalText(payload.note, 'note', MAX_NOTE);
  }
  const ncrProvided = payload.quality_ncr_id !== undefined && payload.quality_ncr_id !== null;
  if (ncrProvided && event !== 'inspected') {
    fail(400, 'An NCR can be linked only to a failed inspection.', 'VALIDATION_ERROR');
  }
  if (ncrProvided && outcome !== 'failed') {
    fail(400, 'An NCR can be linked only to a failed inspection.', 'VALIDATION_ERROR');
  }
  const ncrId = ncrProvided ? validId(payload.quality_ncr_id, 'quality_ncr_id') : null;

  return db.transaction(async tx => {
    await lockSiteOfWir(tx, wirId);
    const row = await findFor(tx, wirId, user.id);
    if (!row) throw notFound();
    await requireModule(tx, row.site_id, user, 'quality');
    if (Number(row.version) !== version) throw conflict();

    const at = new Date().toISOString();
    const next = {
      status: row.status,
      inspector_id: row.inspector_id,
      inspected_at: row.inspected_at,
      outcome_note: row.outcome_note,
      quality_ncr_id: row.quality_ncr_id,
    };
    let auditNote;

    if (event === 'requested') {
      throw invalidTransition('A WIR is requested only when it is created.');
    } else if (event === 'inspected') {
      // The requester requests, another person inspects: the same act cannot
      // attest the work it asked for.
      if (row.status !== 'requested') {
        throw invalidTransition(`A ${row.status} WIR cannot be inspected.`);
      }
      await requireVerification(tx, row.site_id, user);
      if (row.requested_by_id === user.id) {
        fail(409, 'The requester of a WIR cannot inspect it.', 'QUALITY_WIR_SELF_INSPECT');
      }
      next.status = outcome;
      next.inspector_id = user.id;
      next.inspected_at = at;
      next.outcome_note = note;
      next.quality_ncr_id = ncrId === null ? row.quality_ncr_id : await linkedNcr(tx, row.site_id, ncrId);
      auditNote = `Inspected ${row.display_number}: ${outcome}`;
    } else if (event === 'closed') {
      await requireRole(tx, row.site_id, user, REQUESTER_ROLES);
      if (row.status !== 'passed') {
        throw invalidTransition(`A ${row.status} WIR cannot be closed.`);
      }
      next.status = 'closed';
      auditNote = `Closed ${row.display_number}`;
    } else if (event === 'cancelled') {
      await requireRole(tx, row.site_id, user, REQUESTER_ROLES);
      // After the inspection the record is evidence: it cannot be cancelled.
      if (row.status !== 'requested') {
        throw invalidTransition(`A ${row.status} WIR cannot be cancelled.`);
      }
      next.status = 'cancelled';
      auditNote = `Cancelled ${row.display_number}: ${note}`;
    } else {
      throw invalidTransition(`A ${row.status} WIR cannot record ${event}.`);
    }

    const nextVersion = Number(row.version) + 1;
    await tx.run(`INSERT INTO quality_wir_events
      (id, wir_id, site_id, event, actor_id, at, note, version)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    randomUUID(), wirId, row.site_id, event, user.id, at, note, nextVersion);
    await tx.run(`UPDATE quality_wirs
      SET status = ?, inspector_id = ?, inspected_at = ?, outcome_note = ?,
        quality_ncr_id = ?, version = version + 1, updated_at = ?
      WHERE id = ?`,
    next.status, next.inspector_id, next.inspected_at, next.outcome_note,
    next.quality_ncr_id, at, wirId);
    const after = await tx.get('SELECT * FROM quality_wirs WHERE id = ?', wirId);
    await appendAuditEvent(tx, {
      entityType: 'quality_wir', action: 'update', before: row, after, actor: user.id, at,
      note: auditNote,
    });
    return readWir(tx, after);
  });
}

export async function attachWirFile(db, wirId, upload = {}, user, storage, key) {
  if (!user?.id) throw unauthenticated();
  const id = validId(wirId, 'wir id');
  const row = await findFor(db, id, user.id);
  if (!row) throw notFound();
  await requireRole(db, row.site_id, user, REQUESTER_ROLES);
  await requireModule(db, row.site_id, user, 'quality');
  if (row.status !== 'requested') throw frozen();
  inputObject(upload);
  return createAttachment(db, {
    entity_type: 'quality_wir',
    entity_id: id,
    site_id: row.site_id,
    filename: upload.filename,
    content_type: upload.content_type,
    data_base64: upload.data_base64,
  }, user, storage, key);
}

export async function getWirAttachment(db, wirId, attachmentId, user, storage) {
  if (!user?.id) throw unauthenticated();
  const id = validId(wirId, 'wir id');
  const fileId = validId(attachmentId, 'attachment id');
  const row = await findFor(db, id, user.id);
  if (!row) throw notFound();
  await requireModule(db, row.site_id, user, 'quality');
  const file = await db.get(`SELECT id FROM attachments
    WHERE id = ? AND site_id = ? AND entity_type = 'quality_wir' AND entity_id = ?`,
  fileId, row.site_id, id);
  if (!file) fail(404, 'Attachment not found.', 'ATTACHMENT_NOT_FOUND');
  return getAttachment(db, file.id, user, storage);
}

export async function deleteWirAttachment(db, wirId, attachmentId, user, storage) {
  if (!user?.id) throw unauthenticated();
  const id = validId(wirId, 'wir id');
  const fileId = validId(attachmentId, 'attachment id');
  const row = await findFor(db, id, user.id);
  if (!row) throw notFound();
  await requireRole(db, row.site_id, user, REQUESTER_ROLES);
  await requireModule(db, row.site_id, user, 'quality');
  if (row.status !== 'requested') throw frozen();
  const file = await db.get(`SELECT id FROM attachments
    WHERE id = ? AND site_id = ? AND entity_type = 'quality_wir' AND entity_id = ?`,
  fileId, row.site_id, id);
  if (!file) fail(404, 'Attachment not found.', 'ATTACHMENT_NOT_FOUND');
  await deleteAttachment(db, file.id, user, storage);
}
