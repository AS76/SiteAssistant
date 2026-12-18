import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { SqliteStorage } from '../server/storage/sqlite.mjs';
import { translatePlaceholders } from '../server/storage/pg.mjs';
import { migrate } from '../server/migrations/index.mjs';
import { tokenHash } from '../server/auth.mjs';
import { accessRequestsOpen, decideSignup, readSignupRequest, requestSignup } from '../server/signup.mjs';

const email = 'applicant@example.invalid';
const token = 'A'.repeat(43);

// Same in-process PostgreSQL adapter as the audit and HSE suites: real pg
// semantics without a database service.
async function database(t, driver) {
  if (driver === 'sqlite') {
    const db = new SqliteStorage(':memory:');
    await db.exec('PRAGMA foreign_keys = ON');
    t.after(() => db.close());
    await migrate(db, { driver });
    return db;
  }
  const pg = new PGlite();
  t.after(() => pg.close());
  const adapt = connection => ({
    exec: sql => connection.exec(sql),
    all: async (sql, ...values) => (await connection.query(translatePlaceholders(sql), values)).rows,
    get: async (sql, ...values) => (await connection.query(translatePlaceholders(sql), values)).rows[0],
    run: async (sql, ...values) => ({ rowCount: (await connection.query(translatePlaceholders(sql), values)).affectedRows }),
    isUniqueViolation: error => error.code === '23505',
  });
  const db = { ...adapt(pg), transaction: fn => pg.transaction(tx => fn(adapt(tx))) };
  await migrate(db, { driver });
  return db;
}

function useEnv(t, value) {
  const previous = process.env.ACCESS_REQUESTS_OPEN;
  process.env.ACCESS_REQUESTS_OPEN = value;
  t.after(() => {
    if (previous === undefined) delete process.env.ACCESS_REQUESTS_OPEN;
    else process.env.ACCESS_REQUESTS_OPEN = previous;
  });
}

async function seedPending(db) {
  await db.run(`INSERT INTO signup_requests
    (id, email, decision_token_hash, status, requested_at, language)
    VALUES (?, ?, ?, 'pending', ?, 'it')`,
  randomUUID(), email, tokenHash(token), new Date().toISOString());
}

test('accessRequestsOpen ignores the legacy environment flag and always fails closed', t => {
  for (const value of [undefined, '', '0', '1', 'true', 'TRUE', ' true ']) {
    const previous = process.env.ACCESS_REQUESTS_OPEN;
    try {
      if (value === undefined) delete process.env.ACCESS_REQUESTS_OPEN;
      else process.env.ACCESS_REQUESTS_OPEN = value;
      t.assert.strictEqual(accessRequestsOpen(), false, String(value));
      // Even a forged environment object cannot reopen the legacy flow.
      t.assert.strictEqual(accessRequestsOpen({ ACCESS_REQUESTS_OPEN: '1' }), false, String(value));
    } finally {
      if (previous === undefined) delete process.env.ACCESS_REQUESTS_OPEN;
      else process.env.ACCESS_REQUESTS_OPEN = previous;
    }
  }
});

for (const driver of ['sqlite', 'pg']) {
  test(`requestSignup and decideSignup stay closed under ACCESS_REQUESTS_OPEN=1/true (${driver})`, async t => {
    const db = await database(t, driver);
    const mail = [];
    const mailer = async message => { mail.push(message); };
    for (const value of ['1', 'true']) {
      useEnv(t, value);
      // No legacy request may be created, even when owner/public URL preflight
      // is missing: the closure is checked before any other requirement.
      await t.assert.rejects(() => requestSignup(db, email, {
        mailer, ownerEmail: '', publicUrl: '',
      }), { status: 403, code: 'ACCESS_REQUESTS_CLOSED' });
      t.assert.deepStrictEqual(await db.all('SELECT * FROM signup_requests'), []);
      t.assert.deepStrictEqual(await db.all('SELECT * FROM users'), []);
      t.assert.strictEqual(mail.length, 0);

      // A legacy pending row stays pending: neither GET-side read nor an
      // approve/reject call may touch it, create accounts, consume tokens or mail.
      await seedPending(db);
      const before = await db.get('SELECT * FROM signup_requests WHERE email = ?', email);
      await t.assert.rejects(() => readSignupRequest(db, token), {
        status: 403, code: 'ACCESS_REQUESTS_CLOSED',
      });
      for (const decision of ['approve', 'reject', 'delete', '']) {
        await t.assert.rejects(() => decideSignup(db, token, decision, {
          mailer, demoSandbox: true, publicUrl: value === '1' ? '' : 'https://app.example.invalid',
        }), { status: 403, code: 'ACCESS_REQUESTS_CLOSED' });
      }
      // Malformed and expired tokens are also refused by the closure first.
      await t.assert.rejects(() => decideSignup(db, 'not-a-token', 'approve', {
        mailer, demoSandbox: true, publicUrl: 'https://app.example.invalid',
      }), { status: 403, code: 'ACCESS_REQUESTS_CLOSED' });
      await db.run('UPDATE signup_requests SET requested_at = ? WHERE email = ?',
        '2000-01-01T00:00:00.000Z', email);
      await t.assert.rejects(() => decideSignup(db, token, 'approve', {
        mailer, demoSandbox: true, publicUrl: 'https://app.example.invalid',
      }), { status: 403, code: 'ACCESS_REQUESTS_CLOSED' });

      const after = await db.get('SELECT * FROM signup_requests WHERE email = ?', email);
      t.assert.strictEqual(after.status, 'pending');
      t.assert.strictEqual(after.decided_at, null);
      t.assert.strictEqual(after.email, before.email);
      t.assert.strictEqual(after.decision_token_hash, before.decision_token_hash);
      t.assert.deepStrictEqual(await db.all('SELECT * FROM users'), []);
      t.assert.deepStrictEqual(await db.all('SELECT * FROM site_members'), []);
      t.assert.deepStrictEqual(await db.all('SELECT * FROM sessions'), []);
      t.assert.deepStrictEqual(await db.all('SELECT * FROM password_resets'), []);
      t.assert.deepStrictEqual(await db.all("SELECT * FROM auth_events WHERE event = 'signup.approved'"), []);
      t.assert.strictEqual(mail.length, 0);
      await db.run('DELETE FROM signup_requests');
    }
  });
}
