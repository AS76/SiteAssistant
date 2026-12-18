import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { createServer } from '../server/http.mjs';
import { createUser } from '../server/create-user.mjs';
import { tokenHash, login, createLoginLimiter } from '../server/auth.mjs';
import { createSmtpMailer, MailDeliveryError, MailOutcomeUnknownError, MailRejectedError } from '../server/auth-mail.mjs';
import { passwordResetCooldownSeconds, RESET_TTL, waitForPasswordResetDeliveries } from '../server/signup.mjs';
import { openTestDb } from './helpers/db.mjs';
import { requestListener } from './helpers/auth.mjs';
import { NOTICE_URL, approvedPrivacyConfig, useNoticeUrl } from './helpers/privacy.mjs';

const email = 'applicant@example.invalid';
const ownerEmail = 'owner@example.invalid';
const accepted = { status: 'accepted' };
const oldPassword = 'Synthetic-old-password!';
const newPassword = 'Synthetic-new-password!';
// All onboarding tests run with the legacy flag hostile, proving that the
// closure is enforced in code rather than by the environment.
const publishablePrivacyConfig = approvedPrivacyConfig();
function useEnv(t, values) {
  const previous = {};
  for (const key of Object.keys(values)) {
    previous[key] = process.env[key];
    if (values[key] === undefined) delete process.env[key];
    else process.env[key] = values[key];
  }
  t.after(() => {
    for (const key of Object.keys(values)) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });
}
async function fixture(t, options = {}) {
  const database = await openTestDb();
  t.after(async () => { await waitForPasswordResetDeliveries(); await database.close(); });
  useNoticeUrl(t, NOTICE_URL);
  useEnv(t, { ACCESS_REQUESTS_OPEN: '1' });
  const mail = [];
  let preflightCalls = 0;
  const mailer = async message => { mail.push(message); };
  mailer.assertConfigured = () => { preflightCalls++; };
  const request = requestListener(createServer(database.db, { mailer, ownerEmail, publicUrl: 'https://app.example.invalid', privacyConfig: publishablePrivacyConfig, ...options }));
  const post = async (path, body, cookie) => {
    const result = await request(`/api/auth/${path}`, { method: 'POST', body, cookie });
    // Ordinary flow assertions use settled mail; timing tests call request directly.
    if (path === 'forgot' && result.status === 202) await waitForPasswordResetDeliveries();
    return result;
  };
  const confirm = (url, password = newPassword, confirmation = password) => {
    const fragment = new URLSearchParams(url.hash.slice(1));
    return request('/api/auth/reset', {
      method: 'POST', rawBody: new URLSearchParams({
        token: fragment.get('token'), lang: fragment.get('lang') ?? 'en', password, confirmation,
      }).toString(),
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    });
  };
  const user = () => createUser(database.db, { email, name: 'Synthetic applicant', password: oldPassword });
  const login = async (password = oldPassword) => {
    const result = await post('login', { email, password });
    t.assert.strictEqual(result.status, 200);
    return result.headers['set-cookie'].split(';')[0];
  };
  return { db: database.db, request, post, confirm, mail, user, login, preflight: () => preflightCalls };
}
const links = mail => [...mail.text.matchAll(/https:\/\/[^\s]+/g)].map(match => new URL(match[0]));
const path = url => url.pathname + url.search;

async function seedPending(f, token = 'A'.repeat(43)) {
  await f.db.run(`INSERT INTO signup_requests (id, email, decision_token_hash, status, requested_at, language)
    VALUES (?, ?, ?, 'pending', ?, 'it')`, randomUUID(), email, tokenHash(token), new Date().toISOString());
  return token;
}

