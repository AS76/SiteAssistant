import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { createServer } from '../server/http.mjs';
import { createInvitation } from '../server/invitations.mjs';
import { changePermission, INVITATION_PERMISSION } from '../server/admin.mjs';
import { createUser } from '../server/create-user.mjs';
import { openTestDb } from './helpers/db.mjs';
import { requestListener } from './helpers/auth.mjs';

const publicUrl = 'https://invite.example.invalid';
const ownerEmail = 'owner@example.invalid';
const email = 'applicant@example.invalid';
const inviteeEmail = 'invitee@example.invalid';
const adminEmail = 'administrator@example.invalid';
const adminPassword = 'Synthetic-admin-password!';
const chosenPassword = 'Synthetic-chosen-password!';

const privacyConfig = state => ({
  notice: {
    state, version: '1.0-test', approvedBy: 'Synthetic reviewer',
    approvedAt: '2026-11-24', reviewRef: 'TEST-INVITE-ONLY',
  },
  updatedAt: '2026-11-25',
  operator: { name: 'Synthetic Controller', address: 'Fictional postal address', privacyEmail: 'privacy@controller.test' },
  purposes: [{ purpose: 'Manage synthetic accounts', legalBasis: 'Synthetic contract basis' }],
  legalBases: ['Synthetic contract basis'],
  services: [],
  retention: { signupRequests: { period: '30 days', basis: 'Synthetic review window' } },
  rights: 'Synthetic rights description',
  complaintAuthority: 'Fictional supervisory authority',
});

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

// ACCESS_REQUESTS_OPEN is deliberately absent here: the closed state is the default.
async function fixture(t, { state = 'approved', mailer } = {}) {
  const opened = await openTestDb();
  t.after(opened.close);
  const db = opened.db;
  useEnv(t, { ACCESS_REQUESTS_OPEN: undefined });
  const mail = [];
  const capturedMailer = mailer ?? (async message => { mail.push(message); });
  const request = requestListener(createServer(db, {
    mailer: capturedMailer, ownerEmail, publicUrl, privacyConfig: privacyConfig(state),
  }));
  return { db, mail, request };
}

async function seedPendingRequest(t) {
  const f = await fixture(t, { state: 'approved' });
  useEnv(t, { ACCESS_REQUESTS_OPEN: '1' });
  const created = await f.request('/api/auth/request', { method: 'POST', body: { email } });
  assert.equal(created.status, 202);
  assert.equal(f.mail.length, 1);
  useEnv(t, { ACCESS_REQUESTS_OPEN: undefined });
  return f;
}

async function invitationFixture(t, { privacyUrl, state = 'example' } = {}) {
  const opened = await openTestDb();
  t.after(opened.close);
  const db = opened.db;
  useEnv(t, { ACCESS_REQUESTS_OPEN: undefined, INVITATIONS_OPEN: '1', PRIVACY_NOTICE_URL: privacyUrl });
  const mail = [];
  const request = requestListener(createServer(db, {
    mailer: async message => { mail.push(message); }, publicUrl, privacyConfig: privacyConfig(state),
  }));
  const admin = await createUser(db, { email: adminEmail, name: 'Synthetic administrator', password: adminPassword });
  await changePermission(db, 'grant', INVITATION_PERMISSION, adminEmail);
  return { db, admin, mail, request };
}

async function createToken(t, f, address = inviteeEmail) {
  await createInvitation(f.db, address, f.admin.id, {
    mailer: async message => { f.mail.push(message); }, publicUrl, locale: 'en',
  });
  const url = /https:\/\/[^\s]+/.exec(f.mail.at(-1).text)[0];
  return new URL(url).searchParams.get('token');
}
const activation = (f, token, body = {}) => f.request('/api/auth/activate', {
  method: 'POST', body: { token, password: chosenPassword, ...body },
});

test('T1 notice approved + flag closed: request refused, no row, no mail, no form', async t => {
  const f = await fixture(t, { state: 'approved' });
  const response = await f.request('/api/auth/request', { method: 'POST', body: { email } });
  assert.equal(response.status, 403);
  assert.equal(response.body.code, 'ACCESS_REQUESTS_CLOSED');
  assert.deepEqual(await f.db.all('SELECT * FROM signup_requests'), []);
  assert.equal(f.mail.length, 0);
});

