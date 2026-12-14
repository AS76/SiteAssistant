import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { openTestDb } from './helpers/db.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';
import { attachTaskEvidence } from './helpers/object-storage.mjs';
import { createServer } from '../server/http.mjs';
import { createSite, createTask, getTask } from '../server/repository.mjs';
import { createLoginLimiter, hashPassword, verifyPassword, SESSION_TTL, tokenHash } from '../server/auth.mjs';
import { MODULES } from '../server/module-access.mjs';
import { truncateIp } from '../server/auth-events.mjs';
import { seed } from '../server/seed.mjs';

async function fixture(t, options) {
  const database = await openTestDb(); t.after(database.close);
  const { db } = database;
  const site = await createSite(db, { code: 'AUTH', name: 'Synthetic auth site' });
  const auth = await authFixture(db, site);
  const request = requestListener(createServer(db, options));
  const as = (role, path, body, headers) => request(path, {
    method: body === undefined ? 'GET' : 'POST', body, headers, cookie: auth.cookies[role],
  });
  const task = await createTask(db, { siteId: site.id, title: 'Synthetic task', executor: auth.users.editor.name,
    verifier: auth.users.verifier.name, executor_id: auth.users.editor.id, verifier_id: auth.users.verifier.id });
  return { db, site, task, request, as, ...auth };
}

test('scrypt uses salted versioned hashes and rejects wrong passwords and unknown formats', async t => {
  const first = await hashPassword('Synthetic password'), second = await hashPassword('Synthetic password');
  t.assert.match(first, /^scrypt\$16384\$8\$1\$[a-f0-9]{32}\$[a-f0-9]{128}$/);
  t.assert.notStrictEqual(first, second);
  t.assert.strictEqual(await verifyPassword('Synthetic password', first), true);
  t.assert.strictEqual(await verifyPassword('Wrong', first), false);
  t.assert.strictEqual(await verifyPassword('Synthetic password', 'invalid'), false);
});

test('login normalizes email, emits HttpOnly cookie, persists only token hash and exposes safe me', async t => {
  const { db, request, users, site } = await fixture(t, { production: true });
  const result = await request('/api/auth/login', { method: 'POST', body: { email: ' OWNER@EXAMPLE.INVALID ', password: 'Synthetic-test-password!' }, headers: { 'user-agent': 'Synthetic agent' } });
  t.assert.strictEqual(result.status, 200);
  const cookie = result.headers['set-cookie'];
  t.assert.match(cookie, /^sa_session=[A-Za-z0-9_-]{43}; Path=\/api; HttpOnly; SameSite=Lax; Max-Age=604800; Secure$/);
  const token = cookie.split(';')[0].split('=')[1];
  const stored = await db.get('SELECT * FROM sessions WHERE token_hash = ?', tokenHash(token));
  t.assert.strictEqual(stored.token_hash.length, 64);
  t.assert.strictEqual(Date.parse(stored.expires_at) - Date.parse(stored.created_at), SESSION_TTL);
  t.assert.strictEqual(stored.user_agent, 'Synthetic agent');
  t.assert.strictEqual(stored.ip, '127.0.0.0');
  t.assert.doesNotMatch(JSON.stringify(stored), new RegExp(token));
  const me = await request('/api/auth/me', { cookie: cookie.split(';')[0] });
  const user = { ...users.owner, language: null, shared_demo: false };
  t.assert.deepStrictEqual(result.body, { user });
  t.assert.deepStrictEqual(me.body, { user, roles: [{ site_id: site.id, role: 'owner' }],
    // The session carries the requester's own effective modules, never the matrix.
    modules: { [site.id]: Object.fromEntries(MODULES.map(module => [module, true])) }, password_change_required: false });
  t.assert.doesNotMatch(JSON.stringify(result.body), /password|token|session_id/);
  for (const email of ['owner@example.invalid', 'missing@example.invalid']) {
    const failed = await request('/api/auth/login', { method: 'POST', body: { email, password: 'Wrong' } });
    t.assert.strictEqual(failed.status, 401); t.assert.strictEqual(failed.body.code, 'INVALID_CREDENTIALS');
    t.assert.strictEqual(failed.headers['set-cookie'], undefined);
  }
});

