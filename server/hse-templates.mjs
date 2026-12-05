import { createHash, randomUUID } from 'node:crypto';
import { HSE_READ_ROLES } from '../app/hse-permissions.mjs';
import { appendAuditEvent } from './audit.mjs';
import { TEMPLATES } from './checklists.mjs';
import { requireModule } from './module-access.mjs';
import { getSite, RepositoryError, requireRole } from './repository.mjs';

const CONSULTED_ON = '2026-11-26';
const REFERENCE_STATUSES = ['VERIFICATO', 'PARZIALE', 'DA VERIFICARE'];
const SEED_REFERENCES = {
  it_lifting: ['Allegato VII', 'DA VERIFICARE'],
  it_ppe: ['Titolo III, Capo II', 'DA VERIFICARE'],
  it_scaffolding: ['Titolo IV', 'DA VERIFICARE'],
  uk_lifting: ['reg. 9', 'PARZIALE'],
  uk_lifting_accessories: ['reg. 9', 'PARZIALE'],
  uk_ppe: ['PPE at Work Regulations 1992', 'DA VERIFICARE'],
  uk_scaffolding: ['reg. 12 / Schedule 3', 'VERIFICATO'],
};
const TEMPLATE_CODE = /^[a-z][a-z0-9_]{1,63}$/;
const ITEM_CODE = /^[a-z][a-z0-9_]{0,63}$/;
const ITEM_TYPES = ['conformity', 'text', 'number', 'date', 'select', 'photo'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TEMPLATE_FIELDS = ['siteId', 'code', 'jurisdiction', 'language', 'category', 'kind', 'title',
  'reference', 'source', 'referenceStatus', 'intervalMonths', 'frequencyVerified', 'items'];
const ITEM_FIELDS = ['code', 'label', 'position', 'critical', 'itemType', 'naAllowed', 'naRequiresReason',
  'evidenceRequiredOn', 'guidance'];
const STORED_ITEM_FIELDS = 'code, position, label, item_type, critical, na_allowed, na_requires_reason, evidence_required_on, guidance';
const SUMMARY_FIELDS = `id, code, version, status, title, jurisdiction, kind, category,
  frequency_verified, frequency_interval_months AS interval_months`;
const INSPECTION_FIELDS = 'id, code, version, status, jurisdiction, content_hash, frequency_verified, frequency_interval_months';
const INSPECTION_VERSION_ORDER = "CASE status WHEN 'approved' THEN 0 WHEN 'draft' THEN 1 ELSE 2 END, version DESC";
const UNSUPPORTED_INSPECTION_JURISDICTIONS = new Set(['UK-GB', 'UK-NI']);

const fail = (status, message, code) => { throw new RepositoryError(status, message, code); };
const invalid = message => fail(400, message, 'VALIDATION_ERROR');
const invalidItems = message => fail(400, message, 'TEMPLATE_ITEMS_INVALID');
const asBoolean = value => value === true || value === 1;
const defaultLanguage = jurisdiction => jurisdiction === 'IT' ? 'it' : 'en';

function referenceEntry(source, article, status) {
  return { source, url: null, article, consulted_on: CONSULTED_ON, status };
}

function contentItem(item) {
  return {
    code: item.code,
    position: item.position,
    label: item.label,
    item_type: item.item_type,
    critical: asBoolean(item.critical),
    na_allowed: asBoolean(item.na_allowed),
    na_requires_reason: asBoolean(item.na_requires_reason),
    evidence_required_on: item.evidence_required_on,
    guidance: item.guidance,
  };
}

export function templateContentHash(template, items) {
  const { code, jurisdiction, language, scope_kind, category, kind, title, reference, source,
    references = JSON.parse(template.reference_json), intervalMonths = template.frequency_interval_months,
    frequency_verified } = template;
  const content = {
    code, jurisdiction, language, scope_kind, category, kind, title, reference, source,
    references: references.map(({ source, url, article, consulted_on, status }) =>
      ({ source, url, article, consulted_on, status })),
    intervalMonths,
    frequency_verified: asBoolean(frequency_verified),
    items: items.map(contentItem).sort((left, right) => left.position - right.position),
  };
  return createHash('sha256').update(JSON.stringify(content)).digest('hex');
}

function newItem(input, index) {
  return {
    code: input.code,
    position: input.position === undefined ? index : input.position,
    label: input.label,
    item_type: input.itemType === undefined ? 'conformity' : input.itemType,
    critical: input.critical,
    na_allowed: input.naAllowed === undefined ? true : input.naAllowed,
    na_requires_reason: input.naRequiresReason === undefined ? true : input.naRequiresReason,
    evidence_required_on: input.evidenceRequiredOn ?? null,
    guidance: input.guidance ?? null,
  };
}

async function insertVersion(tx, template, items, now, { seed = false } = {}) {
  const conflictTarget = seed ? '(id)' : '(code, version)';
  const row = await tx.get(`INSERT INTO form_templates
    (id, code, version, jurisdiction, language, scope_kind, category, kind, title, reference, source, reference_json,
      status, frequency_interval_months, frequency_verified, content_hash, supersedes_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, CASE ? WHEN 'true' THEN TRUE ELSE FALSE END, ?, ?, ?, ?)
    ON CONFLICT ${conflictTarget} DO NOTHING RETURNING *`,
  template.id, template.code, template.version, template.jurisdiction, template.language, template.scope_kind,
  template.category, template.kind, template.title, template.reference, template.source, JSON.stringify(template.references),
  template.intervalMonths, String(template.frequency_verified), templateContentHash(template, items),
  template.supersedes_id, now, now);
  if (!row) return;
  for (const item of items) {
    await tx.run(`INSERT INTO form_template_items (id, template_id, ${STORED_ITEM_FIELDS}) VALUES (?, ?, ?, ?, ?, ?,
      CASE ? WHEN 'true' THEN TRUE ELSE FALSE END, CASE ? WHEN 'true' THEN TRUE ELSE FALSE END,
      CASE ? WHEN 'true' THEN TRUE ELSE FALSE END, ?, ?)`,
    `${row.id}_${item.code}`, row.id, item.code, item.position, item.label, item.item_type, String(item.critical),
    String(item.na_allowed), String(item.na_requires_reason), item.evidence_required_on, item.guidance);
  }
  return row;
}

async function ensureTemplateCode(tx, code, now) {
  await tx.run(`INSERT INTO form_template_codes (code, created_at) VALUES (?, ?)
    ON CONFLICT (code) DO NOTHING`, code, now);
}

export async function seedTemplateCatalogue(db) {
  await db.transaction(async tx => {
    const now = new Date().toISOString();
    for (const entry of TEMPLATES) {
      const [article, status] = SEED_REFERENCES[entry.code];
      const template = {
        ...entry,
        id: `tpl_${entry.code}_v1`,
        version: 1,
        supersedes_id: null,
        language: defaultLanguage(entry.jurisdiction),
        scope_kind: 'inspection',
        frequency_verified: false,
        references: [referenceEntry(entry.reference, article, status)],
      };
      await ensureTemplateCode(tx, entry.code, now);
      await insertVersion(tx, template, entry.items.map(newItem), now, { seed: true });
    }
  });
  return await backfillInspectionTemplates(db);
}

// Shared by the backfill and the legacy CLI. The surrounding query supplies
// the inspection and template aliases and determines the candidate templates.
export const exactInspectionSnapshotSql = `
  (SELECT COUNT(*) FROM hse_inspection_items AS answer WHERE answer.inspection_id = inspection.id)
    = (SELECT COUNT(*) FROM form_template_items AS item WHERE item.template_id = template.id)
  AND NOT EXISTS (
    SELECT 1 FROM hse_inspection_items AS answer
    WHERE answer.inspection_id = inspection.id
      AND NOT EXISTS (
        SELECT 1 FROM form_template_items AS item
        WHERE item.template_id = template.id AND item.code = answer.item_code
          AND item.label = answer.label AND item.position = answer.position
      )
  )`;

export async function backfillInspectionTemplates(db) {
  return await db.transaction(async tx => {
    const linked = await tx.run(`UPDATE hse_inspections AS inspection
      SET template_id = template.id, template_code = template.code, template_version = template.version,
        template_content_hash = template.content_hash, frequency_verified = FALSE
      FROM hse_assets AS asset
      JOIN sites AS site ON site.id = asset.site_id
      JOIN form_templates AS template ON template.code = asset.template_code
        AND template.jurisdiction = COALESCE(site.jurisdiction_code, site.jurisdiction)
        AND template.version = 1 AND template.id = 'tpl_' || template.code || '_v1'
      WHERE inspection.template_id IS NULL AND inspection.asset_id = asset.id AND inspection.site_id = site.id
        AND ${exactInspectionSnapshotSql}`);
    const filled = await tx.run(`UPDATE hse_inspection_items AS answer
      SET critical = item.critical
      FROM hse_inspections AS inspection
      JOIN form_template_items AS item ON item.template_id = inspection.template_id
      WHERE answer.critical IS NULL AND answer.inspection_id = inspection.id AND answer.item_code = item.code`);
    const { count: unlinkedInspections } = await tx.get(
      'SELECT COUNT(*) AS count FROM hse_inspections WHERE template_id IS NULL');
    const { count: unmatchedItems } = await tx.get(`SELECT COUNT(*) AS count FROM hse_inspection_items AS answer
      JOIN hse_inspections AS inspection ON inspection.id = answer.inspection_id
      WHERE answer.critical IS NULL AND inspection.template_id IS NOT NULL`);
    return {
      inspectionsLinked: linked.rowCount,
      itemsBackfilled: filled.rowCount,
      anomalies: { unlinkedInspections: Number(unlinkedInspections), unmatchedItems: Number(unmatchedItems) },
    };
  });
}

// Startup backfill reports two different things, and they deserve different
// levels. An inspection whose snapshot does not match a template exactly is
// historic data: linking it would rewrite what was actually answered, so it is
// left alone and simply counted. An item on a linked inspection with no
// template counterpart is a real inconsistency and stays a warning.
export function backfillSummary(backfill = {}) {
  const unlinked = Number(backfill?.anomalies?.unlinkedInspections ?? 0);
  const unmatched = Number(backfill?.anomalies?.unmatchedItems ?? 0);
  if (unmatched > 0) {
    return { level: 'warn', message: `HSE backfill: ${unmatched} items on linked inspections have no template match.` };
  }
  if (unlinked > 0) {
    return { level: 'info', message: `HSE backfill: ${unlinked} inspections keep their original snapshot (no exact template match).` };
  }
  return null;
}

function validSiteId(value, user) {
  if (!user?.id) fail(401, 'Authentication required.', 'AUTH_REQUIRED');
  if (typeof value !== 'string' || !UUID.test(value)) invalid('siteId must be a UUID.');
  return value.toLowerCase();
}

async function templateRole(db, siteId, user, roles = HSE_READ_ROLES) {
  await requireRole(db, siteId, user, roles);
  await requireModule(db, siteId, user, 'hse');
}

async function withOwnerSite(db, siteId, user, write) {
  return await db.transaction(async tx => {
    await templateRole(tx, siteId, user, ['owner']);
    await tx.run('UPDATE sites SET id = id WHERE id = ?', siteId);
    await templateRole(tx, siteId, user, ['owner']);
    return await write(tx, await getSite(tx, siteId));
  });
}

function templateView(row, items, { summary = false } = {}) {
  const { reference_json, frequency_interval_months, content_hash, supersedes_id,
    approved_by_id, approved_at, created_at, updated_at, ...template } = row;
  return {
    ...template,
    ...(summary ? {} : { content_hash, supersedes_id, approved_by_id, approved_at, created_at, updated_at }),
    references: JSON.parse(reference_json),
    draft: row.status === 'draft',
    frequency_verified: asBoolean(row.frequency_verified),
    intervalMonths: frequency_interval_months,
    items: items.map(contentItem).sort((left, right) => left.position - right.position),
  };
}

async function readItems(db, id) {
  return await db.all(`SELECT ${STORED_ITEM_FIELDS} FROM form_template_items WHERE template_id = ? ORDER BY position`, id);
}

async function findVersion(db, id, jurisdiction) {
  const row = await db.get('SELECT * FROM form_templates WHERE id = ? AND jurisdiction = ?', id, jurisdiction);
  if (!row) fail(404, 'Inspection template not found.', 'TEMPLATE_NOT_FOUND');
  return row;
}

async function inspectionVersionForSite(db, code, siteId, columns) {
  if (typeof code !== 'string' || !TEMPLATE_CODE.test(code)) invalid('Invalid templateCode.');
  const { jurisdiction } = await getSite(db, siteId);
  const row = await db.get(`SELECT ${columns} FROM form_templates WHERE code = ?
    ORDER BY CASE WHEN jurisdiction = ? THEN 0 ELSE 1 END, ${INSPECTION_VERSION_ORDER} LIMIT 1`, code, jurisdiction);
  if (!row) fail(404, 'Inspection template code not found.', 'TEMPLATE_NOT_FOUND');
  if (row.jurisdiction !== jurisdiction) {
    fail(400, 'Template jurisdiction must match the site.', 'TEMPLATE_JURISDICTION_MISMATCH');
  }
  if (UNSUPPORTED_INSPECTION_JURISDICTIONS.has(jurisdiction)) {
    fail(400, 'Inspection templates are unavailable in the site jurisdiction.', 'TEMPLATE_JURISDICTION_UNSUPPORTED');
  }
  if (row.status === 'retired') fail(409, 'No active version for this template code.', 'TEMPLATE_UNAVAILABLE');
  return row;
}

async function exactInspectionVersion(db, code, siteId, { templateId = null, templateVersion = null }) {
  const { jurisdiction } = await getSite(db, siteId);
  const row = templateId !== null
    ? await db.get(`SELECT ${INSPECTION_FIELDS} FROM form_templates WHERE id = ?`, templateId)
    : await db.get(`SELECT ${INSPECTION_FIELDS} FROM form_templates WHERE code = ? AND version = CAST(? AS BIGINT)`, code, templateVersion);
  if (!row || row.jurisdiction !== jurisdiction || UNSUPPORTED_INSPECTION_JURISDICTIONS.has(jurisdiction)) {
    fail(409, 'The requested inspection template version is unavailable.', 'TEMPLATE_VERSION_UNAVAILABLE');
  }
  if (row.code !== code) fail(400, 'Template code must match the asset.', 'TEMPLATE_CODE_MISMATCH');
  if (!['approved', 'draft'].includes(row.status) || (templateVersion !== null && row.version !== templateVersion)) {
    fail(409, 'The requested inspection template version is unavailable.', 'TEMPLATE_VERSION_UNAVAILABLE');
  }
  return row;
}

export async function resolveTemplateForInspection(db, code, siteId, pin) {
  const { frequency_interval_months, jurisdiction, ...row } = pin
    ? await exactInspectionVersion(db, code, siteId, pin)
    : await inspectionVersionForSite(db, code, siteId, INSPECTION_FIELDS);
  return {
    ...row,
    frequency_verified: asBoolean(row.frequency_verified),
    intervalMonths: frequency_interval_months,
    items: (await readItems(db, row.id)).map(contentItem),
  };
}

function summaryView(row) {
  return { ...row, frequency_verified: asBoolean(row.frequency_verified) };
}

export async function templateSummaryForSite(db, code, siteId) {
  return summaryView(await inspectionVersionForSite(db, code, siteId, SUMMARY_FIELDS));
}

async function listVersions(db, jurisdiction, columns, order) {
  return await db.all(`SELECT ${columns} FROM (
      SELECT form_templates.*, ROW_NUMBER() OVER (PARTITION BY code ORDER BY ${order}) AS selection_rank
      FROM form_templates WHERE jurisdiction = ? AND status <> 'retired'
    ) AS ranked WHERE selection_rank = 1 ORDER BY code`, jurisdiction);
}

export async function listTemplateSummariesForSite(db, siteId) {
  const { jurisdiction } = await getSite(db, siteId);
  if (UNSUPPORTED_INSPECTION_JURISDICTIONS.has(jurisdiction)) return [];
  return (await listVersions(db, jurisdiction, SUMMARY_FIELDS, INSPECTION_VERSION_ORDER)).map(summaryView);
}

export async function listTemplatesForSite(db, siteId, user, { forInspection = false } = {}) {
  siteId = validSiteId(siteId, user);
  await templateRole(db, siteId, user);
  const { jurisdiction } = await getSite(db, siteId);
  if (forInspection && UNSUPPORTED_INSPECTION_JURISDICTIONS.has(jurisdiction)) return { jurisdiction, templates: [] };
  const rows = await listVersions(db, jurisdiction, '*', forInspection ? INSPECTION_VERSION_ORDER : 'version DESC');
  const templates = [];
  for (const { selection_rank, ...row } of rows) {
    templates.push(templateView(row, await readItems(db, row.id), { summary: true }));
  }
  return { jurisdiction, templates };
}

export async function getTemplate(db, id, siteId, user) {
  siteId = validSiteId(siteId, user);
  await templateRole(db, siteId, user);
  const { jurisdiction } = await getSite(db, siteId);
  const row = await findVersion(db, id, jurisdiction);
  return templateView(row, await readItems(db, row.id));
}

function knownFields(input, allowed, reject) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) reject('Expected an object.');
  const unknown = Object.keys(input).find(key => !allowed.includes(key));
  if (unknown !== undefined) reject(`Unknown field: ${unknown}.`);
}

