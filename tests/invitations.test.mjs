import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { createServer } from '../server/http.mjs';
import { tokenHash } from '../server/auth.mjs';
import { changePermission, INVITATION_PERMISSION } from '../server/admin.mjs';
import { activateInvitation, createInvitation, listInvitations, readInvitation, reissueInvitation, retryInvitation, revokeInvitation } from '../server/invitations.mjs';
import { createUser } from '../server/create-user.mjs';
import { createSmtpMailer } from '../server/auth-mail.mjs';
import { createSite } from '../server/repository.mjs';
import { openTestDb } from './helpers/db.mjs';
import { requestListener } from './helpers/auth.mjs';
import { NOTICE_URL, approvedPrivacyConfig, useNoticeUrl } from './helpers/privacy.mjs';
import { approvedRequest } from './helpers/invitation-ledger.mjs';
import { database } from './helpers/procurement.mjs';

const email = 'invitee@example.invalid';
const adminEmail = 'administrator@example.invalid';
const password = 'Synthetic-chosen-password!';
const publicUrl = 'https://invite.example.invalid';
const invitations = '/api/admin/invitations';
const closedInvitationsMessage = 'Creating invitations is disabled by this installation\'s INVITATIONS_OPEN switch. Set INVITATIONS_OPEN=1 to allow new invitations.';

function useInvitationsOpen(t, open = true) {
  const previous = process.env.INVITATIONS_OPEN;
  if (open) process.env.INVITATIONS_OPEN = '1';
  else delete process.env.INVITATIONS_OPEN;
  t.after(() => {
    if (previous === undefined) delete process.env.INVITATIONS_OPEN;
    else process.env.INVITATIONS_OPEN = previous;
  });
}

async function fixture(t, options = {}, db) {
  const { invitationsOpen = true, noticeUrl = NOTICE_URL, ...serverOptions } = options;
  useInvitationsOpen(t, invitationsOpen);
  // `noticeUrl: null` leaves the environment to the caller, which is how one
  // test exercises the absence of a published notice.
  if (noticeUrl !== null) useNoticeUrl(t, noticeUrl);
  if (!db) {
    const opened = await openTestDb();
    t.after(opened.close);
    db = opened.db;
  }
  const mail = [];
  const request = requestListener(createServer(db, {
    mailer: async message => { mail.push(message); }, publicUrl,
    privacyConfig: approvedPrivacyConfig(), ...serverOptions,
  }));
  const post = (path, body, options = {}) => request(path, { method: 'POST', body, ...options });
  const login = (email, password) => post('/api/auth/login', { email, password });
  const createAccount = email => createUser(db, { email, name: 'Synthetic user', password });
  const admin = await createAccount(adminEmail);
  const permission = (action, address = adminEmail) => changePermission(db, action, INVITATION_PERMISSION, address);
  await permission('grant');
  const cookie = (await login(adminEmail, password)).headers['set-cookie'].split(';')[0];
  // The emission route issues only from an approved ledger request, so the
  // helper attaches one for the email and scope of the invitation; a test
  // that supplies its own `request_id` in `fields` keeps it.
  const invite = async (email, options, fields) => {
    const request_id = fields?.request_id ?? await approvedRequest(db, email, fields);
    return post(invitations, { email, ...fields, request_id }, { cookie, ...options });
  };
  const revoke = (id, options) => post(`${invitations}/${id}/revoke`, undefined, { cookie, ...options });
  const activate = (token, chosen = password, options) => post('/api/auth/activate', { token, password: chosen }, options);
  const form = (token, confirmation, site = 'same-origin', userAgent = 'Desktop browser') => request('/api/auth/activate', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': site, 'user-agent': userAgent },
    rawBody: new URLSearchParams({ token, password, confirmation }).toString(),
  });
  const users = () => db.all('SELECT id FROM users WHERE lower(email) = ?', email);
  return { db, mail, admin, request, invite, revoke, activate, form, login, users, createAccount, permission };
}

function link(message) {
  return new URL(message.text.match(/^https:\/\/\S+$/m)[0]);
}
const tokenFromLink = url => new URLSearchParams(url.hash.slice(1)).get('token');

async function issued(t, f, fields, options) {
  const response = await f.invite(' INVITEE@EXAMPLE.INVALID ', options, fields);
  t.assert.strictEqual(response.status, 201);
  const message = f.mail.at(-1);
  const url = link(message);
  return { id: response.body.id, response, message, token: tokenFromLink(url), url };
}

async function issuedTo(t, f, address, fields) {
  const response = await f.invite(address, undefined, fields);
  t.assert.strictEqual(response.status, 201);
  const message = f.mail.at(-1);
  const url = link(message);
  return { id: response.body.id, response, message, token: tokenFromLink(url), url };
}

async function addSiteOwner(db, siteId, userId) {
  await db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'owner')", siteId, userId);
}

test('new invitations are refused with INVITATIONS_CLOSED while the switch is off', async t => {
  const f = await fixture(t, { invitationsOpen: false });
  const response = await f.invite('closed@example.invalid');
  t.assert.strictEqual(response.status, 403);
  t.assert.strictEqual(response.body.code, 'INVITATIONS_CLOSED');
  t.assert.strictEqual(response.body.error, closedInvitationsMessage);
  t.assert.doesNotMatch(response.body.error, /legal basis|suspended/i);
  t.assert.strictEqual(f.mail.length, 0);
  t.assert.deepStrictEqual(await f.db.all('SELECT id FROM invitations'), []);
});

test('revocation still works for an invitation created while the switch was open', async t => {
  const f = await fixture(t);
  const { id } = await issued(t, f);
  delete process.env.INVITATIONS_OPEN;
  t.assert.strictEqual((await f.revoke(id)).status, 200);
});

test('CLI reissue is refused with INVITATIONS_CLOSED because it inserts a new invitation', async t => {
  const f = await fixture(t);
  const { id } = await issued(t, f);
  delete process.env.INVITATIONS_OPEN;
  await assert.rejects(() => reissueInvitation(f.db, email, {
    mailer: async () => {}, publicUrl,
  }), error => {
    t.assert.strictEqual(error.code, 'INVITATIONS_CLOSED');
    t.assert.strictEqual(error.message, closedInvitationsMessage);
    t.assert.doesNotMatch(error.message, /legal basis|suspended/i);
    return true;
  });
  // The existing invitation is still pending and can be revoked.
  t.assert.strictEqual((await f.revoke(id)).status, 200);
});

test('invitation creation fails closed when PUBLIC_URL is missing', async t => {
  const f = await fixture(t, { publicUrl: '' });
  const response = await f.invite(email);
  t.assert.strictEqual(response.status, 503);
  t.assert.strictEqual(response.body.code, 'PUBLIC_URL_MISSING');
  t.assert.strictEqual(f.mail.length, 0);
  t.assert.deepStrictEqual(await f.db.all('SELECT id FROM invitations'), []);
  const mailer = async message => { f.mail.push(message); };
  await assert.rejects(() => createInvitation(f.db, email, f.admin.id, { mailer, publicUrl: '' }),
    { code: 'PUBLIC_URL_MISSING', status: 503 });
  await assert.rejects(() => createInvitation(f.db, email, f.admin.id, { mailer, publicUrl: undefined }),
    { code: 'PUBLIC_URL_MISSING', status: 503 });
  t.assert.strictEqual(f.mail.length, 0);
  t.assert.deepStrictEqual(await f.db.all('SELECT id FROM invitations'), []);
});