test('access audit captures login and logout metadata without credentials or complete IPs', async t => {
  const { db, request, users } = await fixture(t);
  const ip = '203.0.113.77';
  const headers = { 'user-agent': 'Synthetic audit agent' };
  const password = 'Synthetic-test-password!';
  const wrong = 'Synthetic-incorrect-password!';
  const at = Date.now();
  const submit = (password, email = users.owner.email) => request('/api/auth/login', {
    method: 'POST', body: { email, password }, ip, headers,
  });
  const signedIn = await submit(password);
  t.assert.strictEqual(signedIn.status, 200);
  t.assert.strictEqual((await submit(wrong)).status, 401);
  t.assert.strictEqual((await submit(wrong, 'absent@example.invalid')).status, 401);
  t.assert.strictEqual((await submit('')).status, 400);
  const cookie = signedIn.headers['set-cookie'].split(';')[0];
  const v6 = '2001:db8:abcd:1234:5678:9abc:def0:1234';
  const exit = () => request('/api/auth/logout', { method: 'POST', cookie, ip: v6, headers });
  t.assert.strictEqual((await exit()).status, 200);
  t.assert.strictEqual((await exit()).status, 401);

  const events = await db.all('SELECT * FROM auth_events WHERE user_agent = ?', headers['user-agent']);
  t.assert.deepStrictEqual(events.map(row => [row.event, row.user_id, row.outcome, row.ip, JSON.parse(row.detail_json).reason]).sort(), [
    ['login.failure', users.owner.id, 'failure', '203.0.113.0', 'invalid_credentials'],
    ['login.failure', users.owner.id, 'failure', '203.0.113.0', 'invalid_request'],
    ['login.failure', null, 'failure', '203.0.113.0', 'invalid_credentials'],
    ['login.success', users.owner.id, 'success', '203.0.113.0', undefined],
    ['logout', users.owner.id, 'success', '2001:db8:abcd::/48', undefined],
  ].sort());
  t.assert.ok(events.every(row => Date.parse(row.created_at) >= at && Date.parse(row.created_at) <= Date.now()));
  const payload = JSON.stringify(events);
  for (const secret of [password, wrong, cookie.slice('sa_session='.length), ip, v6]) t.assert.ok(!payload.includes(secret));
  t.assert.strictEqual((await db.get('SELECT ip FROM sessions WHERE token_hash = ?', tokenHash(cookie.slice('sa_session='.length)))).ip, '203.0.113.0');
  t.assert.strictEqual(truncateIp('::ffff:203.0.113.77'), '203.0.113.0');
  t.assert.strictEqual(truncateIp('2001:db8::abcd'), '2001:db8::/48');
  t.assert.strictEqual(truncateIp('::1'), '::/48');
  t.assert.strictEqual(truncateIp('invalid'), null);
});

test('concurrent requests with an expired cookie audit the session once', async t => {
  const { db, request, cookies, users } = await fixture(t);
  await db.run('UPDATE sessions SET expires_at = ? WHERE user_id = ?', '2020-01-01T00:00:00.000Z', users.owner.id);
  const options = { cookie: cookies.owner, ip: '203.0.113.77', headers: { 'user-agent': 'Synthetic expiry agent' } };
  const at = Date.now();
  const responses = await Promise.all(Array.from({ length: 4 }, () => request('/api/auth/me', options)));
  t.assert.deepStrictEqual(responses.map(response => response.status), [401, 401, 401, 401]);
  const events = await db.all("SELECT * FROM auth_events WHERE event = 'session.expired'");
  t.assert.strictEqual(events.length, 1);
  t.assert.strictEqual(events[0].user_id, users.owner.id);
  t.assert.strictEqual(events[0].ip, '203.0.113.0');
  t.assert.strictEqual(events[0].user_agent, options.headers['user-agent']);
  t.assert.ok(Date.parse(events[0].created_at) >= at);
  t.assert.strictEqual((await db.get('SELECT expiry_logged_at FROM sessions WHERE user_id = ?', users.owner.id)).expiry_logged_at, events[0].created_at);
});

// T5 step-up confirmation is fresh proof and a fresh bearer: the session that
// confirmed the password continues with a new cookie, and the one sent with the
// confirmation stops matching a session immediately.
test('reauthentication rotates the session bearer and invalidates the cookie used', async t => {
  const { db, request, cookies, users } = await fixture(t);
  const password = 'Synthetic-test-password!';
  const tokenOf = cookie => cookie.slice('sa_session='.length);
  const sessionOf = cookie => db.get('SELECT * FROM sessions WHERE token_hash = ?', tokenHash(tokenOf(cookie)));
  const reauth = cookie => request('/api/auth/reauthenticate', { method: 'POST', cookie, body: { password } });
  const before = await sessionOf(cookies.owner);

  const confirmed = await reauth(cookies.owner);
  t.assert.strictEqual(confirmed.status, 200);
  t.assert.match(confirmed.headers['set-cookie'],
    /^sa_session=[A-Za-z0-9_-]{43}; Path=\/api; HttpOnly; SameSite=Lax; Max-Age=604800/);
  const rotated = confirmed.headers['set-cookie'].split(';')[0];
  t.assert.notStrictEqual(rotated, cookies.owner);
  // The password handler returns the instant only: the bearer is not echoed back.
  t.assert.deepStrictEqual(Object.keys(confirmed.body), ['reauthenticated_at']);
  t.assert.ok(Date.parse(confirmed.body.reauthenticated_at));

  // The cookie sent with the confirmation is dead; the replacement continues the
  // same session row, with the same identity, creation instant and expiry.
  t.assert.strictEqual((await request('/api/auth/me', { cookie: cookies.owner })).status, 401);
  t.assert.strictEqual((await request('/api/auth/me', { cookie: rotated })).status, 200);
  t.assert.strictEqual(await sessionOf(cookies.owner), undefined);
  const after = await sessionOf(rotated);
  t.assert.strictEqual(after.id, before.id);
  t.assert.strictEqual(after.user_id, before.user_id);
  t.assert.strictEqual(after.created_at, before.created_at);
  t.assert.strictEqual(after.expires_at, before.expires_at);
  t.assert.strictEqual(after.revoked_at, null);
  t.assert.strictEqual(after.reauthenticated_at, confirmed.body.reauthenticated_at);
  t.assert.deepStrictEqual((await db.all(`SELECT event, outcome FROM auth_events
    WHERE user_id = ? AND event LIKE 'reauthentication.%'`, users.owner.id)).map(row => ({ ...row })),
  [{ event: 'reauthentication.success', outcome: 'success' }]);

  // A wrong password rotates nothing and records no success: the cookie still works.
  const editorSession = await sessionOf(cookies.editor);
  const refused = await request('/api/auth/reauthenticate', {
    method: 'POST', cookie: cookies.editor, body: { password: 'Wrong-password!' },
  });
  t.assert.strictEqual(refused.status, 401);
  t.assert.strictEqual(refused.body.code, 'REAUTHENTICATION_FAILED');
  t.assert.strictEqual(refused.headers['set-cookie'], undefined);
  t.assert.strictEqual((await request('/api/auth/me', { cookie: cookies.editor })).status, 200);
  t.assert.deepStrictEqual(await sessionOf(cookies.editor), editorSession);
  t.assert.deepStrictEqual((await db.all(`SELECT event FROM auth_events
    WHERE user_id = ? AND event LIKE 'reauthentication.%'`, users.editor.id)).map(row => ({ ...row })),
  [{ event: 'reauthentication.failure' }]);

  // A revoked, an expired or a disabled session is refused before the password is
  // read: no status change and no replacement cookie.
  await db.run('UPDATE sessions SET revoked_at = ? WHERE user_id = ?', new Date().toISOString(), users.verifier.id);
  await db.run('UPDATE sessions SET expires_at = ? WHERE user_id = ?', '2020-01-01T00:00:00.000Z', users.viewer.id);
  for (const role of ['verifier', 'viewer']) {
    const { token_hash, reauthenticated_at } = await sessionOf(cookies[role]);
    const denied = await reauth(cookies[role]);
    t.assert.strictEqual(denied.status, 401);
    t.assert.strictEqual(denied.headers['set-cookie'], undefined);
    const session = await sessionOf(cookies[role]);
    t.assert.strictEqual(session.token_hash, token_hash);
    t.assert.strictEqual(session.reauthenticated_at, reauthenticated_at);
  }
});

