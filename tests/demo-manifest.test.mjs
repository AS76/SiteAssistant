import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

// No module-level environment assignments: this suite runs in the same process
// as unrelated suites (tests/index.js imports everything once), so every
// environment change is scoped with withEnv() and restored in `finally`. The
// final test below asserts that none of the keys this suite touches survives
// it.
const ENV_KEYS = ['APP_ENV', 'NODE_ENV', 'DEMO_REFERENCE_DAY', 'DATA_DIR', 'DB_DRIVER', 'NORTHLINE_SEED_PASSWORD', 'TZ'];
const INITIAL_ENV = Object.fromEntries(ENV_KEYS.map(key => [key, process.env[key]]));

import { openDb, closeDb } from '../server/db.mjs';
import { FORMAT_VERSION, buildManifest, canonicalJson, canonicalScalar, verifyManifest } from '../server/demo-manifest.mjs';
import { SqliteStorage } from '../server/storage/sqlite.mjs';
import { provisionDemoFixture } from './helpers/demo-seed.mjs';
import { wbsDatabase } from './helpers/wbs.mjs';

const REPO_ROOT = join(import.meta.dirname, '..');
const SEED_PASSWORD = 'synthetic-demo-password';
const REFERENCE_DAY = '2026-12-08';
const OPTIONS = { dataset: 'demo', seedVersion: 'synthetic-test-checkout', referenceDay: REFERENCE_DAY };

