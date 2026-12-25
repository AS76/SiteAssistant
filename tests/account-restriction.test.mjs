// H3-4c: reversible user-account restriction marker with operational effect.
// All fixture data and addresses are synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { closeDb, openDb } from '../server/db.mjs';
import { migrate } from '../server/migrations/index.mjs';
import { translatePlaceholders } from '../server/storage/pg.mjs';
import { withSavepoint } from '../server/storage/savepoint.mjs';
import { openSqliteTestDb, openTestDb } from './helpers/db.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';
import { createServer } from '../server/http.mjs';
import {
  canManageInvitations,
  deactivateAccount,
  restrictAccount,
  unrestrictAccount,
} from '../server/admin.mjs';
import {
  authenticate,
  createLoginLimiter,
  hashPassword,
  login,
  reauthenticate,
  tokenHash,
  updateLanguage,
} from '../server/auth.mjs';
import { createWebAuthn } from '../server/webauthn.mjs';
import {
  changePassword,
  confirmPasswordReset,
  forgotPassword,
  readPasswordReset,
  requestSignup,
} from '../server/signup.mjs';
import { activateInvitation, createInvitation, readInvitation, reissueInvitation } from '../server/invitations.mjs';
import { moduleAllowed } from '../server/module-access.mjs';
import { createSite, createSiteForUser, createTask, requireRole } from '../server/repository.mjs';
import { applyTombstone } from '../scripts/erasure-request.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PASSWORD = 'Synthetic-restriction-1!';
const NEW_PASSWORD = 'Synthetic-restriction-new-1!';
const RESET_TOKEN = 'reset-token-abcdefghijklmnopqrstuvwxyz12345';
const INVITE_PUBLIC_URL = 'https://invite.example.invalid';
const RESTRICTION_DETAIL_KEYS = ['source', 'reason', 'changed', 'sessions_revoked', 'password_resets_removed'];

const assertRestrictDetailBounded = (detail, allowed = RESTRICTION_DETAIL_KEYS) => {
  for (const key of Object.keys(detail)) {
    assert.ok(allowed.includes(key), `unexpected detail key: ${key}`);
  }
};

function useEnv(t, name, value) {
  const previous = process.env[name];
  process.env[name] = value;
  t.after(() => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  });
}

async function fixture(t) {
  const database = await openTestDb();
  t.after(database.close);
  return database.db;
}

async function pgliteDatabase() {
  const pg = new PGlite();
  const parsers = { 1184: value => new Date(value).toISOString() };
  const adapt = connection => ({
    kind: 'pg',
    exec: sql => connection.exec(sql),
    all: async (sql, ...values) =>
      (await connection.query(translatePlaceholders(sql), values, { parsers })).rows,
    get: async (sql, ...values) =>
      (await connection.query(translatePlaceholders(sql), values, { parsers })).rows[0],
    run: async (sql, ...values) => ({
      rowCount: (await connection.query(translatePlaceholders(sql), values, { parsers })).affectedRows,
    }),
    isUniqueViolation: error => error.code === '23505',
  });
  const db = {
    ...adapt(pg),
    transaction: fn => pg.transaction(tx => fn({
      ...adapt(tx),
      savepoint: (name, run) => withSavepoint(sql => tx.exec(sql), name, run),
    })),
  };
  await migrate(db, { driver: 'pg', demoSandbox: false });
  return { db, close: () => pg.close() };
}

async function createUser(db, {
  email, demo = false, disabled = false, restricted = false,
} = {}) {
  const id = randomUUID();
  await db.run(`INSERT INTO users
    (id, email, name, password_hash, password_algo, created_at, demo_sandbox, disabled_at, restricted_at, restriction_reason)
    VALUES (?, ?, 'Synthetic user', ?, 'scrypt', ?, ${demo ? 'TRUE' : 'FALSE'}, ?, ?, ?)`,
  id, email, await hashPassword(PASSWORD), new Date().toISOString(),
  disabled ? new Date().toISOString() : null,
  restricted ? new Date().toISOString() : null,
  restricted ? 'Pre-existing restriction' : null);
  return { id, email };
}

async function createTestSite(db, code) {
  const id = randomUUID();
  await db.run('INSERT INTO sites (id, code, name, module_preset, created_at) VALUES (?, ?, ?, ?, ?)',
    id, code, `Site ${code}`, 'minimal', new Date().toISOString());
  return { id, code };
}

const addMember = (db, siteId, userId, role = 'editor') => db.run(
  'INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)', siteId, userId, role);

const moduleGrant = (db, siteId, userId, module = 'tasks', allowed = 1) => db.run(
  `INSERT INTO member_module_access (id, site_id, user_id, module, allowed, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`,
  randomUUID(), siteId, userId, module, allowed, new Date().toISOString(), new Date().toISOString());