test('language preferences require a session, persist for personal accounts and reject shared demos', async t => {
  const { db, request, cookies, users } = await fixture(t);
  const patch = (body, cookie) => request('/api/auth/me/preferences', { method: 'PATCH', body, cookie });
  t.assert.strictEqual((await patch({ language: 'it' })).status, 401);
  for (const body of [{}, { language: null }, { language: 'it-IT' }, { language: 'de' }]) {
    const invalid = await patch(body, cookies.owner);
    t.assert.strictEqual(invalid.status, 400);
    t.assert.strictEqual(invalid.body.code, 'VALIDATION_ERROR');
  }
  const user = { ...users.owner, language: 'it', shared_demo: false };
  for (let i = 0; i < 2; i++) {
    const saved = await patch({ language: 'it' }, cookies.owner);
    t.assert.strictEqual(saved.status, 200);
    t.assert.deepStrictEqual(saved.body, { user });
  }
  t.assert.deepStrictEqual((await request('/api/auth/me', { cookie: cookies.owner })).body.user, user);
  t.assert.strictEqual((await db.get('SELECT language FROM users WHERE id = ?', user.id)).language, 'it');

  await db.run('UPDATE users SET shared_demo = true WHERE id = ?', user.id);
  const denied = await patch({ language: 'en' }, cookies.owner);
  t.assert.strictEqual(denied.status, 409);
  t.assert.strictEqual(denied.body.code, 'SHARED_DEMO_PREFERENCE');
  const login = await request('/api/auth/login', {
    method: 'POST', body: { email: user.email, password: 'Synthetic-test-password!' },
  });
  t.assert.strictEqual(login.status, 200);
  t.assert.deepStrictEqual(login.body, { user: { ...user, shared_demo: true } });
});

test('public health, protected routes, expiry, disabled users and revocation', async t => {
  const { db, request, as, cookies, users } = await fixture(t);
  const health = await request('/api/health');
  t.assert.strictEqual(health.status, 200);
  t.assert.strictEqual(typeof health.body.auth_bypass, 'boolean');
  t.assert.deepStrictEqual(health.body, { status: 'ok', auth_bypass: false });
  for (const path of ['/api/sites', '/api/tasks', '/api/diary', '/api/auth/me', '/api/missing', '/api/auth/logout']) {
    const result = await request(path); t.assert.strictEqual(result.status, 401); t.assert.strictEqual(result.body.code, 'AUTH_REQUIRED');
  }
  t.assert.strictEqual((await request('/api/sites', { cookie: 'sa_session=invalid' })).status, 401);
  t.assert.strictEqual((await request('/api/sites', { cookie: `${cookies.owner}; ${cookies.owner}` })).status, 401);
  await db.run('UPDATE sessions SET expires_at = ? WHERE user_id = ?', new Date().toISOString(), users.viewer.id);
  t.assert.strictEqual((await as('viewer', '/api/auth/me')).status, 401);
  await db.run('UPDATE users SET disabled_at = ? WHERE id = ?', new Date().toISOString(), users.editor.id);
  t.assert.strictEqual((await as('editor', '/api/auth/me')).status, 401);
  t.assert.strictEqual((await request('/api/auth/login', { method: 'POST', body: { email: users.editor.email, password: 'Synthetic-test-password!' } })).status, 401);
  const logout = await as('owner', '/api/auth/logout', {});
  t.assert.strictEqual(logout.status, 200); t.assert.match(logout.headers['set-cookie'], /Max-Age=0/);
  t.assert.ok((await db.get('SELECT revoked_at FROM sessions WHERE user_id = ?', users.owner.id)).revoked_at);
  t.assert.strictEqual((await as('owner', '/api/auth/me')).status, 401);
});