test('retrying or reissuing an invitation fails closed when PUBLIC_URL is missing', async t => {
  const f = await fixture(t);
  const { id } = await issued(t, f);
  const sent = f.mail.length;
  const mailer = async message => { f.mail.push(message); };
  for (const publicUrl of ['', '   ', undefined]) {
    await assert.rejects(() => retryInvitation(f.db, id, { mailer, publicUrl }),
      { code: 'PUBLIC_URL_MISSING', status: 503 });
    await assert.rejects(() => reissueInvitation(f.db, id, { mailer, publicUrl }),
      { code: 'PUBLIC_URL_MISSING', status: 503 });
  }
  t.assert.strictEqual(f.mail.length, sent);
  const rows = await f.db.all('SELECT id, delivery_attempts FROM invitations');
  t.assert.deepStrictEqual(rows.map(row => [row.id, row.delivery_attempts]), [[id, 1]]);
});

async function submitActivationPage(t, f, page, url, userAgent) {
  const script = page.body.match(/<script>([\s\S]+)<\/script>/)[1];
  const hash = createHash('sha256').update(script).digest('base64');
  t.assert.ok(page.headers['content-security-policy'].includes(`'sha256-${hash}'`));
  let onSubmit, response, redirect, cleaned = false;
  const main = { dataset: { code: '', fragment: '0', unavailable: 'Unavailable' }, querySelector: () => ({}) };
  const fields = { replaceChildren() {} };
  const alert = { dataset: { fallback: 'Unavailable' } };
  const form = { action: '/api/auth/activate', querySelector: () => ({}), addEventListener: (_, listener) => { onSubmit = listener; } };
  const sessionStorage = new Map();
  runInNewContext(script, {
    document: {
      documentElement: { lang: 'en' },
      querySelector: selector => selector === 'form' ? form
        : selector === 'main' ? main : selector === '#activation-fields' ? fields : alert,
    },
    location: { href: `https://invite.example.invalid/attiva?token=${tokenFromLink(url)}`, replace: target => { redirect = target; } },
    history: { replaceState: (_, __, target) => { cleaned = target === '/attiva'; } },
    sessionStorage: {
      getItem: key => sessionStorage.get(key) ?? null,
      setItem: (...args) => sessionStorage.set(...args),
      removeItem: key => sessionStorage.delete(key),
    },
    FormData: function () { return [['password', password], ['confirmation', password]]; },
    URL, URLSearchParams,
    fetch: async (path, { method, body, redirect: mode }) => {
      t.assert.strictEqual(cleaned, true);
      t.assert.strictEqual(mode, 'manual');
      response = await f.request(path, {
        method, rawBody: body.toString(),
        headers: {
          'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin', 'user-agent': userAgent,
        },
      });
      return { type: response.status === 303 ? 'opaqueredirect' : 'basic' };
    },
  });
  await onSubmit({ preventDefault() {} });
  t.assert.strictEqual(redirect, '/');
  t.assert.strictEqual(sessionStorage.get('sa-activated'), '1');
  t.assert.strictEqual(sessionStorage.has('sa-invitation-token'), false);
  return response;
}

async function verifyRoundTrip(t, f) {
  const sentFrom = { ip: '203.0.113.77', headers: { 'user-agent': 'Synthetic sender' } };
  const activationFrom = { ip: '2001:db8:abcd::5678', headers: { 'user-agent': 'Synthetic invitee' } };
  const { id, response, message, token, url } = await issued(t, f, { locale: ' IT ' }, sentFrom);
  t.assert.strictEqual(f.mail.length, 1);
  t.assert.strictEqual(message.subject, 'Il tuo invito a SiteAssistant');
  t.assert.strictEqual(message.to, email);
  t.assert.match(message.html, /<html lang="it">/);
  t.assert.match(message.text, /72 ore/);
  t.assert.match(message.text, /nessuno te la chiederà via email/);
  t.assert.ok(!message.text.includes(password) && !message.html.includes(password));
  t.assert.strictEqual(url.origin, publicUrl);
  t.assert.strictEqual(url.pathname, '/attiva');
  t.assert.ok(/^[A-Za-z0-9_-]{43}$/.test(token));
  const row = await f.db.get('SELECT * FROM invitations WHERE id = ?', id);
  t.assert.strictEqual(row.email, email);
  t.assert.strictEqual(row.created_by, f.admin.id);
  t.assert.strictEqual(row.locale, 'it');
  t.assert.strictEqual(row.delivery_status, 'sent');
  t.assert.strictEqual(row.delivery_attempts, 1);
  t.assert.strictEqual(row.acceptance_state, 'accepted');
  t.assert.strictEqual(row.acceptance_phase, 'acceptance');
  t.assert.ok(row.acceptance_at);
  t.assert.strictEqual(row.acceptance_message_id, null);
  // Acceptance is not delivery: no verified-delivery flow ran.
  t.assert.strictEqual(row.delivered_at, null);
  t.assert.strictEqual(Date.parse(row.expires_at) - Date.parse(row.created_at), 72 * 3600 * 1000);
  t.assert.ok(row.token_hash === tokenHash(token) && !JSON.stringify([row, response.body]).includes(token));
  t.assert.deepStrictEqual(await f.users(), []);
  const result = await f.activate(token, password, activationFrom);
  t.assert.strictEqual(result.status, 200);
  t.assert.match(result.headers['set-cookie'], /; Path=\/api; HttpOnly; SameSite=Lax/);
  const cookie = result.headers['set-cookie'].split(';')[0];
  const me = await f.request('/api/auth/me', { cookie });
  t.assert.strictEqual(me.status, 200);
  t.assert.strictEqual(me.body.user.email, email);
  t.assert.strictEqual(me.body.user.language, 'it');
  t.assert.deepStrictEqual((await f.request('/api/sites', { cookie })).body, []);
  t.assert.strictEqual(me.body.password_change_required, false);
  t.assert.deepStrictEqual(me.body.roles, []);
  t.assert.strictEqual((await f.activate(token)).status, 410);
  t.assert.strictEqual((await f.users()).length, 1);
  const events = await f.db.all("SELECT user_id, event, detail_json FROM auth_events WHERE event LIKE 'invitation!_%' ESCAPE '!' ORDER BY event");
  t.assert.deepStrictEqual(events.map(e => [e.event, e.user_id, JSON.parse(e.detail_json)]), [
    ['invitation_accepted', f.admin.id, { invitation_id: id, attempt: 1 }],
    ['invitation_created', f.admin.id, { invitation_id: id }],
    ['invitation_used', result.body.user.id, { invitation_id: id }],
  ]);
  const activity = await f.db.all(`SELECT * FROM auth_events
    WHERE event IN ('activation.used', 'invitation.sent', 'invitation.used') ORDER BY event`);
  t.assert.deepStrictEqual(activity.map(e => [e.event, e.user_id, e.outcome, e.ip, e.user_agent, JSON.parse(e.detail_json)]), [
    ['activation.used', result.body.user.id, 'success', '2001:db8:abcd::/48', 'Synthetic invitee', { invitation_id: id }],
    ['invitation.sent', f.admin.id, 'success', '203.0.113.0', 'Synthetic sender', { invitation_id: id, attempt: 1 }],
    ['invitation.used', result.body.user.id, 'success', '2001:db8:abcd::/48', 'Synthetic invitee', { invitation_id: id }],
  ]);
  t.assert.ok(activity.every(e => Number.isFinite(Date.parse(e.created_at))));
  const accessed = await f.db.get("SELECT detail_json, created_at FROM auth_events WHERE event = 'login.success' AND user_id = ?", result.body.user.id);
  t.assert.deepStrictEqual(JSON.parse(accessed.detail_json), { method: 'activation' });
  t.assert.strictEqual(Date.parse(accessed.created_at), Date.parse(activity[0].created_at));
  for (const secret of [token, password, sentFrom.ip, activationFrom.ip]) t.assert.ok(!JSON.stringify([...events, ...activity]).includes(secret));
}

