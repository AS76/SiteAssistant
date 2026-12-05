import { appendAuditEvent } from './audit.mjs';
import { requireModule } from './module-access.mjs';
import { fail, invalid, text, uuid, validateInput } from './place-asset-scope.mjs';
import { createReconciliation } from './reconciliation.mjs';
import { RepositoryError, requireRole } from './repository.mjs';
import { createReconciledCompany, createReconciledPerson, createReconciledTeam, normalizeLabel } from './site-registry.mjs';
import { latestSourceVersion, sourceRevision, WORKFORCE_SOURCE_NAMESPACE } from './workforce-source.mjs';

const managers = ['owner', 'editor'];

// A single restricted bridge with three independent slots. The person slot
// already existed; company and crew use the same review, revision and
// compensation contract so a label is never linked by similarity alone.
const slots = {
  person: {
    table: 'workforce_person_links',
    registry: 'registry_people',
    audit: 'workforce_person_link',
    create: createReconciledPerson,
    label: row => [row.first_name, row.last_name]
      .filter(value => typeof value === 'string' && value.trim()).join(' ').trim(),
  },
  company: {
    table: 'workforce_company_links',
    registry: 'registry_companies',
    audit: 'workforce_company_link',
    create: createReconciledCompany,
    label: row => typeof row.company === 'string' ? row.company.trim() : '',
  },
  team: {
    table: 'workforce_team_links',
    registry: 'registry_teams',
    audit: 'workforce_team_link',
    create: createReconciledTeam,
    label: row => typeof row.team === 'string' ? row.team.trim() : '',
  },
};

