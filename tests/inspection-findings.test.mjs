import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { listAuditEvents } from '../server/audit.mjs';
import { createHseAsset } from '../server/hse-assets.mjs';
import { createInspection } from '../server/hse-inspections.mjs';
import { resolveTemplateForInspection, seedTemplateCatalogue } from '../server/hse-templates.mjs';
import { createHseEvent, deleteHseEvent } from '../server/hse.mjs';
import { createServer } from '../server/http.mjs';
import { migrate } from '../server/migrations/index.mjs';
import { saveModuleAccess } from '../server/module-access.mjs';
import { createSite, createTask, getTask } from '../server/repository.mjs';
import { translatePlaceholders } from '../server/storage/pg.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';
import { isPg, openSqliteTestDb, openTestDb } from './helpers/db.mjs';
// S5 keeps the hse domain logic in the codebase while denying it at the grant
// level; this suite lifts the exclusion for the process to keep covering that
// logic (see tests/helpers/exclusion.mjs).
import { liftExcludedCapabilities } from "./helpers/exclusion.mjs";
liftExcludedCapabilities();

async function database(t, driver) {
  if (driver === 'sqlite' || isPg) {
    const open = driver === 'sqlite' ? openSqliteTestDb : openTestDb;
    const fixture = await open(':memory:', { migrate: false });
    t.after(fixture.close);
    return fixture.db;
  }
  const pg = new PGlite();
  t.after(() => pg.close());
  const adapt = connection => {
    const query = (sql, values) => connection.query(translatePlaceholders(sql), values);
    return {
      exec: sql => connection.exec(sql),
      all: async (sql, ...values) => (await query(sql, values)).rows,
      get: async (sql, ...values) => (await query(sql, values)).rows[0],
      run: async (sql, ...values) => ({ rowCount: (await query(sql, values)).affectedRows }),
      isUniqueViolation: error => error.code === '23505',
    };
  };
  return { ...adapt(pg), transaction: fn => pg.transaction(tx => fn(adapt(tx))) };
}

const path = '/api/hse/findings';
const day = '2026-02-15';
const taskInput = { executor: 'Synthetic executor', verifier: 'Synthetic verifier', dueDate: day };
const eventInput = { type: 'near_miss', severity: 'high', occurredOn: day };
const outcome = response => [response.status, response.body.code];

