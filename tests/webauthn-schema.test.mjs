import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { SqliteStorage } from '../server/storage/sqlite.mjs';
import { translatePlaceholders } from '../server/storage/pg.mjs';
import { createWebAuthn } from '../server/webauthn.mjs';
import { migrate } from '../server/migrations/index.mjs';
import { applyRetention, planRetention, retentionPolicy } from '../server/retention.mjs';

async function openSchemaDb(t, driver) {
  if (driver === 'sqlite') {
    const db = new SqliteStorage(':memory:');
    t.after(() => db.close());
    await db.exec('PRAGMA foreign_keys = ON');
    return db;
  }
  const pg = new PGlite();
  t.after(() => pg.close());
  const adapt = connection => ({
    kind: 'pg',
    exec: sql => connection.exec(sql),
    get: async (sql, ...params) => (await connection.query(translatePlaceholders(sql), params)).rows[0],
    all: async (sql, ...params) => (await connection.query(translatePlaceholders(sql), params)).rows,
    run: async (sql, ...params) => {
      const result = await connection.query(translatePlaceholders(sql), params);
      return { rowCount: result.affectedRows ?? result.rowCount ?? 0 };
    },
  });
  return { ...adapt(pg), transaction: fn => pg.transaction(tx => fn(adapt(tx))) };
}

