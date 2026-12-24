import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { createServer } from '../server/http.mjs';
import { createInvitation } from '../server/invitations.mjs';
import { changePermission, INVITATION_PERMISSION } from '../server/admin.mjs';
import { createUser } from '../server/create-user.mjs';
import { tokenHash } from '../server/auth.mjs';
import { openTestDb } from './helpers/db.mjs';
import { requestListener } from './helpers/auth.mjs';
import { NOTICE_URL, approvedPrivacyConfig, privacyConfigIn, useNoticeUrl } from './helpers/privacy.mjs';
import { approvedRequest } from './helpers/invitation-ledger.mjs';

const publicUrl = 'https://invite.example.invalid';
const ownerEmail = 'owner@example.invalid';
const email = 'applicant@example.invalid';
const inviteeEmail = 'invitee@example.invalid';
const adminEmail = 'administrator@example.invalid';
const adminPassword = 'Synthetic-admin-password!';
const chosenPassword = 'Synthetic-chosen-password!';
const closedInvitationsMessage = 'Creating invitations is disabled by this installation\'s INVITATIONS_OPEN switch. Set INVITATIONS_OPEN=1 to allow new invitations.';

const privacyConfig = state => privacyConfigIn(state);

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

// ACCESS_REQUESTS_OPEN is absent by default: the closure is enforced in code.
// New onboarding also needs an approved notice published over HTTPS, so the default
// fixture carries one unless a test asks otherwise.
async function fixture(t, { state = 'approved', mailer, noticeUrl = NOTICE_URL } = {}) {
  const opened = await openTestDb();
  t.after(opened.close);
  const db = opened.db;
  useEnv(t, { ACCESS_REQUESTS_OPEN: undefined });
  useNoticeUrl(t, noticeUrl);
  const mail = [];
  const capturedMailer = mailer ?? (async message => { mail.push(message); });
  const request = requestListener(createServer(db, {
    mailer: capturedMailer, ownerEmail, publicUrl, privacyConfig: privacyConfig(state),
  }));
  return { db, mail, request };
}

// Existing pending legacy rows are kept untouched. Seed one directly in the
// database, without going through the now-closed public endpoint.
async function seedPendingRequest(t, { token = 'A'.repeat(43), address = email, requestedAt = new Date().toISOString() } = {}) {
  const f = await fixture(t, { state: 'approved' });
  await f.db.run(`INSERT INTO signup_requests (id, email, decision_token_hash, status, requested_at, language)
    VALUES (?, ?, ?, 'pending', ?, NULL)`, randomUUID(), address, tokenHash(token), requestedAt);
  return { ...f, token };
}

async function invitationFixture(t, { noticeUrl = NOTICE_URL, state = 'approved', config = privacyConfig(state) } = {}) {
  const opened = await openTestDb();
  t.after(opened.close);
  const db = opened.db;
  useEnv(t, { ACCESS_REQUESTS_OPEN: undefined, INVITATIONS_OPEN: '1' });
  useNoticeUrl(t, noticeUrl);
  const mail = [];
  const request = requestListener(createServer(db, {
    mailer: async message => { mail.push(message); }, publicUrl, privacyConfig: config,
  }));
  const admin = await createUser(db, { email: adminEmail, name: 'Synthetic administrator', password: adminPassword });
  await changePermission(db, 'grant', INVITATION_PERMISSION, adminEmail);
  const cookie = (await request('/api/auth/login', { method: 'POST', body: { email: adminEmail, password: adminPassword } }))
    .headers['set-cookie'].split(';')[0];
  return { db, admin, mail, request, cookie };
}

async function createToken(t, f, address = inviteeEmail) {
  await createInvitation(f.db, address, f.admin.id, {
    mailer: async message => { f.mail.push(message); }, publicUrl, locale: 'en',
  });
  const url = /https:\/\/[^\s]+/.exec(f.mail.at(-1).text)[0];
  return new URLSearchParams(new URL(url).hash.slice(1)).get('token');
}
const activation = (f, token, body = {}) => f.request('/api/auth/activate', {
  method: 'POST', body: { token, password: chosenPassword, ...body },
});

