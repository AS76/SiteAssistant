import { authFixture } from './helpers/auth.mjs';
import { attachTaskEvidence } from './helpers/object-storage.mjs';
import test from 'node:test';
import { Readable } from 'node:stream';
import { createHash } from 'node:crypto';
import { createServer } from '../server/http.mjs';
import { createSite, getTask, transitionTask } from '../server/repository.mjs';
import { isPg, openTestDb } from './helpers/db.mjs';
import { createTaskResponse } from '../server/idempotency.mjs';

// Cross-origin access is granted only to the explicitly configured origin.
const corsOrigin = 'https://app.example.invalid';
// Each race test creates a PostgreSQL schema and runs the migrations before the
// two requests start. That setup, not the race, can take about ten seconds on a
// loaded CI runner; keep the assertions unchanged and give the whole test 30s.
const raceTestTimeout = 30000;

// Exercise the actual HTTP request listener with byte streams, without opening
// a socket. Socket-based end-to-end coverage remains in server.test.mjs.
async function fixture(t, { race = false } = {}) {
  const database = await openTestDb();
  const { db } = database;
  t.after(database.close);
  const site = await createSite(db, { code: 'EXAMPLE-4', name: 'Example site' });
  const { users, cookies } = await authFixture(db, site);
  let storage = db;
  if (race) {
    let readers = 0;
    let release;
    const bothRead = new Promise(resolve => { release = resolve; });
    storage = {
      all: (...args) => db.all(...args),
      get: async (sql, ...params) => {
        const row = await db.get(sql, ...params);
        if (sql === 'SELECT * FROM idempotency_keys WHERE key = ?' && !row) {
          readers += 1;
          if (readers === 2) release();
          await bothRead;
        }
        return row;
      },
      transaction: fn => db.transaction(fn),
      isUniqueViolation: error => db.isUniqueViolation(error),
    };
  }
  const server = createServer(storage, { publicUrl: corsOrigin });
  const input = { siteId: site.id, title: 'Example task', executor: 'Example executor', verifier: 'Example verifier' };
  function post(path, body, { key, raw = JSON.stringify(body), chunks, headers = {}, as = 'owner' } = {}) {
    const request = Readable.from(chunks ?? [Buffer.from(raw)]);
    request.method = 'POST';
    request.url = path;
    request.headers = { 'content-type': 'application/json', cookie: cookies[as], ...headers };
    if (key !== undefined) request.headers['idempotency-key'] = key;
    return new Promise(resolve => {
      const responseHeaders = {};
      const response = {
        setHeader: (name, value) => { responseHeaders[name.toLowerCase()] = value; },
        writeHead: (status, values = {}) => {
          response.status = status;
          for (const [name, value] of Object.entries(values)) response.setHeader(name, value);
        },
        end: raw => resolve({ status: response.status, raw, body: JSON.parse(raw), headers: responseHeaders }),
      };
      server.emit('request', request, response);
    });
  }
  return { db, site, input, post, users, reopen: database.reopen };
}

test('POST diary derives its date from one server instant and stores zone and cutoff', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-03-29T03:59:00.000Z') });
  const { post, site } = await fixture(t);
  const input = { siteId: site.id };
  const entry = await post('/api/diary', input);
  t.assert.strictEqual(entry.status, 201);
  t.assert.strictEqual(entry.body.operational_date, '2026-03-28');
  t.assert.strictEqual(entry.body.shift, 'night');
  t.assert.strictEqual(entry.body.created_at, '2026-03-29T03:59:00.000Z');
  t.assert.strictEqual(entry.body.time_zone, 'Europe/Rome');
  t.assert.strictEqual(entry.body.day_cutoff_time, '06:00');
  const backdated = await post('/api/diary', { ...input, operational_date: '2026-01-01', shift: 'day', time_zone: 'Europe/Rome', motivation: 'Synthetic shift log review' });
  t.assert.strictEqual(backdated.status, 201);
  t.assert.strictEqual(backdated.body.operational_date, '2026-01-01');
  t.assert.strictEqual(backdated.body.shift, 'day');
  t.assert.strictEqual(backdated.body.time_zone, 'Europe/Rome');
  t.assert.strictEqual(backdated.body.day_cutoff_time, '06:00');
  for (const extra of [
    { time_zone: 'Invalid/Zone' }, { time_zone: 'UTC' }, { day_cutoff_time: '03:00' },
    { operational_date: '' }, { operational_date: null },
  ]) {
    const error = await post('/api/diary', { ...input, ...extra });
    t.assert.strictEqual(error.status, 400);
    t.assert.strictEqual(error.body.code, 'VALIDATION_ERROR');
  }
});

