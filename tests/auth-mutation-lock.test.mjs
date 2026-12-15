import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTH_MUTATION_LOCK_KEY,
  AUTH_MUTATION_LOCK_NAMESPACE,
  AUTH_MUTATION_LOCK_SQL,
  withAuthMutation,
} from '../server/auth-mutation-lock.mjs';

// A storage-shaped stub that records every statement issued through the
// transaction executor, for both dialects.
function stubStorage(kind) {
  const statements = [];
  const tx = {
    kind,
    get: async (sql, ...params) => { statements.push({ method: 'get', sql, params }); },
    all: async (sql, ...params) => { statements.push({ method: 'all', sql, params }); return []; },
    run: async (sql, ...params) => { statements.push({ method: 'run', sql, params }); return { rowCount: 0 }; },
    exec: async sql => { statements.push({ method: 'exec', sql }); },
  };
  return { db: { transaction: async fn => fn(tx) }, statements };
}

test('withAuthMutation acquires the transaction-scoped advisory boundary as its first statement on PostgreSQL', async () => {
  const { db, statements } = stubStorage('pg');
  const marker = {};
  const result = await withAuthMutation(db, async tx => {
    await tx.run('UPDATE users SET id = id WHERE id = ?', 'user-id');
    return marker;
  });
  assert.equal(result, marker, 'the callback result must pass through');
  assert.equal(statements.length, 2);
  assert.equal(statements[0].method, 'get');
  assert.equal(statements[0].sql, AUTH_MUTATION_LOCK_SQL);
  assert.deepEqual(statements[0].params, [AUTH_MUTATION_LOCK_NAMESPACE, AUTH_MUTATION_LOCK_KEY]);
  assert.match(statements[1].sql, /^UPDATE users/);
});

test('withAuthMutation issues no advisory statement on SQLite: the serialized writer is the boundary', async () => {
  const { db, statements } = stubStorage('sqlite');
  const marker = {};
  const result = await withAuthMutation(db, async tx => {
    await tx.run('UPDATE users SET id = id WHERE id = ?', 'user-id');
    return marker;
  });
  assert.equal(result, marker);
  assert.equal(statements.length, 1, 'only the callback statement must be issued');
  assert.match(statements[0].sql, /^UPDATE users/);
});

test('the boundary constants are stable, distinct int4 values', () => {
  for (const value of [AUTH_MUTATION_LOCK_NAMESPACE, AUTH_MUTATION_LOCK_KEY]) {
    assert.ok(Number.isInteger(value) && value >= 0 && value < 2 ** 31, `${value} must fit a signed int4`);
  }
  assert.notEqual(AUTH_MUTATION_LOCK_NAMESPACE, AUTH_MUTATION_LOCK_KEY);
  // Two-argument form: the SQL must carry exactly two placeholders.
  assert.equal((AUTH_MUTATION_LOCK_SQL.match(/\?/g) || []).length, 2);
});