test('legacy request and decision endpoints always answer 403 under hostile ACCESS_REQUESTS_OPEN, without side effects or disclosure', async t => {
  const f = await fixture(t, { demoSandbox: true });
  const token = await seedPending(f);
  const before = await f.db.get('SELECT * FROM signup_requests');
  for (const value of ['1', 'true', 'TRUE', ' true ']) {
    useEnv(t, { ACCESS_REQUESTS_OPEN: value });
    const requests = [
      { method: 'POST', body: { email } },
      { method: 'POST', body: { email: 'not an email' } },
      { method: 'POST', rawBody: '{broken json', headers: { 'content-type': 'application/json' } },
      { method: 'GET' },
      { method: 'PUT', body: { email } },
      { method: 'DELETE' },
      { method: 'OPTIONS' },
    ];
    for (const options of requests) {
      const result = await f.request('/api/auth/request', options);
      t.assert.strictEqual(result.status, 403, `${value}/${options.method}`);
      t.assert.strictEqual(result.body.code, 'ACCESS_REQUESTS_CLOSED', `${value}/${options.method}`);
      t.assert.ok(!JSON.stringify(result.body).includes(email), `${value}/${options.method}: applicant disclosed`);
    }
    for (const [method, decision] of [['GET', null], ['POST', 'approve'], ['POST', 'reject'], ['POST', 'delete'], ['POST', '']]) {
      const result = method === 'GET'
        ? await f.request(`/api/auth/request/decide?token=${token}&decision=approve`)
        : await f.request('/api/auth/request/decide', {
          method, rawBody: new URLSearchParams({ token, decision }).toString(),
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
        });
      t.assert.strictEqual(result.status, 403, `${value}/${method}/${decision}`);
      t.assert.match(result.body, /ACCESS_REQUESTS_CLOSED/, `${value}/${method}/${decision}`);
      t.assert.ok(!result.body.includes(email), `${value}/${method}/${decision}: applicant disclosed`);
      t.assert.ok(!result.body.includes(token), `${value}/${method}/${decision}: token disclosed`);
      t.assert.ok(!result.body.includes('<form'), `${value}/${method}/${decision}`);
      assertDecisionHeaders(t, result);
    }
    t.assert.deepStrictEqual(await f.db.get('SELECT * FROM signup_requests'), before, String(value));
    t.assert.deepStrictEqual(await f.db.all('SELECT * FROM users'), [], String(value));
    t.assert.deepStrictEqual(await f.db.all('SELECT * FROM sessions'), [], String(value));
    t.assert.deepStrictEqual(await f.db.all('SELECT * FROM password_resets'), [], String(value));
    t.assert.deepStrictEqual(await f.db.all("SELECT * FROM auth_events WHERE event = 'signup.approved'"), [], String(value));
    t.assert.strictEqual(f.mail.length, 0, String(value));
    t.assert.strictEqual(f.preflight(), 0, String(value));
  }
});