const permissionGrant = (db, userId) => db.run(
  `INSERT INTO user_permissions (user_id, permission, granted_at) VALUES (?, 'invitations.manage', ?)`,
  userId, new Date().toISOString());

const addPasswordReset = (db, userId) => db.run(
  'INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES (?, ?, ?)',
  userId, tokenHash(RESET_TOKEN), new Date(Date.now() + 600000).toISOString());

const addCredential = async (db, userId, credentialId = `cred-${randomUUID()}`) => {
  const id = randomUUID();
  await db.run(`INSERT INTO webauthn_credentials
    (id, user_id, credential_id, public_key, sign_count, transports, name, backup_eligible, backup_state, user_verified, created_at)
    VALUES (?, ?, ?, ?, 0, '[]', 'Synthetic passkey', TRUE, FALSE, TRUE, ?)`,
  id, userId, credentialId, Buffer.from([1, 2]), new Date().toISOString());
  return { id, credentialId };
};

const addChallenge = (db, userId, kind = 'authentication', hash = tokenHash('synthetic-challenge')) => db.run(
  `INSERT INTO webauthn_challenges (id, user_id, kind, challenge_hash, expires_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?)`,
  randomUUID(), userId, kind, hash, new Date(Date.now() + 300000).toISOString(), new Date().toISOString());

async function addSession(db, userId, { reauthenticatedAt = null } = {}) {
  const id = randomUUID();
  const token = randomBytes(32).toString('base64url');
  const now = new Date();
  await db.run(`INSERT INTO sessions (id, user_id, token_hash, created_at, expires_at, reauthenticated_at)
    VALUES (?, ?, ?, ?, ?, ?)`, id, userId, tokenHash(token), now.toISOString(),
  new Date(now.getTime() + 600000).toISOString(), reauthenticatedAt);
  return { id, token };
}