const validText = value => typeof value === 'string' && value.isWellFormed() && !value.includes('\0');
const nonEmptyText = value => validText(value) && value.trim().length > 0;

function validatedItems(input) {
  if (!Array.isArray(input) || input.length < 1 || input.length > 50) invalidItems('Expected 1 to 50 template items.');
  const items = Array.from(input, (entry, index) => {
    knownFields(entry, ITEM_FIELDS, invalidItems);
    const item = newItem(entry, index);
    if (typeof item.code !== 'string' || !ITEM_CODE.test(item.code) || !nonEmptyText(item.label) ||
        !Number.isInteger(item.position) || item.position < 0 || item.position > 2147483647 ||
        !ITEM_TYPES.includes(item.item_type) || typeof item.critical !== 'boolean' ||
        typeof item.na_allowed !== 'boolean' || typeof item.na_requires_reason !== 'boolean' ||
        (item.evidence_required_on !== null && !validText(item.evidence_required_on)) ||
        (item.guidance !== null && !validText(item.guidance))) {
      invalidItems(`Invalid template item at index ${index}.`);
    }
    return item;
  });
  if (new Set(items.map(item => item.code)).size !== items.length ||
      new Set(items.map(item => item.position)).size !== items.length) {
    invalidItems('Template item codes and positions must be unique.');
  }
  return items;
}

