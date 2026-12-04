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