async function addInvitation(db, {
  createdBy, email, siteId = null, siteRole = null,
}) {
  const id = randomUUID();
  const token = randomBytes(32).toString('base64url');
  await db.run(`INSERT INTO invitations
    (id, email, token_hash, created_by, created_at, expires_at, site_id, site_role)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  id, email, tokenHash(token), createdBy, new Date().toISOString(),
  new Date(Date.now() + 86400000).toISOString(), siteId, siteRole);
  return { id, token };
}

const signIn = (db, email) => login(db, { email, password: PASSWORD }, {
  ip: '192.0.2.1', userAgent: 'Synthetic restriction test', limiter: createLoginLimiter(),
});
const authWith = (db, token) => authenticate(db, `sa_session=${token}`, { ip: '192.0.2.1' });
const count = async (db, sql, ...params) => Number((await db.get(sql, ...params)).total);
const restrictionEvents = (db, event, outcome = 'success') => db.all(
  'SELECT * FROM auth_events WHERE event = ? AND outcome = ? ORDER BY created_at, id', event, outcome);

// ---------------------------------------------------------------------------
// Migration 119 and the central view filter on SQLite and PGlite.
for (const driver of ['sqlite', 'pglite']) {
  test(`migration 119 adds restriction columns and view filter on ${driver === 'sqlite' ? 'SQLite' : 'PGlite'}`, async t => {
    const database = driver === 'sqlite' ? await openSqliteTestDb() : await pgliteDatabase();
    t.after(database.close);
    const { db } = database;
    const dialect = driver === 'sqlite' ? 'sqlite' : 'pg';
    assert.equal((await db.all("SELECT version FROM schema_migrations WHERE version = '119'")).length, 1);
    assert.equal(await migrate(db, { driver: dialect, demoSandbox: false }), 0);

    const site = await createTestSite(db, 'RST-M1');
    const at = '2026-12-01T10:00:00.000Z';
    const insert = async (email, extra = {}) => {
      const id = randomUUID();
      await db.run(`INSERT INTO users
        (id, email, name, password_hash, password_algo, created_at, disabled_at, restricted_at, restriction_reason)
        VALUES (?, ?, 'Synthetic migration user', 'synthetic', 'scrypt', ?, ?, ?, ?)`,
      id, email, at, extra.disabled_at ?? null, extra.restricted_at ?? null, extra.restriction_reason ?? null);
      await addMember(db, site.id, id, 'editor');
      return id;
    };
    const active = await insert('active@example.invalid');
    const restricted = await insert('restricted@example.invalid',
      { restricted_at: at, restriction_reason: 'Synthetic hold' });
    const disabled = await insert('disabled@example.invalid', { disabled_at: at });
    // Existing data is preserved: the columns are nullable and start empty.
    const plain = await db.get('SELECT restricted_at, restriction_reason FROM users WHERE id = ?', active);
    assert.equal(plain.restricted_at, null);
    assert.equal(plain.restriction_reason, null);
    const stored = await db.get('SELECT restricted_at, restriction_reason FROM users WHERE id = ?', restricted);
    assert.ok(stored.restricted_at);
    assert.equal(stored.restriction_reason, 'Synthetic hold');

    const visible = (await db.all('SELECT user_id FROM accessible_site_members WHERE site_id = ? ORDER BY user_id', site.id))
      .map(row => row.user_id);
    assert.deepEqual(visible, [active]);
    assert.equal(visible.includes(restricted), false);
    assert.equal(visible.includes(disabled), false);
  });
}

// ---------------------------------------------------------------------------
test('restriction blocks password, session, reset and authority while preserving data; unrestrict restores access only', async t => {
  const db = await fixture(t);
  const user = await createUser(db, { email: 'restrict-me@example.invalid' });
  const coOwner = await createUser(db, { email: 'co-owner@example.invalid' });
  const site = await createTestSite(db, 'RST-01');
  await addMember(db, site.id, user.id, 'owner');
  await addMember(db, site.id, coOwner.id, 'owner');
  await moduleGrant(db, site.id, user.id);
  await permissionGrant(db, user.id);
  await addPasswordReset(db, user.id);
  await addCredential(db, user.id);
  const task = await createTask(db, {
    siteId: site.id, title: 'Synthetic restricted business task',
    executor: 'Synthetic user', verifier: 'Synthetic co-owner',
    executor_id: user.id, verifier_id: coOwner.id,
  });
  const passwordBefore = (await db.get('SELECT password_hash FROM users WHERE id = ?', user.id)).password_hash;
  const { token } = await signIn(db, user.email);
  await assert.doesNotReject(authWith(db, token));
  await assert.doesNotReject(readPasswordReset(db, RESET_TOKEN));
  const taskBefore = { ...await db.get('SELECT * FROM tasks WHERE id = ?', task.id) };

  const result = await restrictAccount(db, user.email, '  Safety\n\treview  ');
  assert.equal(result.changed, true);
  assert.equal(result.sessions_revoked, 1);
  assert.equal(result.password_resets_removed, 1);
  assert.ok(result.restricted_at);
  const row = await db.get('SELECT restricted_at, restriction_reason, password_hash FROM users WHERE id = ?', user.id);
  assert.ok(row.restricted_at);
  assert.equal(row.restriction_reason, 'Safety review');
  assert.equal(row.password_hash, passwordBefore);
  // Preserved data: passkey, membership, module grant, permission and business row.
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM webauthn_credentials WHERE user_id = ?', user.id), 1);
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM site_members WHERE user_id = ?', user.id), 1);
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM member_module_access WHERE user_id = ?', user.id), 1);
  assert.equal(await count(db, `SELECT COUNT(*) AS total FROM user_permissions
    WHERE user_id = ? AND permission = 'invitations.manage' AND revoked_at IS NULL`, user.id), 1);
  assert.deepEqual({ ...await db.get('SELECT * FROM tasks WHERE id = ?', task.id) }, taskBefore);
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM password_resets WHERE user_id = ?', user.id), 0);
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM sessions WHERE user_id = ? AND revoked_at IS NULL', user.id), 0);

  await assert.rejects(signIn(db, user.email), { code: 'INVALID_CREDENTIALS' });
  await assert.rejects(authWith(db, token), { code: 'AUTH_REQUIRED' });
  await assert.rejects(readPasswordReset(db, RESET_TOKEN), { code: 'RESET_LINK_EXPIRED' });

  const events = await restrictionEvents(db, 'account.restrict');
  assert.equal(events.length, 1);
  const detail = JSON.parse(events[0].detail_json);
  assertRestrictDetailBounded(detail);
  assert.deepEqual(detail, {
    source: 'cli', reason: 'Safety review', changed: true,
    sessions_revoked: 1, password_resets_removed: 1,
  });
  assert.equal(events[0].detail_json.includes(user.email), false);
  assert.equal(events[0].detail_json.includes('@'), false);
  assert.equal(events[0].detail_json.includes(RESET_TOKEN), false);
  assert.equal(events[0].detail_json.includes(token), false);

  // Direct session injection pins every enforcement path independently of the
  // revoked session: the account marker itself must reject the request.
  const injected = await addSession(db, user.id, { reauthenticatedAt: new Date().toISOString() });
  await assert.rejects(changePassword(db, { id: user.id, session_id: injected.id }, {
    current_password: PASSWORD, new_password: NEW_PASSWORD,
  }, { token: 'synthetic-new-token' }), { code: 'AUTH_REQUIRED' });
  await assert.rejects(reauthenticate(db, {
    id: user.id, email: user.email, session_id: injected.id,
  }, { password: PASSWORD }, { limiter: createLoginLimiter() }), { code: 'REAUTHENTICATION_FAILED' });
  await assert.rejects(updateLanguage(db, user.id, 'it'), { code: 'AUTH_REQUIRED' });
  // The marker hides the membership (F-22): the gate answers as for a site that does not exist.
  await assert.rejects(requireRole(db, site.id, { id: user.id }, ['owner']), { code: 'SITE_NOT_FOUND' });
  assert.equal(await moduleAllowed(db, site.id, { id: user.id }, 'tasks'), false);
  assert.deepEqual(await db.all('SELECT site_id FROM accessible_site_members WHERE user_id = ?', user.id), []);
  assert.equal(await canManageInvitations(db, user.id), false);
  await assert.rejects(createSiteForUser(db, { code: 'RST-NEW', name: 'Synthetic new site' },
    { id: user.id }, { demoSandbox: false }), { code: 'FORBIDDEN' });
  await assert.rejects(createTask(db, {
    siteId: site.id, title: 'Synthetic blocked assignment',
    executor: 'Synthetic user', verifier: 'Synthetic co-owner',
    executor_id: user.id, verifier_id: coOwner.id,
  }), { code: 'VALIDATION_ERROR' });

  // Forgot-password sends nothing; an existing reset row is still refused.
  const mail = [];
  const mailer = async message => { mail.push(message); return { status: 'accepted' }; };
  await forgotPassword(db, user.email, { mailer, publicUrl: INVITE_PUBLIC_URL, language: 'en' });
  assert.equal(mail.length, 0);
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM password_resets WHERE user_id = ?', user.id), 0);
  await addPasswordReset(db, user.id);
  await assert.rejects(readPasswordReset(db, RESET_TOKEN), { code: 'RESET_LINK_EXPIRED' });
  await assert.rejects(confirmPasswordReset(db, RESET_TOKEN, NEW_PASSWORD, NEW_PASSWORD), { code: 'RESET_LINK_EXPIRED' });
  await db.run('DELETE FROM password_resets WHERE user_id = ?', user.id);

  // Restriction is not erasure: every preserved row is still there.
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM tasks WHERE id = ?', task.id), 1);

  // Drop the synthetic injection fixture before unrestrict so the assertion
  // below proves the marker alone never re-creates a usable session.
  await db.run('UPDATE sessions SET revoked_at = ? WHERE id = ?', new Date().toISOString(), injected.id);

  // Unrestrict clears the marker only: no session or reset is recreated.
  const restored = await unrestrictAccount(db, user.email, 'Review complete');
  assert.equal(restored.changed, true);
  assert.equal(restored.restricted_at, null);
  const clear = await db.get('SELECT restricted_at, restriction_reason FROM users WHERE id = ?', user.id);
  assert.equal(clear.restricted_at, null);
  assert.equal(clear.restriction_reason, null);
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM sessions WHERE user_id = ? AND revoked_at IS NULL', user.id), 0);
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM password_resets WHERE user_id = ?', user.id), 0);
  await assert.rejects(authWith(db, token), { code: 'AUTH_REQUIRED' });
  await assert.rejects(authWith(db, injected.token), { code: 'AUTH_REQUIRED' });
  const fresh = await signIn(db, user.email);
  assert.ok(fresh.token);
  await assert.doesNotReject(requireRole(db, site.id, { id: user.id }, ['owner']));
  assert.equal(await moduleAllowed(db, site.id, { id: user.id }, 'tasks'), true);
  assert.equal(await canManageInvitations(db, user.id), true);
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM webauthn_credentials WHERE user_id = ?', user.id), 1);
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM site_members WHERE user_id = ?', user.id), 1);
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM member_module_access WHERE user_id = ?', user.id), 1);
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM tasks WHERE id = ?', task.id), 1);

  const unrestrictEvents = await restrictionEvents(db, 'account.unrestrict');
  assert.equal(unrestrictEvents.length, 1);
  const restoreDetail = JSON.parse(unrestrictEvents[0].detail_json);
  assertRestrictDetailBounded(restoreDetail, ['source', 'reason', 'changed']);
  assert.deepEqual(restoreDetail, { source: 'cli', reason: 'Review complete', changed: true });
  assert.equal(unrestrictEvents[0].detail_json.includes(user.email), false);
});

// ---------------------------------------------------------------------------
test('passkeys are preserved but a restricted account cannot log in, enroll, remove, rename or open a known challenge; unrestrict re-enables them', async t => {
  const db = await fixture(t);
  const user = await createUser(db, { email: 'passkey-restricted@example.invalid' });
  const site = await createTestSite(db, 'RST-02');
  await addMember(db, site.id, user.id, 'editor');
  const credential = await addCredential(db, user.id);
  const webauthn = createWebAuthn(db, {
    rpID: 'example.invalid', origin: 'https://example.invalid',
    registrationOptions: async options => ({ challenge: 'synthetic-registration-challenge', ...options }),
    authenticationOptions: async options => ({ challenge: 'synthetic-authentication-challenge', ...options }),
    verifyAuthentication: async () => ({
      verified: true,
      authenticationInfo: { userVerified: true, newCounter: 1, credentialBackedUp: false },
    }),
  });
  await restrictAccount(db, user.email, 'Passkey review');
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM webauthn_credentials WHERE user_id = ?', user.id), 1);

  // Known email: restricted accounts are treated as unknown, with no credential allow-list.
  const options = await webauthn.loginOptions({ email: user.email });
  const knownChallenge = await db.get('SELECT * FROM webauthn_challenges WHERE id = ?', options.challenge_id);
  assert.equal(knownChallenge.user_id, null);
  assert.ok(knownChallenge.challenge_hash.startsWith('unknown:'));

  // Discoverable passkey login verifies cryptographically, then the locked
  // account check rejects the login before any session is created.
  const discoverable = await webauthn.loginOptions({ discoverable: true });
  const beforeSessions = await count(db, 'SELECT COUNT(*) AS total FROM sessions WHERE user_id = ?', user.id);
  await assert.rejects(webauthn.loginVerify({
    challenge_id: discoverable.challenge_id,
    response: { id: credential.credentialId, response: { userHandle: Buffer.from(user.id).toString('base64url') } },
  }, { ip: '192.0.2.1', userAgent: 'Synthetic passkey test' }), { code: 'INVALID_CREDENTIALS' });
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM sessions WHERE user_id = ?', user.id), beforeSessions);

  // Enrollment and credential management need a valid session and fresh proof;
  // even an injected active session cannot bypass the restricted account check.
  const injected = await addSession(db, user.id, { reauthenticatedAt: new Date().toISOString() });
  const sessionUser = { ...user, session_id: injected.id };
  await assert.rejects(webauthn.registrationOptions(sessionUser), { code: 'AUTH_REQUIRED' });
  await assert.rejects(webauthn.manageCredential(sessionUser, credential.id, { name: 'Renamed' }, {}),
    { code: 'INVALID_CREDENTIALS' });
  await assert.rejects(webauthn.manageCredential(sessionUser, credential.id, null, {}),
    { code: 'INVALID_CREDENTIALS' });

  await unrestrictAccount(db, user.email, 'Passkey review complete');
  const restoredOptions = await webauthn.loginOptions({ email: user.email });
  const restoredChallenge = await db.get('SELECT * FROM webauthn_challenges WHERE id = ?', restoredOptions.challenge_id);
  assert.equal(restoredChallenge.user_id, user.id);
  assert.ok(restoredOptions.allowCredentials.some(item => item.id === credential.credentialId));
  const discoverableAgain = await webauthn.loginOptions({ discoverable: true });
  const signedIn = await webauthn.loginVerify({
    challenge_id: discoverableAgain.challenge_id,
    response: { id: credential.credentialId, response: { userHandle: Buffer.from(user.id).toString('base64url') } },
  }, { ip: '192.0.2.1', userAgent: 'Synthetic passkey test' });
  assert.equal(signedIn.user.id, user.id);
  assert.equal(signedIn.assurance, 'passkey');
});

// ---------------------------------------------------------------------------
test('invitations, signup reservation and activation honour the restriction marker', async t => {
  const db = await fixture(t);
  useEnv(t, 'INVITATIONS_OPEN', '1');
  useEnv(t, 'ACCESS_REQUESTS_OPEN', '1');
  const owner = await createUser(db, { email: 'invite-owner@example.invalid' });
  const coOwner = await createUser(db, { email: 'invite-co-owner@example.invalid' });
  const site = await createTestSite(db, 'RST-03');
  await addMember(db, site.id, owner.id, 'owner');
  await addMember(db, site.id, coOwner.id, 'owner');
  await permissionGrant(db, owner.id);
  const pending = await addInvitation(db, {
    createdBy: owner.id, email: 'invitee@example.invalid', siteId: site.id, siteRole: 'editor',
  });
  const mail = [];
  const mailer = async message => { mail.push(message); return { status: 'accepted' }; };

  await restrictAccount(db, owner.email, 'Invitation review');
  // Pending invitation issued before restriction is not revoked, but the
  // restricted inviter can neither create, reissue nor activate it: no
  // account, membership, session or notice acknowledgement is created.
  await assert.rejects(createInvitation(db, 'new-invite@example.invalid', owner.id, {
    mailer, publicUrl: INVITE_PUBLIC_URL, locale: 'en',
  }), { code: 'FORBIDDEN' });
  await assert.rejects(reissueInvitation(db, 'invitee@example.invalid', {
    mailer, publicUrl: INVITE_PUBLIC_URL,
  }), { code: 'INVITATION_NOT_FOUND' });
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM invitations WHERE email = ?', 'invitee@example.invalid'), 1);
  const invitation = await readInvitation(db, pending.token);
  await assert.rejects(activateInvitation(db, invitation, PASSWORD, PASSWORD, {
    ip: '192.0.2.1', userAgent: 'Synthetic invitation test',
  }), { status: 410, code: 'INVITATION_UNAVAILABLE' });
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM users WHERE lower(email) = ?', 'invitee@example.invalid'), 0);
  assert.equal(await count(db, "SELECT COUNT(*) AS total FROM sessions WHERE user_id IN (SELECT id FROM users WHERE lower(email) = ?)", 'invitee@example.invalid'), 0);
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM auth_events WHERE event IN (\'invitation_used\', \'invitation.used\', \'activation.used\', \'login.success\') AND user_id IN (SELECT id FROM users WHERE lower(email) = ?)', 'invitee@example.invalid'), 0);
  assert.equal((await db.get('SELECT used_at FROM invitations WHERE id = ?', pending.id)).used_at, null);

  // The legacy self-service signup is closed in code even with the hostile
  // flag set above: the restricted identity creates no request row and no mail.
  const ownerMail = [];
  const ownerMailer = async message => { ownerMail.push(message); return { status: 'accepted' }; };
  await assert.rejects(requestSignup(db, owner.email, {
    mailer: ownerMailer, ownerEmail: 'operator@example.invalid', publicUrl: INVITE_PUBLIC_URL,
  }), { status: 403, code: 'ACCESS_REQUESTS_CLOSED' });
  assert.equal(ownerMail.length, 0);
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM signup_requests WHERE lower(email) = ?', owner.email), 0);
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM signup_requests'), 0);
});

// ---------------------------------------------------------------------------
test('restriction validates the reason, refuses demo accounts and audits unknown emails once', async t => {
  const db = await fixture(t);
  const user = await createUser(db, { email: 'reason-check@example.invalid' });
  const demo = await createUser(db, { email: 'demo-restrict@example.invalid', demo: true });

  for (const reason of [undefined, null, '', '   ', '\n\t']) {
    await assert.rejects(restrictAccount(db, user.email, reason), { code: 'REASON_REQUIRED', status: 400 });
    await assert.rejects(unrestrictAccount(db, user.email, reason), { code: 'REASON_REQUIRED', status: 400 });
  }
  assert.equal((await db.get('SELECT restricted_at FROM users WHERE id = ?', user.id)).restricted_at, null);
  assert.equal(await count(db, "SELECT COUNT(*) AS total FROM auth_events WHERE event IN ('account.restrict','account.unrestrict')"), 0);

  await assert.rejects(restrictAccount(db, demo.email, 'Synthetic demo hold'), { code: 'DEMO_ACCOUNT', status: 403 });
  await assert.rejects(unrestrictAccount(db, demo.email, 'Synthetic demo restore'), { code: 'DEMO_ACCOUNT', status: 403 });
  assert.equal((await db.get('SELECT restricted_at FROM users WHERE id = ?', demo.id)).restricted_at, null);
  assert.equal(await count(db, "SELECT COUNT(*) AS total FROM auth_events WHERE event IN ('account.restrict','account.unrestrict')"), 0);

  for (const action of [restrictAccount, unrestrictAccount]) {
    const event = action === restrictAccount ? 'account.restrict' : 'account.unrestrict';
    await assert.rejects(action(db, 'missing-account@example.invalid', 'Synthetic reason'),
      { code: 'USER_NOT_FOUND', status: 404 });
    const failures = await restrictionEvents(db, event, 'failure');
    assert.equal(failures.length, 1);
    assert.deepEqual(JSON.parse(failures[0].detail_json), { source: 'cli', code: 'USER_NOT_FOUND' });
    assert.equal((await restrictionEvents(db, event, 'success')).length, 0);
    assert.ok(!failures[0].detail_json.includes('missing-account@example.invalid'));
  }

  // The reason is flattened and bounded at 200 characters in storage and event.
  const longReason = `  First\n\tline  ${'x'.repeat(260)}`;
  const result = await restrictAccount(db, user.email, longReason);
  assert.equal(result.changed, true);
  const storedReason = (await db.get('SELECT restriction_reason FROM users WHERE id = ?', user.id)).restriction_reason;
  assert.equal(storedReason.length, 200);
  assert.ok(storedReason.startsWith('First line '));
  assert.equal(/[\r\n\t]/.test(storedReason), false);
  const [success] = await restrictionEvents(db, 'account.restrict');
  assert.equal(JSON.parse(success.detail_json).reason, storedReason);
});

// ---------------------------------------------------------------------------
test('last active owner guard includes restricted and disabled co-owners and ignores already restricted targets', async t => {
  const db = await fixture(t);
  const sole = await createUser(db, { email: 'sole-owner@example.invalid' });
  const soleSite = await createTestSite(db, 'RST-L1');
  await addMember(db, soleSite.id, sole.id, 'owner');
  await assert.rejects(restrictAccount(db, sole.email, 'Solo owner hold'), error => {
    assert.equal(error.code, 'LAST_OWNER');
    assert.equal(error.status, 409);
    assert.deepEqual(error.details.sites, ['RST-L1']);
    assert.ok(error.message.includes('RST-L1'));
    return true;
  });
  assert.equal((await db.get('SELECT restricted_at FROM users WHERE id = ?', sole.id)).restricted_at, null);
  assert.equal((await restrictionEvents(db, 'account.restrict')).length, 0);

  const disabledOwner = await createUser(db, { email: 'disabled-owner@example.invalid' });
  const disabledCo = await createUser(db, { email: 'disabled-co-owner@example.invalid', disabled: true });
  const disabledSite = await createTestSite(db, 'RST-L2');
  await addMember(db, disabledSite.id, disabledOwner.id, 'owner');
  await addMember(db, disabledSite.id, disabledCo.id, 'owner');
  await assert.rejects(restrictAccount(db, disabledOwner.email, 'Disabled co-owner'),
    error => error.code === 'LAST_OWNER' && error.details.sites.join() === 'RST-L2');

  const restrictedOwner = await createUser(db, { email: 'restricted-owner@example.invalid' });
  const restrictedCo = await createUser(db, { email: 'restricted-co-owner@example.invalid', restricted: true });
  const restrictedSite = await createTestSite(db, 'RST-L3');
  await addMember(db, restrictedSite.id, restrictedOwner.id, 'owner');
  await addMember(db, restrictedSite.id, restrictedCo.id, 'owner');
  await assert.rejects(restrictAccount(db, restrictedOwner.email, 'Restricted co-owner'),
    error => error.code === 'LAST_OWNER' && error.details.sites.join() === 'RST-L3');

  // Deactivation and tombstone guards also count a restricted co-owner as inactive.
  const guardedOwner = await createUser(db, { email: 'guarded-owner@example.invalid' });
  const guardedCo = await createUser(db, { email: 'guarded-co-owner@example.invalid' });
  const guardedSite = await createTestSite(db, 'RST-L4');
  await addMember(db, guardedSite.id, guardedOwner.id, 'owner');
  await addMember(db, guardedSite.id, guardedCo.id, 'owner');
  await restrictAccount(db, guardedCo.email, 'Co-owner hold');
  await assert.rejects(deactivateAccount(db, guardedOwner.email),
    error => error.code === 'LAST_OWNER' && error.details.sites.join() === 'RST-L4');
  await assert.rejects(applyTombstone(db, guardedOwner.email),
    error => error.code === 'LAST_OWNER' && error.details.sites.join() === 'RST-L4');

  // With an active co-owner restriction is allowed; a repeated rollback is a
  // no-op checked before the guard, even if the co-owner has since become inactive.
  const shared = await createUser(db, { email: 'shared-owner@example.invalid' });
  const co = await createUser(db, { email: 'shared-co-owner@example.invalid' });
  const sharedSite = await createTestSite(db, 'RST-L5');
  await addMember(db, sharedSite.id, shared.id, 'owner');
  await addMember(db, sharedSite.id, co.id, 'owner');
  const first = await restrictAccount(db, shared.email, 'Allowed with co-owner');
  assert.equal(first.changed, true);
  await db.run('UPDATE users SET disabled_at = ? WHERE id = ?', new Date().toISOString(), co.id);
  const repeated = await restrictAccount(db, shared.email, 'Second attempt');
  assert.equal(repeated.changed, false);
  assert.equal(repeated.restricted_at, first.restricted_at);
  assert.equal((await restrictionEvents(db, 'account.restrict')).length, 2); // shared + guardedCo
  const restored = await unrestrictAccount(db, shared.email, 'Restore');
  assert.equal(restored.changed, true);
  const again = await unrestrictAccount(db, shared.email, 'Restore again');
  assert.equal(again.changed, false);
  assert.equal(again.restricted_at, null);
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM auth_events WHERE event = ?', 'account.unrestrict'), 1);
});

// ---------------------------------------------------------------------------
test('stale pre-commit guard read is re-evaluated under the site lock for concurrent owners', async t => {
  const db = await fixture(t);
  const firstOwner = await createUser(db, { email: 'race-restrict-first@example.invalid' });
  const secondOwner = await createUser(db, { email: 'race-restrict-second@example.invalid' });
  const site = await createTestSite(db, 'RST-R1');
  await addMember(db, site.id, firstOwner.id, 'owner');
  await addMember(db, site.id, secondOwner.id, 'owner');

  const winner = await restrictAccount(db, firstOwner.email, 'First owner');
  assert.equal(winner.changed, true);

  const replay = { armed: true, guardReads: 0 };
  const raced = connection => ({
    transaction: fn => connection.transaction(tx => fn({
      ...tx,
      all: (sql, ...params) => {
        if (sql.trimStart().startsWith('SELECT s.code FROM site_members')) {
          replay.guardReads += 1;
          if (replay.armed) {
            replay.armed = false;
            return Promise.resolve([]); // stale pre-commit snapshot
          }
        }
        return tx.all(sql, ...params);
      },
    })),
  });

  await assert.rejects(restrictAccount(raced(db), secondOwner.email, 'Second owner'), error => {
    assert.equal(error.code, 'LAST_OWNER');
    assert.deepEqual(error.details.sites, ['RST-R1']);
    return true;
  });
  assert.equal(replay.armed, false);
  assert.equal(replay.guardReads, 2);
  assert.ok((await db.get('SELECT restricted_at FROM users WHERE id = ?', firstOwner.id)).restricted_at);
  assert.equal((await db.get('SELECT restricted_at FROM users WHERE id = ?', secondOwner.id)).restricted_at, null);
  // Restriction never deletes memberships; only the winner is restricted.
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM site_members WHERE user_id = ?', firstOwner.id), 1);
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM site_members WHERE user_id = ?', secondOwner.id), 1);
  assert.equal(await count(db, "SELECT COUNT(*) AS total FROM auth_events WHERE event = 'account.restrict' AND outcome = 'success'"), 1);
  assert.equal(await count(db, "SELECT COUNT(*) AS total FROM auth_events WHERE event = 'account.restrict' AND outcome = 'failure'"), 0);
});

// ---------------------------------------------------------------------------
test('configuration bypass cannot authenticate a restricted account', async t => {
  const db = await fixture(t);
  const site = await createTestSite(db, 'RST-B1');
  const auth = await authFixture(db, site);
  await restrictAccount(db, auth.users.viewer.email, 'Bypass review');
  const warnings = t.mock.method(console, 'warn', () => {});
  const request = requestListener(createServer(db, {
    authBypassUser: auth.users.viewer.email, allowAuthBypass: true,
  }));
  const result = await request('/api/sites');
  assert.equal(result.status, 401);
  assert.equal(warnings.mock.callCount(), 0);
});

// ---------------------------------------------------------------------------
test('admin CLI parses restrict and unrestrict with reasons, and rejects missing arguments with usage', async t => {
  // Missing arguments fail before opening a database and print the usage text.
  for (const args of [['restrict'], ['restrict', 'owner@example.invalid'], ['unrestrict', 'owner@example.invalid']]) {
    const result = spawnSync(process.execPath, ['server/admin.mjs', ...args], {
      cwd: ROOT, encoding: 'utf8', env: { ...process.env, DB_DRIVER: 'sqlite' },
    });
    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes('Usage: npm run admin --'));
    assert.ok(result.stderr.includes('restrict <email> <reason>'));
    assert.ok(result.stderr.includes('unrestrict <email> <reason>'));
  }

  // Positive end-to-end parsing against a disposable synthetic SQLite file.
  const dir = await mkdtemp(join(tmpdir(), 'sa-restrict-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'app.db');
  const db = await openDb(path, { driver: 'sqlite' });
  try {
    await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
      VALUES (?, ?, 'Synthetic CLI user', 'synthetic', 'scrypt', ?)`,
    randomUUID(), 'cli-restrict@example.invalid', new Date().toISOString());
  } finally {
    await closeDb(db);
  }
  const env = { ...process.env, DB_DRIVER: 'sqlite', DATA_DIR: path };
  const restrict = spawnSync(process.execPath, ['server/admin.mjs', 'restrict', 'cli-restrict@example.invalid', 'CLI', 'reason', 'with spaces'], {
    cwd: ROOT, encoding: 'utf8', env,
  });
  assert.equal(restrict.status, 0, restrict.stderr);
  const restricted = JSON.parse(restrict.stdout);
  assert.equal(restricted.changed, true);
  assert.ok(restricted.restricted_at);
  const unrestricted = spawnSync(process.execPath, ['server/admin.mjs', 'unrestrict', 'cli-restrict@example.invalid', 'CLI restore'], {
    cwd: ROOT, encoding: 'utf8', env,
  });
  assert.equal(unrestricted.status, 0, unrestricted.stderr);
  const cleared = JSON.parse(unrestricted.stdout);
  assert.equal(cleared.changed, true);
  assert.equal(cleared.restricted_at, null);
  const check = await openDb(path, { driver: 'sqlite' });
  try {
    const row = await check.get('SELECT restricted_at, restriction_reason FROM users WHERE lower(email) = ?', 'cli-restrict@example.invalid');
    assert.equal(row.restricted_at, null);
    assert.equal(row.restriction_reason, null);
    const events = await check.all("SELECT event, detail_json FROM auth_events WHERE event IN ('account.restrict','account.unrestrict') ORDER BY created_at, id");
    assert.equal(events.length, 2);
    assert.equal(JSON.parse(events[0].detail_json).reason, 'CLI reason with spaces');
    assert.equal(JSON.parse(events[1].detail_json).reason, 'CLI restore');
  } finally {
    await closeDb(check);
  }
});
