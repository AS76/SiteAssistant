// Quality and acceptance: the nonconformance report register.
//
// An NCR records a nonconformance against the specified requirement. Four
// facts stay distinct: recording a response, accepting that response, verifying
// the resolution and closing the record. Accepting a response is not a
// verification that the works were corrected, and closing an NCR is not
// contractual acceptance of the works.
//
// The database owns the per-site progressive number: one atomic counter
// statement per create, in the same transaction as the insert. A response is
// immutable once recorded; a rejection keeps it in history and returns the head
// to 'issued', so a corrected response gets the next sequence number. Events
// are append-only and every write carries the version it read.

import { randomUUID } from 'node:crypto';
import { appendAuditEvent } from './audit.mjs';
import { requireModule } from './module-access.mjs';
import {
  createAttachment, deleteAttachment, effectivePermissions, getAttachment, publicAttachment,
  RepositoryError, requireRole,
} from './repository.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Operational severity labels, not normative classes: low is a cosmetic or
// documentation gap with no effect on use; medium is a deviation that can be
// corrected without stopping the activity; high affects safety, structural
// adequacy or a required inspection and needs a disposition before progressing;
// critical makes the work unusable or unsafe and requires immediate stop and
// containment. The product records the label a person chose, not a standard's
// classification.
const SEVERITIES = ['low', 'medium', 'high', 'critical'];
const SOURCES = ['internal', 'external', 'client', 'audit'];
const STATUSES = ['draft', 'issued', 'response_recorded', 'response_accepted', 'resolution_verified', 'closed', 'cancelled'];
const DISPOSITIONS = ['rework', 'repair', 'replace', 'reject', 'use_as_is', 'other'];
const EVENTS = ['issued', 'response_recorded', 'response_accepted', 'response_rejected',
  'resolution_verified', 'closed', 'cancelled'];
// Owner and editor write the register in this slice; the demo role is
// deliberately absent because a demonstration membership is not an NCR author.
const WRITE_ROLES = ['owner', 'editor'];
// A Site Manager can be given the existing S1 'verify' capability through
// site_role_assignments/role_templates; legacy owner and editor already hold it.
const VERIFY_CAPABILITY = 'verify';
const MAX_TITLE = 300;
const MAX_DESCRIPTION = 20000;
const MAX_REFERENCE = 300;
const MAX_COMPANY_NAME = 300;
const MAX_RESOLUTION_NOTE = 5000;
const MAX_NOTE = 5000;
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;

const fail = (status, message, code) => { throw new RepositoryError(status, message, code); };
const unauthenticated = () => new RepositoryError(401, 'Authentication required.', 'UNAUTHENTICATED');
const notFound = () => new RepositoryError(404, 'NCR not found.', 'QUALITY_NCR_NOT_FOUND');
const conflict = () => new RepositoryError(409, 'The NCR was changed concurrently.', 'QUALITY_NCR_CONFLICT');
const invalidTransition = message => new RepositoryError(409, message, 'QUALITY_NCR_TRANSITION');
const frozen = () => new RepositoryError(409, 'The evidence of this NCR is frozen.', 'QUALITY_NCR_EVIDENCE_FROZEN');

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

function severityValue(value) {
  return enumValue(value, 'severity', SEVERITIES, 'severity must be low, medium, high or critical.');
}

function sourceValue(value) {
  return enumValue(value, 'source', SOURCES, 'source must be internal, external, client or audit.');
}

function dispositionValue(value) {
  return enumValue(value, 'disposition', DISPOSITIONS,
    'disposition must be rework, repair, replace, reject, use_as_is or other.');
}