test('T1 notice approved + closed in code: request refused under any flag, no row, no mail, no form', async t => {
  const f = await fixture(t, { state: 'approved' });
  for (const value of [undefined, '0', '1', 'true', 'TRUE', ' true ']) {
    useEnv(t, { ACCESS_REQUESTS_OPEN: value });
    const response = await f.request('/api/auth/request', { method: 'POST', body: { email } });
    assert.equal(response.status, 403, String(value));
    assert.equal(response.body.code, 'ACCESS_REQUESTS_CLOSED', String(value));
    assert.ok(!response.body.error.includes(email), String(value));
    assert.deepEqual(await f.db.all('SELECT * FROM signup_requests'), [], String(value));
    assert.equal(f.mail.length, 0, String(value));
  }
});

test('T1b the closure does not depend on the notice state or hostile flag', async t => {
  for (const state of ['pending-legal-review', 'example']) {
    const f = await fixture(t, { state });
    for (const value of [undefined, '1', 'true']) {
      useEnv(t, { ACCESS_REQUESTS_OPEN: value });
      const response = await f.request('/api/auth/request', { method: 'POST', body: { email } });
      assert.equal(response.status, 403, `${state}/${value}`);
      assert.equal(response.body.code, 'ACCESS_REQUESTS_CLOSED', `${state}/${value}`);
      assert.deepEqual(await f.db.all('SELECT * FROM signup_requests'), [], `${state}/${value}`);
      assert.equal(f.mail.length, 0, `${state}/${value}`);
    }
  }
});

test('T2 notice pending + flag closed: notice pages 200 with review banner; no public form', async t => {
  const f = await fixture(t, { state: 'pending-legal-review' });
  for (const [path, it] of [['/privacy?lang=it', true], ['/privacy?lang=en', false], ['/cookie-policy?lang=it', true], ['/cookie-policy?lang=en', false]]) {
    const response = await f.request(path);
    assert.equal(response.status, 200, path);
    assert.match(response.body, it ? /in attesa di revisione legale/ : /pending legal review/, path);
  }
  const blocked = await f.request('/api/auth/request/decide');
  assert.equal(blocked.status, 403);
  assert.match(blocked.body, /ACCESS_REQUESTS_CLOSED/);
  assert.equal(blocked.headers['cache-control'], 'no-store');
});

test('T3 notice unavailable + flag closed: pages 503; invitation and activation are blocked', async t => {
  const f = await invitationFixture(t, { state: 'example', noticeUrl: null });
  const privacy = await f.request('/privacy');
  const cookie = await f.request('/cookie-policy');
  assert.equal(privacy.status, 503);
  assert.equal(cookie.status, 503);
  const token = await createToken(t, f);
  const mailed = f.mail.length;
  const page = await f.request(`/attiva?token=${token}`);
  assert.equal(page.status, 503);
  assert.match(page.body, /data-code="PRIVACY_NOTICE_UNAVAILABLE"/);
  assert.match(page.body, /until the privacy notice is approved/);
  assert.doesNotMatch(page.body, /<form/);
  const json = await activation(f, token);
  assert.equal(json.status, 503);
  assert.equal(json.body.code, 'PRIVACY_NOTICE_UNAVAILABLE');
  const form = await f.request('/api/auth/activate', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin' },
    rawBody: new URLSearchParams({ token, password: chosenPassword, confirmation: chosenPassword }).toString(),
  });
  assert.equal(form.status, 503);
  assert.match(form.body, /data-code="PRIVACY_NOTICE_UNAVAILABLE"/);
  assert.doesNotMatch(form.body, /<form/);
  assert.deepEqual(await f.db.all('SELECT id FROM users WHERE lower(email) = ?', inviteeEmail), []);
  assert.deepEqual(await f.db.all('SELECT id FROM sessions WHERE user_id IN (SELECT id FROM users WHERE lower(email) = ?)', inviteeEmail), []);
  const [row] = await f.db.all('SELECT used_at, revoked_at FROM invitations');
  assert.deepEqual({ ...row }, { used_at: null, revoked_at: null });
  assert.equal(f.mail.length, mailed);
});

