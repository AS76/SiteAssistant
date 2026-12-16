import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createSite, updateSiteAssistant } from '../server/repository.mjs';
import { chat } from '../server/assistant.mjs';
import { authFixture } from './helpers/auth.mjs';
import { openSqliteTestDb } from './helpers/db.mjs';
import { authorizationAck, governanceFor, governancePrivacyConfig } from './helpers/assistant-governance.mjs';

// P1.5 data matrix: the tool layer, not the model or the UI, decides which fields reach the
// provider. These tests read the tool-result messages actually posted back to the fake
// provider, so a field added to a SELECT fails here before it can leave the server.
// The disclosure/authorization gate (H3-6c) is satisfied with a synthetic disclosure.
const gate = governanceFor({ privacyConfig: governancePrivacyConfig() });

const NOW = new Date('2026-12-02T10:00:00.000Z');
const CREATED_AT = '2026-11-01T08:00:00.000Z';
const FORBIDDEN_FIELDS = ['assigned_to', 'executor', 'verifier', 'problem_description',
  'plan', 'actual', 'impediments', 'next_step'];
// Values that must never travel either: names and free-text narrative, not just their columns.
const SENSITIVE_VALUES = ['Synthetic Worker A', 'Synthetic Worker B', 'Synthetic private narrative'];

const reply = message => ({ ok: true, json: async () => ({ model: 'fake', choices: [{ message }], usage: { total_tokens: 10 } }) });
const toolCall = (name, args) => ({ id: `call_${name}_${args.family}`, type: 'function',
  function: { name, arguments: JSON.stringify(args) } });

function fakeProvider(turns) {
  const bodies = [];
  const fetchImpl = async (url, options) => {
    bodies.push(JSON.parse(options.body));
    const message = turns.shift();
    if (!message) throw new Error(`Unexpected provider call ${bodies.length}`);
    return reply(message);
  };
  return { bodies, fetchImpl };
}

async function fixture() {
  const database = await openSqliteTestDb();
  const db = database.db;
  const auth = await authFixture(db);
  const site = await createSite(db, { code: randomUUID(), name: 'Synthetic privacy site' });
  for (const role of ['owner', 'viewer']) await db.run('INSERT INTO site_members VALUES (?, ?, ?)', site.id, auth.users[role].id, role);
  await updateSiteAssistant(db, site.id, { enabled: true, ...authorizationAck(gate) }, auth.users.owner, gate);

  for (const [number, status] of [['DEV-901', 'open'], ['DEV-902', 'closed']]) {
    await db.run(`INSERT INTO deviations (id, site_id, deviation_no, title, problem_description, status, priority,
      assigned_to, creation_date, created_at) VALUES (?, ?, ?, ?, ?, ?, 'high', ?, '2026-12-01', ?)`,
    randomUUID(), site.id, number, `Synthetic deviation ${number}`, 'Synthetic private narrative', status, 'Synthetic Worker A', CREATED_AT);
  }
  await db.run(`INSERT INTO tasks (id, site_id, title, area, executor, verifier, priority, due_date, status, created_at)
    VALUES (?, ?, 'Synthetic task', 'Area 1', ?, ?, 'medium', '2026-12-04', 'todo', ?)`,
  randomUUID(), site.id, 'Synthetic Worker A', 'Synthetic Worker B', CREATED_AT);
  for (const day of ['2026-12-02', '2026-11-25']) {
    await db.run(`INSERT INTO diary (id, site_id, operational_date, shift, plan, actual, impediments, next_step, created_at)
      VALUES (?, ?, ?, 'day', ?, ?, ?, ?, ?)`,
    randomUUID(), site.id, day, 'Synthetic private narrative', 'Synthetic private narrative',
    'Synthetic private narrative', 'Synthetic private narrative', CREATED_AT);
  }
  return { db, auth, site, close: database.close };
}

const ask = (db, site, user, content, options) => chat(db,
  { siteId: site.id, user, messages: [{ role: 'user', content }], view: 'overview', language: 'it' },
  { governance: gate, ...options });

function toolMessages(body) {
  return body.messages.filter(message => message.role === 'tool');
}

