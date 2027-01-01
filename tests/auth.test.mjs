import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { openTestDb } from './helpers/db.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';
import { attachTaskEvidence } from './helpers/object-storage.mjs';
import { createServer } from '../server/http.mjs';
import { createSite, createTask, getTask } from '../server/repository.mjs';
import { createLoginLimiter, createSessionToken, hashPassword, verifyPassword, SESSION_TTL, SESSION_IDLE_TTL,
  SESSION_ACTIVITY_REFRESH_MS, tokenHash, ACCOUNT_SESSION_LIMIT, listAccountSessions,
  revokeAccountSession } from '../server/auth.mjs';
import { MODULES, excludedModules } from '../server/module-access.mjs';
import { truncateIp } from '../server/auth-events.mjs';
import { approvedPrivacyConfig, NOTICE_URL, useNoticeUrl } from './helpers/privacy.mjs';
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

async function insertTestSession(db, userId, {
  id = randomUUID(), token = createSessionToken(),
  created_at = new Date().toISOString(), expires_at = new Date(Date.now() + 3_600_000).toISOString(),
  revoked_at = null, user_agent = 'Synthetic session agent', ip = '203.0.113.77',
  auth_method = null, assurance = null, last_seen_at = null, credential_id = null,
} = {}) {
  await db.run(`INSERT INTO sessions (id, user_id, token_hash, created_at, expires_at, revoked_at,
    user_agent, ip, auth_method, assurance, last_seen_at, credential_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  id, userId, tokenHash(token), created_at, expires_at, revoked_at, user_agent, ip,
  auth_method, assurance, last_seen_at, credential_id);
  return { id, token, cookie: `sa_session=${token}` };
}

async function insertTestSessionBatch(db, userId, rows) {
  for (let index = 0; index < rows.length; index += 100) {
    const chunk = rows.slice(index, index + 100);
    const values = chunk.map(() => '(?, ?, ?, ?, ?, ?, ?)').join(', ');
    const params = chunk.flatMap(row => [row.id, userId, row.token_hash, row.created_at,
      row.expires_at, row.user_agent ?? '', row.ip ?? '203.0.113.77']);
    await db.run(`INSERT INTO sessions (id, user_id, token_hash, created_at, expires_at, user_agent, ip)
      VALUES ${values}`, ...params);
  }
}

const flagOnSql = db => (db.kind === 'pg' ? 'TRUE' : '1');
const flagOffSql = db => (db.kind === 'pg' ? 'FALSE' : '0');
const sessionRevokedEvents = db => db.all("SELECT * FROM auth_events WHERE event = 'session.revoked' ORDER BY created_at, id");
const currentSessionId = async (db, cookie) => (await db.get('SELECT id FROM sessions WHERE token_hash = ?',
  tokenHash(cookie.slice('sa_session='.length)))).id;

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
  t.assert.strictEqual(stored.last_seen_at, stored.created_at);
  t.assert.strictEqual(stored.user_agent, 'Synthetic agent');
  t.assert.strictEqual(stored.ip, '127.0.0.0');
  t.assert.doesNotMatch(JSON.stringify(stored), new RegExp(token));
  const me = await request('/api/auth/me', { cookie: cookie.split(';')[0] });
  const user = { ...users.owner, language: null, shared_demo: false };
  t.assert.deepStrictEqual(result.body, { user });
  t.assert.deepStrictEqual(me.body, { user, roles: [{ site_id: site.id, role: 'owner' }],
    // The session carries the requester's own effective modules, never the
    // matrix; excluded capabilities stay inert even for the owner.
    modules: { [site.id]: Object.fromEntries(MODULES.map(module => [module, !excludedModules.has(module)])) }, password_change_required: false });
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

test('12-hour inactivity preserves the row and logs one expiry across repeated and absolute-expiry attempts', async t => {
  const { db, request, users } = await fixture(t);
  const now = Date.now();
  const at = offset => new Date(now + offset).toISOString();
  const within = await insertTestSession(db, users.owner.id, {
    created_at: at(-SESSION_IDLE_TTL), last_seen_at: at(-SESSION_IDLE_TTL + 60_000),
  });
  const withinResult = await request('/api/auth/me', { cookie: within.cookie });
  t.assert.strictEqual(withinResult.status, 200);
  t.assert.ok(Date.parse((await db.get('SELECT last_seen_at FROM sessions WHERE id = ?', within.id)).last_seen_at) >= now);

  const boundary = await insertTestSession(db, users.owner.id, {
    created_at: at(-SESSION_IDLE_TTL), last_seen_at: at(-SESSION_IDLE_TTL),
  });
  const before = await db.get('SELECT expires_at, last_seen_at FROM sessions WHERE id = ?', boundary.id);
  const options = { cookie: boundary.cookie, ip: '203.0.113.77', headers: { 'user-agent': 'Synthetic idle expiry agent' } };
  const responses = await Promise.all(Array.from({ length: 4 }, () => request('/api/auth/me', options)));
  t.assert.deepStrictEqual(responses.map(response => response.status), [401, 401, 401, 401]);
  t.assert.ok(responses.every(response => response.body.code === 'AUTH_REQUIRED'));
  t.assert.ok(responses.every(response => response.headers['set-cookie'] === undefined));
  const after = await db.get('SELECT revoked_at, expires_at, last_seen_at, expiry_logged_at FROM sessions WHERE id = ?', boundary.id);
  t.assert.strictEqual(after.revoked_at, null);
  t.assert.strictEqual(after.expires_at, before.expires_at);
  t.assert.strictEqual(after.last_seen_at, before.last_seen_at);
  const events = await db.all("SELECT * FROM auth_events WHERE event = 'session.expired'");
  t.assert.strictEqual(events.length, 1);
  t.assert.strictEqual(events[0].user_id, users.owner.id);
  t.assert.strictEqual(events[0].created_at, after.expiry_logged_at);

  // Once idle expiry has used the marker, reaching the absolute expiry cannot
  // append another event or revoke the preserved session row.
  await db.run('UPDATE sessions SET expires_at = ? WHERE id = ?', at(-1), boundary.id);
  t.assert.strictEqual((await request('/api/auth/me', options)).status, 401);
  t.assert.strictEqual((await db.all("SELECT * FROM auth_events WHERE event = 'session.expired'")).length, 1);
  t.assert.strictEqual((await db.get('SELECT revoked_at FROM sessions WHERE id = ?', boundary.id)).revoked_at, null);
});

test('legacy sessions use created_at only when last_seen_at is NULL and invalid activity fails closed', async t => {
  const { db, request, users } = await fixture(t);
  const now = Date.now();
  const at = offset => new Date(now + offset).toISOString();
  const recent = await insertTestSession(db, users.owner.id, {
    created_at: at(-SESSION_ACTIVITY_REFRESH_MS - 60_000), last_seen_at: null,
  });
  const before = await db.get('SELECT expires_at FROM sessions WHERE id = ?', recent.id);
  t.assert.strictEqual((await request('/api/auth/me', { cookie: recent.cookie })).status, 200);
  const refreshed = await db.get('SELECT expires_at, last_seen_at FROM sessions WHERE id = ?', recent.id);
  t.assert.ok(Date.parse(refreshed.last_seen_at) >= now);
  t.assert.strictEqual(refreshed.expires_at, before.expires_at);

  const fresh = await insertTestSession(db, users.owner.id, { created_at: at(-60_000), last_seen_at: null });
  const freshBefore = await db.get('SELECT expires_at, last_seen_at FROM sessions WHERE id = ?', fresh.id);
  t.assert.strictEqual((await request('/api/auth/me', { cookie: fresh.cookie })).status, 200);
  t.assert.deepStrictEqual(await db.get('SELECT expires_at, last_seen_at FROM sessions WHERE id = ?', fresh.id), freshBefore);
  await db.run('UPDATE sessions SET created_at = ?, last_seen_at = NULL WHERE id = ?',
    at(-SESSION_ACTIVITY_REFRESH_MS - 60_000), fresh.id);
  const freshRefreshStarted = Date.now();
  t.assert.strictEqual((await request('/api/auth/me', { cookie: fresh.cookie })).status, 200);
  t.assert.ok(Date.parse((await db.get('SELECT last_seen_at FROM sessions WHERE id = ?', fresh.id)).last_seen_at)
    >= freshRefreshStarted);

  const old = await insertTestSession(db, users.owner.id, {
    created_at: at(-SESSION_IDLE_TTL - 1_000), last_seen_at: null,
  });
  const denied = await request('/api/auth/me', { cookie: old.cookie });
  t.assert.strictEqual(denied.status, 401);
  t.assert.strictEqual(denied.body.code, 'AUTH_REQUIRED');
  t.assert.strictEqual((await db.get('SELECT last_seen_at FROM sessions WHERE id = ?', old.id)).last_seen_at, null);

  if (db.kind !== 'pg') {
    const invalid = await insertTestSession(db, users.owner.id, {
      created_at: at(0), last_seen_at: 'not-a-timestamp',
    });
    t.assert.strictEqual((await request('/api/auth/me', { cookie: invalid.cookie })).status, 401);
    t.assert.strictEqual((await db.get('SELECT last_seen_at FROM sessions WHERE id = ?', invalid.id)).last_seen_at,
      'not-a-timestamp');
  }
});

test('successful requests throttle activity refreshes without changing absolute expiry or issuing cookies', async t => {
  const { db, request, users } = await fixture(t);
  const now = Date.now();
  const at = offset => new Date(now + offset).toISOString();
  const session = await insertTestSession(db, users.owner.id, {
    created_at: at(-60 * 60_000), last_seen_at: at(-SESSION_ACTIVITY_REFRESH_MS + 60_000),
  });
  const before = await db.get('SELECT created_at, expires_at, last_seen_at FROM sessions WHERE id = ?', session.id);
  const throttled = await request('/api/auth/me', { cookie: session.cookie });
  t.assert.strictEqual(throttled.status, 200);
  t.assert.strictEqual(throttled.headers['set-cookie'], undefined);
  t.assert.deepStrictEqual(await db.get('SELECT created_at, expires_at, last_seen_at FROM sessions WHERE id = ?', session.id), before);

  const refreshFrom = at(-SESSION_ACTIVITY_REFRESH_MS);
  await db.run('UPDATE sessions SET last_seen_at = ? WHERE id = ?', refreshFrom, session.id);
  const refreshStarted = Date.now();
  const refreshedResponse = await request('/api/auth/me', { cookie: session.cookie });
  t.assert.strictEqual(refreshedResponse.status, 200);
  t.assert.strictEqual(refreshedResponse.headers['set-cookie'], undefined);
  const refreshed = await db.get('SELECT created_at, expires_at, last_seen_at FROM sessions WHERE id = ?', session.id);
  t.assert.ok(Date.parse(refreshed.last_seen_at) >= refreshStarted);
  t.assert.ok(Date.parse(refreshed.last_seen_at) <= Date.now());
  t.assert.strictEqual(refreshed.created_at, before.created_at);
  t.assert.strictEqual(refreshed.expires_at, before.expires_at);

  const revoked = await insertTestSession(db, users.owner.id, {
    created_at: at(-60 * 60_000), last_seen_at: refreshFrom, revoked_at: at(-1_000),
  });
  t.assert.strictEqual((await request('/api/auth/me', { cookie: revoked.cookie })).status, 401);
  t.assert.strictEqual((await db.get('SELECT last_seen_at FROM sessions WHERE id = ?', revoked.id)).last_seen_at, refreshFrom);

  for (const field of ['disabled_at', 'restricted_at']) {
    const inactive = await insertTestSession(db, users.viewer.id, {
      created_at: at(-60 * 60_000), last_seen_at: refreshFrom,
    });
    await db.run(`UPDATE users SET ${field} = ? WHERE id = ?`, at(0), users.viewer.id);
    t.assert.strictEqual((await request('/api/auth/me', { cookie: inactive.cookie })).status, 401);
    t.assert.strictEqual((await db.get('SELECT last_seen_at FROM sessions WHERE id = ?', inactive.id)).last_seen_at, refreshFrom);
    await db.run(`UPDATE users SET ${field} = NULL WHERE id = ?`, users.viewer.id);
  }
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

test('repeated malformed password login JSON charges the IP budget and audits once per window', async t => {
  let now = 0;
  const limiter = createLoginLimiter({ now: () => now });
  const { db, request } = await fixture(t, { limiter });
  const ip = '192.0.2.30';
  const malformed = () => request('/api/auth/login', {
    method: 'POST', ip, rawBody: '{"email":', headers: { 'content-type': 'application/json' },
  });
  for (let n = 0; n < 50; n++) {
    const response = await malformed();
    t.assert.strictEqual(response.status, 400);
    t.assert.deepStrictEqual(response.body, { error: 'Malformed JSON body.', code: 'INVALID_JSON' });
  }
  const limited = await malformed();
  t.assert.strictEqual(limited.status, 429);
  t.assert.deepStrictEqual(limited.body, {
    error: 'Troppi tentativi di accesso. Riprova tra 15 minuti.', code: 'RATE_LIMITED', retry_after: 900,
  });
  t.assert.strictEqual(limited.headers['retry-after'], '900');
  const failureEvents = () => db.all("SELECT user_id, detail_json FROM auth_events WHERE event = 'login.failure'");
  const events = await failureEvents();
  t.assert.strictEqual(events.length, 2);
  t.assert.deepStrictEqual(events.map(row => JSON.parse(row.detail_json)).sort((a, b) => a.reason.localeCompare(b.reason)), [
    { method: 'password', reason: 'invalid_request' },
    { method: 'password', reason: 'rate_limited' },
  ]);
  t.assert.ok(events.every(row => row.user_id === null));
  t.assert.strictEqual((await malformed()).status, 429);
  t.assert.strictEqual((await failureEvents()).length, 2);
  now += 900_000;
  const fresh = await malformed();
  t.assert.strictEqual(fresh.status, 400);
  t.assert.deepStrictEqual(fresh.body, { error: 'Malformed JSON body.', code: 'INVALID_JSON' });
  const afterWindow = await failureEvents();
  t.assert.strictEqual(afterWindow.length, 3);
  t.assert.strictEqual(afterWindow.filter(row => JSON.parse(row.detail_json).reason === 'invalid_request').length, 2);
});

test('invalid password login fields charge only the IP bucket and never an unverified account', async t => {
  let now = 0;
  const limiter = createLoginLimiter({ now: () => now });
  const { db, request, users } = await fixture(t, { limiter });
  const ip = '192.0.2.40';
  const invalid = [
    {},
    { email: 42, password: 'Wrong' },
    { email: '', password: 'Wrong' },
    { email: '   ', password: 'Wrong' },
    { email: `owner\u0000@example.invalid`, password: 'Wrong' },
    { email: users.owner.email },
    { email: users.owner.email, password: '' },
    { email: users.owner.email, password: 42 },
    { email: users.owner.email, password: 'x'.repeat(1025) },
    { email: `${'a'.repeat(255)}@example.invalid`, password: 'Wrong' },
  ];
  for (const body of invalid) {
    const response = await request('/api/auth/login', { method: 'POST', ip, body });
    t.assert.strictEqual(response.status, 400);
    t.assert.deepStrictEqual(response.body, { error: 'Valid email and password are required.', code: 'VALIDATION_ERROR' });
  }
  const signIn = (address, addressIp) => request('/api/auth/login', {
    method: 'POST', ip: addressIp, body: { email: address, password: 'Synthetic-test-password!' },
  });
  t.assert.strictEqual((await signIn(users.owner.email, ip)).status, 200);
  t.assert.strictEqual((await signIn(users.owner.email, '192.0.2.41')).status, 200);
  for (let n = 0; n < 40; n++) {
    t.assert.strictEqual((await request('/api/auth/login', {
      method: 'POST', ip, body: { email: users.owner.email, password: '' },
    })).status, 400);
  }
  const blocked = await request('/api/auth/login', {
    method: 'POST', ip, body: { email: users.owner.email, password: '' },
  });
  t.assert.strictEqual(blocked.status, 429);
  t.assert.strictEqual(blocked.body.code, 'RATE_LIMITED');
  t.assert.strictEqual((await signIn(users.owner.email, '192.0.2.42')).status, 200);
  t.assert.strictEqual((await signIn(users.owner.email, ip)).status, 429);
  const failures = await db.all("SELECT user_id, detail_json FROM auth_events WHERE event = 'login.failure'");
  const reasons = failures.map(row => JSON.parse(row.detail_json).reason);
  t.assert.strictEqual(reasons.filter(reason => reason === 'invalid_request').length, 1);
  t.assert.strictEqual(reasons.filter(reason => reason === 'rate_limited').length, 1);
  t.assert.strictEqual(reasons.filter(reason => reason === 'invalid_credentials').length, 0);
  t.assert.ok(failures.every(row => row.user_id === null));
});

test('an existing account with a historical space-containing email can still authenticate', async t => {
  const { db, request } = await fixture(t);
  const historicalEmail = `ncr outsider-${randomUUID()}@example.invalid`;
  const password = 'Synthetic-test-password!';
  await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
    VALUES (?, ?, ?, ?, 'scrypt', ?)`, randomUUID(), historicalEmail, 'Synthetic outsider',
  await hashPassword(password), new Date().toISOString());
  const signedIn = await request('/api/auth/login', {
    method: 'POST', body: { email: historicalEmail, password },
  });
  t.assert.strictEqual(signedIn.status, 200);
  t.assert.strictEqual(signedIn.body.user.email, historicalEmail);
  t.assert.match(signedIn.headers['set-cookie'], /^sa_session=/);
});

