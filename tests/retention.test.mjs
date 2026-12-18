import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDb, closeDb } from '../server/db.mjs';
import { RepositoryError } from '../server/repository.mjs';
import {
  AccountDeletionBlockedError, applyRetention, createRetentionHold, deleteDeactivatedAccount, parseRetentionArgs,
  planRetention, pruneAuthEvents, retentionPolicy, revokeRetentionHold,
} from '../server/retention.mjs';
import { runRetentionJob } from '../scripts/retention-cleanup.mjs';
import { parseAccountDeletionArgs } from '../scripts/retention-account-delete.mjs';
import { recomputePurchaseOrder } from '../server/purchase-orders.mjs';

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

const insertChallenge = (db, id, { now, expiresAt, usedAt = null, userId = null, kind = 'authentication' }) => db.run(
  `INSERT INTO webauthn_challenges (id, user_id, kind, challenge_hash, expires_at, used_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`,
  id, userId, kind, `synthetic-challenge-${id}`, expiresAt, usedAt, now.toISOString());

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
    expiredSessions: 1, expiredWebauthnChallenges: 0, authEvents: 1, authEventsHeld: 0, auditEvents: 0, auditEventsHeld: 0, assistantUsage: 0, assistantUsageHeld: 0,
    closedSignupRequests: 1, expiredInvitations: 0,
    pendingSignupRequests: 0,
    demoAccountsToDisable: 0, demoAccountsProtected: 0, demoAccountsPendingDeletion: 0,
  });
  const dry = await applyRetention(db, plan);
  assert.equal(dry.applied, false);
  assert.equal((await db.get('SELECT COUNT(*) AS total FROM sessions')).total, 2);
  assert.equal((await db.get('SELECT COUNT(*) AS total FROM auth_events')).total, 2);
  const applied = await applyRetention(db, plan, { apply: true });
  assert.equal(applied.applied, true);
  assert.deepEqual(applied.deleted, {
    expiredSessions: 1, expiredWebauthnChallenges: 0, authEvents: 1, auditEvents: 0, assistantUsage: 0,
    closedSignupRequests: 1,
    expiredInvitations: 0, pendingSignupRequests: 0,
  });
  assert.equal((await db.get('SELECT COUNT(*) AS total FROM sessions')).total, 1);
  assert.equal((await db.get('SELECT COUNT(*) AS total FROM auth_events')).total, 1);
  assert.equal((await db.get('SELECT COUNT(*) AS total FROM signup_requests')).total, 1);
  assert.equal((await db.get('SELECT status FROM signup_requests')).status, 'pending');
});

test('expired invitations and never-decided signup requests are purged after their cutoff', async t => {
  const db = await temporaryDb(t);
  const userId = '00000000-0000-4000-8000-000000000002';
  const now = new Date('2026-06-15T12:00:00.000Z');
  await insertUser(db, userId);
  await insertInvitation(db, 'i-old-unused', {
    createdBy: userId, email: 'unused@example.invalid', now, expiresDaysAgo: 31,
  });
  await insertInvitation(db, 'i-recent-unused', {
    createdBy: userId, email: 'recent@example.invalid', now, expiresDaysAgo: 1,
  });
  // The transport accepted the message (acceptance_state = 'accepted'), but nobody
  // ever used the invitation: it is an abandoned row, not history.
  await insertInvitation(db, 'i-sent-never-used', {
    createdBy: userId, email: 'accepted@example.invalid', now, expiresDaysAgo: 32, acceptedDaysAgo: 32,
  });
  await insertInvitation(db, 'i-revoked', {
    createdBy: userId, email: 'revoked@example.invalid', now, expiresDaysAgo: 32, revokedDaysAgo: 8,
  });
  await insertInvitation(db, 'i-used', {
    createdBy: userId, email: 'used@example.invalid', now, expiresDaysAgo: 32, usedDaysAgo: 10,
  });
  await insertSignupRequest(db, 's-pending-old', { now, status: 'pending', requestedDaysAgo: 8 });
  await insertSignupRequest(db, 's-pending-recent', { now, status: 'pending', requestedDaysAgo: 1 });
  // Decided requests follow the existing rule (decided_at), not the pending one.
  await insertSignupRequest(db, 's-decided-stale', { now, status: 'approved', requestedDaysAgo: 60, decidedDaysAgo: 31 });
  await insertSignupRequest(db, 's-decided-recent', { now, status: 'rejected', requestedDaysAgo: 60, decidedDaysAgo: 5 });

  const policy = retentionPolicy({});
  const plan = await planRetention(db, { now, policy });
  assert.equal(plan.cutoffs.invitations, '2026-05-16T12:00:00.000Z');
  assert.equal(plan.cutoffs.pendingSignupRequests, '2026-06-08T12:00:00.000Z');
  assert.equal(plan.counts.expiredInvitations, 2);
  assert.equal(plan.counts.pendingSignupRequests, 1);
  assert.equal(plan.counts.closedSignupRequests, 1);

  const dry = await applyRetention(db, plan);
  assert.equal(dry.applied, false);
  assert.equal(dry.deleted, null);
  assert.equal((await db.get('SELECT COUNT(*) AS total FROM invitations')).total, 5);
  assert.equal((await db.get('SELECT COUNT(*) AS total FROM signup_requests')).total, 4);

  const applied = await applyRetention(db, plan, { apply: true });
  assert.deepEqual(applied.deleted, {
    expiredSessions: 0, expiredWebauthnChallenges: 0, authEvents: 0, auditEvents: 0, assistantUsage: 0,
    closedSignupRequests: 1,
    expiredInvitations: 2, pendingSignupRequests: 1,
  });
  assert.deepEqual(ids(await db.all('SELECT id FROM invitations')), ['i-recent-unused', 'i-revoked', 'i-used']);
  assert.deepEqual(ids(await db.all('SELECT id FROM signup_requests')), ['s-decided-recent', 's-pending-recent']);
});

test('invitation and pending signup windows come from the environment with a safe default', async t => {
  assert.equal(retentionPolicy({}).expiredInvitationsDays, 30);
  assert.equal(retentionPolicy({}).pendingSignupRequestsDays, 7);
  assert.equal(retentionPolicy({ RETENTION_EXPIRED_INVITATIONS_DAYS: '3' }).expiredInvitationsDays, 3);
  assert.equal(retentionPolicy({ RETENTION_PENDING_SIGNUP_REQUESTS_DAYS: '2' }).pendingSignupRequestsDays, 2);
  for (const invalid of ['0', '-5', '1.5', 'abc', '']) {
    assert.equal(retentionPolicy({ RETENTION_EXPIRED_INVITATIONS_DAYS: invalid }).expiredInvitationsDays, 30);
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
    expiredSessions: 0, expiredWebauthnChallenges: 0, authEvents: 0, authEventsHeld: 0, auditEvents: 0, auditEventsHeld: 0, assistantUsage: 0, assistantUsageHeld: 0,
    closedSignupRequests: 0, expiredInvitations: 0,
    pendingSignupRequests: 0,
    demoAccountsToDisable: 0, demoAccountsProtected: 0, demoAccountsPendingDeletion: 0,
  });
  const defaulted = await planRetention(db, { now, policy: retentionPolicy({}) });
  assert.equal(defaulted.cutoffs.invitations, '2026-05-16T12:00:00.000Z');
  assert.equal(defaulted.cutoffs.pendingSignupRequests, '2026-06-08T12:00:00.000Z');
});