test('T4 approved notice + HTTPS URL: activation works and acknowledgement is recorded, never a password in the mail', async t => {
  const f = await invitationFixture(t, { noticeUrl: 'https://invite.example.invalid/privacy', state: 'approved' });
  const token = await createToken(t, f);
  const mail = f.mail.at(-1);
  assert.doesNotMatch(mail.text, /Temporary password|Password temporanea/i);
  assert.doesNotMatch(mail.html, /Temporary password|Password temporanea/i);
  assert.match(mail.text, /\/attiva#token=/);
  assert.doesNotMatch(mail.text, /\/attiva\?token=/);
  const events = () => f.db.all("SELECT * FROM auth_events WHERE event = 'privacy_notice_acknowledged'");
  const page = await f.request(`/attiva?token=${token}`);
  assert.equal(page.status, 200);
  assert.match(page.body, /<form/);
  const activated = await activation(f, token, {
    noticeAcknowledged: true, noticeVersion: approvedPrivacyConfig().notice.version,
  });
  assert.equal(activated.status, 200);
  const recorded = await events();
  assert.equal(recorded.length, 1);
  const detail = JSON.parse(recorded[0].detail_json);
  assert.equal(detail.notice_url, 'https://invite.example.invalid/privacy');
  // The version recorded is the one the activation page displayed and the
  // recipient sent back: the approved notice version, bound to the form.
  assert.equal(detail.notice_version, approvedPrivacyConfig().notice.version);
  assert.equal(detail.notice_version, '1.0-synthetic');
  assert.equal(detail.source, 'activation');
});

test('T4e the form carries the displayed notice version, a stale or missing acknowledgement is refused and consumes no invitation', async t => {
  const f = await invitationFixture(t, { noticeUrl: NOTICE_URL, state: 'approved' });
  const token = await createToken(t, f);
  const version = approvedPrivacyConfig().notice.version;
  const users = () => f.db.all('SELECT id FROM users WHERE lower(email) = ?', inviteeEmail);
  const sessions = () => f.db.all('SELECT id FROM sessions WHERE user_id IN (SELECT id FROM users WHERE lower(email) = ?)', inviteeEmail);
  const acknowledgements = () => f.db.all("SELECT id FROM auth_events WHERE event = 'privacy_notice_acknowledged'");
  const page = await f.request(`/attiva?token=${token}`);
  assert.equal(page.status, 200);
  assert.match(page.body, new RegExp(`<input type="hidden" name="notice_version" value="${version}">`));

  // The page was opened under another version: the acknowledgement no longer
  // describes the current text, so it is refused before the token is consumed.
  const stale = await activation(f, token, { noticeAcknowledged: true, noticeVersion: '0.9-superseded' });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.code, 'PRIVACY_NOTICE_CHANGED');
  assert.deepEqual(await users(), []);
  assert.deepEqual(await sessions(), []);
  assert.equal((await f.db.get('SELECT used_at FROM invitations')).used_at, null);
  assert.deepEqual(await acknowledgements(), []);

  // A JSON client that omits the version has nothing to bind either.
  const missing = await activation(f, token, { noticeAcknowledged: true });
  assert.equal(missing.status, 409);
  assert.equal(missing.body.code, 'PRIVACY_NOTICE_CHANGED');
  assert.deepEqual(await users(), []);
  assert.equal((await f.db.get('SELECT used_at FROM invitations')).used_at, null);
  assert.deepEqual(await acknowledgements(), []);

  // Acknowledging is optional: without it no version is required and no
  // acknowledgement event is written.
  const skipped = await activation(f, token);
  assert.equal(skipped.status, 200);
  assert.deepEqual(await acknowledgements(), []);
  assert.equal((await users()).length, 1);
});