export async function createTemplate(db, input, user) {
  const siteId = validSiteId(input?.siteId, user);
  knownFields(input, TEMPLATE_FIELDS, invalid);
  return await withOwnerSite(db, siteId, user, async (tx, site) => {
    const { code, category, kind, title, reference, source, intervalMonths,
      language = site.content_language ?? defaultLanguage(site.jurisdiction),
      referenceStatus = 'DA VERIFICARE', frequencyVerified = false } = input;
    if (typeof code !== 'string' || !TEMPLATE_CODE.test(code)) {
      fail(400, 'Invalid template code.', 'TEMPLATE_CODE_INVALID');
    }
    if (Object.hasOwn(input, 'jurisdiction') && input.jurisdiction !== site.jurisdiction) {
      fail(400, 'Template jurisdiction must match the site.', 'TEMPLATE_JURISDICTION_MISMATCH');
    }
    if (![category, kind, title, reference, source].every(nonEmptyText)) {
      invalid('Category, kind, title, reference and source must be non-empty text.');
    }
    if (language !== 'it' && language !== 'en') invalid('Language must be it or en.');
    if (!Number.isInteger(intervalMonths) || intervalMonths < 1 || intervalMonths > 120) {
      invalid('intervalMonths must be an integer from 1 to 120.');
    }
    if (!REFERENCE_STATUSES.includes(referenceStatus)) invalid('Invalid referenceStatus.');
    if (typeof frequencyVerified !== 'boolean') invalid('frequencyVerified must be a boolean.');
    const items = validatedItems(input.items);
    const content = {
      id: randomUUID(), code, category, kind, title, reference, source, language, intervalMonths,
      jurisdiction: site.jurisdiction, scope_kind: 'inspection', frequency_verified: frequencyVerified,
      references: [referenceEntry(source, reference, referenceStatus)],
    };
    // The code lock serializes version allocation and status changes across sites.
    await ensureTemplateCode(tx, code, new Date().toISOString());
    await tx.run('UPDATE form_template_codes SET code = code WHERE code = ?', code);
    for (;;) {
      const previous = await tx.get('SELECT id, version, jurisdiction FROM form_templates WHERE code = ? ORDER BY version DESC LIMIT 1', code);
      if (previous && previous.jurisdiction !== site.jurisdiction) {
        fail(409, 'Template code belongs to another jurisdiction.', 'TEMPLATE_JURISDICTION_MISMATCH');
      }
      const now = new Date().toISOString();
      const row = await insertVersion(tx, {
        ...content, version: (previous?.version ?? 0) + 1, supersedes_id: previous?.id ?? null,
      }, items, now);
      if (!row) continue;
      await appendAuditEvent(tx, {
        entityType: 'hse_inspection_template', action: 'create', after: { ...row, site_id: siteId },
        actor: user.id, at: now,
      });
      return templateView(row, items);
    }
  });
}

