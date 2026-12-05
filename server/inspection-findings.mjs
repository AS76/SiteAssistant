import { createHash, randomUUID } from 'node:crypto';
import { HSE_READ_ROLES, HSE_WRITE_ROLES } from '../app/hse-permissions.mjs';
import { appendAuditEvent } from './audit.mjs';
import { createHseEventInTransaction, HSE_MANUAL_TYPES, HSE_SEVERITIES } from './hse.mjs';
import { idempotentResponse } from './idempotency.mjs';
import { moduleAllowed, requireModule } from './module-access.mjs';
import { fail, invalid, requireUser, validateInput, uuid } from './place-asset-scope.mjs';
import { createTask, requireRole, REVIEW_ROLES } from './repository.mjs';

const KINDS = ['observation', 'non_conformity', 'immediate_danger', 'recommendation', 'to_verify'];
const FINDING_FIELDS = ['siteId', 'inspectionId', 'itemCode', 'kind', 'description', 'severity', 'stopWorkDeclared',
  'task', 'taskId', 'deviationId', 'hseEvent', 'hseEventId'];
const TASK_FIELDS = ['title', 'executor', 'verifier', 'dueDate', 'priority', 'area', 'company', 'executorId', 'verifierId'];
const EVENT_FIELDS = ['eventNo', 'type', 'severity', 'occurredOn', 'location', 'measures', 'notes'];
const TRANSITIONS = {
  open: { from: [], roles: HSE_READ_ROLES },
  actioned: { from: ['open'], roles: HSE_WRITE_ROLES },
  corrected: { from: ['open', 'actioned'], roles: HSE_WRITE_ROLES, requiresNote: true },
  verified: { from: ['corrected'], roles: REVIEW_ROLES, requiresNote: true },
  closed: { from: ['verified'], roles: REVIEW_ROLES },
  reopened: { from: ['closed'], roles: HSE_WRITE_ROLES, requiresNote: true },
};
const SELECT_FINDING = `SELECT f.*, i.label AS item_label, i.result AS item_result,
  t.id AS task_summary_id, t.title AS task_title, t.kind AS task_kind, t.status AS task_status,
  CAST(t.due_date AS TEXT) AS task_due_date,
  d.id AS deviation_summary_id, d.deviation_no, d.title AS deviation_title,
  COALESCE(d.workflow_status, d.status) AS deviation_status,
  e.id AS event_summary_id, e.event_no, e.type AS event_type, e.severity AS event_severity,
  CAST(e.occurred_on AS TEXT) AS event_occurred_on
  FROM inspection_findings f
  JOIN hse_inspection_items i ON i.inspection_id = f.inspection_id AND i.item_code = f.item_code
  LEFT JOIN tasks t ON t.id = f.task_id AND t.site_id = f.site_id
  LEFT JOIN deviations d ON d.id = f.deviation_id AND d.site_id = f.site_id
  LEFT JOIN hse_events e ON e.id = f.hse_event_id AND e.site_id = f.site_id`;

function text(value, field, max = Infinity) {
  if (value == null) return null;
  if (typeof value !== 'string' || !value.isWellFormed() || value.includes('\0')) {
    invalid(`${field} must be valid text.`);
  }
  if (value.length > max) invalid(`${field} must be at most ${max} characters.`);
  return value.trim() || null;
}

function requiredText(value, field) {
  const result = text(value, field);
  if (!result) invalid(`${field} is required.`);
  return result;
}

function choice(value, choices, field) {
  if (!choices.includes(value)) invalid(`Invalid ${field}.`);
  return value;
}

function date(value, field) {
  if (typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value) && !value.startsWith('0000')) {
    const parsed = new Date(`${value}T00:00:00Z`);
    if (Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value) return value;
  }
  invalid(`${field} must be a valid YYYY-MM-DD date.`);
}

const optionalId = (value, field) => value === undefined ? null : uuid(value, field);

function normalizeTask(task, description) {
  validateInput(task, TASK_FIELDS);
  return {
    title: text(task.title, 'task.title') ?? description,
    executor: requiredText(task.executor, 'task.executor'),
    verifier: requiredText(task.verifier, 'task.verifier'),
    due_date: date(task.dueDate, 'task.dueDate'),
    priority: text(task.priority, 'task.priority') ?? 'normal',
    area: text(task.area, 'task.area'),
    company: text(task.company, 'task.company'),
    executor_id: optionalId(task.executorId, 'task.executorId'),
    verifier_id: optionalId(task.verifierId, 'task.verifierId'),
  };
}