function slotFor(field) {
  if (!Object.hasOwn(slots, field)) invalid('Unknown workforce attribution field.');
  return slots[field];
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

function snapshotFromRow(row) {
  return {
    employee_no: row.employee_no,
    first_name: row.first_name,
    last_name: row.last_name,
    company: row.company,
    team: row.team,
    supervisor: row.supervisor,
    source_entity_key_id: row.source_entity_key_id,
    version_revision: row.version_revision ?? null,
    attribution_revision: row.attribution_revision ?? 0,
  };
}

async function source({ tx, site, module }, { recordId, field }) {
  const slot = slotFor(field);
  // Applied receipts keep the source revision distinct after compensation removes its link.
  // The attribution counter is monotonic because rollback retains applied_at: a fresh
  // decision after compensation never reproduces a revision the unique index already holds.
  const row = await tx.get(`SELECT e.employee_no, e.first_name, e.last_name, e.company, e.team, e.supervisor,
      e.source_entity_key_id, v.source_revision AS version_revision,
      (SELECT CAST(count(*) AS INTEGER) FROM reconciliation_items r
       WHERE r.site_id = e.site_id AND r.module = ? AND r.record_id = e.id AND r.field = ?
         AND r.applied_at IS NOT NULL) AS attribution_revision,
      p.person_id AS person_link_id, p.person_label AS person_link_label,
      p.source_revision AS person_link_revision, p.source_entity_key_id AS person_link_identity,
      c.company_id AS company_link_id, c.company_label AS company_link_label,
      c.source_revision AS company_link_revision, c.source_entity_key_id AS company_link_identity,
      t.team_id AS team_link_id, t.team_label AS team_link_label,
      t.source_revision AS team_link_revision, t.source_entity_key_id AS team_link_identity
    FROM employees e
    LEFT JOIN workforce_person_links p ON p.site_id = e.site_id AND p.employee_id = e.id
    LEFT JOIN workforce_company_links c ON c.site_id = e.site_id AND c.employee_id = e.id
    LEFT JOIN workforce_team_links t ON t.site_id = e.site_id AND t.employee_id = e.id
    LEFT JOIN workforce_source_versions v ON v.site_id = e.site_id AND v.employee_id = e.id AND v.closed_at IS NULL
    WHERE e.site_id = ? AND e.id = ?`, module, field, site, recordId);
  let snapshot, disappeared = false, link;
  if (row) {
    snapshot = snapshotFromRow(row);
    link = {
      id: row[`${field}_link_id`], label: row[`${field}_link_label`],
      revision: row[`${field}_link_revision`], identity: row[`${field}_link_identity`],
    };
  } else {
    // A promotion may delete the replaceable row. The versioned ledger keeps
    // the last operational identity so drift and disappearance stay visible.
    const version = await latestSourceVersion(tx, site, recordId);
    if (!version) return null;
    disappeared = true;
    const applied = await tx.get(`SELECT CAST(count(*) AS INTEGER) AS attribution_revision
      FROM reconciliation_items r WHERE r.site_id = ? AND r.module = ? AND r.record_id = ?
        AND r.field = ? AND r.applied_at IS NOT NULL`, site, module, recordId, field);
    snapshot = snapshotFromRow({
      employee_no: version.source_employee_no, first_name: version.first_name, last_name: version.last_name,
      company: version.company, team: version.team, supervisor: null,
      source_entity_key_id: version.source_entity_key_id, version_revision: version.source_revision,
      attribution_revision: applied.attribution_revision,
    });
    link = await tx.get(`SELECT * FROM ${slot.table} WHERE site_id = ? AND employee_id = ?`, site, recordId);
    link = link ? {
      id: link[`${field}_id`], label: link[`${field}_label`],
      revision: link.source_revision, identity: link.source_entity_key_id,
    } : {};
  }
  // A null identity is a known-unknown, not a different identity; a real replacement always
  // introduces a concrete key that no longer matches. A vanished employee is never "matched".
  const currentLink = !disappeared && link.id && link.identity === snapshot.source_entity_key_id
    && (!link.revision || !snapshot.version_revision || link.revision === snapshot.version_revision);
  const result = {
    ...snapshot,
    field,
    original: slot.label(snapshot) || null,
    disappeared,
    link: currentLink ? { id: link.id, label: link.label } : null,
  };
  if (disappeared && link.id) result.previousLink = { id: link.id, label: link.label };
  return result;
}

async function candidates({ tx, site }, source) {
  const key = normalizeLabel(slotFor(source.field).label(source));
  if (!key) return { total: 0, records: [] };
  const prefix = key.replace(/[!%_]/g, character => '!' + character) + '%';
  const rows = await tx.all(`SELECT id, name, revision, CAST(count(*) OVER () AS INTEGER) AS total
    FROM ${slotFor(source.field).registry} WHERE site_id = ? AND archived_at IS NULL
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

async function exactNameExists({ tx, site }, { field }, name) {
  return await tx.get(`SELECT 1 FROM ${slotFor(field).registry}
    WHERE site_id = ? AND search_name = ? AND archived_at IS NULL LIMIT 1`, site, normalizeLabel(name));
}

async function findTarget({ tx, site }, { field }, id) {
  return await tx.get(`SELECT id, name, revision FROM ${slotFor(field).registry}
    WHERE site_id = ? AND id = ? AND archived_at IS NULL`, site, id);
}

async function prepare(ctx, decision, source) {
  if (decision.action === 'unresolved') return null;
  if (decision.action === 'create') {
    if (await exactNameExists(ctx, source, decision.name)) {
      fail(409, 'WORKFORCE_PERSON_AMBIGUOUS', 'An active registry record with this name already exists.');
    }
    return { name: decision.name };
  }
  const target = await findTarget(ctx, source, decision.id);
  if (!target) fail(404, 'WORKFORCE_PERSON_NOT_FOUND', 'Active registry record not found on this site.');
  if (target.revision !== decision.revision) fail(409, 'RECONCILIATION_STALE', 'The selected registry record changed.');
  return target;
}

async function apply(ctx, { recordId, field }, batchId, snapshot, decision, target) {
  const { tx, site, at, user } = ctx;
  const slot = slotFor(field);
  if (snapshot.disappeared) return { status: 'conflicting', code: 'WORKFORCE_SOURCE_DISAPPEARED' };
  let record;
  if (decision.action === 'create') {
    if (await exactNameExists(ctx, { field }, target.name)) return { status: 'conflicting', code: 'WORKFORCE_PERSON_AMBIGUOUS' };
    record = await slot.create(ctx, { name: target.name, reason: decision.reason });
  } else {
    record = await findTarget(ctx, { field }, target.id);
    if (!record || record.revision !== target.revision) {
      return { status: 'conflicting', code: 'WORKFORCE_PERSON_CHANGED' };
    }
  }
  const { id, name, revision } = record;
  if (snapshot.link?.id === id && snapshot.link.label === name) return { status: 'matched' };
  const revisionOfSource = snapshot.version_revision ?? sourceRevision(snapshot);
  const before = { id: recordId, site_id: site, [`${field}_id`]: snapshot.link?.id ?? null,
    [`${field}_label`]: snapshot.link?.label ?? null };
  const after = { ...before, [`${field}_id`]: id, [`${field}_label`]: name };
  await tx.run(`INSERT INTO ${slot.table}
    (site_id, employee_id, source_namespace, source_employee_no, source_entity_key_id, source_revision,
      ${field}_id, ${field}_label, fact_date, ${field}_attributed_at, ${field}_batch_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (site_id, employee_id) DO UPDATE SET
      source_namespace = excluded.source_namespace, source_employee_no = excluded.source_employee_no,
      source_entity_key_id = excluded.source_entity_key_id, source_revision = excluded.source_revision,
      ${field}_id = excluded.${field}_id, ${field}_label = excluded.${field}_label, fact_date = excluded.fact_date,
      ${field}_attributed_at = excluded.${field}_attributed_at, ${field}_batch_id = excluded.${field}_batch_id`,
  site, recordId, WORKFORCE_SOURCE_NAMESPACE, snapshot.employee_no, snapshot.source_entity_key_id,
  revisionOfSource, id, name, at.slice(0, 10), at, batchId);
  await appendAuditEvent(tx, { entityType: slot.audit, action: 'update', before, after,
    actor: user.id, at, note: { action: 'attribution_applied', batchId, slot: field } });
  return { status: 'applied', target: { id, name, revision } };
}

async function compensate({ tx, site }, { recordId, field }, batchId) {
  const slot = slotFor(field);
  const link = await tx.get(`SELECT ${field}_id AS target_id, ${field}_batch_id AS batch_id
    FROM ${slot.table} WHERE site_id = ? AND employee_id = ?`, site, recordId);
  if (link?.batch_id !== batchId || !link.target_id) {
    return { status: 'conflicting', code: 'WORKFORCE_PERSON_SUPERSEDED' };
  }
  await tx.run(`DELETE FROM ${slot.table} WHERE site_id = ? AND employee_id = ?`, site, recordId);
  return { status: 'compensated' };
}

export const workforcePersonReconciliation = createReconciliation('workforce', {
  batchReaders: managers,
  authorize, source, candidates, validateDecision, prepare, apply, compensate,
});
