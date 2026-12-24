// Enforcement of the ledger access expiry on the account (F-04 B2).
//
// `users.access_expires_at` carries the expiry copied at activation from the
// ledger request that issued the invitation. These tests prove it is enforced
// at every entry point of the account — password login, session creation and
// session authentication — and that the value copied at activation is the
// ledger's own, while an invitation with no linked request leaves the account
// without an expiry. The negative side is proven as well: a refused login
// writes no session row and no cookie, and a rejected session is never stored.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../server/http.mjs';
import { createSession } from '../server/auth.mjs';
import { createInvitation, reissueInvitation } from '../server/invitations.mjs';
import { changePermission, INVITATION_PERMISSION } from '../server/admin.mjs';
import { createUser } from '../server/create-user.mjs';
import * as governance from '../server/invitation-governance.mjs';
import { isPg, openTestDb } from './helpers/db.mjs';
import { requestListener } from './helpers/auth.mjs';
import { approvedRequest } from './helpers/invitation-ledger.mjs';
import { NOTICE_URL, approvedPrivacyConfig, useNoticeUrl } from './helpers/privacy.mjs';
import { database } from './helpers/procurement.mjs';

const publicUrl = 'https://invite.example.invalid';
const password = 'Synthetic-chosen-password!';
const adminEmail = 'expiry-admin@example.invalid';
const PAST = '2020-01-01T00:00:00.000Z';
const FUTURE = '2099-01-01T00:00:00.000Z';

let ipSeq = 0;
// Every attempt is charged to its source address by the route limiters, so
// each request comes from its own address of the documentation range.
const nextIp = () => `192.0.2.${++ipSeq}`;

function useInvitationsOpen(t) {
  const previous = process.env.INVITATIONS_OPEN;
  process.env.INVITATIONS_OPEN = '1';
  t.after(() => {
    if (previous === undefined) delete process.env.INVITATIONS_OPEN;
    else process.env.INVITATIONS_OPEN = previous;
  });
}

async function openDatabase(t, driver) {
  if (driver === 'pglite') return database(t, 'pg');
  const opened = await openTestDb();
  t.after(opened.close);
  return opened.db;
}

async function fixture(t, db) {
  useInvitationsOpen(t);
  useNoticeUrl(t, NOTICE_URL);
  const mail = [];
  const mailer = async message => {
    mail.push(message);
    return { messageId: `<synthetic-${mail.length}@relay.example.invalid>`, transport: 'relay' };
  };
  const request = requestListener(createServer(db, { mailer, publicUrl, privacyConfig: approvedPrivacyConfig() }));
  const admin = await createUser(db, { email: adminEmail, name: 'Synthetic expiry administrator', password });
  await changePermission(db, 'grant', INVITATION_PERMISSION, adminEmail);
  const cookie = (await request('/api/auth/login', { method: 'POST', body: { email: adminEmail, password } }))
    .headers['set-cookie'].split(';')[0];
  return {
    db, mail, mailer, admin, request,
    account: (email, name = 'Synthetic account') => createUser(db, { email, name, password }),
    login: (email, chosen = password) =>
      request('/api/auth/login', { method: 'POST', body: { email, password: chosen }, ip: nextIp() }),
    emit: body => request('/api/admin/invitations', { method: 'POST', body, cookie, ip: nextIp() }),
    activate: token => request('/api/auth/activate', { method: 'POST', body: { token, password }, ip: nextIp() }),
  };
}

// The activation link carries its bearer in the fragment of the mailed URL.
const tokenFromMail = message => new URLSearchParams(
  new URL(message.text.match(/^https:\/\/\S+$/m)[0]).hash.slice(1)).get('token');
const sessionsOf = async (db, userId) =>
  Number((await db.get('SELECT count(*) AS total FROM sessions WHERE user_id = ?', userId)).total);
const blockedEvents = async (db, userId) => (await db.all(
  "SELECT user_id, outcome FROM auth_events WHERE event = 'login.blocked_access_expired' AND user_id = ?", userId))
  .map(row => [row.user_id, row.outcome]);
const setExpiry = (db, userId, value) => db.run('UPDATE users SET access_expires_at = ? WHERE id = ?', value, userId);

