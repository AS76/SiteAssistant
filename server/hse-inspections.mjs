import { HSE_READ_ROLES, HSE_WRITE_ROLES } from '../app/hse-permissions.mjs';
import { inspectionSuggestion } from '../app/domain.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { DEMO_ROLE, RepositoryError, requireRole, REVIEW_ROLES } from './repository.mjs';
import { moduleAllowed, requireModule } from './module-access.mjs';
import { appendAuditEvent } from './audit.mjs';
import { resolveTemplateForInspection } from './hse-templates.mjs';
import { idempotentResponse } from './idempotency.mjs';
import { scopedReference, validateInput } from './place-asset-scope.mjs';

const COLUMNS = `id, site_id, asset_id, CAST(performed_on AS TEXT) AS performed_on,
  performed_by, performer_role, mode, outcome, notes, CAST(next_due_on AS TEXT) AS next_due_on,
  hse_event_id, created_at, updated_at, computed_outcome, declared_outcome, outcome_source, template_status,
  template_id, template_code, template_version, template_content_hash, frequency_verified, place_id, installed_asset_id,
  status, revision, supersedes_id, superseded_by_id, submitted_by_id, submitted_at, reviewed_by_id, reviewed_at, closed_at`;
const CONTEXT_COLUMNS = `place.name AS place_name, place.kind AS place_kind,
  asset.name AS installed_asset_name, asset.status AS installed_asset_status, asset.tag AS installed_asset_tag`;
const CONTEXT_JOINS = `LEFT JOIN places AS place ON place.id = inspection.place_id AND place.site_id = inspection.site_id
  LEFT JOIN assets AS asset ON asset.id = inspection.installed_asset_id AND asset.site_id = inspection.site_id`;
const ATTRIBUTION_COLUMNS = `adoption.enabled AS attribution_enabled, link.person_id, link.person_label,
  link.company_id, link.company_label`;
const ATTRIBUTION_JOINS = `LEFT JOIN reconciliation_adoptions AS adoption
    ON adoption.site_id = inspection.site_id AND adoption.module = 'hse_inspections' AND adoption.enabled
  LEFT JOIN hse_inspection_links AS link ON link.site_id = adoption.site_id AND link.inspection_id = inspection.id`;
const RESULTS = ['ok', 'not_ok', 'na', 'not_verified'];
const TRANSITIONS = {
  submitted: { from: [], roles: HSE_READ_ROLES },
  reviewed: { from: ['submitted'], roles: REVIEW_ROLES, requiresNote: true },
  closed: { from: ['reviewed'], roles: REVIEW_ROLES },
  reopened: { from: ['closed'], roles: HSE_WRITE_ROLES, requiresNote: true },
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail = (status, message, code) => { throw new RepositoryError(status, message, code); };
const invalid = message => fail(400, message, 'VALIDATION_ERROR');

function requireUser(user) {
  if (!user?.id) fail(401, 'Authentication required.', 'UNAUTHENTICATED');
}

function validId(value, field) {
  if (typeof value !== 'string' || !uuid.test(value)) invalid(`${field} must be a UUID.`);
  return value.toLowerCase();
}

function text(value, field) {
  if (value == null) return null;
  if (typeof value !== 'string') invalid(`${field} must be a string.`);
  return value.trim() || null;
}

function choice(value, values, field) {
  if (!values.includes(value)) invalid(`Invalid ${field}.`);
  return value;
}

function date(value, field) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value) || value.startsWith('0000')) {
    invalid(`${field} must be a valid YYYY-MM-DD date.`);
  }
  const parsed = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    invalid(`${field} must be a valid YYYY-MM-DD date.`);
  }
  return value;
}

function addMonths(value, months) {
  const parsed = new Date(`${value}T00:00:00Z`);
  const day = parsed.getUTCDate();
  parsed.setUTCDate(1);
  parsed.setUTCMonth(parsed.getUTCMonth() + months);
  const lastDay = new Date(parsed);
  lastDay.setUTCMonth(lastDay.getUTCMonth() + 1, 0);
  parsed.setUTCDate(Math.min(day, lastDay.getUTCDate()));
  return date(parsed.toISOString().slice(0, 10), 'nextDueOn');
}