test('T1b the closure does not depend on the notice state', async t => {
  for (const state of ['pending-legal-review', 'example']) {
    const f = await fixture(t, { state });
    const response = await f.request('/api/auth/request', { method: 'POST', body: { email } });
    assert.equal(response.status, 403, state);
    assert.equal(response.body.code, 'ACCESS_REQUESTS_CLOSED', state);
    assert.deepEqual(await f.db.all('SELECT * FROM signup_requests'), [], state);
    assert.equal(f.mail.length, 0, state);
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
  assert.equal(blocked.headers['cache-control'], 'no-store');
});

test('T3 notice unavailable + flag closed: pages 503; a valid invitation still works', async t => {
  const f = await invitationFixture(t, { state: 'example' });
  const privacy = await f.request('/privacy');
  const cookie = await f.request('/cookie-policy');
  assert.equal(privacy.status, 503);
  assert.equal(cookie.status, 503);
  const token = await createToken(t, f);
  const page = await f.request(`/attiva?token=${token}`);
  assert.equal(page.status, 200);
  assert.match(page.body, /<form/);
  const activated = await activation(f, token);
  assert.equal(activated.status, 200);
});

test('T4 valid invitation: activation works; acknowledgement only recorded when the notice URL is configured; no password in the mail', async t => {
  for (const privacyUrl of [undefined, 'https://invite.example.invalid/privacy']) {
    const f = await invitationFixture(t, { privacyUrl, state: 'approved' });
    const token = await createToken(t, f);
    const mail = f.mail.at(-1);
    assert.doesNotMatch(mail.text, /Temporary password|Password temporanea/i);
    assert.doesNotMatch(mail.html, /Temporary password|Password temporanea/i);
    assert.match(mail.text, /\/attiva\?token=/);
    const events = () => f.db.all("SELECT * FROM auth_events WHERE event = 'privacy_notice_acknowledged'");
    const activated = await activation(f, token, { noticeAcknowledged: true });
    assert.equal(activated.status, 200, privacyUrl);
    assert.equal((await events()).length, privacyUrl ? 1 : 0, privacyUrl);
    if (privacyUrl) {
      const [event] = await events();
      assert.equal(JSON.parse(event.detail_json).notice_url, privacyUrl);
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
  const response = await request('/api/admin/invitations', { method: 'POST', body: { email: inviteeEmail }, cookie });
  assert.equal(response.status, 403);
  assert.equal(response.body.code, 'INVITATIONS_CLOSED');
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

test('T11 pending request + flag closed: decide refuses with 403; no account, no mail', async t => {
  const f = await seedPendingRequest(t);
  const url = /https:\/\/[^\s]+/.exec(f.mail[0].text)[0];
  const token = new URL(url).searchParams.get('token');
  const get = await f.request(`/api/auth/request/decide?token=${token}`);
  assert.equal(get.status, 403);
  assert.match(get.body, /ACCESS_REQUESTS_CLOSED/);
  assert.ok(!get.body.includes('<form'));
  const post = await f.request('/api/auth/request/decide', {
    method: 'POST', rawBody: new URLSearchParams({ token, decision: 'approve' }).toString(),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  });
  assert.equal(post.status, 403);
  assert.match(post.body, /ACCESS_REQUESTS_CLOSED/);
  assert.match(post.body, /Invite-only/);
  assert.deepEqual(await f.db.all('SELECT id FROM users'), []);
  assert.equal(f.mail.length, 1);
  assert.equal((await f.db.get('SELECT status FROM signup_requests')).status, 'pending');
});

test('T12 notice approved + flag closed: request 403; decide blocked; no mail', async t => {
  const f = await seedPendingRequest(t);
  assert.equal((await f.request('/api/auth/request', { method: 'POST', body: { email: 'second@example.invalid' } })).status, 403);
  const post = await f.request('/api/auth/request/decide', {
    method: 'POST',
    rawBody: new URLSearchParams({ token: 'A'.repeat(43), decision: 'approve' }).toString(),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  });
  assert.equal(post.status, 403);
  assert.equal((await f.request('/api/auth/request/decide')).status, 403);
  assert.equal(f.mail.length, 1);
  assert.deepEqual(await f.db.all('SELECT id FROM users'), []);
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

test('T14 no clear-text password travels in any mail flow', async t => {
  const root = new URL('../', import.meta.url).pathname;
  const mail = readFileSync(join(root, 'server/auth-mail.mjs'), 'utf8');
  const signup = readFileSync(join(root, 'server/signup.mjs'), 'utf8');
  assert.ok(!/Temporary password|Password temporanea/i.test(mail));
  assert.ok(!signup.includes('temporaryPassword'));
  assert.ok(!mail.includes('welcomeEmail({ password'));
  // A legacy approval still sends only a one-time set-password link.
  const f = await fixture(t, { state: 'approved' });
  useEnv(t, { ACCESS_REQUESTS_OPEN: '1' });
  assert.equal((await f.request('/api/auth/request', { method: 'POST', body: { email } })).status, 202);
  const url = /https:\/\/[^\s]+/.exec(f.mail[0].text)[0];
  const token = new URL(url).searchParams.get('token');
  const decided = await f.request('/api/auth/request/decide', {
    method: 'POST', rawBody: new URLSearchParams({ token, decision: 'approve' }).toString(),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  });
  assert.equal(decided.status, 200);
  assert.equal(f.mail.length, 2);
  const welcome = f.mail[1];
  assert.doesNotMatch(welcome.text, /Temporary password|Password temporanea/i);
  assert.doesNotMatch(welcome.html, /Temporary password|Password temporanea/i);
  assert.match(welcome.text, /\/api\/auth\/reset\?token=/);
  assert.equal((await f.request('/api/auth/forgot', { method: 'POST', body: { email } })).status, 202);
  for (const message of f.mail) {
    assert.doesNotMatch(message.text, /Temporary password|Password temporanea/i);
  }
});