test('T4b approved notice without a usable HTTPS URL blocks every activation path and keeps the token unused', async t => {
  for (const noticeUrl of [null, 'http://invite.example.invalid/privacy', 'not a url']) {
    const f = await invitationFixture(t, { noticeUrl, state: 'approved' });
    const token = await createToken(t, f);
    const mailed = f.mail.length;
    const page = await f.request(`/attiva?token=${token}`);
    assert.equal(page.status, 503, String(noticeUrl));
    assert.match(page.body, /data-code="PRIVACY_NOTICE_UNAVAILABLE"/, String(noticeUrl));
    assert.doesNotMatch(page.body, /<form/, String(noticeUrl));
    const json = await activation(f, token, { noticeAcknowledged: true });
    assert.equal(json.status, 503, String(noticeUrl));
    assert.equal(json.body.code, 'PRIVACY_NOTICE_UNAVAILABLE', String(noticeUrl));
    assert.deepEqual(await f.db.all('SELECT id FROM users WHERE lower(email) = ?', inviteeEmail), [], String(noticeUrl));
    assert.deepEqual(await f.db.all('SELECT id FROM sessions WHERE user_id IN (SELECT id FROM users WHERE lower(email) = ?)', inviteeEmail), [], String(noticeUrl));
    assert.equal((await f.db.get('SELECT used_at FROM invitations')).used_at, null, String(noticeUrl));
    assert.deepEqual(await f.db.all("SELECT id FROM auth_events WHERE event = 'privacy_notice_acknowledged'"), [], String(noticeUrl));
    assert.equal(f.mail.length, mailed, String(noticeUrl));
  }
});

test('T4c invitation creation requires an approved notice published over HTTPS', async t => {
  const blocked = [
    ['example', 'example', NOTICE_URL],
    ['pending-legal-review', 'pending-legal-review', NOTICE_URL],
    ['approved without PRIVACY_NOTICE_URL', 'approved', null],
    ['approved with a non-HTTPS URL', 'approved', 'http://invite.example.invalid/privacy'],
  ];
  for (const [label, state, noticeUrl] of blocked) {
    const f = await invitationFixture(t, { state, noticeUrl });
    const response = await f.request('/api/admin/invitations', { method: 'POST', body: { email: inviteeEmail }, cookie: f.cookie });
    assert.equal(response.status, 503, label);
    assert.equal(response.body.code, 'PRIVACY_NOTICE_UNAVAILABLE', label);
    assert.deepEqual(await f.db.all('SELECT id FROM invitations'), [], label);
    assert.equal(f.mail.length, 0, label);
  }
  const f = await invitationFixture(t, { state: 'approved', noticeUrl: NOTICE_URL });
  // The notice gate runs before the ledger gate, so the blocked cases above need
  // no request; the emission that must reach createInvitation does.
  const response = await f.request('/api/admin/invitations', {
    method: 'POST', body: { email: inviteeEmail, request_id: await approvedRequest(f.db, inviteeEmail) }, cookie: f.cookie,
  });
  assert.equal(response.status, 201);
  assert.equal((await f.db.all('SELECT id FROM invitations')).length, 1);
  assert.equal(f.mail.length, 1);
});