function eventValue(value) {
  return enumValue(value, 'event', EVENTS,
    `event must be one of ${EVENTS.join(', ')}.`);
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

function has(input, key) {
  return Object.hasOwn(input, key);
}

async function findFor(db, id, userId) {
  return db.get(`SELECT n.* FROM quality_ncrs n
    JOIN accessible_site_members m ON m.site_id = n.site_id AND m.user_id = ?
    WHERE n.id = ?`, userId, id);
}

async function lockSite(tx, siteId) {
  // The site row is the shared serialization point for numbering, version
  // changes and the attachment set.
  await tx.run('UPDATE sites SET id = id WHERE id = ?', siteId);
}

async function lockSiteOfNcr(tx, id) {
  const row = await tx.get('SELECT site_id FROM quality_ncrs WHERE id = ?', id);
  if (!row) throw notFound();
  await lockSite(tx, row.site_id);
  return row.site_id;
}

async function placeValue(tx, siteId, value) {
  if (value === undefined || value === null) return null;
  const id = validId(value, 'place_id');
  if (!await tx.get(`SELECT id FROM places
    WHERE site_id = ? AND id = ? AND archived_at IS NULL`, siteId, id)) {
    fail(404, 'Place not found.', 'QUALITY_NCR_PLACE_NOT_FOUND');
  }
  return id;
}

async function assetValue(tx, siteId, value) {
  if (value === undefined || value === null) return null;
  const id = validId(value, 'asset_id');
  if (!await tx.get(`SELECT id FROM assets
    WHERE site_id = ? AND id = ? AND archived_at IS NULL`, siteId, id)) {
    fail(404, 'Asset not found.', 'QUALITY_NCR_ASSET_NOT_FOUND');
  }
  return id;
}

// The revision must exist on this site and already be issued. A revision of
// another site is a 404 before its state is judged.
async function issuedRevision(tx, siteId, value) {
  if (value === undefined || value === null) return null;
  const id = validId(value, 'document_revision_id');
  const revision = await tx.get('SELECT id FROM document_revisions WHERE site_id = ? AND id = ?', siteId, id);
  if (!revision) fail(404, 'Document revision not found.', 'QUALITY_NCR_REVISION_NOT_FOUND');
  if (!await tx.get("SELECT 1 FROM document_revision_events WHERE revision_id = ? AND event = 'issued' LIMIT 1", id)) {
    fail(409, 'The document revision has not been issued.', 'QUALITY_NCR_REVISION_NOT_ISSUED');
  }
  return id;
}

// A registry company of another site is a 404. The name written into the NCR is
// the snapshot at the time of the act and is never rewritten later.
async function companyValue(tx, siteId, companyId, fallbackName) {
  if (companyId !== undefined && companyId !== null) {
    const id = validId(companyId, 'responsible_company_id');
    const company = await tx.get(`SELECT id, name FROM registry_companies
      WHERE site_id = ? AND id = ? AND archived_at IS NULL`, siteId, id);
    if (!company) fail(404, 'Responsible company not found.', 'QUALITY_NCR_COMPANY_NOT_FOUND');
    return { id: company.id, name: company.name };
  }
  if (fallbackName === undefined || fallbackName === null) {
    fail(400, 'responsible_company_name is required when no registry company is given.', 'VALIDATION_ERROR');
  }
  return { id: null, name: textValue(fallbackName, 'responsible_company_name', MAX_COMPANY_NAME) };
}

async function verificationCapability(db, siteId, user) {
  const member = await db.get('SELECT role FROM accessible_site_members WHERE site_id = ? AND user_id = ?',
    siteId, user.id);
  if (!member) throw notFound();
  if (WRITE_ROLES.includes(member.role)) return true;
  const permissions = await effectivePermissions(db, siteId, user);
  return permissions.includes(VERIFY_CAPABILITY);
}

async function requireVerification(db, siteId, user) {
  if (!await verificationCapability(db, siteId, user)) {
    fail(403, 'Verification permission is required.', 'FORBIDDEN');
  }
}

async function currentResponse(tx, row) {
  if (row.current_response_id == null) return null;
  return tx.get('SELECT * FROM quality_ncr_responses WHERE id = ? AND ncr_id = ?',
    row.current_response_id, row.id);
}

async function readResponses(db, id) {
  return db.all(`SELECT id, ncr_id, site_id, seq, disposition, note, technical_authorization_ref,
      response_by_id, response_at, created_at
    FROM quality_ncr_responses WHERE ncr_id = ? ORDER BY seq, id`, id);
}

async function readEvents(db, id) {
  return db.all(`SELECT id, event, actor_id, at, note, version, response_id
    FROM quality_ncr_events WHERE ncr_id = ? ORDER BY at, id`, id);
}

async function readAttachments(db, id) {
  return db.all(`SELECT * FROM attachments
    WHERE entity_type = 'quality_ncr' AND entity_id = ? ORDER BY created_at, id`, id);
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
    severity: row.severity,
    source: row.source,
    status: row.status,
    placeId: row.place_id,
    assetId: row.asset_id,
    responsibleCompanyId: row.responsible_company_id,
    responsibleCompanyName: row.responsible_company_name,
    documentRevisionId: row.document_revision_id,
    currentResponseId: row.current_response_id,
    acceptedResponseId: row.accepted_response_id,
    acceptedById: row.accepted_by_id,
    acceptedAt: iso(row.accepted_at),
    resolutionVerifiedById: row.resolution_verified_by_id,
    resolutionVerifiedAt: iso(row.resolution_verified_at),
    resolutionEvidenceNote: row.resolution_evidence_note,
    closedById: row.closed_by_id,
    closedAt: iso(row.closed_at),
    version: Number(row.version),
    createdAt: iso(row.created_at),
    createdBy: row.created_by,
    updatedAt: iso(row.updated_at),
  };
}

