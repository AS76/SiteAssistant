// RFI and correspondence register: formal communications tied to a site and,
// when relevant, to one exact issued document revision.
//
// Transmission is a recorded fact: the channel, the registration timestamp and
// the optional effective event time asserted by the actor. It never claims that
// anything reached the counterparty, and nothing here sends mail.
//
// The head can be changed only until the first transmission. Events are
// append-only and the snapshot written with a transmission is immutable, so a
// later integration is a new correspondence row linked through
// amends_correspondence_id, never a rewrite of the evidence.

import { createHash, randomUUID } from 'node:crypto';
import { appendAuditEvent } from './audit.mjs';
import { requireModule } from './module-access.mjs';
import {
  createAttachment, deleteAttachment, getAttachment, publicAttachment, RepositoryError, requireRole,
} from './repository.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KINDS = ['rfi', 'instruction', 'notice', 'letter', 'transmittal'];
const DIRECTIONS = ['outgoing', 'incoming'];
const STATUSES = ['open', 'answered', 'closed', 'cancelled'];
const CHANNELS = ['email', 'pec', 'portal', 'handover', 'post', 'other'];
const TERMINAL = ['closed', 'cancelled'];
// The register is written by owner and editor only in this slice. The demo role
// is deliberately absent: a demonstration membership is not a correspondence
// author.
const WRITE_ROLES = ['owner', 'editor'];
const MAX_NUMBER = 120;
const MAX_SUBJECT = 500;
const MAX_BODY = 20000;
const MAX_COUNTERPARTY = 300;
const MAX_RECIPIENT_NAME = 200;
const MAX_EMAIL = 320;
const MAX_NOTE = 2000;
const REASON_MIN = 3;
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;
const DEFAULT_DUE_SOON_DAYS = 7;
const MAX_DUE_SOON_DAYS = 365;
const TRANSMITTED = 'transmitted';

const fail = (status, message, code) => { throw new RepositoryError(status, message, code); };
const unauthenticated = () => new RepositoryError(401, 'Authentication required.', 'UNAUTHENTICATED');
const notFound = () => new RepositoryError(404, 'Correspondence not found.', 'CORRESPONDENCE_NOT_FOUND');
const revisionMissing = () => new RepositoryError(404, 'Document revision not found.', 'CORRESPONDENCE_REVISION_NOT_FOUND');
const conflict = () => new RepositoryError(409, 'The correspondence was changed concurrently.', 'CORRESPONDENCE_CONFLICT');
const locked = () => new RepositoryError(409, 'The correspondence is frozen after transmission or closure.', 'CORRESPONDENCE_LOCKED');
const alreadyTransmitted = () => new RepositoryError(409, 'The correspondence has already been transmitted.', 'CORRESPONDENCE_ALREADY_TRANSMITTED');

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

function numberValue(value) {
  const display = textValue(value, 'number', MAX_NUMBER);
  return { number: display.toUpperCase(), displayNumber: display };
}

function kindValue(value) {
  const kind = typeof value === 'string' ? value.trim().toLowerCase() : value;
  if (!KINDS.includes(kind)) {
    fail(400, 'kind must be rfi, instruction, notice, letter or transmittal.', 'VALIDATION_ERROR');
  }
  return kind;
}

function statusValue(value) {
  const status = typeof value === 'string' ? value.trim().toLowerCase() : value;
  if (!STATUSES.includes(status)) {
    fail(400, 'status must be open, answered, closed or cancelled.', 'VALIDATION_ERROR');
  }
  return status;
}

function directionValue(value) {
  const direction = typeof value === 'string' ? value.trim().toLowerCase() : value;
  if (!DIRECTIONS.includes(direction)) {
    fail(400, 'direction must be outgoing or incoming.', 'VALIDATION_ERROR');
  }
  return direction;
}

function channelValue(value, required) {
  if (value === undefined || value === null || value === '') {
    if (required) fail(400, 'channel is required on transmission.', 'VALIDATION_ERROR');
    return null;
  }
  const channel = typeof value === 'string' ? value.trim().toLowerCase() : value;
  if (!CHANNELS.includes(channel)) {
    fail(400, 'channel must be email, pec, portal, handover, post or other.', 'VALIDATION_ERROR');
  }
  return channel;
}