function normalizeEvent(event) {
  validateInput(event, EVENT_FIELDS);
  return {
    eventNo: text(event.eventNo, 'hseEvent.eventNo', 120),
    type: choice(event.type, HSE_MANUAL_TYPES, 'hseEvent.type'),
    severity: choice(event.severity, HSE_SEVERITIES, 'hseEvent.severity'),
    occurredOn: date(event.occurredOn, 'hseEvent.occurredOn'),
    location: text(event.location, 'hseEvent.location', 200),
    measures: text(event.measures, 'hseEvent.measures', 2000),
    notes: text(event.notes, 'hseEvent.notes', 2000),
  };
}

function normalizeFinding(input) {
  validateInput(input, FINDING_FIELDS);
  const siteId = uuid(input.siteId, 'siteId');
  const inspectionId = uuid(input.inspectionId, 'inspectionId');
  const itemCode = requiredText(input.itemCode, 'itemCode');
  const kind = choice(input.kind, KINDS, 'kind');
  const description = requiredText(input.description, 'description');
  const severity = choice(input.severity, HSE_SEVERITIES, 'severity');
  const { stopWorkDeclared = false } = input;
  if (typeof stopWorkDeclared !== 'boolean') invalid('stopWorkDeclared must be a boolean.');
  if (input.task !== undefined && input.taskId !== undefined) invalid('Use either task or taskId.');
  if (input.hseEvent !== undefined && input.hseEventId !== undefined) invalid('Use either hseEvent or hseEventId.');
  const taskId = optionalId(input.taskId, 'taskId');
  const deviationId = optionalId(input.deviationId, 'deviationId');
  const hseEventId = optionalId(input.hseEventId, 'hseEventId');
  const task = input.task === undefined ? null : normalizeTask(input.task, description);
  const hseEvent = input.hseEvent === undefined ? null : normalizeEvent(input.hseEvent);
  if (kind === 'immediate_danger') {
    if (!hseEvent && !hseEventId) fail(400, 'FINDING_IMMEDIATE_DANGER_EVENT_REQUIRED', 'Immediate danger requires an HSE event.');
    if (!stopWorkDeclared) fail(400, 'FINDING_STOP_WORK_REQUIRED', 'Immediate danger requires a stop-work declaration.');
  }
  return { siteId, inspectionId, itemCode, kind, description, severity, stopWorkDeclared,
    task, taskId, deviationId, hseEvent, hseEventId };
}

async function findingRole(db, siteId, user, roles = HSE_READ_ROLES) {
  await requireRole(db, siteId, user, roles);
  await requireModule(db, siteId, user, 'hse');
}

async function requireInspection(db, siteId, inspectionId) {
  if (!await db.get('SELECT id FROM hse_inspections WHERE id = ? AND site_id = ?', inspectionId, siteId)) {
    fail(404, 'INSPECTION_NOT_FOUND', 'Inspection not found.');
  }
}

async function authorizeWrite(tx, { siteId, inspectionId, itemCode, task, taskId, deviationId }, user) {
  await findingRole(tx, siteId, user, HSE_WRITE_ROLES);
  // Serialize with membership changes while allowing FK checks from other writers.
  await tx.run('UPDATE sites SET name = name WHERE id = ?', siteId);
  await findingRole(tx, siteId, user, HSE_WRITE_ROLES);
  await requireInspection(tx, siteId, inspectionId);
  const item = await tx.get('SELECT result FROM hse_inspection_items WHERE inspection_id = ? AND item_code = ?',
    inspectionId, itemCode);
  if (!item) fail(400, 'INSPECTION_ITEMS_UNKNOWN', 'Unknown inspection item code.');
  if (task || taskId) await requireModule(tx, siteId, user, 'tasks');
  if (deviationId) await requireModule(tx, siteId, user, 'deviations');
  return item;
}

function findingView({ item_label, item_result, task_summary_id, task_title, task_kind, task_status, task_due_date,
  deviation_summary_id, deviation_no, deviation_title, deviation_status,
  event_summary_id, event_no, event_type, event_severity, event_occurred_on, ...finding }) {
  return {
    ...finding,
    stop_work_declared: Boolean(finding.stop_work_declared),
    item: { code: finding.item_code, label: item_label, result: item_result },
    task: task_summary_id ? { id: task_summary_id, title: task_title, kind: task_kind,
      status: task_status, due_date: task_due_date } : null,
    deviation: deviation_summary_id ? { id: deviation_summary_id, deviation_no,
      title: deviation_title, status: deviation_status } : null,
    hse_event: event_summary_id ? { id: event_summary_id, event_no, type: event_type,
      severity: event_severity, occurred_on: event_occurred_on } : null,
  };
}

