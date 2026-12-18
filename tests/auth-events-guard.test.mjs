import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { SqliteStorage } from '../server/storage/sqlite.mjs';
import { translatePlaceholders } from '../server/storage/pg.mjs';
import { migrate } from '../server/migrations/index.mjs';
import { recordAuthEvent } from '../server/auth-events.mjs';
import { createLoginLimiter, hashPassword } from '../server/auth.mjs';
import { createServer } from '../server/http.mjs';
import { pruneAuthEvents } from '../server/retention.mjs';
import { createWebAuthn } from '../server/webauthn.mjs';
import { requestListener } from './helpers/auth.mjs';
import { openTestDb } from './helpers/db.mjs';

// PR #263 integration points: the users FK (migration 111) decides that an
// event may only reference an account that exists. These tests close two
// adjacent gaps this branch is responsible for:
//   1. Writers that hold a stale id (rate-limit cache, a concurrent webauthn
//      deletion, any future writer) must not fail on the FK -- the row lands
//      with user_id NULL instead of throwing a database error.
//   2. Pruning must never remove the durable object-deletion retry record.

function daysAgo(days) {
  return new Date(Date.now() - days * 86_400_000).toISOString();
}

async function sqliteDatabase(t) {
  const db = new SqliteStorage(':memory:');
  t.after(() => db.close());
  await db.exec('PRAGMA foreign_keys = ON;');
  await migrate(db, { driver: 'sqlite', demoSandbox: false });
  return db;
}

async function pgliteDatabase(t) {
  const pg = new PGlite();
  t.after(() => pg.close());
  const adapt = connection => ({
    all: async (sql, ...values) => (await connection.query(translatePlaceholders(sql), values)).rows,
    get: async (sql, ...values) => (await connection.query(translatePlaceholders(sql), values)).rows[0],
    run: async (sql, ...values) => ({ rowCount: (await connection.query(translatePlaceholders(sql), values)).affectedRows }),
    exec: sql => connection.exec(sql),
    isUniqueViolation: error => error.code === '23505',
  });
  const db = {
    kind: 'pg',
    all: (...args) => adapt(pg).all(...args),
    get: (...args) => adapt(pg).get(...args),
    run: (...args) => adapt(pg).run(...args),
    exec: async sql => { await pg.exec(sql); },
    isUniqueViolation: error => error.code === '23505',
    transaction: async fn => pg.transaction(tx => fn(adapt(tx))),
  };
  await migrate(db, { driver: 'pg', demoSandbox: false });
  return db;
}

const insertUser = (db, id, { at = daysAgo(200) } = {}) => db.run(
  `INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
    VALUES (?, ?, ?, 'hash', 'scrypt', ?)`,
  id, `${id}@example.invalid`, 'Guard', at);

const insertEvent = (db, id, event, { at, userId = null } = {}) => db.run(
  `INSERT INTO auth_events (id, user_id, event, outcome, detail_json, created_at)
    VALUES (?, ?, ?, 'failure', '{}', ?)`,
  id, userId, event, at);

for (const driver of ['sqlite', 'pg']) {
  test(`${driver} recordAuthEvent stores a stale user id as NULL`, async t => {
    const db = driver === 'sqlite' ? await sqliteDatabase(t) : await pgliteDatabase(t);
    const at = daysAgo(10);
    const userId = randomUUID();
    await insertUser(db, userId);
    // A real id lands as a reference; a stale one never reaches the database.
    await recordAuthEvent(db, 'login.failure', { userId, at, detail: { method: 'password', reason: 'invalid_credentials' } });
    await recordAuthEvent(db, 'login.failure', { userId: randomUUID(), at, detail: { method: 'password', reason: 'invalid_credentials' } });
    const events = await db.all('SELECT id, user_id, event, detail_json FROM auth_events WHERE event = ?', 'login.failure');
    t.assert.strictEqual(events.length, 2);
    const real = events.find(row => row.user_id === userId);
    const stale = events.find(row => row.user_id !== userId);
    t.assert.ok(real, 'a live reference is preserved');
    t.assert.ok(stale, 'the row for the stale reference exists');
    t.assert.strictEqual(stale.user_id, null);
    // The unresolved id is never echoed back in the detail payload.
    t.assert.deepStrictEqual(JSON.parse(stale.detail_json), { method: 'password', reason: 'invalid_credentials' });
  });
}

