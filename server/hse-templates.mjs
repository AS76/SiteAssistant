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

export async function listTemplatesForSite(db, siteId, user) {
  siteId = validSiteId(siteId, user);
  await templateRole(db, siteId, user);
  const { jurisdiction } = await getSite(db, siteId);
  const rows = await db.all(`SELECT template.* FROM form_templates template
    JOIN (
      SELECT code, MAX(version) AS version FROM form_templates
      WHERE jurisdiction = ? AND status <> 'retired' GROUP BY code
    ) latest ON latest.code = template.code AND latest.version = template.version
    ORDER BY template.code`, jurisdiction);
  const templates = [];
  for (const row of rows) templates.push(templateView(row, await readItems(db, row.id), { summary: true }));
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