test('repeated rate-limited attempts audit once per key and window', async t => {
  let now = 0;
  const limiter = createLoginLimiter({ now: () => now });
  const { db, request, users } = await fixture(t, { limiter });
  const ip = '192.0.2.50';
  const attempt = () => request('/api/auth/login', {
    method: 'POST', ip, body: { email: users.owner.email, password: 'Wrong' },
  });
  for (let n = 0; n < 10; n++) t.assert.strictEqual((await attempt()).status, 401);
  t.assert.strictEqual((await attempt()).status, 429);
  const rateLimited = () => db.all("SELECT user_id, detail_json FROM auth_events WHERE event = 'login.failure' AND detail_json LIKE '%rate_limited%'");
  t.assert.strictEqual((await rateLimited()).length, 1);
  for (let n = 0; n < 4; n++) t.assert.strictEqual((await attempt()).status, 429);
  const first = await rateLimited();
  t.assert.strictEqual(first.length, 1);
  t.assert.strictEqual(first[0].user_id, users.owner.id);
  t.assert.deepStrictEqual(JSON.parse(first[0].detail_json), { method: 'password', reason: 'rate_limited' });
  now += 900_000;
  for (let n = 0; n < 10; n++) t.assert.strictEqual((await attempt()).status, 401);
  t.assert.strictEqual((await attempt()).status, 429);
  const second = await rateLimited();
  t.assert.strictEqual(second.length, 2);
  t.assert.deepStrictEqual(second.map(row => JSON.parse(row.detail_json)), [
    { method: 'password', reason: 'rate_limited' },
    { method: 'password', reason: 'rate_limited' },
  ]);
});