function publicResponse(row) {
  return {
    id: row.id,
    ncrId: row.ncr_id,
    siteId: row.site_id,
    seq: Number(row.seq),
    disposition: row.disposition,
    note: row.note,
    technicalAuthorizationRef: row.technical_authorization_ref,
    responseById: row.response_by_id,
    responseAt: iso(row.response_at),
    createdAt: iso(row.created_at),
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
    responseId: row.response_id,
  };
}

async function readNcr(db, row) {
  const [responses, events, attachments] = await Promise.all([
    readResponses(db, row.id), readEvents(db, row.id), readAttachments(db, row.id),
  ]);
  return {
    ...publicHead(row),
    responses: responses.map(publicResponse),
    events: events.map(publicEvent),
    attachments: attachments.map(publicAttachment),
  };
}

export async function createNcr(db, input = {}, user) {
  if (!user?.id) throw unauthenticated();
  const payload = inputObject(input);
  const siteId = validId(payload.site_id, 'site_id');
  const title = textValue(payload.title, 'title', MAX_TITLE);
  const description = textValue(payload.description, 'description', MAX_DESCRIPTION);
  const severity = severityValue(payload.severity);
  const source = payload.source === undefined || payload.source === null
    ? 'internal' : sourceValue(payload.source);
  const externalReference = optionalText(payload.external_reference, 'external_reference', MAX_REFERENCE);
  const placeId = payload.place_id === undefined || payload.place_id === null
    ? null : validId(payload.place_id, 'place_id');
  const assetId = payload.asset_id === undefined || payload.asset_id === null
    ? null : validId(payload.asset_id, 'asset_id');
  const companyId = payload.responsible_company_id === undefined || payload.responsible_company_id === null
    ? null : validId(payload.responsible_company_id, 'responsible_company_id');
  const revisionId = payload.document_revision_id === undefined || payload.document_revision_id === null
    ? null : validId(payload.document_revision_id, 'document_revision_id');

  try {
    return await db.transaction(async tx => {
      await lockSite(tx, siteId);
      await requireRole(tx, siteId, user, WRITE_ROLES);
      await requireModule(tx, siteId, user, 'quality');
      const place = await placeValue(tx, siteId, placeId);
      const asset = await assetValue(tx, siteId, assetId);
      const revision = await issuedRevision(tx, siteId, revisionId);
      const company = await companyValue(tx, siteId, companyId, payload.responsible_company_name);

      // One atomic statement, inside the write transaction: a concurrent create
      // either allocates the next number or waits; no read-then-max exists.
      const counter = await tx.get(`INSERT INTO quality_ncr_counters (site_id, last_number)
        VALUES (?, 1)
        ON CONFLICT (site_id) DO UPDATE SET last_number = quality_ncr_counters.last_number + 1
        RETURNING quality_ncr_counters.last_number`, siteId);
      const number = Number(counter.last_number);
      const displayNumber = `NCR-${String(number).padStart(4, '0')}`;
      const id = randomUUID();
      const at = new Date().toISOString();
      await tx.run(`INSERT INTO quality_ncrs
        (id, site_id, number, display_number, external_reference, title, description,
         severity, source, status, place_id, asset_id, responsible_company_id,
         responsible_company_name, document_revision_id, current_response_id,
         accepted_response_id, accepted_by_id, accepted_at, resolution_verified_by_id,
         resolution_verified_at, resolution_evidence_note, closed_by_id, closed_at,
         version, created_at, created_by, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, NULL, NULL, NULL,
          NULL, NULL, NULL, NULL, NULL, NULL, 1, ?, ?, ?)`,
      id, siteId, number, displayNumber, externalReference, title, description,
      severity, source, place, asset, company.id, company.name, revision, at, user.id, at);
      const after = await tx.get('SELECT * FROM quality_ncrs WHERE id = ?', id);
      await appendAuditEvent(tx, {
        entityType: 'quality_ncr', action: 'create', after, actor: user.id, at,
        note: `Created ${displayNumber}`,
      });
      return readNcr(tx, after);
    });
  } catch (error) {
    if (db.isUniqueViolation(error)) {
      fail(409, 'The NCR number was allocated concurrently.', 'QUALITY_NCR_NUMBER_EXISTS');
    }
    throw error;
  }
}

