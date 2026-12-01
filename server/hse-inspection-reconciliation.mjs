import { appendAuditEvent } from './audit.mjs';
import { requireModule } from './module-access.mjs';
import { fail, invalid, text, uuid, validateInput } from './place-asset-scope.mjs';
import { createReconciliation } from './reconciliation.mjs';
import { RepositoryError, requireRole } from './repository.mjs';
import { createReconciledCompany, createReconciledPerson, normalizeLabel } from './site-registry.mjs';

const slots = {
  performer_person: { kind: 'person', table: 'registry_people', create: createReconciledPerson },
  performer_company: { kind: 'company', table: 'registry_companies', create: createReconciledCompany },
};

function slotFor(field) {
  if (!Object.hasOwn(slots, field)) invalid('Unknown HSE inspection attribution field.');
  return slots[field];
}

async function authorize(db, site, user, roles) {
  try {
    await requireRole(db, site, user, roles);
    await requireModule(db, site, user, 'hse');
    await requireModule(db, site, user, 'registry');
  } catch (error) {
    if (error instanceof RepositoryError) {
      if (error.status === 403) fail(403, 'HSE_INSPECTION_FORBIDDEN', 'Insufficient access for HSE inspection attribution.');
      if (error.status === 404) fail(404, 'HSE_INSPECTION_NOT_FOUND', 'Inspection site not found.');
    }
    throw error;
  }
}

async function source({ tx, site, module }, { recordId, field }) {
  const { kind } = slotFor(field);
  // Applied receipts keep a slot's revision distinct even after compensation clears its link.
  const row = await tx.get(`SELECT i.performed_by, i.performer_role, i.mode, CAST(i.performed_on AS TEXT) AS performed_on,
      a.name AS asset_label, l.${kind}_id AS link_id, l.${kind}_label AS link_label,
      (SELECT CAST(count(*) AS INTEGER) FROM reconciliation_items r
       WHERE r.site_id = i.site_id AND r.module = ? AND r.record_id = i.id AND r.field = ?
         AND r.applied_at IS NOT NULL) AS attribution_revision
    FROM hse_inspections i
    LEFT JOIN hse_assets a ON a.site_id = i.site_id AND a.id = i.asset_id
    LEFT JOIN hse_inspection_links l ON l.site_id = i.site_id AND l.inspection_id = i.id
    WHERE i.site_id = ? AND i.id = ?`, module, field, site, recordId);
  if (!row) return null;
  const { link_id, link_label, ...snapshot } = row;
  return { ...snapshot, field, link: link_id ? { id: link_id, label: link_label } : null };
}

async function candidates({ tx, site }, { field, performed_by }) {
  const { kind, table } = slotFor(field);
  const key = normalizeLabel(performed_by.trim());
  if (!key) return { total: 0, records: [] };
  const prefix = key.replace(/[!%_]/g, character => '!' + character) + '%';
  const rows = await tx.all(`SELECT id, name, revision, CAST(count(*) OVER () AS INTEGER) AS total
    FROM ${table} WHERE site_id = ? AND archived_at IS NULL
      AND (search_name = ? OR search_name LIKE ? ESCAPE '!')
    ORDER BY CASE WHEN search_name = ? THEN 0 ELSE 1 END, search_name, id LIMIT 50`, site, key, prefix, key);
  return { total: rows[0]?.total ?? 0, records: rows.map(({ id, name, revision }) => ({ id, name, revision, kind })) };
}

function validateDecision(input, { field }) {
  slotFor(field);
  validateInput(input, ['action', 'id', 'revision', 'name', 'reason']);
  const { action } = input;
  if (action === 'unresolved') {
    validateInput(input, ['action', 'reason']);
    return { action, reason: text(input.reason, 'reason', { max: 2000 }) };
  }
  if (action === 'create') {
    validateInput(input, ['action', 'name', 'reason']);
    return { action, name: text(input.name, 'name', { max: 120 }), reason: text(input.reason, 'reason', { max: 2000 }) };
  }
  if (action === 'link') {
    validateInput(input, ['action', 'id', 'revision']);
    const id = uuid(input.id, 'id');
    if (!Number.isSafeInteger(input.revision) || input.revision < 1) invalid('revision must be a positive integer.');
    return { action, id, revision: input.revision };
  }
  invalid('Choose an explicit HSE inspection attribution decision.');
}

