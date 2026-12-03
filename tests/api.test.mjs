import { authFixture } from './helpers/auth.mjs';
import { createSite, requireRole, setMember } from '../server/repository.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApi, DEFAULT_BASE_URL, ApiError } from '../app/api.mjs';
import { createServer } from '../server/http.mjs';
import { openTestDb } from './helpers/db.mjs';
import { MemoryObjectStorage, syntheticProvenance } from './helpers/object-storage.mjs';

async function fixture(t) {
  const storage = await openTestDb();
  const bootstrap = await createSite(storage.db, { code: 'BOOTSTRAP', name: 'Synthetic bootstrap' });
  const { users, cookies } = await authFixture(storage.db, bootstrap);
  let cookie = cookies.owner;
  const server = createServer(storage.db, { storage: new MemoryObjectStorage() });
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await storage.close(); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const fetchImpl = async (url, options = {}) => {
    const response = await fetch(url, { ...options, headers: { ...options.headers, cookie } });
    if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
    return response;
  };
  return { baseUrl, bootstrap, users, db: storage.db, cookie, api: createApi({ baseUrl: `${baseUrl}/`, fetchImpl }) };
}

test('API client round-trip: sites, tasks, transitions/events and diary against the HTTP API', async t => {
  const { api, bootstrap, users, db } = await fixture(t);
  assert.deepEqual((await api.listSites()).map(site => site.id), [bootstrap.id]);
  const site = await api.createSite({ code: 'API-01', name: 'Example site', start: '2026-01-01' });
  await setMember(db, site.id, { user_id: users.verifier.id, role: 'verifier' }, users.owner);
  await setMember(db, site.id, { user_id: users.editor.id, role: 'editor' }, users.owner);
  assert.equal(site.start, '2026-01-01');
  assert.equal(site.end, null);
  const assignable = await api.listAssignable(site.id);
  assert.deepEqual(assignable.map(row => row.role), ['editor', 'owner', 'verifier']);
  const task = await api.createTask({ siteId: site.id, title: 'Example task', assignee: users.editor.name, reviewer: users.verifier.name,
    executor_id: users.editor.id, verifier_id: users.verifier.id, due: '2026-01-02' });
  const saved = await db.get('SELECT executor_id, verifier_id FROM tasks WHERE id = ?', task.id);
  assert.deepEqual({ ...saved }, { executor_id: users.editor.id, verifier_id: users.verifier.id });
  assert.equal(task.assignee, users.editor.name);
  assert.equal(task.reviewer, 'Example verifier');
  assert.equal(task.due, '2026-01-02');
  assert.deepEqual(await api.listTasks({ siteId: site.id, status: 'closed' }), []);
  assert.equal((await api.listTasks({ siteId: site.id }))[0].siteId, site.id);
  let updated = await api.transitionTask(task, { to: 'in_progress', actor: 'Example executor' });
  updated = await api.transitionTask(updated, { to: 'to_verify', actor: 'Example executor', note: 'Evidence' });
  const evidence = await api.createAttachment({
    entity_type: 'task', entity_id: task.id, filename: 'synthetic-evidence.pdf',
    blob: new Blob(['%PDF synthetic evidence'], { type: 'application/pdf' }),
    provenance: syntheticProvenance,
  });
  await api.login({ email: users.verifier.email, password: 'Synthetic-test-password!' });
  updated = await api.transitionTask(updated, { to: 'closed', actor: 'Example verifier', note: 'Checked' });
  assert.equal(updated.events.at(-1).action, 'verify');
  assert.equal(updated.events.at(-1).evidence_attachment_id, evidence.id);
  updated = await api.transitionTask(updated, { to: 'in_progress', actor: 'Example verifier', reason: 'Follow-up' });
  assert.equal(updated.events.length, 5);
  assert.equal(updated.events.at(-1).from_status, 'closed');
  assert.equal(updated.events.at(-1).to_status, 'in_progress');
  assert.equal(updated.events.at(-1).reason, 'Follow-up');
  assert.deepEqual(await api.getTask(task.id), updated);
  const diaryDate = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const diary = await api.createDiary({ siteId: site.id, date: diaryDate, shift: 'night', plan: 'Plan', actual: 'Actual', blockers: 'Delay', next: 'Next' });
  assert.equal(diary.blockers, 'Delay');
  assert.equal(diary.next, 'Next');
  assert.equal(diary.date, diaryDate);
  assert.ok(diary.createdAt);
  assert.deepEqual(await api.listDiary({ siteId: site.id }), [diary]);
  await assert.rejects(api.createDiary({ siteId: site.id, date: diary.date, shift: diary.shift }), error => error.status === 409 && error.code === 'DUPLICATE_DIARY');
  await api.login({ email: users.owner.email, password: 'Synthetic-test-password!' });
  await assert.rejects(api.createSite({ code: site.code, name: 'Duplicate' }), error => error instanceof ApiError && error.code === 'DUPLICATE_SITE_CODE');
});

