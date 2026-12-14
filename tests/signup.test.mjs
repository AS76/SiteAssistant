import test from 'node:test';
import { createServer } from '../server/http.mjs';
import { createUser } from '../server/create-user.mjs';
import { createSite, createTask } from '../server/repository.mjs';
import { tokenHash, login, createLoginLimiter } from '../server/auth.mjs';
import { DECISION_TTL } from '../server/signup.mjs';
import { createSmtpMailer, MailNotConfiguredError } from '../server/auth-mail.mjs';
import { openTestDb, isPg } from './helpers/db.mjs';
import { requestListener } from './helpers/auth.mjs';
import { NOTICE_URL, approvedPrivacyConfig, useNoticeUrl } from './helpers/privacy.mjs';
import { withDemoEnvironment } from './helpers/demo-seed.mjs';

const email = 'applicant@example.invalid';
const ownerEmail = 'owner@example.invalid';
const accepted = { status: 'accepted' };
const oldPassword = 'Synthetic-old-password!';
const newPassword = 'Synthetic-new-password!';
// Existing signup scenarios exercise the onboarding flow, which requires an
// approved notice published over HTTPS.
const publishablePrivacyConfig = approvedPrivacyConfig();
async function fixture(t, options = {}) {
  const database = await openTestDb(); t.after(database.close);
  useNoticeUrl(t, NOTICE_URL);
  const previousOpen = process.env.ACCESS_REQUESTS_OPEN;
  process.env.ACCESS_REQUESTS_OPEN = '1';
  t.after(() => {
    if (previousOpen === undefined) delete process.env.ACCESS_REQUESTS_OPEN;
    else process.env.ACCESS_REQUESTS_OPEN = previousOpen;
  });
  const mail = [];
  const mailer = async message => { mail.push(message); };
  const request = requestListener(createServer(database.db, { mailer, ownerEmail, publicUrl: 'https://app.example.invalid', privacyConfig: publishablePrivacyConfig, ...options }));
  const post = (path, body, cookie) => request(`/api/auth/${path}`, { method: 'POST', body, cookie });
  const decide = (url, decision = 'approve') => request('/api/auth/request/decide', {
    method: 'POST', rawBody: new URLSearchParams({ token: url.searchParams.get('token'), decision }).toString(),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  });
  const confirm = (url, password = newPassword, confirmation = password) => request('/api/auth/reset', {
    method: 'POST', rawBody: new URLSearchParams({
      token: url.searchParams.get('token'), lang: url.searchParams.get('lang') ?? 'en', password, confirmation,
    }).toString(),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  });
  const user = () => createUser(database.db, { email, name: 'Synthetic applicant', password: oldPassword });
  const login = async (password = oldPassword) => {
    const result = await post('login', { email, password });
    t.assert.strictEqual(result.status, 200);
    return result.headers['set-cookie'].split(';')[0];
  };
  return { db: database.db, request, post, decide, confirm, mail, user, login };
}
const links = mail => [...mail.text.matchAll(/https:\/\/[^\s]+/g)].map(match => new URL(match[0]));
const path = url => url.pathname + url.search;
async function signup(t, f) {
  const result = await f.post('request', { email: ' APPLICANT@EXAMPLE.INVALID ' });
  t.assert.strictEqual(result.status, 202);
  return links(f.mail.at(-1));
}

