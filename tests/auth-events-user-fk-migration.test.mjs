import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SqliteStorage } from '../server/storage/sqlite.mjs';
import { openDb, closeDb } from '../server/db.mjs';
import { migrate } from '../server/migrations/index.mjs';
import { pruneAuthEvents } from '../server/retention.mjs';
import { observeMigrations } from './helpers/migrations.mjs';

const daysAgo = days => new Date(Date.now() - days * 86_400_000).toISOString();

async function temporaryDb(t) {
  const directory = await mkdtemp(join(tmpdir(), 'siteassistant-auth-fk-'));
  const db = await openDb(join(directory, 'app.db'), { driver: 'sqlite' });
  t.after(async () => {
    await closeDb(db);
    await rm(directory, { recursive: true, force: true });
  });
  return db;
}

async function temporaryFile(t) {
  const directory = await mkdtemp(join(tmpdir(), 'siteassistant-auth-fk-'));
  const db = new SqliteStorage(join(directory, 'app.db'));
  await db.exec('PRAGMA foreign_keys = ON;');
  t.after(async () => { await db.close(); await rm(directory, { recursive: true, force: true }); });
  return db;
}

test('migration 111 applies on a fresh database and enforces the reference', async t => {
  const db = await temporaryDb(t);
  assert.deepEqual(await db.all('PRAGMA foreign_key_check'), []);
  const foreignKeys = await db.all("SELECT * FROM pragma_foreign_key_list('auth_events')");
  assert.equal(foreignKeys.length, 1);
  assert.equal(foreignKeys[0].table, 'users');
  assert.equal(foreignKeys[0].from, 'user_id');
  assert.equal(foreignKeys[0].to, 'id');
  assert.equal(String(foreignKeys[0].on_delete).toUpperCase(), 'SET NULL');
  const triggers = await db.all("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'auth_events' ORDER BY name");
  assert.deepEqual(triggers.map(row => row.name), ['auth_events_no_delete', 'auth_events_no_update']);
  const index = await db.get("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'auth_events_login_at'");
  assert.ok(index);
});

test('migration 111 nulls orphan auth_events rows and keeps foreign_key_check clean', async t => {
  const db = await temporaryFile(t);
  const committed = [];
  await migrate(observeMigrations(db, committed, async version => {
    if (version !== '110') return;
    // A failed login on a disabled account between preflight and the
    // deletion stage: the row is inserted after the reference check, before
    // the deletion transaction opens.
    await db.exec('PRAGMA foreign_keys = OFF');
    await db.run(`INSERT INTO auth_events (id, user_id, event, outcome, ip, user_agent, detail_json, created_at)
      VALUES ('orphan-login', 'missing-user', 'login.failure', 'failure', NULL, NULL, '{}', ?)`, daysAgo(5));
    await db.exec('PRAGMA foreign_keys = ON');
  }), { driver: 'sqlite', demoSandbox: false });
  assert.ok(committed.includes('111'));
  const orphan = await db.get("SELECT user_id FROM auth_events WHERE id = 'orphan-login'");
  assert.equal(orphan.user_id, null);
  assert.deepEqual(await db.all('PRAGMA foreign_key_check'), []);
});

test('deleting the account directly nulls the dependent events, and the append-only triggers still refuse an update', async t => {
  const db = await temporaryDb(t);
  const at = daysAgo(120);
  await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
    VALUES ('fk-user', 'fk@example.invalid', 'FK', 'hash', 'scrypt', ?)`, at);
  await db.run(`INSERT INTO auth_events (id, user_id, event, outcome, detail_json, created_at)
    VALUES ('fk-event', 'fk-user', 'login.failure', 'failure', '{}', ?)`, at);

  await assert.rejects(
    db.run("UPDATE auth_events SET outcome = 'success' WHERE id = 'fk-event'"),
    /auth_events is append-only/);

  await db.run("DELETE FROM users WHERE id = 'fk-user'");
  const event = await db.get("SELECT user_id FROM auth_events WHERE id = 'fk-event'");
  assert.equal(event.user_id, null);
});

test('retention pruning still works after the rebuild, and a plain DELETE is still refused', async t => {
  const db = await temporaryDb(t);
  const at = daysAgo(120);
  await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
    VALUES ('fk-user', 'fk@example.invalid', 'FK', 'hash', 'scrypt', ?)`, at);
  await db.run(`INSERT INTO auth_events (id, user_id, event, outcome, detail_json, created_at)
    VALUES ('fk-old-event', 'fk-user', 'login.success', 'success', '{}', ?)`, at);

  await assert.rejects(
    db.run("DELETE FROM auth_events WHERE id = 'fk-old-event'"),
    /auth_events is append-only/);

  const deleted = await pruneAuthEvents(db, { cutoff: daysAgo(90) });
  assert.equal(deleted, 1);
  assert.deepEqual(await db.all("SELECT id FROM auth_events WHERE id = 'fk-old-event'"), []);
});
