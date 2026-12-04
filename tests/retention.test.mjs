import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDb, closeDb } from '../server/db.mjs';
import { applyRetention, parseRetentionArgs, planRetention, retentionPolicy } from '../server/retention.mjs';

const daysAgo = days => new Date(Date.now() - days * 86400000).toISOString();

async function temporaryDb(t) {
  const directory = await mkdtemp(join(tmpdir(), 'siteassistant-retention-'));
  const db = await openDb(join(directory, 'app.db'), { driver: 'sqlite' });
  t.after(async () => {
    await closeDb(db);
    await rm(directory, { recursive: true, force: true });
  });
  return db;
}

const insertUser = (db, id = '00000000-0000-4000-8000-000000000001') => db.run(
  'INSERT INTO users (id, email, name, password_hash, password_algo, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  id, 'retention@example.invalid', 'Retention', 'hash', 'scrypt', daysAgo(200));

// expiresDaysAgo is relative to the clock used by planRetention in each test.
const insertInvitation = (db, id, { createdBy, email, now, expiresDaysAgo, createdDaysAgo = expiresDaysAgo + 3, usedDaysAgo, revokedDaysAgo, acceptedDaysAgo }) => {
  const at = days => new Date(now.getTime() - days * 86400000).toISOString();
  return db.run(`INSERT INTO invitations (id, email, token_hash, created_by, created_at, expires_at,
      used_at, revoked_at, delivery_status, acceptance_state, acceptance_phase, acceptance_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  id, email, `${id}-token`.padEnd(43, 'x'), createdBy, at(createdDaysAgo), at(expiresDaysAgo),
  usedDaysAgo === undefined ? null : at(usedDaysAgo),
  revokedDaysAgo === undefined ? null : at(revokedDaysAgo),
  acceptedDaysAgo === undefined ? 'pending' : 'sent',
  acceptedDaysAgo === undefined ? 'pending' : 'accepted',
  acceptedDaysAgo === undefined ? null : 'acceptance',
  acceptedDaysAgo === undefined ? null : at(acceptedDaysAgo));
};

const insertSignupRequest = (db, id, { now, status, requestedDaysAgo, decidedDaysAgo }) => {
  const at = days => new Date(now.getTime() - days * 86400000).toISOString();
  return db.run(`INSERT INTO signup_requests (id, email, decision_token_hash, status, requested_at, decided_at)
    VALUES (?, ?, ?, ?, ?, ?)`,
  id, `${id}@example.invalid`, `${id}-token`.padEnd(64, 'y'), status, at(requestedDaysAgo),
  decidedDaysAgo === undefined ? null : at(decidedDaysAgo));
};

const ids = rows => rows.map(row => row.id).sort();

// Fixtures for the demo-account rules. `now` is explicit so cutoffs and written
// timestamps are exact instead of drifting with the wall clock.
const at = (now, days) => new Date(now.getTime() - days * 86400000).toISOString();

const insertAccount = (db, id, {
  now = new Date(), email = `${id}@example.invalid`, demo = false, createdDaysAgo = 200, disabledDaysAgo,
} = {}) => db.run(
  `INSERT INTO users (id, email, name, password_hash, password_algo, created_at, demo_sandbox, disabled_at)
    VALUES (?, ?, ?, 'hash', 'scrypt', ?, ${demo ? 'TRUE' : 'FALSE'}, ?)`,
  id, email, `Account ${id}`, at(now, createdDaysAgo),
  disabledDaysAgo === undefined ? null : at(now, disabledDaysAgo));

const insertLogin = (db, id, userId, { now, daysAgo }) => db.run(
  `INSERT INTO auth_events (id, user_id, event, outcome, detail_json, created_at)
    VALUES (?, ?, 'login.success', 'success', '{}', ?)`, id, userId, at(now, daysAgo));

const insertSession = (db, id, userId, { now, createdDaysAgo, expiresDaysAgo, revokedDaysAgo }) => db.run(
  `INSERT INTO sessions (id, user_id, token_hash, created_at, expires_at, revoked_at)
    VALUES (?, ?, ?, ?, ?, ?)`,
  id, userId, `${id}-token`.padEnd(64, 's'), at(now, createdDaysAgo), at(now, expiresDaysAgo),
  revokedDaysAgo === undefined ? null : at(now, revokedDaysAgo));

const insertSite = (db, id, now) => db.run(
  'INSERT INTO sites (id, code, name, created_at) VALUES (?, ?, ?, ?)', id, id, `Site ${id}`, at(now, 300));

const addMember = (db, siteId, userId, role = 'editor') => db.run(
  'INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)', siteId, userId, role);

const userRow = (db, id) => db.get(
  'SELECT disabled_at, demo_sandbox FROM users WHERE id = ?', id);


test('retention is dry-run by default and deletes only eligible rows when applied', async t => {
  const db = await temporaryDb(t);
  const userId = '00000000-0000-4000-8000-000000000001';
  await insertUser(db, userId);
  await db.run(`INSERT INTO sessions (id, user_id, token_hash, created_at, expires_at, revoked_at)
    VALUES (?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?)`, 's1', userId, 'a'.repeat(64), daysAgo(40), daysAgo(33), null,
  's2', userId, 'b'.repeat(64), daysAgo(10), daysAgo(1), null);
  await db.run(`INSERT INTO auth_events (id, user_id, event, outcome, detail_json, created_at) VALUES
    (?, ?, 'old', 'success', '{}', ?), (?, ?, 'new', 'success', '{}', ?)`,
  'e1', userId, daysAgo(100), 'e2', userId, daysAgo(10));
  // The pending request is recent: the new pending rule must keep it here.
  await db.run(`INSERT INTO signup_requests (id, email, decision_token_hash, status, requested_at, decided_at)
    VALUES (?, ?, ?, 'rejected', ?, ?), (?, ?, ?, 'pending', ?, NULL)`,
  'r1', 'old@example.invalid', 'c'.repeat(64), daysAgo(60), daysAgo(40),
  'r2', 'pending@example.invalid', 'd'.repeat(64), daysAgo(3));
  const policy = retentionPolicy({});
  const plan = await planRetention(db, { policy });
  assert.deepEqual(plan.counts, {
    expiredSessions: 1, authEvents: 1, closedSignupRequests: 1, expiredInvitations: 0, pendingSignupRequests: 0,
    demoAccountsToDisable: 0, demoAccountsProtected: 0, demoAccountsPendingDeletion: 0,
  });
  assert.match(plan.blocked.authEvents, /append-only/);
  const dry = await applyRetention(db, plan);
  assert.equal(dry.applied, false);
  assert.equal((await db.get('SELECT COUNT(*) AS total FROM sessions')).total, 2);
  const applied = await applyRetention(db, plan, { apply: true });
  assert.equal(applied.applied, true);
  assert.deepEqual(applied.deleted, {
    expiredSessions: 1, authEvents: 0, closedSignupRequests: 1, expiredInvitations: 0, pendingSignupRequests: 0,
  });
  assert.equal((await db.get('SELECT COUNT(*) AS total FROM sessions')).total, 1);
  assert.equal((await db.get('SELECT COUNT(*) AS total FROM auth_events')).total, 2);
  assert.equal((await db.get('SELECT COUNT(*) AS total FROM signup_requests')).total, 1);
  assert.equal((await db.get('SELECT status FROM signup_requests')).status, 'pending');
});

test('expired invitations and never-decided signup requests are purged after their cutoff', async t => {
  const db = await temporaryDb(t);
  const userId = '00000000-0000-4000-8000-000000000002';
  const now = new Date('2026-06-15T12:00:00.000Z');
  await insertUser(db, userId);
  await insertInvitation(db, 'i-old-unused', {
    createdBy: userId, email: 'unused@example.invalid', now, expiresDaysAgo: 8,
  });
  await insertInvitation(db, 'i-recent-unused', {
    createdBy: userId, email: 'recent@example.invalid', now, expiresDaysAgo: 1,
  });
  // The transport accepted the message (acceptance_state = 'accepted'), but nobody
  // ever used the invitation: it is an abandoned row, not history.
  await insertInvitation(db, 'i-sent-never-used', {
    createdBy: userId, email: 'accepted@example.invalid', now, expiresDaysAgo: 9, acceptedDaysAgo: 9,
  });
  await insertInvitation(db, 'i-revoked', {
    createdBy: userId, email: 'revoked@example.invalid', now, expiresDaysAgo: 9, revokedDaysAgo: 8,
  });
  await insertInvitation(db, 'i-used', {
    createdBy: userId, email: 'used@example.invalid', now, expiresDaysAgo: 9, usedDaysAgo: 10,
  });
  await insertSignupRequest(db, 's-pending-old', { now, status: 'pending', requestedDaysAgo: 8 });
  await insertSignupRequest(db, 's-pending-recent', { now, status: 'pending', requestedDaysAgo: 1 });
  // Decided requests follow the existing rule (decided_at), not the pending one.
  await insertSignupRequest(db, 's-decided-stale', { now, status: 'approved', requestedDaysAgo: 60, decidedDaysAgo: 31 });
  await insertSignupRequest(db, 's-decided-recent', { now, status: 'rejected', requestedDaysAgo: 60, decidedDaysAgo: 5 });

  const policy = retentionPolicy({});
  const plan = await planRetention(db, { now, policy });
  assert.equal(plan.cutoffs.invitations, '2026-06-08T12:00:00.000Z');
  assert.equal(plan.cutoffs.pendingSignupRequests, '2026-06-08T12:00:00.000Z');
  assert.equal(plan.counts.expiredInvitations, 2);
  assert.equal(plan.counts.pendingSignupRequests, 1);
  assert.equal(plan.counts.closedSignupRequests, 1);

  const dry = await applyRetention(db, plan);
  assert.equal(dry.applied, false);
  assert.equal(dry.deleted, undefined);
  assert.equal((await db.get('SELECT COUNT(*) AS total FROM invitations')).total, 5);
  assert.equal((await db.get('SELECT COUNT(*) AS total FROM signup_requests')).total, 4);

  const applied = await applyRetention(db, plan, { apply: true });
  assert.deepEqual(applied.deleted, {
    expiredSessions: 0, authEvents: 0, closedSignupRequests: 1, expiredInvitations: 2, pendingSignupRequests: 1,
  });
  assert.deepEqual(ids(await db.all('SELECT id FROM invitations')), ['i-recent-unused', 'i-revoked', 'i-used']);
  assert.deepEqual(ids(await db.all('SELECT id FROM signup_requests')), ['s-decided-recent', 's-pending-recent']);
});

test('invitation and pending signup windows come from the environment with a safe default', async t => {
  assert.equal(retentionPolicy({}).expiredInvitationsDays, 7);
  assert.equal(retentionPolicy({}).pendingSignupRequestsDays, 7);
  assert.equal(retentionPolicy({ RETENTION_EXPIRED_INVITATIONS_DAYS: '3' }).expiredInvitationsDays, 3);
  assert.equal(retentionPolicy({ RETENTION_PENDING_SIGNUP_REQUESTS_DAYS: '2' }).pendingSignupRequestsDays, 2);
  for (const invalid of ['0', '-5', '1.5', 'abc', '']) {
    assert.equal(retentionPolicy({ RETENTION_EXPIRED_INVITATIONS_DAYS: invalid }).expiredInvitationsDays, 7);
    assert.equal(retentionPolicy({ RETENTION_PENDING_SIGNUP_REQUESTS_DAYS: invalid }).pendingSignupRequestsDays, 7);
  }

  const db = await temporaryDb(t);
  const now = new Date('2026-06-15T12:00:00.000Z');
  const overridden = retentionPolicy({
    RETENTION_EXPIRED_INVITATIONS_DAYS: '3',
    RETENTION_PENDING_SIGNUP_REQUESTS_DAYS: '2',
  });
  const plan = await planRetention(db, { now, policy: overridden });
  assert.equal(plan.cutoffs.invitations, '2026-06-12T12:00:00.000Z');
  assert.equal(plan.cutoffs.pendingSignupRequests, '2026-06-13T12:00:00.000Z');
  assert.deepEqual(plan.counts, {
    expiredSessions: 0, authEvents: 0, closedSignupRequests: 0, expiredInvitations: 0, pendingSignupRequests: 0,
    demoAccountsToDisable: 0, demoAccountsProtected: 0, demoAccountsPendingDeletion: 0,
  });
  const defaulted = await planRetention(db, { now, policy: retentionPolicy({}) });
  assert.equal(defaulted.cutoffs.invitations, '2026-06-08T12:00:00.000Z');
  assert.equal(defaulted.cutoffs.pendingSignupRequests, '2026-06-08T12:00:00.000Z');
});

test('apply requires explicit confirmation and threshold values are bounded', () => {
  assert.throws(() => parseRetentionArgs(['--apply']), /confirm/i);
  assert.deepEqual(parseRetentionArgs([]), { apply: false });
  assert.equal(retentionPolicy({ RETENTION_AUTH_EVENTS_DAYS: '0' }).authEventsDays, 90);
  assert.equal(retentionPolicy({ RETENTION_AUTH_EVENTS_DAYS: '42' }).authEventsDays, 42);
});

test('inactive demo accounts are disabled with their sessions revoked; active, non-demo and protected stay', async t => {
  const db = await temporaryDb(t);
  const now = new Date('2026-06-15T12:00:00.000Z');

  // 40 days without a successful login: a candidate.
  await insertAccount(db, 'demo-idle', { now, demo: true, createdDaysAgo: 400 });
  await insertLogin(db, 'login-idle', 'demo-idle', { now, daysAgo: 40 });
  await insertSession(db, 'session-idle-live', 'demo-idle', { now, createdDaysAgo: 40, expiresDaysAgo: -33 });
  // Revoked eight days ago: the new revocation must not rewrite it.
  await insertSession(db, 'session-idle-revoked', 'demo-idle', {
    now, createdDaysAgo: 45, expiresDaysAgo: 38, revokedDaysAgo: 8,
  });

  // Logged in three days ago: still in use, even though the account is old.
  await insertAccount(db, 'demo-active', { now, demo: true, createdDaysAgo: 400 });
  await insertLogin(db, 'login-active', 'demo-active', { now, daysAgo: 3 });
  await insertSession(db, 'session-active', 'demo-active', { now, createdDaysAgo: 3, expiresDaysAgo: -4 });

  // Never logged in: the creation time is the activity anchor.
  await insertAccount(db, 'demo-never', { now, demo: true, createdDaysAgo: 40 });
  await insertSession(db, 'session-never', 'demo-never', { now, createdDaysAgo: 40, expiresDaysAgo: -33 });

  // Non-demo accounts are out of scope however long they are inactive.
  await insertAccount(db, 'regular-idle', { now, createdDaysAgo: 400 });
  await insertLogin(db, 'login-regular', 'regular-idle', { now, daysAgo: 100 });
  await insertSession(db, 'session-regular', 'regular-idle', { now, createdDaysAgo: 100, expiresDaysAgo: -93 });

  // Already disabled ten days ago: a run must not write again, session included.
  await insertAccount(db, 'demo-disabled', { now, demo: true, createdDaysAgo: 400, disabledDaysAgo: 10 });
  await insertLogin(db, 'login-disabled', 'demo-disabled', { now, daysAgo: 100 });
  await insertSession(db, 'session-disabled', 'demo-disabled', { now, createdDaysAgo: 100, expiresDaysAgo: -93 });

  // Sole owner of a site: protected even when inactive.
  await insertSite(db, 'site-solo', now);
  await insertAccount(db, 'demo-solo-owner', { now, demo: true, createdDaysAgo: 400 });
  await insertLogin(db, 'login-solo-owner', 'demo-solo-owner', { now, daysAgo: 40 });
  await addMember(db, 'site-solo', 'demo-solo-owner', 'owner');
  await insertSession(db, 'session-solo-owner', 'demo-solo-owner', { now, createdDaysAgo: 40, expiresDaysAgo: -33 });

  // Owner of a site also administered by another owner: not the last owner.
  await insertSite(db, 'site-shared', now);
  await insertAccount(db, 'demo-shared-owner', { now, demo: true, createdDaysAgo: 400 });
  await insertLogin(db, 'login-shared-owner', 'demo-shared-owner', { now, daysAgo: 40 });
  await addMember(db, 'site-shared', 'demo-shared-owner', 'owner');
  await addMember(db, 'site-shared', 'regular-idle', 'owner');
  await insertSession(db, 'session-shared-owner', 'demo-shared-owner', {
    now, createdDaysAgo: 40, expiresDaysAgo: -33,
  });

  // Disabled seventy days ago: past the 60-day grace, counted only.
  await insertAccount(db, 'demo-grace', { now, demo: true, createdDaysAgo: 400, disabledDaysAgo: 70 });

  const policy = retentionPolicy({});
  const plan = await planRetention(db, { now, policy });
  assert.equal(plan.cutoffs.demoAccountInactivity, '2026-05-16T12:00:00.000Z');
  assert.equal(plan.cutoffs.demoAccountDeletion, '2026-04-16T12:00:00.000Z');
  assert.equal(plan.counts.demoAccountsToDisable, 3);
  assert.equal(plan.counts.demoAccountsProtected, 1);
  assert.equal(plan.counts.demoAccountsPendingDeletion, 1);
  assert.match(plan.blocked.demoAccountDeletion, /no deletion/);

  const dry = await applyRetention(db, plan);
  assert.equal(dry.applied, false);
  assert.equal(dry.deactivated, undefined);
  assert.equal((await userRow(db, 'demo-idle')).disabled_at, null);
  assert.equal((await db.get("SELECT revoked_at FROM sessions WHERE id = 'session-idle-live'")).revoked_at, null);

  const applied = await applyRetention(db, plan, { apply: true, now });
  assert.equal(applied.applied, true);
  assert.deepEqual(applied.deactivated, { accounts: 3, sessionsRevoked: 3 });
  assert.deepEqual(applied.deleted, {
    expiredSessions: 0, authEvents: 0, closedSignupRequests: 0, expiredInvitations: 0, pendingSignupRequests: 0,
  });

  const disabledAt = async id => (await userRow(db, id)).disabled_at;
  for (const id of ['demo-idle', 'demo-never', 'demo-shared-owner']) {
    assert.equal(await disabledAt(id), '2026-06-15T12:00:00.000Z');
  }
  for (const id of ['demo-active', 'regular-idle', 'demo-solo-owner']) {
    assert.equal(await disabledAt(id), null);
  }
  assert.equal(await disabledAt('demo-disabled'), '2026-06-05T12:00:00.000Z');
  assert.equal(await disabledAt('demo-grace'), '2026-04-06T12:00:00.000Z');

  const revokedAt = async id => (await db.get('SELECT revoked_at FROM sessions WHERE id = ?', id)).revoked_at;
  for (const id of ['session-idle-live', 'session-never', 'session-shared-owner']) {
    assert.equal(await revokedAt(id), '2026-06-15T12:00:00.000Z');
  }
  assert.equal(await revokedAt('session-idle-revoked'), '2026-06-07T12:00:00.000Z');
  for (const id of ['session-active', 'session-regular', 'session-disabled', 'session-solo-owner']) {
    assert.equal(await revokedAt(id), null);
  }

  // No account was removed: the deletion slice is not implemented here.
  assert.equal(Number((await db.get('SELECT COUNT(*) AS total FROM users')).total), 8);

  // A second run finds nothing to do and writes nothing.
  const second = await planRetention(db, { now, policy });
  assert.equal(second.counts.demoAccountsToDisable, 0);
  assert.equal(second.counts.demoAccountsProtected, 1);
  assert.equal(second.counts.demoAccountsPendingDeletion, 1);
  const reapplied = await applyRetention(db, second, { apply: true, now });
  assert.deepEqual(reapplied.deactivated, { accounts: 0, sessionsRevoked: 0 });
  assert.equal((await userRow(db, 'demo-idle')).disabled_at, '2026-06-15T12:00:00.000Z');
});

test('demo accounts past the deletion grace are counted, never deleted', async t => {
  const db = await temporaryDb(t);
  const now = new Date('2026-06-15T12:00:00.000Z');
  await insertAccount(db, 'demo-grace-old', { now, demo: true, disabledDaysAgo: 70 });
  await insertAccount(db, 'demo-grace-recent', { now, demo: true, disabledDaysAgo: 59 });

  const plan = await planRetention(db, { now, policy: retentionPolicy({}) });
  assert.equal(plan.counts.demoAccountsPendingDeletion, 1);
  assert.equal(plan.counts.demoAccountsToDisable, 0);

  const applied = await applyRetention(db, plan, { apply: true, now });
  assert.deepEqual(applied.deactivated, { accounts: 0, sessionsRevoked: 0 });
  assert.equal(Number((await db.get('SELECT COUNT(*) AS total FROM users')).total), 2);
  assert.equal((await userRow(db, 'demo-grace-old')).disabled_at, '2026-04-06T12:00:00.000Z');
});

test('demo account windows come from the environment with a safe default', async t => {
  assert.equal(retentionPolicy({}).demoAccountInactiveDays, 30);
  assert.equal(retentionPolicy({}).demoAccountDeletionGraceDays, 60);
  assert.equal(retentionPolicy({ RETENTION_DEMO_ACCOUNT_INACTIVE_DAYS: '45' }).demoAccountInactiveDays, 45);
  assert.equal(retentionPolicy({ RETENTION_DEMO_ACCOUNT_DELETION_GRACE_DAYS: '90' }).demoAccountDeletionGraceDays, 90);
  for (const invalid of ['0', '-5', '1.5', 'abc', '']) {
    assert.equal(retentionPolicy({ RETENTION_DEMO_ACCOUNT_INACTIVE_DAYS: invalid }).demoAccountInactiveDays, 30);
    const grace = retentionPolicy({ RETENTION_DEMO_ACCOUNT_DELETION_GRACE_DAYS: invalid });
    assert.equal(grace.demoAccountDeletionGraceDays, 60);
  }
  const db = await temporaryDb(t);
  const now = new Date('2026-06-15T12:00:00.000Z');
  const plan = await planRetention(db, {
    now,
    policy: retentionPolicy({
      RETENTION_DEMO_ACCOUNT_INACTIVE_DAYS: '10',
      RETENTION_DEMO_ACCOUNT_DELETION_GRACE_DAYS: '20',
    }),
  });
  assert.equal(plan.cutoffs.demoAccountInactivity, '2026-06-05T12:00:00.000Z');
  assert.equal(plan.cutoffs.demoAccountDeletion, '2026-05-26T12:00:00.000Z');
});

test('inactive owners who would leave a site without an enabled owner are all protected', async t => {
  const db = await temporaryDb(t);
  const now = new Date('2026-06-15T12:00:00.000Z');

  // Two inactive owners on the same site: each one sees the other as an owner, so a
  // per-account "is it the only owner" test would disable both and leave the site
  // with no administrator. Neither may be disabled.
  await insertSite(db, 'site-co-owned', now);
  for (const id of ['demo-co-a', 'demo-co-b']) {
    await insertAccount(db, id, { now, demo: true, createdDaysAgo: 400 });
    await insertLogin(db, `login-${id}`, id, { now, daysAgo: 40 });
    await addMember(db, 'site-co-owned', id, 'owner');
  }

  // One inactive owner whose only co-owner is already disabled: disabling it would
  // also leave the site without an enabled administrator.
  await insertSite(db, 'site-half-owned', now);
  await insertAccount(db, 'demo-half-active', { now, demo: true, createdDaysAgo: 400 });
  await insertLogin(db, 'login-half-active', 'demo-half-active', { now, daysAgo: 40 });
  await addMember(db, 'site-half-owned', 'demo-half-active', 'owner');
  await insertAccount(db, 'demo-half-off', { now, demo: true, createdDaysAgo: 400, disabledDaysAgo: 20 });
  await addMember(db, 'site-half-owned', 'demo-half-off', 'owner');

  // Control: an inactive owner whose co-owner stays enabled is not protected.
  await insertSite(db, 'site-staffed', now);
  await insertAccount(db, 'demo-staffed', { now, demo: true, createdDaysAgo: 400 });
  await insertLogin(db, 'login-staffed', 'demo-staffed', { now, daysAgo: 40 });
  await addMember(db, 'site-staffed', 'demo-staffed', 'owner');
  await insertAccount(db, 'regular-boss', { now, createdDaysAgo: 400 });
  await insertLogin(db, 'login-boss', 'regular-boss', { now, daysAgo: 2 });
  await addMember(db, 'site-staffed', 'regular-boss', 'owner');

  const policy = retentionPolicy({});
  const plan = await planRetention(db, { now, policy });
  assert.equal(plan.counts.demoAccountsProtected, 3);
  assert.equal(plan.counts.demoAccountsToDisable, 1);

  const applied = await applyRetention(db, plan, { apply: true, now });
  assert.equal(applied.deactivated.accounts, 1);

  const disabled = async id => Boolean((await db.get('SELECT disabled_at FROM users WHERE id = ?', id)).disabled_at);
  assert.equal(await disabled('demo-co-a'), false);
  assert.equal(await disabled('demo-co-b'), false);
  assert.equal(await disabled('demo-half-active'), false);
  assert.equal(await disabled('demo-staffed'), true);
});