test('T4d access requests stay closed regardless of notice state, HTTPS URL or hostile flag', async t => {
  const states = [
    ['pending-legal-review', 'pending-legal-review', NOTICE_URL],
    ['approved without PRIVACY_NOTICE_URL', 'approved', null],
    ['approved with a non-HTTPS URL', 'approved', 'http://invite.example.invalid/privacy'],
    ['approved with HTTPS URL', 'approved', NOTICE_URL],
  ];
  for (const [label, state, noticeUrl] of states) {
    const f = await invitationFixture(t, { state, noticeUrl });
    for (const value of ['1', 'true']) {
      useEnv(t, { ACCESS_REQUESTS_OPEN: value });
      const response = await f.request('/api/auth/request', { method: 'POST', body: { email } });
      assert.equal(response.status, 403, `${label}/${value}`);
      assert.equal(response.body.code, 'ACCESS_REQUESTS_CLOSED', `${label}/${value}`);
      assert.deepEqual(await f.db.all('SELECT id FROM signup_requests'), [], `${label}/${value}`);
      assert.equal(f.mail.length, 0, `${label}/${value}`);
    }
  }
});

test('T5 expired, revoked and used invitations are rejected', async t => {
  const f = await invitationFixture(t, { state: 'approved' });
  const expired = await createToken(t, f, 'expired@example.invalid');
  await f.db.run("UPDATE invitations SET expires_at = '2000-01-01T00:00:00.000Z' WHERE token_hash = (SELECT token_hash FROM invitations WHERE lower(email) = ?)", 'expired@example.invalid');
  assert.equal((await activation(f, expired)).status, 410);

  const revoked = await createToken(t, f, 'revoked@example.invalid');
  const revokedRow = await f.db.get('SELECT id FROM invitations WHERE lower(email) = ?', 'revoked@example.invalid');
  const cookie = (await f.request('/api/auth/login', { method: 'POST', body: { email: adminEmail, password: adminPassword } })).headers['set-cookie'].split(';')[0];
  assert.equal((await f.request(`/api/admin/invitations/${revokedRow.id}/revoke`, { method: 'POST', cookie })).status, 200);
  assert.equal((await activation(f, revoked)).status, 410);

  const used = await createToken(t, f, 'used@example.invalid');
  assert.equal((await activation(f, used)).status, 200);
  assert.equal((await activation(f, used)).status, 410);
});

test('T6 password reset for an existing account mails a one-time link valid for 30 minutes', async t => {
  const f = await fixture(t, { state: 'approved' });
  await createUser(f.db, { email, name: 'Synthetic applicant', password: chosenPassword });
  const before = Date.now();
  const response = await f.request('/api/auth/forgot', { method: 'POST', body: { email } });
  assert.equal(response.status, 202);
  assert.deepEqual(response.body, { status: 'accepted' });
  assert.equal(f.mail.length, 1);
  assert.equal(f.mail[0].to, email);
  const url = /https:\/\/[^\s]+/.exec(f.mail[0].text)[0];
  assert.equal(new URL(url).pathname, '/api/auth/reset');
  const row = await f.db.get('SELECT expires_at FROM password_resets');
  const ttl = Date.parse(row.expires_at) - before;
  assert.ok(ttl > 25 * 60 * 1000 && ttl <= 30 * 60 * 1000 + 1000, `expires in 30 minutes (got ${ttl} ms)`);
});

test('T7 POST /api/admin/invitations with INVITATIONS_OPEN=0 answers 403 INVITATIONS_CLOSED', async t => {
  useEnv(t, { INVITATIONS_OPEN: '0' });
  useNoticeUrl(t, NOTICE_URL);
  const opened = await openTestDb();
  t.after(opened.close);
  const db = opened.db;
  useEnv(t, { ACCESS_REQUESTS_OPEN: undefined });
  const admin = await createUser(db, { email: adminEmail, name: 'Synthetic administrator', password: adminPassword });
  await changePermission(db, 'grant', INVITATION_PERMISSION, adminEmail);
  const request = requestListener(createServer(db, {
    mailer: async () => { throw new Error('must not send'); }, publicUrl, privacyConfig: privacyConfig('approved'),
  }));
  const cookie = (await request('/api/auth/login', { method: 'POST', body: { email: adminEmail, password: adminPassword } }))
    .headers['set-cookie'].split(';')[0];
  // The ledger gate runs before createInvitation, so the closed-switch answer
  // is only reached with an approved request for the subject email.
  const response = await request('/api/admin/invitations', {
    method: 'POST', body: { email: inviteeEmail, request_id: await approvedRequest(db, inviteeEmail) }, cookie,
  });
  assert.equal(response.status, 403);
  assert.equal(response.body.code, 'INVITATIONS_CLOSED');
  assert.equal(response.body.error, closedInvitationsMessage);
  assert.doesNotMatch(response.body.error, /legal basis|suspended/i);
});