test('expired WebAuthn challenges are counted on the fixed reference clock and dry-run preserves rows', async t => {
  const db = await temporaryDb(t);
  const now = new Date('2026-06-15T12:00:00.000Z');
  const shift = ms => new Date(now.getTime() + ms).toISOString();
  await insertUser(db, '00000000-0000-4000-8000-000000000011');
  const userId = '00000000-0000-4000-8000-000000000011';

  // (a) expired, unused
  await insertChallenge(db, 'wa-expired-unused', { now, userId, expiresAt: shift(-60000) });
  // (b) expired, used (still expired: no column makes it claimable)
  await insertChallenge(db, 'wa-expired-used', {
    now, userId, expiresAt: shift(-60000), usedAt: shift(-90000), kind: 'registration',
  });
  // (c) exactly at the reference instant: already unusable because consume needs expires_at > now
  await insertChallenge(db, 'wa-exact-now', { now, expiresAt: now.toISOString() });
  // (d) unexpired but used: must be preserved
  await insertChallenge(db, 'wa-unexpired-used', { now, expiresAt: shift(60000), usedAt: shift(-30000) });
  // (e) unexpired unused: must be preserved
  await insertChallenge(db, 'wa-unexpired-unused', { now, expiresAt: shift(60000) });

  const statements = [];
  const run = db.run.bind(db);
  db.run = async (sql, ...params) => { statements.push(sql); return run(sql, ...params); };

  const policy = retentionPolicy({});
  const plan = await planRetention(db, { now, policy });
  assert.equal(plan.cutoffs.webauthnChallenges, now.toISOString());
  assert.equal(plan.counts.expiredWebauthnChallenges, 3);
  assert.equal(plan.limits.expiredWebauthnChallenges, 10000);
  assert.equal(plan.exceeded.expiredWebauthnChallenges, undefined);
  assert.equal(JSON.stringify(plan).includes('wa-'), false);
  assert.equal(JSON.stringify(plan).includes('synthetic-challenge-'), false);

  const logs = [];
  const dry = await applyRetention(db, plan, { now, log: entry => logs.push(entry) });
  assert.equal(dry.applied, false);
  assert.equal(dry.deleted, null);
  assert.deepEqual(logs.find(entry => entry.step === 'expiredWebauthnChallenges'), {
    step: 'expiredWebauthnChallenges', planned: 3, deleted: 0, applied: false,
    skipped: 'dry-run', at: now.toISOString(),
  });
  assert.equal(statements.some(sql => /^\s*DELETE\b/i.test(sql)), false);
  assert.deepEqual(ids(await db.all('SELECT id FROM webauthn_challenges')), [
    'wa-exact-now', 'wa-expired-unused', 'wa-expired-used', 'wa-unexpired-unused', 'wa-unexpired-used',
  ]);
});

test('applied retention deletes exactly expired WebAuthn challenges and leaves accounts untouched', async t => {
  const db = await temporaryDb(t);
  const now = new Date('2026-06-15T12:00:00.000Z');
  const shift = ms => new Date(now.getTime() + ms).toISOString();
  const userId = '00000000-0000-4000-8000-000000000012';
  await insertUser(db, userId);
  const beforeUser = await db.get('SELECT * FROM users WHERE id = ?', userId);
  await insertChallenge(db, 'wa-expired-unused', { now, userId, expiresAt: shift(-60000) });
  await insertChallenge(db, 'wa-expired-used', {
    now, userId, expiresAt: shift(-60000), usedAt: shift(-90000), kind: 'registration',
  });
  await insertChallenge(db, 'wa-unexpired-used', { now, userId, expiresAt: shift(60000), usedAt: shift(-30000) });
  await insertChallenge(db, 'wa-unexpired-unused', { now, expiresAt: shift(60000) });

  const policy = retentionPolicy({});
  const plan = await planRetention(db, { now, policy });
  assert.equal(plan.counts.expiredWebauthnChallenges, 2);

  const logs = [];
  const applied = await applyRetention(db, plan, { apply: true, now, log: entry => logs.push(entry) });
  assert.equal(applied.applied, true);
  assert.equal(applied.deleted.expiredWebauthnChallenges, 2);
  const entry = logs.find(entry => entry.step === 'expiredWebauthnChallenges');
  assert.deepEqual(entry, {
    step: 'expiredWebauthnChallenges', planned: 2, deleted: 2, applied: true, skipped: null, at: now.toISOString(),
  });
  assert.equal(JSON.stringify(entry).includes('synthetic-challenge-'), false);
  assert.equal(JSON.stringify(entry).includes(userId), false);
  assert.deepEqual(ids(await db.all('SELECT id FROM webauthn_challenges')), [
    'wa-unexpired-unused', 'wa-unexpired-used',
  ]);
  const unexpiredUsed = await db.get(
    "SELECT challenge_hash, used_at, expires_at FROM webauthn_challenges WHERE id = 'wa-unexpired-used'");
  assert.equal(unexpiredUsed.challenge_hash, 'synthetic-challenge-wa-unexpired-used');
  assert.equal(unexpiredUsed.used_at, shift(-30000));
  assert.equal(unexpiredUsed.expires_at, shift(60000));
  assert.deepEqual(await db.get('SELECT * FROM users WHERE id = ?', userId), beforeUser);
});

test('expired WebAuthn challenge cap skips apply and re-planning reproduces eligibility', async t => {
  assert.equal(retentionPolicy({}).maxExpiredWebauthnChallenges, 10000);
  assert.equal(retentionPolicy({ RETENTION_MAX_EXPIRED_WEBAUTHN_CHALLENGES: '2' }).maxExpiredWebauthnChallenges, 2);
  for (const invalid of ['0', '-5', '1.5', 'abc', '']) {
    assert.equal(retentionPolicy({ RETENTION_MAX_EXPIRED_WEBAUTHN_CHALLENGES: invalid }).maxExpiredWebauthnChallenges, 10000);
  }

  const db = await temporaryDb(t);
  const now = new Date('2026-06-15T12:00:00.000Z');
  const expiredAt = new Date(now.getTime() - 60000).toISOString();
  await insertChallenge(db, 'wa-cap-a', { now, expiresAt: expiredAt });
  await insertChallenge(db, 'wa-cap-b', { now, expiresAt: expiredAt });
  const policy = retentionPolicy({ RETENTION_MAX_EXPIRED_WEBAUTHN_CHALLENGES: '1' });
  const plan = await planRetention(db, { now, policy });
  assert.equal(plan.counts.expiredWebauthnChallenges, 2);
  assert.equal(plan.limits.expiredWebauthnChallenges, 1);
  assert.deepEqual(plan.exceeded.expiredWebauthnChallenges, { planned: 2, limit: 1 });

  const logs = [];
  const applied = await applyRetention(db, plan, { apply: true, now, log: entry => logs.push(entry) });
  assert.equal(applied.deleted.expiredWebauthnChallenges, 0);
  assert.deepEqual(applied.skipped, ['expiredWebauthnChallenges']);
  assert.deepEqual(logs.find(entry => entry.step === 'expiredWebauthnChallenges'), {
    step: 'expiredWebauthnChallenges', planned: 2, deleted: 0, applied: false,
    skipped: 'threshold-exceeded', at: now.toISOString(),
  });
  assert.deepEqual(ids(await db.all('SELECT id FROM webauthn_challenges')), ['wa-cap-a', 'wa-cap-b']);

  const replanned = await planRetention(db, { now, policy });
  assert.equal(replanned.counts.expiredWebauthnChallenges, 2);
  assert.deepEqual(replanned.exceeded.expiredWebauthnChallenges, { planned: 2, limit: 1 });
});

test('expired WebAuthn challenge cap is rechecked inside the apply transaction', async t => {
  const db = await temporaryDb(t);
  const now = new Date('2026-06-15T12:00:00.000Z');
  const expiredAt = new Date(now.getTime() - 60000).toISOString();
  await insertChallenge(db, 'wa-race-a', { now, expiresAt: expiredAt });
  const policy = retentionPolicy({ RETENTION_MAX_EXPIRED_WEBAUTHN_CHALLENGES: '1' });
  const plan = await planRetention(db, { now, policy });
  assert.equal(plan.counts.expiredWebauthnChallenges, 1);
  assert.equal(plan.exceeded.expiredWebauthnChallenges, undefined);

  // A second expired row appears between plan and apply: the in-transaction
  // recount sees two rows over the declared limit and leaves both untouched.
  await insertChallenge(db, 'wa-race-b', { now, expiresAt: expiredAt });
  const logs = [];
  const applied = await applyRetention(db, plan, { apply: true, now, log: entry => logs.push(entry) });
  assert.equal(applied.deleted.expiredWebauthnChallenges, 0);
  assert.deepEqual(applied.skipped, ['expiredWebauthnChallenges']);
  assert.deepEqual(logs.find(entry => entry.step === 'expiredWebauthnChallenges'), {
    step: 'expiredWebauthnChallenges', planned: 1, deleted: 0, applied: false,
    skipped: 'threshold-exceeded', at: now.toISOString(),
  });
  assert.deepEqual(ids(await db.all('SELECT id FROM webauthn_challenges')), ['wa-race-a', 'wa-race-b']);
});