test('invitation emails contain a 72-hour link and activation creates exactly one account and session', async t => {
  await verifyRoundTrip(t, await fixture(t));
});

test('PostgreSQL migration and invitation round trip work in PGlite', async t => {
  const db = await database(t, 'pg');
  const f = await fixture(t, {}, db);
  await verifyRoundTrip(t, f);
  const site = await createSite(db, { code: 'INVITE-PG', name: 'Synthetic PostgreSQL site' });
  await db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'owner')", site.id, f.admin.id);
  const address = 'pg-invite@example.invalid';
  const failure = await createInvitation(db, address, f.admin.id, {
    publicUrl, cantiere_id: site.id, role: 'viewer',
    mailer: async () => { throw new Error('Synthetic delivery failure'); },
  });
  t.assert.strictEqual(failure.delivery_status, 'failed');
  const sent = [];
  const options = { publicUrl, mailer: async message => { sent.push(message); } };
  const retried = await retryInvitation(db, failure.id, options);
  t.assert.strictEqual(retried.delivery_attempts, 2);
  const replacement = await reissueInvitation(db, address, options);
  t.assert.strictEqual(replacement.delivery_status, 'sent');
  t.assert.strictEqual((await f.activate(tokenFromLink(link(sent[0])))).status, 410);
  const token = tokenFromLink(link(sent[1]));
  const activated = await Promise.all([f.activate(token), f.activate(token)]);
  t.assert.deepStrictEqual(activated.map(result => result.status).sort(), [200, 410]);
  const user = activated.find(result => result.status === 200).body.user;
  t.assert.strictEqual((await db.get('SELECT role FROM site_members WHERE user_id = ?', user.id)).role, 'viewer');
  t.assert.strictEqual((await f.permission('revoke')).active, false);
  t.assert.strictEqual((await f.invite(address)).status, 403);
});

test('expired invitations return the generic 410 and can be replaced', async t => {
  const f = await fixture(t);
  const { id, token, url } = await issued(t, f);
  await f.db.run('UPDATE invitations SET expires_at = created_at WHERE id = ?', id);
  const expired = await f.activate(token);
  t.assert.strictEqual(expired.status, 410);
  t.assert.deepStrictEqual(expired, await f.activate('A'.repeat(43)));
  t.assert.deepStrictEqual(await f.users(), []);
  const page = await f.request(`/attiva?token=${token}`);
  t.assert.strictEqual(page.status, 410);
  t.assert.match(page.body, /Ask your administrator for a new invitation/);
  t.assert.ok(!page.body.includes(token));
  t.assert.strictEqual((await f.invite(email)).status, 201);
  t.assert.ok((await f.db.get('SELECT revoked_at FROM invitations WHERE id = ?', id)).revoked_at);
});

test('revocation invalidates both the link and activation and is audited', async t => {
  const f = await fixture(t);
  const { id, token, url } = await issued(t, f);
  t.assert.strictEqual((await f.revoke(id)).status, 200);
  t.assert.strictEqual((await f.activate(token)).status, 410);
  t.assert.strictEqual((await f.request(`/attiva?token=${token}`)).status, 410);
  t.assert.deepStrictEqual(await f.users(), []);
  const audit = await f.db.get("SELECT user_id, detail_json FROM auth_events WHERE event = 'invitation_revoked'");
  t.assert.strictEqual(audit.user_id, f.admin.id);
  t.assert.deepStrictEqual(JSON.parse(audit.detail_json), { invitation_id: id });
  t.assert.strictEqual((await f.invite(email)).status, 201);
});

test('two simultaneous activation attempts issue only one session', async t => {
  const f = await fixture(t);
  const { token } = await issued(t, f);
  const results = await Promise.all([f.activate(token), f.activate(token)]);
  t.assert.deepStrictEqual(results.map(r => r.status).sort(), [200, 410]);
  t.assert.strictEqual((await f.db.all('SELECT id FROM sessions WHERE user_id = ?', (await f.users())[0].id)).length, 1);
});

test('existing accounts are reserved, including disabled accounts', async t => {
  const f = await fixture(t);
  const user = await f.createAccount(email);
  t.assert.strictEqual((await f.invite(email)).status, 409);
  await f.db.run('UPDATE users SET disabled_at = ? WHERE id = ?', new Date().toISOString(), user.id);
  t.assert.strictEqual((await f.invite(email)).status, 409);
  t.assert.deepStrictEqual(await f.db.all('SELECT id FROM invitations'), []);
  t.assert.strictEqual(f.mail.length, 0);
});

test('concurrent invitations for a normalized email yield one invite and a 409 suggesting revocation', async t => {
  const f = await fixture(t);
  // One approved request for the subject: the ledger keeps a single live
  // request per email, and both emissions are issued from it.
  const requestId = await approvedRequest(f.db, email);
  const results = await Promise.all([
    f.invite(email, undefined, { request_id: requestId }),
    f.invite(' INVITEE@EXAMPLE.INVALID ', undefined, { request_id: requestId }),
  ]);
  t.assert.deepStrictEqual(results.map(r => r.status).sort(), [201, 409]);
  // The race can hit either the duplicate-account guard or the single-use
  // approved-request gate: both are valid 409 answers, and only one invite exists.
  t.assert.match(results.find(r => r.status === 409).body.error, /Revoke|not approved for issuance/);
  t.assert.strictEqual(f.mail.length, 1);
});

test('activation rejects a short password and the accepted password works at login', async t => {
  const f = await fixture(t);
  const { token } = await issued(t, f);
  t.assert.strictEqual((await f.activate(token, 'too-short')).status, 400);
  t.assert.deepStrictEqual(await f.users(), []);
  const chosen = 'A-different-synthetic-password!';
  t.assert.strictEqual((await f.activate(token, chosen)).status, 200);
  t.assert.strictEqual((await f.login(email, chosen)).status, 200);
  t.assert.strictEqual((await f.login(email, password)).status, 401);
});

test('a site owner and a bypass identity cannot administer invitations with no email disclosure', async t => {
  const f = await fixture(t, { authBypassUser: adminEmail, allowAuthBypass: true });
  const { id } = await issued(t, f);
  const site = await createSite(f.db, { code: 'SYNTHETIC-INVITE', name: 'Synthetic site' });
  const ownerEmail = 'site-owner@example.invalid';
  const owner = await f.createAccount(ownerEmail);
  await f.db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'owner')", site.id, owner.id);
  const cookie = (await f.login(ownerEmail, password)).headers['set-cookie'].split(';')[0];
  const denied = await f.invite(adminEmail, { cookie });
  t.assert.strictEqual(denied.status, 403);
  t.assert.deepStrictEqual(denied, await f.invite('unknown@example.invalid', { cookie }));
  t.assert.strictEqual((await f.revoke(id, { cookie })).status, 403);
  t.assert.strictEqual((await f.invite(email, { cookie: undefined })).status, 401);
  t.assert.strictEqual((await f.revoke(id, { cookie: undefined })).status, 401);
  t.assert.strictEqual((await f.db.get('SELECT revoked_at FROM invitations WHERE id = ?', id)).revoked_at, null);
});