test('site creation writes the initial owner membership and assignment together', async t => {
  const { api, db, users } = await fixture(t);
  const before = Date.now();
  const site = await api.createSite({ code: 'OWNER-BOOTSTRAP', name: 'Synthetic owner bootstrap' });
  const after = Date.now();

  const membership = await db.get('SELECT role FROM site_members WHERE site_id = ? AND user_id = ?', site.id, users.owner.id);
  assert.equal(membership.role, 'owner');
  const assignment = await db.get(`SELECT role, valid_from, valid_to, revoked_at, reason, created_by, updated_by
    FROM site_role_assignments WHERE site_id = ? AND user_id = ?`, site.id, users.owner.id);
  assert.equal(assignment.role, 'owner');
  assert.ok(Date.parse(assignment.valid_from) >= before && Date.parse(assignment.valid_from) <= after);
  assert.equal(assignment.valid_to, null);
  assert.equal(assignment.revoked_at, null);
  assert.equal(assignment.reason, 'site owner bootstrap');
  assert.equal(assignment.created_by, users.owner.id);
  assert.equal(assignment.updated_by, users.owner.id);
  assert.equal(await requireRole(db, site.id, users.owner, ['owner']), 'owner');
});

test('CORS permits the frontend origin on preflight, reads, writes and errors only', async t => {
  const { baseUrl, cookie } = await fixture(t);
  const origin = 'https://siteassistant.asassi.cloud';
  const preflight = await fetch(`${baseUrl}/api/sites`, { method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' } });
  assert.equal(preflight.status, 204);
  assert.equal(await preflight.text(), '');
  assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
  assert.match(preflight.headers.get('access-control-allow-methods'), /POST/);
  assert.match(preflight.headers.get('access-control-allow-headers'), /Content-Type/i);
  for (const path of ['/api/sites', '/api/missing']) {
    const response = await fetch(`${baseUrl}${path}`, { headers: { Origin: origin } });
    assert.equal(response.headers.get('access-control-allow-origin'), origin);
    assert.equal(response.headers.get('vary'), 'Origin');
  }
  const post = await fetch(`${baseUrl}/api/sites`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', cookie }, body: JSON.stringify({ code: 'CORS-01', name: 'Example' }) });
  assert.equal(post.status, 201);
  assert.equal(post.headers.get('access-control-allow-origin'), origin);
  for (const method of ['GET', 'OPTIONS']) {
    const response = await fetch(`${baseUrl}/api/sites`, { method, headers: { Origin: 'https://other.example' } });
    assert.equal(response.headers.get('access-control-allow-origin'), null);
  }
});

test('client defaults to the public API and preserves network and response errors', async () => {
  let requested;
  await createApi({ fetchImpl: async (url, options) => { requested = { url, options }; return new Response('[]'); } }).listSites();
  assert.equal(requested.url, `${DEFAULT_BASE_URL}/api/sites`);
  assert.deepEqual(requested.options, { credentials: 'include' });
  await assert.rejects(createApi({ fetchImpl: async () => { throw new TypeError('Failed to fetch'); } }).listSites(), error => error.code === 'NETWORK_ERROR' && error.message === 'apiUnavailable');
  await assert.rejects(createApi({ fetchImpl: async () => new Response('<html>Unavailable</html>', { status: 502 }) }).listSites(), error => error.code === 'INVALID_RESPONSE' && error.status === 502);
  await assert.rejects(createApi({ fetchImpl: async () => Response.json({ error: 'Conflict', code: 'INVALID_TRANSITION' }, { status: 409 }) }).getTask('example'), error => error.code === 'INVALID_TRANSITION' && error.status === 409);
});

test('auth client uses credentialed requests and retains 401/403/429 machine codes', async t => {
  const calls = [];
  const api = createApi({ baseUrl: '/', fetchImpl: async (url, options) => {
    calls.push({ url, options }); return Response.json({ user: { id: 'synthetic' }, roles: [] });
  } });
  await api.login({ email: 'owner@example.invalid', password: 'Synthetic password' });
  await api.me(); await api.logout();
  t.assert.deepStrictEqual(calls.map(call => call.url), ['/api/auth/login', '/api/auth/me', '/api/auth/logout']);
  for (const call of calls) t.assert.strictEqual(call.options.credentials, 'include');
  t.assert.strictEqual(calls[0].options.method, 'POST');
  t.assert.strictEqual(calls[2].options.method, 'POST');
  for (const [status, code] of [[401, 'AUTH_REQUIRED'], [403, 'FORBIDDEN'], [429, 'RATE_LIMITED']]) {
    let expired = false;
    const client = createApi({ onUnauthorized: () => { expired = true; }, fetchImpl: async () => Response.json({ code, error: 'Synthetic error' }, { status }) });
    await t.assert.rejects(() => client.me(), error => error.status === status && error.code === code);
    t.assert.strictEqual(expired, status === 401);
  }
});


test('password client retains the session on wrong current password but clears expired sessions', async t => {
  let code = 'INVALID_CREDENTIALS', cleared = 0;
  const calls = [];
  const api = createApi({ baseUrl: 'https://app.example.invalid', onUnauthorized: () => cleared++, fetchImpl: async (url, options) => {
    calls.push({ url, options });
    return Response.json({ code, error: 'Synthetic error' }, { status: 401 });
  } });
  await t.assert.rejects(() => api.changePassword({ current_password: 'Wrong', new_password: 'Synthetic-password!' }), error => error.code === code);
  t.assert.strictEqual(cleared, 0);
  t.assert.strictEqual(calls[0].options.credentials, 'include');
  t.assert.match(calls[0].url, /\/api\/auth\/password$/);
  code = 'AUTH_REQUIRED';
  await t.assert.rejects(() => api.changePassword({}));
  t.assert.strictEqual(cleared, 1);
  for (const method of ['requestAccess', 'forgotPassword']) await t.assert.rejects(() => api[method]({ email: 'synthetic@example.invalid' }));
  t.assert.deepStrictEqual(calls.slice(2).map(call => new URL(call.url).pathname), ['/api/auth/request', '/api/auth/forgot']);
});

test('re-authentication client keeps the session on a wrong password but clears a real expiry', async t => {
  let code = 'REAUTHENTICATION_FAILED', cleared = 0;
  const calls = [];
  const api = createApi({ baseUrl: 'https://app.example.invalid', onUnauthorized: () => cleared++, fetchImpl: async (url, options) => {
    calls.push({ url, options });
    return Response.json({ code, error: 'Password confirmation failed.' }, { status: 401 });
  } });
  await t.assert.rejects(() => api.reauthenticate({ password: 'Wrong-password!' }),
    error => error.status === 401 && error.code === 'REAUTHENTICATION_FAILED');
  t.assert.strictEqual(cleared, 0);
  t.assert.match(calls[0].url, /\/api\/auth\/reauthenticate$/);
  t.assert.strictEqual(calls[0].options.credentials, 'include');
  // Any other 401 from the same route is an expired session and must still clear it.
  code = 'AUTH_REQUIRED';
  await t.assert.rejects(() => api.reauthenticate({ password: 'Synthetic-test-password!' }),
    error => error.status === 401 && error.code === 'AUTH_REQUIRED');
  t.assert.strictEqual(cleared, 1);
});

test('task and diary lists accept site_id and siteId, and refuse unknown query parameters', async t => {
  const { baseUrl, bootstrap, cookie } = await fixture(t);
  const request = path => fetch(`${baseUrl}${path}`, { headers: { cookie } });
  for (const path of [`/api/tasks?site_id=${bootstrap.id}`, `/api/tasks?siteId=${bootstrap.id}`]) {
    const response = await request(path);
    assert.equal(response.status, 200, path);
    assert.ok(Array.isArray(await response.json()), path);
  }
  for (const path of [`/api/diary?site_id=${bootstrap.id}`, `/api/diary?siteId=${bootstrap.id}`]) {
    assert.equal((await request(path)).status, 200, path);
  }
  // A mistyped parameter must be an error, not a silently unfiltered list.
  for (const path of [`/api/tasks?site_id=${bootstrap.id}&nope=1`, `/api/diary?site_id=${bootstrap.id}&nope=1`]) {
    const response = await request(path);
    assert.equal(response.status, 400, path);
    assert.equal((await response.json()).code, 'VALIDATION_ERROR', path);
  }
  const bothNames = await request(`/api/tasks?site_id=${bootstrap.id}&siteId=${bootstrap.id}&status=`);
  assert.equal(bothNames.status, 200);
});

test('task client loads every page, preserving filters and mapping rows across the boundary', async () => {
  const rows = Array.from({ length: 202 }, (_, index) => ({
    id: `task-${index}`, site_id: 'site-a', due_date: '2026-10-30', last_block_note: 'Synthetic blocker',
  }));
  const calls = [];
  const api = createApi({ baseUrl: '/', fetchImpl: async url => {
    calls.push(url);
    const params = new URL(url, 'https://example.invalid').searchParams;
    const offset = Number(params.get('offset')), limit = Number(params.get('limit'));
    return Response.json(rows.slice(offset, offset + limit));
  } });
  const tasks = await api.listTasks({ siteId: 'site-a', status: 'blocked' });
  assert.deepEqual(calls, [
    '/api/tasks?limit=200&offset=0&siteId=site-a&status=blocked',
    '/api/tasks?limit=200&offset=200&siteId=site-a&status=blocked',
  ]);
  assert.deepEqual(tasks.map(task => task.id), rows.map(row => row.id));
  assert.equal(tasks.at(-1).siteId, 'site-a');
  assert.equal(tasks.at(-1).due, '2026-10-30');
  assert.equal(tasks.at(-1).last_block_note, 'Synthetic blocker');

  calls.length = 0;
  assert.deepEqual((await api.listTasks({ limit: '1', offset: '201' })).map(task => task.id), ['task-201']);
  assert.deepEqual(calls, ['/api/tasks?limit=1&offset=201', '/api/tasks?limit=1&offset=202']);
  calls.length = 0;
  await assert.rejects(api.listTasks({ limit: 1 }), { code: 'PAGINATION_LIMIT' });
  assert.equal(calls.length, 20);
});

test('task kind: ordinary by default, corrective on request, filterable, invalid rejected', async t => {
  const { api, bootstrap, baseUrl, cookie } = await fixture(t);
  const ordinary = await api.createTask({ siteId: bootstrap.id, title: 'Synthetic ordinary', assignee: 'Example executor', reviewer: 'Example verifier' });
  assert.equal(ordinary.kind, 'ordinary');
  const corrective = await api.createTask({ siteId: bootstrap.id, title: 'Synthetic corrective', assignee: 'Example executor', reviewer: 'Example verifier', kind: 'corrective' });
  assert.equal(corrective.kind, 'corrective');
  assert.equal((await api.getTask(corrective.id)).kind, 'corrective');
  const filtered = await api.listTasks({ site_id: bootstrap.id, kind: 'corrective' });
  assert.deepEqual(filtered.map(task => task.id), [corrective.id]);
  assert.equal((await api.listTasks({ site_id: bootstrap.id, kind: 'ordinary' })).length, 1);
  const invalid = await fetch(`${baseUrl}/api/tasks`, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify({ siteId: bootstrap.id, title: 'Bad kind', executor: 'A', verifier: 'B', kind: 'ignored' }) });
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).code, 'VALIDATION_ERROR');
  assert.equal((await fetch(`${baseUrl}/api/tasks?site_id=${bootstrap.id}&kind=ignored`, { headers: { cookie } })).status, 400);
});