test('legal holds exclude only covered rows from plan/apply; expiry and revocation restore eligibility; idempotency keys stay untouched', async t => {
  const db = await temporaryDb(t);
  const now = new Date('2026-06-15T12:00:00.000Z');
  await insertSite(db, 'site-hold-a', now);
  await insertSite(db, 'site-hold-b', now);
  const insertAudit = (id, site, days) => db.run(`INSERT INTO audit_events
    (id, site_id, entity_type, entity_id, action, at, actor, changes)
    VALUES (?, ?, 'hse_event', ?, 'create', ?, 'actor', '{}')`, id, site, id, at(now, days));
  const insertUsage = (id, site, days) => db.run(`INSERT INTO assistant_usage
    (id, site_id, user_id, requested_at, model, reason) VALUES (?, ?, 'user-1', ?, 'model-a', 'test')`,
  id, site, at(now, days));
  await insertAudit('audit-a', 'site-hold-a', 400);
  await insertAudit('audit-b', 'site-hold-b', 400);
  await insertUsage('usage-a', 'site-hold-a', 100);
  await insertUsage('usage-b', 'site-hold-b', 100);
  await db.run(`INSERT INTO idempotency_keys (key, route, request_hash, status, body, created_at)
    VALUES ('idem-hold', '/api/old', ?, 200, '{}', ?)`, 'h'.repeat(64), at(now, 1000));

  const holdA = await createRetentionHold(db, {
    category: 'audit_events', siteId: 'site-hold-a', reason: 'open dispute',
    legalBasis: 'defence of rights', owner: 'owner@example.invalid',
    reviewAt: at(now, -7), expiresAt: at(now, -30), now,
  });
  await createRetentionHold(db, {
    category: 'assistant_usage', siteId: 'site-hold-a', reason: 'open dispute',
    legalBasis: 'defence of rights', owner: 'owner@example.invalid',
    reviewAt: at(now, -7), expiresAt: at(now, -30), now,
  });
  assert.equal(holdA.category, 'audit_events');
  assert.equal(holdA.siteId, 'site-hold-a');
  const plan = await planRetention(db, { now, policy: retentionPolicy({}) });
  // at(now, 400) is old; at(now, 100) is usage-old. Site A is held, site B is eligible.
  assert.equal(plan.counts.auditEvents, 1);
  assert.equal(plan.counts.auditEventsHeld, 1);
  assert.equal(plan.counts.assistantUsage, 1);
  assert.equal(plan.counts.assistantUsageHeld, 1);
  const applied = await applyRetention(db, plan, { apply: true, now });
  assert.equal(applied.deleted.auditEvents, 1);
  assert.equal(applied.deleted.assistantUsage, 1);
  assert.deepEqual(ids(await db.all('SELECT id FROM audit_events')), ['audit-a']);
  assert.deepEqual(ids(await db.all('SELECT id FROM assistant_usage')), ['usage-a']);
  assert.deepEqual(ids(await db.all('SELECT key AS id FROM idempotency_keys')), ['idem-hold']);

  // Expired hold no longer protects; the site-A category hold still active below.
  await insertAudit('audit-b2', 'site-hold-b', 500);
  await insertUsage('usage-b2', 'site-hold-b', 200);
  await createRetentionHold(db, {
    category: 'audit_events', siteId: 'site-hold-b', reason: 'short hold',
    legalBasis: 'defence of rights', owner: 'owner@example.invalid',
    reviewAt: at(now, 0), expiresAt: at(now, -1), now,
  });
  // A hold revoked before the run is ignored as well.
  const revoked = await createRetentionHold(db, {
    category: 'assistant_usage', siteId: 'site-hold-b', reason: 'revoked',
    legalBasis: 'defence of rights', owner: 'owner@example.invalid',
    reviewAt: at(now, -1), expiresAt: at(now, -30), now,
  });
  await revokeRetentionHold(db, revoked.id, { reason: 'no longer needed', now });
  const later = new Date(now.getTime() + 2 * 86400000);
  const plan2 = await planRetention(db, { now: later, policy: retentionPolicy({}) });
  assert.equal(plan2.counts.auditEvents, 1); // audit-b2: its hold has expired
  assert.equal(plan2.counts.auditEventsHeld, 1); // audit-a: site A hold still active
  assert.equal(plan2.counts.assistantUsage, 1); // usage-b2: revoked hold ignored
  assert.equal(plan2.counts.assistantUsageHeld, 1);
  const applied2 = await applyRetention(db, plan2, { apply: true, now: later });
  assert.equal(applied2.deleted.auditEvents, 1);
  assert.equal(applied2.deleted.assistantUsage, 1);
  assert.deepEqual(ids(await db.all('SELECT id FROM audit_events')), ['audit-a']);
  assert.deepEqual(ids(await db.all('SELECT id FROM assistant_usage')), ['usage-a']);
  assert.deepEqual(ids(await db.all('SELECT key AS id FROM idempotency_keys')), ['idem-hold']);

  // Missing mandatory hold fields fail closed.
  await assert.rejects(() => createRetentionHold(db, {
    category: 'audit_events', siteId: null, reason: '', legalBasis: 'basis', owner: 'owner',
    reviewAt: at(now, -1), expiresAt: at(now, -30), now,
  }), /reason|mandatory|required/i);
});

test('category-wide holds inserted after planning protect every site in both categories at apply time', async t => {
  const db = await temporaryDb(t);
  const now = new Date('2026-06-15T12:00:00.000Z');
  await insertSite(db, 'site-global-a', now);
  await insertSite(db, 'site-global-b', now);
  for (const site of ['site-global-a', 'site-global-b']) {
    await db.run(`INSERT INTO audit_events (id, site_id, entity_type, entity_id, action, at, actor, changes)
      VALUES (?, ?, 'hse_event', ?, 'create', ?, 'actor', '{}')`, `audit-${site}`, site, site, at(now, 400));
    await db.run(`INSERT INTO assistant_usage (id, site_id, user_id, requested_at, model, reason)
      VALUES (?, ?, 'user-1', ?, 'model-a', 'test')`, `usage-${site}`, site, at(now, 100));
  }
  const policy = retentionPolicy({});
  const plan = await planRetention(db, { now, policy });
  assert.equal(plan.counts.auditEvents, 2);
  assert.equal(plan.counts.auditEventsHeld, 0);
  assert.equal(plan.counts.assistantUsage, 2);
  assert.equal(plan.counts.assistantUsageHeld, 0);

  // Planning did not see these holds. Apply must nevertheless enumerate the
  // candidates again with its own reference instant and preserve both sites.
  for (const category of ['audit_events', 'assistant_usage']) {
    await createRetentionHold(db, {
      category, siteId: null, reason: 'category-wide pending review', legalBasis: 'defence of rights',
      owner: 'owner@example.invalid', reviewAt: at(now, -7), expiresAt: at(now, -30), now,
    });
  }
  const applied = await applyRetention(db, plan, { apply: true, now });
  assert.equal(applied.deleted.auditEvents, 0);
  assert.equal(applied.deleted.assistantUsage, 0);
  assert.deepEqual(ids(await db.all('SELECT id FROM audit_events')), ['audit-site-global-a', 'audit-site-global-b']);
  assert.deepEqual(ids(await db.all('SELECT id FROM assistant_usage')), ['usage-site-global-a', 'usage-site-global-b']);
  assert.equal((await db.get('SELECT COUNT(*) AS total FROM retention_legal_holds')).total, 2);

  const replanned = await planRetention(db, { now, policy });
  assert.equal(replanned.counts.auditEvents, 0);
  assert.equal(replanned.counts.auditEventsHeld, 2);
  assert.equal(replanned.counts.assistantUsage, 0);
  assert.equal(replanned.counts.assistantUsageHeld, 2);
});