test('unconfigured mail returns 503 and creates no invitation', async t => {
  const f = await fixture(t, { mailer: createSmtpMailer({ env: {} }) });
  const result = await f.invite(email);
  t.assert.strictEqual(result.status, 503);
  t.assert.strictEqual(result.body.code, 'MAIL_NOT_CONFIGURED');
  t.assert.deepStrictEqual(await f.db.all('SELECT id FROM invitations'), []);
});

test('mail failure retains the committed invitation and concurrent retry sends one fresh link', async t => {
  const captured = [];
  const f = await fixture(t, { mailer: async message => {
    captured.push(message);
    const row = await f.db.get('SELECT delivery_status, delivery_attempts FROM invitations WHERE email = ?', email);
    t.assert.deepStrictEqual({ ...row }, { delivery_status: 'pending', delivery_attempts: 1 });
    throw new Error(message.text);
  } });
  const result = await f.invite(email);
  t.assert.strictEqual(result.status, 503);
  t.assert.strictEqual(result.body.code, 'MAIL_UNAVAILABLE');
  const { id } = result.body;
  const old = tokenFromLink(link(captured[0]));
  t.assert.strictEqual(result.body.delivery_status, 'failed');
  t.assert.strictEqual(result.body.delivery_attempts, 1);
  t.assert.strictEqual(result.body.delivered_at, null);
  t.assert.ok(!JSON.stringify(result).includes(old));
  t.assert.strictEqual((await f.invite(email)).status, 409);
  let sends = 0;
  const mailer = async message => { sends++; captured.push(message); };
  const results = await Promise.allSettled([
    retryInvitation(f.db, id, { mailer, publicUrl }),
    retryInvitation(f.db, email, { mailer, publicUrl }),
  ]);
  t.assert.strictEqual(sends, 1);
  const sent = results.find(result => result.status === 'fulfilled').value;
  t.assert.strictEqual(results.find(result => result.status === 'rejected').reason.code, 'INVITATION_DELIVERY_CONFLICT');
  t.assert.strictEqual(sent.id, id);
  t.assert.strictEqual(sent.delivery_attempts, 2);
  t.assert.strictEqual(sent.delivery_status, 'sent');
  t.assert.strictEqual(sent.last_delivery_error, null);
  t.assert.strictEqual((await f.activate(old)).status, 410);
  const token = tokenFromLink(link(captured.at(-1)));
  const events = await f.db.all("SELECT event, outcome, detail_json FROM auth_events WHERE event LIKE 'invitation_%'");
  t.assert.ok(events.some(event => event.event === 'invitation_delivery_failed' && event.outcome === 'failure'));
  t.assert.ok(events.some(event => event.event === 'invitation_retried'));
  t.assert.deepStrictEqual(events.filter(event => event.event === 'invitation.sent').map(event => JSON.parse(event.detail_json)),
    [{ invitation_id: id, attempt: 2, source: 'cli' }]);
  const listed = await listInvitations(f.db);
  t.assert.deepStrictEqual(listed.map(row => row.id), [id]);
  t.assert.ok(!JSON.stringify([events, listed, sent]).includes(old) && !JSON.stringify([events, listed, sent]).includes(token));
  t.assert.strictEqual((await f.activate(token)).status, 200);
});

test('activation page works before the PWA fallback, verifies confirmation and redirects with a session', async t => {
  const f = await fixture(t, { staticDir: new URL('../app/', import.meta.url).pathname });
  const { token, url } = await issued(t, f);
  const page = await f.request(`/attiva?token=${token}`);
  t.assert.strictEqual(page.status, 200);
  t.assert.strictEqual(page.headers['cache-control'], 'no-store');
  t.assert.strictEqual(page.headers['referrer-policy'], 'no-referrer');
  t.assert.ok(page.body.includes('name="confirmation"') && page.body.includes('minlength="12"'));
  t.assert.match(page.body, /<form[^>]+novalidate>/);
  t.assert.match(page.body, /<html lang="en">/);
  t.assert.match(page.body, /width=device-width/);
  t.assert.ok(!page.body.includes(token));
  t.assert.match(page.headers['content-security-policy'], /script-src 'sha256-/);
  t.assert.match(f.mail[0].html, /<html lang="en">/);
  t.assert.deepStrictEqual(await f.users(), []);
  const crossSite = await f.form(token, password, 'cross-site');
  t.assert.strictEqual(crossSite.status, 403);
  t.assert.ok(!crossSite.body.includes(token));
  t.assert.strictEqual((await f.form(token, 'Different password')).status, 400);
  const done = await submitActivationPage(t, f, page, url, 'Mobile browser');
  t.assert.strictEqual(done.status, 303);
  t.assert.strictEqual(done.headers.location, '/');
  t.assert.ok(done.headers['set-cookie']);
  const me = await f.request('/api/auth/me', { cookie: done.headers['set-cookie'].split(';')[0] });
  t.assert.strictEqual(me.body.user.language, 'en');
  const used = await f.request(`/attiva?token=${token}`);
  t.assert.strictEqual(used.status, 410);
  t.assert.deepStrictEqual(used, await f.request('/attiva?token=invalid'));
  t.assert.ok(!used.body.includes(token));
});

test('invitation creation and activation limit attempts by both address and account', async t => {
  const f = await fixture(t);
  const { token } = await issued(t, f);
  for (let n = 1; n <= 10; n++) {
    t.assert.strictEqual((await f.activate(token, 'short', { ip: `192.0.2.${n}` })).status, 400);
    t.assert.strictEqual((await f.invite(`sample-${n}@example.invalid`, { ip: '192.0.2.50' })).status, 201);
  }
  const accountLimited = await f.activate(token, password, { ip: '192.0.2.30' });
  const ipLimited = await f.invite('other@example.invalid', { ip: '192.0.2.50' });
  for (const response of [accountLimited, ipLimited]) {
    t.assert.strictEqual(response.status, 429);
    t.assert.ok(Number(response.headers['retry-after']) > 0);
  }
  t.assert.deepStrictEqual(await f.users(), []);
});

test('permission commands are audited and idempotent and revocation applies to the current session', async t => {
  const f = await fixture(t);
  const existing = await f.createAccount(email);
  const cookie = (await f.login(email, password)).headers['set-cookie'].split(';')[0];
  t.assert.strictEqual((await f.invite(email, { cookie })).status, 403);
  t.assert.deepStrictEqual(await f.db.all('SELECT user_id FROM user_permissions WHERE user_id = ?', existing.id), []);
  await t.assert.rejects(f.permission('grant', 'unknown@example.invalid'), { code: 'USER_NOT_FOUND' });
  const rejected = await f.db.get("SELECT detail_json FROM auth_events WHERE event = 'permission_grant' AND outcome = 'failure'");
  t.assert.deepStrictEqual(JSON.parse(rejected.detail_json), {
    permission: INVITATION_PERMISSION, source: 'cli', code: 'USER_NOT_FOUND',
  });
  await t.assert.rejects(changePermission(f.db, 'grant', 'sites.manage', email), { code: 'INVALID_COMMAND' });
  t.assert.strictEqual((await f.permission('grant', ' INVITEE@EXAMPLE.INVALID ')).changed, true);
  t.assert.strictEqual((await f.permission('grant', email)).changed, false);
  t.assert.deepStrictEqual((await f.request('/api/sites', { cookie })).body, []);
  t.assert.strictEqual((await f.db.all('SELECT user_id FROM user_permissions WHERE user_id = ?', existing.id)).length, 1);
  const response = await f.invite('person@example.invalid', { cookie });
  t.assert.strictEqual(response.status, 201);
  t.assert.strictEqual((await f.permission('revoke', email)).active, false);
  t.assert.strictEqual((await f.permission('revoke', email)).changed, false);
  t.assert.strictEqual((await f.invite(adminEmail, { cookie })).status, 403);
  t.assert.strictEqual((await f.revoke(response.body.id, { cookie })).status, 403);
  const events = (await f.db.all("SELECT event, user_id, detail_json FROM auth_events WHERE event LIKE 'permission_%'"))
    .map(row => ({ ...row, detail: JSON.parse(row.detail_json) })).filter(row => row.detail.user_id === existing.id);
  t.assert.deepStrictEqual(events.map(row => [row.event, row.user_id, row.detail.changed]).sort(), [
    ['permission_grant', null, false], ['permission_grant', null, true],
    ['permission_revoke', null, false], ['permission_revoke', null, true],
  ]);
});

test('site assignments require owner authority and admit only the intended site role', async t => {
  const f = await fixture(t);
  const site = await createSite(f.db, { code: 'INVITE-SITE', name: 'Synthetic invitation site' });
  const other = await createSite(f.db, { code: 'INVITE-OTHER', name: 'Synthetic other site' });
  const fields = { cantiere_id: site.id, role: 'verifier' };
  // A site without a role has no matching approved request (the ledger admits
  // a site and a role only together), so the route refuses it before
  // createInvitation; the domain validation itself is asserted here directly.
  await t.assert.rejects(() => createInvitation(f.db, email, f.admin.id, {
    mailer: async message => { f.mail.push(message); }, publicUrl, cantiere_id: site.id,
  }), { code: 'INVITATION_SITE_INVALID', status: 400 });
  t.assert.strictEqual(f.mail.length, 0);
  t.assert.strictEqual((await f.invite(email, undefined, fields)).status, 403);
  await f.db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'editor')", site.id, f.admin.id);
  t.assert.strictEqual((await f.invite(email, undefined, fields)).status, 403);
  await f.db.run("UPDATE site_members SET role = 'owner' WHERE site_id = ? AND user_id = ?", site.id, f.admin.id);
  await addSiteOwner(f.db, other.id, f.admin.id);
  const { token } = await issued(t, f, fields);
  const activated = await f.activate(token);
  t.assert.strictEqual(activated.status, 200);
  const [user] = await f.users();
  t.assert.deepStrictEqual(
    (await f.db.all('SELECT site_id, role FROM site_members WHERE user_id = ?', user.id))
      .map(row => ({ site_id: row.site_id, role: row.role })),
    [{ site_id: site.id, role: 'verifier' }]);
});