test('request stores only a decision hash, sends one review link, normalizes and deduplicates pending/users', async t => {
  const f = await fixture(t);
  const urls = await signup(t, f);
  t.assert.strictEqual(f.mail.length, 1);
  t.assert.strictEqual(f.mail[0].to, ownerEmail);
  t.assert.strictEqual(urls.length, 1);
  t.assert.strictEqual(urls[0].searchParams.has('decision'), false);
  t.assert.strictEqual(urls[0].pathname, '/api/auth/request/decide');
  const token = urls[0].searchParams.get('token');
  t.assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  const rows = await f.db.all('SELECT * FROM signup_requests');
  t.assert.strictEqual(rows.length, 1);
  t.assert.strictEqual(rows[0].email, email);
  t.assert.strictEqual(rows[0].status, 'pending');
  t.assert.strictEqual(rows[0].language, null);
  t.assert.strictEqual(rows[0].decision_token_hash, tokenHash(token));
  t.assert.strictEqual(rows[0].completion_token_hash, null);
  t.assert.strictEqual(rows[0].decided_at, null);
  t.assert.ok(!JSON.stringify(rows).includes(token));
  t.assert.deepStrictEqual((await f.post('request', { email })).body, accepted);
  t.assert.strictEqual(f.mail.length, 1);
  await createUser(f.db, { email: 'existing@example.invalid', name: 'Existing synthetic user', password: oldPassword });
  const existing = await f.post('request', { email: 'EXISTING@EXAMPLE.INVALID' });
  const unknown = await f.post('request', { email: 'unknown@example.invalid' });
  t.assert.strictEqual(existing.status, unknown.status);
  t.assert.deepStrictEqual(existing.body, unknown.body);
  t.assert.strictEqual(f.mail.length, 2);
  t.assert.strictEqual((await f.db.all('SELECT * FROM signup_requests')).length, 2);
  for (const bad of ['', 'invalid', 'a@', 'a@b\r\n.example.invalid', null, 123]) {
    t.assert.strictEqual((await f.post('request', { email: bad })).status, 400);
  }
});

test('approval creates no usable password, emails a one-time set-password link, exposes me flag and consumes the token for GET and POST', async t => {
  const f = await fixture(t, { demoSandbox: false });
  await createSite(f.db, { code: 'SANDBOX', name: 'Synthetic sandbox' }, { demoSandbox: true });
  const urls = await signup(t, f);
  const approved = await f.decide(urls[0]);
  t.assert.strictEqual(approved.status, 200);
  assertDecisionHeaders(t, approved);
  t.assert.match(approved.headers['content-type'], /text\/html/);
  t.assert.strictEqual(approved.headers.location, undefined);
  t.assert.strictEqual(approved.headers['referrer-policy'], 'no-referrer');
  t.assert.match(approved.body, /SiteAssistant.*approved/s);
  t.assert.ok(!approved.body.includes(urls[0].searchParams.get('token')));
  const row = await f.db.get('SELECT * FROM users WHERE email = ?', email);
  t.assert.strictEqual(Boolean(row.password_change_required), true);
  t.assert.strictEqual(Boolean(row.demo_sandbox), false);
  t.assert.deepStrictEqual(await f.db.all('SELECT * FROM site_members'), []);
  const event = await f.db.get("SELECT detail_json FROM auth_events WHERE event = 'signup.approved'");
  t.assert.deepStrictEqual(JSON.parse(event.detail_json), { sites_assigned: 0 });
  t.assert.strictEqual(f.mail[1].subject, 'Welcome to SiteAssistant');
  t.assert.match(f.mail[1].html, /<html lang="en">/);
  // The welcome mail carries a one-time set-password link, never a password.
  t.assert.doesNotMatch(f.mail[1].text, /Temporary password|Password temporanea/i);
  t.assert.doesNotMatch(f.mail[1].html, /Temporary password|Password temporanea/i);
  const [setUrl] = links(f.mail[1]);
  t.assert.strictEqual(setUrl.pathname, '/api/auth/reset');
  t.assert.strictEqual(setUrl.searchParams.has('token'), true);
  t.assert.strictEqual(setUrl.searchParams.get('token').length, 43);
  t.assert.strictEqual(f.mail[1].to, email);
  t.assert.strictEqual(setUrl.searchParams.get('token').length, 43);
  // The stored hash is unusable: no password can sign in until the link is used.
  t.assert.strictEqual((await f.post('login', { email, password: newPassword })).status, 401);
  const resetPage = await f.request(path(setUrl));
  t.assert.strictEqual(resetPage.status, 200);
  const confirmation = await f.confirm(setUrl, newPassword);
  t.assert.strictEqual(confirmation.status, 200);
  const cookie = await f.login(newPassword);
  const me = await f.request('/api/auth/me', { cookie });
  t.assert.strictEqual(me.body.password_change_required, false);
  t.assert.deepStrictEqual(me.body.roles, []);
  // Current main behavior: the sites list answers 200 with an empty array for a
  // user with no memberships (instead of an error).
  t.assert.deepStrictEqual((await f.request('/api/sites', { cookie })).body, []);
  for (const url of urls) {
    const reused = await f.request(path(url));
    t.assert.strictEqual(reused.status, 410);
    t.assert.match(reused.body, /already been used/);
  }
  const repeated = await f.decide(urls[0]);
  t.assert.strictEqual(repeated.status, 410);
  assertDecisionHeaders(t, repeated);
  const rowAfter = await f.db.get('SELECT * FROM signup_requests');
  t.assert.strictEqual(rowAfter.status, 'approved');
  t.assert.ok(rowAfter.decided_at);
  t.assert.strictEqual(f.mail.length, 2);
});