test('login limiter limits IP and account independently and slides its window', async t => {
  let now = 0;
  const limiter = createLoginLimiter({ now: () => now });
  const { db, request } = await fixture(t, { limiter });
  const attempt = (email = 'missing@example.invalid', ip = '127.0.0.1') => request('/api/auth/login', {
    method: 'POST', ip, body: { email, password: 'Wrong' },
  });
  for (let n = 0; n < 10; n++) { t.assert.strictEqual((await attempt()).status, 401); now += 1000; }
  const limited = await attempt(' MISSING@EXAMPLE.INVALID ');
  t.assert.strictEqual(limited.status, 429); t.assert.strictEqual(limited.body.code, 'RATE_LIMITED');
  t.assert.strictEqual(limited.headers['retry-after'], '890');
  t.assert.deepStrictEqual((await db.all("SELECT detail_json FROM auth_events WHERE event = 'login.failure'"))
    .map(row => JSON.parse(row.detail_json).reason).sort(), [...Array(10).fill('invalid_credentials'), 'rate_limited']);
  t.assert.strictEqual((await attempt('another@example.invalid')).status, 401);
  t.assert.strictEqual((await attempt('missing@example.invalid', '127.0.0.2')).status, 429);
  for (let n = 11; n < 50; n++) limiter.fail('127.0.0.1', `synthetic-${n}@example.invalid`);
  t.assert.strictEqual((await attempt('fresh@example.invalid')).status, 429);
  t.assert.strictEqual((await attempt('fresh@example.invalid', '127.0.0.2')).status, 401);
  now = 900000;
  t.assert.strictEqual((await attempt(undefined, '127.0.0.3')).status, 401);
  t.assert.strictEqual((await attempt()).status, 429);
  limiter.succeed('127.0.0.1', 'missing@example.invalid');
  t.assert.strictEqual((await attempt()).status, 401);
});

test('site isolation covers lists, details, diary, creation and idempotency replay', async t => {
  const { db, site, task, as, users } = await fixture(t);
  const other = await createSite(db, { code: 'OTHER', name: 'Other synthetic site' });
  const hidden = await createTask(db, { siteId: other.id, title: 'Hidden task', executor: 'A', verifier: 'B' });
  t.assert.deepStrictEqual((await as('viewer', '/api/sites')).body.map(row => row.id), [site.id]);
  t.assert.deepStrictEqual((await as('viewer', '/api/tasks')).body.map(row => row.id), [task.id]);
  for (const path of [`/api/sites/${other.id}`, `/api/tasks/${hidden.id}`, `/api/tasks?siteId=${other.id}`, `/api/diary?siteId=${other.id}`]) {
    t.assert.strictEqual((await as('owner', path)).status, 403);
  }
  const input = { siteId: site.id, title: 'New task', executor: 'A', verifier: 'B', actor: 'forged' };
  for (const [path, body] of [['/api/tasks', input], ['/api/diary', { siteId: site.id, shift: 'day' }], ['/api/sites', { code: 'NEW', name: 'New' }]]) {
    t.assert.strictEqual((await as('viewer', path, body)).status, 403);
  }
  const headers = { 'idempotency-key': 'shared-example-key' };
  t.assert.strictEqual((await as('editor', '/api/tasks', input, headers)).status, 201);
  t.assert.strictEqual((await as('verifier', '/api/tasks', input, headers)).status, 409);
  await db.run('DELETE FROM site_members WHERE site_id = ? AND user_id = ?', site.id, users.editor.id);
  t.assert.strictEqual((await as('editor', '/api/tasks', input, headers)).status, 403);
  t.assert.strictEqual((await as('owner', '/api/diary', { siteId: site.id, shift: 'day' })).status, 201);
  t.assert.deepStrictEqual((await as('editor', '/api/diary')).body, []);
});

test('session identity controls actions and self-review even with forged actors and changed names', async t => {
  const { db, task, as, users } = await fixture(t);
  const path = `/api/tasks/${task.id}/transition`;
  const move = (role, to, extra = {}) => as(role, path, { to, actor: 'forged owner', note: 'Synthetic evidence', reason: 'Synthetic reason', ...extra });
  t.assert.strictEqual((await move('viewer', 'in_progress')).status, 403);
  t.assert.strictEqual((await move('editor', 'in_progress')).body.events.at(-1).actor, users.editor.name);
  const submitted = await move('editor', 'to_verify');
  t.assert.strictEqual(submitted.body.submitted_by_id, users.editor.id);
  t.assert.strictEqual(submitted.body.submitted_by, users.editor.name);
  for (const to of ['closed', 'in_progress']) t.assert.strictEqual((await move('editor', to)).status, 403);
  await db.run("UPDATE site_members SET role = 'owner' WHERE user_id = ?", users.editor.id);
  await db.run("UPDATE users SET name = 'Renamed synthetic user' WHERE id = ?", users.editor.id);
  for (const to of ['closed', 'in_progress']) {
    const before = await getTask(db, task.id);
    const result = await move('editor', to);
    t.assert.strictEqual(result.status, 409); t.assert.strictEqual(result.body.code, 'INVALID_TRANSITION');
    t.assert.deepStrictEqual(await getTask(db, task.id), before);
  }
  const rejected = await move('verifier', 'in_progress');
  t.assert.strictEqual(rejected.body.events.at(-1).action, 'reject');
  await move('editor', 'to_verify');
  await move('owner', 'blocked');
  t.assert.strictEqual((await move('owner', 'to_verify')).body.submitted_by_id, users.editor.id);
  await attachTaskEvidence(db, task.id, users.owner);
  t.assert.strictEqual((await move('owner', 'closed')).body.events.at(-1).action, 'verify');
  await db.run("UPDATE site_members SET role = 'editor' WHERE user_id = ?", users.editor.id);
  const before = await getTask(db, task.id);
  const denied = await move('editor', 'in_progress');
  t.assert.strictEqual(denied.status, 403); t.assert.strictEqual(denied.body.code, 'FORBIDDEN');
  t.assert.deepStrictEqual(await getTask(db, task.id), before);
  t.assert.strictEqual((await move('verifier', 'in_progress')).body.events.at(-1).action, 'reopen');
});