export async function listNcrs(db, siteId, user, { status, severity, placeId, assetId, limit } = {}) {
  if (!user?.id) throw unauthenticated();
  const site = validId(siteId, 'site_id');
  await requireModule(db, site, user, 'quality');
  const clauses = ['site_id = ?'], values = [site];
  if (status !== undefined && status !== null && status !== '') {
    clauses.push('status = ?'); values.push(enumValue(status, 'status', STATUSES, 'Invalid status.'));
  }
  if (severity !== undefined && severity !== null && severity !== '') {
    clauses.push('severity = ?'); values.push(severityValue(severity));
  }
  if (placeId !== undefined && placeId !== null && placeId !== '') {
    clauses.push('place_id = ?'); values.push(validId(placeId, 'place_id'));
  }
  if (assetId !== undefined && assetId !== null && assetId !== '') {
    clauses.push('asset_id = ?'); values.push(validId(assetId, 'asset_id'));
  }
  const rows = await db.all(`SELECT * FROM quality_ncrs WHERE ${clauses.join(' AND ')}
    ORDER BY created_at DESC, id DESC LIMIT ?`, ...values, limitValue(limit));
  return rows.map(publicHead);
}

export async function getNcr(db, id, user) {
  if (!user?.id) throw unauthenticated();
  const ncrId = validId(id, 'ncr id');
  const row = await findFor(db, ncrId, user.id);
  if (!row) throw notFound();
  await requireModule(db, row.site_id, user, 'quality');
  return readNcr(db, row);
}

export async function getNcrResponses(db, id, user) {
  if (!user?.id) throw unauthenticated();
  const ncrId = validId(id, 'ncr id');
  const row = await findFor(db, ncrId, user.id);
  if (!row) throw notFound();
  await requireModule(db, row.site_id, user, 'quality');
  return (await readResponses(db, ncrId)).map(publicResponse);
}

