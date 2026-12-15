import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTH_MUTATION_LOCK_KEY,
  AUTH_MUTATION_LOCK_NAMESPACE,
  AUTH_MUTATION_LOCK_SQL,
  withAuthMutation,
} from '../server/auth-mutation-lock.mjs';
import { retryInvitation } from '../server/invitations.mjs';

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

test('sendInvitation claims and records delivery inside the auth boundary, with mail delivery outside it', async () => {
  const transactionId = '11111111-1111-4111-8111-111111111111';
  const transactions = [];
  let openTransactions = 0;
  const deliverWhileOpen = [];
  const db = {
    get: async () => ({ id: transactionId, delivery_attempts: 1 }),
    run: async () => ({ rowCount: 1 }),
    all: async () => [],
    transaction: async fn => {
      const statements = [];
      transactions.push(statements);
      openTransactions += 1;
      const tx = {
        kind: 'pg',
        get: async (sql, ...params) => {
          statements.push({ method: 'get', sql, params });
          if (/^UPDATE invitations SET delivery_status = 'pending'/.test(sql)) {
            return { email: 'invitee@example.invalid', locale: 'en', delivery_attempts: 2 };
          }
          return { id: transactionId, email: 'invitee@example.invalid', revoked_at: null };
        },
        all: async (sql, ...params) => { statements.push({ method: 'all', sql, params }); return []; },
        run: async (sql, ...params) => { statements.push({ method: 'run', sql, params }); return { rowCount: 1 }; },
        exec: async sql => { statements.push({ method: 'exec', sql }); },
      };
      try {
        return await fn(tx);
      } finally {
        openTransactions -= 1;
      }
    },
  };
  const mailer = async () => {
    deliverWhileOpen.push(openTransactions);
    return { messageId: '<synthetic@example.invalid>', transport: 'synthetic' };
  };
  await retryInvitation(db, transactionId, { mailer, publicUrl: 'https://invite.example.invalid' });

  assert.equal(transactions.length, 2, 'claim and receipt are two DB-only transactions');
  for (const statements of transactions) {
    assert.ok(statements.length > 0);
    assert.equal(statements[0].method, 'get');
    assert.equal(statements[0].sql, AUTH_MUTATION_LOCK_SQL);
    assert.deepEqual(statements[0].params, [AUTH_MUTATION_LOCK_NAMESPACE, AUTH_MUTATION_LOCK_KEY]);
  }
  assert.deepEqual(deliverWhileOpen, [0], 'deliver must run outside any auth transaction');
});

test('the boundary constants are stable, distinct int4 values', () => {
  for (const value of [AUTH_MUTATION_LOCK_NAMESPACE, AUTH_MUTATION_LOCK_KEY]) {
    assert.ok(Number.isInteger(value) && value >= 0 && value < 2 ** 31, `${value} must fit a signed int4`);
  }
  assert.notEqual(AUTH_MUTATION_LOCK_NAMESPACE, AUTH_MUTATION_LOCK_KEY);
  // Two-argument form: the SQL must carry exactly two placeholders.
  assert.equal((AUTH_MUTATION_LOCK_SQL.match(/\?/g) || []).length, 2);
});