test('T8 footer legal links exist on login and in settings, IT/EN, and are never auto-hidden', async t => {
  const root = new URL('../', import.meta.url).pathname;
  const html = readFileSync(join(root, 'app/index.html'), 'utf8');
  const source = readFileSync(join(root, 'app/app.mjs'), 'utf8');
  const i18n = readFileSync(join(root, 'app/i18n.mjs'), 'utf8');
  for (const id of ['privacy-link', 'cookie-link', 'conditions-link', 'contact-link']) {
    assert.match(html, new RegExp(`id="${id}"`), id);
    assert.match(source, new RegExp(`#${id}`), id);
  }
  assert.match(html, /\/condizioni\?lang=en/);
  for (const fragment of ['/privacy?lang=', '/cookie-policy?lang=', '/condizioni?lang=']) {
    assert.ok(source.includes(fragment), fragment);
  }
  // The settings modal offers the same links.
  assert.match(source, /settings-legal-heading/);
  assert.match(source, /legalLinksHtml\(\)/);
  // No auto-hiding hook survives.
  assert.ok(!source.includes('applyNoticeLinks'));
  for (const key of ['conditions', 'controllerContact', 'legalSection', 'inviteOnlyNotice', 'accessRequestsClosed']) {
    assert.ok(i18n.includes(`${key}:`), key);
  }
  for (const page of [html, source, i18n]) {
    assert.ok(!/richiedi accesso/i.test(page));
    assert.ok(!/request access/i.test(page));
  }
});

test('T9 public texts contain no public-request path', async t => {
  const root = new URL('../', import.meta.url).pathname;
  const extensions = new Set(['.mjs', '.cjs', '.html', '.css', '.md', '.mdx', '.json', '.yml', '.yaml']);
  const roots = ['app', 'docs-site/src', 'docs', 'reviews', 'scripts'];
  const forbidden = /request access|richiedi accesso/i;
  const offenders = [];
  const walk = directory => {
    for (const entry of readdirSync(directory)) {
      if (entry === 'node_modules' || entry.startsWith('.')) continue;
      const path = join(directory, entry);
      const stat = statSync(path);
      if (stat.isDirectory()) walk(path);
      else if (extensions.has(extname(entry))) {
        if (forbidden.test(readFileSync(path, 'utf8'))) offenders.push(path);
      }
    }
  };
  for (const dir of roots) walk(join(root, dir));
  for (const file of ['README.md', 'PLAN.md', 'AGENTS.md']) {
    try { if (forbidden.test(readFileSync(join(root, file), 'utf8'))) offenders.push(file); } catch { /* optional file */ }
  }
  assert.deepEqual(offenders, []);
});

test('T10 regression: sign-in, session cookie, /api/auth/me, logout and revocation behave as before', async t => {
  const f = await fixture(t, { state: 'approved' });
  await createUser(f.db, { email, name: 'Synthetic applicant', password: chosenPassword });
  const login = await f.request('/api/auth/login', { method: 'POST', body: { email, password: chosenPassword } });
  assert.equal(login.status, 200);
  const cookie = login.headers['set-cookie'].split(';')[0];
  assert.match(login.headers['set-cookie'], /HttpOnly/);
  assert.match(login.headers['set-cookie'], /SameSite=Lax/i);
  assert.equal((await f.request('/api/auth/me', { cookie })).status, 200);
  assert.equal((await f.request('/api/auth/logout', { method: 'POST', body: {}, cookie })).status, 200);
  assert.equal((await f.request('/api/auth/me', { cookie })).status, 401);
});

