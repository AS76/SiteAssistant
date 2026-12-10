import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { translatePlaceholders } from '../server/storage/pg.mjs';
import { migrate } from '../server/migrations/index.mjs';
import { accountDeletionBlockers, deleteDeactivatedAccount } from '../server/retention.mjs';

// Mirrors PgStorage's shape with the pg driver, but the transactional
// executor deliberately carries no `kind`, exactly as PgStorage.transaction()
// produced before the dialect was threaded explicitly. The outer object keeps
// the storage's kind, the way the pool executor did. This is the shape the
// in-transaction account-deletion blocker lookup had to survive.
async function pgHarness(t) {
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
  await migrate(db, { driver: 'pg' });
  return db;
}

test('in-transaction account deletion follows the pg dialect through the transactional executor', async t => {
  const db = await pgHarness(t);
  const now = new Date('2026-06-15T12:00:00.000Z');
  const userId = '00000000-0000-4000-8000-000000000001';
  const sessionId = '10000000-0000-4000-8000-000000000001';
  const eventId = '20000000-0000-4000-8000-000000000001';
  const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
  const old = new Date(now.getTime() - 120 * 24 * 60 * 60 * 1000).toISOString();
  await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at, disabled_at)
    VALUES (?, 'pg-delete@example.invalid', 'PG delete', 'hash', 'scrypt', ?, ?)`,
  userId, old, yesterday);
  await db.run(`INSERT INTO sessions (id, user_id, token_hash, created_at, expires_at)
    VALUES (?, ?, 'hash', ?, ?)`, sessionId, userId, old, yesterday);
  await db.run(`INSERT INTO auth_events (id, user_id, event, outcome, detail_json, created_at)
    VALUES (?, ?, 'login.success', 'success', '{}', ?)`, eventId, userId, old);

  const result = await deleteDeactivatedAccount(db, userId, { now, apply: true });
  assert.equal(result.applied, true);
  assert.equal(result.authEvents.eligible, 1);
  assert.equal(result.removed.authEvents, 1);
  assert.equal(result.removed['sessions.user_id'], 1);
  assert.equal(result.removed.account, 1);
  assert.equal(Number((await db.get('SELECT COUNT(*) AS total FROM users WHERE id = ?', userId)).total), 0);
  assert.equal(Number((await db.get('SELECT COUNT(*) AS total FROM auth_events')).total), 0);
  assert.equal(Number((await db.get('SELECT COUNT(*) AS total FROM sessions')).total), 0);
});

test('the threaded driver reaches the pg FK discovery inside a kind-less executor', async t => {
  const db = await pgHarness(t);
  const now = new Date('2026-06-15T12:00:00.000Z');
  const userId = '00000000-0000-4000-8000-000000000002';
  const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
  const old = new Date(now.getTime() - 120 * 24 * 60 * 60 * 1000).toISOString();
  await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at, disabled_at)
    VALUES (?, 'pg-edge@example.invalid', 'PG edge', 'hash', 'scrypt', ?, ?)`,
  userId, old, yesterday);
  // A kind-less transactional executor can only survive the pg dialect when
  // the driver is threaded explicitly; the default must not silently pick
  // the SQLite discovery.
  const blockers = await db.transaction(async tx => {
    assert.equal(tx.kind, undefined);
    return accountDeletionBlockers(tx, userId, { now, driver: 'pg' });
  });
  assert.equal(blockers.account.id, userId);
  assert.equal(new Date(blockers.account.disabledAt).toISOString(), yesterday);
  assert.deepEqual(blockers.authEvents, { total: 0, recent: 0, held: 0, eligible: 0 });
  assert.deepEqual(blockers.blocking, []);
  assert.deepEqual(blockers.safe, []);
});