// Saves every key, sets the requested values and restores each one in
// `finally`, deleting keys that were absent. `null` deletes a key for the
// duration of the operation.
async function withEnv(values, operation) {
  const previous = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  try {
    for (const [key, value] of Object.entries(values)) {
      if (value === null) delete process.env[key];
      else process.env[key] = value;
    }
    return await operation();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

// buildManifest and verifyManifest require APP_ENV=demo on every call, so the
// manifest operations run with the value scoped and restored.
const buildManifestDemo = (db, options) => withEnv({ APP_ENV: 'demo' }, () => buildManifest(db, options));
const verifyManifestDemo = (db, expected) => withEnv({ APP_ENV: 'demo' }, () => verifyManifest(db, expected));

let seedModules;
async function seeds() {
  // Imported lazily, and only while DEMO_REFERENCE_DAY is set, because both
  // seed modules capture the reference day when they load.
  seedModules ??= await withEnv({ DEMO_REFERENCE_DAY: REFERENCE_DAY }, () => Promise.all([
    import('../server/seed-demo.mjs'),
    import('../server/seed-northline.mjs'),
  ]));
  return { applyDemo: seedModules[0].apply, applyNorthline: seedModules[1].apply,
    mediaPlan: seedModules[0].mediaPlan, northlinePlan: seedModules[1].plan };
}

// Migrations, demo marker, FITT, then Northline — the same order and inputs as
// the documented provisioning flow. The old base seed is never called.
async function seedDemo(db, { northline = true } = {}) {
  await provisionDemoFixture(db);
  await withEnv({ APP_ENV: 'demo' }, async () => {
    const { applyDemo, applyNorthline } = await seeds();
    await applyDemo(db);
    if (northline) await applyNorthline(db, { password: SEED_PASSWORD });
  });
  return db;
}

async function sqliteDemo(t, path = ':memory:') {
  const db = await openDb(path, { driver: 'sqlite' });
  t.after(async () => { if (db.isOpen) await closeDb(db); });
  return db;
}

async function tempSqlitePath(t) {
  const dir = await mkdtemp(join(tmpdir(), 'demo-manifest-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, 'demo.db');
}

function cli(args, { env = {}, path }) {
  return spawnSync(process.execPath, args, {
    cwd: REPO_ROOT,
    // The CLI selects the engine from DB_DRIVER: force SQLite so the file
    // fixture works unchanged in the real-PostgreSQL CI job as well.
    env: { ...process.env, APP_ENV: 'demo', DEMO_REFERENCE_DAY: REFERENCE_DAY, DATA_DIR: path, DB_DRIVER: '', DATABASE_URL: '', ...env },
    encoding: 'utf8',
  });
}

test('canonical synthetic-demo manifest', async t => {
  const shared = await seedDemo(await sqliteDemo(t));
  const sharedManifest = await buildManifestDemo(shared, OPTIONS);

  await t.test('two independent builds produce identical canonical manifests', async () => {
    const other = await seedDemo(await sqliteDemo(t));
    const otherManifest = await buildManifestDemo(other, OPTIONS);
    assert.equal(sharedManifest.dialect, 'sqlite');
    assert.equal(otherManifest.dialect, 'sqlite');
    assert.equal(otherManifest.format_version, FORMAT_VERSION);
    assert.equal(otherManifest.aggregate_sha256, sharedManifest.aggregate_sha256);
    assert.deepEqual(otherManifest.tables, sharedManifest.tables);
    assert.equal(canonicalJson(otherManifest), canonicalJson(sharedManifest));

    // The five deterministic FITT owners carry the same ids in both builds, while
    // their salted hashes differ: the aggregate above still matches, so
    // password_hash is proven excluded rather than merely unasserted.
    const ownerHashes = db => db.all("SELECT id, password_hash FROM users WHERE email LIKE '%@fitt.invalid' ORDER BY id");
    const sharedOwners = await ownerHashes(shared);
    const otherOwners = await ownerHashes(other);
    assert.equal(sharedOwners.length, 5);
    assert.deepEqual(otherOwners.map(owner => owner.id), sharedOwners.map(owner => owner.id));
    assert.ok(sharedOwners.every((owner, index) => owner.password_hash !== otherOwners[index].password_hash),
      'each apply draws a fresh salted scrypt hash');
  });

  await t.test('FITT-only and combined manifests have the expected table groups and counts', async () => {
    const fittOnly = await sqliteDemo(t);
    await seedDemo(fittOnly, { northline: false });
    const fittManifest = await buildManifestDemo(fittOnly, OPTIONS);
    const { northlinePlan, mediaPlan } = await seeds();
    const fittMedia = mediaPlan().length;
    const northlineCounts = northlinePlan().counts;

    // Tables only the Northline dataset populates are empty in the FITT-only
    // manifest and seeded in the combined one. Attachments are not in this list:
    // FITT now declares one attachment per media entry.
    const northlineOnly = ['tools', 'places', 'wbs_place_links',
      'assets', 'asset_positions', 'asset_replacements', 'documents', 'document_revisions',
      'document_revision_events', 'document_events', 'correspondence', 'correspondence_recipients',
      'correspondence_events', 'correspondence_transmittal_items', 'correspondence_snapshots',
      'quality_ncr_counters', 'quality_ncrs', 'quality_ncr_responses', 'quality_ncr_events',
      'quality_wir_counters', 'quality_wirs', 'quality_wir_events',
      'registry_companies', 'registry_teams',
      'itp_points', 'itp_point_events', 'punch_items', 'punch_item_events',
      'weekly_commitments', 'weekly_commitment_snapshots', 'weekly_commitment_snapshot_items',
      'weekly_commitment_events', 'handover_dossiers', 'handover_dossier_revisions',
      'handover_revision_refs',
      'progress_declarations', 'progress_declaration_events', 'audit_events'];
    for (const table of northlineOnly) {
      assert.equal(fittManifest.tables[table].count, 0, `${table} must be empty without Northline`);
      assert.ok(sharedManifest.tables[table].count > 0, `${table} must be seeded by Northline`);
    }

    // Concrete FITT invariants from the seed plan.
    assert.equal(fittManifest.tables.sites.count, 5);
    assert.equal(fittManifest.tables.users.count, 6);
    assert.equal(fittManifest.tables.site_members.count, 6);
    assert.equal(fittManifest.tables.diary.count, 161);
    assert.equal(fittManifest.tables.tasks.count, 46);
    assert.equal(fittManifest.tables.shipments.count, 4);
    assert.equal(fittManifest.tables.attachments.count, fittMedia,
      'FITT persists one attachment per media entry');

    // Concrete combined invariants and the additive rule per Northline table:
    // the combined count equals the FITT-only count plus the Northline plan.
    assert.equal(sharedManifest.tables.sites.count, 7);
    assert.equal(sharedManifest.tables.users.count, 17);
    assert.equal(sharedManifest.tables.site_members.count, 24);
    assert.equal(sharedManifest.tables.diary.count, 249);
    assert.equal(sharedManifest.tables.tasks.count, 82);
    for (const [table, count] of Object.entries(northlineCounts)) {
      assert.equal(sharedManifest.tables[table].count, (fittManifest.tables[table]?.count ?? 0) + count,
        `combined ${table} count must equal the FITT-only count plus the Northline plan`);
    }
    // The ownership ledger is part of the covered dataset state.
    assert.ok(fittManifest.tables.demo_seed_records.count > 0);
    assert.ok(sharedManifest.tables.demo_seed_records.count > 0);
  });

  await t.test('verify fails on tampering, names table and key, and ignores the excluded column', async () => {
    // One tasks.title change.
    const task = await shared.get('SELECT id FROM tasks ORDER BY id LIMIT 1');
    const before = await shared.get('SELECT title FROM tasks WHERE id = ?', task.id);
    await shared.run('UPDATE tasks SET title = ? WHERE id = ?', `${before.title} tampered`, task.id);
    let result = await verifyManifestDemo(shared, sharedManifest);
    assert.equal(result.ok, false);
    assert.ok(result.differences.some(d =>
      d.table === 'tasks' && d.key === `["${task.id}"]` && d.reason === 'row-hash'));
    await shared.run('UPDATE tasks SET title = ? WHERE id = ?', before.title, task.id);
    assert.equal((await verifyManifestDemo(shared, sharedManifest)).ok, true);

    // One deleted diary row is a count mismatch, and the row key is named.
    const diary = await shared.get('SELECT * FROM diary ORDER BY id LIMIT 1');
    await shared.run('DELETE FROM diary WHERE id = ?', diary.id);
    result = await verifyManifestDemo(shared, sharedManifest);
    assert.equal(result.ok, false);
    assert.ok(result.differences.some(d => d.table === 'diary' && d.reason === 'count'));
    assert.ok(result.differences.some(d =>
      d.table === 'diary' && d.key === `["${diary.id}"]` && d.reason === 'missing-row'));
    const diaryColumns = Object.keys(diary);
    await shared.run(`INSERT INTO diary (${diaryColumns.join(', ')}) VALUES (${diaryColumns.map(() => '?').join(', ')})`,
      ...diaryColumns.map(column => diary[column]));
    assert.equal((await verifyManifestDemo(shared, sharedManifest)).ok, true);

    // A non-demo site is an unregistered row: verification fails on scope.
    const siteId = randomUUID();
    await shared.run(`INSERT INTO sites (id, code, name, created_at, demo_sandbox)
      VALUES (?, 'NON-DEMO', 'Synthetic non-demo site', '2026-11-01T08:00:00.000Z', FALSE)`, siteId);
    result = await verifyManifestDemo(shared, sharedManifest);
    assert.equal(result.ok, false);
    assert.ok(result.differences.some(d => d.table === 'sites' && d.reason === 'count'));
    assert.ok(result.differences.some(d =>
      d.table === 'sites' && d.key === `["${siteId}"]` && d.reason === 'extra-row'));
    await shared.run('DELETE FROM sites WHERE id = ?', siteId);
    assert.equal((await verifyManifestDemo(shared, sharedManifest)).ok, true);

    // Changing only the excluded password_hash column leaves the manifest valid.
    const user = await shared.get('SELECT id, password_hash FROM users ORDER BY id LIMIT 1');
    await shared.run("UPDATE users SET password_hash = 'changed' WHERE id = ?", user.id);
    assert.equal((await verifyManifestDemo(shared, sharedManifest)).ok, true);
    await shared.run('UPDATE users SET password_hash = ? WHERE id = ?', user.password_hash, user.id);
    assert.equal((await verifyManifestDemo(shared, sharedManifest)).ok, true);
  });

  await t.test('CLI --write/--verify round-trip after delete and rebuild', async () => {
    const path = await tempSqlitePath(t);
    const manifestPath = join(dirname(path), 'demo-manifest.json');

    let db = await openDb(path, { driver: 'sqlite' });
    await seedDemo(db);
    const task = await db.get('SELECT id FROM tasks ORDER BY id LIMIT 1');
    await closeDb(db);

    const write = cli(['scripts/demo-manifest.mjs', '--write', manifestPath, '--json'], { path });
    assert.equal(write.status, 0, write.stderr);
    const report = JSON.parse(write.stdout);
    assert.equal(report.ok, true);
    assert.equal(report.reference_day, REFERENCE_DAY);
    assert.ok(report.aggregate_sha256);

    // Delete the database and rebuild it from the same inputs: the manifest
    // still matches, which is the property the empty-database rebuild gate
    // (H4-1) will rely on.
    await rm(path);
    db = await openDb(path, { driver: 'sqlite' });
    await seedDemo(db);
    await closeDb(db);

    let verify = cli(['scripts/demo-manifest.mjs', '--verify', manifestPath], { path });
    assert.equal(verify.status, 0, verify.stderr);
    assert.match(verify.stdout, /^OK:/);

    // A tampered row fails the CLI verification, naming table and key. The
    // reopen skips migrations: openDb's HSE template backfill would rewrite
    // seeded inspections, and the canonical flow runs migrations only before
    // seeding, never on an already seeded database.
    db = await openDb(path, { driver: 'sqlite', migrate: false });
    await db.run("UPDATE tasks SET title = 'tampered by the CLI' WHERE id = ?", task.id);
    await closeDb(db);
    verify = cli(['scripts/demo-manifest.mjs', '--verify', manifestPath, '--json'], { path });
    assert.equal(verify.status, 1, verify.stdout);
    const failure = JSON.parse(verify.stdout);
    assert.equal(failure.ok, false);
    assert.ok(failure.differences.some(d =>
      d.table === 'tasks' && d.key === `["${task.id}"]` && d.reason === 'row-hash'));
  });

  await t.test('build and verify refuse a database without the demo marker', async () => {
    const db = await sqliteDemo(t);
    await withEnv({ APP_ENV: 'demo' }, async () => {
      await assert.rejects(() => buildManifestDemo(db, OPTIONS), /marker/i);
      await assert.rejects(() => verifyManifestDemo(db, { format_version: FORMAT_VERSION, tables: {} }), /marker/i);
    });
  });

  await t.test('PostgreSQL build and verify on an isolated schema (PGlite)', async () => {
    const db = await wbsDatabase(t, 'pg');
    await seedDemo(db);
    const manifest = await buildManifestDemo(db, OPTIONS);
    assert.equal(manifest.dialect, 'pg');
    assert.match(manifest.aggregate_sha256, /^[0-9a-f]{64}$/);
    const result = await verifyManifestDemo(db, manifest);
    assert.deepEqual(result, { ok: true, differences: [] });
  });

  await t.test('two independent PostgreSQL builds produce identical manifests (PGlite)', async () => {
    const first = await wbsDatabase(t, 'pg');
    await seedDemo(first);
    const firstManifest = await buildManifestDemo(first, OPTIONS);
    const second = await wbsDatabase(t, 'pg');
    await seedDemo(second);
    const secondManifest = await buildManifestDemo(second, OPTIONS);
    assert.equal(firstManifest.dialect, 'pg');
    assert.equal(secondManifest.dialect, 'pg');
    assert.equal(secondManifest.aggregate_sha256, firstManifest.aggregate_sha256);
    assert.deepEqual(secondManifest.tables, firstManifest.tables);
    assert.equal(canonicalJson(secondManifest), canonicalJson(firstManifest));
  });

  await t.test('a manifest from the other dialect fails with one dialect difference', async () => {
    const pg = await wbsDatabase(t, 'pg');
    await seedDemo(pg);
    const pgManifest = await buildManifestDemo(pg, OPTIONS);

    // The SQLite manifest against the PostgreSQL database: a dialect
    // difference, never a cascade of content mismatches.
    const wrongEngine = await verifyManifestDemo(pg, sharedManifest);
    assert.equal(wrongEngine.ok, false);
    assert.deepEqual(wrongEngine.differences,
      [{ reason: 'dialect', expected: 'sqlite', actual: 'pg' }]);

    // And the reverse direction.
    const reverse = await verifyManifestDemo(shared, pgManifest);
    assert.equal(reverse.ok, false);
    assert.deepEqual(reverse.differences,
      [{ reason: 'dialect', expected: 'pg', actual: 'sqlite' }]);

    // A manifest without a dialect is legacy and unverifiable for this
    // format: the content may be intact, but the failure is the dialect.
    const legacy = structuredClone(sharedManifest);
    delete legacy.dialect;
    const legacyResult = await verifyManifestDemo(shared, legacy);
    assert.equal(legacyResult.ok, false);
    assert.deepEqual(legacyResult.differences,
      [{ reason: 'dialect', expected: null, actual: 'sqlite' }]);
  });
});

test('text is preserved exactly: numeric-looking and JSON-looking strings', async t => {
  await t.test('canonicalScalar keeps numeric-looking text as text', () => {
    assert.equal(canonicalScalar('001'), '001');
    assert.equal(canonicalScalar('1'), '1');
    assert.equal(canonicalJson('001'), '"001"');
    assert.equal(canonicalJson('1'), '"1"');
    assert.notEqual(canonicalJson('001'), canonicalJson('1'));
    assert.notEqual(canonicalJson('001'), canonicalJson(1));
    assert.notEqual(canonicalJson('1e3'), canonicalJson(1000));
    // A string from a numeric column is a number the driver rendered as
    // text: it still canonicalises like a number so the dialects agree.
    assert.equal(canonicalScalar('1.50', 'numeric'), '1.5');
    assert.equal(canonicalScalar(1.5), '1.5');
    assert.equal(canonicalScalar('7', 'bigint'), '7');
    // A real ISO timestamp still normalises; date-only text stays untouched.
    assert.equal(canonicalScalar('2026-12-08 08:30:00'), '2026-12-08T08:30:00.000Z');
    assert.equal(canonicalScalar('2026-12-08'), '2026-12-08');
    // Booleans and numbers share one serialized representation.
    assert.equal(canonicalScalar(true), canonicalScalar(1));
    assert.equal(canonicalScalar(false), canonicalScalar(0));
  });

  await t.test('JSON-looking text stays text and hashes differently from the parsed value', () => {
    assert.equal(canonicalJson('{"a":1}'), '"{\\"a\\":1}"');
    assert.notEqual(canonicalJson('{"a":1}'), canonicalJson({ a: 1 }));
    assert.notEqual(canonicalJson('{"a": 1}'), canonicalJson('{"a":1}'));
    assert.notEqual(canonicalJson('[1,2]'), canonicalJson([1, 2]));
  });

  await t.test('high-precision decimal strings keep every significant digit', () => {
    // No round trip through a binary floating-point number: the digits that a
    // JS number cannot represent survive verbatim, so distinct values can
    // never collide.
    assert.equal(canonicalScalar('12000.0000000000001', 'numeric'), '12000.0000000000001');
    assert.notEqual(canonicalScalar('12000.0000000000001', 'numeric'), canonicalScalar('12000', 'numeric'));
    assert.equal(canonicalScalar('12000.0000000000000', 'numeric'), canonicalScalar('12000', 'numeric'));
    // Equivalent encodings still normalise together.
    assert.equal(canonicalScalar('1.50', 'numeric'), '1.5');
    assert.equal(canonicalScalar('1.50', 'numeric'), canonicalScalar('1.5', 'numeric'));
    assert.equal(canonicalScalar('1.5e0', 'numeric'), '1.5');
    assert.equal(canonicalScalar('0007', 'numeric'), '7');
    assert.equal(canonicalScalar('.5', 'numeric'), '0.5');
    assert.equal(canonicalScalar('-0.00', 'numeric'), '0');
    assert.equal(canonicalScalar('0.0000012300', 'numeric'), '0.00000123');
    // Exponent forms expand to the same plain decimal as the number: the two
    // encodings of one value can never hash differently.
    assert.equal(canonicalScalar('1e21', 'numeric'), '1000000000000000000000');
    assert.equal(canonicalScalar('1.5', 'numeric'), canonicalScalar(1.5, 'numeric'));
    // Values beyond the safe integer range are never rounded.
    assert.equal(canonicalScalar('9007199254740993', 'bigint'), '9007199254740993');
  });

  await t.test('numbers and decimal strings share one plain-decimal form', () => {
    // A JavaScript number in exponential notation and the equivalent decimal
    // string are one canonical value: the exponent expands digit-exactly and
    // never leaks into the hash.
    assert.equal(canonicalScalar(1e-7), '0.0000001');
    assert.equal(canonicalScalar('0.0000001', 'numeric'), '0.0000001');
    assert.equal(canonicalScalar(1e-7), canonicalScalar('0.0000001', 'numeric'));
    assert.equal(canonicalScalar(1e21), '1000000000000000000000');
    assert.equal(canonicalScalar(1e21), canonicalScalar('1e21', 'numeric'));
    assert.equal(canonicalScalar(-1e-7), '-0.0000001');
    assert.equal(canonicalScalar(-1e-7), canonicalScalar('-0.0000001', 'numeric'));
    // Trailing fractional zeros normalise for numbers exactly as for strings.
    assert.equal(canonicalScalar(1.50), '1.5');
    assert.equal(canonicalScalar(1.50), canonicalScalar('1.50', 'numeric'));
    assert.equal(canonicalScalar(1.50), canonicalScalar('1.5', 'numeric'));
    assert.equal(canonicalScalar(0.1), canonicalScalar('0.1', 'numeric'));
    assert.equal(canonicalScalar(0.0000001), canonicalScalar('0.0000001', 'numeric'));
    // The high-precision string path stays exact: the digits a number cannot
    // represent survive verbatim and are never collapsed through a float.
    assert.equal(canonicalScalar('12000.0000000000001', 'numeric'), '12000.0000000000001');
    assert.equal(canonicalScalar(12000), canonicalScalar('12000', 'numeric'));
  });

  await t.test('timestamp fractions beyond milliseconds survive verbatim', () => {
    // More than three fractional-second digits must not round through Date:
    // neighbouring microseconds stay different canonical values instead of
    // collapsing onto the same millisecond rendering.
    assert.equal(canonicalScalar('2026-12-08T08:30:00.123001Z'), '2026-12-08T08:30:00.123001Z');
    assert.equal(canonicalScalar('2026-12-08T08:30:00.123999Z'), '2026-12-08T08:30:00.123999Z');
    assert.notEqual(canonicalScalar('2026-12-08T08:30:00.123001Z'), canonicalScalar('2026-12-08T08:30:00.123999Z'));
    // An explicit offset still normalises to UTC with the fraction preserved,
    // and a no-offset value is UTC, never the process-local zone.
    assert.equal(canonicalScalar('2026-12-08T09:30:00.123001+01:00'), '2026-12-08T08:30:00.123001Z');
    assert.equal(canonicalScalar('2026-12-08 08:30:00.123001'), '2026-12-08T08:30:00.123001Z');
    // Trailing zeros trim; millisecond precision keeps its padded form.
    assert.equal(canonicalScalar('2026-12-08T08:30:00.1234500Z'), '2026-12-08T08:30:00.12345Z');
    assert.equal(canonicalScalar('2026-12-08T08:30:00.1Z'), '2026-12-08T08:30:00.100Z');
    assert.equal(canonicalScalar('2026-12-08T08:30:00Z'), '2026-12-08T08:30:00.000Z');
  });

  await t.test('a SQL DATE column hashes its calendar day, not the instant', () => {
    assert.equal(canonicalScalar(new Date('2026-12-08T00:00:00.000Z'), 'date'), '2026-12-08');
    assert.equal(canonicalScalar(new Date('2026-12-08T00:00:00.000Z'), 'date'), canonicalScalar('2026-12-08', 'date'));
    // Timestamp columns keep the full ISO UTC instant.
    assert.equal(canonicalScalar(new Date('2026-12-08T10:30:00.000Z'), 'timestamp'), '2026-12-08T10:30:00.000Z');
    assert.equal(canonicalScalar(new Date('2026-12-08T10:30:00.000Z'), 'timestamp with time zone'), '2026-12-08T10:30:00.000Z');
  });

  await t.test('a text change from \'001\' to \'1\' changes the digest and fails verify', async () => {
    const db = await sqliteDemo(t);
    await seedDemo(db);
    const site = await db.get('SELECT id, code FROM sites ORDER BY id LIMIT 1');
    await db.run('UPDATE sites SET code = ? WHERE id = ?', '001', site.id);
    const withZeroOne = await buildManifestDemo(db, OPTIONS);
    assert.equal((await verifyManifestDemo(db, withZeroOne)).ok, true);
    await db.run('UPDATE sites SET code = ? WHERE id = ?', '1', site.id);
    const result = await verifyManifestDemo(db, withZeroOne);
    assert.equal(result.ok, false);
    assert.ok(result.differences.some(d =>
      d.table === 'sites' && d.key === `["${site.id}"]` && d.reason === 'row-hash'));
  });

  await t.test('JSON-looking text changes fail verify', async () => {
    const db = await sqliteDemo(t);
    await seedDemo(db);
    const task = await db.get('SELECT id, title FROM tasks ORDER BY id LIMIT 1');
    await db.run('UPDATE tasks SET title = ? WHERE id = ?', '{"a":1}', task.id);
    const manifest = await buildManifestDemo(db, OPTIONS);
    assert.equal((await verifyManifestDemo(db, manifest)).ok, true);
    // Same JSON content, different text: the exact bytes are part of the row.
    await db.run('UPDATE tasks SET title = ? WHERE id = ?', '{"a": 1}', task.id);
    const result = await verifyManifestDemo(db, manifest);
    assert.equal(result.ok, false);
    assert.ok(result.differences.some(d =>
      d.table === 'tasks' && d.key === `["${task.id}"]` && d.reason === 'row-hash'));
  });
});

test('JSON columns hash the dialect-native stored text, never a parsed value', async t => {
  await t.test('canonicalScalar keeps the stored JSON text exactly', () => {
    // A JSON column is never parsed into JavaScript: JSON.parse would round
    // large integers and conflate JSON scalar types, so the stored text is
    // hashed as it is.
    assert.equal(canonicalScalar('{"quantity":1,"recorded_late":false}', 'json'),
      '{"quantity":1,"recorded_late":false}');
    assert.equal(canonicalScalar('{"quantity":1}', 'jsonb'), '{"quantity":1}');
    // The exact large integer survives as text; JSON.parse would round it.
    assert.equal(JSON.parse('{"n":9007199254740993}').n, 9007199254740992);
    assert.equal(canonicalScalar('{"n":9007199254740993}', 'json'), '{"n":9007199254740993}');
    // JSON scalar types stay distinct text: the number 1 and the string "1"
    // (and true versus "true") are different stored documents.
    assert.equal(canonicalScalar('1', 'json'), '1');
    assert.equal(canonicalScalar('"1"', 'json'), '"1"');
    assert.notEqual(canonicalScalar('"1"', 'json'), canonicalScalar('1', 'json'));
    assert.equal(canonicalScalar('true', 'json'), 'true');
    assert.notEqual(canonicalScalar('"true"', 'json'), canonicalScalar('true', 'json'));
    // Key order is part of the stored text.
    assert.notEqual(canonicalScalar('{"recorded_late":false,"quantity":1}', 'json'),
      canonicalScalar('{"quantity":1,"recorded_late":false}', 'json'));
    // Non-JSON columns keep the SQL scalar rules: numeric-type strings
    // normalise, plain text stays untouched.
    assert.equal(canonicalScalar('{"quantity":1}', 'text'), '{"quantity":1}');
    assert.equal(canonicalScalar('1.50', 'numeric'), '1.5');
  });

  await t.test('JSON changes fail verify on each engine against its own manifest', async () => {
    const sqlite = await sqliteDemo(t);
    await seedDemo(sqlite);
    await sqlite.exec('CREATE TABLE json_snapshot_probe (id TEXT PRIMARY KEY, snapshot JSON)');
    await sqlite.run("INSERT INTO json_snapshot_probe (id, snapshot) VALUES (?, ?)",
      'probe-1', '{"quantity":1,"recorded_late":false}');
    const sqliteManifest = await buildManifestDemo(sqlite, OPTIONS);
    assert.equal((await verifyManifestDemo(sqlite, sqliteManifest)).ok, true);

    const pg = await wbsDatabase(t, 'pg');
    await seedDemo(pg);
    await pg.exec('CREATE TABLE json_snapshot_probe (id TEXT PRIMARY KEY, snapshot JSONB)');
    await pg.run("INSERT INTO json_snapshot_probe (id, snapshot) VALUES (?, ?)",
      'probe-1', '{"quantity":1,"recorded_late":false}');
    const pgManifest = await buildManifestDemo(pg, OPTIONS);
    assert.equal((await verifyManifestDemo(pg, pgManifest)).ok, true);

    // Same values, different JSON types: a different stored document on both
    // engines, so verification fails on each against its own manifest.
    await sqlite.run("UPDATE json_snapshot_probe SET snapshot = ? WHERE id = ?",
      '{"quantity":"1","recorded_late":"0"}', 'probe-1');
    let result = await verifyManifestDemo(sqlite, sqliteManifest);
    assert.equal(result.ok, false);
    assert.ok(result.differences.some(d =>
      d.table === 'json_snapshot_probe' && d.key === '["probe-1"]' && d.reason === 'row-hash'));

    await pg.run("UPDATE json_snapshot_probe SET snapshot = ? WHERE id = ?",
      '{"quantity":"1","recorded_late":"0"}', 'probe-1');
    result = await verifyManifestDemo(pg, pgManifest);
    assert.equal(result.ok, false);
    assert.ok(result.differences.some(d =>
      d.table === 'json_snapshot_probe' && d.key === '["probe-1"]' && d.reason === 'row-hash'));

    // Key order is part of the stored SQLite text, so a reorder changes the
    // row digest there. PostgreSQL JSONB canonicalises keys on storage, so
    // the same reorder still verifies. This is the documented best-effort
    // cross-engine difference, exercised per engine only.
    await sqlite.run("UPDATE json_snapshot_probe SET snapshot = ? WHERE id = ?",
      '{"recorded_late":false,"quantity":1}', 'probe-1');
    result = await verifyManifestDemo(sqlite, sqliteManifest);
    assert.equal(result.ok, false);
    assert.ok(result.differences.some(d =>
      d.table === 'json_snapshot_probe' && d.key === '["probe-1"]' && d.reason === 'row-hash'));

    await pg.run("UPDATE json_snapshot_probe SET snapshot = ? WHERE id = ?",
      '{"recorded_late":false,"quantity":1}', 'probe-1');
    assert.equal((await verifyManifestDemo(pg, pgManifest)).ok, true);
  });

  await t.test('a large-integer change inside JSON text fails verify on SQLite', async () => {
    const db = await sqliteDemo(t);
    await seedDemo(db);
    // The real migration shape: TEXT guarded by json_valid, detected as a
    // JSON column from sqlite_master.sql.
    await db.exec('CREATE TABLE json_integer_probe (id TEXT PRIMARY KEY, snapshot TEXT CHECK (json_valid(snapshot)))');
    await db.run('INSERT INTO json_integer_probe (id, snapshot) VALUES (?, ?)',
      'big-1', '{"n":9007199254740992}');
    const manifest = await buildManifestDemo(db, OPTIONS);
    assert.equal((await verifyManifestDemo(db, manifest)).ok, true);

    // 9007199254740993 rounds to 9007199254740992 through JSON.parse, so a
    // parsed hash could never see the change; the stored text keeps it
    // visible and verification fails.
    await db.run('UPDATE json_integer_probe SET snapshot = ? WHERE id = ?',
      '{"n":9007199254740993}', 'big-1');
    const result = await verifyManifestDemo(db, manifest);
    assert.equal(result.ok, false);
    assert.ok(result.differences.some(d =>
      d.table === 'json_integer_probe' && d.key === '["big-1"]' && d.reason === 'row-hash'));
  });

  await t.test('a top-level JSON number and the JSON string "1" fail verify on each engine', async () => {
    // SQLite stores the snapshot as TEXT guarded by json_valid (the real
    // migration shape); PostgreSQL stores JSONB. Each engine hashes its
    // dialect-native text: the JSON string "1" is a different stored document
    // from the JSON number 1, so verification fails on each engine against
    // its own manifest.
    const sqlite = await sqliteDemo(t);
    await seedDemo(sqlite);
    await sqlite.exec('CREATE TABLE json_scalar_probe (id TEXT PRIMARY KEY, snapshot TEXT CHECK (json_valid(snapshot)))');
    await sqlite.run('INSERT INTO json_scalar_probe (id, snapshot) VALUES (?, ?)', 'scalar-1', '1');
    const sqliteManifest = await buildManifestDemo(sqlite, OPTIONS);
    assert.equal((await verifyManifestDemo(sqlite, sqliteManifest)).ok, true);

    const pg = await wbsDatabase(t, 'pg');
    await seedDemo(pg);
    await pg.exec('CREATE TABLE json_scalar_probe (id TEXT PRIMARY KEY, snapshot JSONB)');
    await pg.run('INSERT INTO json_scalar_probe (id, snapshot) VALUES (?, ?)', 'scalar-1', '1');
    const pgManifest = await buildManifestDemo(pg, OPTIONS);
    assert.equal((await verifyManifestDemo(pg, pgManifest)).ok, true);

    for (const [db, manifest] of [[sqlite, sqliteManifest], [pg, pgManifest]]) {
      await db.run('UPDATE json_scalar_probe SET snapshot = ? WHERE id = ?', '"1"', 'scalar-1');
      const result = await verifyManifestDemo(db, manifest);
      assert.equal(result.ok, false);
      assert.ok(result.differences.some(d =>
        d.table === 'json_scalar_probe' && d.key === '["scalar-1"]' && d.reason === 'row-hash'));
    }
  });
});

test('diary_entry_versions.snapshot changes fail verify on each engine (SQLite TEXT+json_valid, PostgreSQL JSONB)', async t => {
  // Migration 045 declares the snapshot as TEXT with a json_valid CHECK on
  // SQLite and as JSONB on PostgreSQL. Each engine hashes its dialect-native
  // stored text (SQLite keeps the seed's TEXT, PostgreSQL reads jsonb::text):
  // a type change inside the snapshot changes that text and fails
  // verification against the same engine's manifest. Cross-engine text
  // equality is best-effort, not asserted here.
  const SNAPSHOT = '{"quantity":1,"recorded_late":false}';
  const TYPE_CHANGE = '{"quantity":"1","recorded_late":"0"}';
  const probeId = 'aaaaaaaa-0000-4000-8000-000000000001';

  const sqlite = await sqliteDemo(t);
  await seedDemo(sqlite);
  const sqliteDiary = await sqlite.get('SELECT id FROM diary ORDER BY id LIMIT 1');
  const sqliteAuthor = await sqlite.get('SELECT id FROM users ORDER BY id LIMIT 1');
  await sqlite.run(`INSERT INTO diary_entry_versions (id, diary_id, version, snapshot, author_id, created_at)
    VALUES (?, ?, 1, ?, ?, ?)`, probeId, sqliteDiary.id, SNAPSHOT, sqliteAuthor.id, '2026-12-08T08:30:00.000Z');
  const sqliteManifest = await buildManifestDemo(sqlite, OPTIONS);
  assert.equal((await verifyManifestDemo(sqlite, sqliteManifest)).ok, true);

  const pg = await wbsDatabase(t, 'pg');
  await seedDemo(pg);
  const pgDiary = await pg.get('SELECT id FROM diary ORDER BY id LIMIT 1');
  const pgAuthor = await pg.get('SELECT id FROM users ORDER BY id LIMIT 1');
  await pg.run(`INSERT INTO diary_entry_versions (id, diary_id, version, snapshot, author_id, created_at)
    VALUES (?, ?, 1, ?, ?, ?)`, probeId, pgDiary.id, SNAPSHOT, pgAuthor.id, '2026-12-08T08:30:00.000Z');
  const pgManifest = await buildManifestDemo(pg, OPTIONS);
  assert.equal((await verifyManifestDemo(pg, pgManifest)).ok, true);

  // A type change inside the snapshot is a different stored document on both
  // engines: verification fails and names the row.
  await sqlite.run('UPDATE diary_entry_versions SET snapshot = ? WHERE id = ?', TYPE_CHANGE, probeId);
  let result = await verifyManifestDemo(sqlite, sqliteManifest);
  assert.equal(result.ok, false);
  assert.ok(result.differences.some(d =>
    d.table === 'diary_entry_versions' && d.key === `["${probeId}"]` && d.reason === 'row-hash'));

  await pg.run('UPDATE diary_entry_versions SET snapshot = ? WHERE id = ?', TYPE_CHANGE, probeId);
  result = await verifyManifestDemo(pg, pgManifest);
  assert.equal(result.ok, false);
  assert.ok(result.differences.some(d =>
    d.table === 'diary_entry_versions' && d.key === `["${probeId}"]` && d.reason === 'row-hash'));
});

test('verify validates the recorded manifest and recomputes its digests', async t => {
  const db = await sqliteDemo(t);
  await seedDemo(db);
  const manifest = await buildManifestDemo(db, OPTIONS);
  assert.equal((await verifyManifestDemo(db, manifest)).ok, true);

  await t.test('a corrupted row digest fails even with table and aggregate untouched', async () => {
    const tampered = structuredClone(manifest);
    const row = tampered.tables.tasks.rows[0];
    row.sha256 = row.sha256[0] === '0' ? `1${row.sha256.slice(1)}` : `0${row.sha256.slice(1)}`;
    const result = await verifyManifestDemo(db, tampered);
    assert.equal(result.ok, false);
    assert.ok(result.differences.some(d => d.table === 'tasks' && d.reason === 'table-hash'));
    assert.ok(result.differences.some(d => d.table === 'tasks' && d.reason === 'row-hash'));
  });

  await t.test('a removed fingerprint fails even with table and aggregate untouched', async () => {
    const tampered = structuredClone(manifest);
    const removed = tampered.tables.tasks.rows.pop();
    const result = await verifyManifestDemo(db, tampered);
    assert.equal(result.ok, false);
    assert.ok(result.differences.some(d => d.table === 'tasks' && d.reason === 'table-hash'));
    assert.ok(result.differences.some(d =>
      d.table === 'tasks' && d.key === canonicalJson(removed.key) && d.reason === 'extra-row'));
  });

  await t.test('a removed fingerprint list fails even with table and aggregate untouched', async () => {
    const tampered = structuredClone(manifest);
    delete tampered.tables.tasks.rows;
    const result = await verifyManifestDemo(db, tampered);
    assert.equal(result.ok, false);
    assert.ok(result.differences.some(d => d.table === 'tasks' && d.reason === 'row-list'));
    assert.ok(result.differences.some(d => d.table === 'tasks' && d.reason === 'table-hash'));
  });

  await t.test('a corrupted aggregate fails alone', async () => {
    const tampered = structuredClone(manifest);
    tampered.aggregate_sha256 = '0'.repeat(64);
    const result = await verifyManifestDemo(db, tampered);
    assert.equal(result.ok, false);
    assert.ok(result.differences.some(d => d.reason === 'aggregate'));
  });
});

test('a table without a primary key fails when row multiplicities change', async t => {
  const db = await sqliteDemo(t);
  await seedDemo(db);
  await db.run('CREATE TABLE samples (value TEXT)');
  await db.run("INSERT INTO samples (value) VALUES ('a'), ('a'), ('b')");
  const manifest = await buildManifestDemo(db, OPTIONS);
  assert.equal((await verifyManifestDemo(db, manifest)).ok, true);

  // a,a,b -> a,b,b: the same distinct rows and the same row count, but the
  // multiset changed, so verification must fail with row-multiset only.
  await db.run('DELETE FROM samples');
  await db.run("INSERT INTO samples (value) VALUES ('a'), ('b'), ('b')");
  const result = await verifyManifestDemo(db, manifest);
  assert.equal(result.ok, false);
  const multiplicityDiffs = result.differences.filter(d => d.table === 'samples');
  assert.ok(multiplicityDiffs.length > 0, 'the multiplicity change must be reported');
  assert.ok(multiplicityDiffs.every(d => d.reason === 'row-multiset'),
    `expected only row-multiset differences, got ${JSON.stringify(multiplicityDiffs)}`);
  assert.ok(multiplicityDiffs.some(d => d.expected === 2 && d.actual === 1));

  // A content change on the same table still gets the detailed diagnostics.
  await db.run('DELETE FROM samples');
  await db.run("INSERT INTO samples (value) VALUES ('a'), ('a'), ('c')");
  const contentResult = await verifyManifestDemo(db, manifest);
  assert.equal(contentResult.ok, false);
  assert.ok(contentResult.differences.some(d => d.table === 'samples' && d.reason === 'missing-row'));
  assert.ok(contentResult.differences.some(d => d.table === 'samples' && d.reason === 'extra-row'));
});

test('a no-offset timestamp verifies identically under any process time zone', async t => {
  const db = await sqliteDemo(t);
  await seedDemo(db);
  // A covered row whose timestamp carries no explicit offset: the value is a
  // UTC instant, never a process-local reading.
  const task = await db.get('SELECT id FROM tasks ORDER BY id LIMIT 1');
  await db.run('UPDATE tasks SET created_at = ? WHERE id = ?', '2026-12-08 08:30:00', task.id);
  const manifest = await withEnv({ TZ: 'UTC' }, () => buildManifestDemo(db, OPTIONS));
  assert.equal((await withEnv({ TZ: 'UTC' }, () => verifyManifestDemo(db, manifest))).ok, true);
  // The unchanged database verifies under a different process time zone.
  const result = await withEnv({ TZ: 'America/New_York' }, () => verifyManifestDemo(db, manifest));
  assert.equal(result.ok, true,
    `verification must not depend on the process time zone: ${JSON.stringify(result.differences)}`);
});

test('sub-millisecond fractions stay distinct row digests and verify under any TZ', async t => {
  const db = await sqliteDemo(t);
  await seedDemo(db);
  const task = await db.get('SELECT id FROM tasks ORDER BY id LIMIT 1');
  const first = '2026-12-08T08:30:00.123001Z';
  const second = '2026-12-08T08:30:00.123999Z';

  await db.run('UPDATE tasks SET created_at = ? WHERE id = ?', first, task.id);
  const manifest = await withEnv({ TZ: 'UTC' }, () => buildManifestDemo(db, OPTIONS));
  // The unchanged value verifies identically under another process time zone.
  const sameTz = await withEnv({ TZ: 'America/New_York' }, () => verifyManifestDemo(db, manifest));
  assert.equal(sameTz.ok, true,
    `unchanged rows must verify under any TZ: ${JSON.stringify(sameTz.differences)}`);

  // The neighbouring microsecond is a different instant: the row digest must
  // change, where the old Date round trip collapsed both onto '...00.123Z'.
  await db.run('UPDATE tasks SET created_at = ? WHERE id = ?', second, task.id);
  const changed = await verifyManifestDemo(db, manifest);
  assert.equal(changed.ok, false);
  assert.ok(changed.differences.some(d =>
    d.table === 'tasks' && d.key === `["${task.id}"]` && d.reason === 'row-hash'));

  // Each value builds and verifies a valid manifest of its own, keeping its
  // exact fraction in the row digest.
  const rebuilt = await buildManifestDemo(db, OPTIONS);
  assert.equal((await verifyManifestDemo(db, rebuilt)).ok, true);
  const rowDigest = (source, key) =>
    source.tables.tasks.rows.find(row => canonicalJson(row.key) === `["${key}"]`).sha256;
  assert.notEqual(rowDigest(manifest, task.id), rowDigest(rebuilt, task.id));
});

test('PostgreSQL lossless temporal text keeps sub-millisecond fractions (PGlite)', async t => {
  const db = await wbsDatabase(t, 'pg');
  await seedDemo(db);
  const first = '2026-12-08T08:30:00.123001Z';
  const second = '2026-12-08T08:30:00.123999Z';

  // tasks.created_at is TEXT on PostgreSQL: the two neighbouring microseconds
  // are distinct canonical values, and the unchanged value verifies.
  const task = await db.get('SELECT id FROM tasks ORDER BY id LIMIT 1');
  await db.run('UPDATE tasks SET created_at = ? WHERE id = ?', first, task.id);
  const manifest = await buildManifestDemo(db, OPTIONS);
  assert.equal((await verifyManifestDemo(db, manifest)).ok, true);

  await db.run('UPDATE tasks SET created_at = ? WHERE id = ?', second, task.id);
  const changed = await verifyManifestDemo(db, manifest);
  assert.equal(changed.ok, false);
  assert.ok(changed.differences.some(d =>
    d.table === 'tasks' && d.key === `["${task.id}"]` && d.reason === 'row-hash'));
  const rebuilt = await buildManifestDemo(db, OPTIONS);
  assert.equal((await verifyManifestDemo(db, rebuilt)).ok, true);

  // work_days.created_at is a real TIMESTAMPTZ: the manifest SELECT reads it
  // as lossless text, so the two values stay distinct row digests where the
  // driver's Date parsing (millisecond precision) would collapse both onto
  // the same digest and pass a verify that must fail.
  const workDay = await db.get('SELECT id FROM work_days ORDER BY id LIMIT 1');
  await db.run('UPDATE work_days SET created_at = ? WHERE id = ?', first, workDay.id);
  const timestamptzManifest = await buildManifestDemo(db, OPTIONS);
  assert.equal((await verifyManifestDemo(db, timestamptzManifest)).ok, true);

  await db.run('UPDATE work_days SET created_at = ? WHERE id = ?', second, workDay.id);
  const timestamptzChanged = await verifyManifestDemo(db, timestamptzManifest);
  assert.equal(timestamptzChanged.ok, false);
  assert.ok(timestamptzChanged.differences.some(d =>
    d.table === 'work_days' && d.key === `["${workDay.id}"]` && d.reason === 'row-hash'));
});

test('buildManifest reads every covered table in one consistent snapshot', async t => {
  // A file-backed database so two connections can race: one builds the
  // manifest while the other commits between the first and the last table
  // read. Probe tables at the two ends of the discovery order make a mixed
  // read visible in the manifest itself.
  const path = await tempSqlitePath(t);
  const seeded = await openDb(path, { driver: 'sqlite' });
  await seedDemo(seeded);
  await seeded.exec('CREATE TABLE aaa_snapshot_probe (value TEXT)');
  await seeded.exec("INSERT INTO aaa_snapshot_probe (value) VALUES ('before')");
  await seeded.exec('CREATE TABLE zzz_snapshot_probe (value TEXT)');
  await seeded.exec("INSERT INTO zzz_snapshot_probe (value) VALUES ('before')");
  const before = await buildManifestDemo(seeded, OPTIONS);
  await closeDb(seeded);

  const reader = new SqliteStorage(path);
  const writer = new SqliteStorage(path);
  t.after(() => { reader.close(); writer.close(); });
  // The writer waits for the commit for up to a minute: SQLite refuses to
  // commit while the reader's transaction holds its shared lock, so the
  // commit either lands before the first read or after the last one, never
  // between two table reads.
  await writer.exec('PRAGMA busy_timeout = 60000');

  const reading = buildManifestDemo(reader, OPTIONS);
  const writing = writer.transaction(async tx => {
    await tx.run("UPDATE aaa_snapshot_probe SET value = 'after'");
    await tx.run("UPDATE zzz_snapshot_probe SET value = 'after'");
  });
  const raced = await reading;
  await writing;

  const after = await buildManifestDemo(reader, OPTIONS);
  const racedJson = canonicalJson(raced.tables);
  const beforeJson = canonicalJson(before.tables);
  const afterJson = canonicalJson(after.tables);
  assert.notEqual(beforeJson, afterJson, 'the probe change must be visible between the two states');
  // The snapshot guarantee: the raced manifest is exactly the pre-commit or
  // exactly the post-commit state, never a mix of the two probe tables.
  assert.ok(racedJson === beforeJson || racedJson === afterJson,
    'a commit racing the build must never split the manifest into mixed states');
});

test('withEnv saves, sets and restores each key, including absent ones', async () => {
  const beforeAppEnv = process.env.APP_ENV;
  delete process.env.APP_ENV;
  try {
    const inside = await withEnv({ APP_ENV: 'demo', DEMO_REFERENCE_DAY: REFERENCE_DAY }, async () => {
      assert.equal(process.env.APP_ENV, 'demo');
      assert.equal(process.env.DEMO_REFERENCE_DAY, REFERENCE_DAY);
      return process.env.DEMO_REFERENCE_DAY;
    });
    assert.equal(inside, REFERENCE_DAY);
    assert.equal(process.env.APP_ENV, undefined);
    assert.equal(process.env.DEMO_REFERENCE_DAY, INITIAL_ENV.DEMO_REFERENCE_DAY);
    await withEnv({ APP_ENV: null }, async () => {
      assert.equal(process.env.APP_ENV, undefined);
    });
    assert.equal(process.env.APP_ENV, undefined);
  } finally {
    if (beforeAppEnv !== undefined) process.env.APP_ENV = beforeAppEnv;
  }
});

// Registered last: runs after every test above, proving the suite leaks no
// environment into the suites that share the process.
test('the suite restores every environment variable it touches', () => {
  for (const key of ENV_KEYS) {
    assert.equal(process.env[key], INITIAL_ENV[key], `${key} must be restored after the suite`);
  }
});