test('POST diary derives the date after the autumn cutoff', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-10-25T05:00:00.000Z') });
  const { post, site } = await fixture(t);
  const result = await post('/api/diary', { siteId: site.id });
  t.assert.strictEqual(result.status, 201);
  t.assert.strictEqual(result.body.operational_date, '2026-10-25');
  t.assert.strictEqual(result.body.shift, 'day');
});

test('double POST with one key replays the saved status and exact body, including after a task changes', async t => {
  const { post, input, db, users } = await fixture(t);
  const first = await post('/api/tasks', input, { key: 'example-retry' });
  t.assert.strictEqual(first.status, 201);
  await transitionTask(db, first.body.id, { to: 'in_progress', actor: input.executor });
  const second = await post('/api/tasks', input, { key: 'example-retry' });
  t.assert.strictEqual(second.status, first.status);
  t.assert.strictEqual(second.raw, first.raw);
  t.assert.strictEqual((await db.all('SELECT * FROM tasks')).length, 1);
  const saved = await db.get('SELECT * FROM idempotency_keys WHERE key = ?', 'example-retry');
  t.assert.strictEqual(saved.route, 'POST /api/tasks');
  t.assert.strictEqual(saved.status, first.status);
  t.assert.strictEqual(saved.body, first.raw);
  t.assert.strictEqual(saved.request_hash, createHash('sha256').update(users.owner.id).update(createHash('sha256').update(JSON.stringify(input)).digest('hex')).digest('hex'));
});

test('the same key with a different body returns 409 IDEMPOTENCY_KEY_REUSED', async t => {
  const { post, input, db, users } = await fixture(t);
  t.assert.strictEqual((await post('/api/tasks', input, { key: 'example-conflict' })).status, 201);
  const result = await post('/api/tasks', { ...input, title: 'Another example task' }, { key: 'example-conflict' });
  t.assert.strictEqual(result.status, 409);
  t.assert.strictEqual(result.body.code, 'IDEMPOTENCY_KEY_REUSED');
  t.assert.strictEqual((await db.all('SELECT * FROM tasks')).length, 1);
});

test('hashing uses raw UTF-8 bytes, including whitespace, key order and split multibyte characters', async t => {
  const { post, input, db, users } = await fixture(t);
  const raw = JSON.stringify({ ...input, title: 'Example café 🧱' });
  const bytes = Buffer.from(raw);
  const chunks = Array.from(bytes, byte => Buffer.from([byte]));
  const first = await post('/api/tasks', input, { key: 'example-bytes', raw, chunks });
  t.assert.strictEqual(first.status, 201);
  const saved = await db.get('SELECT * FROM idempotency_keys WHERE key = ?', 'example-bytes');
  t.assert.strictEqual(saved.request_hash, createHash('sha256').update(users.owner.id).update(createHash('sha256').update(bytes).digest('hex')).digest('hex'));
  t.assert.strictEqual((await post('/api/tasks', input, { key: 'example-bytes', raw })).raw, first.raw);
  const reordered = JSON.stringify({
    title: 'Example café 🧱', siteId: input.siteId, executor: input.executor, verifier: input.verifier,
  });
  for (const different of [` ${raw}`, reordered]) {
    const conflict = await post('/api/tasks', input, { key: 'example-bytes', raw: different });
    t.assert.strictEqual(conflict.status, 409);
    t.assert.strictEqual(conflict.body.code, 'IDEMPOTENCY_KEY_REUSED');
  }
});

