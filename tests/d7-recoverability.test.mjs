import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, closeDb } from '../server/db.mjs';
import { migrate } from '../server/migrations/index.mjs';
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
