import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTH_MUTATION_LOCK_NAMESPACE,
  AUTH_MUTATION_LOCK_SQL,
  withAuthMutation,
} from '../server/auth-mutation-lock.mjs';
import { retryInvitation } from '../server/invitations.mjs';
import { authenticate, createLoginLimiter, hashPassword, login, logout } from '../server/auth.mjs';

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
  assert.deepEqual(statements[0].params, [AUTH_MUTATION_LOCK_NAMESPACE]);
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
    assert.deepEqual(statements[0].params, [AUTH_MUTATION_LOCK_NAMESPACE]);
  }
  assert.deepEqual(deliverWhileOpen, [0], 'deliver must run outside any auth transaction');
});

// A storage-shaped stub for the session boundary tests. Both `logout` and the
// expired-session audit write the session row first and then an auth_events
// row whose user_id FK needs a key-share on users: on PostgreSQL the advisory
// boundary must precede both statements, while SQLite keeps its serialized
// writer with no advisory statement.
function sessionTransactionStorage(kind, { outerGet, txGet } = {}) {
  const transactions = [];
  const db = {
    get: outerGet ?? (async () => undefined),
    all: async () => [],
    run: async () => ({ rowCount: 0 }),
    transaction: async fn => {
      const statements = [];
      transactions.push(statements);
      const tx = {
        kind,
        get: async (sql, ...params) => {
          statements.push({ method: 'get', sql, params });
          return txGet ? txGet(sql, ...params) : undefined;
        },
        all: async (sql, ...params) => { statements.push({ method: 'all', sql, params }); return []; },
        run: async (sql, ...params) => { statements.push({ method: 'run', sql, params }); return { rowCount: 1 }; },
        exec: async sql => { statements.push({ method: 'exec', sql }); },
      };
      return fn(tx);
    },
  };
  return { db, transactions };
}

function assertSessionBoundary(statements, kind, writePattern) {
  const writeIndex = statements.findIndex(statement => writePattern.test(statement.sql));
  const eventIndex = statements.findIndex(statement => /^INSERT INTO auth_events/.test(statement.sql));
  assert.ok(writeIndex >= 0, 'the session write must be issued');
  assert.ok(eventIndex > writeIndex, 'the auth event must follow the session write');
  if (kind === 'pg') {
    assert.equal(statements[0].method, 'get');
    assert.equal(statements[0].sql, AUTH_MUTATION_LOCK_SQL);
    assert.deepEqual(statements[0].params, [AUTH_MUTATION_LOCK_NAMESPACE]);
    assert.equal(writeIndex, 1, 'the advisory boundary must directly precede the session write');
  } else {
    assert.ok(!statements.some(statement => statement.sql === AUTH_MUTATION_LOCK_SQL),
      'SQLite must not issue the PostgreSQL advisory statement');
    assert.equal(writeIndex, 0, 'SQLite starts directly with the session write');
  }
}

for (const kind of ['pg', 'sqlite']) {
  test(`logout takes the auth boundary before the session revoke (${kind})`, async () => {
    const { db, transactions } = sessionTransactionStorage(kind, {
      txGet: sql => {
        if (/^UPDATE sessions SET revoked_at/.test(sql)) return { user_id: 'user-id' };
        if (/^SELECT id FROM users WHERE id = \?/.test(sql)) return { id: 'user-id' };
        return undefined;
      },
    });
    await logout(db, { session_id: 'session-id' }, { ip: '203.0.113.5', userAgent: 'Synthetic agent' });
    assert.equal(transactions.length, 1);
    assertSessionBoundary(transactions[0], kind, /^UPDATE sessions SET revoked_at/);
  });

  test(`expired-session audit takes the auth boundary before the session write (${kind})`, async () => {
    const { db, transactions } = sessionTransactionStorage(kind, {
      outerGet: async sql => {
        if (/FROM sessions s JOIN users u/.test(sql)) return undefined;
        if (/SELECT id FROM sessions WHERE token_hash/.test(sql)) return { id: 'expired-session' };
        return undefined;
      },
      txGet: sql => {
        if (/^UPDATE sessions SET expiry_logged_at/.test(sql)) return { user_id: 'user-id' };
        if (/^SELECT id FROM users WHERE id = \?/.test(sql)) return { id: 'user-id' };
        return undefined;
      },
    });
    await assert.rejects(
      authenticate(db, `sa_session=${'a'.repeat(43)}`, { ip: '203.0.113.5', userAgent: 'Synthetic agent' }),
      error => error.code === 'AUTH_REQUIRED');
    assert.equal(transactions.length, 1);
    assertSessionBoundary(transactions[0], kind, /^UPDATE sessions SET expiry_logged_at/);
  });

  test(`password login session creation takes the auth boundary before the user lock (${kind})`, async () => {
    const password = 'Synthetic password';
    const passwordHash = await hashPassword(password);
    const user = {
      id: 'user-id', email: 'user@example.invalid', name: 'Synthetic User', language: 'en',
      shared_demo: false, demo_sandbox: false, password_hash: passwordHash, password_algo: 'scrypt',
      disabled_at: null,
    };
    const { db, transactions } = sessionTransactionStorage(kind, {
      outerGet: async () => user,
      txGet: sql => {
        if (/^UPDATE users SET id = id/.test(sql)) return user;
        if (/^SELECT id FROM users WHERE id = \?/.test(sql)) return { id: 'user-id' };
        return undefined;
      },
    });
    const limiter = createLoginLimiter();
    const result = await login(db, { email: 'user@example.invalid', password }, {
      ip: '203.0.113.5', userAgent: 'Synthetic agent', limiter,
    });
    assert.equal(result.user.id, 'user-id');
    assert.equal(transactions.length, 1);
    const statements = transactions[0];
    if (kind === 'pg') {
      assert.equal(statements[0].method, 'get');
      assert.equal(statements[0].sql, AUTH_MUTATION_LOCK_SQL);
      assert.deepEqual(statements[0].params, [AUTH_MUTATION_LOCK_NAMESPACE]);
      assert.match(statements[1].sql, /^UPDATE users SET id = id/);
    } else {
      assert.ok(!statements.some(statement => statement.sql === AUTH_MUTATION_LOCK_SQL));
      assert.match(statements[0].sql, /^UPDATE users SET id = id/);
    }
  });
}

test('the boundary namespace is a stable int4 and the SQL keys on the current schema hash', () => {
  assert.ok(Number.isInteger(AUTH_MUTATION_LOCK_NAMESPACE) &&
    AUTH_MUTATION_LOCK_NAMESPACE >= 0 && AUTH_MUTATION_LOCK_NAMESPACE < 2 ** 31,
  `${AUTH_MUTATION_LOCK_NAMESPACE} must fit a signed int4`);
  // Two-argument form with a single bound namespace placeholder; the second
  // key is computed in PostgreSQL from the current schema.
  assert.equal((AUTH_MUTATION_LOCK_SQL.match(/\?/g) || []).length, 1);
  assert.match(AUTH_MUTATION_LOCK_SQL, /current_schema\(\)/);
  assert.match(AUTH_MUTATION_LOCK_SQL, /hashtext\(/);
});