test('two POSTs without a key still create distinct tasks and no stored keys', async t => {
  const { post, input, db, users } = await fixture(t);
  const first = await post('/api/tasks', input);
  const second = await post('/api/tasks', input);
  t.assert.strictEqual(first.status, 201);
  t.assert.strictEqual(second.status, 201);
  t.assert.notStrictEqual(first.body.id, second.body.id);
  t.assert.strictEqual((await db.all('SELECT * FROM tasks')).length, 2);
  t.assert.deepStrictEqual(await db.all('SELECT * FROM idempotency_keys'), []);
});

test('concurrent POSTs race on the primary key and commit exactly one task and response', { timeout: raceTestTimeout }, async t => {
  const { post, input, db } = await fixture(t, { race: true });
  const results = await Promise.all([
    post('/api/tasks', input, { key: 'example-concurrent' }),
    post('/api/tasks', input, { key: 'example-concurrent' }),
  ]);
  t.assert.deepStrictEqual(results.map(result => result.status), [201, 201]);
  t.assert.strictEqual(results[0].raw, results[1].raw);
  t.assert.strictEqual((await db.all('SELECT * FROM tasks')).length, 1);
  t.assert.strictEqual((await db.all('SELECT * FROM idempotency_keys')).length, 1);
  t.assert.strictEqual((await db.all('SELECT * FROM task_events')).length, 1);
});

test('concurrent POSTs with different bodies commit one task and reject the losing request', { timeout: raceTestTimeout }, async t => {
  const { post, input, db } = await fixture(t, { race: true });
  const results = await Promise.all([
    post('/api/tasks', input, { key: 'example-racing-conflict' }),
    post('/api/tasks', { ...input, title: 'Another example task' }, { key: 'example-racing-conflict' }),
  ]);
  t.assert.deepStrictEqual(results.map(result => result.status).sort(), [201, 409]);
  t.assert.strictEqual(results.find(result => result.status === 409).body.code, 'IDEMPOTENCY_KEY_REUSED');
  t.assert.strictEqual((await db.all('SELECT * FROM tasks')).length, 1);
  t.assert.strictEqual((await db.all('SELECT * FROM idempotency_keys')).length, 1);
});

test('failed task validation rolls back the key reservation and permits a corrected retry', async t => {
  const { post, input, db, users } = await fixture(t);
  const invalid = await post('/api/tasks', { ...input, title: '' }, { key: 'example-correction' });
  t.assert.strictEqual(invalid.status, 400);
  t.assert.deepStrictEqual(await db.all('SELECT * FROM tasks'), []);
  t.assert.deepStrictEqual(await db.all('SELECT * FROM idempotency_keys'), []);
  t.assert.strictEqual((await post('/api/tasks', input, { key: 'example-correction' })).status, 201);
});

test('failure while storing the response rolls back both the task and its reservation', async t => {
  if (isPg) { t.skip('Uses a SQLite RAISE trigger.'); return; }
  const { db, input } = await fixture(t);
  await db.exec(`CREATE TRIGGER fail_response BEFORE UPDATE ON idempotency_keys
    BEGIN SELECT RAISE(ABORT, 'Synthetic response failure'); END;`);
  const options = { key: 'example-rollback', requestHash: createHash('sha256').update(JSON.stringify(input)).digest('hex') };
  await t.assert.rejects(() => createTaskResponse(db, input, options), /Synthetic response failure/);
  t.assert.deepStrictEqual(await db.all('SELECT * FROM tasks'), []);
  t.assert.deepStrictEqual(await db.all('SELECT * FROM task_events'), []);
  t.assert.deepStrictEqual(await db.all('SELECT * FROM idempotency_keys'), []);
  await db.exec('DROP TRIGGER fail_response');
  t.assert.strictEqual((await createTaskResponse(db, input, options)).status, 201);
});