async function exactNameExists({ tx, site }, { table }, name) {
  return await tx.get(`SELECT 1 FROM ${table} WHERE site_id = ? AND search_name = ? AND archived_at IS NULL LIMIT 1`,
    site, normalizeLabel(name));
}

async function findTarget({ tx, site }, { table }, id) {
  return await tx.get(`SELECT id, name, revision FROM ${table} WHERE site_id = ? AND id = ? AND archived_at IS NULL`,
    site, id);
}

async function prepare(ctx, decision, { field }) {
  const slot = slotFor(field);
  if (decision.action === 'unresolved') return null;
  if (decision.action === 'create') {
    if (await exactNameExists(ctx, slot, decision.name)) {
      fail(409, 'HSE_ATTRIBUTION_AMBIGUOUS', 'An active registry record with this name already exists.');
    }
    return { name: decision.name };
  }
  const target = await findTarget(ctx, slot, decision.id);
  if (!target) fail(404, 'HSE_ATTRIBUTION_TARGET_NOT_FOUND', 'Active registry record not found on this site.');
  if (target.revision !== decision.revision) fail(409, 'RECONCILIATION_STALE', 'The selected registry record changed.');
  return target;
}

async function apply(ctx, { recordId, field }, batchId, snapshot, decision, target) {
  const { tx, site, at, user } = ctx;
  const slot = slotFor(field);
  let record;
  if (decision.action === 'create') {
    if (await exactNameExists(ctx, slot, target.name)) return { status: 'conflicting', code: 'HSE_ATTRIBUTION_AMBIGUOUS' };
    record = await slot.create(ctx, { name: target.name, reason: decision.reason });
  } else {
    record = await findTarget(ctx, slot, target.id);
    if (!record || record.revision !== target.revision) return { status: 'conflicting', code: 'HSE_ATTRIBUTION_TARGET_CHANGED' };
  }
  const { id, name, revision } = record;
  if (snapshot.link?.id === id && snapshot.link.label === name) return { status: 'matched' };
  const { kind } = slot;
  await tx.run(`INSERT INTO hse_inspection_links
    (site_id, inspection_id, ${kind}_id, ${kind}_label, ${kind}_attributed_at, ${kind}_batch_id, fact_date)
    VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (site_id, inspection_id) DO UPDATE SET
      ${kind}_id = excluded.${kind}_id, ${kind}_label = excluded.${kind}_label,
      ${kind}_attributed_at = excluded.${kind}_attributed_at, ${kind}_batch_id = excluded.${kind}_batch_id,
      fact_date = excluded.fact_date`,
  site, recordId, id, name, at, batchId, snapshot.performed_on);
  const inspection = { id: recordId, site_id: site };
  await appendAuditEvent(tx, { entityType: 'hse_inspection', action: 'update',
    before: inspection, after: inspection, actor: user.id, at, note: { action: 'attribution_applied', batchId, slot: field } });
  return { status: 'applied', target: { id, name, revision } };
}

async function compensate({ tx, site }, { recordId, field }, batchId) {
  const { kind } = slotFor(field);
  const link = await tx.get(`SELECT person_id, company_id, person_batch_id, company_batch_id
    FROM hse_inspection_links WHERE site_id = ? AND inspection_id = ?`, site, recordId);
  if (link?.[`${kind}_batch_id`] !== batchId || !link[`${kind}_id`]) {
    return { status: 'conflicting', code: 'HSE_ATTRIBUTION_SUPERSEDED' };
  }
  const other = kind === 'person' ? 'company_id' : 'person_id';
  if (link[other]) {
    await tx.run(`UPDATE hse_inspection_links SET ${kind}_id = NULL, ${kind}_label = NULL,
      ${kind}_attributed_at = NULL, ${kind}_batch_id = NULL WHERE site_id = ? AND inspection_id = ?`,
    site, recordId);
  } else {
    await tx.run('DELETE FROM hse_inspection_links WHERE site_id = ? AND inspection_id = ?', site, recordId);
  }
  return { status: 'compensated' };
}

export const hseInspectionAttribution = createReconciliation('hse_inspections', {
  batchReaders: ['owner', 'editor', 'verifier', 'viewer'],
  authorize, source, candidates, validateDecision, prepare, apply, compensate,
});