async function inspectionRole(db, siteId, user, roles = HSE_READ_ROLES) {
  const role = await requireRole(db, siteId, user, roles);
  await requireModule(db, siteId, user, 'hse');
  return role;
}

async function lockInspectionSite(tx, siteId, user) {
  await inspectionRole(tx, siteId, user, HSE_WRITE_ROLES);
  // Use the same lock order as asset edits and membership/module changes.
  await tx.run('UPDATE sites SET id = id WHERE id = ?', siteId);
  await inspectionRole(tx, siteId, user, HSE_WRITE_ROLES);
}

async function findAsset(db, siteId, assetId) {
  const asset = await db.get(`SELECT id, name, code, template_code FROM hse_assets
    WHERE id = ? AND site_id = ? AND deleted_at IS NULL`, assetId, siteId);
  if (!asset) fail(404, 'Asset not found.', 'ASSET_NOT_FOUND');
  return asset;
}

async function inspectionContext(tx, siteId, user, placeId, installedAssetId) {
  let place = null, installed_asset = null;
  if (placeId !== null) {
    const row = await tx.get('SELECT id, site_id, name, kind, archived_at FROM places WHERE id = ?', placeId);
    const { id, name, kind, archived_at } = await scopedReference(tx, row, siteId, user, 'Place');
    if (archived_at !== null) fail(409, 'The place is archived.', 'PLACE_ARCHIVED');
    place = { id, name, kind };
  }
  if (installedAssetId !== null) {
    const row = await tx.get('SELECT id, site_id, name, status, tag, archived_at FROM assets WHERE id = ?', installedAssetId);
    const { id, name, status, tag, archived_at } = await scopedReference(tx, row, siteId, user, 'Installed asset');
    if (archived_at !== null) fail(409, 'The asset is archived.', 'ASSET_ARCHIVED');
    installed_asset = { id, name, status, tag };
  }
  return { place, installed_asset };
}

function normalizeAnswers(input) {
  if (!Array.isArray(input)) fail(400, 'Every template item is required exactly once.', 'INSPECTION_ITEMS_INCOMPLETE');
  return input.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) invalid('Invalid inspection item.');
    if (typeof item.code !== 'string') fail(400, 'Unknown inspection item code.', 'INSPECTION_ITEMS_UNKNOWN');
    return { code: item.code, result: item.result == null || item.result === '' ? null : choice(item.result, RESULTS, 'result'),
      note: text(item.note, 'note') };
  }).sort((a, b) => a.code.localeCompare(b.code));
}

function snapshotItems(input, template) {
  const codes = new Set(template.items.map(item => item.code));
  const submitted = new Map();
  for (const item of input) {
    if (!codes.has(item.code)) fail(400, 'Unknown inspection item code.', 'INSPECTION_ITEMS_UNKNOWN');
    if (submitted.has(item.code)) fail(400, 'Every template item is required exactly once.', 'INSPECTION_ITEMS_INCOMPLETE');
    submitted.set(item.code, item);
  }
  if (submitted.size !== codes.size) fail(400, 'Every template item is required exactly once.', 'INSPECTION_ITEMS_INCOMPLETE');
  return template.items.map(({ code, label, critical, position, na_allowed, na_requires_reason, evidence_required_on }) => {
    const { result, note } = submitted.get(code);
    if (result === 'na' && na_allowed === false) {
      fail(400, 'Not applicable is not allowed for this checklist item.', 'INSPECTION_NA_NOT_ALLOWED');
    }
    return { code, label, critical, position, na_requires_reason, evidence_required_on, result, note };
  });
}

function inspectionView({ place_name, place_kind, installed_asset_name, installed_asset_status, installed_asset_tag,
  attribution_enabled, person_id, person_label, company_id, company_label, ...row }, canReadAttribution) {
  return {
    ...row,
    frequency_verified: Boolean(row.frequency_verified),
    place: place_name == null ? null : { id: row.place_id, name: place_name, kind: place_kind },
    installed_asset: installed_asset_name == null ? null : { id: row.installed_asset_id, name: installed_asset_name,
      status: installed_asset_status, tag: installed_asset_tag },
    ...(attribution_enabled && canReadAttribution ? {
      person_attribution: person_id == null ? null : { id: person_id, label: person_label },
      company_attribution: company_id == null ? null : { id: company_id, label: company_label },
    } : {}),
  };
}