test('Italian form validation and revoked links retain the invitation locale', async t => {
  const f = await fixture(t);
  const { token, url, id } = await issued(t, f, { locale: 'it' });
  const page = await f.request(`/attiva?token=${token}`);
  t.assert.match(page.body, /<html lang="it">/);
  t.assert.match(page.body, /Conferma password/);
  const bad = await f.form(token, 'different', 'same-origin', 'Mobile browser');
  t.assert.match(bad.body, /usando da 12 a 1024 caratteri/);
  t.assert.match(bad.body, /<html lang="it">/);
  t.assert.ok(!bad.body.includes(token));
  t.assert.strictEqual((await f.revoke(id)).status, 200);
  const revoked = await f.request(`/attiva?token=${token}`);
  t.assert.match(revoked.body, /<html lang="it">/);
  t.assert.match(revoked.body, /Chiedi un nuovo invito/);
  t.assert.strictEqual((await f.invite(email, undefined, { locale: 'xx' })).status, 400);
  const next = await issued(t, f, { locale: 'it' });
  const nextPage = await f.request(`/attiva?token=${next.token}`);
  const done = await submitActivationPage(t, f, nextPage, next.url, 'Desktop browser');
  t.assert.strictEqual(done.status, 303);
  const me = await f.request('/api/auth/me', { cookie: done.headers['set-cookie'].split(';')[0] });
  t.assert.strictEqual(me.body.user.language, 'it');
});

test('create commit failure sends no mail and rolls back invitation and create audit', async t => {
  const f = await fixture(t);
  // The approved request exists before the transaction boundary is replaced:
  // the fixture itself runs inside transactions.
  const requestId = await approvedRequest(f.db, email);
  const transaction = f.db.transaction.bind(f.db);
  f.db.transaction = fn => transaction(async tx => {
    await fn(tx);
    throw new Error('Synthetic commit failure');
  });
  t.assert.strictEqual((await f.invite(email, undefined, { request_id: requestId })).status, 500);
  t.assert.strictEqual(f.mail.length, 0);
  t.assert.deepStrictEqual(await f.db.all('SELECT id FROM invitations'), []);
  t.assert.deepStrictEqual(await f.db.all("SELECT id FROM auth_events WHERE event = 'invitation_created'"), []);
});

for (const interruption of ['before claim commit', 'after claim commit', 'after send']) {
  test(`interruption ${interruption} remains pending and reissue invalidates the old link`, async t => {
    const f = await fixture(t);
    // The approved request exists before the transaction boundary is replaced
    // and counted: the fixture itself runs inside transactions.
    const requestId = await approvedRequest(f.db, email);
    const transaction = f.db.transaction.bind(f.db);
    let calls = 0;
    f.db.transaction = async fn => {
      const call = ++calls;
      const row = await transaction(async tx => {
        const result = await fn(tx);
        if ((interruption === 'before claim commit' && call === 2) || (interruption === 'after send' && call === 3)) {
          throw new Error('Synthetic interruption before commit');
        }
        return result;
      });
      if (interruption === 'after claim commit' && call === 2) throw new Error('Synthetic interruption after commit');
      return row;
    };
    t.assert.strictEqual((await f.invite(email, undefined, { locale: 'it', request_id: requestId })).status, 500);
    f.db.transaction = transaction;
    const [pending] = await listInvitations(f.db);
    const after = interruption === 'after send';
    t.assert.strictEqual(pending.delivery_status, 'pending');
    t.assert.strictEqual(pending.delivery_attempts, Number(interruption !== 'before claim commit'));
    t.assert.strictEqual(f.mail.length, Number(after));
    const old = after ? tokenFromLink(link(f.mail[0])) : null;
    const options = { mailer: async message => { f.mail.push(message); }, publicUrl };
    await t.assert.rejects(retryInvitation(f.db, pending.id, options), { code: 'INVITATION_DELIVERY_CONFLICT' });
    const replacement = await reissueInvitation(f.db, email, options);
    t.assert.notStrictEqual(replacement.id, pending.id);
    t.assert.strictEqual(replacement.locale, 'it');
    t.assert.strictEqual(replacement.delivery_status, 'sent');
    t.assert.ok((await f.db.get('SELECT revoked_at FROM invitations WHERE id = ?', pending.id)).revoked_at);
    if (old) t.assert.strictEqual((await f.activate(old)).status, 410);
    const token = tokenFromLink(link(f.mail.at(-1)));
    t.assert.strictEqual((await revokeInvitation(f.db, email, null)).id, replacement.id);
    t.assert.strictEqual((await f.activate(token)).status, 410);
    t.assert.deepStrictEqual(await listInvitations(f.db), []);
    const events = await f.db.all('SELECT event, user_id, detail_json FROM auth_events');
    t.assert.ok(events.some(event => event.event === 'invitation_reissued' && event.user_id === null));
    t.assert.ok(events.some(event => event.event === 'invitation_revoked' && event.user_id === null));
    t.assert.ok(events.some(event => event.event === 'invitations_listed' && event.user_id === null));
  });
}