function booleanValue(value, field, fallback) {
  if (value === undefined) {
    if (fallback === undefined) fail(400, `${field} is required.`, 'VALIDATION_ERROR');
    return fallback;
  }
  if (typeof value !== 'boolean') fail(400, `${field} must be a boolean.`, 'VALIDATION_ERROR');
  return value;
}

function dateValue(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') fail(400, 'Invalid due_date.', 'VALIDATION_ERROR');
  const text = value.trim();
  const parsed = new Date(`${text}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) ||
      !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text) {
    fail(400, 'due_date must be a valid YYYY-MM-DD date.', 'VALIDATION_ERROR');
  }
  return text;
}

// An instant needs an explicit offset: without one PostgreSQL reads it in the
// session timezone and SQLite keeps the literal, so the same fact would mean two
// different moments on two drivers. Stored normalized to UTC.
const OFFSET_INSTANT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})$/;
function instantValue(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') fail(400, 'Invalid effective_at.', 'VALIDATION_ERROR');
  const text = value.trim();
  const match = OFFSET_INSTANT.exec(text);
  if (!match || !text.isWellFormed()) {
    fail(400, 'effective_at must be an ISO instant with an explicit offset.', 'VALIDATION_ERROR');
  }
  const [, year, month, day, hour, minute, second = '0'] = match;
  // Reject an impossible calendar date before Date() silently rolls it over
  // (2026-02-30 would otherwise be stored as 2026-03-02).
  const daysInMonth = new Date(Date.UTC(Number(year), Number(month), 0)).getUTCDate();
  if (Number(month) < 1 || Number(month) > 12 || Number(day) < 1 || Number(day) > daysInMonth
      || Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) {
    fail(400, 'effective_at must be a real calendar instant.', 'VALIDATION_ERROR');
  }
  const parsed = new Date(text);
  if (!Number.isFinite(parsed.getTime())) {
    fail(400, 'effective_at must be a valid instant.', 'VALIDATION_ERROR');
  }
  return parsed.toISOString();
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

function dueSoonDaysValue(value) {
  if (value === undefined || value === null || value === '') return DEFAULT_DUE_SOON_DAYS;
  const days = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(days) || days < 0 || days > MAX_DUE_SOON_DAYS) {
    fail(400, `due_soon_days must be an integer between 0 and ${MAX_DUE_SOON_DAYS}.`, 'VALIDATION_ERROR');
  }
  return days;
}

function emailValue(value) {
  if (value === undefined || value === null || value === '') return null;
  return optionalText(value, 'email', MAX_EMAIL);
}

function recipientsValue(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) fail(400, 'recipients must be an array.', 'VALIDATION_ERROR');
  return value.map((recipient, index) => {
    if (!recipient || typeof recipient !== 'object' || Array.isArray(recipient)) {
      fail(400, 'Each recipient must be an object.', 'VALIDATION_ERROR');
    }
    const kind = recipient.kind;
    if (!['to', 'cc'].includes(kind)) fail(400, 'Recipient kind must be to or cc.', 'VALIDATION_ERROR');
    return {
      kind,
      name: textValue(recipient.name, 'recipient name', MAX_RECIPIENT_NAME),
      email: emailValue(recipient.email),
      ordinal: index + 1,
    };
  });
}

// A transmittal item names one exact issued revision. The input accepts the
// list under `items`, each entry either an object or a UUID, or the equivalent
// `document_revision_ids` array.
function itemIdsValue(payload) {
  const raw = Array.isArray(payload.items) ? payload.items
    : Array.isArray(payload.document_revision_ids) ? payload.document_revision_ids
      : Array.isArray(payload.revision_ids) ? payload.revision_ids : null;
  if (raw === null) fail(400, 'items must be an array of document revisions.', 'VALIDATION_ERROR');
  const ids = raw.map(entry => {
    if (typeof entry === 'string') return validId(entry, 'document_revision_id');
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      return validId(entry.document_revision_id, 'document_revision_id');
    }
    return fail(400, 'Each item must name a document_revision_id.', 'VALIDATION_ERROR');
  });
  if (!ids.length) fail(400, 'At least one document revision is required.', 'CORRESPONDENCE_ITEMS_REQUIRED');
  if (new Set(ids).size !== ids.length) fail(400, 'Duplicate document revisions.', 'VALIDATION_ERROR');
  return ids;
}

function iso(value) {
  if (value == null) return null;
  return value instanceof Date ? value.toISOString() : value;
}

// A SQL DATE arrives through the pg driver as local midnight, so toISOString()
// would move a positive-offset site one day back. Read the calendar parts the
// database meant instead of converting an instant.
function dateOnly(value) {
  if (value == null) return null;
  if (value instanceof Date) {
    const pad = part => String(part).padStart(2, '0');
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
  }
  return String(value).slice(0, 10);
}

function responseRequired(row) {
  return row.response_required === true || row.response_required === 1;
}

function jsonValue(value) {
  return typeof value === 'string' ? JSON.parse(value) : value;
}

function addDays(day, days) {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function todayFrom(now) {
  if (now === undefined || now === null || now === '') return new Date().toISOString().slice(0, 10);
  const date = new Date(now);
  if (!Number.isFinite(date.getTime())) fail(400, 'now must be a valid instant.', 'VALIDATION_ERROR');
  return date.toISOString().slice(0, 10);
}

async function findFor(db, id, userId) {
  return db.get(`SELECT c.* FROM correspondence c
    JOIN accessible_site_members m ON m.site_id = c.site_id AND m.user_id = ?
    WHERE c.id = ?`, userId, id);
}

async function lockSite(tx, siteId) {
  // The site row is the shared serialization point: numbering, version changes,
  // attachment replacement and transmission all read under it.
  await tx.run('UPDATE sites SET id = id WHERE id = ?', siteId);
}

async function lockSiteOfCorrespondence(tx, id) {
  const row = await tx.get('SELECT site_id FROM correspondence WHERE id = ?', id);
  if (!row) throw notFound();
  await lockSite(tx, row.site_id);
  return row.site_id;
}

async function hasTransmission(db, id) {
  return Boolean(await db.get(`SELECT 1 FROM correspondence_events
    WHERE correspondence_id = ? AND event = ? LIMIT 1`, id, TRANSMITTED));
}

// The revision must exist on this site and already be issued. A revision of
// another site is a 404 before the state is judged.
async function issuedRevision(tx, siteId, revisionId) {
  const revision = await tx.get(`SELECT r.id, r.label, r.seq, d.number
    FROM document_revisions r JOIN documents d ON d.id = r.document_id
    WHERE r.id = ? AND r.site_id = ?`, revisionId, siteId);
  if (!revision) throw revisionMissing();
  if (!await tx.get("SELECT 1 FROM document_revision_events WHERE revision_id = ? AND event = 'issued' LIMIT 1",
    revisionId)) {
    fail(409, 'The document revision has not been issued.', 'CORRESPONDENCE_REVISION_NOT_ISSUED');
  }
  return revision;
}

async function readRecipients(db, id) {
  return db.all(`SELECT kind, name, email, ordinal FROM correspondence_recipients
    WHERE correspondence_id = ? ORDER BY ordinal`, id);
}

async function readItems(db, id) {
  return db.all(`SELECT id, document_revision_id, document_number, revision_label
    FROM correspondence_transmittal_items WHERE correspondence_id = ?
    ORDER BY ordinal, document_revision_id`, id);
}

async function readEvents(db, id) {
  return db.all(`SELECT id, event, channel, actor_id, recorded_at, effective_at, note, version
    FROM correspondence_events WHERE correspondence_id = ? ORDER BY recorded_at, id`, id);
}

async function readSnapshots(db, id) {
  return db.all(`SELECT id, event_id, content, recipients, attachments, snapshot_hash, created_at, created_by
    FROM correspondence_snapshots WHERE correspondence_id = ? ORDER BY created_at, id`, id);
}

async function readAttachments(db, id) {
  return db.all(`SELECT * FROM attachments
    WHERE entity_type = 'correspondence' AND entity_id = ? ORDER BY created_at, id`, id);
}

function publicEvent(row) {
  return {
    id: row.id,
    event: row.event,
    channel: row.channel,
    actorId: row.actor_id,
    recordedAt: iso(row.recorded_at),
    effectiveAt: iso(row.effective_at),
    note: row.note,
    version: Number(row.version),
  };
}

function publicItem(row) {
  return {
    id: row.id,
    documentRevisionId: row.document_revision_id,
    documentNumber: row.document_number,
    revisionLabel: row.revision_label,
  };
}

function publicRecipient(row) {
  return { kind: row.kind, name: row.name, email: row.email, ordinal: Number(row.ordinal) };
}

function publicSnapshot(row) {
  return {
    id: row.id,
    eventId: row.event_id,
    content: jsonValue(row.content),
    recipients: jsonValue(row.recipients),
    attachments: jsonValue(row.attachments),
    snapshotHash: row.snapshot_hash,
    createdAt: iso(row.created_at),
    createdBy: row.created_by,
  };
}

function publicHead(row, flags = {}) {
  return {
    id: row.id,
    siteId: row.site_id,
    kind: row.kind,
    number: row.number,
    displayNumber: row.display_number,
    subject: row.subject,
    body: row.body,
    direction: row.direction,
    counterparty: row.counterparty,
    status: row.status,
    responseRequired: responseRequired(row),
    dueDate: dateOnly(row.due_date),
    documentRevisionId: row.document_revision_id,
    amendsCorrespondenceId: row.amends_correspondence_id,
    version: Number(row.version),
    createdAt: iso(row.created_at),
    createdBy: row.created_by,
    updatedAt: iso(row.updated_at),
    ...flags,
  };
}

async function readCorrespondence(db, row) {
  const [recipients, items, events, snapshots, attachments] = await Promise.all([
    readRecipients(db, row.id), readItems(db, row.id), readEvents(db, row.id),
    readSnapshots(db, row.id), readAttachments(db, row.id),
  ]);
  return {
    ...publicHead(row),
    recipients: recipients.map(publicRecipient),
    items: items.map(publicItem),
    events: events.map(publicEvent),
    snapshots: snapshots.map(publicSnapshot),
    attachments: attachments.map(publicAttachment),
  };
}

function dueFlags(row, today, dueSoonDays) {
  if (!responseRequired(row) || row.status !== 'open') return { overdue: false, dueSoon: false };
  const due = dateOnly(row.due_date);
  if (due === null) return { overdue: false, dueSoon: false };
  const horizon = addDays(today, dueSoonDays);
  return { overdue: due < today, dueSoon: due >= today && due <= horizon };
}

// The snapshot content is fixed at transmission and never recomputed from the
// head afterwards: the values are those the person actually transmitted.
function snapshotContent(row) {
  return {
    number: row.number,
    displayNumber: row.display_number,
    kind: row.kind,
    subject: row.subject,
    body: row.body,
    direction: row.direction,
    counterparty: row.counterparty,
    responseRequired: responseRequired(row),
    dueDate: dateOnly(row.due_date),
    documentRevisionId: row.document_revision_id,
  };
}

export function snapshotHash(content, recipients, attachments) {
  return createHash('sha256')
    .update(JSON.stringify({ content, recipients, attachments }))
    .digest('hex');
}

export async function createCorrespondence(db, input = {}, user) {
  if (!user?.id) throw unauthenticated();
  const payload = inputObject(input);
  const siteId = validId(payload.site_id, 'site_id');
  const kind = kindValue(payload.kind);
  const { number, displayNumber } = numberValue(payload.number);
  const subject = textValue(payload.subject, 'subject', MAX_SUBJECT);
  const body = optionalText(payload.body, 'body', MAX_BODY);
  const direction = directionValue(payload.direction);
  const counterparty = textValue(payload.counterparty, 'counterparty', MAX_COUNTERPARTY);
  const responseRequiredValue = booleanValue(payload.response_required, 'response_required');
  const dueDate = dateValue(payload.due_date);
  const documentRevisionId = payload.document_revision_id === undefined || payload.document_revision_id === null
    ? null : validId(payload.document_revision_id, 'document_revision_id');
  const amendsId = payload.amends_correspondence_id === undefined || payload.amends_correspondence_id === null
    ? null : validId(payload.amends_correspondence_id, 'amends_correspondence_id');
  const recipients = recipientsValue(payload.recipients);
  if (kind === 'transmittal' && !recipients.some(recipient => recipient.kind === 'to')) {
    fail(400, 'A transmittal requires at least one recipient of kind to.', 'VALIDATION_ERROR');
  }

  try {
    return await db.transaction(async tx => {
      await lockSite(tx, siteId);
      await requireRole(tx, siteId, user, WRITE_ROLES);
      await requireModule(tx, siteId, user, 'documents');
      if (documentRevisionId !== null) await issuedRevision(tx, siteId, documentRevisionId);
      if (amendsId !== null && !await tx.get('SELECT 1 FROM correspondence WHERE id = ? AND site_id = ?',
        amendsId, siteId)) {
        throw notFound();
      }
      const id = randomUUID();
      const at = new Date().toISOString();
      await tx.run(`INSERT INTO correspondence
        (id, site_id, kind, number, display_number, subject, body, direction, counterparty,
         status, response_required, due_date, document_revision_id, amends_correspondence_id,
         version, created_at, created_by, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ${responseRequiredValue ? 'TRUE' : 'FALSE'}, ?, ?, ?, 1, ?, ?, ?)`,
      id, siteId, kind, number, displayNumber, subject, body, direction, counterparty,
      dueDate, documentRevisionId, amendsId, at, user.id, at);
      for (const recipient of recipients) {
        await tx.run(`INSERT INTO correspondence_recipients
          (id, correspondence_id, site_id, kind, name, email, ordinal)
          VALUES (?, ?, ?, ?, ?, ?, ?)`,
        randomUUID(), id, siteId, recipient.kind, recipient.name, recipient.email, recipient.ordinal);
      }
      // Creation is itself the first recorded act, distinct from a transmission.
      await tx.run(`INSERT INTO correspondence_events
        (id, correspondence_id, site_id, event, channel, actor_id, recorded_at, effective_at, note, version)
        VALUES (?, ?, ?, 'recorded', NULL, ?, ?, NULL, NULL, 1)`,
      randomUUID(), id, siteId, user.id, at);
      const after = await tx.get('SELECT * FROM correspondence WHERE id = ?', id);
      await appendAuditEvent(tx, {
        entityType: 'correspondence', action: 'create', after, actor: user.id, at,
        note: `Recorded ${kind} ${displayNumber}`,
      });
      return readCorrespondence(tx, after);
    });
  } catch (error) {
    if (db.isUniqueViolation(error)) {
      fail(409, 'A correspondence with this number already exists for this kind on the site.',
        'CORRESPONDENCE_NUMBER_EXISTS');
    }
    throw error;
  }
}

export async function listCorrespondence(db, siteId, user, {
  kind, status, due, limit, now, dueSoonDays,
} = {}) {
  if (!user?.id) throw unauthenticated();
  const site = validId(siteId, 'site_id');
  await requireModule(db, site, user, 'documents');
  const clauses = ['site_id = ?'], values = [site];
  if (kind !== undefined && kind !== null && kind !== '') {
    clauses.push('kind = ?'); values.push(kindValue(kind));
  }
  if (status !== undefined && status !== null && status !== '') {
    clauses.push('status = ?'); values.push(statusValue(status));
  }
  let wantedDue = null;
  if (due !== undefined && due !== null && due !== '') {
    wantedDue = String(due).trim().toLowerCase();
    if (!['overdue', 'due_soon', 'duesoon'].includes(wantedDue)) {
      fail(400, 'due must be overdue or due_soon.', 'VALIDATION_ERROR');
    }
  }
  const today = todayFrom(now);
  const days = dueSoonDaysValue(dueSoonDays);
  const max = limitValue(limit);
  const rows = await db.all(`SELECT * FROM correspondence WHERE ${clauses.join(' AND ')}
    ORDER BY created_at DESC, id DESC`, ...values);
  const result = [];
  for (const row of rows) {
    const flags = dueFlags(row, today, days);
    if (wantedDue === 'overdue' && !flags.overdue) continue;
    if (wantedDue !== null && wantedDue !== 'overdue' && !flags.dueSoon) continue;
    result.push(publicHead(row, flags));
    if (result.length >= max) break;
  }
  return result;
}

export async function getCorrespondence(db, id, user) {
  if (!user?.id) throw unauthenticated();
  const correspondenceId = validId(id, 'correspondence id');
  const row = await findFor(db, correspondenceId, user.id);
  if (!row) throw notFound();
  await requireModule(db, row.site_id, user, 'documents');
  return readCorrespondence(db, row);
}

export async function updateCorrespondence(db, id, input = {}, user) {
  if (!user?.id) throw unauthenticated();
  const correspondenceId = validId(id, 'correspondence id');
  const payload = inputObject(input);
  const version = versionValue(payload.version);
  const subject = payload.subject === undefined ? undefined : textValue(payload.subject, 'subject', MAX_SUBJECT);
  const body = payload.body === undefined ? undefined : optionalText(payload.body, 'body', MAX_BODY);
  const counterparty = payload.counterparty === undefined
    ? undefined : textValue(payload.counterparty, 'counterparty', MAX_COUNTERPARTY);
  const dueDate = payload.due_date === undefined ? undefined : dateValue(payload.due_date);
  const responseRequiredValue = payload.response_required === undefined
    ? undefined : booleanValue(payload.response_required, 'response_required');

  return db.transaction(async tx => {
    await lockSiteOfCorrespondence(tx, correspondenceId);
    const row = await findFor(tx, correspondenceId, user.id);
    if (!row) throw notFound();
    await requireRole(tx, row.site_id, user, WRITE_ROLES);
    await requireModule(tx, row.site_id, user, 'documents');
    if (TERMINAL.includes(row.status)) throw locked();
    if (await hasTransmission(tx, correspondenceId)) throw alreadyTransmitted();
    if (Number(row.version) !== version) throw conflict();
    const at = new Date().toISOString();
    const nextResponseRequired = responseRequiredValue === undefined ? responseRequired(row) : responseRequiredValue;
    await tx.run(`UPDATE correspondence
      SET subject = ?, body = ?, counterparty = ?, due_date = ?,
        response_required = ${nextResponseRequired ? 'TRUE' : 'FALSE'},
        version = version + 1, updated_at = ?
      WHERE id = ?`,
    subject === undefined ? row.subject : subject,
    body === undefined ? row.body : body,
    counterparty === undefined ? row.counterparty : counterparty,
    dueDate === undefined ? row.due_date : dueDate,
    at, correspondenceId);
    const after = await tx.get('SELECT * FROM correspondence WHERE id = ?', correspondenceId);
    await appendAuditEvent(tx, {
      entityType: 'correspondence', action: 'update', before: row, after, actor: user.id, at,
      note: 'Updated correspondence',
    });
    return readCorrespondence(tx, after);
  });
}

export async function recordCorrespondenceEvent(db, id, input = {}, user) {
  if (!user?.id) throw unauthenticated();
  const correspondenceId = validId(id, 'correspondence id');
  const payload = inputObject(input);
  const event = payload.event;
  if (!['transmitted', 'answered', 'closed', 'cancelled'].includes(event)) {
    fail(400, 'event must be transmitted, answered, closed or cancelled.', 'VALIDATION_ERROR');
  }
  const version = versionValue(payload.version);
  const channel = event === TRANSMITTED ? channelValue(payload.channel, true) : null;
  const effectiveAt = instantValue(payload.effective_at);
  const note = optionalText(payload.note, 'note', MAX_NOTE);
  if (event === 'cancelled' && (note === null || note.length < REASON_MIN)) {
    fail(400, `A cancellation note of at least ${REASON_MIN} characters is required.`, 'VALIDATION_ERROR');
  }

  return db.transaction(async tx => {
    await lockSiteOfCorrespondence(tx, correspondenceId);
    const row = await findFor(tx, correspondenceId, user.id);
    if (!row) throw notFound();
    await requireRole(tx, row.site_id, user, WRITE_ROLES);
    await requireModule(tx, row.site_id, user, 'documents');
    if (Number(row.version) !== version) throw conflict();

    const at = new Date().toISOString();
    let nextStatus = row.status;
    let snapshot = null;
    if (event === TRANSMITTED) {
      if (TERMINAL.includes(row.status)) {
        fail(409, `A ${row.status} correspondence cannot be transmitted.`, 'CORRESPONDENCE_INVALID_TRANSITION');
      }
      if (await hasTransmission(tx, correspondenceId)) throw alreadyTransmitted();
      if (row.kind === 'transmittal') {
        if (!await tx.get('SELECT 1 FROM correspondence_transmittal_items WHERE correspondence_id = ? LIMIT 1',
          correspondenceId)) {
          fail(409, 'A transmittal requires at least one document item.', 'CORRESPONDENCE_ITEMS_REQUIRED');
        }
        if (!await tx.get(`SELECT 1 FROM correspondence_recipients
          WHERE correspondence_id = ? AND kind = 'to' LIMIT 1`, correspondenceId)) {
          fail(409, 'A transmittal requires at least one recipient of kind to.', 'CORRESPONDENCE_RECIPIENT_REQUIRED');
        }
      }
    } else if (event === 'answered') {
      if (!responseRequired(row)) {
        fail(409, 'This correspondence does not require an answer.', 'CORRESPONDENCE_NOT_ANSWERABLE');
      }
      if (row.status !== 'open') {
        fail(409, `A ${row.status} correspondence cannot be answered.`, 'CORRESPONDENCE_INVALID_TRANSITION');
      }
      nextStatus = 'answered';
    } else if (event === 'closed') {
      if (!['open', 'answered'].includes(row.status)) {
        fail(409, `A ${row.status} correspondence cannot be closed.`, 'CORRESPONDENCE_INVALID_TRANSITION');
      }
      nextStatus = 'closed';
    } else if (event === 'cancelled') {
      if (!['open', 'answered'].includes(row.status)) {
        fail(409, `A ${row.status} correspondence cannot be cancelled.`, 'CORRESPONDENCE_INVALID_TRANSITION');
      }
      nextStatus = 'cancelled';
    }

    const nextVersion = Number(row.version) + 1;
    const eventId = randomUUID();
    await tx.run(`INSERT INTO correspondence_events
      (id, correspondence_id, site_id, event, channel, actor_id, recorded_at, effective_at, note, version)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    eventId, correspondenceId, row.site_id, event, channel, user.id, at, effectiveAt, note, nextVersion);

    if (event === TRANSMITTED) {
      const recipients = (await readRecipients(tx, correspondenceId)).map(publicRecipient);
      const attachmentRows = await readAttachments(tx, correspondenceId);
      const attachments = attachmentRows.map(file => ({
        id: file.id,
        filename: file.filename,
        mime: file.mime,
        size: Number(file.size),
        sha256: file.content_sha256,
      }));
      const content = snapshotContent(row);
      // A transmittal's evidence is the exact list that was sent, not only the
      // optional single revision on the head.
      const items = (await readItems(tx, correspondenceId)).map(item => ({
        documentRevisionId: item.document_revision_id,
        documentNumber: item.document_number,
        revisionLabel: item.revision_label,
      }));
      content.items = items;
      const hash = snapshotHash(content, recipients, attachments);
      const snapshotId = randomUUID();
      await tx.run(`INSERT INTO correspondence_snapshots
        (id, correspondence_id, site_id, event_id, content, recipients, attachments,
         snapshot_hash, created_at, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      snapshotId, correspondenceId, row.site_id, eventId, JSON.stringify(content),
      JSON.stringify(recipients), JSON.stringify(attachments), hash, at, user.id);
      snapshot = await tx.get('SELECT * FROM correspondence_snapshots WHERE id = ?', snapshotId);
    }

    await tx.run(`UPDATE correspondence SET status = ?, version = version + 1, updated_at = ?
      WHERE id = ?`, nextStatus, at, correspondenceId);
    const after = await tx.get('SELECT * FROM correspondence WHERE id = ?', correspondenceId);

    const notes = {
      transmitted: `Recorded transmission via ${channel}`,
      answered: 'Recorded answer',
      closed: 'Closed correspondence',
      cancelled: `Cancelled correspondence: ${note}`,
    };
    // One act, one audit row. A transmission is recorded through its snapshot,
    // the canonical evidence of what was transmitted; the other events are
    // recorded on the correspondence head. The head version bump that follows
    // every event is not a separate act.
    if (snapshot) {
      await appendAuditEvent(tx, {
        entityType: 'correspondence_snapshot', action: 'create', after: snapshot, actor: user.id, at,
        note: notes[event],
      });
    } else {
      await appendAuditEvent(tx, {
        entityType: 'correspondence', action: 'update', before: row, after, actor: user.id, at,
        note: notes[event],
      });
    }
    return readCorrespondence(tx, after);
  });
}

export async function setTransmittalItems(db, id, input = {}, user) {
  if (!user?.id) throw unauthenticated();
  const correspondenceId = validId(id, 'correspondence id');
  const payload = inputObject(input);
  const version = versionValue(payload.version);
  const ids = itemIdsValue(payload);

  return db.transaction(async tx => {
    await lockSiteOfCorrespondence(tx, correspondenceId);
    const row = await findFor(tx, correspondenceId, user.id);
    if (!row) throw notFound();
    await requireRole(tx, row.site_id, user, WRITE_ROLES);
    await requireModule(tx, row.site_id, user, 'documents');
    if (row.kind !== 'transmittal') {
      fail(400, 'Transmittal items are only valid on a transmittal.', 'CORRESPONDENCE_NOT_TRANSMITTAL');
    }
    if (TERMINAL.includes(row.status)) throw locked();
    if (await hasTransmission(tx, correspondenceId)) throw alreadyTransmitted();
    if (Number(row.version) !== version) throw conflict();

    const revisions = [];
    for (const revisionId of ids) revisions.push(await issuedRevision(tx, row.site_id, revisionId));

    const at = new Date().toISOString();
    await tx.run('DELETE FROM correspondence_transmittal_items WHERE correspondence_id = ?', correspondenceId);
    for (const [index, revision] of revisions.entries()) {
      const itemId = randomUUID();
      await tx.run(`INSERT INTO correspondence_transmittal_items
        (id, correspondence_id, site_id, document_revision_id, document_number, revision_label, ordinal)
        VALUES (?, ?, ?, ?, ?, ?, ?)`,
      itemId, correspondenceId, row.site_id, revision.id, revision.number, revision.label, index + 1);
      const item = await tx.get('SELECT * FROM correspondence_transmittal_items WHERE id = ?', itemId);
      await appendAuditEvent(tx, {
        entityType: 'correspondence_transmittal_item', action: 'create', after: item, actor: user.id, at,
        note: `Listed document ${revision.number}`,
      });
    }
    await tx.run('UPDATE correspondence SET version = version + 1, updated_at = ? WHERE id = ?',
      at, correspondenceId);
    const after = await tx.get('SELECT * FROM correspondence WHERE id = ?', correspondenceId);
    // Each listed revision is its own recorded act; the head version bump is not
    // a separate one.
    return readCorrespondence(tx, after);
  });
}

export async function attachCorrespondenceFile(db, correspondenceId, upload = {}, user, storage, key) {
  if (!user?.id) throw unauthenticated();
  const id = validId(correspondenceId, 'correspondence id');
  const row = await findFor(db, id, user.id);
  if (!row) throw notFound();
  await requireRole(db, row.site_id, user, WRITE_ROLES);
  await requireModule(db, row.site_id, user, 'documents');
  if (TERMINAL.includes(row.status) || await hasTransmission(db, id)) throw locked();
  inputObject(upload);
  return createAttachment(db, {
    entity_type: 'correspondence',
    entity_id: id,
    site_id: row.site_id,
    filename: upload.filename,
    content_type: upload.content_type,
    data_base64: upload.data_base64,
  }, user, storage, key);
}

export async function getCorrespondenceAttachment(db, correspondenceId, attachmentId, user, storage) {
  if (!user?.id) throw unauthenticated();
  const id = validId(correspondenceId, 'correspondence id');
  const fileId = validId(attachmentId, 'attachment id');
  const row = await findFor(db, id, user.id);
  if (!row) throw notFound();
  await requireModule(db, row.site_id, user, 'documents');
  const file = await db.get(`SELECT id FROM attachments
    WHERE id = ? AND site_id = ? AND entity_type = 'correspondence' AND entity_id = ?`,
  fileId, row.site_id, id);
  if (!file) fail(404, 'Attachment not found.', 'ATTACHMENT_NOT_FOUND');
  return getAttachment(db, file.id, user, storage);
}

export async function deleteCorrespondenceAttachment(db, correspondenceId, attachmentId, user, storage) {
  if (!user?.id) throw unauthenticated();
  const id = validId(correspondenceId, 'correspondence id');
  const fileId = validId(attachmentId, 'attachment id');
  const row = await findFor(db, id, user.id);
  if (!row) throw notFound();
  await requireRole(db, row.site_id, user, WRITE_ROLES);
  await requireModule(db, row.site_id, user, 'documents');
  const file = await db.get(`SELECT id FROM attachments
    WHERE id = ? AND site_id = ? AND entity_type = 'correspondence' AND entity_id = ?`,
  fileId, row.site_id, id);
  if (!file) fail(404, 'Attachment not found.', 'ATTACHMENT_NOT_FOUND');
  await deleteAttachment(db, file.id, user, storage);
}