for (const driver of ['sqlite', 'pg']) test(`Inspection findings ${driver === 'pg' && !isPg ? 'PGlite' : driver}`, async t => {
  const db = await database(t, driver);
  await migrate(db, { driver, demoSandbox: false });
  await seedTemplateCatalogue(db);
  const { users, cookies } = await authFixture(db);
  const request = requestListener(createServer(db, { authBypassUser: '', demoSandbox: false }));
  const post = (body, role = 'editor', key) => request(path, { method: 'POST', body, cookie: cookies[role],
    headers: key === undefined ? {} : { 'idempotency-key': key } });
  const detail = (id, role = 'verifier') => request(`${path}/${id}`, { cookie: cookies[role] });
  const patch = (id, body, role = 'editor') => request(`${path}/${id}/status`, { method: 'PATCH', body, cookie: cookies[role] });
  const history = (id, role = 'verifier') => request(`${path}/${id}/history`, { cookie: cookies[role] });
  const list = ({ siteId, inspectionId }, role = 'verifier') => request(
    `${path}?${new URLSearchParams(inspectionId === undefined ? { siteId } : { siteId, inspectionId })}`,
    { cookie: cookies[role] });
  const gate = (siteId, module, allowed, role = 'editor') =>
    saveModuleAccess(db, { siteId, memberId: users[role].id, module, allowed }, users.owner);

  const fixture = async (roles = Object.keys(users)) => {
    const site = await createSite(db, { code: randomUUID(), name: 'Synthetic finding site', jurisdiction: 'IT' });
    for (const role of roles) await db.run('INSERT INTO site_members VALUES (?, ?, ?)', site.id, users[role].id, role);
    const templateCode = 'it_lifting';
    const template = await resolveTemplateForInspection(db, templateCode, site.id);
    const asset = await createHseAsset(db, { siteId: site.id, name: 'Synthetic asset', templateCode }, users.owner);
    const critical = template.items.find(item => item.critical);
    const unverified = template.items.find(item => item !== critical);
    const inspection = await createInspection(db, { siteId: site.id, assetId: asset.id, performedOn: day,
      performedBy: 'Synthetic inspector', mode: 'internal', outcome: 'fail',
      items: template.items.map(item => ({ code: item.code,
        result: item === critical ? 'not_ok' : item === unverified ? 'not_verified' : 'ok' })),
    }, users.owner);
    return { site, inspection, critical, unverified, positive: inspection.items.find(item => item.result === 'ok'),
      input: { siteId: site.id, inspectionId: inspection.id, itemCode: critical.code,
        kind: 'non_conformity', description: 'Synthetic inspection finding', severity: 'high' } };
  };

  const effects = async siteId => {
    const result = {};
    for (const table of ['inspection_findings', 'tasks', 'deviations', 'hse_events', 'audit_events']) {
      const { total } = await db.get(`SELECT COUNT(*) AS total FROM ${table} WHERE site_id = ?`, siteId);
      result[table] = Number(total);
    }
    const { total } = await db.get(`SELECT COUNT(*) AS total FROM task_events WHERE task_id IN
      (SELECT id FROM tasks WHERE site_id = ?)`, siteId);
    return { ...result, task_events: Number(total) };
  };

  const existingLinks = async siteId => {
    const task = await createTask(db, { ...taskInput, siteId, title: 'Existing synthetic task',
      due_date: day, actor: users.owner.name });
    const deviationId = randomUUID();
    await db.run(`INSERT INTO deviations (id, site_id, deviation_no, title, status, created_at)
      VALUES (?, ?, 'SYN-001', 'Existing synthetic deviation', 'open', ?)`, deviationId, siteId, `${day}T00:00:00Z`);
    const event = await createHseEvent(db, { ...eventInput, siteId, eventNo: 'SYN-002' }, users.owner);
    return { taskId: task.id, deviationId, hseEventId: event.id };
  };

  const closeFinding = async (t, input) => {
    const created = await post(input);
    t.assert.strictEqual(created.status, 201);
    const { id } = created.body;
    t.assert.strictEqual((await patch(id, { to: 'corrected', note: 'Synthetic correction' })).status, 200);
    t.assert.strictEqual((await patch(id, { to: 'verified', note: 'Synthetic verification' }, 'verifier')).status, 200);
    const closed = await patch(id, { to: 'closed' }, 'verifier');
    t.assert.strictEqual(closed.status, 200);
    return closed.body;
  };

  await t.test('F-01 creates and reads an open finding with the stored item and one audit entry', async t => {
    const { input, critical } = await fixture();
    const created = await post({ ...input, description: `  ${input.description}  ` });
    t.assert.strictEqual(created.status, 201);
    const row = created.body;
    t.assert.deepStrictEqual(row.item, { code: critical.code, label: critical.label, result: 'not_ok' });
    t.assert.deepStrictEqual([row.site_id, row.inspection_id, row.description, row.status, row.revision,
      row.raised_by_id, row.stop_work_declared, row.task, row.deviation, row.hse_event],
    [input.siteId, input.inspectionId, input.description, 'open', 1, users.editor.id, false, null, null, null]);
    t.assert.deepStrictEqual([row.corrected_at, row.verified_at, row.closed_at, row.supersedes_id, row.superseded_by_id],
      [null, null, null, null, null]);
    const fetched = await detail(row.id);
    const listed = await list(input);
    t.assert.strictEqual(fetched.status, 200);
    t.assert.strictEqual(listed.status, 200);
    t.assert.deepStrictEqual(fetched.body, row);
    t.assert.deepStrictEqual(listed.body, [row]);
    const audit = await listAuditEvents(db, { siteId: input.siteId, entityType: 'inspection_finding' }, users.owner);
    t.assert.strictEqual(audit.length, 1);
    t.assert.deepStrictEqual([audit[0].entity_type, audit[0].entity_id, audit[0].action, audit[0].actor],
      ['inspection_finding', row.id, 'create', users.editor.id]);
    t.assert.strictEqual(JSON.parse(audit[0].changes).stop_work_declared, false);

    const other = await fixture();
    t.assert.deepStrictEqual((await list({ siteId: other.site.id })).body, []);
    const second = await post({ ...input, kind: 'observation' });
    t.assert.strictEqual(second.status, 201);
    await db.run('UPDATE inspection_findings SET raised_at = ? WHERE site_id = ?', row.raised_at, row.site_id);
    t.assert.deepStrictEqual((await list({ siteId: row.site_id })).body.map(finding => finding.id),
      [row.id, second.body.id].sort());
  });

  await t.test('F-02 creates a corrective task in the shared task register', async t => {
    const { input } = await fixture();
    const response = await post({ ...input, task: { ...taskInput, executorId: users.editor.id, verifierId: users.verifier.id,
      area: 'Synthetic area', company: 'Synthetic company', priority: 'high' } });
    t.assert.strictEqual(response.status, 201);
    const row = response.body;
    t.assert.deepStrictEqual(row.task, { id: row.task_id, title: input.description, kind: 'corrective',
      status: 'todo', due_date: day });
    const task = await getTask(db, row.task_id);
    t.assert.deepStrictEqual([row.status, task.site_id, task.kind, task.title, task.executor_id, task.verifier_id,
      task.area, task.company, task.priority, task.events[0].actor],
    ['actioned', input.siteId, 'corrective', input.description, users.editor.id, users.verifier.id,
      'Synthetic area', 'Synthetic company', 'high', users.editor.name]);
    t.assert.strictEqual((await db.get('SELECT task_id FROM inspection_findings WHERE id = ?', row.id)).task_id, task.id);
  });

  await t.test('F-03 saves explicit manual events and creates none for negative inspections or findings alone', async t => {
    const { input, inspection } = await fixture();
    t.assert.strictEqual(inspection.outcome, 'fail');
    t.assert.strictEqual(inspection.hse_event_id, null);
    t.assert.strictEqual((await effects(input.siteId)).hse_events, 0);
    t.assert.strictEqual((await post(input)).status, 201);
    t.assert.strictEqual((await effects(input.siteId)).hse_events, 0);
    const response = await post({ ...input, hseEvent: { ...eventInput, eventNo: 'SYN-003', measures: 'Synthetic measure' } });
    t.assert.strictEqual(response.status, 201);
    const row = response.body;
    t.assert.strictEqual(row.status, 'actioned');
    t.assert.deepStrictEqual(row.hse_event, { id: row.hse_event_id, event_no: 'SYN-003',
      type: 'near_miss', severity: 'high', occurred_on: day });
    const event = await db.get('SELECT site_id, measures FROM hse_events WHERE id = ?', row.hse_event_id);
    t.assert.deepStrictEqual({ ...event }, { site_id: input.siteId, measures: 'Synthetic measure' });
    t.assert.strictEqual((await detail(row.id)).body.hse_event.id, row.hse_event_id);
    t.assert.strictEqual((await effects(input.siteId)).hse_events, 1);
  });

  await t.test('F-04 requires an event and an explicit stop-work declaration for immediate danger', async t => {
    const { input } = await fixture();
    const before = await effects(input.siteId);
    const danger = { ...input, kind: 'immediate_danger', task: taskInput };
    t.assert.deepStrictEqual(outcome(await post({ ...danger, stopWorkDeclared: true })),
      [400, 'FINDING_IMMEDIATE_DANGER_EVENT_REQUIRED']);
    t.assert.deepStrictEqual(outcome(await post({ ...danger, hseEvent: eventInput })),
      [400, 'FINDING_STOP_WORK_REQUIRED']);
    t.assert.deepStrictEqual(await effects(input.siteId), before);
  });

  await t.test('F-05 enforces site, role and module scope for writes and reads', async t => {
    const { input } = await fixture();
    const foreign = await fixture(['owner']);
    const links = await existingLinks(foreign.site.id);
    const before = await effects(input.siteId);
    const otherBefore = await effects(foreign.site.id);
    t.assert.deepStrictEqual(outcome(await post(input, 'anonymous')), [401, 'AUTH_REQUIRED']);
    for (const role of ['verifier', 'viewer']) {
      t.assert.deepStrictEqual(outcome(await post(input, role)), [403, 'FORBIDDEN']);
    }
    // No membership on the foreign site (F-22): the answer is the one for a site that does not exist.
    t.assert.deepStrictEqual(outcome(await post(foreign.input)), [404, 'SITE_NOT_FOUND']);
    t.assert.deepStrictEqual(outcome(await post({ ...input, inspectionId: foreign.inspection.id })),
      [404, 'INSPECTION_NOT_FOUND']);
    t.assert.deepStrictEqual(outcome(await list({ ...input, inspectionId: foreign.inspection.id })),
      [404, 'INSPECTION_NOT_FOUND']);
    for (const [field, code] of [['taskId', 'TASK_NOT_FOUND'], ['deviationId', 'DEVIATION_NOT_FOUND'],
      ['hseEventId', 'HSE_NOT_FOUND']]) {
      t.assert.deepStrictEqual(outcome(await post({ ...input, [field]: links[field] })), [404, code]);
    }
    t.assert.deepStrictEqual(await effects(input.siteId), before);
    const local = await existingLinks(input.siteId);
    const localBefore = await effects(input.siteId);
    for (const [module, bodies] of [
      ['hse', [input]],
      ['tasks', [{ ...input, task: taskInput }, { ...input, taskId: local.taskId }]],
      ['deviations', [{ ...input, deviationId: local.deviationId }]],
    ]) {
      await gate(input.siteId, module, false);
      for (const body of bodies) t.assert.deepStrictEqual(outcome(await post(body)), [403, 'MODULE_FORBIDDEN']);
      await gate(input.siteId, module, true);
    }
    t.assert.deepStrictEqual(await effects(input.siteId), localBefore);
    t.assert.deepStrictEqual(await effects(foreign.site.id), otherBefore);
    const created = await post(foreign.input, 'owner');
    t.assert.strictEqual(created.status, 201);
    // No membership on the foreign site (F-22): the answer is the one for a site that does not exist.
    t.assert.deepStrictEqual(outcome(await list(foreign.input)), [404, 'SITE_NOT_FOUND']);
    t.assert.deepStrictEqual(outcome(await detail(created.body.id)), [404, 'SITE_NOT_FOUND']);
    const localFinding = await post(input);
    t.assert.strictEqual(localFinding.status, 201);
    t.assert.deepStrictEqual(outcome(await list(input, 'viewer')), [403, 'FORBIDDEN']);
    t.assert.deepStrictEqual(outcome(await detail(localFinding.body.id, 'viewer')), [403, 'FORBIDDEN']);
    await gate(input.siteId, 'hse', false, 'verifier');
    t.assert.deepStrictEqual(outcome(await list(input)), [403, 'MODULE_FORBIDDEN']);
    t.assert.deepStrictEqual(outcome(await detail(localFinding.body.id)), [403, 'MODULE_FORBIDDEN']);
    await t.assert.rejects(listAuditEvents(db, { siteId: input.siteId, entityType: 'inspection_finding' }, users.verifier),
      { status: 403, code: 'MODULE_FORBIDDEN' });
    const unfilteredAudit = await listAuditEvents(db, { siteId: input.siteId }, users.verifier);
    t.assert.ok(unfilteredAudit.every(event => event.entity_type !== 'inspection_finding'));
  });

  await t.test('F-06 A02 replays one finding, task and event for concurrent retries and rejects key reuse', async t => {
    const { input, unverified } = await fixture();
    const key = randomUUID();
    const payload = { ...input, itemCode: unverified.code, kind: 'immediate_danger', stopWorkDeclared: true,
      task: taskInput, hseEvent: eventInput };
    const [original, replay] = await Promise.all([post(payload, 'editor', key), post(payload, 'editor', key)]);
    t.assert.strictEqual(original.status, 201);
    t.assert.strictEqual(replay.status, 201);
    t.assert.deepStrictEqual(replay.body, original.body);
    t.assert.deepStrictEqual([original.body.status, original.body.stop_work_declared, original.body.item.result],
      ['actioned', true, 'not_verified']);
    t.assert.ok(original.body.task_id);
    t.assert.ok(original.body.hse_event_id);
    const equivalent = await post({ ...payload, siteId: input.siteId.toUpperCase(),
      description: ` ${payload.description} `, task: { ...taskInput, priority: 'normal', title: input.description },
      hseEvent: { occurredOn: day, severity: 'high', type: 'near_miss' } }, 'editor', key);
    t.assert.strictEqual(equivalent.status, 201);
    t.assert.deepStrictEqual(equivalent.body, original.body);
    t.assert.deepStrictEqual(outcome(await post({ ...payload, severity: 'medium' }, 'editor', key)),
      [409, 'IDEMPOTENCY_KEY_REUSED']);
    t.assert.deepStrictEqual(outcome(await post(payload, 'owner', key)), [409, 'IDEMPOTENCY_KEY_REUSED']);
    const written = await effects(input.siteId);
    t.assert.deepStrictEqual([written.inspection_findings, written.tasks, written.hse_events, written.task_events],
      [1, 1, 1, 1]);
    const audit = await listAuditEvents(db, { siteId: input.siteId, entityType: 'inspection_finding' }, users.owner);
    t.assert.strictEqual(audit.length, 1);
    const changes = JSON.parse(audit[0].changes);
    t.assert.deepStrictEqual([changes.task_id, changes.hse_event_id, changes.stop_work_declared],
      [original.body.task_id, original.body.hse_event_id, true]);
  });

  await t.test('F-07 links existing records, returns summaries and rejects a deleted event', async t => {
    const { input } = await fixture();
    const links = await existingLinks(input.siteId);
    const before = await effects(input.siteId);
    const response = await post({ ...input, ...links, kind: 'immediate_danger', stopWorkDeclared: true });
    t.assert.strictEqual(response.status, 201);
    const row = response.body;
    t.assert.strictEqual(row.status, 'actioned');
    t.assert.deepStrictEqual(row.task, { id: links.taskId, title: 'Existing synthetic task', kind: null,
      status: 'todo', due_date: day });
    t.assert.deepStrictEqual(row.deviation, { id: links.deviationId, deviation_no: 'SYN-001',
      title: 'Existing synthetic deviation', status: 'open' });
    t.assert.deepStrictEqual(row.hse_event, { id: links.hseEventId, event_no: 'SYN-002',
      type: 'near_miss', severity: 'high', occurred_on: day });
    t.assert.deepStrictEqual((await detail(row.id)).body, row);
    t.assert.deepStrictEqual((await list(input)).body, [row]);
    t.assert.deepStrictEqual(await effects(input.siteId), { ...before, inspection_findings: 1,
      audit_events: before.audit_events + 1 });
    await deleteHseEvent(db, links.hseEventId, users.owner);
    const afterDeletion = await effects(input.siteId);
    t.assert.deepStrictEqual(outcome(await post({ ...input, hseEventId: links.hseEventId })), [404, 'HSE_NOT_FOUND']);
    t.assert.deepStrictEqual(await effects(input.siteId), afterDeletion);
  });

  await t.test('F-08 validates the stored result and rejects unsupported or conflicting input', async t => {
    const { input, positive } = await fixture();
    const before = await effects(input.siteId);
    t.assert.deepStrictEqual(outcome(await post({ ...input, itemCode: 'no-such-item' })), [400, 'INSPECTION_ITEMS_UNKNOWN']);
    t.assert.deepStrictEqual(outcome(await post({ ...input, itemCode: positive.item_code })), [400, 'FINDING_ITEM_RESULT_INVALID']);
    t.assert.deepStrictEqual(outcome(await post({ ...input, itemCode: positive.item_code, kind: 'immediate_danger',
      hseEvent: eventInput, stopWorkDeclared: true })), [400, 'FINDING_ITEM_RESULT_INVALID']);
    for (const changes of [
      { status: 'closed' }, { description: ' ' }, { stopWorkDeclared: 'true' },
      { task: { ...taskInput, kind: 'ordinary' } }, { task: { ...taskInput, dueDate: '2026-02-30' } },
      { task: { ...taskInput, executor: '' } }, { task: { ...taskInput, verifier: undefined } },
      { task: taskInput, taskId: randomUUID() },
      { hseEvent: { ...eventInput, siteId: input.siteId } }, { hseEvent: { ...eventInput, type: 'inspection' } },
      { hseEvent: eventInput, hseEventId: randomUUID() },
    ]) {
      t.assert.deepStrictEqual(outcome(await post({ ...input, ...changes })), [400, 'VALIDATION_ERROR']);
    }
    t.assert.deepStrictEqual(await effects(input.siteId), before);
    for (const kind of ['observation', 'recommendation', 'to_verify']) {
      t.assert.strictEqual((await post({ ...input, itemCode: positive.item_code, kind })).status, 201);
    }
    t.assert.deepStrictEqual(outcome(await detail(randomUUID())), [404, 'FINDING_NOT_FOUND']);
  });

  await t.test('F-09 rechecks write access, linked modules and item existence before replay', async t => {
    const { input } = await fixture();
    const key = randomUUID();
    const body = { ...input, task: taskInput };
    t.assert.strictEqual((await post(body, 'editor', key)).status, 201);
    const before = await effects(input.siteId);
    for (const module of ['hse', 'tasks']) {
      await gate(input.siteId, module, false);
      t.assert.deepStrictEqual(outcome(await post(body, 'editor', key)), [403, 'MODULE_FORBIDDEN']);
      await gate(input.siteId, module, true);
    }
    await db.run("UPDATE site_members SET role = 'verifier' WHERE site_id = ? AND user_id = ?", input.siteId, users.editor.id);
    t.assert.deepStrictEqual(outcome(await post(body, 'editor', key)), [403, 'FORBIDDEN']);
    await db.run("UPDATE site_members SET role = 'editor' WHERE site_id = ? AND user_id = ?", input.siteId, users.editor.id);
    await db.run('DELETE FROM hse_inspection_items WHERE inspection_id = ? AND item_code = ?', input.inspectionId, input.itemCode);
    t.assert.deepStrictEqual(outcome(await post(body, 'editor', key)), [400, 'INSPECTION_ITEMS_UNKNOWN']);
    t.assert.deepStrictEqual(await effects(input.siteId), before);
  });

  await t.test('F-10 rolls back task, history and key reservation when event creation fails', async t => {
    const { input } = await fixture();
    const key = randomUUID();
    await createHseEvent(db, { ...eventInput, siteId: input.siteId, eventNo: 'SYN-DUP' }, users.owner);
    const before = await effects(input.siteId);
    const payload = { ...input, task: taskInput, hseEvent: { ...eventInput, eventNo: 'SYN-DUP' } };
    t.assert.deepStrictEqual(outcome(await post(payload, 'editor', key)), [400, 'HSE_INVALID']);
    t.assert.deepStrictEqual(await effects(input.siteId), before);
    t.assert.strictEqual(await db.get('SELECT key FROM idempotency_keys WHERE key = ?', key), undefined);
    t.assert.strictEqual((await post({ ...payload, hseEvent: eventInput }, 'editor', key)).status, 201);
  });

  await t.test('F-11 finding reads respect access to linked task and deviation summaries', async t => {
    const { input } = await fixture();
    const links = await existingLinks(input.siteId);
    const created = await post({ ...input, ...links });
    t.assert.strictEqual(created.status, 201);
    const row = created.body;
    t.assert.strictEqual(row.task.id, links.taskId);
    t.assert.strictEqual(row.deviation.id, links.deviationId);
    t.assert.strictEqual(row.hse_event.id, links.hseEventId);

    await gate(input.siteId, 'tasks', false, 'verifier');
    await gate(input.siteId, 'deviations', false, 'verifier');
    const redacted = { ...row, task: null, deviation: null };
    const hiddenList = await list(input);
    const hiddenDetail = await detail(row.id);
    t.assert.strictEqual(hiddenList.status, 200);
    t.assert.strictEqual(hiddenDetail.status, 200);
    t.assert.deepStrictEqual(hiddenList.body, [redacted]);
    t.assert.deepStrictEqual(hiddenDetail.body, redacted);

    await gate(input.siteId, 'tasks', true, 'verifier');
    await gate(input.siteId, 'deviations', true, 'verifier');
    const restoredList = await list(input);
    const restoredDetail = await detail(row.id);
    t.assert.strictEqual(restoredList.status, 200);
    t.assert.strictEqual(restoredDetail.status, 200);
    t.assert.deepStrictEqual(restoredList.body, [row]);
    t.assert.deepStrictEqual(restoredDetail.body, row);
  });

  await t.test('F-12 advances through action, correction, verification and closure with one audit per step', async t => {
    const { input } = await fixture();
    const created = await post(input);
    t.assert.strictEqual(created.status, 201);
    const { id } = created.body;
    const before = await effects(input.siteId);
    t.assert.deepStrictEqual(outcome(await patch(id, { to: 'closed' }, 'owner')), [409, 'INVALID_TRANSITION']);
    t.assert.deepStrictEqual((await detail(id)).body, created.body);
    t.assert.deepStrictEqual(await effects(input.siteId), before);

    const steps = [
      ['actioned', 'editor', ' Started work ', []],
      ['corrected', 'editor', ' Correction recorded ', ['corrected_by_id', 'corrected_at']],
      ['verified', 'verifier', ' Verification recorded ', ['verified_by_id', 'verified_at']],
      ['closed', 'verifier', '  ', ['closed_at']],
    ];
    let current = created.body;
    const expected = [];
    for (const [to, role, note, fields] of steps) {
      const response = await patch(id, { to, note }, role);
      t.assert.strictEqual(response.status, 200);
      t.assert.strictEqual(response.body.status, to);
      const next = response.body;
      t.assert.strictEqual(new Date(next.updated_at).toISOString(), next.updated_at);
      const changes = { status: { from: current.status, to }, note: note.trim() };
      for (const field of fields) {
        t.assert.strictEqual(next[field], field.endsWith('_at') ? next.updated_at : users[role].id);
        changes[field] = { from: null, to: next[field] };
      }
      const timestampsAndActors = Object.fromEntries(fields.map(field => [field, next[field]]));
      t.assert.deepStrictEqual(next, { ...current, ...timestampsAndActors, status: to, updated_at: next.updated_at });
      expected.push({ status: to, at: next.updated_at, actor: users[role].id, changes });
      current = next;
    }

    const response = await history(id, 'editor');
    t.assert.strictEqual(response.status, 200);
    t.assert.deepStrictEqual(response.body.finding, current);
    const events = response.body.history;
    t.assert.strictEqual(events.length, 5);
    t.assert.ok(events.every(event => event.entity_type === 'inspection_finding' && event.entity_id === id &&
      event.site_id === input.siteId));
    const updates = events.filter(event => event.action === 'update');
    for (const step of expected) {
      const event = updates.find(event => JSON.parse(event.changes).status.to === step.status);
      t.assert.ok(event);
      t.assert.deepStrictEqual([event.at, event.actor, JSON.parse(event.changes)], [step.at, step.actor, step.changes]);
    }
    t.assert.strictEqual(events.filter(event => event.action === 'create').length, 1);
    t.assert.deepStrictEqual(await effects(input.siteId), { ...before, audit_events: before.audit_events + 4 });
  });

  await t.test('F-13 enforces site roles, HSE access and independent verification', async t => {
    const { input } = await fixture();
    const raisedByOwner = await post(input, 'owner');
    const raisedByEditor = await post(input);
    t.assert.strictEqual(raisedByOwner.status, 201);
    t.assert.strictEqual(raisedByEditor.status, 201);
    const first = raisedByOwner.body.id, second = raisedByEditor.body.id;
    const correction = { to: 'corrected', note: 'Synthetic correction' };
    const verification = { to: 'verified', note: 'Synthetic verification' };
    const before = await effects(input.siteId);
    t.assert.deepStrictEqual(outcome(await patch(first, correction, 'verifier')), [403, 'FORBIDDEN']);
    t.assert.deepStrictEqual(outcome(await patch(first, correction, 'viewer')), [403, 'FORBIDDEN']);
    await gate(input.siteId, 'hse', false);
    t.assert.deepStrictEqual(outcome(await patch(first, correction)), [403, 'MODULE_FORBIDDEN']);
    await gate(input.siteId, 'hse', true);
    t.assert.deepStrictEqual(await effects(input.siteId), before);

    t.assert.strictEqual((await patch(first, correction)).status, 200);
    t.assert.strictEqual((await patch(second, correction, 'owner')).status, 200);
    const corrected = await effects(input.siteId);
    t.assert.deepStrictEqual(outcome(await patch(first, verification)), [403, 'FORBIDDEN']);
    for (const id of [first, second]) {
      t.assert.deepStrictEqual(outcome(await patch(id, verification, 'owner')), [409, 'INVALID_TRANSITION']);
      t.assert.strictEqual((await detail(id)).body.verified_by_id, null);
    }
    t.assert.deepStrictEqual(await effects(input.siteId), corrected);
    t.assert.strictEqual((await patch(first, verification, 'verifier')).status, 200);
    t.assert.deepStrictEqual(outcome(await patch(first, { to: 'closed' })), [403, 'FORBIDDEN']);
    t.assert.strictEqual((await patch(first, { to: 'closed' }, 'verifier')).status, 200);

    const foreign = await fixture(['owner']);
    const foreignFinding = await post(foreign.input, 'owner');
    t.assert.strictEqual(foreignFinding.status, 201);
    const foreignBefore = await effects(foreign.input.siteId);
    // No membership on the foreign site (F-22): the answer is the one for a site that does not exist.
    t.assert.deepStrictEqual(outcome(await patch(foreignFinding.body.id, correction)), [404, 'SITE_NOT_FOUND']);
    t.assert.deepStrictEqual(await effects(foreign.input.siteId), foreignBefore);
  });

  await t.test('F-14 A04 reopens as a linked or unlinked successor with two per-revision audit events', async t => {
    const { input } = await fixture();
    const links = await existingLinks(input.siteId);
    const linkedRows = () => Promise.all([
      db.get('SELECT * FROM tasks WHERE id = ?', links.taskId),
      db.get('SELECT * FROM deviations WHERE id = ?', links.deviationId),
      db.get('SELECT * FROM hse_events WHERE id = ?', links.hseEventId),
    ]);
    const records = await linkedRows();
    for (const [payload, status] of [
      [input, 'open'],
      [{ ...input, ...links, kind: 'immediate_danger', stopWorkDeclared: true }, 'actioned'],
    ]) {
      const closed = await closeFinding(t, payload);
      const before = await effects(input.siteId);
      const reopen = { to: 'reopened', note: '  Issue recurred  ' };
      const response = await patch(closed.id, reopen, 'owner');
      t.assert.strictEqual(response.status, 200);
      const next = response.body;
      t.assert.notStrictEqual(next.id, closed.id);
      t.assert.deepStrictEqual([next.status, next.revision, next.supersedes_id, next.superseded_by_id,
        next.raised_by_id, next.created_at, next.updated_at],
      [status, closed.revision + 1, closed.id, null, users.owner.id, next.raised_at, next.raised_at]);
      for (const field of ['site_id', 'inspection_id', 'item_code', 'kind', 'description', 'severity',
        'stop_work_declared', 'task_id', 'deviation_id', 'hse_event_id', 'item', 'task', 'deviation', 'hse_event']) {
        t.assert.deepStrictEqual(next[field], closed[field], field);
      }
      for (const field of ['corrected_by_id', 'corrected_at', 'verified_by_id', 'verified_at', 'closed_at']) {
        t.assert.strictEqual(next[field], null, field);
      }
      const old = { ...closed, status: 'reopened', superseded_by_id: next.id, updated_at: next.raised_at };
      t.assert.deepStrictEqual((await detail(closed.id)).body, old);
      t.assert.deepStrictEqual((await detail(next.id)).body, next);

      const oldHistory = await history(closed.id);
      const newHistory = await history(next.id);
      t.assert.strictEqual(oldHistory.status, 200);
      t.assert.strictEqual(newHistory.status, 200);
      t.assert.deepStrictEqual(oldHistory.body.finding, old);
      t.assert.deepStrictEqual(newHistory.body.finding, next);
      t.assert.strictEqual(oldHistory.body.history.length, 5);
      t.assert.strictEqual(newHistory.body.history.length, 1);
      const oldAudit = oldHistory.body.history.find(event => JSON.parse(event.changes).status?.to === 'reopened');
      const [newAudit] = newHistory.body.history;
      t.assert.deepStrictEqual([oldAudit.action, oldAudit.entity_id, oldAudit.actor, oldAudit.at, JSON.parse(oldAudit.changes)],
        ['update', old.id, users.owner.id, next.raised_at, { status: { from: 'closed', to: 'reopened' },
          superseded_by_id: { from: null, to: next.id } }]);
      const changes = JSON.parse(newAudit.changes);
      t.assert.deepStrictEqual([newAudit.action, newAudit.entity_id, newAudit.actor, newAudit.at,
        changes.supersedes_id, changes.note, changes.stop_work_declared],
      ['create', next.id, users.owner.id, next.raised_at, old.id, 'Issue recurred', next.stop_work_declared]);

      t.assert.deepStrictEqual(outcome(await patch(closed.id, reopen, 'owner')), [409, 'INVALID_TRANSITION']);
      t.assert.deepStrictEqual(outcome(await patch(next.id, reopen, 'owner')), [409, 'INVALID_TRANSITION']);
      t.assert.deepStrictEqual(await effects(input.siteId), { ...before, inspection_findings: before.inspection_findings + 1,
        audit_events: before.audit_events + 2 });
    }
    t.assert.deepStrictEqual(await linkedRows(), records);
  });

  await t.test('F-15 competing reopen requests commit exactly one successor and its audit records', async t => {
    const { input } = await fixture();
    const closed = await closeFinding(t, input);
    const before = await effects(input.siteId);
    const attempts = ['First reason', 'Second reason'];
    const responses = await Promise.all(attempts.map(note => patch(closed.id, { to: 'reopened', note })));
    t.assert.deepStrictEqual(responses.map(response => response.status).sort(), [200, 409]);
    t.assert.deepStrictEqual(outcome(responses.find(response => response.status === 409)), [409, 'INVALID_TRANSITION']);
    const winner = responses.findIndex(response => response.status === 200);
    const next = responses[winner].body;
    const result = await list(input);
    t.assert.strictEqual(result.status, 200);
    t.assert.strictEqual(result.body.length, 2);
    t.assert.deepStrictEqual(result.body.find(row => row.id === closed.id),
      { ...closed, status: 'reopened', superseded_by_id: next.id, updated_at: next.raised_at });
    t.assert.deepStrictEqual(result.body.find(row => row.id === next.id), next);
    t.assert.deepStrictEqual([next.status, next.supersedes_id, next.revision], ['open', closed.id, 2]);
    const events = (await history(next.id)).body.history;
    t.assert.strictEqual(events.length, 1);
    t.assert.strictEqual(JSON.parse(events[0].changes).note, attempts[winner]);
    t.assert.deepStrictEqual(await effects(input.siteId), { ...before, inspection_findings: 2, audit_events: before.audit_events + 2 });
  });

  await t.test('F-16 history returns only this finding audit in order and filters linked summaries', async t => {
    const { input } = await fixture();
    const links = await existingLinks(input.siteId);
    const created = await post({ ...input, ...links });
    t.assert.strictEqual(created.status, 201);
    t.assert.strictEqual((await post(input)).status, 201);
    const { id } = created.body;
    t.assert.strictEqual((await patch(id, { to: 'corrected', note: 'Correction recorded' })).status, 200);
    const other = await fixture(['owner']);
    const foreign = await post(other.input, 'owner');
    t.assert.strictEqual(foreign.status, 201);

    await gate(input.siteId, 'tasks', false, 'verifier');
    await gate(input.siteId, 'deviations', false, 'verifier');
    const verified = await patch(id, { to: 'verified', note: 'Verification recorded' }, 'verifier');
    t.assert.strictEqual(verified.status, 200);
    const verifiedView = (await detail(id, 'owner')).body;
    t.assert.strictEqual(verifiedView.task.id, links.taskId);
    t.assert.strictEqual(verifiedView.deviation.id, links.deviationId);
    t.assert.deepStrictEqual(verified.body, { ...verifiedView, task: null, deviation: null });

    const response = await history(id.toUpperCase());
    t.assert.strictEqual(response.status, 200);
    t.assert.deepStrictEqual(response.body.finding, verified.body);
    const events = response.body.history;
    t.assert.strictEqual(events.length, 3);
    t.assert.ok(events.every(event => event.entity_id === id && event.entity_type === 'inspection_finding'));
    const ordered = events.map(event => `${event.at}/${event.id}`);
    t.assert.deepStrictEqual(ordered, [...ordered].sort());

    t.assert.deepStrictEqual(outcome(await history(id, 'viewer')), [403, 'FORBIDDEN']);
    // No membership on the foreign site (F-22): the answer is the one for a site that does not exist.
    t.assert.deepStrictEqual(outcome(await history(foreign.body.id)), [404, 'SITE_NOT_FOUND']);
    t.assert.deepStrictEqual(outcome(await history(id, 'anonymous')), [401, 'AUTH_REQUIRED']);
    t.assert.deepStrictEqual(outcome(await history('invalid')), [400, 'VALIDATION_ERROR']);
    t.assert.deepStrictEqual(outcome(await history(randomUUID())), [404, 'FINDING_NOT_FOUND']);
    await gate(input.siteId, 'hse', false, 'verifier');
    t.assert.deepStrictEqual(outcome(await history(id)), [403, 'MODULE_FORBIDDEN']);
  });

  await t.test('F-17 same-status requests return the current view without touching timestamps or audit', async t => {
    const { input } = await fixture();
    const created = await post(input);
    t.assert.strictEqual(created.status, 201);
    const { id } = created.body;
    const before = await effects(input.siteId);
    const open = await patch(id, { to: 'open' }, 'verifier');
    t.assert.strictEqual(open.status, 200);
    t.assert.deepStrictEqual(open.body, created.body);
    t.assert.deepStrictEqual(await effects(input.siteId), before);

    const correction = await patch(id, { to: 'corrected', note: 'Correction recorded' });
    t.assert.strictEqual(correction.status, 200);
    const repeat = await patch(id, { to: 'corrected' });
    t.assert.strictEqual(repeat.status, 200);
    t.assert.deepStrictEqual(repeat.body, correction.body);
    t.assert.deepStrictEqual(outcome(await patch(id, { to: 'corrected' }, 'verifier')), [403, 'FORBIDDEN']);
    t.assert.deepStrictEqual(await effects(input.siteId), { ...before, audit_events: before.audit_events + 1 });
  });

  await t.test('F-18 validates status payloads and requires bounded, nonempty notes', async t => {
    const { input } = await fixture();
    const created = await post(input);
    t.assert.strictEqual(created.status, 201);
    const { id } = created.body;
    const before = await effects(input.siteId);
    for (const body of [{}, { to: 'unknown' }, { to: 'actioned', status: 'verified' }, { to: 'actioned', note: 42 },
      { to: 'corrected' }, { to: 'corrected', note: ' \t ' }, { to: 'corrected', note: 'x'.repeat(2001) }]) {
      t.assert.deepStrictEqual(outcome(await patch(id, body)), [400, 'VALIDATION_ERROR']);
    }
    t.assert.deepStrictEqual(outcome(await patch(id, [])), [400, 'INVALID_JSON']);
    t.assert.deepStrictEqual(outcome(await patch('invalid', { to: 'actioned' })), [400, 'VALIDATION_ERROR']);
    t.assert.deepStrictEqual(outcome(await patch(randomUUID(), { to: 'actioned' })), [404, 'FINDING_NOT_FOUND']);
    t.assert.deepStrictEqual(outcome(await patch(id, { to: 'actioned' }, 'anonymous')), [401, 'AUTH_REQUIRED']);
    t.assert.deepStrictEqual(await effects(input.siteId), before);
    t.assert.deepStrictEqual((await detail(id)).body, created.body);

    const maxNote = 'x'.repeat(2000);
    t.assert.strictEqual((await patch(id, { to: 'corrected', note: ` ${maxNote} ` })).status, 200);
    const corrected = await effects(input.siteId);
    t.assert.deepStrictEqual(outcome(await patch(id, { to: 'verified' }, 'verifier')), [400, 'VALIDATION_ERROR']);
    t.assert.deepStrictEqual(await effects(input.siteId), corrected);
    t.assert.strictEqual((await patch(id, { to: 'verified', note: 'Verification recorded' }, 'verifier')).status, 200);
    t.assert.strictEqual((await patch(id, { to: 'closed' }, 'verifier')).status, 200);
    const closed = await effects(input.siteId);
    t.assert.deepStrictEqual(outcome(await patch(id, { to: 'reopened' })), [400, 'VALIDATION_ERROR']);
    t.assert.deepStrictEqual(await effects(input.siteId), closed);
  });

  await t.test('F-19 link idempotency is atomic and key-scoped', async t => {
    await t.test('F-19-1 rejects an invalid event link without shadow tasks, events or audit', async t => {
      const { input } = await fixture();
      const before = await effects(input.siteId);
      const response = await post({ ...input, task: taskInput, hseEventId: randomUUID() });
      t.assert.deepStrictEqual(outcome(response), [404, 'HSE_NOT_FOUND']);
      t.assert.deepStrictEqual(await effects(input.siteId), before);
    });

    await t.test('F-19-2 releases a key after link validation fails and accepts its corrected reuse', async t => {
      const { input } = await fixture();
      const key = randomUUID();
      const before = await effects(input.siteId);
      const failed = await post({ ...input, task: taskInput, hseEventId: randomUUID() }, 'editor', key);
      t.assert.deepStrictEqual(outcome(failed), [404, 'HSE_NOT_FOUND']);
      t.assert.deepStrictEqual(await effects(input.siteId), before);
      t.assert.strictEqual(await db.get('SELECT key FROM idempotency_keys WHERE key = ?', key), undefined);

      const created = await post({ ...input, task: taskInput }, 'editor', key);
      t.assert.strictEqual(created.status, 201);
      const written = await effects(input.siteId);
      t.assert.deepStrictEqual([written.inspection_findings, written.tasks, written.hse_events, written.task_events], [1, 1, 0, 1]);
      t.assert.deepStrictEqual(written, { ...before, inspection_findings: before.inspection_findings + 1,
        tasks: before.tasks + 1, task_events: before.task_events + 1, audit_events: before.audit_events + 1 });
      const audit = await listAuditEvents(db, { siteId: input.siteId, entityType: 'inspection_finding' }, users.owner);
      t.assert.strictEqual(audit.length, 1);
      t.assert.deepStrictEqual([audit[0].entity_id, audit[0].action], [created.body.id, 'create']);
    });

    await t.test('F-19-3 deduplication is scoped to the idempotency key', async t => {
      const { input } = await fixture();
      const first = await post(input);
      const second = await post(input);
      t.assert.strictEqual(first.status, 201);
      t.assert.strictEqual(second.status, 201);
      t.assert.notStrictEqual(first.body.id, second.body.id);

      const key = randomUUID();
      const original = await post(input, 'editor', key);
      const replay = await post(input, 'editor', key);
      t.assert.strictEqual(original.status, 201);
      t.assert.strictEqual(replay.status, 201);
      // Compare status and body, not the volatile rate-limit response headers.
      t.assert.deepStrictEqual(replay.body, original.body);
      const ids = [first.body.id, second.body.id, original.body.id];
      t.assert.strictEqual(new Set(ids).size, 3);
      const written = await effects(input.siteId);
      t.assert.strictEqual(written.inspection_findings, 3);
      t.assert.strictEqual(written.hse_events, 0);
      const audit = await listAuditEvents(db, { siteId: input.siteId, entityType: 'inspection_finding' }, users.owner);
      t.assert.strictEqual(audit.length, 3);
    });
  });
});