test('demo approval grants sandbox memberships and enforces demo role privileges after password change', async t => {
  const f = await withDemoEnvironment(() => fixture(t));
  const site = await createSite(f.db, { code: 'SANDBOX-1', name: 'Synthetic sandbox' }, { demoSandbox: true });
  const second = await createSite(f.db, { code: 'SANDBOX-2', name: 'Synthetic second sandbox' }, { demoSandbox: true });
  const outside = await createSite(f.db, { code: 'PRIVATE', name: 'Synthetic private site' });
  const privateTask = await createTask(f.db, {
    siteId: outside.id, title: 'Synthetic private task', executor: 'Crew A', verifier: 'Crew B',
  });
  const [url] = await signup(t, f);
  t.assert.strictEqual((await f.decide(url)).status, 200);
  const user = await f.db.get('SELECT * FROM users WHERE email = ?', email);
  t.assert.strictEqual(Boolean(user.demo_sandbox), true);
  t.assert.strictEqual(Boolean(user.password_change_required), true);

  t.assert.strictEqual((await f.decide(url)).status, 410);
  t.assert.strictEqual(f.mail.length, 2);
  const roles = await f.db.all('SELECT site_id, role FROM site_members WHERE user_id = ? ORDER BY site_id', user.id);
  const sandboxIds = [site.id, second.id].sort();
  t.assert.deepStrictEqual(roles.map(row => ({ ...row })), sandboxIds.map(site_id => ({ site_id, role: 'demo_user' })));
  const events = await f.db.all("SELECT user_id, outcome, detail_json FROM auth_events WHERE event = 'signup.approved'");
  t.assert.strictEqual(events.length, 1);
  t.assert.strictEqual(events[0].user_id, user.id);
  t.assert.strictEqual(events[0].outcome, 'success');
  t.assert.deepStrictEqual(JSON.parse(events[0].detail_json), { sites_assigned: 2 });

  const [setUrl] = links(f.mail[1]);
  t.assert.strictEqual((await f.confirm(setUrl, newPassword)).status, 200);
  const cookie = await f.login(newPassword);
  const sites = await f.request('/api/sites', { cookie });
  t.assert.strictEqual(sites.status, 200);
  t.assert.deepStrictEqual(sites.body.map(row => row.id).sort(), sandboxIds);
  t.assert.deepStrictEqual((await f.request('/api/tasks', { cookie })).body, []);
  t.assert.strictEqual((await f.request(`/api/tasks/${privateTask.id}`, { cookie })).status, 403);

  const sitePath = `/api/sites/${site.id}`;
  t.assert.strictEqual((await f.request(sitePath, { cookie, method: 'DELETE' })).status, 404);
  t.assert.strictEqual((await f.request(sitePath, { cookie })).status, 200);
  t.assert.strictEqual((await f.request(`${sitePath}/members`, {
    cookie, method: 'POST', body: { user_id: user.id, role: 'owner' },
  })).status, 403);
  t.assert.strictEqual((await f.request(sitePath, { cookie, method: 'PATCH', body: { jurisdiction: 'UK' } })).status, 403);
});

test('demo approval leaves existing accounts and memberships intact if the email was provisioned while pending', async t => {
  const f = await fixture(t, { demoSandbox: true });
  const site = await createSite(f.db, { code: 'SANDBOX', name: 'Synthetic sandbox' }, { demoSandbox: true });
  const second = await createSite(f.db, { code: 'SANDBOX-2', name: 'Synthetic second sandbox' }, { demoSandbox: true });
  const [url] = await signup(t, f);
  const user = await createUser(f.db, { email, name: 'Synthetic owner', password: oldPassword, siteCode: site.code, role: 'owner' });
  await f.db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'demo_user')", second.id, user.id);
  const before = await f.db.get('SELECT * FROM users WHERE id = ?', user.id);
  const roles = await f.db.all('SELECT * FROM site_members ORDER BY site_id');
  t.assert.strictEqual((await f.decide(url)).status, 410);
  t.assert.deepStrictEqual(await f.db.get('SELECT * FROM users WHERE id = ?', user.id), before);
  t.assert.deepStrictEqual(await f.db.all('SELECT * FROM site_members ORDER BY site_id'), roles);
  t.assert.strictEqual(f.mail.length, 1);
});