test('legal hold validation rejects bad category, text, dates and site, and revocation is single-shot', async t => {
  const db = await temporaryDb(t);
  const now = new Date('2026-06-15T12:00:00.000Z');
  await insertSite(db, 'site-validation', now);
  const valid = {
    category: 'audit_events', siteId: 'site-validation', reason: 'pending dispute',
    legalBasis: 'defence of rights', owner: 'owner@example.invalid',
    reviewAt: at(now, -7), expiresAt: at(now, -30), now,
  };
  const invalid = [
    { category: 'auth_events' },
    { reason: ' ' },
    { legalBasis: '' },
    { owner: null },
    { reason: 'r'.repeat(2001) },
    { legalBasis: 'b'.repeat(2001) },
    { owner: 'o'.repeat(321) },
    { reviewAt: undefined },
    { expiresAt: undefined },
    { reviewAt: 'not-a-date' },
    { expiresAt: 'not-a-date' },
    { reviewAt: at(now, 1) },
    { expiresAt: now.toISOString() },
    { reviewAt: at(now, -31) },
    { siteId: ' ' },
    { siteId: 'site-does-not-exist' },
  ];
  for (const patch of invalid) {
    await assert.rejects(() => createRetentionHold(db, { ...valid, ...patch }),
      error => error instanceof RepositoryError, `expected rejection for ${JSON.stringify(patch)}`);
  }
  assert.equal((await db.get('SELECT COUNT(*) AS total FROM retention_legal_holds')).total, 0);

  const hold = await createRetentionHold(db, valid);
  assert.match(hold.id, /^[0-9a-f-]{36}$/);
  assert.equal(hold.category, 'audit_events');
  assert.equal(hold.siteId, 'site-validation');
  assert.equal(hold.createdAt, now.toISOString());
  assert.equal(hold.reviewAt, valid.reviewAt);
  assert.equal(hold.expiresAt, valid.expiresAt);
  assert.equal(hold.revokedAt, null);
  await assert.rejects(() => revokeRetentionHold(db, hold.id, { reason: ' ', now }),
    error => error instanceof RepositoryError && error.status === 400);
  assert.deepEqual(await revokeRetentionHold(db, hold.id, { reason: 'matter closed', now }),
    { id: hold.id, revokedAt: now.toISOString() });
  await assert.rejects(() => revokeRetentionHold(db, hold.id, { reason: 'again', now }),
    error => error instanceof RepositoryError && error.status === 409);
  await assert.rejects(() => revokeRetentionHold(db, randomUUID(), { reason: 'missing', now }),
    error => error instanceof RepositoryError && error.status === 404);
});

test('audit and usage categories growing over their limits between plan and apply are skipped independently', async t => {
  const db = await temporaryDb(t);
  const now = new Date('2026-06-15T12:00:00.000Z');
  await insertSite(db, 'site-category-cap', now);
  const insertAudit = id => db.run(`INSERT INTO audit_events
    (id, site_id, entity_type, entity_id, action, at, actor, changes)
    VALUES (?, 'site-category-cap', 'hse_event', ?, 'create', ?, 'actor', '{}')`, id, id, at(now, 400));
  const insertUsage = id => db.run(`INSERT INTO assistant_usage
    (id, site_id, user_id, requested_at, model, reason)
    VALUES (?, 'site-category-cap', 'user-1', ?, 'model-a', 'test')`, id, at(now, 100));
  await insertAudit('audit-cap-a');
  await insertUsage('usage-cap-a');
  const policy = retentionPolicy({ RETENTION_MAX_AUDIT_EVENTS: '1', RETENTION_MAX_ASSISTANT_USAGE: '1' });
  const plan = await planRetention(db, { now, policy });
  assert.equal(plan.limits.auditEvents, 1);
  assert.equal(plan.limits.assistantUsage, 1);
  assert.equal(plan.exceeded.auditEvents, undefined);
  assert.equal(plan.exceeded.assistantUsage, undefined);

  await insertAudit('audit-cap-b');
  await insertUsage('usage-cap-b');
  const applied = await applyRetention(db, plan, { apply: true, now });
  assert.equal(applied.deleted.auditEvents, 0);
  assert.equal(applied.deleted.assistantUsage, 0);
  assert.deepEqual(applied.skipped, ['auditEvents', 'assistantUsage']);
  assert.deepEqual(ids(await db.all('SELECT id FROM audit_events')), ['audit-cap-a', 'audit-cap-b']);
  assert.deepEqual(ids(await db.all('SELECT id FROM assistant_usage')), ['usage-cap-a', 'usage-cap-b']);

  const replanned = await planRetention(db, { now, policy });
  assert.deepEqual(replanned.exceeded.auditEvents, { planned: 2, limit: 1 });
  assert.deepEqual(replanned.exceeded.assistantUsage, { planned: 2, limit: 1 });
  const dry = await applyRetention(db, replanned, { now });
  assert.equal(dry.applied, false);
  assert.equal(dry.steps.find(entry => entry.step === 'auditEvents').skipped, 'threshold-exceeded');
  assert.equal(dry.steps.find(entry => entry.step === 'assistantUsage').skipped, 'threshold-exceeded');
  assert.deepEqual(ids(await db.all('SELECT id FROM audit_events')), ['audit-cap-a', 'audit-cap-b']);
  assert.deepEqual(ids(await db.all('SELECT id FROM assistant_usage')), ['usage-cap-a', 'usage-cap-b']);
});

test('audit cap is re-evaluated atomically when a hold is revoked before the DELETE snapshot', async t => {
  const db = await temporaryDb(t);
  const now = new Date('2026-06-15T12:00:00.000Z');
  await insertSite(db, 'site-audit-race', now);
  for (const id of ['audit-race-a', 'audit-race-b']) {
    await db.run(`INSERT INTO audit_events (id, site_id, entity_type, entity_id, action, at, actor, changes)
      VALUES (?, 'site-audit-race', 'hse_event', ?, 'create', ?, 'actor', '{}')`, id, id, at(now, 400));
  }
  const hold = await createRetentionHold(db, {
    category: 'audit_events', siteId: 'site-audit-race', reason: 'pending dispute',
    legalBasis: 'defence of rights', owner: 'owner@example.invalid',
    reviewAt: at(now, -7), expiresAt: at(now, -30), now,
  });
  const policy = retentionPolicy({ RETENTION_MAX_AUDIT_EVENTS: '1' });
  const plan = await planRetention(db, { now, policy });
  assert.equal(plan.counts.auditEvents, 0);
  assert.equal(plan.counts.auditEventsHeld, 2);
  assert.equal(plan.exceeded.auditEvents, undefined);

  let revocations = 0;
  const raced = {
    kind: 'sqlite',
    all: (...args) => db.all(...args),
    get: (...args) => db.get(...args),
    run: (...args) => db.run(...args),
    transaction: fn => db.transaction(async tx => fn({
      ...tx,
      run: async (sql, ...params) => {
        if (/^\s*DELETE FROM audit_events\b/i.test(sql)) {
          const result = await tx.run(`UPDATE retention_legal_holds
            SET revoked_at = ?, revocation_reason = 'synthetic retention race'
            WHERE id = ? AND revoked_at IS NULL`, now.toISOString(), hold.id);
          assert.equal(Number(result.rowCount), 1);
          revocations += 1;
        }
        return tx.run(sql, ...params);
      },
    })),
  };
  const applied = await applyRetention(raced, plan, { apply: true, now });
  assert.equal(revocations, 1);
  assert.equal(applied.deleted.auditEvents, 0);
  assert.equal(applied.steps.find(entry => entry.step === 'auditEvents').skipped, 'threshold-exceeded');
  assert.deepEqual(ids(await db.all('SELECT id FROM audit_events')), ['audit-race-a', 'audit-race-b']);
});