test('acknowledging the notice is recorded apart from acceptance, and only with a published notice', async t => {
  const previous = process.env.PRIVACY_NOTICE_URL;
  const activateForm = (token, extra = {}) => new URLSearchParams({ token, password, confirmation: password, ...extra }).toString();
  const post = (request, token, extra) => request('/api/auth/activate', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin' },
    rawBody: activateForm(token, extra),
  });
  try {
    // With a configured notice, ticking the box writes one informative event.
    process.env.PRIVACY_NOTICE_URL = 'https://example.invalid/notice';
    const withNotice = await fixture(t, { noticeUrl: null });
    const first = await issued(t, withNotice, { locale: 'it' });
    // The form sends back the version it displayed; the event records that one.
    const displayed = approvedPrivacyConfig().notice.version;
    t.assert.strictEqual((await post(withNotice.request, first.token, {
      notice_acknowledged: '1', notice_version: displayed,
    })).status, 303);
    const recorded = await withNotice.db.all("SELECT * FROM auth_events WHERE event = 'privacy_notice_acknowledged'");
    t.assert.strictEqual(recorded.length, 1);
    t.assert.deepStrictEqual(JSON.parse(recorded[0].detail_json), {
      notice_url: 'https://example.invalid/notice', notice_version: approvedPrivacyConfig().notice.version,
      source: 'activation',
    });
    const ackRows = await withNotice.db.all('SELECT * FROM privacy_notice_acknowledgements');
    t.assert.strictEqual(ackRows.length, 1);
    t.assert.strictEqual(ackRows[0].user_id, recorded[0].user_id);
    t.assert.strictEqual(ackRows[0].notice_version, displayed);
    t.assert.strictEqual(ackRows[0].method, 'activation');
    // Acknowledging is not consent and not acceptance of terms: no such event exists.
    t.assert.strictEqual((await withNotice.db.all("SELECT 1 FROM auth_events WHERE event LIKE '%consent%' OR event LIKE '%terms%'")).length, 0);

    // Activation succeeds without ticking: acknowledgement is never enforced.
    const skippedInvite = await withNotice.invite('skipped@example.invalid', undefined, { locale: 'it' });
    t.assert.strictEqual(skippedInvite.status, 201);
    const skippedToken = tokenFromLink(link(withNotice.mail.at(-1)));
    t.assert.strictEqual((await post(withNotice.request, skippedToken)).status, 303);
    t.assert.strictEqual((await withNotice.db.all("SELECT 1 FROM auth_events WHERE event = 'privacy_notice_acknowledged'")).length, 1);
    t.assert.strictEqual((await withNotice.db.all('SELECT id FROM privacy_notice_acknowledgements')).length, 1);

    // Without a published notice no activation happens at all, so nothing is
    // recorded even if the field is posted and the invitation stays pending. The
    // invitation is seeded through the domain function, which is not the gate.
    delete process.env.PRIVACY_NOTICE_URL;
    const withoutNotice = await fixture(t, { noticeUrl: null });
    await createInvitation(withoutNotice.db, 'unpublished@example.invalid', withoutNotice.admin.id, {
      mailer: async message => { withoutNotice.mail.push(message); }, publicUrl, locale: 'it',
    });
    const secondToken = tokenFromLink(link(withoutNotice.mail.at(-1)));
    const blocked = await post(withoutNotice.request, secondToken, { notice_acknowledged: '1' });
    t.assert.strictEqual(blocked.status, 503);
    t.assert.match(blocked.body.toString('utf8'), /data-code="PRIVACY_NOTICE_UNAVAILABLE"/);
    t.assert.strictEqual((await withoutNotice.db.all("SELECT 1 FROM auth_events WHERE event = 'privacy_notice_acknowledged'")).length, 0);
    t.assert.deepStrictEqual(await withoutNotice.db.all('SELECT id FROM privacy_notice_acknowledgements'), []);
    t.assert.deepStrictEqual(await withoutNotice.db.all('SELECT id FROM users WHERE lower(email) = ?', 'unpublished@example.invalid'), []);
    t.assert.strictEqual((await withoutNotice.db.get('SELECT used_at FROM invitations WHERE token_hash IS NOT NULL')).used_at, null);
  } finally {
    if (previous === undefined) delete process.env.PRIVACY_NOTICE_URL;
    else process.env.PRIVACY_NOTICE_URL = previous;
  }
});

test('the activation form carries the displayed notice version and a stale acknowledgement is refused without consuming the invitation', async t => {
  const f = await fixture(t);
  const { token } = await issued(t, f, { locale: 'it' });
  const displayed = approvedPrivacyConfig().notice.version;
  const acknowledge = version => f.request('/api/auth/activate', {
    method: 'POST',
    // The browser sends the recipient's language; the invitation is still
    // unread when a stale acknowledgement is refused, so this is the only
    // source for the error copy.
    headers: {
      'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin',
      'accept-language': 'it-IT,it;q=0.9',
    },
    rawBody: new URLSearchParams({
      token, password, confirmation: password,
      ...(version === undefined ? {} : { notice_version: version }),
      notice_acknowledged: '1',
    }).toString(),
  });
  const page = await f.request(`/attiva?token=${token}`);
  t.assert.strictEqual(page.status, 200);
  t.assert.match(page.body, new RegExp(`<input type="hidden" name="notice_version" value="${displayed}">`));

  // The person opened a page under a version that is no longer current: the
  // submitted answer names the old text, so nothing is recorded or consumed.
  const stale = await acknowledge('0.9-superseded');
  t.assert.strictEqual(stale.status, 409);
  t.assert.match(stale.body.toString('utf8'), /data-code="PRIVACY_NOTICE_CHANGED"/);
  t.assert.match(stale.body.toString('utf8'), /L’informativa privacy è cambiata dopo l’apertura di questa pagina/);
  t.assert.doesNotMatch(stale.body.toString('utf8'), /<form method="post"/);
  t.assert.deepStrictEqual(await f.db.all('SELECT id FROM users WHERE lower(email) = ?', email), []);
  t.assert.deepStrictEqual(await f.db.all('SELECT id FROM sessions WHERE user_id IN (SELECT id FROM users WHERE lower(email) = ?)', email), []);
  t.assert.strictEqual((await f.db.get('SELECT used_at FROM invitations')).used_at, null);
  t.assert.deepStrictEqual(await f.db.all("SELECT id FROM auth_events WHERE event = 'privacy_notice_acknowledged'"), []);
  t.assert.deepStrictEqual(await f.db.all('SELECT id FROM privacy_notice_acknowledgements'), []);

  // A missing version cannot be bound to anything either.
  const missing = await acknowledge(undefined);
  t.assert.strictEqual(missing.status, 409);
  t.assert.match(missing.body.toString('utf8'), /data-code="PRIVACY_NOTICE_CHANGED"/);
  t.assert.strictEqual((await f.db.get('SELECT used_at FROM invitations')).used_at, null);

  // The version the page displayed passes and is recorded exactly.
  t.assert.strictEqual((await acknowledge(displayed)).status, 303);
  const [recorded] = await f.db.all("SELECT detail_json FROM auth_events WHERE event = 'privacy_notice_acknowledged'");
  t.assert.deepStrictEqual(JSON.parse(recorded.detail_json), {
    notice_url: NOTICE_URL, notice_version: displayed, source: 'activation',
  });
  const [ackRow] = await f.db.all('SELECT * FROM privacy_notice_acknowledgements');
  t.assert.strictEqual(ackRow.notice_version, displayed);
  t.assert.strictEqual(ackRow.method, 'activation');
});