for (const driver of ['sqlite', 'pg']) {
  test(`${driver} password reset delivery outcomes stay bounded and preserve their grant semantics`, async t => {
    const db = driver === 'sqlite' ? await sqliteDatabase(t) : await pgliteDatabase(t);
    const userId = randomUUID();
    await insertUser(db, userId);
    await recordAuthEvent(db, 'password_reset.delivery_failed', {
      userId, outcome: 'failure', detail: { code: 'MAIL_REJECTED' },
    });
    await recordAuthEvent(db, 'password_reset.delivery_unknown', {
      userId, outcome: 'unknown', detail: { code: 'MAIL_OUTCOME_UNKNOWN' },
    });
    const events = await db.all(`SELECT user_id, event, outcome, detail_json FROM auth_events
      WHERE event LIKE 'password_reset.delivery_%' ORDER BY event`);
    assert.equal(events.length, 2);
    assert.deepEqual(events.map(event => [event.event, event.outcome]), [
      ['password_reset.delivery_failed', 'failure'], ['password_reset.delivery_unknown', 'unknown'],
    ]);
    for (const event of events) {
      assert.equal(event.user_id, userId);
      assert.deepEqual(Object.keys(JSON.parse(event.detail_json)), ['code']);
      assert.doesNotMatch(event.detail_json, /@|token|url/i);
    }
  });
}

test('sqlite pruning keeps the unresolved object-deletion record and drops an ordinary event', async t => {
  const db = await sqliteDatabase(t);
  const userId = '00000000-0000-4000-8000-000000000001';
  const now = new Date();
  await insertUser(db, userId);
  const pendingId = randomUUID();
  const ordinaryId = randomUUID();
  const pending = daysAgo(120);
  await insertEvent(db, pendingId, 'account.erasure_objects_pending', {
    at: pending, userId,
  });
  await insertEvent(db, ordinaryId, 'login.failure', {
    at: pending, userId,
  });
  const deleted = await pruneAuthEvents(db, { cutoff: new Date(now.getTime() - 90 * 86_400_000).toISOString(), now });
  t.assert.strictEqual(deleted, 1);
  const remaining = (await db.all('SELECT id FROM auth_events')).map(row => row.id);
  t.assert.deepStrictEqual(remaining, [pendingId]);
});

test('pg pruning keeps the pending record through purge_auth_events_before', async t => {
  const db = await pgliteDatabase(t);
  const userId = randomUUID();
  const now = new Date();
  await insertUser(db, userId);
  const pendingId = randomUUID();
  const ordinaryId = randomUUID();
  const pending = daysAgo(120);
  await insertEvent(db, pendingId, 'account.erasure_objects_pending', {
    at: pending, userId,
  });
  await insertEvent(db, ordinaryId, 'login.failure', {
    at: pending, userId,
  });
  const deleted = await pruneAuthEvents(db, { cutoff: new Date(now.getTime() - 90 * 86_400_000).toISOString(), now });
  t.assert.strictEqual(deleted, 1);
  const remaining = (await db.all('SELECT id FROM auth_events')).map(row => row.id);
  t.assert.deepStrictEqual(remaining, [pendingId]);
});

