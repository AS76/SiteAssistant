import { appendAuditEvent } from './audit.mjs';
import { requireModule } from './module-access.mjs';
import { fail, invalid, text, uuid, validateInput } from './place-asset-scope.mjs';
import { createReconciliation } from './reconciliation.mjs';
import { RepositoryError, requireRole } from './repository.mjs';
import { createReconciledPerson, normalizeLabel } from './site-registry.mjs';

const managers = ['owner', 'editor'];
const fieldName = 'person';

function slotFor(field) {
  if (field !== fieldName) invalid('Unknown workforce attribution field.');
}

async function authorize(db, site, user, roles) {
  try {
    // Operation-specific requirements can narrow, but never widen, manager access.
    const intersection = roles.filter(role => managers.includes(role));
    if (!intersection.length) fail(403, 'WORKFORCE_FORBIDDEN', 'Insufficient access for workforce attribution.');
    // Named workforce rows and registry attribution are restricted to managers.
    await requireRole(db, site, user, intersection);
    await requireModule(db, site, user, 'workforce_names');
    await requireModule(db, site, user, 'registry');
  } catch (error) {
    if (error instanceof RepositoryError) {
      if (error.status === 403) fail(403, 'WORKFORCE_FORBIDDEN', 'Insufficient access for workforce attribution.');
      if (error.status === 404) fail(404, 'WORKFORCE_SITE_NOT_FOUND', 'Workforce site not found.');
    }
    throw error;
  }
}

async function source({ tx, site, module }, { recordId, field }) {
  slotFor(field);
  // Applied receipts keep the source revision distinct after compensation removes its link.
  const row = await tx.get(`SELECT e.employee_no, e.first_name, e.last_name, e.company, e.team, e.supervisor,
      e.source_entity_key_id, l.person_id AS link_id, l.person_label AS link_label,
      l.source_entity_key_id AS link_source_identity,
      (SELECT CAST(count(*) AS INTEGER) FROM reconciliation_items r
       WHERE r.site_id = e.site_id AND r.module = ? AND r.record_id = e.id AND r.field = ?
         AND r.applied_at IS NOT NULL) AS attribution_revision
    FROM employees e
    LEFT JOIN workforce_person_links l ON l.site_id = e.site_id AND l.employee_id = e.id
    WHERE e.site_id = ? AND e.id = ?`, module, field, site, recordId);
  if (!row) return null;
  const { link_id, link_label, link_source_identity, ...snapshot } = row;
  // A null identity is a known-unknown, not a different identity; a real replacement always
  // introduces a concrete key that no longer matches.
  const currentLink = link_id && link_source_identity === snapshot.source_entity_key_id;
  return { ...snapshot, field, link: currentLink ? { id: link_id, label: link_label } : null };
}

async function candidates({ tx, site }, { first_name, last_name }) {
  const label = [first_name, last_name].filter(value => value?.trim()).join(' ').trim();
  const key = normalizeLabel(label);
  if (!key) return { total: 0, records: [] };
  const prefix = key.replace(/[!%_]/g, character => '!' + character) + '%';
  const rows = await tx.all(`SELECT id, name, revision, CAST(count(*) OVER () AS INTEGER) AS total
    FROM registry_people WHERE site_id = ? AND archived_at IS NULL
      AND (search_name = ? OR search_name LIKE ? ESCAPE '!')
    ORDER BY CASE WHEN search_name = ? THEN 0 ELSE 1 END, search_name, id LIMIT 50`, site, key, prefix, key);
  return { total: rows[0]?.total ?? 0, records: rows.map(({ id, name, revision }) => ({ id, name, revision })) };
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
  invalid('Choose an explicit workforce attribution decision.');
}

async function exactNameExists({ tx, site }, name) {
  return await tx.get(`SELECT 1 FROM registry_people
    WHERE site_id = ? AND search_name = ? AND archived_at IS NULL LIMIT 1`, site, normalizeLabel(name));
}

async function findTarget({ tx, site }, id) {
  return await tx.get(`SELECT id, name, revision FROM registry_people
    WHERE site_id = ? AND id = ? AND archived_at IS NULL`, site, id);
}

async function prepare(ctx, decision) {
  if (decision.action === 'unresolved') return null;
  if (decision.action === 'create') {
    if (await exactNameExists(ctx, decision.name)) {
      fail(409, 'WORKFORCE_PERSON_AMBIGUOUS', 'An active registry person with this name already exists.');
    }
    return { name: decision.name };
  }
  const target = await findTarget(ctx, decision.id);
  if (!target) fail(404, 'WORKFORCE_PERSON_NOT_FOUND', 'Active registry person not found on this site.');
  if (target.revision !== decision.revision) fail(409, 'RECONCILIATION_STALE', 'The selected registry person changed.');
  return target;
}

async function apply(ctx, { recordId, field }, batchId, snapshot, decision, target) {
  const { tx, site, at, user } = ctx;
  slotFor(field);
  let record;
  if (decision.action === 'create') {
    if (await exactNameExists(ctx, target.name)) return { status: 'conflicting', code: 'WORKFORCE_PERSON_AMBIGUOUS' };
    record = await createReconciledPerson(ctx, { name: target.name, reason: decision.reason });
  } else {
    record = await findTarget(ctx, target.id);
    if (!record || record.revision !== target.revision) {
      return { status: 'conflicting', code: 'WORKFORCE_PERSON_CHANGED' };
    }
  }
  const { id, name, revision } = record;
  if (snapshot.link?.id === id && snapshot.link.label === name) return { status: 'matched' };
  await tx.run(`INSERT INTO workforce_person_links
    (site_id, employee_id, source_namespace, source_employee_no, source_entity_key_id, person_id, person_label,
      fact_date, person_attributed_at, person_batch_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (site_id, employee_id) DO UPDATE SET
      source_namespace = excluded.source_namespace, source_employee_no = excluded.source_employee_no,
      source_entity_key_id = excluded.source_entity_key_id,
      person_id = excluded.person_id, person_label = excluded.person_label, fact_date = excluded.fact_date,
      person_attributed_at = excluded.person_attributed_at, person_batch_id = excluded.person_batch_id`,
  site, recordId, 'planning-workbook', snapshot.employee_no, snapshot.source_entity_key_id,
  id, name, at.slice(0, 10), at, batchId);
  const before = { id: recordId, site_id: site, person_id: snapshot.link?.id ?? null,
    person_label: snapshot.link?.label ?? null };
  const after = { ...before, person_id: id, person_label: name };
  await appendAuditEvent(tx, { entityType: 'workforce_person_link', action: 'update', before, after,
    actor: user.id, at, note: { action: 'attribution_applied', batchId, slot: field } });
  return { status: 'applied', target: { id, name, revision } };
}

async function compensate({ tx, site }, { recordId, field }, batchId) {
  slotFor(field);
  const link = await tx.get(`SELECT person_id, person_batch_id FROM workforce_person_links
    WHERE site_id = ? AND employee_id = ?`, site, recordId);
  if (link?.person_batch_id !== batchId || !link.person_id) {
    return { status: 'conflicting', code: 'WORKFORCE_PERSON_SUPERSEDED' };
  }
  await tx.run('DELETE FROM workforce_person_links WHERE site_id = ? AND employee_id = ?', site, recordId);
  return { status: 'compensated' };
}

export const workforcePersonReconciliation = createReconciliation('workforce', {
  batchReaders: managers,
  authorize, source, candidates, validateDecision, prepare, apply, compensate,
});