test('site isolation covers lists, details, diary, creation and idempotency replay', async t => {
  const { db, site, task, as, users } = await fixture(t);
  const other = await createSite(db, { code: 'OTHER', name: 'Other synthetic site' });
  const hidden = await createTask(db, { siteId: other.id, title: 'Hidden task', executor: 'A', verifier: 'B' });
  t.assert.deepStrictEqual((await as('viewer', '/api/sites')).body.map(row => row.id), [site.id]);
  t.assert.deepStrictEqual((await as('viewer', '/api/tasks')).body.map(row => row.id), [task.id]);
  // No membership on the other site (F-22): every answer is the one for a site that does not exist.
  for (const path of [`/api/sites/${other.id}`, `/api/tasks/${hidden.id}`, `/api/tasks?siteId=${other.id}`, `/api/diary?siteId=${other.id}`]) {
    t.assert.strictEqual((await as('owner', path)).status, 404);
  }
  const input = { siteId: site.id, title: 'New task', executor: 'A', verifier: 'B', actor: 'forged' };
  for (const [path, body] of [['/api/tasks', input], ['/api/diary', { siteId: site.id, shift: 'day' }], ['/api/sites', { code: 'NEW', name: 'New' }]]) {
    t.assert.strictEqual((await as('viewer', path, body)).status, 403);
  }
  const headers = { 'idempotency-key': 'shared-example-key' };
  t.assert.strictEqual((await as('editor', '/api/tasks', input, headers)).status, 201);
  t.assert.strictEqual((await as('verifier', '/api/tasks', input, headers)).status, 409);
  await db.run('DELETE FROM site_members WHERE site_id = ? AND user_id = ?', site.id, users.editor.id);
  t.assert.strictEqual((await as('editor', '/api/tasks', input, headers)).status, 404);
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
  const confirmerPath = `${path}?purpose=confirmer`;
  const withViewer = [...expected, { user_id: users.viewer.id, name: users.viewer.name, role: 'viewer' }];
  for (const role of ['owner', 'editor', 'verifier']) {
    const result = await as(role, confirmerPath);
    t.assert.strictEqual(result.status, 200);
    t.assert.deepStrictEqual(result.body, withViewer);
  }
  t.assert.strictEqual((await as('viewer', confirmerPath)).status, 403);
  const other = await createSite(db, { code: 'UNASSIGNED', name: 'Other synthetic site' });
  t.assert.strictEqual((await as('owner', `/api/sites/${other.id}/assignable`)).status, 404);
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
  t.assert.strictEqual((await as('viewer', `/api/tasks/${task.id}`)).status, 404);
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

test('own-session listing filters to the actor active rows with current first and deterministic order', async t => {
  const { db, request, cookies, users } = await fixture(t);
  const current = await currentSessionId(db, cookies.owner);
  const now = Date.now();
  const at = offset => new Date(now + offset).toISOString();
  await db.run('UPDATE sessions SET created_at = ? WHERE id = ?', at(-10 * 60_000), current);
  const newer = await insertTestSession(db, users.owner.id, { created_at: at(-1 * 60_000) });
  const older = await insertTestSession(db, users.owner.id, { created_at: at(-2 * 60_000) });
  const tieDate = at(-3 * 60_000);
  const tieA = await insertTestSession(db, users.owner.id, {
    id: '11111111-1111-4111-8111-111111111111', created_at: tieDate,
  });
  const tieB = await insertTestSession(db, users.owner.id, {
    id: '22222222-2222-4222-8222-222222222222', created_at: tieDate,
  });
  const expired = await insertTestSession(db, users.owner.id, {
    created_at: at(-30_000), expires_at: '2020-01-01T00:00:00.000Z',
  });
  const idleExpired = await insertTestSession(db, users.owner.id, {
    created_at: at(-30_000), last_seen_at: at(-SESSION_IDLE_TTL),
  });
  const revoked = await insertTestSession(db, users.owner.id, {
    created_at: at(-20_000), revoked_at: at(-10_000),
  });
  const foreign = await insertTestSession(db, users.verifier.id, { created_at: at(-10_000) });
  const editorSession = await currentSessionId(db, cookies.editor);

  const result = await request('/api/auth/sessions', { cookie: cookies.owner });
  t.assert.strictEqual(result.status, 200);
  t.assert.match(result.headers['cache-control'], /no-store/);
  t.assert.deepStrictEqual(Object.keys(result.body).sort(), ['has_more', 'sessions', 'total']);
  t.assert.strictEqual(result.body.total, 5);
  t.assert.strictEqual(result.body.has_more, false);
  t.assert.deepStrictEqual(result.body.sessions.map(row => row.id), [current, newer.id, older.id, tieA.id, tieB.id]);
  t.assert.deepStrictEqual(result.body.sessions.map(row => row.current), [true, false, false, false, false]);
  const serialized = JSON.stringify(result.body);
  for (const hidden of [expired.id, idleExpired.id, revoked.id, foreign.id, users.owner.id, users.verifier.id]) {
    t.assert.strictEqual(serialized.includes(hidden), false, hidden);
  }

  const editorResult = await request('/api/auth/sessions', { cookie: cookies.editor });
  t.assert.strictEqual(editorResult.status, 200);
  t.assert.deepStrictEqual(editorResult.body.sessions.map(row => row.id), [editorSession]);
  t.assert.strictEqual((await request('/api/auth/sessions')).status, 401);
  t.assert.strictEqual((await request('/api/auth/sessions')).body.code, 'AUTH_REQUIRED');
});

test('own-session listing whitelists metadata, maps auth methods and sanitizes browser and network hints', async t => {
  const { db, request, cookies, users } = await fixture(t);
  const now = Date.now();
  const at = offset => new Date(now + offset).toISOString();
  const rawAgent = `  Synthetic\u0001Browser\tAgent   with   spaces <b>x</b> ${'y'.repeat(160)}`;
  const hiddenLastSeen = at(-30_000);
  const uaRow = await insertTestSession(db, users.owner.id, {
    created_at: at(-60_000), user_agent: rawAgent, ip: '203.0.113.77', auth_method: null, assurance: null,
    last_seen_at: hiddenLastSeen, credential_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  });
  const v6Row = await insertTestSession(db, users.owner.id, {
    created_at: at(-120_000), user_agent: null, ip: '2001:db8:abcd:1234:5678:9abc:def0:1234', auth_method: 'password',
  });
  const passkeyRow = await insertTestSession(db, users.owner.id, {
    created_at: at(-180_000), user_agent: '<script>alert(1)</script>', ip: '2001:db8:1234::/48',
    auth_method: 'webauthn', assurance: 'passkey',
  });
  const genericWebauthn = await insertTestSession(db, users.owner.id, {
    created_at: at(-240_000), user_agent: '   ', ip: '', auth_method: 'webauthn', assurance: 'platform',
  });
  const genericEmpty = await insertTestSession(db, users.owner.id, {
    created_at: at(-300_000), user_agent: 'Synthetic blank method agent', ip: '198.51.100.0', auth_method: '',
  });
  const genericOther = await insertTestSession(db, users.owner.id, {
    created_at: at(-360_000), user_agent: 'Synthetic recovery agent', ip: 'not-an-ip', auth_method: 'recovery', assurance: 'passkey',
  });

  const result = await request('/api/auth/sessions', { cookie: cookies.owner });
  t.assert.strictEqual(result.status, 200);
  const byId = new Map(result.body.sessions.map(row => [row.id, row]));
  const coreKeys = ['created_at', 'current', 'expires_at', 'id', 'method'];
  const fullKeys = [...coreKeys, 'ip_prefix', 'user_agent_short'].sort();

  const ua = byId.get(uaRow.id);
  t.assert.deepStrictEqual(Object.keys(ua).sort(), fullKeys);
  t.assert.strictEqual(ua.method, 'password');
  t.assert.strictEqual(ua.ip_prefix, '203.0.113.0');
  const normalized = rawAgent.replace(/\p{Cc}/gu, ' ').replace(/\s+/gu, ' ').trim();
  const expectedAgent = [...normalized].slice(0, 120).join('').trimEnd();
  t.assert.strictEqual(ua.user_agent_short, expectedAgent);
  t.assert.ok([...ua.user_agent_short].length <= 120);
  t.assert.doesNotMatch(ua.user_agent_short, /\p{Cc}/u);

  const v6 = byId.get(v6Row.id);
  t.assert.deepStrictEqual(Object.keys(v6).sort(), [...coreKeys, 'ip_prefix'].sort());
  t.assert.strictEqual(v6.method, 'password');
  t.assert.strictEqual(v6.ip_prefix, '2001:db8:abcd::/48');

  const passkey = byId.get(passkeyRow.id);
  t.assert.strictEqual(passkey.method, 'passkey');
  t.assert.strictEqual(passkey.ip_prefix, '2001:db8:1234::/48');
  t.assert.strictEqual(passkey.user_agent_short, '<script>alert(1)</script>');

  const webAuthnGeneric = byId.get(genericWebauthn.id);
  t.assert.deepStrictEqual(Object.keys(webAuthnGeneric).sort(), coreKeys.slice().sort());
  t.assert.strictEqual(webAuthnGeneric.method, 'session');
  t.assert.strictEqual('user_agent_short' in webAuthnGeneric, false);
  t.assert.strictEqual('ip_prefix' in webAuthnGeneric, false);

  const emptyGeneric = byId.get(genericEmpty.id);
  t.assert.strictEqual(emptyGeneric.method, 'session');
  t.assert.strictEqual(emptyGeneric.ip_prefix, '198.51.100.0');

  const otherGeneric = byId.get(genericOther.id);
  t.assert.strictEqual(otherGeneric.method, 'session');
  t.assert.strictEqual('ip_prefix' in otherGeneric, false);

  const serialized = JSON.stringify(result.body);
  const tokenHashes = (await db.all('SELECT token_hash FROM sessions WHERE user_id = ?', users.owner.id)).map(row => row.token_hash);
  for (const hidden of [
    users.owner.id, 'credential_id', 'last_seen_at', 'last_seen', 'token_hash', 'user_id',
    '203.0.113.77', '2001:db8:abcd:1234:5678:9abc:def0:1234', hiddenLastSeen,
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', ...tokenHashes,
  ]) {
    t.assert.strictEqual(serialized.includes(hidden), false, hidden);
  }
  t.assert.strictEqual(serialized.includes('y'.repeat(130)), false);
  t.assert.ok(result.body.total >= result.body.sessions.length);
});

test('own-session listing caps the response but keeps the current row and a truthful total', async t => {
  const { db, request, cookies, users } = await fixture(t);
  const current = await currentSessionId(db, cookies.owner);
  await db.run('UPDATE sessions SET created_at = ? WHERE id = ?', '2000-01-01T00:00:00.000Z', current);
  const now = Date.now();
  const rows = Array.from({ length: ACCOUNT_SESSION_LIMIT + 5 }, (_, index) => ({
    id: randomUUID(),
    token_hash: tokenHash(createSessionToken()),
    created_at: new Date(now - 100_000 + index * 10).toISOString(),
    expires_at: new Date(now + 3_600_000).toISOString(),
    user_agent: `Synthetic capacity agent ${index}`,
    ip: '198.51.100.42',
  }));
  await insertTestSessionBatch(db, users.owner.id, rows);

  const result = await request('/api/auth/sessions', { cookie: cookies.owner });
  t.assert.strictEqual(result.status, 200);
  t.assert.strictEqual(ACCOUNT_SESSION_LIMIT, 500);
  t.assert.strictEqual(result.body.sessions.length, ACCOUNT_SESSION_LIMIT);
  t.assert.strictEqual(result.body.total, ACCOUNT_SESSION_LIMIT + 6);
  t.assert.strictEqual(result.body.has_more, true);
  t.assert.strictEqual(result.body.sessions[0].id, current);
  t.assert.strictEqual(result.body.sessions[0].current, true);
  t.assert.strictEqual(result.body.sessions[1].id, rows.at(-1).id);
  t.assert.strictEqual(result.body.sessions.filter(row => row.current).length, 1);
  const ids = new Set(result.body.sessions.map(row => row.id));
  t.assert.strictEqual(ids.size, result.body.sessions.length);
});

test('revoking another session persists revocation, records one minimal event and invalidates its bearer', async t => {
  const { db, request, cookies, users } = await fixture(t);
  const target = await insertTestSession(db, users.owner.id, {
    token: createSessionToken(), user_agent: 'Synthetic target browser', ip: '198.51.100.77',
    created_at: new Date(Date.now() - 120_000).toISOString(),
  });
  const otherOwn = await insertTestSession(db, users.owner.id, {
    token: createSessionToken(),
  });
  const beforeSessions = await db.all('SELECT * FROM sessions ORDER BY id');
  const beforeUsers = await db.all('SELECT * FROM users ORDER BY id');
  const beforeMembers = await db.all('SELECT * FROM site_members ORDER BY site_id, user_id');
  const beforeEvents = await db.all('SELECT * FROM auth_events ORDER BY id');
  const beforeEventIds = new Set(beforeEvents.map(row => row.id));
  const beforeTarget = { ...beforeSessions.find(row => row.id === target.id) };

  const result = await request(`/api/auth/sessions/${target.id}?user_id=${users.editor.id}`, {
    method: 'DELETE', cookie: cookies.owner, ip: '203.0.113.77',
    headers: { 'user-agent': 'Synthetic revoke caller' },
    body: { user_id: users.editor.id, current: true, email: users.editor.email },
  });
  t.assert.strictEqual(result.status, 200);
  t.assert.match(result.headers['cache-control'], /no-store/);
  t.assert.strictEqual(result.headers['set-cookie'], undefined);
  t.assert.deepStrictEqual(Object.keys(result.body).sort(), ['id', 'revoked_at']);
  t.assert.strictEqual(result.body.id, target.id);
  t.assert.ok(Date.parse(result.body.revoked_at));

  const afterSessions = await db.all('SELECT * FROM sessions ORDER BY id');
  const targetAfter = afterSessions.find(row => row.id === target.id);
  t.assert.strictEqual(targetAfter.revoked_at, result.body.revoked_at);
  t.assert.deepStrictEqual({ ...targetAfter, revoked_at: null }, beforeTarget);
  t.assert.deepStrictEqual(afterSessions.filter(row => row.id !== target.id),
    beforeSessions.filter(row => row.id !== target.id));
  t.assert.deepStrictEqual(await db.all('SELECT * FROM users ORDER BY id'), beforeUsers);
  t.assert.deepStrictEqual(await db.all('SELECT * FROM site_members ORDER BY site_id, user_id'), beforeMembers);

  const afterEvents = await db.all('SELECT * FROM auth_events ORDER BY id');
  const newEvents = afterEvents.filter(row => !beforeEventIds.has(row.id));
  t.assert.strictEqual(newEvents.length, 1);
  const [event] = newEvents;
  t.assert.strictEqual(event.event, 'session.revoked');
  t.assert.strictEqual(event.user_id, users.owner.id);
  t.assert.strictEqual(event.outcome, 'success');
  t.assert.strictEqual(event.ip, '203.0.113.0');
  t.assert.strictEqual(event.user_agent, 'Synthetic revoke caller');
  t.assert.strictEqual(event.detail_json, '{"scope":"other"}');
  t.assert.strictEqual(event.created_at, result.body.revoked_at);
  const eventText = JSON.stringify(event);
  for (const hidden of [target.id, target.token, users.editor.email, '203.0.113.77', 'Synthetic target browser']) {
    t.assert.strictEqual(eventText.includes(hidden), false, hidden);
  }

  t.assert.strictEqual((await request('/api/auth/me', { cookie: target.cookie })).status, 401);
  t.assert.strictEqual((await request('/api/auth/me', { cookie: cookies.owner })).status, 200);
  t.assert.strictEqual((await request('/api/auth/me', { cookie: cookies.editor })).status, 200);
  t.assert.strictEqual((await request('/api/auth/me', { cookie: otherOwn.cookie })).status, 200);

  // Existing logout for the current session is unchanged and still clears the cookie.
  const logout = await request('/api/auth/logout', { method: 'POST', cookie: cookies.owner, body: {} });
  t.assert.strictEqual(logout.status, 200);
  t.assert.match(logout.headers['set-cookie'], /Max-Age=0/);
  t.assert.strictEqual((await request('/api/auth/me', { cookie: cookies.owner })).status, 401);
});

test('the current session is refused with directed logout and left untouched', async t => {
  const { db, request, cookies, users } = await fixture(t);
  const current = await currentSessionId(db, cookies.owner);
  const eventsBefore = await db.all('SELECT * FROM auth_events ORDER BY id');
  const result = await request(`/api/auth/sessions/${current}`, {
    method: 'DELETE', cookie: cookies.owner, headers: { 'user-agent': 'Synthetic current caller' },
  });
  t.assert.strictEqual(result.status, 409);
  t.assert.strictEqual(result.body.code, 'SESSION_CURRENT_LOGOUT_REQUIRED');
  t.assert.deepStrictEqual(Object.keys(result.body).sort(), ['code', 'error']);
  t.assert.strictEqual(result.headers['set-cookie'], undefined);
  t.assert.strictEqual((await db.get('SELECT revoked_at FROM sessions WHERE id = ?', current)).revoked_at, null);
  t.assert.strictEqual((await request('/api/auth/me', { cookie: cookies.owner })).status, 200);
  t.assert.deepStrictEqual(await db.all('SELECT * FROM auth_events ORDER BY id'), eventsBefore);
  t.assert.deepStrictEqual((await sessionRevokedEvents(db)).map(row => row.user_id).filter(id => id === users.owner.id), []);
});

test('malformed, missing, foreign, revoked and expired targets are indistinguishable with no effects', async t => {
  const { db, request, cookies, users } = await fixture(t);
  const activeOther = await insertTestSession(db, users.owner.id, {
    token: createSessionToken(), user_agent: 'Synthetic active negative',
  });
  const expired = await insertTestSession(db, users.owner.id, {
    token: createSessionToken(), expires_at: '2020-01-01T00:00:00.000Z',
  });
  const idleExpired = await insertTestSession(db, users.owner.id, {
    token: createSessionToken(), last_seen_at: new Date(Date.now() - SESSION_IDLE_TTL).toISOString(),
  });
  const originalRevokedAt = '2026-11-01T00:00:00.000Z';
  const revoked = await insertTestSession(db, users.owner.id, {
    token: createSessionToken(), revoked_at: originalRevokedAt,
  });
  const foreign = await insertTestSession(db, users.editor.id, {
    token: createSessionToken(),
  });
  const beforeSessions = await db.all('SELECT * FROM sessions ORDER BY id');
  const beforeEvents = await db.all('SELECT * FROM auth_events ORDER BY id');
  const targets = [
    '/api/auth/sessions/not-a-uuid',
    '/api/auth/sessions/%20',
    `/api/auth/sessions/${randomUUID()}`,
    `/api/auth/sessions/${foreign.id}`,
    `/api/auth/sessions/${revoked.id}`,
    `/api/auth/sessions/${expired.id}`,
    `/api/auth/sessions/${idleExpired.id}`,
  ];
  const bodies = [];
  for (const path of targets) {
    const result = await request(path, {
      method: 'DELETE', cookie: cookies.owner, headers: { 'user-agent': 'Synthetic negative caller' },
    });
    t.assert.strictEqual(result.status, 404, path);
    t.assert.deepStrictEqual(result.body, { error: 'Session not found.', code: 'SESSION_NOT_FOUND' }, path);
    t.assert.strictEqual(result.headers['set-cookie'], undefined, path);
    bodies.push(JSON.stringify(result.body));
  }
  t.assert.deepStrictEqual(new Set(bodies).size, 1);
  t.assert.deepStrictEqual(await db.all('SELECT * FROM sessions ORDER BY id'), beforeSessions);
  t.assert.deepStrictEqual(await db.all('SELECT * FROM auth_events ORDER BY id'), beforeEvents);
  t.assert.strictEqual((await db.get('SELECT revoked_at FROM sessions WHERE id = ?', activeOther.id)).revoked_at, null);
  t.assert.strictEqual((await db.get('SELECT revoked_at FROM sessions WHERE id = ?', foreign.id)).revoked_at, null);
  t.assert.strictEqual((await db.get('SELECT revoked_at FROM sessions WHERE id = ?', revoked.id)).revoked_at, originalRevokedAt);
  t.assert.strictEqual((await request('/api/auth/me', { cookie: foreign.cookie })).status, 200);
  t.assert.strictEqual((await request('/api/auth/me', { cookie: cookies.owner })).status, 200);

  const current = await currentSessionId(db, cookies.owner);
  await db.run('UPDATE sessions SET last_seen_at = ? WHERE id = ?',
    new Date(Date.now() - SESSION_IDLE_TTL).toISOString(), current);
  await t.assert.rejects(() => revokeAccountSession(db, { id: users.owner.id, session_id: current }, activeOther.id, {}),
    error => error?.status === 401 && error?.code === 'AUTH_REQUIRED');
  t.assert.strictEqual((await db.get('SELECT revoked_at FROM sessions WHERE id = ?', activeOther.id)).revoked_at, null);
});

test('own-session DELETE uses the same-origin write guard before auth and keeps GET read semantics', async t => {
  const origin = 'https://app.example.invalid';
  const { db, request, cookies, users } = await fixture(t, { publicUrl: origin });
  const target = await insertTestSession(db, users.owner.id, { token: createSessionToken() });
  const targetState = () => db.get('SELECT revoked_at FROM sessions WHERE id = ?', target.id);
  for (const headers of [
    { origin: 'https://evil.example' },
    { 'sec-fetch-site': 'cross-site' },
    { origin, 'sec-fetch-site': 'same-site' },
    { origin: 'http://app.example.invalid' },
  ]) {
    const denied = await request(`/api/auth/sessions/${target.id}`, { method: 'DELETE', cookie: cookies.owner, headers });
    t.assert.strictEqual(denied.status, 403, JSON.stringify(headers));
    t.assert.strictEqual(denied.body.code, 'FORBIDDEN');
    t.assert.strictEqual(denied.headers['set-cookie'], undefined);
    t.assert.strictEqual((await targetState()).revoked_at, null);
  }
  t.assert.strictEqual((await sessionRevokedEvents(db)).length, 0);
  // Guard runs before authentication and route validation as well.
  const anonymous = await request(`/api/auth/sessions/${target.id}`, {
    method: 'DELETE', headers: { origin: 'https://evil.example' },
  });
  t.assert.strictEqual(anonymous.status, 403);
  t.assert.strictEqual(anonymous.body.code, 'FORBIDDEN');
  const malformed = await request('/api/auth/sessions/not-a-uuid', {
    method: 'DELETE', headers: { 'origin': 'https://evil.example' },
  });
  t.assert.strictEqual(malformed.status, 403);
  t.assert.strictEqual(malformed.body.code, 'FORBIDDEN');
  // Read route keeps its existing semantics with hostile headers present.
  const list = await request('/api/auth/sessions', {
    cookie: cookies.owner, headers: { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' },
  });
  t.assert.strictEqual(list.status, 200);
  t.assert.ok(list.body.sessions.some(row => row.id === target.id));

  const approved = await request(`/api/auth/sessions/${target.id}`, {
    method: 'DELETE', cookie: cookies.owner, headers: { origin, 'sec-fetch-site': 'same-origin' },
  });
  t.assert.strictEqual(approved.status, 200);
  t.assert.ok((await targetState()).revoked_at);
  t.assert.strictEqual((await sessionRevokedEvents(db)).length, 1);

  // Missing PUBLIC_URL never approves a browser origin write; non-browser clients still work.
  const unconfigured = await fixture(t, { publicUrl: null });
  const unconfiguredTarget = await insertTestSession(unconfigured.db, unconfigured.users.owner.id, {
    token: createSessionToken(),
  });
  for (const headers of [{ origin }, { origin: 'https://evil.example' }]) {
    const denied = await unconfigured.request(`/api/auth/sessions/${unconfiguredTarget.id}`, {
      method: 'DELETE', cookie: unconfigured.cookies.owner, headers,
    });
    t.assert.strictEqual(denied.status, 403);
    t.assert.strictEqual(denied.body.code, 'FORBIDDEN');
    t.assert.strictEqual((await unconfigured.db.get('SELECT revoked_at FROM sessions WHERE id = ?', unconfiguredTarget.id)).revoked_at, null);
  }
  t.assert.strictEqual((await sessionRevokedEvents(unconfigured.db)).length, 0);
  const scripted = await unconfigured.request(`/api/auth/sessions/${unconfiguredTarget.id}`, {
    method: 'DELETE', cookie: unconfigured.cookies.owner,
  });
  t.assert.strictEqual(scripted.status, 200);
});

test('shared demo and sandbox flags refuse own-session access and raw revalidation ignores stale actors', async t => {
  const { db, request, cookies, users } = await fixture(t);
  const current = await currentSessionId(db, cookies.owner);
  const target = await insertTestSession(db, users.owner.id, {
    token: createSessionToken(), user_agent: 'Synthetic shared target browser', ip: '198.51.100.55',
  });
  const foreign = await insertTestSession(db, users.editor.id, { token: createSessionToken() });
  const on = flagOnSql(db), off = flagOffSql(db);
  await db.run(`UPDATE users SET shared_demo = ${off}, demo_sandbox = ${off}`);
  for (const column of ['shared_demo', 'demo_sandbox']) {
    await db.run(`UPDATE users SET shared_demo = ${off}, demo_sandbox = ${off}`);
    await db.run(`UPDATE users SET ${column} = ${on} WHERE id = ?`, users.owner.id);
    const list = await request('/api/auth/sessions', { cookie: cookies.owner });
    t.assert.strictEqual(list.status, 403, column);
    t.assert.strictEqual(list.body.code, 'SHARED_DEMO_SESSIONS');
    t.assert.deepStrictEqual(Object.keys(list.body).sort(), ['code', 'error']);
    const listText = JSON.stringify(list.body);
    for (const hidden of [target.id, current, 'Synthetic shared target browser', '198.51.100.55']) {
      t.assert.strictEqual(listText.includes(hidden), false, `${column} ${hidden}`);
    }
    const denied = await request(`/api/auth/sessions/${target.id}`, {
      method: 'DELETE', cookie: cookies.owner, headers: { 'user-agent': 'Synthetic shared caller' },
    });
    t.assert.strictEqual(denied.status, 403, column);
    t.assert.strictEqual(denied.body.code, 'SHARED_DEMO_SESSIONS');
    t.assert.strictEqual((await db.get('SELECT revoked_at FROM sessions WHERE id = ?', target.id)).revoked_at, null);
    t.assert.strictEqual((await db.get('SELECT revoked_at FROM sessions WHERE id = ?', foreign.id)).revoked_at, null);
    t.assert.deepStrictEqual(await sessionRevokedEvents(db), []);
  }
  await db.run(`UPDATE users SET shared_demo = ${off}, demo_sandbox = ${off}`);
  // Identity is never guessed from an email or display name.
  await db.run('UPDATE users SET name = ?, email = ? WHERE id = ?', 'Shared demo account', 'shared-demo@example.invalid', users.owner.id);
  t.assert.strictEqual((await request('/api/auth/sessions', { cookie: cookies.owner })).status, 200);

  // Direct helpers re-read enabled/restricted and shared flags from the raw row.
  const stale = { id: users.owner.id, session_id: current, shared_demo: false, demo_sandbox: false };
  await db.run(`UPDATE users SET shared_demo = ${on} WHERE id = ?`, users.owner.id);
  for (const column of ['shared_demo', 'demo_sandbox']) {
    await db.run(`UPDATE users SET shared_demo = ${off}, demo_sandbox = ${off}`);
    await db.run(`UPDATE users SET ${column} = ${on} WHERE id = ?`, users.owner.id);
    await t.assert.rejects(() => listAccountSessions(db, stale),
      error => error?.status === 403 && error?.code === 'SHARED_DEMO_SESSIONS');
    await t.assert.rejects(() => revokeAccountSession(db, stale, target.id, {}),
      error => error?.status === 403 && error?.code === 'SHARED_DEMO_SESSIONS');
  }
  await db.run(`UPDATE users SET shared_demo = ${off}, demo_sandbox = ${off}`);
  for (const column of ['disabled_at', 'restricted_at']) {
    await db.run(`UPDATE users SET ${column} = ? WHERE id = ?`, new Date().toISOString(), users.owner.id);
    await t.assert.rejects(() => listAccountSessions(db, stale),
      error => error?.status === 401 && error?.code === 'AUTH_REQUIRED');
    await t.assert.rejects(() => revokeAccountSession(db, stale, target.id, {}),
      error => error?.status === 401 && error?.code === 'AUTH_REQUIRED');
    await db.run(`UPDATE users SET ${column} = NULL WHERE id = ?`, users.owner.id);
  }
  t.assert.strictEqual((await db.get('SELECT revoked_at FROM sessions WHERE id = ?', target.id)).revoked_at, null);
  t.assert.deepStrictEqual(await sessionRevokedEvents(db), []);
});

test('auth bypass cannot impersonate shared demo sessions and ordinary bypass has no session to act on', async t => {
  const { db, users } = await fixture(t);
  const target = await insertTestSession(db, users.owner.id, {
    token: createSessionToken(), user_agent: 'Synthetic bypass target browser', ip: '198.51.100.66',
  });
  t.mock.method(console, 'warn', () => {});
  const request = requestListener(createServer(db, { authBypassUser: users.owner.email, allowAuthBypass: true }));
  const on = flagOnSql(db), off = flagOffSql(db);
  await db.run(`UPDATE users SET shared_demo = ${off}, demo_sandbox = ${off}`);
  for (const column of ['shared_demo', 'demo_sandbox']) {
    await db.run(`UPDATE users SET shared_demo = ${off}, demo_sandbox = ${off}`);
    await db.run(`UPDATE users SET ${column} = ${on} WHERE id = ?`, users.owner.id);
    const list = await request('/api/auth/sessions');
    t.assert.strictEqual(list.status, 403, column);
    t.assert.strictEqual(list.body.code, 'SHARED_DEMO_SESSIONS');
    t.assert.strictEqual(JSON.stringify(list.body).includes(target.id), false);
    const denied = await request(`/api/auth/sessions/${target.id}`, { method: 'DELETE' });
    t.assert.strictEqual(denied.status, 403, column);
    t.assert.strictEqual(denied.body.code, 'SHARED_DEMO_SESSIONS');
    t.assert.strictEqual((await db.get('SELECT revoked_at FROM sessions WHERE id = ?', target.id)).revoked_at, null);
    t.assert.deepStrictEqual(await sessionRevokedEvents(db), []);
  }
  await db.run(`UPDATE users SET shared_demo = ${off}, demo_sandbox = ${off}`);
  const list = await request('/api/auth/sessions');
  t.assert.strictEqual(list.status, 401);
  t.assert.strictEqual(list.body.code, 'AUTH_REQUIRED');
  const denied = await request(`/api/auth/sessions/${target.id}`, { method: 'DELETE' });
  t.assert.strictEqual(denied.status, 401);
  t.assert.strictEqual(denied.body.code, 'AUTH_REQUIRED');
  t.assert.strictEqual((await db.get('SELECT revoked_at FROM sessions WHERE id = ?', target.id)).revoked_at, null);
  t.assert.deepStrictEqual(await sessionRevokedEvents(db), []);
});

test('own-session routes remain closed behind the forced password change barrier', async t => {
  const { db, request, cookies, users } = await fixture(t);
  const target = await insertTestSession(db, users.owner.id, { token: createSessionToken() });
  await db.run('UPDATE users SET password_change_required = TRUE WHERE id = ?', users.owner.id);
  const me = await request('/api/auth/me', { cookie: cookies.owner });
  t.assert.strictEqual(me.status, 200);
  t.assert.strictEqual(me.body.password_change_required, true);
  for (const [method, path] of [['GET', '/api/auth/sessions'], ['DELETE', `/api/auth/sessions/${target.id}`]]) {
    const denied = await request(path, { method, cookie: cookies.owner });
    t.assert.strictEqual(denied.status, 403, `${method} ${path}`);
    t.assert.strictEqual(denied.body.code, 'PASSWORD_CHANGE_REQUIRED');
  }
  t.assert.strictEqual((await db.get('SELECT revoked_at FROM sessions WHERE id = ?', target.id)).revoked_at, null);
  t.assert.deepStrictEqual(await sessionRevokedEvents(db), []);
});

test('own-session routes remain closed while a privacy re-acknowledgement is pending', async t => {
  useNoticeUrl(t, NOTICE_URL);
  const database = await openTestDb();
  t.after(database.close);
  const { db } = database;
  const site = await createSite(db, { code: 'REACK', name: 'Synthetic reack site' });
  const auth = await authFixture(db, site);
  const target = await insertTestSession(db, auth.users.owner.id, { token: createSessionToken() });
  const base = approvedPrivacyConfig();
  const privacyConfig = {
    ...base,
    notice: { ...base.notice, changeClass: 'substantial', version: '2.0-synthetic' },
  };
  const request = requestListener(createServer(db, {
    privacyConfig, publicUrl: 'https://invite.example.invalid',
  }));
  const status = await request('/api/privacy/notice', { cookie: auth.cookies.owner });
  t.assert.strictEqual(status.status, 200);
  t.assert.strictEqual(status.body.requiresAck, true);
  t.assert.strictEqual(status.body.acknowledged, false);
  for (const [method, path] of [['GET', '/api/auth/sessions'], ['DELETE', `/api/auth/sessions/${target.id}`]]) {
    const denied = await request(path, { method, cookie: auth.cookies.owner });
    t.assert.strictEqual(denied.status, 409, `${method} ${path}`);
    t.assert.strictEqual(denied.body.code, 'PRIVACY_NOTICE_REACK_REQUIRED');
    t.assert.strictEqual(JSON.stringify(denied.body).includes(target.id), false);
  }
  t.assert.strictEqual((await db.get('SELECT revoked_at FROM sessions WHERE id = ?', target.id)).revoked_at, null);
  t.assert.deepStrictEqual(await sessionRevokedEvents(db), []);
});

test('concurrent revocation of the same target yields one success and one generic not-found', async t => {
  const { db, request, cookies, users } = await fixture(t);
  const target = await insertTestSession(db, users.owner.id, {
    token: createSessionToken(), user_agent: 'Synthetic concurrent target',
  });
  const beforeSessions = await db.all('SELECT * FROM sessions ORDER BY id');
  const responses = await Promise.all([
    request(`/api/auth/sessions/${target.id}`, { method: 'DELETE', cookie: cookies.owner, headers: { 'user-agent': 'Synthetic concurrent caller' } }),
    request(`/api/auth/sessions/${target.id}`, { method: 'DELETE', cookie: cookies.owner, headers: { 'user-agent': 'Synthetic concurrent caller' } }),
  ]);
  t.assert.deepStrictEqual(responses.map(response => response.status).sort(), [200, 404]);
  const success = responses.find(response => response.status === 200);
  const failure = responses.find(response => response.status === 404);
  t.assert.strictEqual(success.body.id, target.id);
  t.assert.ok(Date.parse(success.body.revoked_at));
  t.assert.deepStrictEqual(failure.body, { error: 'Session not found.', code: 'SESSION_NOT_FOUND' });
  const targetAfter = await db.get('SELECT revoked_at FROM sessions WHERE id = ?', target.id);
  t.assert.strictEqual(targetAfter.revoked_at, success.body.revoked_at);
  const afterSessions = await db.all('SELECT * FROM sessions ORDER BY id');
  t.assert.deepStrictEqual(afterSessions.filter(row => row.id !== target.id),
    beforeSessions.filter(row => row.id !== target.id));
  const events = await sessionRevokedEvents(db);
  t.assert.strictEqual(events.length, 1);
  t.assert.strictEqual(events[0].user_id, users.owner.id);
  t.assert.strictEqual(events[0].detail_json, '{"scope":"other"}');
  t.assert.strictEqual((await request('/api/auth/me', { cookie: cookies.owner })).status, 200);
});