function itemView({ evidence_required_on, ...row }) {
  const evidence_required = evidence_required_on?.split(/[\s,]+/).includes(row.result) ?? false;
  return { ...row, critical: row.critical === null ? null : Boolean(row.critical),
    evidence_required, evidence_missing: evidence_required && row.evidence_attachment_id === null };
}

async function readInspectionItems(db, filter, ...values) {
  const rows = await db.all(`SELECT item.*, template_item.evidence_required_on FROM hse_inspection_items AS item
    JOIN hse_inspections AS inspection ON inspection.id = item.inspection_id
    LEFT JOIN form_template_items AS template_item
      ON template_item.template_id = inspection.template_id AND template_item.code = item.item_code
    WHERE ${filter} ORDER BY item.position`, ...values);
  return rows.map(itemView);
}

function normalizeInspection(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid('Expected a JSON object.');
  const siteId = validId(input.siteId, 'siteId');
  const assetId = validId(input.assetId, 'assetId');
  const placeId = input.placeId == null ? null : validId(input.placeId, 'placeId');
  const installedAssetId = input.installedAssetId == null ? null : validId(input.installedAssetId, 'installedAssetId');
  const performedOn = date(input.performedOn, 'performedOn');
  const performedBy = text(input.performedBy, 'performedBy');
  if (!performedBy || performedBy.length > 200) invalid('performedBy must contain between 1 and 200 characters.');
  const performerRole = text(input.performerRole, 'performerRole');
  const mode = choice(input.mode, ['internal', 'external'], 'mode');
  const declaredOutcome = choice(input.outcome, ['pass', 'pass_with_notes', 'fail'], 'outcome');
  const notes = text(input.notes, 'notes');
  // nextOn is accepted as an alias for nextDueOn; explicit null is not omission.
  if (Object.hasOwn(input, 'nextDueOn') && Object.hasOwn(input, 'nextOn') && input.nextDueOn !== input.nextOn) {
    invalid('Conflicting nextDueOn and nextOn values.');
  }
  const suppliedDue = Object.hasOwn(input, 'nextDueOn') || Object.hasOwn(input, 'nextOn');
  const nextDueOn = suppliedDue ? date(Object.hasOwn(input, 'nextDueOn') ? input.nextDueOn : input.nextOn, 'nextDueOn') : null;
  const templateId = Object.hasOwn(input, 'templateId') ? text(input.templateId, 'templateId') : null;
  const templateVersion = Object.hasOwn(input, 'templateVersion') ? input.templateVersion : null;
  if (Object.hasOwn(input, 'templateId') && (!templateId || !templateId.isWellFormed() || templateId.includes('\0'))) {
    invalid('Invalid templateId.');
  }
  if (Object.hasOwn(input, 'templateVersion') && (!Number.isSafeInteger(templateVersion) || templateVersion < 1)) {
    invalid('templateVersion must be a positive integer.');
  }
  const pin = templateId !== null || templateVersion !== null ? { templateId, templateVersion } : null;
  return { siteId, assetId, placeId, installedAssetId, performedOn, performedBy, performerRole, mode,
    declaredOutcome, notes, nextDueOn, pin, answers: normalizeAnswers(input.items) };
}

export async function createInspection(db, input, user) {
  return (await createInspectionResponse(db, input, user)).body;
}