test('explicit apply deletes only old eligible audit and usage rows; dry-run and idempotency keys stay untouched', async t => {
  const db = await temporaryDb(t);
  const now = new Date('2026-06-15T12:00:00.000Z');
  await insertSite(db, 'site-retention', now);
  await db.run(`INSERT INTO audit_events (id, site_id, entity_type, entity_id, action, at, actor, changes)
    VALUES (?, 'site-retention', 'hse_event', 'entity-old', 'create', ?, 'actor', '{}'),
           (?, 'site-retention', 'hse_event', 'entity-new', 'create', ?, 'actor', '{}')`,
  'audit-old', at(now, 400), 'audit-new', at(now, 10));
  await db.run(`INSERT INTO assistant_usage (id, site_id, user_id, requested_at, model, reason)
    VALUES (?, 'site-retention', 'user-1', ?, 'model-a', 'test'),
           (?, 'site-retention', 'user-1', ?, 'model-a', 'test')`,
  'usage-old', at(now, 100), 'usage-new', at(now, 10));
  await db.run(`INSERT INTO idempotency_keys (key, route, request_hash, status, body, created_at)
    VALUES (?, '/api/old', ?, 200, '{}', ?)`, 'idem-old', 'h'.repeat(64), at(now, 1000));

  const policy = retentionPolicy({});
  const plan = await planRetention(db, { now, policy });
  assert.equal(plan.cutoffs.auditEvents, '2025-06-15T12:00:00.000Z');
  assert.equal(plan.cutoffs.assistantUsage, '2026-03-17T12:00:00.000Z');
  assert.equal(plan.counts.auditEvents, 1);
  assert.equal(plan.counts.auditEventsHeld, 0);
  assert.equal(plan.counts.assistantUsage, 1);
  assert.equal(plan.counts.assistantUsageHeld, 0);
  assert.equal(plan.blocked.auditEvents, undefined);
  assert.equal(plan.blocked.assistantUsage, undefined);
  assert.equal(plan.limits.auditEvents, 10000);
  assert.equal(plan.limits.assistantUsage, 10000);

  const dry = await applyRetention(db, plan, { now });
  assert.equal(dry.applied, false);
  assert.deepEqual(dry.steps.filter(entry => ['auditEvents', 'assistantUsage'].includes(entry.step)).map(entry => ({
    step: entry.step, planned: entry.planned, deleted: entry.deleted, applied: entry.applied, skipped: entry.skipped,
  })), [
    { step: 'auditEvents', planned: 1, deleted: 0, applied: false, skipped: 'dry-run' },
    { step: 'assistantUsage', planned: 1, deleted: 0, applied: false, skipped: 'dry-run' },
  ]);
  assert.deepEqual(ids(await db.all('SELECT id FROM audit_events')), ['audit-new', 'audit-old']);
  assert.deepEqual(ids(await db.all('SELECT id FROM assistant_usage')), ['usage-new', 'usage-old']);

  const applied = await applyRetention(db, plan, { apply: true, now });
  assert.equal(applied.applied, true);
  assert.equal(applied.deleted.auditEvents, 1);
  assert.equal(applied.deleted.assistantUsage, 1);
  assert.deepEqual(ids(await db.all('SELECT id FROM audit_events')), ['audit-new']);
  assert.deepEqual(ids(await db.all('SELECT id FROM assistant_usage')), ['usage-new']);
  assert.deepEqual(ids(await db.all('SELECT key AS id FROM idempotency_keys')), ['idem-old']);
});

test('assistant usage retention always preserves the current UTC month for budget enforcement', async t => {
  const db = await temporaryDb(t);
  const now = new Date('2026-06-15T12:00:00.000Z');
  await insertSite(db, 'site-usage-month', now);
  await db.run(`INSERT INTO assistant_usage (id, site_id, user_id, requested_at, model, reason)
    VALUES ('usage-current-month', 'site-usage-month', 'user-1', '2026-06-09T12:00:00.000Z', 'model-a', 'test'),
           ('usage-prior-month', 'site-usage-month', 'user-1', '2026-05-01T12:00:00.000Z', 'model-a', 'test')`);
  const policy = retentionPolicy({ RETENTION_ASSISTANT_USAGE_DAYS: '5' });
  const plan = await planRetention(db, { now, policy });
  assert.equal(plan.cutoffs.assistantUsage, '2026-06-10T12:00:00.000Z');
  assert.equal(plan.counts.assistantUsage, 1);
  assert.equal(plan.counts.assistantUsageHeld, 0);

  const applied = await applyRetention(db, plan, { apply: true, now });
  assert.equal(applied.deleted.assistantUsage, 1);
  assert.deepEqual(ids(await db.all('SELECT id FROM assistant_usage')), ['usage-current-month']);
});

test('retention preserves open purchase-order template evidence needed by status reconstruction', async t => {
  const db = await temporaryDb(t);
  const now = new Date('2026-06-15T12:00:00.000Z');
  const siteId = 'site-po-retention';
  const orderId = randomUUID();
  const completedItemId = randomUUID();
  const unrelatedOrderId = randomUUID();
  const order = { id: orderId, site_id: siteId, status: 'open', closed_at: null };
  await insertSite(db, siteId, now);
  await db.run(`INSERT INTO purchase_orders
    (id, site_id, po_no, supplier_name, ordered_on, status, created_at, updated_at)
    VALUES (?, ?, 'PO-RETENTION', 'Synthetic supplier', '2026-01-15', 'open', ?, ?)`,
  orderId, siteId, at(now, 400), at(now, 400));
  await db.run(`INSERT INTO purchase_order_items
    (id, purchase_order_id, line_no, description, quantity, status, completed_on, created_at, updated_at)
    VALUES (?, ?, 1, 'Completed synthetic material', 1, 'completed', '2026-05-01', ?, ?)`,
  completedItemId, orderId, at(now, 45), at(now, 45));
  await db.run(`INSERT INTO audit_events (id, site_id, entity_type, entity_id, action, at, actor, changes)
    VALUES ('audit-po-template', ?, 'purchase_order', ?, 'update', ?, 'actor',
      '{"status":{"from":"open","to":"template_generated"}}'),
           ('audit-po-unrelated', ?, 'purchase_order', ?, 'update', ?, 'actor', '{"notes":{"from":null,"to":"old"}}')`,
  siteId, orderId, at(now, 400), siteId, unrelatedOrderId, at(now, 400));

  const policy = retentionPolicy({});
  const plan = await planRetention(db, { now, policy });
  assert.equal(plan.counts.auditEvents, 1);
  assert.equal(plan.counts.auditEventsHeld, 0);
  const applied = await applyRetention(db, plan, { apply: true, now });
  assert.equal(applied.deleted.auditEvents, 1);
  assert.deepEqual(ids(await db.all('SELECT id FROM audit_events')), ['audit-po-template']);

  await db.run(`INSERT INTO purchase_order_items
    (id, purchase_order_id, line_no, description, quantity, status, created_at, updated_at)
    VALUES (?, ?, 2, 'New open synthetic material', 1, 'open', ?, ?)`,
  randomUUID(), orderId, now.toISOString(), now.toISOString());
  await recomputePurchaseOrder(db, order, { id: randomUUID() }, now.toISOString());
  assert.equal((await db.get('SELECT status FROM purchase_orders WHERE id = ?', orderId)).status, 'template_generated');
});