async function tableCounts(db) {
  const count = async table => Number((await db.get(`SELECT COUNT(*) AS total FROM ${table}`)).total);
  return {
    users: await count('users'),
    memberships: await count('site_members'),
    sessions: await count('sessions'),
    resets: await count('password_resets'),
    acknowledgements: await count('privacy_notice_acknowledgements'),
    events: await count('auth_events'),
  };
}

test('account-only activation requires live invitations.manage and leaves no partial effects after revocation', async t => {
  const f = await fixture(t);
  const active = await issuedTo(t, f, 'account-only@example.invalid');
  t.assert.strictEqual((await f.db.get('SELECT site_id FROM invitations WHERE id = ?', active.id)).site_id, null);
  const ok = await f.activate(active.token);
  t.assert.strictEqual(ok.status, 200);
  t.assert.ok(ok.headers['set-cookie']);
  const me = await f.request('/api/auth/me', { cookie: ok.headers['set-cookie'].split(';')[0] });
  t.assert.strictEqual(me.status, 200);
  t.assert.strictEqual(me.body.user.email, 'account-only@example.invalid');
  t.assert.deepStrictEqual(await f.db.all('SELECT site_id FROM site_members WHERE user_id = ?', ok.body.user.id), []);

  const staleEmail = 'stale-account-only@example.invalid';
  const stale = await issuedTo(t, f, staleEmail);
  await f.permission('revoke');
  const before = await tableCounts(f.db);
  const mailBefore = f.mail.length;
  const rejected = await f.request('/api/auth/activate', {
    method: 'POST',
    body: {
      token: stale.token, password,
      noticeAcknowledged: true, noticeVersion: approvedPrivacyConfig().notice.version,
    },
  });
  t.assert.strictEqual(rejected.status, 410);
  t.assert.strictEqual(rejected.body.code, 'INVITATION_UNAVAILABLE');
  const generic = await f.activate('A'.repeat(43));
  t.assert.deepStrictEqual({ status: rejected.status, body: rejected.body }, { status: generic.status, body: generic.body });
  const revealed = JSON.stringify(rejected.body);
  for (const fragment of [staleEmail, stale.id, 'permission', 'revoked', 'owner', 'site']) {
    t.assert.ok(!revealed.includes(fragment), `response must not expose ${fragment}`);
  }
  t.assert.deepStrictEqual(await tableCounts(f.db), before);
  t.assert.strictEqual(f.mail.length, mailBefore);
  const row = await f.db.get('SELECT used_at, revoked_at, token_hash FROM invitations WHERE id = ?', stale.id);
  t.assert.strictEqual(row.used_at, null);
  t.assert.strictEqual(row.revoked_at, null);
  t.assert.strictEqual(row.token_hash, tokenHash(stale.token));
  t.assert.deepStrictEqual(await f.db.all('SELECT user_id FROM password_resets'), []);
  t.assert.deepStrictEqual(await f.db.all('SELECT id FROM privacy_notice_acknowledgements'), []);
});

test('site activation is refused without current active owner scope and creates no account or membership', async t => {
  const f = await fixture(t);
  const site = await createSite(f.db, { code: 'AUTH-SITE', name: 'Synthetic authority site' });
  const other = await createSite(f.db, { code: 'AUTH-OTHER', name: 'Synthetic other site' });
  await addSiteOwner(f.db, site.id, f.admin.id);
  await addSiteOwner(f.db, other.id, f.admin.id);
  const address = 'demoted-site-invitee@example.invalid';
  const invite = await issuedTo(t, f, address, { cantiere_id: site.id, role: 'verifier' });
  await f.db.run("UPDATE site_members SET role = 'editor' WHERE site_id = ? AND user_id = ?", site.id, f.admin.id);
  const before = await tableCounts(f.db);
  const mailBefore = f.mail.length;
  const rejected = await f.request('/api/auth/activate', {
    method: 'POST',
    body: {
      token: invite.token, password,
      noticeAcknowledged: true, noticeVersion: approvedPrivacyConfig().notice.version,
    },
  });
  t.assert.strictEqual(rejected.status, 410);
  t.assert.strictEqual(rejected.body.code, 'INVITATION_UNAVAILABLE');
  const generic = await f.activate('A'.repeat(43));
  t.assert.deepStrictEqual({ status: rejected.status, body: rejected.body }, { status: generic.status, body: generic.body });
  const revealed = JSON.stringify(rejected.body);
  for (const fragment of [address, invite.id, 'permission', 'owner', 'site']) {
    t.assert.ok(!revealed.includes(fragment), `response must not expose ${fragment}`);
  }
  t.assert.deepStrictEqual(await tableCounts(f.db), before);
  t.assert.strictEqual(f.mail.length, mailBefore);
  const row = await f.db.get('SELECT used_at, revoked_at, token_hash FROM invitations WHERE id = ?', invite.id);
  t.assert.strictEqual(row.used_at, null);
  t.assert.strictEqual(row.revoked_at, null);
  t.assert.strictEqual(row.token_hash, tokenHash(invite.token));
});

test('disabled or restricted issuers cannot activate or reissue an account-only invitation', async t => {
  for (const status of ['disabled', 'restricted']) {
    const f = await fixture(t);
    const address = `${status}-issuer-invitee@example.invalid`;
    const invite = await issuedTo(t, f, address);
    const statement = status === 'disabled'
      ? 'UPDATE users SET disabled_at = ? WHERE id = ?'
      : 'UPDATE users SET restricted_at = ?, restriction_reason = ? WHERE id = ?';
    const params = status === 'disabled'
      ? [new Date().toISOString(), f.admin.id]
      : [new Date().toISOString(), 'Synthetic authority check', f.admin.id];
    await f.db.run(statement, ...params);
    const before = await tableCounts(f.db);
    const rejected = await f.activate(invite.token);
    t.assert.strictEqual(rejected.status, 410, status);
    t.assert.strictEqual(rejected.body.code, 'INVITATION_UNAVAILABLE', status);
    t.assert.deepStrictEqual(await tableCounts(f.db), before, status);
    const row = await f.db.get('SELECT used_at, revoked_at, token_hash FROM invitations WHERE id = ?', invite.id);
    t.assert.strictEqual(row.used_at, null, status);
    t.assert.strictEqual(row.revoked_at, null, status);
    t.assert.strictEqual(row.token_hash, tokenHash(invite.token), status);

    const sent = [];
    await t.assert.rejects(reissueInvitation(f.db, address, {
      mailer: async message => { sent.push(message); }, publicUrl,
    }), { status: 404, code: 'INVITATION_NOT_FOUND' }, status);
    t.assert.strictEqual(sent.length, 0, status);
    t.assert.strictEqual((await f.db.all('SELECT id FROM invitations')).length, 1, status);
    const after = await f.db.get('SELECT used_at, revoked_at, token_hash, delivery_attempts FROM invitations WHERE id = ?', invite.id);
    t.assert.strictEqual(after.revoked_at, null, status);
    t.assert.strictEqual(after.token_hash, tokenHash(invite.token), status);
    t.assert.strictEqual(after.delivery_attempts, 1, status);
  }
});