test('T11 pending legacy request + hostile flag: GET/POST decide always 403, row untouched, no disclosure', async t => {
  const f = await seedPendingRequest(t);
  const before = await f.db.get('SELECT * FROM signup_requests');
  const users = await f.db.all('SELECT * FROM users');
  const resets = await f.db.all('SELECT * FROM password_resets');
  for (const value of ['1', 'true', 'TRUE', ' true ']) {
    useEnv(t, { ACCESS_REQUESTS_OPEN: value });
    for (const [method, decision] of [['GET', null], ['POST', 'approve'], ['POST', 'reject'], ['POST', 'delete']]) {
      const response = method === 'GET'
        ? await f.request(`/api/auth/request/decide?token=${f.token}&decision=approve`)
        : await f.request('/api/auth/request/decide', {
          method, rawBody: new URLSearchParams({ token: f.token, decision }).toString(),
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
        });
      assert.equal(response.status, 403, `${value}/${method}/${decision}`);
      assert.match(response.body, /ACCESS_REQUESTS_CLOSED/, `${value}/${method}/${decision}`);
      assert.ok(!response.body.includes(email), `${value}/${method}/${decision}: applicant disclosed`);
      assert.ok(!response.body.includes(f.token), `${value}/${method}/${decision}: token disclosed`);
      assert.ok(!response.body.includes('<form'), `${value}/${method}/${decision}`);
      assert.equal(response.headers['referrer-policy'], 'no-referrer');
      assert.equal(response.headers['cache-control'], 'no-store');
    }
    assert.deepEqual(await f.db.get('SELECT * FROM signup_requests'), before, String(value));
    assert.deepEqual(await f.db.all('SELECT * FROM users'), users, String(value));
    assert.deepEqual(await f.db.all('SELECT * FROM password_resets'), resets, String(value));
    assert.equal(f.mail.length, 0, String(value));
  }
});

test('T12 notice approved + hostile flag: request 403; decide blocked for GET/POST; no mail', async t => {
  const f = await seedPendingRequest(t);
  useEnv(t, { ACCESS_REQUESTS_OPEN: 'true' });
  assert.equal((await f.request('/api/auth/request', { method: 'POST', body: { email: 'second@example.invalid' } })).status, 403);
  const post = await f.request('/api/auth/request/decide', {
    method: 'POST',
    rawBody: new URLSearchParams({ token: f.token, decision: 'approve' }).toString(),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  });
  assert.equal(post.status, 403);
  assert.match(post.body, /ACCESS_REQUESTS_CLOSED/);
  const get = await f.request(`/api/auth/request/decide?token=${f.token}`);
  assert.equal(get.status, 403);
  assert.match(get.body, /ACCESS_REQUESTS_CLOSED/);
  assert.equal(f.mail.length, 0);
  assert.deepEqual(await f.db.all('SELECT * FROM users'), []);
  assert.equal((await f.db.get('SELECT status FROM signup_requests')).status, 'pending');
});

test('T12b a pending legacy row cannot be approved or rejected when the HTTPS notice URL is gone', async t => {
  const f = await seedPendingRequest(t);
  useEnv(t, { ACCESS_REQUESTS_OPEN: '1', PRIVACY_NOTICE_URL: undefined });
  const decide = decision => f.request('/api/auth/request/decide', {
    method: 'POST', rawBody: new URLSearchParams({ token: f.token, decision }).toString(),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  });
  for (const decision of ['approve', 'reject']) {
    const response = await decide(decision);
    assert.equal(response.status, 403, decision);
    assert.match(response.body, /ACCESS_REQUESTS_CLOSED/, decision);
    assert.ok(!response.body.includes(email), decision);
  }
  assert.equal((await f.db.get('SELECT status FROM signup_requests')).status, 'pending');
  assert.equal((await f.db.get('SELECT decided_at FROM signup_requests')).decided_at, null);
  assert.deepEqual(await f.db.all('SELECT id FROM users'), []);
  assert.deepEqual(await f.db.all('SELECT id FROM sessions'), []);
  assert.equal(f.mail.length, 0);
});