export async function createInspectionResponse(db, input, user, key) {
  requireUser(user);
  const normalized = normalizeInspection(input);
  const { siteId, assetId, placeId, installedAssetId, performedOn, performedBy, performerRole, mode,
    declaredOutcome, notes, nextDueOn: suppliedDue, pin, answers } = normalized;
  const requestHash = key === undefined ? undefined : createHash('sha256')
    .update(JSON.stringify([user.id, normalized])).digest('hex');
  const authorizeReplay = () => db.transaction(async tx => {
    await lockInspectionSite(tx, siteId, user);
    await findAsset(tx, siteId, assetId);
  });
  return await idempotentResponse(db, { route: 'POST /api/hse/inspections', key, requestHash, status: 201, authorizeReplay }, async tx => {
    await lockInspectionSite(tx, siteId, user);
    await tx.run('UPDATE hse_assets SET id = id WHERE id = ? AND site_id = ? AND deleted_at IS NULL', assetId, siteId);
    const asset = await findAsset(tx, siteId, assetId);
    const template = await resolveTemplateForInspection(tx, asset.template_code, siteId, pin);
    const context = await inspectionContext(tx, siteId, user, placeId, installedAssetId);
    const items = snapshotItems(answers, template);
    const { outcome: computedOutcome, reasons } = inspectionSuggestion(items);
    if (reasons.some(reason => reason.code === 'INSPECTION_ITEMS_INCOMPLETE')) {
      fail(400, 'Every template item must have a result.', 'INSPECTION_ITEMS_INCOMPLETE');
    }
    if (reasons.some(reason => reason.code === 'INSPECTION_NA_NOTE_REQUIRED')) {
      fail(400, 'Every not-applicable item requires a note.', 'INSPECTION_NA_NOTE_REQUIRED');
    }
    if (declaredOutcome !== computedOutcome) {
      fail(400, 'The declared outcome contradicts the checklist outcome.', 'OUTCOME_CONTRADICTS_ITEMS');
    }
    const nextDueOn = suppliedDue ?? addMonths(performedOn, template.intervalMonths);
    const id = randomUUID(), now = new Date().toISOString();
    const row = await tx.get(`INSERT INTO hse_inspections
      (id, site_id, asset_id, performed_on, performed_by, performer_role, mode, outcome, notes, next_due_on,
        created_at, updated_at, computed_outcome, declared_outcome, outcome_source, template_status,
        template_id, template_code, template_version, template_content_hash, frequency_verified, place_id, installed_asset_id,
        status, revision, submitted_by_id, submitted_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'computed', ?, ?, ?, ?, ?,
        ${template.frequency_verified ? 'TRUE' : 'FALSE'}, ?, ?, 'submitted', 1, ?, ?) RETURNING ${COLUMNS}`,
    id, siteId, assetId, performedOn, performedBy, performerRole, mode, computedOutcome, notes, nextDueOn,
    now, now, computedOutcome, declaredOutcome, template.status, template.id, template.code, template.version,
    template.content_hash, placeId, installedAssetId, user.id, now);
    const storedItems = [];
    for (const item of items) {
      const storedItem = await tx.get(`INSERT INTO hse_inspection_items
        (id, inspection_id, item_code, label, result, note, position, critical)
        VALUES (?, ?, ?, ?, ?, ?, ?, ${item.critical ? 'TRUE' : 'FALSE'}) RETURNING *`,
      randomUUID(), id, item.code, item.label, item.result, item.note, item.position);
      storedItems.push(itemView({ ...storedItem, evidence_required_on: item.evidence_required_on }));
    }
    await appendAuditEvent(tx, { entityType: 'hse_inspection', action: 'create', after: row, actor: user.id, at: now });
    return { ...row, frequency_verified: Boolean(row.frequency_verified), ...context, items: storedItems, asset };
  });
}

export async function listInspections(db, { siteId, assetId } = {}, user) {
  requireUser(user);
  const site = validId(siteId, 'siteId');
  const role = await inspectionRole(db, site, user);
  const values = [site];
  let filter = 'inspection.site_id = ?';
  if (assetId != null) {
    const asset = validId(assetId, 'assetId');
    await findAsset(db, site, asset);
    filter += ' AND inspection.asset_id = ?';
    values.push(asset);
  }
  const rows = await db.all(`SELECT inspection.*, ${CONTEXT_COLUMNS}, ${ATTRIBUTION_COLUMNS}
    FROM (SELECT ${COLUMNS} FROM hse_inspections AS inspection WHERE ${filter}) AS inspection
    ${CONTEXT_JOINS} ${ATTRIBUTION_JOINS}
    ORDER BY inspection.performed_on DESC, inspection.created_at DESC, inspection.id DESC`, ...values);
  if (!rows.length) return [];
  const canReadAttribution = role !== DEMO_ROLE && rows.some(row => row.attribution_enabled)
    && await moduleAllowed(db, site, user, 'registry');
  const items = new Map(rows.map(row => [row.id, []]));
  for (const item of await readInspectionItems(db, filter, ...values)) {
    items.get(item.inspection_id)?.push(item);
  }
  return rows.map(row => ({ ...inspectionView(row, canReadAttribution), items: items.get(row.id) }));
}