async function findingReadView(db, row, user, moduleChecks = {}) {
  const view = findingView(row);
  if (view.task && !await (moduleChecks.tasks ??= moduleAllowed(db, row.site_id, user, 'tasks'))) {
    view.task = null;
  }
  if (view.deviation && !await (moduleChecks.deviations ??= moduleAllowed(db, row.site_id, user, 'deviations'))) {
    view.deviation = null;
  }
  return view;
}

export async function createFindingResponse(db, input, user, key) {
  requireUser(user);
  const normalized = normalizeFinding(input);
  const { siteId, inspectionId, itemCode, kind, description, severity, stopWorkDeclared,
    task, taskId, deviationId, hseEvent, hseEventId } = normalized;
  const requestHash = key === undefined ? undefined : createHash('sha256')
    .update(JSON.stringify([user.id, normalized])).digest('hex');
  const authorizeReplay = () => db.transaction(tx => authorizeWrite(tx, normalized, user));
  return idempotentResponse(db, { route: 'POST /api/hse/findings', key, requestHash, status: 201, authorizeReplay }, async tx => {
    const { result } = await authorizeWrite(tx, normalized, user);
    if ((kind === 'non_conformity' || kind === 'immediate_danger') && !['not_ok', 'not_verified'].includes(result)) {
      fail(400, 'FINDING_ITEM_RESULT_INVALID', 'This finding kind requires an item result of not_ok or not_verified.');
    }
    if (taskId && !await tx.get('SELECT id FROM tasks WHERE id = ? AND site_id = ?', taskId, siteId)) {
      fail(404, 'TASK_NOT_FOUND', 'Task not found.');
    }
    if (deviationId && !await tx.get('SELECT id FROM deviations WHERE id = ? AND site_id = ?', deviationId, siteId)) {
      fail(404, 'DEVIATION_NOT_FOUND', 'Deviation not found.');
    }
    if (hseEventId) {
      // Lock the live event so a concurrent soft deletion cannot race the link.
      const lock = await tx.run(`UPDATE hse_events SET type = type
        WHERE id = ? AND site_id = ? AND deleted_at IS NULL`, hseEventId, siteId);
      if (!lock.rowCount) fail(404, 'HSE_NOT_FOUND', 'HSE event not found.');
    }
    const linkedTaskId = task ? (await createTask(tx, { ...task, siteId, kind: 'corrective', actor: user.name })).id : taskId;
    const linkedEventId = hseEvent ? (await createHseEventInTransaction(tx, { ...hseEvent, siteId }, user)).id : hseEventId;
    const status = linkedTaskId || deviationId || linkedEventId ? 'actioned' : 'open';
    const id = randomUUID(), at = new Date().toISOString();
    const row = await tx.get(`INSERT INTO inspection_findings
      (id, site_id, inspection_id, item_code, kind, description, severity, status, task_id, deviation_id, hse_event_id,
       stop_work_declared, raised_by_id, raised_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${stopWorkDeclared ? 'TRUE' : 'FALSE'}, ?, ?, ?, ?) RETURNING *`,
    id, siteId, inspectionId, itemCode, kind, description, severity, status, linkedTaskId, deviationId, linkedEventId,
    user.id, at, at, at);
    await appendAuditEvent(tx, { entityType: 'inspection_finding', action: 'create',
      after: { ...row, stop_work_declared: stopWorkDeclared }, actor: user.id, at });
    return findingView(await tx.get(`${SELECT_FINDING} WHERE f.id = ? AND f.site_id = ?`, id, siteId));
  });
}

export async function listFindings(db, { siteId, inspectionId } = {}, user) {
  requireUser(user);
  const site = uuid(siteId, 'siteId');
  await findingRole(db, site, user);
  const values = [site];
  let filter = 'f.site_id = ?';
  if (inspectionId != null) {
    const inspection = uuid(inspectionId, 'inspectionId');
    await requireInspection(db, site, inspection);
    filter += ' AND f.inspection_id = ?';
    values.push(inspection);
  }
  const rows = await db.all(`${SELECT_FINDING} WHERE ${filter} ORDER BY f.raised_at, f.id`, ...values);
  const moduleChecks = {};
  return Promise.all(rows.map(row => findingReadView(db, row, user, moduleChecks)));
}