test('signup validates the language and uses the saved language for the welcome email', async t => {
  const f = await fixture(t);
  for (const language of ['it-IT', 'de', true, ['it']]) {
    const invalid = await f.post('request', { email, language });
    t.assert.strictEqual(invalid.status, 400);
    t.assert.strictEqual(invalid.body.code, 'VALIDATION_ERROR');
  }
  t.assert.strictEqual((await f.post('request', { email, language: 'it' })).status, 202);
  t.assert.strictEqual((await f.db.get('SELECT language FROM signup_requests')).language, 'it');
  t.assert.strictEqual(f.mail[0].subject, 'SiteAssistant access request');
  t.assert.strictEqual((await f.decide(links(f.mail[0])[0])).status, 200);
  t.assert.strictEqual(f.mail[1].subject, 'Benvenuto in SiteAssistant');
  t.assert.match(f.mail[1].html, /<html lang="it">/);
  t.assert.doesNotMatch(f.mail[1].text, /Temporary password|Password temporanea/i);
  const [setUrl] = links(f.mail[1]);
  t.assert.strictEqual(setUrl.pathname, '/api/auth/reset');
  t.assert.strictEqual(setUrl.searchParams.get('lang'), 'it');
});

test('reject consumes the link without creating a user or sending another email', async t => {
  const f = await fixture(t), urls = await signup(t, f);
  t.assert.strictEqual((await f.decide(urls[0], 'reject')).status, 200);
  t.assert.deepStrictEqual(await f.db.all('SELECT * FROM users'), []);
  t.assert.strictEqual((await f.db.get('SELECT status FROM signup_requests')).status, 'rejected');
  for (const url of urls) t.assert.strictEqual((await f.request(path(url))).status, 410);
  t.assert.strictEqual(f.mail.length, 1);
});