for (const [action, to] of [['verify', 'closed'], ['reject', 'in_progress'], ['reopen', 'in_progress']]) {
  for (const assigned of [true, false]) {
    test(`${action} requires the designated verifier or site owner (verifier_id ${assigned ? 'assigned' : 'NULL'})`, async t => {
      const { db, site, as, users } = await fixture(t);
      // A second verifier shares the display name, but has a different identity.
      await db.run("UPDATE site_members SET role = 'verifier' WHERE site_id = ? AND user_id = ?", site.id, users.viewer.id);
      await db.run('UPDATE users SET name = ? WHERE id = ?', users.verifier.name, users.viewer.id);
      for (const reviewer of ['editor', 'viewer', 'verifier', 'owner']) {
        await t.test(reviewer === 'viewer' ? 'non-designated verifier' : `session ${reviewer}`, async t => {
          const created = await as('editor', '/api/tasks', {
            siteId: site.id, title: 'Synthetic review authorization',
            executor: users.editor.name, executor_id: users.editor.id,
            verifier: users.verifier.name, verifier_id: assigned ? users.verifier.id : null,
          });
          t.assert.strictEqual(created.status, 201);
          const task = created.body;
          const saved = await getTask(db, task.id);
          t.assert.strictEqual(saved.executor_id, users.editor.id);
          t.assert.strictEqual(saved.verifier_id, assigned ? users.verifier.id : null);
          const path = `/api/tasks/${task.id}/transition`;
          const move = (role, target, extra = {}) => as(role, path, {
            to: target, actor: users.verifier.name, verifier_id: users[role].id,
            note: 'Synthetic evidence', reason: 'Synthetic follow-up', ...extra,
          });
          t.assert.strictEqual((await move('editor', 'in_progress')).status, 200);
          t.assert.strictEqual((await move('editor', 'to_verify')).status, 200);
          if (action === 'verify') await attachTaskEvidence(db, task.id, users.editor);
          if (action === 'reopen') {
            const closed = await move('owner', 'closed', { waiver: true, reason: 'Synthetic evidence unavailable' });
            t.assert.strictEqual(closed.status, 200);
            t.assert.strictEqual(closed.body.events.at(-1).action, 'close');
          }
          const before = await getTask(db, task.id);
          const result = await move(reviewer, to);
          if (reviewer === 'owner' || (assigned && reviewer === 'verifier')) {
            t.assert.strictEqual(result.status, 200);
            t.assert.strictEqual(result.body.status, to);
            t.assert.strictEqual(result.body.events.at(-1).action, action);
            t.assert.strictEqual(result.body.events.length, before.events.length + 1);
            const after = await getTask(db, task.id);
            t.assert.deepStrictEqual(after.events.slice(0, before.events.length), before.events);
          } else {
            t.assert.strictEqual(result.status, 403);
            t.assert.strictEqual(result.body.code, 'FORBIDDEN');
            t.assert.deepStrictEqual(await getTask(db, task.id), before);
          }
        });
      }
    });
  }
}

test('assignable exposes only active writing members and no contact or credential data', async t => {
  const { db, site, as, users } = await fixture(t);
  const path = `/api/sites/${site.id}/assignable`;
  const expected = ['editor', 'owner', 'verifier'].map(role => ({ user_id: users[role].id, name: users[role].name, role }));
  for (const role of ['owner', 'editor', 'verifier']) {
    const result = await as(role, path);
    t.assert.strictEqual(result.status, 200);
    t.assert.deepStrictEqual(result.body, expected);
    t.assert.doesNotMatch(JSON.stringify(result.body), /email|password|hash|@/i);
  }
  t.assert.strictEqual((await as('viewer', path)).status, 403);
  const other = await createSite(db, { code: 'UNASSIGNED', name: 'Other synthetic site' });
  t.assert.strictEqual((await as('owner', `/api/sites/${other.id}/assignable`)).status, 403);
  for (const id of [randomUUID(), 'missing']) t.assert.strictEqual((await as('owner', `/api/sites/${id}/assignable`)).status, 404);
  await db.run('UPDATE users SET disabled_at = ? WHERE id = ?', new Date().toISOString(), users.verifier.id);
  t.assert.deepStrictEqual((await as('editor', path)).body, expected.slice(0, 2));
});

