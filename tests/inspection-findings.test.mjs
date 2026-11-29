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
    t.assert.deepStrictEqual(outcome(await post(foreign.input)), [403, 'FORBIDDEN']);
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
    t.assert.deepStrictEqual(outcome(await list(foreign.input)), [403, 'FORBIDDEN']);
    t.assert.deepStrictEqual(outcome(await detail(created.body.id)), [403, 'FORBIDDEN']);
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
});