test('assistant: find_records exposes only the allowlisted columns of deviations, tasks and diary', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  const families = ['deviations', 'tasks', 'diary'];
  const probe = fakeProvider([
    { role: 'assistant', content: '', tool_calls: families.map(family => toolCall('find_records', { family })) },
    { role: 'assistant', content: 'Ho letto i record.' },
  ]);
  await ask(db, site, auth.users.viewer, 'Mostrami deviazioni, attività e diario', { fetchImpl: probe.fetchImpl, apiKey: 'test-key', now: NOW });

  const messages = toolMessages(probe.bodies[1]);
  assert.equal(messages.length, families.length);
  const rows = {};
  for (const message of messages) {
    const result = JSON.parse(message.content);
    assert.ok(families.includes(result.family), 'a tool message must name its family');
    assert.ok(result.rows.length > 0, `${result.family}: the fixture rows must still be returned`);
    rows[result.family] = result.rows;
    for (const field of FORBIDDEN_FIELDS) {
      assert.ok(!message.content.includes(field), `${result.family}: the tool result must not carry ${field}`);
    }
    for (const value of SENSITIVE_VALUES) {
      assert.ok(!message.content.includes(value), `${result.family}: the tool result must not carry the value ${value}`);
    }
    for (const row of result.rows) {
      assert.deepEqual(Object.keys(row).filter(key => FORBIDDEN_FIELDS.includes(key)), [],
        `${result.family}: no row may expose a withheld field`);
    }
  }

  // The allowed fields are still there: the filter narrows, it does not empty the record.
  for (const row of rows.deviations) {
    assert.deepEqual(Object.keys(row), ['id', 'deviation_no', 'title', 'status', 'priority', 'creation_date', 'closed_date']);
  }
  assert.deepEqual(Object.keys(rows.tasks[0]), ['id', 'title', 'status', 'priority', 'due_date']);
  assert.deepEqual(Object.keys(rows.diary[0]), ['id', 'operational_date', 'shift']);
  assert.deepEqual(rows.diary.map(row => row.operational_date), ['2026-12-02', '2026-11-25']);
});

test('assistant: the withheld fields are not searchable either', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  // A text filter on withheld content must not act as an oracle: the diary has no searchable
  // column left, and a deviation free-text match cannot confirm the narrative it is part of.
  const probe = fakeProvider([
    { role: 'assistant', content: '', tool_calls: [
      toolCall('find_records', { family: 'diary', text: 'Synthetic private narrative' }),
      toolCall('find_records', { family: 'deviations', text: 'Synthetic private narrative' }),
    ] },
    { role: 'assistant', content: 'Nessun record pertinente.' },
  ]);
  await ask(db, site, auth.users.viewer, 'Cerca nel diario i lavori di oggi', { fetchImpl: probe.fetchImpl, apiKey: 'test-key', now: NOW });
  const messages = toolMessages(probe.bodies[1]);
  const diary = JSON.parse(messages.find(message => JSON.parse(message.content).family === 'diary').content);
  const deviations = JSON.parse(messages.find(message => JSON.parse(message.content).family === 'deviations').content);
  // The diary filter is not applied to withheld prose: every row is returned, none matched by it.
  assert.equal(diary.rows.length, 2);
  assert.equal(deviations.rows.length, 0);
});

test('assistant: count_records still counts every row of the filtered families', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  const families = ['deviations', 'tasks', 'diary'];
  const probe = fakeProvider([
    { role: 'assistant', content: '', tool_calls: families.map(family => toolCall('count_records', { family })) },
    { role: 'assistant', content: 'Ecco i conteggi.' },
  ]);
  await ask(db, site, auth.users.viewer, 'Quante deviazioni, attività e voci di diario ci sono?', { fetchImpl: probe.fetchImpl, apiKey: 'test-key', now: NOW });
  const totals = {};
  for (const message of toolMessages(probe.bodies[1])) {
    const result = JSON.parse(message.content);
    totals[result.family] = result.total;
  }
  assert.deepEqual(totals, { deviations: 2, tasks: 1, diary: 2 });
});