export async function getInspection(db, id, user) {
  requireUser(user);
  const row = await db.get(`SELECT inspection.*, ${CONTEXT_COLUMNS}, ${ATTRIBUTION_COLUMNS}
    FROM (SELECT ${COLUMNS} FROM hse_inspections WHERE id = ?) AS inspection
    ${CONTEXT_JOINS} ${ATTRIBUTION_JOINS}`, validId(id, 'id'));
  if (!row) fail(404, 'Inspection not found.', 'INSPECTION_NOT_FOUND');
  const role = await inspectionRole(db, row.site_id, user);
  const canReadAttribution = role !== DEMO_ROLE && row.attribution_enabled && await moduleAllowed(db, row.site_id, user, 'registry');
  // Historical inspections remain readable after an asset is soft-deleted.
  const asset = await db.get('SELECT id, name, code, template_code FROM hse_assets WHERE id = ?', row.asset_id);
  const items = await readInspectionItems(db, 'inspection.id = ?', row.id);
  return { ...inspectionView(row, canReadAttribution), items, asset };
}

async function reopenInspection(tx, inspection, user, at, note) {
  const id = randomUUID();
  const successor = await tx.get(`INSERT INTO hse_inspections
    (id, site_id, asset_id, performed_on, performed_by, performer_role, mode, outcome, notes, next_due_on,
     created_at, updated_at, computed_outcome, declared_outcome, outcome_source, template_status,
     template_id, template_code, template_version, template_content_hash, frequency_verified, place_id, installed_asset_id,
     status, revision, supersedes_id, submitted_by_id, submitted_at)
    SELECT ?, site_id, asset_id, performed_on, performed_by, performer_role, mode, outcome, notes, next_due_on,
      ?, ?, computed_outcome, declared_outcome, outcome_source, template_status,
      template_id, template_code, template_version, template_content_hash, frequency_verified, place_id, installed_asset_id,
      'submitted', revision + 1, id, ?, ?
    FROM hse_inspections WHERE id = ? RETURNING ${COLUMNS}`, id, at, at, user.id, at, inspection.id);
  const items = await tx.all('SELECT id FROM hse_inspection_items WHERE inspection_id = ?', inspection.id);
  for (const item of items) {
    await tx.run(`INSERT INTO hse_inspection_items
      (id, inspection_id, item_code, label, result, note, position, critical, evidence_attachment_id)
      SELECT ?, ?, item_code, label, result, note, position, critical, evidence_attachment_id
      FROM hse_inspection_items WHERE id = ?`, randomUUID(), id, item.id);
  }
  const previous = await tx.get(`UPDATE hse_inspections SET status = 'reopened', superseded_by_id = ?, updated_at = ?
    WHERE id = ? RETURNING ${COLUMNS}`, id, at, inspection.id);
  await appendAuditEvent(tx, { entityType: 'hse_inspection', action: 'update',
    before: inspection, after: previous, actor: user.id, at });
  await appendAuditEvent(tx, { entityType: 'hse_inspection', action: 'create', after: successor, actor: user.id, at, note });
  return id;
}