test('free-name HTTP creation leaves IDs null and preserves current owner-only session review', async t => {
  const { db, site, as, users } = await fixture(t);
  const created = await as('editor', '/api/tasks', { siteId: site.id, title: 'Synthetic external task',
    executor: 'External synthetic team', verifier: users.verifier.name });
  t.assert.strictEqual(created.status, 201);
  const task = await getTask(db, created.body.id);
  t.assert.strictEqual(task.executor_id, null);
  t.assert.strictEqual(task.verifier_id, null);
  const path = `/api/tasks/${task.id}/transition`;
  for (const to of ['in_progress', 'to_verify']) {
    t.assert.strictEqual((await as('editor', path, { to, note: 'Synthetic evidence' })).status, 200);
  }
  await attachTaskEvidence(db, task.id, users.editor);
  t.assert.strictEqual((await as('verifier', path, { to: 'closed', note: 'Synthetic review' })).status, 403);
  t.assert.strictEqual((await as('owner', path, { to: 'closed', note: 'Synthetic review' })).status, 200);
});

test('designated verifier cannot review their own submission even after a name change', async t => {
  const { db, task, as, users } = await fixture(t);
  const path = `/api/tasks/${task.id}/transition`;
  for (const to of ['in_progress', 'to_verify']) {
    t.assert.strictEqual((await as('verifier', path, { to, note: 'Synthetic evidence' })).status, 200);
  }
  await attachTaskEvidence(db, task.id, users.editor);
  await db.run("UPDATE users SET name = 'Renamed synthetic verifier' WHERE id = ?", users.verifier.id);
  const before = await getTask(db, task.id);
  for (const to of ['closed', 'in_progress']) {
    const result = await as('verifier', path, { to, actor: 'Forged actor', note: 'Synthetic review' });
    t.assert.strictEqual(result.status, 409);
    t.assert.strictEqual(result.body.code, 'INVALID_TRANSITION');
    t.assert.deepStrictEqual(await getTask(db, task.id), before);
  }
  t.assert.strictEqual((await as('owner', path, { to: 'closed', note: 'Synthetic owner review' })).status, 200);
});

test('legacy submitter fallback prevents self-review and missing identity returns explicit 400', async t => {
  const { db, task, as, users } = await fixture(t);
  await db.run("UPDATE tasks SET status = 'to_verify', submitted_by = ? WHERE id = ?", users.verifier.name, task.id);
  const path = `/api/tasks/${task.id}/transition`;
  for (const to of ['in_progress', 'closed']) {
    t.assert.strictEqual((await as('verifier', path, { to, actor: 'Other', note: 'Evidence' })).status, 409);
  }
  await db.run('UPDATE tasks SET submitted_by = NULL WHERE id = ?', task.id);
  const result = await as('verifier', path, { to: 'in_progress', note: 'Evidence' });
  t.assert.strictEqual(result.status, 400); t.assert.strictEqual(result.body.code, 'SUBMITTER_REQUIRED');
});

test('owners manage members, assignments validate site roles and constraints reject invalid references', async t => {
  const { db, site, task, as, users } = await fixture(t);
  const path = `/api/sites/${site.id}/members`;
  for (const role of ['viewer', 'editor', 'verifier']) {
    t.assert.strictEqual((await as(role, path)).status, 403);
    t.assert.strictEqual((await as(role, path, { user_id: users.viewer.id, role: 'owner' })).status, 403);
  }
  t.assert.strictEqual((await as('owner', path)).body.length, 4);
  t.assert.strictEqual((await as('owner', path, { user_id: users.viewer.id, role: 'editor' })).status, 200);
  t.assert.strictEqual((await as('viewer', '/api/auth/me')).body.roles[0].role, 'editor');
  t.assert.strictEqual((await as('owner', path, { user_id: users.viewer.id, role: null })).status, 200);
  t.assert.strictEqual((await as('viewer', `/api/tasks/${task.id}`)).status, 403);
  t.assert.strictEqual((await as('owner', path, { user_id: users.owner.id.toUpperCase(), role: null })).status, 400);
  t.assert.strictEqual((await as('owner', path, { user_id: 'invalid', role: 'viewer' })).status, 400);
  const input = { siteId: site.id, title: 'New', executor: 'A', verifier: 'B' };
  for (const extra of [{ executor_id: 'invalid' }, { verifier_id: users.editor.id }, { executor_id: users.viewer.id }, { executor_id: users.verifier.id, verifier_id: users.verifier.id.toUpperCase() }]) {
    t.assert.strictEqual((await as('owner', '/api/tasks', { ...input, ...extra })).status, 400);
  }
  const created = await as('owner', '/api/sites', { code: 'NEW', name: 'Synthetic new site' });
  t.assert.strictEqual(created.status, 201);
  t.assert.strictEqual((await as('owner', `/api/sites/${created.body.id}/members`)).body[0].role, 'owner');
  await t.assert.rejects(() => db.run('UPDATE users SET email = ? WHERE id = ?', users.owner.email.toUpperCase(), users.editor.id));
  for (const column of ['executor_id', 'verifier_id', 'submitted_by_id']) {
    await t.assert.rejects(() => db.run(`UPDATE tasks SET ${column} = ? WHERE id = ?`, randomUUID(), task.id), /foreign key/i);
  }
});