test('a rate-limited login after the account is deleted returns RATE_LIMITED and audits with NULL', async t => {
  const database = await openTestDb();
  t.after(database.close);
  const { db } = database;
  const email = 'guard-rate-limit@example.invalid';
  const password = 'Synthetic-test-password!';
  const incorrect = 'Synthetic-incorrect-password!';
  await insertUser(db, '00000000-0000-4000-8000-000000000001', { at: daysAgo(10) });
  await db.run('UPDATE users SET email = ? WHERE id = ?', email, '00000000-0000-4000-8000-000000000001');
  await db.run('UPDATE users SET password_hash = ? WHERE id = ?', await hashPassword(password), '00000000-0000-4000-8000-000000000001');
  let now = 0;
  const limiter = createLoginLimiter({ now: () => now });
  const request = requestListener(createServer(db, { limiter }));
  const loginRequest = givenPassword => request('/api/auth/login', {
    method: 'POST', body: { email, password: givenPassword },
  });
  for (let index = 0; index < 10; index++) t.assert.strictEqual((await loginRequest(incorrect)).status, 401);
  // The account goes away while the limiter still remembers its id.
  const deletedId = '00000000-0000-4000-8000-000000000001';
  await db.run('DELETE FROM users WHERE id = ?', deletedId);
  const blocked = await loginRequest(incorrect);
  t.assert.strictEqual(blocked.status, 429);
  t.assert.strictEqual(blocked.body.code, 'RATE_LIMITED');
  for (let index = 0; index < 3; index++) t.assert.strictEqual((await loginRequest(incorrect)).status, 429);
  const rateLimitedEvents = () => db.all(`SELECT user_id, detail_json FROM auth_events
    WHERE event = 'login.failure' AND detail_json LIKE '%rate_limited%'`);
  let events = await rateLimitedEvents();
  t.assert.strictEqual(events.length, 1);
  t.assert.strictEqual(events[0].user_id, null);
  t.assert.deepStrictEqual(JSON.parse(events[0].detail_json), { method: 'password', reason: 'rate_limited' });
  now += 900_000;
  for (let index = 0; index < 10; index++) limiter.fail('127.0.0.1', email, deletedId);
  t.assert.strictEqual((await loginRequest(incorrect)).status, 429);
  events = await rateLimitedEvents();
  t.assert.strictEqual(events.length, 2);
  t.assert.ok(events.every(row => row.user_id === null));
  t.assert.ok(events.every(row => {
    const detail = JSON.parse(row.detail_json);
    return detail.method === 'password' && detail.reason === 'rate_limited';
  }));
});

test('a webauthn failure after the account is deleted is audited with NULL, not an error', async t => {
  const db = await sqliteDatabase(t);
  const userId = randomUUID();
  const credentialId = Buffer.from(randomUUID()).toString('base64url');
  let current;
  const api = createWebAuthn(db, {
    rpID: 'example.invalid', origin: 'https://example.invalid',
    registrationOptions: async opts => ({ challenge: randomBytes(32).toString('base64url'),
      user: { id: Buffer.from(opts.userID).toString('base64url') } }),
    authenticationOptions: async opts => ({ challenge: randomBytes(32).toString('base64url'), ...opts }),
    verifyRegistration: async () => ({ verified: true, registrationInfo: {
      credential: { id: credentialId, publicKey: new Uint8Array([1, 2]), counter: 0, transports: ['internal'] },
      userVerified: true, credentialDeviceType: 'multiDevice', credentialBackedUp: true, fmt: 'none',
    } }),
    verifyAuthentication: async () => ({ verified: true, authenticationInfo: { newCounter: 1, userVerified: true, credentialBackedUp: true } }),
  });
  await insertUser(db, userId);
  // Enrollment needs a live session with fresh proof; the race below removes both.
  const sessionId = randomUUID();
  await db.run(`INSERT INTO sessions (id, user_id, token_hash, created_at, expires_at, reauthenticated_at)
    VALUES (?, ?, ?, ?, ?, ?)`, sessionId, userId, `synthetic-${sessionId}`, daysAgo(0),
  new Date(Date.now() + 3_600_000).toISOString(), daysAgo(0));
  const user = { id: userId, email: `${userId}@example.invalid`, name: 'Guard', session_id: sessionId };
  const options = await api.registrationOptions(user);
  current = options;
  // A concurrent deletion between the options and the verify: the challenge,
  // the session and the credentials cascade with the account, so verification
  // must fail and the audit row must land without the vanished reference.
  await db.run('DELETE FROM sessions WHERE id = ?', sessionId);
  await db.run('DELETE FROM users WHERE id = ?', userId);
  await assert.rejects(
    api.registrationVerify(user, { challenge_id: current.challenge_id, response: { id: credentialId } }),
    { code: 'AUTH_REQUIRED' });
  const events = await db.all('SELECT user_id, event, outcome FROM auth_events WHERE event = \'webauthn.registration\'');
  t.assert.strictEqual(events.length, 1);
  t.assert.strictEqual(events[0].outcome, 'failure');
  t.assert.strictEqual(events[0].user_id, null);
});