function assertDecisionHeaders(t, result) {
  t.assert.strictEqual(result.headers['referrer-policy'], 'no-referrer');
  t.assert.strictEqual(result.headers['cache-control'], 'no-store');
  t.assert.strictEqual(result.headers['content-security-policy'], "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
}

test('password change validates credentials/policy, clears flag, rotates the current session and revokes the others', async t => {
  const f = await fixture(t); const user = await f.user();
  await f.db.run('UPDATE users SET password_change_required = true');
  const current = await f.login(), other = await f.login();
  // Sessions are compared by identity and hash, never by re-hashing a cookie.
  const snapshot = () => f.db.all(`SELECT id, token_hash, expires_at, revoked_at, reauthenticated_at
    FROM sessions WHERE user_id = ? ORDER BY id`, user.id);
  await f.db.run('INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES (?, ?, ?)',
    user.id, tokenHash('Synthetic-unused-reset'), new Date(Date.now() + 60000).toISOString());
  const before = await snapshot();
  t.assert.strictEqual((await f.post('password', { current_password: 'Wrong', new_password: newPassword }, current)).body.code, 'INVALID_CREDENTIALS');
  t.assert.strictEqual((await f.post('password', { current_password: 'Wrong', new_password: newPassword }, current)).status, 401);
  for (const password of ['short', oldPassword]) t.assert.strictEqual((await f.post('password', { current_password: oldPassword, new_password: password }, current)).status, 400);
  // A refused change rotates no bearer, revokes no session and keeps the reset grant.
  t.assert.deepStrictEqual(await snapshot(), before);
  t.assert.strictEqual((await f.db.all('SELECT * FROM password_resets')).length, 1);
  t.assert.strictEqual((await f.request('/api/auth/me', { cookie: other })).status, 200);
  const changed = await f.post('password', { current_password: oldPassword, new_password: newPassword }, current);
  t.assert.strictEqual(changed.status, 200);
  t.assert.deepStrictEqual(changed.body, { status: 'ok' });
  const rotated = changed.headers['set-cookie'].split(';')[0];
  t.assert.match(rotated, /^sa_session=[A-Za-z0-9_-]{43}$/);
  t.assert.notStrictEqual(rotated, current);
  // The bearer sent with the change is dead at once; the rotated one keeps working.
  t.assert.strictEqual((await f.request('/api/auth/me', { cookie: current })).status, 401);
  const me = await f.request('/api/auth/me', { cookie: rotated });
  t.assert.strictEqual(me.status, 200); t.assert.strictEqual(me.body.password_change_required, false);
  t.assert.strictEqual((await f.request('/api/auth/me', { cookie: other })).status, 401);
  // Exactly one session row changed its bearer: the current one, now reauthenticated
  // at the change instant, still unrevoked and with its original expiry. The other
  // session is revoked and keeps its old hash.
  const after = await snapshot();
  t.assert.strictEqual(after.length, before.length);
  const changedRows = after.filter(row => row.token_hash !== before.find(old => old.id === row.id).token_hash);
  t.assert.strictEqual(changedRows.length, 1);
  const rotatedSession = changedRows[0];
  const original = before.find(row => row.id === rotatedSession.id);
  t.assert.strictEqual(rotatedSession.revoked_at, null);
  t.assert.ok(rotatedSession.reauthenticated_at);
  t.assert.strictEqual(rotatedSession.expires_at, original.expires_at);
  const others = after.filter(row => row.id !== rotatedSession.id);
  t.assert.strictEqual(others.length, 1);
  const otherBefore = before.find(row => row.id === others[0].id);
  t.assert.strictEqual(otherBefore.revoked_at, null);
  t.assert.ok(others[0].revoked_at);
  t.assert.strictEqual(others[0].token_hash, otherBefore.token_hash);
  t.assert.deepStrictEqual(await f.db.all('SELECT * FROM password_resets'), []);
  t.assert.strictEqual((await f.post('login', { email, password: oldPassword })).status, 401);
  const fresh = await f.login(newPassword);
  t.assert.strictEqual((await f.request('/api/auth/me', { cookie: fresh })).status, 200);
  t.assert.strictEqual(f.mail.length, 0);
});

test('forgot changes the password and revokes sessions only after one successful confirmation', async t => {
  const f = await fixture(t); await f.user();
  const cookies = [await f.login(), await f.login()];
  const before = await f.db.get('SELECT password_hash FROM users');
  const reset = await f.post('forgot', { email: email.toUpperCase(), language: 'it' });
  t.assert.strictEqual(reset.status, 202); t.assert.deepStrictEqual(reset.body, accepted);
  t.assert.strictEqual(f.mail.length, 1); t.assert.strictEqual(f.mail[0].to, email);
  const [url] = links(f.mail[0]);
  const token = new URLSearchParams(url.hash.slice(1)).get('token');
  t.assert.strictEqual(url.pathname, '/api/auth/reset');
  t.assert.strictEqual((await f.db.get('SELECT token_hash FROM password_resets')).token_hash, tokenHash(token));
  t.assert.deepStrictEqual(await f.db.get('SELECT password_hash FROM users'), before);
  const page = await f.request(path(url));
  t.assert.strictEqual(page.status, 200);
  t.assert.strictEqual(page.headers['referrer-policy'], 'no-referrer');
  t.assert.strictEqual(page.headers['cache-control'], 'no-store');
  t.assert.match(page.headers['content-security-policy'], /script-src 'sha256-/);
  t.assert.match(page.body, /<form method="post" action="\/api\/auth\/reset"/);
  t.assert.ok(!page.body.includes(token));
  t.assert.strictEqual((await f.confirm(url, 'short')).status, 400);
  t.assert.strictEqual((await f.confirm(url, newPassword, oldPassword)).status, 400);
  for (const cookie of cookies) t.assert.strictEqual((await f.request('/api/auth/me', { cookie })).status, 200);
  const results = await Promise.all([f.confirm(url), f.confirm(url)]);
  t.assert.deepStrictEqual(results.map(result => result.status).sort(), [200, 410]);
  for (const result of results) t.assert.ok(!result.body.includes(token));
  const consumedPage = await f.request(path(url));
  t.assert.strictEqual(consumedPage.status, 200);
  t.assert.ok(!consumedPage.body.includes(token));
  const reused = await f.confirm(url);
  t.assert.strictEqual(reused.status, 410);
  t.assert.ok(!reused.body.includes(token));
  t.assert.deepStrictEqual(await f.db.all('SELECT * FROM password_resets'), []);
  for (const cookie of cookies) t.assert.strictEqual((await f.request('/api/auth/me', { cookie })).status, 401);
  t.assert.strictEqual((await f.post('login', { email, password: oldPassword })).status, 401);
  const cookie = await f.login(newPassword);
  t.assert.strictEqual((await f.request('/api/auth/me', { cookie })).body.password_change_required, false);
  const events = await f.db.all("SELECT event, outcome, detail_json FROM auth_events WHERE event LIKE 'password_reset.%' ORDER BY created_at");
  t.assert.deepStrictEqual(events.map(event => event.event), ['password_reset.requested', 'password_reset.completed']);
  t.assert.ok(events.every(event => event.outcome === 'success' && event.detail_json === '{}'));
});

test('expired, replaced and disabled reset links fail without changing credentials', async t => {
  useEnv(t, { PASSWORD_RESET_COOLDOWN_SECONDS: '0' });
  const f = await fixture(t); await f.user();
  const before = await f.db.get('SELECT password_hash FROM users');
  await f.post('forgot', { email }); const [expired] = links(f.mail.at(-1));
  await f.db.run('UPDATE password_resets SET expires_at = ?', '2000-01-01T00:00:00.000Z');
  t.assert.strictEqual((await f.confirm(expired)).status, 410);
  await f.post('forgot', { email }); const [replaced] = links(f.mail.at(-1));
  await f.post('forgot', { email }); const [disabled] = links(f.mail.at(-1));
  t.assert.strictEqual((await f.confirm(replaced)).status, 410);
  await f.db.run('UPDATE users SET disabled_at = ?', new Date().toISOString());
  t.assert.strictEqual((await f.confirm(disabled)).status, 410);
  for (const address of [email, 'absent@example.invalid']) {
    const response = await f.post('forgot', { email: address });
    t.assert.strictEqual(response.status, 202); t.assert.deepStrictEqual(response.body, accepted);
  }
  t.assert.strictEqual(f.mail.length, 3);
  t.assert.deepStrictEqual(await f.db.get('SELECT password_hash FROM users'), before);
});

test('closed access requests never consume limits; forgot uses account and IP limits; password uses user ID', async t => {
  const f = await fixture(t); await f.user(); const cookie = await f.login();
  for (let i = 0; i < 15; i++) {
    const result = await f.post('request', { email: 'absent@example.invalid' });
    t.assert.strictEqual(result.status, 403);
    t.assert.strictEqual(result.body.code, 'ACCESS_REQUESTS_CLOSED');
  }
  for (let i = 0; i < 10; i++) t.assert.strictEqual((await f.post('forgot', { email: 'absent@example.invalid' })).status, 202);
  const result = await f.post('forgot', { email: ' ABSENT@EXAMPLE.INVALID ' });
  t.assert.strictEqual(result.status, 429); t.assert.strictEqual(result.body.code, 'RATE_LIMITED');
  t.assert.ok(Number(result.headers['retry-after']) > 0);
  for (let i = 0; i < 10; i++) t.assert.strictEqual((await f.post('password', { current_password: 'Wrong', new_password: newPassword }, cookie)).status, 401);
  const second = await f.login();
  t.assert.strictEqual((await f.post('password', { current_password: oldPassword, new_password: newPassword }, second)).status, 429);
  t.assert.strictEqual((await f.request('/api/auth/password', { method: 'POST', cookie, ip: '127.0.0.2', body: { current_password: oldPassword, new_password: newPassword } })).status, 429);
});

test('missing OWNER_EMAIL never changes the closed legacy response or creates rows or mail', async t => {
  const previous = process.env.OWNER_EMAIL;
  delete process.env.OWNER_EMAIL;
  t.after(() => {
    if (previous === undefined) delete process.env.OWNER_EMAIL;
    else process.env.OWNER_EMAIL = previous;
  });
  for (const value of [undefined, '', '   ']) {
    const f = await fixture(t, { ownerEmail: value });
    const result = await f.post('request', { email });
    t.assert.strictEqual(result.status, 403);
    t.assert.strictEqual(result.body.code, 'ACCESS_REQUESTS_CLOSED');
    t.assert.deepStrictEqual(await f.db.all('SELECT * FROM signup_requests'), []);
    t.assert.deepStrictEqual(await f.db.all('SELECT * FROM users'), []);
    t.assert.deepStrictEqual(await f.db.all('SELECT * FROM sessions'), []);
    t.assert.strictEqual(f.mail.length, 0);
    t.assert.strictEqual(f.preflight(), 0);
  }
});

test('missing SMTP configuration returns uniform 503 for forgot and persists nothing; closed request stays 403', async t => {
  const f = await fixture(t, { mailer: createSmtpMailer({ env: {} }) });
  await f.user(); const cookie = await f.login();
  const before = await f.db.get('SELECT * FROM users');
  for (const address of [email, 'absent@example.invalid']) {
    const closed = await f.post('request', { email: address });
    t.assert.strictEqual(closed.status, 403);
    t.assert.strictEqual(closed.body.code, 'ACCESS_REQUESTS_CLOSED');
    const result = await f.post('forgot', { email: address });
    t.assert.strictEqual(result.status, 503); t.assert.strictEqual(result.body.code, 'MAIL_NOT_CONFIGURED');
  }
  t.assert.deepStrictEqual(await f.db.all('SELECT * FROM signup_requests'), []);
  t.assert.deepStrictEqual(await f.db.get('SELECT * FROM users'), before);
  t.assert.deepStrictEqual(await f.db.all('SELECT * FROM password_resets'), []);
  t.assert.deepStrictEqual(await f.db.all("SELECT * FROM auth_events WHERE event LIKE 'password_reset.%'"), []);
  t.assert.strictEqual((await f.request('/api/auth/me', { cookie })).status, 200);
});

test('definite mail rejection answers 202, removes only its grant, records bounded failure and permits retry', async t => {
  useEnv(t, { PASSWORD_RESET_COOLDOWN_SECONDS: '0' });
  let failure = new MailRejectedError();
  const mail = [];
  const f = await fixture(t, {
    mailer: async message => { if (failure) throw failure; mail.push(message); },
  });
  await f.user();
  for (const state of [true, false]) {
    failure = state ? new MailDeliveryError() : null;
    const closed = await f.post('request', { email });
    t.assert.strictEqual(closed.status, 403);
    t.assert.strictEqual(closed.body.code, 'ACCESS_REQUESTS_CLOSED');
  }
  failure = new MailRejectedError();
  const rejected = await f.post('forgot', { email });
  t.assert.strictEqual(rejected.status, 202); t.assert.deepStrictEqual(rejected.body, accepted);
  t.assert.deepStrictEqual(await f.db.all('SELECT * FROM password_resets'), []);
  const failedEvents = await f.db.all(`SELECT event, outcome, detail_json FROM auth_events WHERE event LIKE 'password_reset.%'
    ORDER BY CASE event WHEN 'password_reset.requested' THEN 1 ELSE 2 END, id`);
  t.assert.deepStrictEqual(failedEvents.map(event => [event.event, event.outcome]), [
    ['password_reset.requested', 'success'], ['password_reset.delivery_failed', 'failure'],
  ]);
  t.assert.deepStrictEqual(JSON.parse(failedEvents[1].detail_json), { code: 'MAIL_REJECTED' });
  t.assert.ok(!failedEvents[1].detail_json.includes(email));
  t.assert.ok(!failedEvents[1].detail_json.includes('@'));

  failure = null;
  const retry = await f.post('forgot', { email });
  t.assert.strictEqual(retry.status, 202);
  t.assert.strictEqual(mail.length, 1);
  const [setUrl] = links(mail[0]);
  t.assert.strictEqual((await f.confirm(setUrl, newPassword)).status, 200);
  t.assert.strictEqual((await f.login(newPassword)).startsWith('sa_session='), true);
  const eventsAfterRetry = await f.db.all("SELECT event, outcome FROM auth_events WHERE event LIKE 'password_reset.%' ORDER BY created_at, id");
  t.assert.deepStrictEqual(eventsAfterRetry.map(event => event.event).sort(), [
    'password_reset.completed', 'password_reset.delivery_failed', 'password_reset.requested', 'password_reset.requested',
  ]);
  t.assert.deepStrictEqual(await f.db.all('SELECT * FROM signup_requests'), []);
});

test('unknown mail outcome answers 202, keeps the exact grant and records only a bounded code', async t => {
  let attempted;
  const f = await fixture(t, {
    mailer: async message => { attempted = message; throw new MailOutcomeUnknownError(); },
  });
  await f.user();
  const result = await f.post('forgot', { email });
  t.assert.strictEqual(result.status, 202); t.assert.deepStrictEqual(result.body, accepted);
  const [url] = links(attempted);
  const token = new URLSearchParams(url.hash.slice(1)).get('token');
  t.assert.strictEqual((await f.db.get('SELECT token_hash FROM password_resets')).token_hash, tokenHash(token));
  const events = await f.db.all(`SELECT event, outcome, detail_json FROM auth_events WHERE event LIKE 'password_reset.%'
    ORDER BY CASE event WHEN 'password_reset.requested' THEN 1 ELSE 2 END, id`);
  t.assert.deepStrictEqual(events.map(event => [event.event, event.outcome]), [
    ['password_reset.requested', 'success'], ['password_reset.delivery_unknown', 'unknown'],
  ]);
  t.assert.deepStrictEqual(JSON.parse(events[1].detail_json), { code: 'MAIL_OUTCOME_UNKNOWN' });
  for (const secret of [email, token, url.href]) t.assert.ok(!events[1].detail_json.includes(secret));
  t.assert.strictEqual((await f.confirm(url)).status, 200);
});

test('slow post-commit mail does not delay uniform 202; the committed grant covers the crash window', async t => {
  const mail = [];
  const f = await fixture(t, {
    mailer: async message => {
      await new Promise(resolve => setTimeout(resolve, 350));
      mail.push(message);
    },
  });
  await f.user();
  const existing = await f.request('/api/auth/forgot', { method: 'POST', body: { email } });
  t.assert.strictEqual(existing.status, 202); t.assert.deepStrictEqual(existing.body, accepted);
  // The transaction and requested event are durable while SMTP is still pending.
  t.assert.strictEqual(mail.length, 0);
  t.assert.strictEqual((await f.db.all('SELECT * FROM password_resets')).length, 1);
  t.assert.strictEqual((await f.db.all("SELECT * FROM auth_events WHERE event = 'password_reset.requested'")).length, 1);
  const unknown = await f.request('/api/auth/forgot', { method: 'POST', body: { email: 'absent@example.invalid' } });
  t.assert.strictEqual(unknown.status, 202); t.assert.deepStrictEqual(unknown.body, existing.body);
  t.assert.strictEqual(mail.length, 0);
  await waitForPasswordResetDeliveries();
  t.assert.strictEqual(mail.length, 1);
});

test('default reset cooldown reuses the grant without another mail or requested event', async t => {
  useEnv(t, { PASSWORD_RESET_COOLDOWN_SECONDS: undefined });
  const f = await fixture(t); await f.user();
  t.assert.strictEqual((await f.post('forgot', { email })).status, 202);
  const first = links(f.mail[0])[0];
  const grant = await f.db.get('SELECT * FROM password_resets');
  t.assert.strictEqual((await f.post('forgot', { email })).status, 202);
  t.assert.strictEqual(f.mail.length, 1);
  t.assert.deepStrictEqual(await f.db.get('SELECT * FROM password_resets'), grant);
  t.assert.strictEqual((await f.db.all("SELECT * FROM auth_events WHERE event = 'password_reset.requested'")).length, 1);
  t.assert.strictEqual((await f.confirm(first)).status, 200);
});

test('after the reset cooldown a new request rotates the old link and the new link works', async t => {
  useEnv(t, { PASSWORD_RESET_COOLDOWN_SECONDS: '60' });
  const f = await fixture(t); await f.user();
  await f.post('forgot', { email }); const first = links(f.mail[0])[0];
  // Issue time is expires_at - TTL, so this keeps a valid grant aged 61 seconds.
  await f.db.run('UPDATE password_resets SET expires_at = ?', new Date(Date.now() + RESET_TTL - 61_000).toISOString());
  await f.post('forgot', { email }); const second = links(f.mail[1])[0];
  t.assert.strictEqual(f.mail.length, 2);
  t.assert.notStrictEqual(second.hash, first.hash);
  t.assert.strictEqual((await f.db.all("SELECT * FROM auth_events WHERE event = 'password_reset.requested'")).length, 2);
  t.assert.strictEqual((await f.confirm(first)).status, 410);
  t.assert.strictEqual((await f.confirm(second)).status, 200);
});

test('zero reset cooldown disables suppression and rotates on every request', async t => {
  useEnv(t, { PASSWORD_RESET_COOLDOWN_SECONDS: '0' });
  const f = await fixture(t); await f.user();
  await f.post('forgot', { email }); const first = links(f.mail[0])[0];
  await f.post('forgot', { email }); const second = links(f.mail[1])[0];
  t.assert.strictEqual(f.mail.length, 2);
  t.assert.strictEqual((await f.db.all("SELECT * FROM auth_events WHERE event = 'password_reset.requested'")).length, 2);
  t.assert.strictEqual((await f.confirm(first)).status, 410);
  t.assert.strictEqual((await f.confirm(second)).status, 200);
});

test('concurrent forgot requests serialize on the account lock and deliver once under cooldown', async t => {
  const f = await fixture(t); await f.user();
  const responses = await Promise.all([f.post('forgot', { email }), f.post('forgot', { email })]);
  t.assert.deepStrictEqual(responses.map(response => response.status), [202, 202]);
  t.assert.strictEqual(f.mail.length, 1);
  t.assert.strictEqual((await f.db.all('SELECT * FROM password_resets')).length, 1);
  t.assert.strictEqual((await f.db.all("SELECT * FROM auth_events WHERE event = 'password_reset.requested'")).length, 1);
  t.assert.strictEqual((await f.confirm(links(f.mail[0])[0])).status, 200);
});

test('an unexpected background mailer exception is a definite failure, not an HTTP error or live grant', async t => {
  const f = await fixture(t, { mailer: async () => { throw new Error('synthetic unexpected transport error'); } });
  await f.user();
  const result = await f.post('forgot', { email });
  t.assert.strictEqual(result.status, 202); t.assert.deepStrictEqual(result.body, accepted);
  t.assert.deepStrictEqual(await f.db.all('SELECT * FROM password_resets'), []);
  const event = await f.db.get("SELECT outcome, detail_json FROM auth_events WHERE event = 'password_reset.delivery_failed'");
  t.assert.strictEqual(event.outcome, 'failure');
  t.assert.deepStrictEqual(JSON.parse(event.detail_json), { code: 'MAIL_UNAVAILABLE' });
});

test('reset cooldown configuration accepts non-negative integers and rejects malformed values', t => {
  t.assert.strictEqual(passwordResetCooldownSeconds({}), 60);
  t.assert.strictEqual(passwordResetCooldownSeconds({ PASSWORD_RESET_COOLDOWN_SECONDS: '' }), 60);
  t.assert.strictEqual(passwordResetCooldownSeconds({ PASSWORD_RESET_COOLDOWN_SECONDS: '0' }), 0);
  t.assert.strictEqual(passwordResetCooldownSeconds({ PASSWORD_RESET_COOLDOWN_SECONDS: '120' }), 120);
  for (const value of ['-1', '1.5', 'abc', '9007199254740992']) {
    t.assert.throws(() => passwordResetCooldownSeconds({ PASSWORD_RESET_COOLDOWN_SECONDS: value }), /non-negative integer/);
  }
});

test('closed legacy endpoints and password resets fail closed when PUBLIC_URL is missing', async t => {
  const f = await fixture(t, { publicUrl: '' });
  const token = 'A'.repeat(43);
  await seedPending(f, token);
  const before = await f.db.get('SELECT * FROM signup_requests');
  const missing = await f.post('request', { email });
  t.assert.strictEqual(missing.status, 403);
  t.assert.strictEqual(missing.body.code, 'ACCESS_REQUESTS_CLOSED');
  for (const result of [
    await f.request(`/api/auth/request/decide?token=${token}`),
    await f.request('/api/auth/request/decide', {
      method: 'POST',
      rawBody: new URLSearchParams({ token, decision: 'approve' }).toString(),
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    }),
  ]) {
    t.assert.strictEqual(result.status, 403);
    t.assert.match(result.body, /ACCESS_REQUESTS_CLOSED/);
  }
  t.assert.strictEqual(f.mail.length, 0);
  t.assert.deepStrictEqual(await f.db.all('SELECT * FROM signup_requests'), [before]);
  t.assert.deepStrictEqual(await f.db.all('SELECT * FROM users'), []);

  await f.user();
  const forgot = await f.post('forgot', { email });
  t.assert.strictEqual(forgot.status, 503);
  t.assert.strictEqual(forgot.body.code, 'PUBLIC_URL_MISSING');
  t.assert.strictEqual(f.mail.length, 0);
  t.assert.deepStrictEqual(await f.db.all('SELECT * FROM password_resets'), []);
});

test('a login already verifying an old password cannot create a session after reset', async t => {
  const f = await fixture(t); const user = await f.user();
  let release, captured;
  const gate = new Promise(resolve => { release = resolve; });
  const ready = new Promise(resolve => { captured = resolve; });
  const pending = login({
    get: async (...args) => { const row = await f.db.get(...args); captured(); await gate; return row; },
    run: (...args) => f.db.run(...args),
    transaction: fn => f.db.transaction(fn),
  }, { email, password: oldPassword }, { limiter: createLoginLimiter() });
  // Attach the rejection assertion before releasing the paused login.
  const rejected = t.assert.rejects(pending, error => error.code === 'INVALID_CREDENTIALS');
  await ready;
  t.assert.strictEqual((await f.post('forgot', { email })).status, 202);
  t.assert.strictEqual((await f.confirm(links(f.mail.at(-1))[0])).status, 200);
  release(); await rejected;
  t.assert.deepStrictEqual(await f.db.all('SELECT * FROM sessions'), []);
  const failure = await f.db.get("SELECT user_id, detail_json FROM auth_events WHERE event = 'login.failure'");
  t.assert.strictEqual(failure.user_id, user.id);
  t.assert.strictEqual(JSON.parse(failure.detail_json).reason, 'invalid_credentials');
});