test('CORS credentials use the configured origin, deny the legacy origin and preflight needs no session', async t => {
  const origin = 'https://app.example.invalid';
  const legacy = 'https://siteassistant.asassi.cloud';
  const { request } = await fixture(t, { publicUrl: origin });
  const result = await request('/api/tasks', {
    method: 'OPTIONS',
    headers: { origin, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' },
  });
  t.assert.strictEqual(result.status, 204);
  t.assert.strictEqual(result.headers['access-control-allow-credentials'], 'true');
  t.assert.strictEqual(result.headers['access-control-allow-origin'], origin);
  t.assert.strictEqual(result.headers.vary, 'Origin');
  for (const header of ['Authorization', 'Cookie', 'Idempotency-Key']) t.assert.ok(result.headers['access-control-allow-headers'].includes(header));
  // The legacy host is not special-cased: it is allowed only when it is the configured origin.
  for (const denied of [legacy, 'https://other.example']) {
    const response = await request('/api/tasks', { headers: { origin: denied } });
    t.assert.strictEqual(response.headers['access-control-allow-origin'], undefined);
    t.assert.strictEqual(response.headers['access-control-allow-credentials'], undefined);
  }
  t.assert.strictEqual((await request('/api/tasks', { headers: { origin: legacy } })).status, 401);

  const configuredLegacy = await fixture(t, { publicUrl: legacy });
  const allowed = await configuredLegacy.request('/api/tasks', { method: 'OPTIONS', headers: { origin: legacy } });
  t.assert.strictEqual(allowed.status, 204);
  t.assert.strictEqual(allowed.headers['access-control-allow-origin'], legacy);
  t.assert.strictEqual(allowed.headers['access-control-allow-credentials'], 'true');
  t.assert.strictEqual(
    (await configuredLegacy.request('/api/tasks', { method: 'OPTIONS', headers: { origin } })).headers['access-control-allow-origin'],
    undefined);
});

test('cookie-authenticated auth writes reject unapproved origins and cross-site requests', async t => {
  const origin = 'https://app.example.invalid';
  const { db, request, cookies, users } = await fixture(t, { publicUrl: origin });
  const login = (headers) => request('/api/auth/login', {
    method: 'POST', headers, body: { email: users.owner.email, password: 'Synthetic-test-password!' },
  });
  const sessions = () => db.get('SELECT count(*) AS count FROM sessions');
  const before = await sessions();
  // A browser that answers another origin, another site or another scheme is refused
  // before the credentials are read: no cookie and no session are created.
  for (const headers of [{ origin: 'https://evil.example' }, { 'sec-fetch-site': 'cross-site' },
    { origin, 'sec-fetch-site': 'same-site' }, { origin: 'http://app.example.invalid' }]) {
    const denied = await login(headers);
    t.assert.strictEqual(denied.status, 403);
    t.assert.strictEqual(denied.body.code, 'FORBIDDEN');
    t.assert.strictEqual(denied.headers['set-cookie'], undefined);
    t.assert.strictEqual((await sessions()).count, before.count);
  }

  const ownerSession = () => db.get('SELECT revoked_at, reauthenticated_at FROM sessions WHERE token_hash = ?',
    tokenHash(cookies.owner.slice('sa_session='.length)));
  for (const headers of [{ origin: 'https://evil.example' }, { 'sec-fetch-site': 'cross-site' }]) {
    const logout = await request('/api/auth/logout', { method: 'POST', cookie: cookies.owner, headers });
    t.assert.strictEqual(logout.status, 403);
    t.assert.strictEqual(logout.body.code, 'FORBIDDEN');
    t.assert.strictEqual(logout.headers['set-cookie'], undefined);
    const stepUp = await request('/api/auth/reauthenticate', {
      method: 'POST', cookie: cookies.owner, headers, body: { password: 'Synthetic-test-password!' },
    });
    t.assert.strictEqual(stepUp.status, 403);
    t.assert.strictEqual(stepUp.body.code, 'FORBIDDEN');
  }
  const untouched = await ownerSession();
  t.assert.strictEqual(untouched.revoked_at, null);
  t.assert.strictEqual(untouched.reauthenticated_at, null);
  t.assert.deepStrictEqual(await db.all("SELECT * FROM auth_events WHERE event LIKE 'reauthentication.%'"), []);

  const ownerHash = await db.get('SELECT password_hash FROM users WHERE id = ?', users.owner.id);
  const change = await request('/api/auth/password', {
    method: 'POST', cookie: cookies.owner, headers: { origin: 'https://evil.example' },
    body: { current_password: 'Synthetic-test-password!', new_password: 'Different-synthetic-password' },
  });
  t.assert.strictEqual(change.status, 403);
  t.assert.strictEqual(change.body.code, 'FORBIDDEN');
  t.assert.deepStrictEqual(await db.get('SELECT password_hash FROM users WHERE id = ?', users.owner.id), ownerHash);

  // The configured origin, with the browser's own declaration, keeps working.
  const approved = await login({ origin, 'sec-fetch-site': 'same-origin' });
  t.assert.strictEqual(approved.status, 200);
  t.assert.match(approved.headers['set-cookie'], /^sa_session=/);
  const approvedCookie = approved.headers['set-cookie'].split(';')[0];
  const confirmed = await request('/api/auth/reauthenticate', {
    method: 'POST', cookie: approvedCookie, headers: { origin, 'sec-fetch-site': 'same-origin' },
    body: { password: 'Synthetic-test-password!' },
  });
  t.assert.strictEqual(confirmed.status, 200);
  // The step-up rotates the bearer too: the confirmation replaces the cookie.
  const stepUpCookie = confirmed.headers['set-cookie'].split(';')[0];
  t.assert.notStrictEqual(stepUpCookie, approvedCookie);
  t.assert.strictEqual((await request('/api/auth/me', { cookie: approvedCookie,
    headers: { origin, 'sec-fetch-site': 'same-origin' } })).status, 401);
  const changed = await request('/api/auth/password', {
    method: 'POST', cookie: stepUpCookie, headers: { origin, 'sec-fetch-site': 'same-origin' },
    body: { current_password: 'Synthetic-test-password!', new_password: 'Different-synthetic-password' },
  });
  t.assert.strictEqual(changed.status, 200);
  // The change rotates the bearer: the cookie sent above is refused from now on.
  const rotatedCookie = changed.headers['set-cookie'].split(';')[0];
  t.assert.notStrictEqual(rotatedCookie, approvedCookie);
  t.assert.strictEqual((await request('/api/auth/me', { cookie: approvedCookie, headers: { origin, 'sec-fetch-site': 'same-origin' } })).status, 401);
  t.assert.strictEqual((await request('/api/auth/me', { cookie: rotatedCookie, headers: { origin, 'sec-fetch-site': 'same-origin' } })).status, 200);
  const logout = await request('/api/auth/logout', {
    method: 'POST', cookie: rotatedCookie, headers: { origin, 'sec-fetch-site': 'same-origin' },
  });
  t.assert.strictEqual(logout.status, 200);
  t.assert.match(logout.headers['set-cookie'], /Max-Age=0/);

  // Without the configured public origin no browser origin can be approved.
  const unconfigured = await fixture(t, {});
  for (const headers of [{ origin }, { origin: 'https://evil.example' }]) {
    const denied = await unconfigured.request('/api/auth/login', {
      method: 'POST', headers, body: { email: unconfigured.users.owner.email, password: 'Synthetic-test-password!' },
    });
    t.assert.strictEqual(denied.status, 403);
    t.assert.strictEqual(denied.headers['set-cookie'], undefined);
  }

  // Non-browser clients send neither header and keep working, here and after the change.
  const apiLogin = await request('/api/auth/login', {
    method: 'POST', body: { email: users.editor.email, password: 'Synthetic-test-password!' },
  });
  t.assert.strictEqual(apiLogin.status, 200);
  const apiCookie = apiLogin.headers['set-cookie'].split(';')[0];
  t.assert.strictEqual((await request('/api/auth/logout', { method: 'POST', cookie: apiCookie })).status, 200);
  // The origin gate never touches read-only routes of the same session.
  t.assert.strictEqual((await request('/api/auth/me', { cookie: cookies.verifier, headers: { origin: 'https://evil.example' } })).status, 200);
});

test('seed is guarded, repeatable and explicit reset preserves migration ledger', async t => {
  const database = await openTestDb(); t.after(database.close); const { db } = database;
  const ledger = await db.all('SELECT * FROM schema_migrations ORDER BY version');
  await t.assert.rejects(() => seed(db, { environment: 'production', reset: true }));
  t.assert.strictEqual(await seed(db), true);
  const before = await db.all('SELECT * FROM users ORDER BY id');
  t.assert.strictEqual(before.length, 4);
  t.assert.strictEqual(await seed(db), false);
  t.assert.deepStrictEqual(await db.all('SELECT * FROM users ORDER BY id'), before);
  const request = requestListener(createServer(db));
  for (const role of ['owner', 'editor', 'verifier', 'viewer']) {
    const result = await request('/api/auth/login', { method: 'POST', body: { email: `${role}@example.invalid`, password: `Local-${role}-5b!` } });
    t.assert.strictEqual(result.status, 200);
  }
  t.assert.strictEqual(await seed(db, { reset: true }), true);
  t.assert.strictEqual((await db.all('SELECT * FROM tasks')).length, 4);
  t.assert.strictEqual((await db.all('SELECT * FROM site_members')).length, 8);
  t.assert.deepStrictEqual(await db.all('SELECT * FROM sessions'), []);
  t.assert.deepStrictEqual(await db.all('SELECT * FROM schema_migrations ORDER BY version'), ledger);
});

test('a temporary password gates application routes and passkey management in all site roles', async t => {
  const { db, users, cookies, as, site } = await fixture(t);
  for (const [role, user] of Object.entries(users)) {
    await db.run('UPDATE users SET password_change_required = TRUE WHERE id = ?', user.id);
    t.assert.equal((await as(role, '/api/auth/me')).body.password_change_required, true);
    for (const [path, payload] of [['/api/sites'], [`/api/tasks?site_id=${site.id}`], ['/api/tasks', {}],
      ['/api/auth/credentials'], ['/api/auth/webauthn/register/options', {}]]) {
      const denied = await as(role, path, payload);
      t.assert.equal(denied.status, 403, `${role} ${path}`);
      t.assert.equal(denied.body.code, 'PASSWORD_CHANGE_REQUIRED');
    }
    const change = await as(role, '/api/auth/password', { current_password: 'Synthetic-test-password!', new_password: 'Different-synthetic-password' });
    t.assert.equal(change.status, 200);
    // The password change rotates the bearer: keep the returned cookie for this role.
    cookies[role] = change.headers['set-cookie'].split(';')[0];
    t.assert.equal((await as(role, '/api/sites')).status, 200);
    await db.run('UPDATE users SET password_change_required = TRUE WHERE id = ?', user.id);
    t.assert.equal((await as(role, '/api/auth/logout', {})).status, 200);
  }
});