for (const driver of ['sqlite', 'pg']) {
  test(`035 WebAuthn schema constraints and append-only audit on ${driver}`, async t => {
    const db = await openSchemaDb(t, driver);
    await migrate(db, { driver });
    const user = randomUUID(), id = randomUUID(), at = '2026-01-01T00:00:00.000Z';
    await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
      VALUES (?, 'test@example.invalid', 'Synthetic user', 'unused', 'scrypt', ?)`, user, at);
    t.assert.equal((await db.get('SELECT email_verified_at FROM users WHERE id = ?', user)).email_verified_at, null);
    const insert = (id, owner, credential) => db.run(`INSERT INTO webauthn_credentials
      (id, user_id, credential_id, public_key, sign_count, transports, name, backup_eligible, backup_state, user_verified, created_at)
      VALUES (?, ?, ?, ?, 0, '[]', 'Test passkey', ?, ?, ?, ?)`, id, owner, credential, Buffer.from([1, 2]), 1, 0, 1, at);
    await insert(id, user, 'synthetic-key');
    const stored = await db.get('SELECT public_key, transports FROM webauthn_credentials WHERE id = ?', id);
    t.assert.deepEqual([...stored.public_key], [1, 2]);
    t.assert.deepEqual(JSON.parse(stored.transports), []);
    const api = createWebAuthn(db, { rpID: 'example.invalid', origin: 'https://example.invalid',
      authenticationOptions: async options => ({ ...options, challenge: 'synthetic-challenge' }),
    });
    t.assert.deepEqual((await api.credentials({ id: user }))[0].transports, []);
    t.assert.deepEqual((await api.loginOptions({ email: 'test@example.invalid' })).allowCredentials,
      [{ id: 'synthetic-key', transports: [] }]);
    await t.assert.rejects(() => insert(randomUUID(), user, 'synthetic-key'), /unique/i);
    await t.assert.rejects(() => insert(randomUUID(), randomUUID(), 'other-key'), /foreign key/i);
    await t.assert.rejects(() => db.run(`INSERT INTO webauthn_challenges
      (id, kind, challenge_hash, expires_at, created_at) VALUES (?, 'invalid', 'hash', ?, ?)`, randomUUID(), at, at), /check/i);
    await db.run(`INSERT INTO auth_events (id, user_id, event, outcome, detail_json, created_at)
      VALUES (?, ?, 'test', 'success', '{}', ?)`, randomUUID(), user, at);
    await t.assert.rejects(() => db.run("UPDATE auth_events SET outcome = 'failure'"), /append-only/i);
    await t.assert.rejects(() => db.run('DELETE FROM auth_events'), /append-only/i);
    await db.run('DELETE FROM users WHERE id = ?', user);
    t.assert.equal((await db.all('SELECT * FROM webauthn_credentials')).length, 0);
    t.assert.equal((await db.all('SELECT * FROM auth_events')).length, 1);
    // The FK anonymises the event together with the account: the row survives,
    // with user_id set to NULL, never as a dangling reference.
    t.assert.equal((await db.get('SELECT user_id FROM auth_events')).user_id, null);
    await db.run(`INSERT INTO auth_events (id, user_id, event, outcome, detail_json, created_at)
      VALUES (?, NULL, 'test', 'failure', '{}', ?)`, randomUUID(), at);
    // The anonymised event plus the intentionally anonymous one.
    t.assert.equal((await db.all('SELECT * FROM auth_events WHERE user_id IS NULL')).length, 2);
    const sessions = await db.all('SELECT auth_method, assurance, last_seen_at, credential_id FROM sessions');
    t.assert.deepEqual(sessions, []);
    if (driver === 'pg') {
      await t.assert.rejects(() => db.exec('TRUNCATE auth_events'), /append-only/i);
      const columns = await db.all("SELECT table_name, column_name, udt_name FROM information_schema.columns WHERE table_schema = 'public'");
      for (const [table, column, type] of [
        ['webauthn_credentials', 'public_key', 'bytea'], ['webauthn_credentials', 'user_id', 'uuid'],
        ['webauthn_credentials', 'backup_state', 'bool'], ['webauthn_challenges', 'expires_at', 'timestamptz'],
        ['sessions', 'credential_id', 'uuid'],
      ]) t.assert.equal(columns.find(c => c.table_name === table && c.column_name === column).udt_name, type);
    }
  });

  test(`retention deletes only expired WebAuthn challenges on ${driver === 'pg' ? 'PGlite' : 'SQLite'}`, async t => {
    const db = await openSchemaDb(t, driver);
    await migrate(db, { driver });
    const now = new Date('2026-06-15T12:00:00.000Z');
    const shift = ms => new Date(now.getTime() + ms).toISOString();
    const userId = randomUUID(), credentialId = randomUUID();
    const expiredUnused = randomUUID(), expiredUsed = randomUUID();
    const unexpiredUsed = randomUUID(), unexpiredUnused = randomUUID();
    await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
      VALUES (?, 'retention-schema@example.invalid', 'Synthetic retention user', 'unused', 'scrypt', ?)`,
    userId, shift(-200 * 86400000));
    await db.run(`INSERT INTO webauthn_credentials
      (id, user_id, credential_id, public_key, sign_count, transports, name, backup_eligible, backup_state, user_verified, created_at)
      VALUES (?, ?, 'synthetic-credential-retention', ?, 0, '[]', 'Synthetic test passkey', TRUE, FALSE, TRUE, ?)`,
    credentialId, userId, Buffer.from([1, 2]), shift(-100 * 86400000));
    const insert = (id, { expiresAt, usedAt = null }) => db.run(`INSERT INTO webauthn_challenges
      (id, user_id, kind, challenge_hash, expires_at, used_at, created_at)
      VALUES (?, ?, 'authentication', ?, ?, ?, ?)`,
    id, userId, `synthetic-schema-challenge-${id}`, expiresAt, usedAt, now.toISOString());
    await insert(expiredUnused, { expiresAt: shift(-60000) });
    await insert(expiredUsed, { expiresAt: shift(-60000), usedAt: shift(-90000) });
    await insert(unexpiredUsed, { expiresAt: shift(60000), usedAt: shift(-30000) });
    await insert(unexpiredUnused, { expiresAt: shift(60000) });

    const plan = await planRetention(db, { now, policy: retentionPolicy({}) });
    t.assert.equal(plan.cutoffs.webauthnChallenges, now.toISOString());
    t.assert.equal(plan.counts.expiredWebauthnChallenges, 2);
    const logs = [];
    const applied = await applyRetention(db, plan, { apply: true, now, log: entry => logs.push(entry) });
    t.assert.equal(applied.deleted.expiredWebauthnChallenges, 2);
    t.assert.deepEqual(logs.find(entry => entry.step === 'expiredWebauthnChallenges'), {
      step: 'expiredWebauthnChallenges', planned: 2, deleted: 2, applied: true, skipped: null, at: now.toISOString(),
    });
    const remaining = (await db.all('SELECT id FROM webauthn_challenges')).map(row => row.id).sort();
    t.assert.deepEqual(remaining, [unexpiredUsed, unexpiredUnused].sort());
    const credential = await db.get(
      'SELECT id, user_id, credential_id FROM webauthn_credentials WHERE id = ?', credentialId);
    t.assert.equal(credential.id, credentialId);
    t.assert.equal(credential.user_id, userId);
    t.assert.equal(credential.credential_id, 'synthetic-credential-retention');
    const user = await db.get(
      'SELECT id, email, password_hash, disabled_at, restricted_at FROM users WHERE id = ?', userId);
    t.assert.equal(user.id, userId);
    t.assert.equal(user.email, 'retention-schema@example.invalid');
    t.assert.equal(user.password_hash, 'unused');
    t.assert.equal(user.disabled_at, null);
    t.assert.equal(user.restricted_at, null);
  });
}
