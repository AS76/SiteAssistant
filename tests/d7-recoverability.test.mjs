import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { openDb, closeDb } from '../server/db.mjs';
import { migrate } from '../server/migrations/index.mjs';
import { translatePlaceholders } from '../server/storage/pg.mjs';
import { versions } from './helpers/migrations.mjs';

// D7 (docs/d7-recoverability.md): pins the observed application/schema
// compatibility behaviour that had no direct coverage — a database whose
// schema_migrations registry contains a version this application does not
// ship is neither rejected nor downgraded at startup. The runner only
// consults the registry for the files it ships (server/migrations/index.mjs),
// so an unknown future row is preserved and migrate() is a no-op. This is
// the mechanism behind the application-rollback limit: redeploying the
// previous release leaves the newer schema in place.
test('D7: a registry row for an unshipped future version is preserved and never downgraded', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'siteassistant-d7-'));
  const path = join(directory, 'test.db');
  t.after(() => rm(directory, { recursive: true, force: true }));

  let db = await openDb(path, { driver: 'sqlite' });
  const applied = (await db.all('SELECT version FROM schema_migrations ORDER BY version')).map(row => row.version);
  t.assert.deepStrictEqual(applied, versions);
  t.assert.strictEqual(applied.at(-1), '127');
  // A second pass over the same file applies nothing and changes nothing.
  t.assert.strictEqual(await migrate(db, { driver: 'sqlite', demoSandbox: false }), 0);
  await db.run("INSERT INTO schema_migrations VALUES ('999', '2027-01-01T00:00:00.000Z')");
  await closeDb(db);

  // Reopening with the older application: no guard rejects the newer schema,
  // no migration runs, and the unknown row survives untouched.
  db = await openDb(path, { driver: 'sqlite' });
  t.after(async () => { if (db.isOpen) await closeDb(db); });
  t.assert.strictEqual(await migrate(db, { driver: 'sqlite', demoSandbox: false }), 0);
  const after = (await db.all('SELECT version FROM schema_migrations ORDER BY version')).map(row => row.version);
  t.assert.deepStrictEqual(after, [...versions, '999']);
});

// G2 evidence gap (docs/d7-recoverability.md addendum 2027-01-02): the same
// reconstruction on the PostgreSQL dialect, in-process via PGlite only —
// not a real external PostgreSQL server. Pins that every shipped pg
// migration applies from an empty schema, ends at 127, and a second pass
// is a byte-identical no-op.
test('D7/G2: PostgreSQL-dialect migrations reconstruct from an empty PGlite schema and repeat as a no-op', async t => {
  const pg = new PGlite();
  t.after(() => pg.close());
  await pg.exec('CREATE SCHEMA d7_recoverability_test; SET search_path TO d7_recoverability_test;');
  const adapt = connection => ({
    exec: sql => connection.exec(sql),
    get: async (sql, ...params) => (await connection.query(translatePlaceholders(sql), params)).rows[0],
    all: async (sql, ...params) => (await connection.query(translatePlaceholders(sql), params)).rows,
    run: (sql, ...params) => connection.query(translatePlaceholders(sql), params),
  });
  const db = { ...adapt(pg), transaction: fn => pg.transaction(tx => fn(adapt(tx))) };

  t.assert.strictEqual(await migrate(db, { driver: 'pg', demoSandbox: false }), versions.length);
  const applied = await db.all('SELECT version, applied_at FROM schema_migrations ORDER BY version');
  t.assert.deepStrictEqual(applied.map(row => row.version), versions);
  t.assert.strictEqual(applied.at(-1).version, '127');
  for (const row of applied) t.assert.ok(Number.isFinite(Date.parse(row.applied_at)));

  t.assert.strictEqual(await migrate(db, { driver: 'pg', demoSandbox: false }), 0);
  t.assert.deepStrictEqual(await db.all('SELECT version, applied_at FROM schema_migrations ORDER BY version'), applied);

  const tables = (await db.all("SELECT table_name FROM information_schema.tables WHERE table_schema = 'd7_recoverability_test' AND table_type = 'BASE TABLE'"))
    .map(row => row.table_name);
  for (const table of ['schema_migrations', 'sites', 'tasks', 'users', 'diary', 'punch_items', 'privacy_consent_events']) {
    t.assert.ok(tables.includes(table), `missing table ${table} in reconstructed pg schema`);
  }
});