async function changeTemplateStatus(db, id, siteId, user, status, partialReferenceConfirmed = false) {
  siteId = validSiteId(siteId, user);
  return await withOwnerSite(db, siteId, user, async (tx, site) => {
    await tx.run(`UPDATE form_template_codes SET code = code WHERE code = (
      SELECT code FROM form_templates WHERE id = ? AND jurisdiction = ?
    )`, id, site.jurisdiction);
    const before = await findVersion(tx, id, site.jurisdiction);
    const approving = status === 'approved';
    if (approving ? before.status !== 'draft' : before.status === 'retired') {
      fail(409, approving ? 'Only draft templates can be approved.' : 'Template is already retired.', 'TEMPLATE_IMMUTABLE');
    }
    let note;
    if (approving) {
      const { version: latestVersion } = await tx.get(`SELECT MAX(version) AS version FROM form_templates
        WHERE code = ? AND status <> 'retired'`, before.code);
      if (before.version !== latestVersion) {
        fail(409, 'Only the latest non-retired version can be approved.', 'TEMPLATE_NOT_APPROVABLE');
      }
      if (!asBoolean(before.frequency_verified)) {
        fail(409, 'Approval requires a verified inspection frequency.', 'TEMPLATE_NOT_APPROVABLE');
      }
      const references = JSON.parse(before.reference_json);
      if (!references.length || references.some(({ status }) => !['VERIFICATO', 'PARZIALE'].includes(status))) {
        fail(409, 'Approval requires every reference to be VERIFICATO or PARZIALE.', 'TEMPLATE_NOT_APPROVABLE');
      }
      if (references.some(({ status }) => status === 'PARZIALE')) {
        if (partialReferenceConfirmed !== true) {
          fail(409, 'Confirm the cited extract is what this template uses.', 'TEMPLATE_NOT_APPROVABLE');
        }
        note = 'Owner confirmed that the template uses the cited extract.';
      }
    }
    const now = new Date().toISOString();
    const after = approving
      ? await tx.get(`UPDATE form_templates SET status = 'approved', approved_by_id = ?, approved_at = ?, updated_at = ?
          WHERE id = ? AND status = 'draft' RETURNING *`, user.id, now, now, id)
      : await tx.get(`UPDATE form_templates SET status = 'retired', updated_at = ?
          WHERE id = ? AND status = ? RETURNING *`, now, id, before.status);
    if (!after) fail(409, 'Template status changed. Read the current version before retrying.', 'TEMPLATE_IMMUTABLE');
    await appendAuditEvent(tx, {
      entityType: 'hse_inspection_template', action: 'update', before, after: { ...after, site_id: siteId },
      actor: user.id, at: now, note,
    });
    return templateView(after, await readItems(tx, id));
  });
}

export function approveTemplate(db, id, siteId, user, { partialReferenceConfirmed = false } = {}) {
  return changeTemplateStatus(db, id, siteId, user, 'approved', partialReferenceConfirmed);
}

export function retireTemplate(db, id, siteId, user) {
  return changeTemplateStatus(db, id, siteId, user, 'retired');
}
