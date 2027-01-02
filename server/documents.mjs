// Document register: a site's documents, their immutable revisions and the
// evidence that a revision was issued.
//
// A revision is never rewritten. Its state is derived from append-only events:
// 'draft' until it is issued, 'issued' while it is the document's current
// revision, 'superseded' once a later revision replaced it. Issuing records who
// did it and when; it never claims that a contract accepted the document.
//
// The file of a revision is the existing attachments row (entity_type
// 'document_revision'): bytes stay in the object store and this module only
// returns metadata. A file is frozen once its revision is issued, because a
// later change is a new revision, not a replacement of evidence.

import { randomUUID } from 'node:crypto';
import { appendAuditEvent } from './audit.mjs';
import { moduleAllowed, requireModule } from './module-access.mjs';
import { createAttachment, getAttachment, RepositoryError, requireRole } from './repository.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CATEGORIES = ['drawing', 'procedure', 'instruction', 'report', 'other'];
// The register is written by owner and editor only in this slice. The demo role
// is deliberately absent: a demonstration membership is not a document author.
const WRITE_ROLES = ['owner', 'editor'];
const MAX_NUMBER = 120;
const MAX_TITLE = 300;
const MAX_ISSUER = 200;
const MAX_LABEL = 60;
const MAX_NOTE = 2000;
const MAX_REASON = 2000;
const REASON_MIN = 3;
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;

const fail = (status, message, code) => { throw new RepositoryError(status, message, code); };
const unauthenticated = () => new RepositoryError(401, 'Authentication required.', 'UNAUTHENTICATED');
const documentMissing = () => new RepositoryError(404, 'Document not found.', 'DOCUMENT_NOT_FOUND');
const revisionMissing = () => new RepositoryError(404, 'Document revision not found.', 'DOCUMENT_REVISION_NOT_FOUND');
const withdrawn = () => new RepositoryError(409, 'The document is withdrawn and accepts no new revisions.', 'DOCUMENT_WITHDRAWN');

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

function categoryValue(value) {
  if (!CATEGORIES.includes(value)) {
    fail(400, 'category must be drawing, procedure, instruction, report or other.', 'VALIDATION_ERROR');
  }
  return value;
}