export async function updateNcr(db, id, input = {}, user) {
  if (!user?.id) throw unauthenticated();
  const ncrId = validId(id, 'ncr id');
  const payload = inputObject(input);
  const version = versionValue(payload.version);
  const title = has(payload, 'title') ? textValue(payload.title, 'title', MAX_TITLE) : undefined;
  const description = has(payload, 'description')
    ? textValue(payload.description, 'description', MAX_DESCRIPTION) : undefined;
  const severity = has(payload, 'severity') ? severityValue(payload.severity) : undefined;
  const source = has(payload, 'source') ? sourceValue(payload.source) : undefined;
  const externalReference = has(payload, 'external_reference')
    ? optionalText(payload.external_reference, 'external_reference', MAX_REFERENCE) : undefined;
  const placeProvided = has(payload, 'place_id');
  const assetProvided = has(payload, 'asset_id');
  const revisionProvided = has(payload, 'document_revision_id');
  const companyIdProvided = has(payload, 'responsible_company_id');
  const companyNameProvided = has(payload, 'responsible_company_name');
  if (![title, description, severity, source, externalReference].some(value => value !== undefined)
      && !placeProvided && !assetProvided && !revisionProvided
      && !companyIdProvided && !companyNameProvided) {
    fail(400, 'No NCR field was supplied.', 'VALIDATION_ERROR');
  }

  return db.transaction(async tx => {
    await lockSiteOfNcr(tx, ncrId);
    const row = await findFor(tx, ncrId, user.id);
    if (!row) throw notFound();
    await requireRole(tx, row.site_id, user, WRITE_ROLES);
    await requireModule(tx, row.site_id, user, 'quality');
    if (Number(row.version) !== version) throw conflict();
    if (row.status !== 'draft') {
      fail(409, 'Only a draft NCR can be edited.', 'QUALITY_NCR_LOCKED');
    }

    const place = placeProvided ? await placeValue(tx, row.site_id, payload.place_id) : row.place_id;
    const asset = assetProvided ? await assetValue(tx, row.site_id, payload.asset_id) : row.asset_id;
    const revision = revisionProvided
      ? await issuedRevision(tx, row.site_id, payload.document_revision_id) : row.document_revision_id;
    let companyId = row.responsible_company_id;
    let companyName = row.responsible_company_name;
    if (companyIdProvided) {
      if (payload.responsible_company_id === null) {
        companyId = null;
        if (companyNameProvided) {
          companyName = textValue(payload.responsible_company_name, 'responsible_company_name', MAX_COMPANY_NAME);
        }
      } else {
        const company = await companyValue(tx, row.site_id, payload.responsible_company_id, null);
        companyId = company.id;
        companyName = company.name;
      }
    } else if (companyNameProvided) {
      // A free-text name is not a registry reference.
      companyId = null;
      companyName = textValue(payload.responsible_company_name, 'responsible_company_name', MAX_COMPANY_NAME);
    }

    const at = new Date().toISOString();
    await tx.run(`UPDATE quality_ncrs
      SET title = ?, description = ?, severity = ?, source = ?, external_reference = ?,
        place_id = ?, asset_id = ?, responsible_company_id = ?, responsible_company_name = ?,
        document_revision_id = ?, version = version + 1, updated_at = ?
      WHERE id = ?`,
    title === undefined ? row.title : title,
    description === undefined ? row.description : description,
    severity === undefined ? row.severity : severity,
    source === undefined ? row.source : source,
    externalReference === undefined ? row.external_reference : externalReference,
    place, asset, companyId, companyName, revision, at, ncrId);
    const after = await tx.get('SELECT * FROM quality_ncrs WHERE id = ?', ncrId);
    await appendAuditEvent(tx, {
      entityType: 'quality_ncr', action: 'update', before: row, after, actor: user.id, at,
      note: 'Updated draft NCR',
    });
    return readNcr(tx, after);
  });
}