test('audit event and assistant usage windows come from the environment with a safe default', async t => {
  assert.equal(retentionPolicy({}).auditEventsDays, 365);
  assert.equal(retentionPolicy({}).assistantUsageDays, 90);
  assert.equal(retentionPolicy({ RETENTION_AUDIT_EVENTS_DAYS: '400' }).auditEventsDays, 400);
  assert.equal(retentionPolicy({ RETENTION_ASSISTANT_USAGE_DAYS: '45' }).assistantUsageDays, 45);
  assert.equal(retentionPolicy({}).maxAuditEvents, 10000);
  assert.equal(retentionPolicy({}).maxAssistantUsage, 10000);
  assert.equal(retentionPolicy({ RETENTION_MAX_AUDIT_EVENTS: '20' }).maxAuditEvents, 20);
  assert.equal(retentionPolicy({ RETENTION_MAX_ASSISTANT_USAGE: '30' }).maxAssistantUsage, 30);
  for (const invalid of ['0', '-5', '1.5', 'abc', '']) {
    assert.equal(retentionPolicy({ RETENTION_MAX_AUDIT_EVENTS: invalid }).maxAuditEvents, 10000);
    assert.equal(retentionPolicy({ RETENTION_MAX_ASSISTANT_USAGE: invalid }).maxAssistantUsage, 10000);
  }
  for (const invalid of ['0', '-5', '1.5', 'abc', '']) {
    assert.equal(retentionPolicy({ RETENTION_AUDIT_EVENTS_DAYS: invalid }).auditEventsDays, 365);
    assert.equal(retentionPolicy({ RETENTION_ASSISTANT_USAGE_DAYS: invalid }).assistantUsageDays, 90);
  }

  const db = await temporaryDb(t);
  const now = new Date('2026-06-15T12:00:00.000Z');
  const plan = await planRetention(db, {
    now,
    policy: retentionPolicy({
      RETENTION_AUDIT_EVENTS_DAYS: '10',
      RETENTION_ASSISTANT_USAGE_DAYS: '5',
    }),
  });
  assert.equal(plan.cutoffs.auditEvents, '2026-06-05T12:00:00.000Z');
  assert.equal(plan.cutoffs.assistantUsage, '2026-06-10T12:00:00.000Z');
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
  assert.match(plan.blocked.demoAccountDeletion, /count only/);

  const dry = await applyRetention(db, plan);
  assert.equal(dry.applied, false);
  assert.equal(dry.deactivated, null);
  assert.equal((await userRow(db, 'demo-idle')).disabled_at, null);
  assert.equal((await db.get("SELECT revoked_at FROM sessions WHERE id = 'session-idle-live'")).revoked_at, null);

  const applied = await applyRetention(db, plan, { apply: true, now });
  assert.equal(applied.applied, true);
  assert.deepEqual(applied.deactivated, { accounts: 3, sessionsRevoked: 3 });
  assert.deepEqual(applied.deleted, {
    expiredSessions: 0, expiredWebauthnChallenges: 0, authEvents: 2, auditEvents: 0, assistantUsage: 0,
    closedSignupRequests: 0,
    expiredInvitations: 0, pendingSignupRequests: 0,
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

test('auth events pruning is age-bound and leaves open investigations untouched', async t => {
  const db = await temporaryDb(t);
  const now = new Date('2026-06-15T12:00:00.000Z');
  await insertAccount(db, 'prune-user', { now });
  await db.run(`INSERT INTO auth_events (id, user_id, event, outcome, detail_json, created_at) VALUES
    (?, 'prune-user', 'login.success', 'success', '{}', ?),
    (?, 'prune-user', 'login.success', 'success', '{}', ?),
    (?, 'prune-user', 'login.success', 'success', '{}', ?),
    (?, 'prune-user', 'login.success', 'success', '{}', ?)`,
    'old-free', at(now, 120), 'old-held', at(now, 120), 'old-closed-hold', at(now, 120), 'young', at(now, 10));
  await db.run(`INSERT INTO auth_event_investigations
    (auth_event_id, investigation_id, opened_at, closed_at, note) VALUES
    ('old-held', 'INV-OPEN', ?, NULL, 'open'),
    ('old-closed-hold', 'INV-CLOSED', ?, ?, 'closed')`,
  at(now, 100), at(now, 100), at(now, 50));

  const deleted = await pruneAuthEvents(db, { cutoff: at(now, 90), now });
  assert.equal(deleted, 2);
  assert.deepEqual(ids(await db.all('SELECT id FROM auth_events')), ['old-held', 'young']);
  // No window row survives the transaction, so a plain DELETE is still refused.
  assert.equal((await db.get('SELECT COUNT(*) AS total FROM auth_events_retention_window')).total, 0);
  await assert.rejects(() => db.run("DELETE FROM auth_events WHERE id = 'young'"), /append-only/);
  await assert.rejects(() => pruneAuthEvents(db, { cutoff: at(now, 5), now }), /newer than 30 days/);

  // Closing the investigation releases the row for the next, eligible run.
  await db.run("UPDATE auth_event_investigations SET closed_at = ? WHERE investigation_id = 'INV-OPEN'", at(now, 1));
  assert.equal(await pruneAuthEvents(db, { cutoff: at(now, 90), now }), 1);
  assert.deepEqual(ids(await db.all('SELECT id FROM auth_events')), ['young']);
});

test('the periodic job logs every step, writes nothing in dry-run and is idempotent', async t => {
  const db = await temporaryDb(t);
  const userId = '00000000-0000-4000-8000-000000000003';
  const now = new Date('2026-06-15T12:00:00.000Z');
  await insertAccount(db, userId, { now, createdDaysAgo: 400 });
  await insertSession(db, 'job-session', userId, { now, createdDaysAgo: 40, expiresDaysAgo: 40 });
  await insertLogin(db, 'job-old-event', userId, { now, daysAgo: 120 });
  await insertLogin(db, 'job-new-event', userId, { now, daysAgo: 10 });
  await insertInvitation(db, 'job-invitation', {
    createdBy: userId, email: 'job-invitation@example.invalid', now, expiresDaysAgo: 40,
  });
  await insertSignupRequest(db, 'job-signup', { now, status: 'approved', requestedDaysAgo: 60, decidedDaysAgo: 40 });

  const dryLogs = [];
  const dry = await runRetentionJob(db, { apply: false, now, log: entry => dryLogs.push(entry) });
  assert.equal(dry.applied, false);
  assert.deepEqual(dryLogs.map(entry => entry.step), [
    'expiredSessions', 'expiredWebauthnChallenges', 'authEvents', 'auditEvents', 'assistantUsage',
    'closedSignupRequests', 'pendingSignupRequests', 'expiredInvitations', 'demoAccountsToDisable',
  ]);
  assert.equal(dryLogs.find(entry => entry.step === 'authEvents').planned, 1);
  assert.equal((await db.get('SELECT COUNT(*) AS total FROM sessions')).total, 1);
  assert.equal((await db.get('SELECT COUNT(*) AS total FROM auth_events')).total, 2);
  assert.equal((await db.get('SELECT COUNT(*) AS total FROM invitations')).total, 1);
  assert.equal((await db.get('SELECT COUNT(*) AS total FROM signup_requests')).total, 1);

  const applyLogs = [];
  const applied = await runRetentionJob(db, { apply: true, now, log: entry => applyLogs.push(entry) });
  assert.deepEqual(applied.deleted, {
    expiredSessions: 1, expiredWebauthnChallenges: 0, authEvents: 1, auditEvents: 0, assistantUsage: 0,
    closedSignupRequests: 1,
    expiredInvitations: 1, pendingSignupRequests: 0,
  });
  assert.equal(applyLogs.length, 9);
  assert.equal((await db.get('SELECT COUNT(*) AS total FROM auth_events')).total, 1);

  const secondLogs = [];
  const second = await runRetentionJob(db, { apply: true, now, log: entry => secondLogs.push(entry) });
  assert.deepEqual(second.deleted, {
    expiredSessions: 0, expiredWebauthnChallenges: 0, authEvents: 0, auditEvents: 0, assistantUsage: 0,
    closedSignupRequests: 0,
    expiredInvitations: 0, pendingSignupRequests: 0,
  });
  assert.equal(secondLogs.length, 9);
  assert.equal((await db.get('SELECT COUNT(*) AS total FROM sessions')).total, 0);
  assert.equal((await db.get('SELECT COUNT(*) AS total FROM auth_events')).total, 1);
});

test('a step above its declared threshold is skipped and nothing is deleted for it', async t => {
  const db = await temporaryDb(t);
  const userId = '00000000-0000-4000-8000-000000000004';
  const now = new Date('2026-06-15T12:00:00.000Z');
  await insertAccount(db, userId, { now, createdDaysAgo: 400 });
  for (const id of ['threshold-a', 'threshold-b', 'threshold-c']) {
    await insertSession(db, id, userId, { now, createdDaysAgo: 40, expiresDaysAgo: 40 });
  }
  const policy = retentionPolicy({ RETENTION_MAX_SESSIONS: '1' });
  const plan = await planRetention(db, { now, policy });
  assert.deepEqual(plan.exceeded.expiredSessions, { planned: 3, limit: 1 });

  const logs = [];
  const result = await applyRetention(db, plan, { apply: true, now, log: entry => logs.push(entry) });
  assert.equal(result.deleted.expiredSessions, 0);
  assert.deepEqual(result.skipped, ['expiredSessions']);
  assert.deepEqual(logs.find(entry => entry.step === 'expiredSessions'), {
    step: 'expiredSessions', planned: 3, deleted: 0, applied: false,
    skipped: 'threshold-exceeded', at: now.toISOString(),
  });
  assert.equal((await db.get('SELECT COUNT(*) AS total FROM sessions')).total, 3);
});

test('definitive account deletion refuses user work and keeps the work intact', async t => {
  const db = await temporaryDb(t);
  const now = new Date('2026-06-15T12:00:00.000Z');
  await insertAccount(db, 'work-owner', { now, createdDaysAgo: 400, disabledDaysAgo: 10 });
  await insertSite(db, 'site-work', now);
  await db.run(`INSERT INTO tasks (id, site_id, title, executor, verifier, area, status, created_at, verifier_id)
    VALUES (?, 'site-work', 'Evaluator task', 'Field crew', 'Work owner', 'Zone A', 'closed', ?, 'work-owner')`,
  'work-task', at(now, 20));
  await insertSession(db, 'work-session', 'work-owner', { now, createdDaysAgo: 10, expiresDaysAgo: -1 });
  await insertLogin(db, 'work-login', 'work-owner', { now, daysAgo: 120 });

  await assert.rejects(() => deleteDeactivatedAccount(db, 'work-owner', { now, apply: true }),
    error => error instanceof AccountDeletionBlockedError &&
      error.code === 'ACCOUNT_DELETION_BLOCKED' &&
      error.details.blocking.some(entry => entry.table === 'tasks' && entry.column === 'verifier_id' && entry.count === 1));
  assert.equal((await db.get('SELECT COUNT(*) AS total FROM users WHERE id = ?', 'work-owner')).total, 1);
  assert.equal((await db.get('SELECT COUNT(*) AS total FROM tasks WHERE id = ?', 'work-task')).total, 1);
  assert.equal((await db.get('SELECT COUNT(*) AS total FROM auth_events WHERE id = ?', 'work-login')).total, 1);
});

test('definitive account deletion removes only account-owned state and refuses recent audit events', async t => {
  const db = await temporaryDb(t);
  const now = new Date('2026-06-15T12:00:00.000Z');
  await insertAccount(db, 'recent-audit', { now, createdDaysAgo: 400, disabledDaysAgo: 10 });
  await insertSession(db, 'recent-session', 'recent-audit', { now, createdDaysAgo: 10, expiresDaysAgo: -1 });
  await insertLogin(db, 'recent-login', 'recent-audit', { now, daysAgo: 10 });
  await assert.rejects(() => deleteDeactivatedAccount(db, 'recent-audit', { now, apply: true }),
    error => error instanceof AccountDeletionBlockedError &&
      error.details.authEvents.recent === 1);
  assert.equal((await db.get('SELECT COUNT(*) AS total FROM users WHERE id = ?', 'recent-audit')).total, 1);

  await insertAccount(db, 'delete-me', { now, createdDaysAgo: 400, disabledDaysAgo: 10 });
  await insertSite(db, 'site-delete', now);
  await insertSession(db, 'delete-session', 'delete-me', { now, createdDaysAgo: 10, expiresDaysAgo: -1 });
  await insertLogin(db, 'delete-login', 'delete-me', { now, daysAgo: 120 });
  await addMember(db, 'site-delete', 'delete-me', 'viewer');
  const result = await deleteDeactivatedAccount(db, 'delete-me', { now, apply: true });
  assert.equal(result.applied, true);
  assert.equal(result.removed.authEvents, 1);
  assert.equal(result.removed['sessions.user_id'], 1);
  assert.equal(result.removed['site_members.user_id'], 1);
  assert.equal(await db.get('SELECT id FROM users WHERE id = ?', 'delete-me'), undefined);
  assert.equal(await db.get('SELECT id FROM auth_events WHERE id = ?', 'delete-login'), undefined);
  assert.equal(await db.get('SELECT id FROM sessions WHERE id = ?', 'delete-session'), undefined);
});

test('definitive account deletion blocks audit events authored by the account', async t => {
  const db = await temporaryDb(t);
  const now = new Date('2026-06-15T12:00:00.000Z');
  await insertAccount(db, 'audit-actor', { now, createdDaysAgo: 400, disabledDaysAgo: 10 });
  await insertSite(db, 'site-audit', now);
  await insertSession(db, 'audit-session', 'audit-actor', { now, createdDaysAgo: 10, expiresDaysAgo: -1 });
  await insertLogin(db, 'audit-login', 'audit-actor', { now, daysAgo: 120 });
  await db.run(`INSERT INTO audit_events (id, site_id, entity_type, entity_id, action, at, actor, changes)
    VALUES (?, 'site-audit', 'task', 'entity-audit', 'create', ?, 'audit-actor', '{}')`,
  'audit-event-1', at(now, 60));

  await assert.rejects(() => deleteDeactivatedAccount(db, 'audit-actor', { now, apply: true }),
    error => error instanceof AccountDeletionBlockedError &&
      error.details.blocking.some(entry => entry.table === 'audit_events' && entry.column === 'actor' && entry.count === 1));
  assert.equal((await db.get('SELECT COUNT(*) AS total FROM users WHERE id = ?', 'audit-actor')).total, 1);
  assert.equal((await db.get('SELECT COUNT(*) AS total FROM audit_events WHERE actor = ?', 'audit-actor')).total, 1);
});

test('definitive account deletion revalidates inside the transaction and refuses a concurrently inserted event', async t => {
  const db = await temporaryDb(t);
  const now = new Date('2026-06-15T12:00:00.000Z');
  await insertAccount(db, 'race-owner', { now, createdDaysAgo: 400, disabledDaysAgo: 10 });
  await insertLogin(db, 'race-login', 'race-owner', { now, daysAgo: 120 });

  // The outer preflight sees only the eligible event. Wrap the handle so that,
  // just before the deletion transaction opens, another writer inserts a
  // recent event on the same disabled account — the race the inner
  // revalidation exists to close.
  const raced = {
    kind: 'sqlite',
    all: (...args) => db.all(...args),
    get: (...args) => db.get(...args),
    run: (...args) => db.run(...args),
    exec: (...args) => db.exec(...args),
    transaction: async fn => {
      await db.run(`INSERT INTO auth_events (id, user_id, event, outcome, detail_json, created_at)
        VALUES (?, ?, 'login.failure', 'failure', '{}', ?)`,
      'race-inserted', 'race-owner', at(now, 1));
      return db.transaction(fn);
    },
  };

  await assert.rejects(() => deleteDeactivatedAccount(raced, 'race-owner', { now, apply: true }),
    error => error instanceof AccountDeletionBlockedError &&
      error.code === 'ACCOUNT_DELETION_BLOCKED' &&
      error.details.authEvents.recent === 1 &&
      error.details.authEvents.total === 2);
  // Rolled back: the account and both events are untouched, not pruned.
  assert.equal((await db.get('SELECT COUNT(*) AS total FROM users WHERE id = ?', 'race-owner')).total, 1);
  assert.equal((await db.get('SELECT COUNT(*) AS total FROM auth_events WHERE id = ?', 'race-login')).total, 1);
  assert.equal((await db.get('SELECT COUNT(*) AS total FROM auth_events WHERE id = ?', 'race-inserted')).total, 1);
});

test('definitive account deletion honors the configured auth-event retention policy', async t => {
  const db = await temporaryDb(t);
  const now = new Date('2026-06-15T12:00:00.000Z');
  const policy = retentionPolicy({ RETENTION_AUTH_EVENTS_DAYS: '40' });
  await insertAccount(db, 'policy-delete', { now, createdDaysAgo: 400, disabledDaysAgo: 10 });
  await insertLogin(db, 'policy-login', 'policy-delete', { now, daysAgo: 50 });

  await assert.rejects(() => deleteDeactivatedAccount(db, 'policy-delete', { now, apply: true }),
    error => error instanceof AccountDeletionBlockedError &&
      error.details.authEvents.recent === 1);

  const result = await deleteDeactivatedAccount(db, 'policy-delete', { now, apply: true, policy });
  assert.equal(result.applied, true);
  assert.equal(result.authEvents.eligible, 1);
  assert.equal(result.removed.authEvents, 1);
  assert.equal((await db.get('SELECT COUNT(*) AS total FROM auth_events WHERE id = ?', 'policy-login')).total, 0);
  assert.equal((await db.get('SELECT COUNT(*) AS total FROM users WHERE id = ?', 'policy-delete')).total, 0);
});

test('definitive account deletion blocks shared views and removes only private ones', async t => {
  const db = await temporaryDb(t);
  const now = new Date('2026-06-15T12:00:00.000Z');
  await insertAccount(db, 'view-owner', { now, createdDaysAgo: 400, disabledDaysAgo: 10 });
  await insertSite(db, 'site-views', now);
  const insertView = (id, ownerId, shared) => db.run(`INSERT INTO view_settings
    (id, site_id, module, name, owner_id, shared, payload, created_at, updated_at)
    VALUES (?, 'site-views', 'tasks', ?, ?, ${shared ? 'TRUE' : 'FALSE'}, '{}', ?, ?)`,
  id, id, ownerId, at(now, 100), at(now, 100));
  await insertView('view-private', 'view-owner', false);
  await insertView('view-shared', 'view-owner', true);

  await assert.rejects(() => deleteDeactivatedAccount(db, 'view-owner', { now, apply: true }),
    error => error instanceof AccountDeletionBlockedError &&
      error.details.blocking.some(entry => entry.table === 'view_settings' && entry.column === 'owner_id' && entry.count === 1) &&
      error.details.safe.some(entry => entry.table === 'view_settings' && entry.column === 'owner_id'));
  assert.equal((await db.get('SELECT COUNT(*) AS total FROM view_settings WHERE owner_id = ?', 'view-owner')).total, 2);
  assert.equal((await db.get('SELECT COUNT(*) AS total FROM users WHERE id = ?', 'view-owner')).total, 1);

  // With only a private view, the private view goes and the account is deleted.
  await db.run('DELETE FROM view_settings WHERE id = ?', 'view-shared');
  const result = await deleteDeactivatedAccount(db, 'view-owner', { now, apply: true });
  assert.equal(result.applied, true);
  assert.equal(result.removed['view_settings.owner_id'], 1);
  assert.equal((await db.get('SELECT COUNT(*) AS total FROM view_settings WHERE owner_id = ?', 'view-owner')).total, 0);
  assert.equal((await db.get('SELECT COUNT(*) AS total FROM users WHERE id = ?', 'view-owner')).total, 0);
});

test('demo deactivation is evaluated before auth-event pruning deletes the last login', async t => {
  const db = await temporaryDb(t);
  const now = new Date('2026-06-15T12:00:00.000Z');
  await insertAccount(db, 'demo-last-login', { now, demo: true, createdDaysAgo: 200 });
  await insertLogin(db, 'demo-login-40', 'demo-last-login', { now, daysAgo: 50 });

  const policy = retentionPolicy({
    RETENTION_AUTH_EVENTS_DAYS: '40',
    RETENTION_DEMO_ACCOUNT_INACTIVE_DAYS: '90',
  });
  const plan = await planRetention(db, { now, policy });
  // The plan excludes the account: the last login is 50 days old, well inside the 90-day window.
  assert.equal(plan.counts.demoAccountsToDisable, 0);
  assert.equal(plan.counts.authEvents, 1);

  const applied = await applyRetention(db, plan, { apply: true, now });
  assert.equal(applied.deactivated.accounts, 0);
  assert.equal((await userRow(db, 'demo-last-login')).disabled_at, null);
  // The event is older than the 40-day auth cutoff, so it is still pruned.
  assert.equal(applied.deleted.authEvents, 1);
  assert.equal((await db.get('SELECT COUNT(*) AS total FROM auth_events WHERE id = ?', 'demo-login-40')).total, 0);
});

test('account deletion CLI selects an account without --apply', () => {
  assert.deepEqual(parseAccountDeletionArgs(['--dry-run', '--email', 'owner@example.invalid']),
    { apply: false, email: 'owner@example.invalid' });
  assert.deepEqual(parseAccountDeletionArgs(['owner@example.invalid']),
    { apply: false, email: 'owner@example.invalid' });
  assert.deepEqual(parseAccountDeletionArgs(['--apply', '--confirm', 'owner@example.invalid', '--email', 'owner@example.invalid']),
    { apply: true, email: 'owner@example.invalid' });
  assert.deepEqual(parseAccountDeletionArgs(['--apply', '--confirm', 'owner@example.invalid', 'owner@example.invalid']),
    { apply: true, email: 'owner@example.invalid' });
  assert.throws(() => parseAccountDeletionArgs(['--confirm', 'owner@example.invalid']), /only valid with --apply/);
  assert.throws(() => parseAccountDeletionArgs([]), /An account is required/);
  assert.throws(() => parseAccountDeletionArgs(['--apply', '--confirm', 'owner@example.invalid']), /An account is required/);
  assert.throws(() => parseAccountDeletionArgs(['--apply', '--email', 'other@example.invalid', '--confirm', 'owner@example.invalid']), /--confirm email must match/);
  assert.throws(() => parseAccountDeletionArgs(['--apply', '--email', 'owner@example.invalid']), /--apply requires --confirm/);
  assert.throws(() => parseAccountDeletionArgs(['--email', 'owner@example.invalid', 'other@example.invalid']), /only be selected once/);
  assert.throws(() => parseAccountDeletionArgs(['--apply', '--confirm', 'owner@example.invalid', '--dry-run']), /cannot be combined with --dry-run/);
  assert.throws(() => parseAccountDeletionArgs(['owner@example.invalid', '--confirm', 'owner@example.invalid']), /only valid with --apply/);
  assert.throws(() => parseAccountDeletionArgs(['--bogus', 'x@example.invalid']), /Unknown account deletion option/);
});

test('a step that grows between plan and apply is skipped and nothing is deleted for it', async t => {
  const db = await temporaryDb(t);
  const userId = '00000000-0000-4000-8000-000000000005';
  const now = new Date('2026-06-15T12:00:00.000Z');
  await insertAccount(db, userId, { now, createdDaysAgo: 400 });
  for (const id of ['grow-a', 'grow-b']) {
    await insertSession(db, id, userId, { now, createdDaysAgo: 40, expiresDaysAgo: 40 });
  }
  await insertSignupRequest(db, 'grow-signup', { now, status: 'approved', requestedDaysAgo: 60, decidedDaysAgo: 40 });
  const policy = retentionPolicy({ RETENTION_MAX_SESSIONS: '2', RETENTION_MAX_SIGNUP_REQUESTS: '1' });
  const plan = await planRetention(db, { now, policy });
  assert.equal(plan.counts.expiredSessions, 2);
  assert.equal(plan.counts.closedSignupRequests, 1);
  assert.equal(plan.exceeded.expiredSessions, undefined);
  assert.equal(plan.exceeded.closedSignupRequests, undefined);

  // A new eligible row appears in each step between planning and applying.
  await insertSession(db, 'grow-c', userId, { now, createdDaysAgo: 40, expiresDaysAgo: 40 });
  await insertSignupRequest(db, 'grow-signup-2', { now, status: 'rejected', requestedDaysAgo: 60, decidedDaysAgo: 40 });

  const logs = [];
  const result = await applyRetention(db, plan, { apply: true, now, log: entry => logs.push(entry) });
  assert.deepEqual(result.skipped, ['expiredSessions', 'closedSignupRequests']);
  assert.equal(result.deleted.expiredSessions, 0);
  assert.equal(result.deleted.closedSignupRequests, 0);
  assert.equal((await db.get('SELECT COUNT(*) AS total FROM sessions')).total, 3);
  assert.equal((await db.get('SELECT COUNT(*) AS total FROM signup_requests')).total, 2);
  assert.deepEqual(logs.find(entry => entry.step === 'expiredSessions'), {
    step: 'expiredSessions', planned: 2, deleted: 0, applied: false,
    skipped: 'threshold-exceeded', at: now.toISOString(),
  });
  assert.deepEqual(logs.find(entry => entry.step === 'closedSignupRequests'), {
    step: 'closedSignupRequests', planned: 1, deleted: 0, applied: false,
    skipped: 'threshold-exceeded', at: now.toISOString(),
  });
});

test('demo accounts added between plan and apply push the step over the limit and it is skipped', async t => {
  const db = await temporaryDb(t);
  const now = new Date('2026-06-15T12:00:00.000Z');
  await insertAccount(db, 'demo-grow-a', { now, demo: true, createdDaysAgo: 400 });
  await insertLogin(db, 'login-grow-a', 'demo-grow-a', { now, daysAgo: 40 });
  const policy = retentionPolicy({ RETENTION_MAX_ACCOUNT_DISABLES: '1' });
  const plan = await planRetention(db, { now, policy });
  assert.equal(plan.counts.demoAccountsToDisable, 1);
  assert.equal(plan.exceeded.demoAccountsToDisable, undefined);

  // A second eligible demo account appears after the plan was computed.
  await insertAccount(db, 'demo-grow-b', { now, demo: true, createdDaysAgo: 400 });
  await insertLogin(db, 'login-grow-b', 'demo-grow-b', { now, daysAgo: 50 });

  const logs = [];
  const result = await applyRetention(db, plan, { apply: true, now, log: entry => logs.push(entry) });
  assert.deepEqual(result.skipped, ['demoAccountsToDisable']);
  assert.deepEqual(result.deactivated, { accounts: 0, sessionsRevoked: 0 });
  assert.equal((await userRow(db, 'demo-grow-a')).disabled_at, null);
  assert.equal((await userRow(db, 'demo-grow-b')).disabled_at, null);
  assert.deepEqual(logs.find(entry => entry.step === 'demoAccountsToDisable'), {
    step: 'demoAccountsToDisable', planned: 1, deleted: 0, applied: false,
    skipped: 'threshold-exceeded', at: now.toISOString(),
  });
});