function reasonValue(value) {
  const reason = textValue(value, 'reason', MAX_REASON);
  if (reason.length < REASON_MIN) {
    fail(400, `A reason of at least ${REASON_MIN} characters is required.`, 'VALIDATION_ERROR');
  }
  return reason;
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

async function findDocumentFor(db, id, userId) {
  return db.get(`SELECT d.* FROM documents d
    JOIN accessible_site_members m ON m.site_id = d.site_id AND m.user_id = ?
    WHERE d.id = ?`, userId, id);
}

async function findRevisionFor(db, id, userId) {
  return db.get(`SELECT r.*, d.status AS document_status,
      d.current_revision_id AS document_current_revision_id
    FROM document_revisions r
    JOIN documents d ON d.id = r.document_id
    JOIN accessible_site_members m ON m.site_id = r.site_id AND m.user_id = ?
    WHERE r.id = ?`, userId, id);
}

async function lockSiteOfDocument(tx, documentId) {
  const row = await tx.get('SELECT site_id FROM documents WHERE id = ?', documentId);
  if (!row) throw documentMissing();
  // The site row is the shared serialization point: sequence numbers, the
  // current revision and attachment replacement are computed under it.
  await tx.run('UPDATE sites SET id = id WHERE id = ?', row.site_id);
  return row.site_id;
}

async function lockSiteOfRevision(tx, revisionId) {
  const row = await tx.get('SELECT site_id FROM document_revisions WHERE id = ?', revisionId);
  if (!row) throw revisionMissing();
  await tx.run('UPDATE sites SET id = id WHERE id = ?', row.site_id);
  return row.site_id;
}

async function revisionEvents(db, revisionIds) {
  if (!revisionIds.length) return new Map();
  const placeholders = revisionIds.map(() => '?').join(', ');
  const rows = await db.all(`SELECT revision_id, event, actor_id, at, note
    FROM document_revision_events WHERE revision_id IN (${placeholders})
    ORDER BY at, id`, ...revisionIds);
  const grouped = new Map(revisionIds.map(id => [id, []]));
  for (const row of rows) grouped.get(row.revision_id)?.push(row);
  return grouped;
}

function publicRevision(row, events = []) {
  const issued = events.find(event => event.event === 'issued') ?? null;
  const superseded = events.find(event => event.event === 'superseded') ?? null;
  return {
    id: row.id,
    documentId: row.document_id,
    siteId: row.site_id,
    seq: Number(row.seq),
    label: row.label,
    title: row.title,
    note: row.note,
    supersedesRevisionId: row.supersedes_revision_id,
    createdAt: iso(row.created_at),
    createdBy: row.created_by,
    // The issuer is the actor of the issued event, not the revision's creator:
    // an editor can draft a revision that an owner issues. A draft has no
    // issuer, and a missing user leaves null, never an id.
    issuedByName: row.issued_by_name ?? null,
    state: superseded ? 'superseded' : issued ? 'issued' : 'draft',
    issuedAt: iso(issued?.at),
    issuedBy: issued?.actor_id ?? null,
    supersededAt: iso(superseded?.at),
    supersededBy: superseded?.actor_id ?? null,
    // Metadata only: the bytes never leave the object store through this shape.
    file: row.file_id == null ? null : {
      id: row.file_id,
      filename: row.file_filename,
      mime: row.file_mime,
      size: Number(row.file_size),
    },
  };
}

function publicDocument(row, revisions) {
  const current = revisions.find(revision => revision.id === row.current_revision_id) ?? null;
  return {
    id: row.id,
    siteId: row.site_id,
    number: row.number,
    displayNumber: row.display_number,
    title: row.title,
    category: row.category,
    issuer: row.issuer,
    status: row.status,
    withdrawnReason: row.withdrawn_reason,
    withdrawnAt: iso(row.withdrawn_at),
    withdrawnBy: row.withdrawn_by,
    currentRevisionId: row.current_revision_id,
    currentRevision: current,
    createdAt: iso(row.created_at),
    createdBy: row.created_by,
    updatedAt: iso(row.updated_at),
    revisions,
  };
}

// S4-I2 Core consultation (no documents module): only the current issued
// revision of an active document, and only its consultation metadata. Draft
// and superseded revisions, withdrawn acts, notes and actor ids are Document
// Control metadata and never leave through this shape.
function consultationRevision(revision) {
  return revision ? {
    id: revision.id,
    documentId: revision.documentId,
    siteId: revision.siteId,
    seq: revision.seq,
    label: revision.label,
    title: revision.title,
    state: 'issued',
    issuedAt: revision.issuedAt,
    file: revision.file,
  } : null;
}

function consultationDocument(document) {
  const current = consultationRevision(document.currentRevision);
  return {
    id: document.id,
    siteId: document.siteId,
    number: document.number,
    displayNumber: document.displayNumber,
    title: document.title,
    category: document.category,
    issuer: document.issuer,
    status: document.status,
    currentRevisionId: document.currentRevisionId,
    currentRevision: current,
    revisions: current ? [current] : [],
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
  };
}

// Reads a page of document heads with every revision and its file metadata in a
// fixed number of queries, so a list of documents does not become N+1.
async function readDocuments(db, rows) {
  if (!rows.length) return [];
  const ids = rows.map(row => row.id);
  const placeholders = ids.map(() => '?').join(', ');
  const revisions = await db.all(`SELECT r.*, a.id AS file_id, a.filename AS file_filename,
      a.mime AS file_mime, a.size AS file_size, u.name AS issued_by_name
    FROM document_revisions r
    LEFT JOIN attachments a ON a.entity_type = 'document_revision' AND a.entity_id = r.id
    LEFT JOIN users u ON u.id = (
      SELECT e.actor_id FROM document_revision_events e
      WHERE e.revision_id = r.id AND e.event = 'issued'
      ORDER BY e.at DESC, e.id DESC LIMIT 1)
    WHERE r.document_id IN (${placeholders})
    ORDER BY r.document_id, r.seq, r.id`, ...ids);
  const events = await revisionEvents(db, revisions.map(revision => revision.id));
  const byDocument = new Map(ids.map(id => [id, []]));
  for (const revision of revisions) {
    byDocument.get(revision.document_id)?.push(publicRevision(revision, events.get(revision.id) ?? []));
  }
  return rows.map(row => publicDocument(row, byDocument.get(row.id) ?? []));
}

async function readRevision(db, id) {
  const row = await db.get(`SELECT r.*, a.id AS file_id, a.filename AS file_filename,
      a.mime AS file_mime, a.size AS file_size, u.name AS issued_by_name
    FROM document_revisions r
    LEFT JOIN attachments a ON a.entity_type = 'document_revision' AND a.entity_id = r.id
    LEFT JOIN users u ON u.id = (
      SELECT e.actor_id FROM document_revision_events e
      WHERE e.revision_id = r.id AND e.event = 'issued'
      ORDER BY e.at DESC, e.id DESC LIMIT 1)
    WHERE r.id = ?`, id);
  if (!row) return null;
  const events = await revisionEvents(db, [id]);
  return publicRevision(row, events.get(id) ?? []);
}

export async function createDocument(db, input = {}, user) {
  if (!user?.id) throw unauthenticated();
  const payload = inputObject(input);
  const siteId = validId(payload.site_id, 'site_id');
  const { number, displayNumber } = numberValue(payload.number);
  const title = textValue(payload.title, 'title', MAX_TITLE);
  const category = categoryValue(payload.category);
  const issuer = textValue(payload.issuer, 'issuer', MAX_ISSUER);

  try {
    return await db.transaction(async tx => {
      await requireRole(tx, siteId, user, WRITE_ROLES);
      await requireModule(tx, siteId, user, 'documents');
      const id = randomUUID();
      const at = new Date().toISOString();
      await tx.run(`INSERT INTO documents
        (id, site_id, number, display_number, title, category, issuer, status,
         withdrawn_reason, withdrawn_at, withdrawn_by, current_revision_id,
         created_at, created_by, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'active', NULL, NULL, NULL, NULL, ?, ?, ?)`,
      id, siteId, number, displayNumber, title, category, issuer, at, user.id, at);
      const after = await tx.get('SELECT * FROM documents WHERE id = ?', id);
      await appendAuditEvent(tx, {
        entityType: 'document', action: 'create', after, actor: user.id, at,
        note: `Created document ${displayNumber}`,
      });
      return (await readDocuments(tx, [after]))[0];
    });
  } catch (error) {
    if (db.isUniqueViolation(error)) {
      fail(409, 'A document with this number already exists on the site.', 'DOCUMENT_NUMBER_EXISTS');
    }
    throw error;
  }
}

export async function listDocuments(db, siteId, user, { limit } = {}) {
  if (!user?.id) throw unauthenticated();
  const site = validId(siteId, 'site_id');
  if (await moduleAllowed(db, site, user, 'documents')) {
    const rows = await db.all(`SELECT * FROM documents WHERE site_id = ?
      ORDER BY created_at DESC, id DESC LIMIT ?`, site, limitValue(limit));
    return readDocuments(db, rows);
  }
  // Core consultation: any site role may list the issued documentation, but a
  // non-member still gets the 404 of requireRole and only emitted documents
  // are ever queried.
  await requireRole(db, site, user);
  const rows = await db.all(`SELECT * FROM documents WHERE site_id = ?
    AND status = 'active' AND current_revision_id IS NOT NULL
    ORDER BY created_at DESC, id DESC LIMIT ?`, site, limitValue(limit));
  return (await readDocuments(db, rows)).map(consultationDocument);
}

export async function getDocument(db, documentId, user) {
  if (!user?.id) throw unauthenticated();
  const id = validId(documentId, 'document id');
  const row = await findDocumentFor(db, id, user.id);
  if (!row) throw documentMissing();
  const allowed = await moduleAllowed(db, row.site_id, user, 'documents');
  // Without the module a draft-only or withdrawn document is indistinguishable
  // from a missing one: the Core consults emitted documentation only.
  if (!allowed && (row.status !== 'active' || !row.current_revision_id)) throw documentMissing();
  const document = (await readDocuments(db, [row]))[0];
  return allowed ? document : consultationDocument(document);
}

export async function addRevision(db, documentId, input = {}, user) {
  if (!user?.id) throw unauthenticated();
  const id = validId(documentId, 'document id');
  const payload = inputObject(input);
  const title = payload.title === undefined || payload.title === null
    ? null : textValue(payload.title, 'title', MAX_TITLE);
  const note = optionalText(payload.note, 'note', MAX_NOTE);
  const label = optionalText(payload.label, 'label', MAX_LABEL);
  const supersedes = payload.supersedes_revision_id === undefined || payload.supersedes_revision_id === null
    ? null : validId(payload.supersedes_revision_id, 'supersedes_revision_id');

  try {
    return await db.transaction(async tx => {
      await lockSiteOfDocument(tx, id);
      const document = await findDocumentFor(tx, id, user.id);
      if (!document) throw documentMissing();
      await requireRole(tx, document.site_id, user, WRITE_ROLES);
      await requireModule(tx, document.site_id, user, 'documents');
      if (document.status === 'withdrawn') throw withdrawn();
      if (supersedes !== null && document.current_revision_id !== supersedes) {
        fail(409, 'supersedes_revision_id must be the current revision of this document.',
          'DOCUMENT_REVISION_SUPERSEDES_INVALID');
      }
      if (label !== null && await tx.get('SELECT id FROM document_revisions WHERE document_id = ? AND label = ?',
        id, label)) {
        fail(409, 'A revision with this label already exists on the document.', 'DOCUMENT_REVISION_LABEL_EXISTS');
      }
      const highest = await tx.get('SELECT max(seq) AS seq FROM document_revisions WHERE document_id = ?', id);
      const seq = Number(highest?.seq ?? 0) + 1;
      const revisionId = randomUUID();
      const at = new Date().toISOString();
      await tx.run(`INSERT INTO document_revisions
        (id, document_id, site_id, seq, label, title, note, supersedes_revision_id, created_at, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      revisionId, id, document.site_id, seq, label, title ?? document.title, note, supersedes, at, user.id);
      const after = await tx.get('SELECT * FROM document_revisions WHERE id = ?', revisionId);
      await appendAuditEvent(tx, {
        entityType: 'document_revision', action: 'create', after, actor: user.id, at,
        note: `Added revision ${label ?? seq}`,
      });
      return readRevision(tx, revisionId);
    });
  } catch (error) {
    if (db.isUniqueViolation(error)) {
      fail(409, 'The revision was created concurrently.', 'DOCUMENT_REVISION_CONFLICT');
    }
    throw error;
  }
}

export async function issueRevision(db, revisionId, input = {}, user) {
  if (!user?.id) throw unauthenticated();
  const id = validId(revisionId, 'revision id');
  const payload = inputObject(input);
  const note = optionalText(payload.note, 'note', MAX_NOTE);

  return db.transaction(async tx => {
    await lockSiteOfRevision(tx, id);
    const revision = await findRevisionFor(tx, id, user.id);
    if (!revision) throw revisionMissing();
    await requireRole(tx, revision.site_id, user, WRITE_ROLES);
    await requireModule(tx, revision.site_id, user, 'documents');
    if (revision.document_status === 'withdrawn') throw withdrawn();
    if (await tx.get("SELECT 1 FROM document_revision_events WHERE revision_id = ? AND event = 'issued' LIMIT 1", id)) {
      fail(409, 'This revision has already been issued.', 'DOCUMENT_REVISION_ALREADY_ISSUED');
    }
    if (!await tx.get("SELECT 1 FROM attachments WHERE entity_type = 'document_revision' AND entity_id = ?", id)) {
      fail(409, 'A file is required before issuing a revision.', 'DOCUMENT_REVISION_FILE_REQUIRED');
    }
    // Only the newest revision can be issued: issuing an older draft would move
    // the register backwards and mark a later revision as superseded.
    const highest = await tx.get('SELECT max(seq) AS seq FROM document_revisions WHERE document_id = ?',
      revision.document_id);
    if (Number(highest?.seq ?? 0) !== Number(revision.seq)) {
      fail(409, 'Only the latest revision of the document can be issued.', 'DOCUMENT_REVISION_OUT_OF_ORDER');
    }

    const at = new Date().toISOString();
    // The row itself does not change on issue; the event says what happened.
    const before = await tx.get('SELECT * FROM document_revisions WHERE id = ?', id);
    const previous = revision.document_current_revision_id;
    await tx.run(`INSERT INTO document_revision_events
      (id, revision_id, site_id, event, actor_id, at, note) VALUES (?, ?, ?, 'issued', ?, ?, ?)`,
    randomUUID(), id, revision.site_id, user.id, at, note);
    // Issuing the next revision supersedes the previous one. Its row and its
    // file are not touched: only the event says that it has been replaced.
    if (previous !== null && previous !== id) {
      await tx.run(`INSERT INTO document_revision_events
        (id, revision_id, site_id, event, actor_id, at, note) VALUES (?, ?, ?, 'superseded', ?, ?, ?)`,
      randomUUID(), previous, revision.site_id, user.id, at,
      `Superseded by revision ${revision.label ?? revision.seq}`);
    }
    await tx.run('UPDATE documents SET current_revision_id = ?, updated_at = ? WHERE id = ?',
      id, at, revision.document_id);
    const after = await tx.get('SELECT * FROM document_revisions WHERE id = ?', id);
    await appendAuditEvent(tx, {
      entityType: 'document_revision', action: 'update', before, after, actor: user.id, at,
      note: `Issued revision ${revision.label ?? revision.seq}`,
    });
    return readRevision(tx, id);
  });
}

export async function withdrawDocument(db, documentId, input = {}, user) {
  if (!user?.id) throw unauthenticated();
  const id = validId(documentId, 'document id');
  const payload = inputObject(input);
  const reason = reasonValue(payload.reason);

  return db.transaction(async tx => {
    await lockSiteOfDocument(tx, id);
    const document = await findDocumentFor(tx, id, user.id);
    if (!document) throw documentMissing();
    await requireRole(tx, document.site_id, user, WRITE_ROLES);
    await requireModule(tx, document.site_id, user, 'documents');
    if (document.status === 'withdrawn') throw withdrawn();
    const at = new Date().toISOString();
    await tx.run(`UPDATE documents
      SET status = 'withdrawn', withdrawn_reason = ?, withdrawn_at = ?, withdrawn_by = ?, updated_at = ?
      WHERE id = ?`, reason, at, user.id, at, id);
    await tx.run(`INSERT INTO document_events
      (id, document_id, site_id, event, actor_id, at, note) VALUES (?, ?, ?, 'withdrawn', ?, ?, ?)`,
    randomUUID(), id, document.site_id, user.id, at, reason);
    const after = await tx.get('SELECT * FROM documents WHERE id = ?', id);
    await appendAuditEvent(tx, {
      entityType: 'document', action: 'update', before: document, after, actor: user.id, at,
      note: `Withdrawn: ${reason}`,
    });
    return (await readDocuments(tx, [after]))[0];
  });
}

// The upload reuses the attachment storage helper: same 10 MiB limit, same
// MIME/extension allowlist, same checksum readback and object store. The
// helper re-checks the freeze inside its transaction, after the site lock, so a
// concurrent issue cannot be overtaken by an upload that read a draft.
export async function attachRevisionFile(db, revisionId, upload = {}, user, storage, key) {
  if (!user?.id) throw unauthenticated();
  const id = validId(revisionId, 'revision id');
  const revision = await findRevisionFor(db, id, user.id);
  if (!revision) throw revisionMissing();
  await requireRole(db, revision.site_id, user, WRITE_ROLES);
  await requireModule(db, revision.site_id, user, 'documents');
  if (await db.get("SELECT 1 FROM document_revision_events WHERE revision_id = ? AND event = 'issued' LIMIT 1", id)) {
    fail(409, 'A revision cannot be changed once it is issued.', 'DOCUMENT_REVISION_FROZEN');
  }
  inputObject(upload);
  return createAttachment(db, {
    entity_type: 'document_revision',
    entity_id: id,
    site_id: revision.site_id,
    filename: upload.filename,
    content_type: upload.content_type,
    data_base64: upload.data_base64,
  }, user, storage, key);
}

export async function getRevisionAttachment(db, revisionId, user, storage) {
  if (!user?.id) throw unauthenticated();
  const id = validId(revisionId, 'revision id');
  const revision = await findRevisionFor(db, id, user.id);
  if (!revision) throw revisionMissing();
  if (!await moduleAllowed(db, revision.site_id, user, 'documents')) {
    // Core download: the current issued revision of an active document only.
    // Drafts, superseded revisions and withdrawn documents' files stay behind
    // the module, answered as not found rather than confirmed to exist.
    const issued = await db.get("SELECT 1 FROM document_revision_events WHERE revision_id = ? AND event = 'issued' LIMIT 1", id);
    if (!issued || revision.document_status !== 'active'
      || revision.document_current_revision_id !== id) throw revisionMissing();
  }
  const row = await db.get("SELECT id FROM attachments WHERE entity_type = 'document_revision' AND entity_id = ?", id);
  if (!row) fail(404, 'The revision has no file.', 'ATTACHMENT_NOT_FOUND');
  return getAttachment(db, row.id, user, storage);
}