export async function getFinding(db, id, user) {
  requireUser(user);
  const row = await db.get(`${SELECT_FINDING} WHERE f.id = ?`, uuid(id, 'id'));
  if (!row) fail(404, 'FINDING_NOT_FOUND', 'Finding not found.');
  await findingRole(db, row.site_id, user);
  return findingReadView(db, row, user);
}

async function reopenFinding(tx, finding, user, at, note) {
  const id = randomUUID();
  const status = finding.task_id || finding.deviation_id || finding.hse_event_id ? 'actioned' : 'open';
  const revision = await tx.get(`INSERT INTO inspection_findings
    (id, site_id, inspection_id, item_code, kind, description, severity, status, task_id, deviation_id, hse_event_id,
     stop_work_declared, raised_by_id, raised_at, revision, supersedes_id, created_at, updated_at)
    SELECT ?, site_id, inspection_id, item_code, kind, description, severity, ?, task_id, deviation_id, hse_event_id,
      stop_work_declared, ?, ?, revision + 1, id, ?, ?
    FROM inspection_findings WHERE id = ? RETURNING *`, id, status, user.id, at, at, at, finding.id);
  const previousRevision = await tx.get(`UPDATE inspection_findings
    SET status = 'reopened', superseded_by_id = ?, updated_at = ? WHERE id = ? RETURNING *`, id, at, finding.id);
  await appendAuditEvent(tx, { entityType: 'inspection_finding', action: 'update',
    before: finding, after: previousRevision, actor: user.id, at });
  await appendAuditEvent(tx, { entityType: 'inspection_finding', action: 'create',
    after: { ...revision, stop_work_declared: Boolean(revision.stop_work_declared) }, actor: user.id, at, note });
  return id;
}

export async function transitionFinding(db, id, input, user) {
  requireUser(user);
  const findingId = uuid(id, 'id');
  validateInput(input, ['to', 'note']);
  const to = choice(input.to, Object.keys(TRANSITIONS), 'to');
  const { from, roles, requiresNote } = TRANSITIONS[to];
  if (input.note !== undefined && typeof input.note !== 'string') invalid('note must be valid text.');
  const note = input.note === undefined ? null : (text(input.note, 'note') ?? '');
  if (note?.length > 2000) invalid('note must be at most 2000 characters.');

  return db.transaction(async tx => {
    // Lock before reading so concurrent requests validate against the committed status.
    await tx.run('UPDATE inspection_findings SET id = id WHERE id = ?', findingId);
    const finding = await tx.get('SELECT * FROM inspection_findings WHERE id = ?', findingId);
    if (!finding) fail(404, 'FINDING_NOT_FOUND', 'Finding not found.');
    await findingRole(tx, finding.site_id, user, roles);

    let resultId = findingId;
    // A reopen creates a successor, so a retry against the previous revision conflicts.
    if (to !== finding.status || to === 'reopened') {
      if (!from.includes(finding.status)) {
        fail(409, 'INVALID_TRANSITION', `Transition from ${finding.status} to ${to} is not allowed.`);
      }
      if (requiresNote && !note) invalid('note is required.');
      if (to === 'verified' && [finding.corrected_by_id, finding.raised_by_id].includes(user.id)) {
        fail(409, 'INVALID_TRANSITION', 'The person who raised or corrected the finding cannot verify it.');
      }

      const at = new Date().toISOString();
      if (to === 'reopened') {
        resultId = await reopenFinding(tx, finding, user, at, note);
      } else {
        const fields = { status: to, updated_at: at };
        if (to === 'corrected') Object.assign(fields, { corrected_by_id: user.id, corrected_at: at });
        if (to === 'verified') Object.assign(fields, { verified_by_id: user.id, verified_at: at });
        if (to === 'closed') fields.closed_at = at;
        const assignments = Object.keys(fields).map(field => `${field} = ?`).join(', ');
        const after = await tx.get(`UPDATE inspection_findings SET ${assignments} WHERE id = ? RETURNING *`,
          ...Object.values(fields), findingId);
        await appendAuditEvent(tx, { entityType: 'inspection_finding', action: 'update',
          before: finding, after, actor: user.id, at, note });
      }
    }
    return findingReadView(tx, await tx.get(`${SELECT_FINDING} WHERE f.id = ?`, resultId), user);
  });
}

export async function getFindingHistory(db, id, user) {
  const finding = await getFinding(db, id, user);
  const history = await db.all(`SELECT * FROM audit_events
    WHERE site_id = ? AND entity_type = 'inspection_finding' AND entity_id = ? ORDER BY at, id`,
  finding.site_id, finding.id);
  return { finding, history };
}