test('reissue fails without rotating the token when the issuer lost permission or exact site ownership', async t => {
  {
    const f = await fixture(t);
    const address = 'reissue-permission-gone@example.invalid';
    const invite = await issuedTo(t, f, address);
    await f.permission('revoke');
    const sent = [];
    await t.assert.rejects(reissueInvitation(f.db, address, {
      mailer: async message => { sent.push(message); }, publicUrl,
    }), { status: 404, code: 'INVITATION_NOT_FOUND' });
    t.assert.strictEqual(sent.length, 0);
    t.assert.strictEqual((await f.db.all('SELECT id FROM invitations')).length, 1);
    const row = await f.db.get('SELECT used_at, revoked_at, token_hash, delivery_attempts FROM invitations WHERE id = ?', invite.id);
    t.assert.strictEqual(row.used_at, null);
    t.assert.strictEqual(row.revoked_at, null);
    t.assert.strictEqual(row.token_hash, tokenHash(invite.token));
    t.assert.strictEqual(row.delivery_attempts, 1);
  }
  {
    const f = await fixture(t);
    const site = await createSite(f.db, { code: 'REISSUE-A', name: 'Synthetic reissue site' });
    const other = await createSite(f.db, { code: 'REISSUE-B', name: 'Synthetic other site' });
    await addSiteOwner(f.db, site.id, f.admin.id);
    await addSiteOwner(f.db, other.id, f.admin.id);
    const address = 'reissue-owner-gone@example.invalid';
    const invite = await issuedTo(t, f, address, { cantiere_id: site.id, role: 'viewer' });
    await f.db.run("UPDATE site_members SET role = 'editor' WHERE site_id = ? AND user_id = ?", site.id, f.admin.id);
    const sent = [];
    await t.assert.rejects(reissueInvitation(f.db, invite.id, {
      mailer: async message => { sent.push(message); }, publicUrl,
    }), { status: 404, code: 'INVITATION_NOT_FOUND' });
    t.assert.strictEqual(sent.length, 0);
    t.assert.strictEqual((await f.db.all('SELECT id FROM invitations')).length, 1);
    const row = await f.db.get('SELECT used_at, revoked_at, token_hash, delivery_attempts FROM invitations WHERE id = ?', invite.id);
    t.assert.strictEqual(row.used_at, null);
    t.assert.strictEqual(row.revoked_at, null);
    t.assert.strictEqual(row.token_hash, tokenHash(invite.token));
    t.assert.strictEqual(row.delivery_attempts, 1);
  }
});

test('valid reissue and revoke remain available to the same in-scope site authority', async t => {
  const f = await fixture(t);
  const site = await createSite(f.db, { code: 'REISSUE-KEEP', name: 'Synthetic reissue keep site' });
  await addSiteOwner(f.db, site.id, f.admin.id);
  const invite = await issuedTo(t, f, 'reissue-kept@example.invalid', { cantiere_id: site.id, role: 'viewer' });
  const sent = [];
  const replacement = await reissueInvitation(f.db, invite.id, {
    mailer: async message => { sent.push(message); }, publicUrl,
  });
  t.assert.notStrictEqual(replacement.id, invite.id);
  const replacementRow = await f.db.get('SELECT site_id, site_role, delivery_status FROM invitations WHERE id = ?', replacement.id);
  t.assert.strictEqual(replacementRow.site_id, site.id);
  t.assert.strictEqual(replacementRow.site_role, 'viewer');
  t.assert.strictEqual(replacement.delivery_status, 'sent');
  t.assert.strictEqual(replacementRow.delivery_status, 'sent');
  t.assert.strictEqual(sent.length, 1);
  t.assert.ok((await f.db.get('SELECT revoked_at FROM invitations WHERE id = ?', invite.id)).revoked_at);
  t.assert.strictEqual((await f.activate(invite.token)).status, 410);

  const revokeTarget = await issuedTo(t, f, 'revoke-kept@example.invalid', { cantiere_id: site.id, role: 'editor' });
  const revoked = await f.revoke(revokeTarget.id);
  t.assert.strictEqual(revoked.status, 200);
  t.assert.ok((await f.db.get('SELECT revoked_at FROM invitations WHERE id = ?', revokeTarget.id)).revoked_at);
  t.assert.strictEqual((await f.activate(revokeTarget.token)).status, 410);
});

test('site-bound revoke requires active ownership of that exact site while CLI stays trusted', async t => {
  const f = await fixture(t);
  const siteA = await createSite(f.db, { code: 'REVOKE-A', name: 'Synthetic revoke site A' });
  const siteB = await createSite(f.db, { code: 'REVOKE-B', name: 'Synthetic revoke site B' });
  await addSiteOwner(f.db, siteA.id, f.admin.id);
  const outsiderEmail = 'outsider-admin@example.invalid';
  const outsider = await f.createAccount(outsiderEmail);
  await f.permission('grant', outsiderEmail);
  const outsiderCookie = (await f.login(outsiderEmail, password)).headers['set-cookie'].split(';')[0];
  await addSiteOwner(f.db, siteB.id, outsider.id);

  const accountOnly = await issuedTo(t, f, 'account-only-revoke@example.invalid');
  t.assert.strictEqual((await f.revoke(accountOnly.id, { cookie: outsiderCookie })).status, 200);

  const invite = await issuedTo(t, f, 'site-revoke@example.invalid', { cantiere_id: siteA.id, role: 'viewer' });
  const denied = await f.revoke(invite.id, { cookie: outsiderCookie });
  t.assert.strictEqual(denied.status, 403);
  t.assert.strictEqual((await f.db.get('SELECT revoked_at FROM invitations WHERE id = ?', invite.id)).revoked_at, null);

  await f.db.run("UPDATE site_members SET role = 'editor' WHERE site_id = ? AND user_id = ?", siteA.id, f.admin.id);
  t.assert.strictEqual((await f.revoke(invite.id)).status, 403);
  t.assert.strictEqual((await f.db.get('SELECT revoked_at FROM invitations WHERE id = ?', invite.id)).revoked_at, null);

  await f.permission('revoke');
  const cli = await revokeInvitation(f.db, invite.id, null);
  t.assert.strictEqual(cli.id, invite.id);
  t.assert.ok((await f.db.get('SELECT revoked_at FROM invitations WHERE id = ?', invite.id)).revoked_at);
});

test('a permission revocation committed before activation runs still refuses the stale grant', async t => {
  const f = await fixture(t);
  const site = await createSite(f.db, { code: 'RACE-AUTH', name: 'Synthetic race site' });
  await addSiteOwner(f.db, site.id, f.admin.id);
  const invite = await issuedTo(t, f, 'race-stale@example.invalid', { cantiere_id: site.id, role: 'editor' });
  const invitation = await readInvitation(f.db, invite.token);
  const transaction = f.db.transaction.bind(f.db);
  let intercepted = false, before = null;
  const raced = {
    transaction: async fn => {
      if (!intercepted) {
        intercepted = true;
        await changePermission(f.db, 'revoke', INVITATION_PERMISSION, adminEmail);
        before = await tableCounts(f.db);
      }
      return transaction(fn);
    },
  };
  await t.assert.rejects(activateInvitation(raced, invitation, password, password, {
    ip: '203.0.113.9', userAgent: 'Synthetic authority race',
  }), { status: 410, code: 'INVITATION_UNAVAILABLE' });
  t.assert.strictEqual(intercepted, true);
  t.assert.deepStrictEqual(await tableCounts(f.db), before);
  const row = await f.db.get('SELECT used_at, revoked_at, token_hash FROM invitations WHERE id = ?', invite.id);
  t.assert.strictEqual(row.used_at, null);
  t.assert.strictEqual(row.revoked_at, null);
  t.assert.strictEqual(row.token_hash, tokenHash(invite.token));
});