test('HTTP 5a preserves to/actor payloads, serializes events and returns stable transition conflicts', async t => {
  const { post, input, db, users } = await fixture(t);
  const missingSite = await post('/api/tasks', { ...input, siteId: 'unknown' });
  t.assert.strictEqual(missingSite.status, 404);
  t.assert.strictEqual(missingSite.body.code, 'SITE_NOT_FOUND');
  const missingTask = await post('/api/tasks/unknown/transition', { to: 'in_progress', actor: input.executor });
  t.assert.strictEqual(missingTask.status, 404);
  t.assert.strictEqual(missingTask.body.code, 'TASK_NOT_FOUND');
  const created = await post('/api/tasks', { ...input, verifier_id: users.verifier.id });
  t.assert.strictEqual(created.status, 201);
  const task = created.body;
  t.assert.strictEqual(typeof task.id, 'string');
  t.assert.strictEqual(task.created_at, new Date(task.created_at).toISOString());
  t.assert.strictEqual(task.events.length, 1);
  t.assert.strictEqual(task.events[0].action, 'create');
  const route = `/api/tasks/${task.id}/transition`;
  const move = (to, extra = {}) => post(route, { to, actor: input.executor, ...extra }, { as: extra.actor === input.verifier ? 'verifier' : 'owner' });
  const conflict = async (to, extra = {}) => {
    const before = await getTask(db, task.id);
    const result = await move(to, extra);
    t.assert.strictEqual(result.status, 409);
    t.assert.strictEqual(result.body.code, 'INVALID_TRANSITION');
    t.assert.deepStrictEqual(await getTask(db, task.id), before);
  };
  await conflict('closed', { actor: input.verifier, note: 'Example' });
  t.assert.strictEqual((await move('blocked', { reason: 'Example blocker' })).status, 200);
  await conflict('in_progress');
  const resumed = await move('todo');
  t.assert.strictEqual(resumed.status, 200);
  t.assert.strictEqual(resumed.body.blocked_from, null);
  t.assert.strictEqual(resumed.body.events.at(-1).action, 'resume');
  t.assert.strictEqual((await move('in_progress')).status, 200);
  t.assert.strictEqual((await move('to_verify', { note: 'Evidence' })).status, 200);
  await conflict('in_progress', { note: 'Self rejection' });
  const missingNote = await move('in_progress', { actor: input.verifier });
  t.assert.strictEqual(missingNote.status, 400);
  t.assert.strictEqual(missingNote.body.code, 'NOTE_REQUIRED');
  const rejected = await move('in_progress', { actor: input.verifier, note: 'Correction' });
  t.assert.strictEqual(rejected.status, 200);
  t.assert.strictEqual(rejected.body.events.at(-1).action, 'reject');
  t.assert.strictEqual((await move('to_verify', { note: 'Corrected' })).status, 200);
  await attachTaskEvidence(db, task.id, users.editor);
  t.assert.strictEqual((await move('closed', { actor: input.verifier, note: 'Checked' })).status, 200);
  const reopened = await move('in_progress', { actor: input.verifier, reason: 'Follow-up' });
  t.assert.strictEqual(reopened.status, 200);
  t.assert.strictEqual(reopened.body.events.at(-1).action, 'reopen');
  t.assert.deepStrictEqual(reopened.body.events.map(event => event.action), [
    'create', 'block', 'resume', 'start', 'submit', 'reject', 'submit', 'verify', 'reopen',
  ]);
  for (const event of reopened.body.events) {
    t.assert.strictEqual(typeof event.id, 'number');
    t.assert.strictEqual(typeof event.task_id, 'string');
    t.assert.strictEqual(event.at, new Date(event.at).toISOString());
  }
});

test('task POST permits the idempotency header for the configured origin', async t => {
  const { post, input } = await fixture(t);
  const result = await post('/api/tasks', input, {
    key: 'example-cors', headers: { origin: corsOrigin },
  });
  t.assert.strictEqual(result.status, 201);
  t.assert.match(result.headers['access-control-allow-headers'], /Idempotency-Key/i);
});