export async function transitionInspection(db, id, input, user) {
  requireUser(user);
  id = validId(id, 'id');
  validateInput(input, ['to', 'note']);
  const to = choice(input.to, Object.keys(TRANSITIONS), 'to');
  const { from, roles, requiresNote } = TRANSITIONS[to];
  if (input.note !== undefined && typeof input.note !== 'string') invalid('note must be valid text.');
  const note = input.note === undefined ? null : input.note.trim();
  if (note?.length > 2000) invalid('note must be at most 2000 characters.');

  return db.transaction(async tx => {
    // Use the site lock shared by evidence writes, finding creation and module changes.
    await tx.run('UPDATE sites SET name = name WHERE id = (SELECT site_id FROM hse_inspections WHERE id = ?)', id);
    // Read the committed inspection status only after acquiring its row lock.
    await tx.run('UPDATE hse_inspections SET id = id WHERE id = ?', id);
    const inspection = await tx.get(`SELECT ${COLUMNS} FROM hse_inspections WHERE id = ?`, id);
    if (!inspection) fail(404, 'Inspection not found.', 'INSPECTION_NOT_FOUND');
    await inspectionRole(tx, inspection.site_id, user, roles);

    if (to === inspection.status && to !== 'reopened') return getInspection(tx, id, user);
    if (!from.includes(inspection.status)) {
      fail(409, `Transition from ${inspection.status} to ${to} is not allowed.`, 'INVALID_TRANSITION');
    }
    if (requiresNote && !note) invalid('note is required.');
    if (to === 'reviewed' && inspection.submitted_by_id === user.id) {
      fail(409, 'The person who submitted the inspection cannot review it.', 'SELF_REVIEW_FORBIDDEN');
    }
    if (to === 'closed' && await tx.get(`SELECT 1 FROM inspection_findings WHERE inspection_id = ?
      AND status IN ('open', 'actioned', 'corrected') LIMIT 1`, id)) {
      fail(409, 'The inspection has unresolved findings.', 'FINDINGS_OPEN');
    }

    const at = new Date().toISOString();
    if (to === 'reopened') return getInspection(tx, await reopenInspection(tx, inspection, user, at, note), user);

    const after = to === 'reviewed'
      ? await tx.get(`UPDATE hse_inspections SET status = 'reviewed', reviewed_by_id = ?, reviewed_at = ?, updated_at = ?
        WHERE id = ? RETURNING ${COLUMNS}`, user.id, at, at, id)
      : await tx.get(`UPDATE hse_inspections SET status = 'closed', closed_at = ?, updated_at = ?
        WHERE id = ? RETURNING ${COLUMNS}`, at, at, id);
    await appendAuditEvent(tx, { entityType: 'hse_inspection', action: 'update',
      before: inspection, after, actor: user.id, at, note });
    return getInspection(tx, id, user);
  });
}

export async function getInspectionHistory(db, id, user) {
  const inspection = await getInspection(db, id, user);
  const history = await db.all(`SELECT * FROM audit_events
    WHERE site_id = ? AND entity_type = 'hse_inspection' AND entity_id = ? ORDER BY at, id`,
  inspection.site_id, inspection.id);
  return { inspection, history };
}

export async function linkInspectionEvidence(db, id, input, user) {
  requireUser(user);
  id = validId(id, 'id');
  validateInput(input, ['items']);
  if (!Array.isArray(input.items) || !input.items.length) invalid('items must be a non-empty array.');
  const links = new Map();
  for (const entry of input.items) {
    validateInput(entry, ['code', 'attachmentId']);
    const { code, attachmentId } = entry;
    if (typeof code !== 'string' || !code.trim() || links.has(code)) invalid('Expected unique inspection item codes.');
    links.set(code, validId(attachmentId, 'attachmentId'));
  }

  return db.transaction(async tx => {
    const inspection = await tx.get('SELECT site_id FROM hse_inspections WHERE id = ?', id);
    if (!inspection) fail(404, 'Inspection not found.', 'INSPECTION_NOT_FOUND');
    const { site_id } = inspection;
    await lockInspectionSite(tx, site_id, user);
    const detail = await getInspection(tx, id, user);
    const items = new Map(detail.items.map(item => [item.item_code, item]));
    const before = [], after = [];
    for (const [code, attachmentId] of links) {
      const item = items.get(code);
      if (!item) fail(400, 'Unknown inspection item code.', 'INSPECTION_ITEMS_UNKNOWN');
      const attachment = await tx.get('SELECT site_id, entity_type, entity_id FROM attachments WHERE id = ?', attachmentId);
      if (!attachment) fail(404, 'Attachment not found.', 'ATTACHMENT_NOT_FOUND');
      if (attachment.site_id !== site_id) fail(403, 'Attachment belongs to another site.', 'ATTACHMENT_SITE_MISMATCH');
      if (attachment.entity_type !== 'hse_inspection' || attachment.entity_id !== id) {
        fail(422, 'Attachment must belong to this inspection.', 'ATTACHMENT_ENTITY_MISMATCH');
      }
      if (attachmentId === item.evidence_attachment_id) continue;
      before.push({ code, evidence_attachment_id: item.evidence_attachment_id });
      after.push({ code, evidence_attachment_id: attachmentId });
      await tx.run('UPDATE hse_inspection_items SET evidence_attachment_id = ? WHERE id = ?', attachmentId, item.id);
    }
    if (!after.length) return detail;
    await appendAuditEvent(tx, { entityType: 'hse_inspection', action: 'update', actor: user.id,
      before: { id, site_id, item_evidence: before }, after: { id, site_id, item_evidence: after } });
    return getInspection(tx, id, user);
  });
}