function assertDecisionHeaders(t, result) {
  t.assert.strictEqual(result.headers['referrer-policy'], 'no-referrer');
  t.assert.strictEqual(result.headers['cache-control'], 'no-store');
  t.assert.strictEqual(result.headers['content-security-policy'], "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
}

test('scanner prefetch: three GETs including decision=approve leave all rows and mail unchanged', async t => {
  const f = await fixture(t), [url] = await signup(t, f);
  const before = await f.db.all('SELECT * FROM signup_requests');
  const changes = !isPg ? await f.db.get('SELECT total_changes() AS count') : null;
  for (let i = 0; i < 3; i++) {
    if (i) url.searchParams.set('decision', 'approve');
    const result = await f.request(path(url));
    t.assert.strictEqual(result.status, 200);
    assertDecisionHeaders(t, result);
    t.assert.match(result.headers['content-type'], /text\/html/);
    t.assert.match(result.body, /<form method="post" action="\/api\/auth\/request\/decide">/);
    t.assert.ok(result.body.includes(`<input type="hidden" name="token" value="${url.searchParams.get('token')}">`));
    t.assert.match(result.body, /<button type="submit" name="decision" value="approve"[^>]*>Approva<\/button>/);
    t.assert.match(result.body, /<button type="submit" name="decision" value="reject"[^>]*>Rifiuta<\/button>/);
    t.assert.ok(result.body.includes(email));
    t.assert.ok(result.body.includes(new Date(before[0].requested_at).toISOString()));
    t.assert.match(result.body, /UTC/);
    t.assert.doesNotMatch(result.body, /<script|<link|<img/);
    t.assert.deepStrictEqual(await f.db.all('SELECT * FROM signup_requests'), before);
    t.assert.strictEqual((await f.db.get('SELECT status FROM signup_requests')).status, 'pending');
    t.assert.deepStrictEqual(await f.db.all('SELECT * FROM users'), []);
    t.assert.strictEqual(f.mail.length, 1);
    if (changes) t.assert.deepStrictEqual(await f.db.get('SELECT total_changes() AS count'), changes);
  }
});

test('missing, malformed, unknown, expired and used tokens return the identical HTML 410 on GET and POST', async t => {
  const f = await fixture(t), [url] = await signup(t, f);
  const token = url.searchParams.get('token');
  const gone = await f.request('/api/auth/request/decide');
  t.assert.strictEqual(gone.status, 410);
  async function assertGone(value) {
    for (const method of ['GET', 'POST']) {
      const params = new URLSearchParams(value === null ? {} : { token: value });
      const result = method === 'GET' ? await f.request(`/api/auth/request/decide?${params}`) :
        await f.request('/api/auth/request/decide', { method, rawBody: `${params}&decision=approve`, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
      t.assert.strictEqual(result.status, 410);
      t.assert.strictEqual(result.body, gone.body);
      t.assert.match(result.headers['content-type'], /text\/html/);
      assertDecisionHeaders(t, result);
    }
  }
  for (const value of [null, '', 'A'.repeat(43), '<script>']) await assertGone(value);
  await f.db.run('UPDATE signup_requests SET requested_at = ?', new Date(Date.now() - DECISION_TTL).toISOString());
  await assertGone(token);
  await f.db.run('UPDATE signup_requests SET requested_at = ?', new Date().toISOString());
  t.assert.strictEqual((await f.decide(url, 'reject')).status, 200);
  await assertGone(token);
  t.assert.deepStrictEqual(await f.db.all('SELECT * FROM users'), []);
  t.assert.strictEqual(f.mail.length, 1);
});

test('POST validates decisions, form Content-Type and the 4096-byte limit without side effects', async t => {
  const f = await fixture(t), [url] = await signup(t, f);
  const before = await f.db.all('SELECT * FROM signup_requests');
  const token = url.searchParams.get('token');
  for (const decision of ['delete', '', 'APPROVE']) {
    const result = await f.decide(url, decision);
    t.assert.strictEqual(result.status, 400);
    assertDecisionHeaders(t, result);
  }
  const body = new URLSearchParams({ token, decision: 'approve' }).toString();
  for (const contentType of [undefined, 'application/json', 'text/plain', 'multipart/form-data']) {
    const result = await f.request('/api/auth/request/decide', { method: 'POST', rawBody: body,
      headers: contentType ? { 'content-type': contentType } : {} });
    t.assert.strictEqual(result.status, 400);
    t.assert.strictEqual(result.body.code, 'INVALID_FORM');
    t.assert.match(result.headers['content-type'], /application\/json/);
    assertDecisionHeaders(t, result);
  }
  // Check bytes (not character count), including input split across chunks.
  for (const rawBody of [body.padEnd(4097, 'x'), body + '&pad=' + 'é'.repeat(2048), [Buffer.from(body), Buffer.alloc(4096, 120)]]) {
    const result = await f.request('/api/auth/request/decide', { method: 'POST', rawBody,
      headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    t.assert.strictEqual(result.status, 400);
    t.assert.strictEqual(result.body.code, 'INVALID_FORM');
    assertDecisionHeaders(t, result);
  }
  t.assert.deepStrictEqual(await f.db.all('SELECT * FROM signup_requests'), before);
  t.assert.deepStrictEqual(await f.db.all('SELECT * FROM users'), []);
  t.assert.strictEqual(f.mail.length, 1);
  const boundary = await f.request('/api/auth/request/decide', { method: 'POST',
    rawBody: (new URLSearchParams({ token, decision: 'reject' }).toString() + '&pad=').padEnd(4096, 'x'),
    headers: { 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8' } });
  t.assert.strictEqual(boundary.status, 200);
  assertDecisionHeaders(t, boundary);
});

test('concurrent requests deduplicate and only one competing decision succeeds', async t => {
  const f = await fixture(t);
  const results = await Promise.all(Array.from({ length: 4 }, () => f.post('request', { email })));
  for (const result of results) t.assert.strictEqual(result.status, 202);
  t.assert.strictEqual(f.mail.length, 1);
  const [url] = links(f.mail[0]);
  const decisions = await Promise.all([f.decide(url, 'approve'), f.decide(url, 'reject')]);
  t.assert.deepStrictEqual(decisions.map(result => result.status).sort(), [200, 410]);
  t.assert.strictEqual((await f.db.all('SELECT * FROM signup_requests')).length, 1);
});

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
  const token = url.searchParams.get('token');
  t.assert.strictEqual(url.pathname, '/api/auth/reset');
  t.assert.strictEqual((await f.db.get('SELECT token_hash FROM password_resets')).token_hash, tokenHash(token));
  t.assert.deepStrictEqual(await f.db.get('SELECT password_hash FROM users'), before);
  const page = await f.request(path(url));
  t.assert.strictEqual(page.status, 200);
  assertDecisionHeaders(t, page);
  t.assert.match(page.body, /lang="it".*Reimposta la password/s);
  t.assert.strictEqual((await f.confirm(url, 'short')).status, 400);
  t.assert.strictEqual((await f.confirm(url, newPassword, oldPassword)).status, 400);
  for (const cookie of cookies) t.assert.strictEqual((await f.request('/api/auth/me', { cookie })).status, 200);
  const results = await Promise.all([f.confirm(url), f.confirm(url)]);
  t.assert.deepStrictEqual(results.map(result => result.status).sort(), [200, 410]);
  t.assert.strictEqual((await f.request(path(url))).status, 410);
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

test('request and forgot use independent account and IP limits; password uses user ID', async t => {
  const f = await fixture(t); await f.user(); const cookie = await f.login();
  for (const endpoint of ['request', 'forgot']) {
    for (let i = 0; i < 10; i++) t.assert.strictEqual((await f.post(endpoint, { email: 'absent@example.invalid' })).status, 202);
    const result = await f.post(endpoint, { email: ' ABSENT@EXAMPLE.INVALID ' });
    t.assert.strictEqual(result.status, 429); t.assert.strictEqual(result.body.code, 'RATE_LIMITED');
    t.assert.ok(Number(result.headers['retry-after']) > 0);
  }
  for (let i = 0; i < 10; i++) t.assert.strictEqual((await f.post('password', { current_password: 'Wrong', new_password: newPassword }, cookie)).status, 401);
  const second = await f.login();
  t.assert.strictEqual((await f.post('password', { current_password: oldPassword, new_password: newPassword }, second)).status, 429);
  t.assert.strictEqual((await f.request('/api/auth/password', { method: 'POST', cookie, ip: '127.0.0.2', body: { current_password: oldPassword, new_password: newPassword } })).status, 429);
});

test('missing OWNER_EMAIL returns 503 without creating rows or sending mail', async t => {
  const previous = process.env.OWNER_EMAIL;
  delete process.env.OWNER_EMAIL;
  t.after(() => {
    if (previous === undefined) delete process.env.OWNER_EMAIL;
    else process.env.OWNER_EMAIL = previous;
  });
  for (const value of [undefined, '', '   ']) {
    const f = await fixture(t, { ownerEmail: value });
    const result = await f.post('request', { email });
    t.assert.strictEqual(result.status, 503);
    t.assert.strictEqual(result.body.code, 'MAIL_NOT_CONFIGURED');
    t.assert.deepStrictEqual(await f.db.all('SELECT * FROM signup_requests'), []);
    t.assert.deepStrictEqual(await f.db.all('SELECT * FROM users'), []);
    t.assert.deepStrictEqual(await f.db.all('SELECT * FROM sessions'), []);
    t.assert.strictEqual(f.mail.length, 0);
  }
});

test('missing SMTP configuration returns uniform 503 and persists nothing', async t => {
  const f = await fixture(t, { mailer: createSmtpMailer({ env: {} }) });
  await f.user(); const cookie = await f.login();
  const before = await f.db.get('SELECT * FROM users');
  for (const endpoint of ['request', 'forgot']) {
    for (const address of [email, 'absent@example.invalid']) {
      const result = await f.post(endpoint, { email: address });
      t.assert.strictEqual(result.status, 503); t.assert.strictEqual(result.body.code, 'MAIL_NOT_CONFIGURED');
    }
  }
  t.assert.deepStrictEqual(await f.db.all('SELECT * FROM signup_requests'), []);
  t.assert.deepStrictEqual(await f.db.get('SELECT * FROM users'), before);
  t.assert.strictEqual((await f.request('/api/auth/me', { cookie })).status, 200);
});

test('mail failure rolls back request, approval and password reset, permitting a retry', async t => {
  let fail = false;
  const mail = [];
  const f = await fixture(t, {
    demoSandbox: true, mailer: async message => { if (fail) throw new MailNotConfiguredError(); mail.push(message); },
  });
  await createSite(f.db, { code: 'SANDBOX', name: 'Synthetic sandbox' }, { demoSandbox: true });
  fail = true;
  t.assert.strictEqual((await f.post('request', { email })).status, 503);
  t.assert.deepStrictEqual(await f.db.all('SELECT * FROM signup_requests'), []);
  fail = false; await f.post('request', { email }); const [url] = links(mail[0]);
  fail = true;
  t.assert.strictEqual((await f.decide(url)).status, 503);
  t.assert.strictEqual((await f.db.get('SELECT status FROM signup_requests')).status, 'pending');
  t.assert.deepStrictEqual(await f.db.all('SELECT * FROM users'), []);
  t.assert.deepStrictEqual(await f.db.all('SELECT * FROM site_members'), []);
  t.assert.deepStrictEqual(await f.db.all("SELECT * FROM auth_events WHERE event = 'signup.approved'"), []);
  fail = false; t.assert.strictEqual((await f.decide(url)).status, 200);
  t.assert.strictEqual((await f.db.all('SELECT * FROM site_members')).length, 1);
  const [setUrl] = links(mail[1]);
  t.assert.strictEqual((await f.confirm(setUrl, newPassword)).status, 200);
  const cookie = await f.login(newPassword);
  const before = await f.db.get('SELECT * FROM users');
  const authEventsBefore = await f.db.all("SELECT * FROM auth_events WHERE event LIKE 'password_reset.%'");
  fail = true; t.assert.strictEqual((await f.post('forgot', { email })).status, 503);
  t.assert.deepStrictEqual(await f.db.all('SELECT * FROM password_resets'), []);
  // No new password_reset.* events may be recorded by the failed attempt; the
  // one-time link consumed above already recorded its own completion.
  t.assert.deepStrictEqual(await f.db.all("SELECT * FROM auth_events WHERE event LIKE 'password_reset.%'"), authEventsBefore);
  t.assert.deepStrictEqual(await f.db.get('SELECT * FROM users'), before);
  t.assert.strictEqual((await f.request('/api/auth/me', { cookie })).status, 200);
});


test('access requests, signup decisions and password resets fail closed when PUBLIC_URL is missing', async t => {
  const f = await fixture(t, { publicUrl: '' });
  const missing = await f.post('request', { email });
  t.assert.strictEqual(missing.status, 503);
  t.assert.strictEqual(missing.body.code, 'PUBLIC_URL_MISSING');
  t.assert.match(missing.body.error, /PUBLIC_URL/);
  t.assert.strictEqual(f.mail.length, 0);
  t.assert.deepStrictEqual(await f.db.all('SELECT * FROM signup_requests'), []);

  // A pending request created while PUBLIC_URL was configured still cannot be
  // decided while it is missing: no user, no mail and the row stays pending.
  const configured = requestListener(createServer(f.db, {
    mailer: async message => { f.mail.push(message); }, ownerEmail, publicUrl: 'https://app.example.invalid',
    privacyConfig: publishablePrivacyConfig,
  }));
  t.assert.strictEqual((await configured('/api/auth/request', { method: 'POST', body: { email } })).status, 202);
  const [review] = links(f.mail.at(-1));
  const sent = f.mail.length;
  const decision = await f.request('/api/auth/request/decide', {
    method: 'POST',
    rawBody: new URLSearchParams({ token: review.searchParams.get('token'), decision: 'approve' }).toString(),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  });
  t.assert.strictEqual(decision.status, 503);
  t.assert.strictEqual(f.mail.length, sent);
  t.assert.strictEqual((await f.db.get('SELECT status FROM signup_requests')).status, 'pending');
  t.assert.deepStrictEqual(await f.db.all('SELECT * FROM users'), []);

  await f.user();
  const forgot = await f.post('forgot', { email });
  t.assert.strictEqual(forgot.status, 503);
  t.assert.strictEqual(forgot.body.code, 'PUBLIC_URL_MISSING');
  t.assert.strictEqual(f.mail.length, sent);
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