for (const driver of [isPg ? 'postgresql' : 'sqlite', 'pglite']) {
  test(`the ledger access expiry is enforced on the account (${driver})`, async t => {
    const db = await openDatabase(t, driver);
    const f = await fixture(t, db);

    await t.test('a password login with an expired access is refused, audited and opens no session', async () => {
      const email = 'expired-login@example.invalid';
      const user = await f.account(email);
      await setExpiry(db, user.id, PAST);
      const refused = await f.login(email);
      // The answer is the generic one: nothing about the expiry is disclosed.
      assert.equal(refused.status, 401);
      assert.equal(refused.body.code, 'INVALID_CREDENTIALS');
      assert.equal(refused.headers['set-cookie'], undefined);
      assert.equal(await sessionsOf(db, user.id), 0);
      // The refusal is recorded for audit, with the account it concerns.
      assert.deepEqual(await blockedEvents(db, user.id), [[user.id, 'failure']]);
      // A wrong password on the same account is the same refusal, but not an
      // expired access: the audit event is written once and only for the
      // correct credential.
      const wrong = await f.login(email, 'Another-synthetic-password!');
      assert.equal(wrong.status, 401);
      assert.deepEqual(wrong.body, refused.body);
      assert.deepEqual(await blockedEvents(db, user.id), [[user.id, 'failure']]);
      assert.equal(await sessionsOf(db, user.id), 0);
    });

    await t.test('a future or absent expiry does not block the login', async () => {
      const futureEmail = 'future-login@example.invalid';
      const future = await f.account(futureEmail);
      await setExpiry(db, future.id, FUTURE);
      const allowed = await f.login(futureEmail);
      assert.equal(allowed.status, 200);
      assert.match(allowed.headers['set-cookie'], /^sa_session=/);
      assert.equal(await sessionsOf(db, future.id), 1);
      const openEmail = 'open-login@example.invalid';
      const open = await f.account(openEmail);
      const anonymous = await f.login(openEmail);
      assert.equal(anonymous.status, 200);
      assert.equal(await sessionsOf(db, open.id), 1);
      assert.deepEqual(await blockedEvents(db, future.id), []);
      assert.deepEqual(await blockedEvents(db, open.id), []);
    });

    await t.test('a session opened before the expiry stops authenticating once the access expires', async () => {
      for (const [label, initial] of [['absent', null], ['future', FUTURE]]) {
        const email = `session-${label}@example.invalid`;
        const user = await f.account(email);
        if (initial) await setExpiry(db, user.id, initial);
        const login = await f.login(email);
        assert.equal(login.status, 200, label);
        const cookie = login.headers['set-cookie'].split(';')[0];
        assert.equal((await f.request('/api/auth/me', { cookie })).status, 200, label);
        await setExpiry(db, user.id, PAST);
        const refused = await f.request('/api/auth/me', { cookie });
        assert.equal(refused.status, 401, label);
        assert.equal(refused.body.code, 'AUTH_REQUIRED', label);
        // The refusal only reads the session: it is neither revoked nor
        // reported as an expired session.
        const session = await db.get('SELECT revoked_at, expiry_logged_at FROM sessions WHERE user_id = ?', user.id);
        assert.deepEqual({ ...session }, { revoked_at: null, expiry_logged_at: null }, label);
        assert.deepEqual(await db.all("SELECT id FROM auth_events WHERE event = 'session.expired'"), [], label);
      }
    });

    await t.test('activation copies the access expiry of the linked ledger request', async () => {
      const email = 'ledger-activation@example.invalid';
      const requestId = await approvedRequest(db, email);
      const issued = await f.emit({ email, request_id: requestId });
      assert.equal(issued.status, 201);
      const token = tokenFromMail(f.mail.at(-1));
      // The operator records the activation and its access expiry in the
      // ledger before the person activates.
      await governance.recordActivationInvitationRequest(db, requestId, { access_expires_at: FUTURE });
      const ledger = await db.get('SELECT status, access_expires_at FROM invitation_requests WHERE id = ?', requestId);
      assert.equal(ledger.status, 'activated');
      const activated = await f.activate(token);
      assert.equal(activated.status, 200);
      const account = await db.get('SELECT access_expires_at FROM users WHERE id = ?', activated.body.user.id);
      // PostgreSQL returns a Date for the timestamp column, SQLite a string.
      assert.equal(new Date(account.access_expires_at).toISOString(), new Date(ledger.access_expires_at).toISOString());
    });

    await t.test('an expiry recorded after activation is propagated to the existing account', async () => {
      const email = 'late-expiry@example.invalid';
      const requestId = await approvedRequest(db, email);
      const issued = await f.emit({ email, request_id: requestId });
      assert.equal(issued.status, 201);
      const token = tokenFromMail(f.mail.at(-1));
      // The person activates first: the account is created while the ledger
      // has no expiry yet.
      const activated = await f.activate(token);
      assert.equal(activated.status, 200);
      const before = await db.get('SELECT access_expires_at FROM users WHERE id = ?', activated.body.user.id);
      assert.equal(before.access_expires_at, null);
      // The operator records the expiry afterwards: the account follows.
      await governance.recordActivationInvitationRequest(db, requestId, { access_expires_at: FUTURE });
      const after = await db.get('SELECT access_expires_at FROM users WHERE id = ?', activated.body.user.id);
      assert.equal(new Date(after.access_expires_at).toISOString(), new Date(FUTURE).toISOString());
    });

    await t.test('reissuing a ledger-linked invitation keeps the ledger association', async () => {
      const email = 'reissued-ledger@example.invalid';
      const requestId = await approvedRequest(db, email);
      const issued = await f.emit({ email, request_id: requestId });
      assert.equal(issued.status, 201);
      const [original] = await db.all('SELECT id FROM invitations WHERE email = ? AND revoked_at IS NULL', email);
      const ledgerBefore = await db.get('SELECT invitation_id FROM invitation_requests WHERE id = ?', requestId);
      assert.equal(ledgerBefore.invitation_id, original.id);
      const reissued = await reissueInvitation(db, email, { mailer: f.mailer, publicUrl });
      assert.ok(reissued);
      const [replacement] = await db.all('SELECT id FROM invitations WHERE email = ? AND revoked_at IS NULL', email);
      assert.notEqual(replacement.id, original.id);
      const ledgerAfter = await db.get('SELECT invitation_id FROM invitation_requests WHERE id = ?', requestId);
      assert.equal(ledgerAfter.invitation_id, replacement.id);
      // The replacement activates with the ledger expiry, not without it.
      await governance.recordActivationInvitationRequest(db, requestId, { access_expires_at: FUTURE });
      const token = tokenFromMail(f.mail.at(-1));
      const activated = await f.activate(token);
      assert.equal(activated.status, 200);
      const account = await db.get('SELECT access_expires_at FROM users WHERE id = ?', activated.body.user.id);
      assert.equal(new Date(account.access_expires_at).toISOString(), new Date(FUTURE).toISOString());
    });

    await t.test('an invitation with no linked request leaves the account without an expiry', async () => {
      const email = 'direct-activation@example.invalid';
      await createInvitation(db, email, f.admin.id, { mailer: f.mailer, publicUrl });
      const token = tokenFromMail(f.mail.at(-1));
      const [invitation] = await db.all('SELECT id FROM invitations WHERE email = ?', email);
      assert.deepEqual(await db.all('SELECT id FROM invitation_requests WHERE invitation_id = ?', invitation.id), []);
      const activated = await f.activate(token);
      assert.equal(activated.status, 200);
      const account = await db.get('SELECT access_expires_at FROM users WHERE id = ?', activated.body.user.id);
      assert.equal(account.access_expires_at, null);
    });

    await t.test('createSession refuses an expired account row and writes no session', async () => {
      const expired = await f.account('session-guard-expired@example.invalid');
      await setExpiry(db, expired.id, PAST);
      await assert.rejects(db.transaction(async tx => {
        const row = await tx.get('SELECT * FROM users WHERE id = ?', expired.id);
        return createSession(tx, row, { at: new Date(), method: 'password' });
      }), error => {
        assert.equal(error.status, 401);
        assert.equal(error.code, 'INVALID_CREDENTIALS');
        return true;
      });
      assert.equal(await sessionsOf(db, expired.id), 0);
      assert.deepEqual(await db.all("SELECT id FROM auth_events WHERE event = 'login.success' AND user_id = ?", expired.id), []);
      // The same call on an account without an expiry still opens the session:
      // the refusal is about the expiry, not about the call.
      const open = await f.account('session-guard-open@example.invalid');
      const created = await db.transaction(async tx => {
        const row = await tx.get('SELECT * FROM users WHERE id = ?', open.id);
        return createSession(tx, row, { at: new Date(), method: 'password' });
      });
      assert.ok(created.token);
      assert.equal(await sessionsOf(db, open.id), 1);
    });
  });
}