test('T12c a second server with a non-approved notice cannot approve a pending legacy row either', async t => {
  const f = await seedPendingRequest(t);
  useEnv(t, { ACCESS_REQUESTS_OPEN: '1' });
  const request = requestListener(createServer(f.db, {
    mailer: async message => { f.mail.push(message); }, ownerEmail, publicUrl,
    privacyConfig: privacyConfig('pending-legal-review'),
  }));
  const approved = await request('/api/auth/request/decide', {
    method: 'POST', rawBody: new URLSearchParams({ token: f.token, decision: 'approve' }).toString(),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  });
  assert.equal(approved.status, 403);
  assert.match(approved.body, /ACCESS_REQUESTS_CLOSED/);
  assert.ok(!approved.body.includes(email));
  assert.equal((await f.db.get('SELECT status FROM signup_requests')).status, 'pending');
  assert.deepEqual(await f.db.all('SELECT id FROM users'), []);
  assert.deepEqual(await f.db.all('SELECT id FROM sessions'), []);
  assert.equal(f.mail.length, 0);
});

test('T13 password recovery answers 202 for existing and nonexistent accounts alike', async t => {
  const f = await fixture(t, { state: 'approved' });
  await createUser(f.db, { email, name: 'Synthetic applicant', password: chosenPassword });
  const existing = await f.request('/api/auth/forgot', { method: 'POST', body: { email } });
  const unknown = await f.request('/api/auth/forgot', { method: 'POST', body: { email: 'nobody@example.invalid' } });
  assert.equal(existing.status, 202);
  assert.equal(unknown.status, 202);
  assert.deepEqual(existing.body, unknown.body);
  assert.equal(f.mail.length, 1);
  assert.equal(f.mail[0].to, email);
});

test('T14 no clear-text password travels in any mail flow; legacy approval is unreachable', async t => {
  const root = new URL('../', import.meta.url).pathname;
  const mail = readFileSync(join(root, 'server/auth-mail.mjs'), 'utf8');
  const signup = readFileSync(join(root, 'server/signup.mjs'), 'utf8');
  assert.ok(!/Temporary password|Password temporanea/i.test(mail));
  assert.ok(!signup.includes('temporaryPassword'));
  assert.ok(!mail.includes('welcomeEmail({ password'));
  assert.match(signup, /export function accessRequestsOpen\(\) \{\s*return false;\s*\}/);
  // Password recovery still mails a one-time reset link, never a password.
  const f = await fixture(t, { state: 'approved' });
  await createUser(f.db, { email, name: 'Synthetic applicant', password: chosenPassword });
  useEnv(t, { ACCESS_REQUESTS_OPEN: '1' });
  assert.equal((await f.request('/api/auth/request', { method: 'POST', body: { email } })).status, 403);
  const forgot = await f.request('/api/auth/forgot', { method: 'POST', body: { email } });
  assert.equal(forgot.status, 202);
  assert.equal(f.mail.length, 1);
  assert.match(f.mail[0].text, /\/api\/auth\/reset#token=/);
  assert.doesNotMatch(f.mail[0].text, /\/api\/auth\/reset\?token=/);
  assert.doesNotMatch(f.mail[0].text, /Temporary password|Password temporanea/i);
  assert.doesNotMatch(f.mail[0].html, /Temporary password|Password temporanea/i);
  for (const message of f.mail) {
    assert.doesNotMatch(message.text, /Temporary password|Password temporanea/i);
  }
});