export async function recordNcrEvent(db, id, input = {}, user) {
  if (!user?.id) throw unauthenticated();
  const ncrId = validId(id, 'ncr id');
  const payload = inputObject(input);
  const event = eventValue(payload.event);
  const version = versionValue(payload.version);
  const note = optionalText(payload.note, 'note', MAX_NOTE);
  const disposition = event === 'response_recorded' ? dispositionValue(payload.disposition) : null;
  const technicalAuthorizationRef = event === 'response_recorded'
    ? optionalText(payload.technical_authorization_ref, 'technical_authorization_ref', MAX_REFERENCE) : null;
  const resolutionEvidenceNote = event === 'resolution_verified'
    ? textValue(payload.resolution_evidence_note, 'resolution_evidence_note', MAX_RESOLUTION_NOTE) : null;
  if (event === 'response_recorded' && note === null) {
    fail(400, 'A response note is required.', 'VALIDATION_ERROR');
  }
  if (event === 'response_recorded' && disposition === 'use_as_is' && technicalAuthorizationRef === null) {
    fail(400, 'use_as_is requires a technical authorization reference and a motivation.',
      'VALIDATION_ERROR');
  }
  if (event === 'response_recorded' && disposition === 'use_as_is' && note === null) {
    fail(400, 'use_as_is requires a motivation.', 'VALIDATION_ERROR');
  }
  if ((event === 'response_rejected' || event === 'cancelled') && note === null) {
    fail(400, 'A note is required.', 'VALIDATION_ERROR');
  }
  const responseIdInput = ['response_accepted', 'response_rejected', 'resolution_verified'].includes(event)
    && payload.response_id !== undefined && payload.response_id !== null
    ? validId(payload.response_id, 'response_id') : null;

  return db.transaction(async tx => {
    await lockSiteOfNcr(tx, ncrId);
    const row = await findFor(tx, ncrId, user.id);
    if (!row) throw notFound();
    await requireModule(tx, row.site_id, user, 'quality');
    if (Number(row.version) !== version) throw conflict();

    const at = new Date().toISOString();
    const next = {
      status: row.status,
      current_response_id: row.current_response_id,
      accepted_response_id: row.accepted_response_id,
      accepted_by_id: row.accepted_by_id,
      accepted_at: row.accepted_at,
      resolution_verified_by_id: row.resolution_verified_by_id,
      resolution_verified_at: row.resolution_verified_at,
      resolution_evidence_note: row.resolution_evidence_note,
      closed_by_id: row.closed_by_id,
      closed_at: row.closed_at,
    };
    let response = null;
    let audit = null;
    let eventResponseId = responseIdInput;

    if (event === 'issued') {
      await requireRole(tx, row.site_id, user, WRITE_ROLES);
      if (row.status !== 'draft') {
        throw invalidTransition(`A ${row.status} NCR cannot be issued.`);
      }
      if (!row.title || !row.description || !row.severity || !row.responsible_company_name) {
        fail(409, 'A title, description, severity and responsible company are required before issue.',
          'QUALITY_NCR_INCOMPLETE');
      }
      next.status = 'issued';
      audit = { entityType: 'quality_ncr', action: 'update', note: `Issued ${row.display_number}` };
    } else if (event === 'response_recorded') {
      await requireRole(tx, row.site_id, user, WRITE_ROLES);
      if (row.status !== 'issued') {
        throw invalidTransition(`A ${row.status} NCR cannot record a response.`);
      }
      const highest = await tx.get('SELECT max(seq) AS seq FROM quality_ncr_responses WHERE ncr_id = ?', ncrId);
      const seq = Number(highest?.seq ?? 0) + 1;
      const responseId = randomUUID();
      await tx.run(`INSERT INTO quality_ncr_responses
        (id, ncr_id, site_id, seq, disposition, note, technical_authorization_ref,
         response_by_id, response_at, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      responseId, ncrId, row.site_id, seq, disposition, note, technicalAuthorizationRef,
      user.id, at, at);
      response = await tx.get('SELECT * FROM quality_ncr_responses WHERE id = ?', responseId);
      next.status = 'response_recorded';
      next.current_response_id = responseId;
      eventResponseId = responseId;
      audit = {
        entityType: 'quality_ncr_response', action: 'create',
        note: `Recorded response ${seq} (${disposition})`,
      };
    } else if (event === 'response_accepted') {
      await requireVerification(tx, row.site_id, user);
      if (row.status !== 'response_recorded') {
        throw invalidTransition(`A ${row.status} NCR has no response to accept.`);
      }
      const current = await currentResponse(tx, row);
      if (!current || (responseIdInput !== null && responseIdInput !== current.id)) {
        throw invalidTransition('The response under review is not the current response.');
      }
      if (current.response_by_id === user.id) {
        fail(409, 'The author of a response cannot accept it.', 'QUALITY_NCR_SELF_ACCEPT');
      }
      next.status = 'response_accepted';
      next.accepted_response_id = current.id;
      next.accepted_by_id = user.id;
      next.accepted_at = at;
      eventResponseId = current.id;
      audit = { entityType: 'quality_ncr', action: 'update', note: `Accepted response ${current.seq}` };
    } else if (event === 'response_rejected') {
      await requireVerification(tx, row.site_id, user);
      if (row.status !== 'response_recorded') {
        throw invalidTransition(`A ${row.status} NCR has no response to reject.`);
      }
      const current = await currentResponse(tx, row);
      if (!current || (responseIdInput !== null && responseIdInput !== current.id)) {
        throw invalidTransition('The response under review is not the current response.');
      }
      // The refused response stays in history; the head returns to issued so a
      // corrected response can be submitted with the next sequence number.
      next.status = 'issued';
      next.current_response_id = null;
      eventResponseId = current.id;
      audit = { entityType: 'quality_ncr', action: 'update', note: `Rejected response ${current.seq}: ${note}` };
    } else if (event === 'resolution_verified') {
      await requireVerification(tx, row.site_id, user);
      if (row.status !== 'response_accepted') {
        throw invalidTransition(`A ${row.status} NCR cannot have its resolution verified.`);
      }
      const evidence = await tx.get(`SELECT 1 FROM attachments
        WHERE site_id = ? AND entity_type = 'quality_ncr' AND entity_id = ? LIMIT 1`, row.site_id, ncrId);
      if (!evidence) {
        fail(409, 'Resolution verification requires at least one evidence attachment.',
          'QUALITY_NCR_EVIDENCE_REQUIRED');
      }
      if (responseIdInput !== null && responseIdInput !== row.accepted_response_id) {
        throw invalidTransition('The response under review is not the accepted response.');
      }
      const accepted = row.accepted_response_id == null ? null : await tx.get(
        'SELECT response_by_id FROM quality_ncr_responses WHERE id = ?', row.accepted_response_id);
      if (accepted && accepted.response_by_id === user.id) {
        fail(409, 'The author of the accepted response cannot verify its resolution.',
          'QUALITY_NCR_SELF_VERIFY');
      }
      next.status = 'resolution_verified';
      next.resolution_verified_by_id = user.id;
      next.resolution_verified_at = at;
      next.resolution_evidence_note = resolutionEvidenceNote;
      eventResponseId = row.accepted_response_id;
      audit = { entityType: 'quality_ncr', action: 'update', note: 'Verified resolution' };
    } else if (event === 'closed') {
      await requireRole(tx, row.site_id, user, WRITE_ROLES);
      if (row.status !== 'resolution_verified') {
        throw invalidTransition(`A ${row.status} NCR cannot be closed.`);
      }
      next.status = 'closed';
      next.closed_by_id = user.id;
      next.closed_at = at;
      audit = { entityType: 'quality_ncr', action: 'update', note: 'Closed NCR' };
    } else if (event === 'cancelled') {
      await requireRole(tx, row.site_id, user, WRITE_ROLES);
      if (['closed', 'cancelled'].includes(row.status)) {
        throw invalidTransition(`A ${row.status} NCR cannot be cancelled.`);
      }
      next.status = 'cancelled';
      audit = { entityType: 'quality_ncr', action: 'update', note: `Cancelled NCR: ${note}` };
    }

    const nextVersion = Number(row.version) + 1;
    await tx.run(`INSERT INTO quality_ncr_events
      (id, ncr_id, site_id, event, actor_id, at, note, version, response_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    randomUUID(), ncrId, row.site_id, event, user.id, at, note, nextVersion,
    eventResponseId);
    await tx.run(`UPDATE quality_ncrs
      SET status = ?, current_response_id = ?, accepted_response_id = ?, accepted_by_id = ?,
        accepted_at = ?, resolution_verified_by_id = ?, resolution_verified_at = ?,
        resolution_evidence_note = ?, closed_by_id = ?, closed_at = ?,
        version = version + 1, updated_at = ?
      WHERE id = ?`,
    next.status, next.current_response_id, next.accepted_response_id, next.accepted_by_id,
    next.accepted_at, next.resolution_verified_by_id, next.resolution_verified_at,
    next.resolution_evidence_note, next.closed_by_id, next.closed_at, at, ncrId);
    const after = await tx.get('SELECT * FROM quality_ncrs WHERE id = ?', ncrId);

    // One act, one audit row. Recording a response is audited on the immutable
    // response; every other transition is an update of the NCR head.
    if (audit.entityType === 'quality_ncr_response') {
      await appendAuditEvent(tx, {
        entityType: 'quality_ncr_response', action: 'create', after: response, actor: user.id, at,
        note: audit.note,
      });
    } else {
      await appendAuditEvent(tx, {
        entityType: 'quality_ncr', action: 'update', before: row, after, actor: user.id, at,
        note: audit.note,
      });
    }
    return readNcr(tx, after);
  });
}

export async function attachNcrFile(db, ncrId, upload = {}, user, storage, key) {
  if (!user?.id) throw unauthenticated();
  const id = validId(ncrId, 'ncr id');
  const row = await findFor(db, id, user.id);
  if (!row) throw notFound();
  await requireRole(db, row.site_id, user, WRITE_ROLES);
  await requireModule(db, row.site_id, user, 'quality');
  if (['closed', 'cancelled'].includes(row.status)) throw frozen();
  inputObject(upload);
  return createAttachment(db, {
    entity_type: 'quality_ncr',
    entity_id: id,
    site_id: row.site_id,
    filename: upload.filename,
    content_type: upload.content_type,
    data_base64: upload.data_base64,
  }, user, storage, key);
}

export async function getNcrAttachment(db, ncrId, attachmentId, user, storage) {
  if (!user?.id) throw unauthenticated();
  const id = validId(ncrId, 'ncr id');
  const fileId = validId(attachmentId, 'attachment id');
  const row = await findFor(db, id, user.id);
  if (!row) throw notFound();
  await requireModule(db, row.site_id, user, 'quality');
  const file = await db.get(`SELECT id FROM attachments
    WHERE id = ? AND site_id = ? AND entity_type = 'quality_ncr' AND entity_id = ?`,
  fileId, row.site_id, id);
  if (!file) fail(404, 'Attachment not found.', 'ATTACHMENT_NOT_FOUND');
  return getAttachment(db, file.id, user, storage);
}

export async function deleteNcrAttachment(db, ncrId, attachmentId, user, storage) {
  if (!user?.id) throw unauthenticated();
  const id = validId(ncrId, 'ncr id');
  const fileId = validId(attachmentId, 'attachment id');
  const row = await findFor(db, id, user.id);
  if (!row) throw notFound();
  await requireRole(db, row.site_id, user, WRITE_ROLES);
  await requireModule(db, row.site_id, user, 'quality');
  if (['closed', 'cancelled'].includes(row.status)) throw frozen();
  const file = await db.get(`SELECT id FROM attachments
    WHERE id = ? AND site_id = ? AND entity_type = 'quality_ncr' AND entity_id = ?`,
  fileId, row.site_id, id);
  if (!file) fail(404, 'Attachment not found.', 'ATTACHMENT_NOT_FOUND');
  await deleteAttachment(db, file.id, user, storage);
}
