import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

// Both seed modules read DEMO_REFERENCE_DAY when they load. Set it before the
// dynamic imports below so every database built in this file derives its dates
// from the same day. Every demo operation in this file also requires
// APP_ENV=demo, so set that up front as well.
const REFERENCE_DAY = '2026-12-08';
process.env.DEMO_REFERENCE_DAY = REFERENCE_DAY;
process.env.APP_ENV = 'demo';

import { openDb, closeDb } from '../server/db.mjs';
import { FORMAT_VERSION, buildManifest, canonicalJson, verifyManifest } from '../server/demo-manifest.mjs';
import { provisionDemoFixture, withDemoEnvironment } from './helpers/demo-seed.mjs';
import { wbsDatabase } from './helpers/wbs.mjs';

const REPO_ROOT = join(import.meta.dirname, '..');
const SEED_PASSWORD = 'synthetic-demo-password';
const OPTIONS = { dataset: 'demo', seedVersion: 'synthetic-test-checkout', referenceDay: REFERENCE_DAY };

let seedModules;
async function seeds() {
  // Imported lazily so DEMO_REFERENCE_DAY is already set when the modules run.
  seedModules ??= await Promise.all([
    import('../server/seed-demo.mjs'),
    import('../server/seed-northline.mjs'),
  ]);
  return { applyDemo: seedModules[0].apply, applyNorthline: seedModules[1].apply, northlinePlan: seedModules[1].plan };
}

// Migrations, demo marker, FITT, then Northline — the same order and inputs as
// the documented provisioning flow. The old base seed is never called.
async function seedDemo(db, { northline = true } = {}) {
  await provisionDemoFixture(db);
  await withDemoEnvironment(async () => {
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
    env: { ...process.env, APP_ENV: 'demo', DATA_DIR: path, DB_DRIVER: '', DATABASE_URL: '', ...env },
    encoding: 'utf8',
  });
}

test('canonical synthetic-demo manifest', async t => {
  const shared = await seedDemo(await sqliteDemo(t));
  const sharedManifest = await buildManifest(shared, OPTIONS);

  await t.test('two independent builds produce identical canonical manifests', async () => {
    const other = await seedDemo(await sqliteDemo(t));
    const otherManifest = await buildManifest(other, OPTIONS);
    assert.equal(otherManifest.format_version, FORMAT_VERSION);
    assert.equal(otherManifest.aggregate_sha256, sharedManifest.aggregate_sha256);
    assert.deepEqual(otherManifest.tables, sharedManifest.tables);
    assert.equal(canonicalJson(otherManifest), canonicalJson(sharedManifest));
  });

  await t.test('FITT-only and combined manifests have the expected table groups and counts', async () => {
    const fittOnly = await sqliteDemo(t);
    await seedDemo(fittOnly, { northline: false });
    const fittManifest = await buildManifest(fittOnly, OPTIONS);
    const { northlinePlan } = await seeds();
    const northlineCounts = northlinePlan().counts;

    // Tables only the Northline dataset populates are empty in the FITT-only
    // manifest and seeded in the combined one.
    const northlineOnly = ['attachments', 'tools', 'places', 'wbs_place_links',
      'assets', 'asset_positions', 'asset_replacements', 'documents', 'document_revisions',
      'document_revision_events', 'document_events', 'correspondence', 'correspondence_recipients',
      'correspondence_events', 'correspondence_transmittal_items', 'correspondence_snapshots',
      'quality_ncr_counters', 'quality_ncrs', 'quality_ncr_responses', 'quality_ncr_events',
      'quality_wir_counters', 'quality_wirs', 'quality_wir_events'];
    for (const table of northlineOnly) {
      assert.equal(fittManifest.tables[table].count, 0, `${table} must be empty without Northline`);
      assert.ok(sharedManifest.tables[table].count > 0, `${table} must be seeded by Northline`);
    }

    // Concrete FITT invariants from the seed plan.
    assert.equal(fittManifest.tables.sites.count, 5);
    assert.equal(fittManifest.tables.users.count, 1);
    assert.equal(fittManifest.tables.diary.count, 161);
    assert.equal(fittManifest.tables.tasks.count, 46);
    assert.equal(fittManifest.tables.shipments.count, 4);

    // Concrete combined invariants and the additive rule per Northline table:
    // the combined count equals the FITT-only count plus the Northline plan.
    assert.equal(sharedManifest.tables.sites.count, 7);
    assert.equal(sharedManifest.tables.users.count, 12);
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
    let result = await verifyManifest(shared, sharedManifest);
    assert.equal(result.ok, false);
    assert.ok(result.differences.some(d =>
      d.table === 'tasks' && d.key === `["${task.id}"]` && d.reason === 'row-hash'));
    await shared.run('UPDATE tasks SET title = ? WHERE id = ?', before.title, task.id);
    assert.equal((await verifyManifest(shared, sharedManifest)).ok, true);

    // One deleted diary row is a count mismatch, and the row key is named.
    const diary = await shared.get('SELECT * FROM diary ORDER BY id LIMIT 1');
    await shared.run('DELETE FROM diary WHERE id = ?', diary.id);
    result = await verifyManifest(shared, sharedManifest);
    assert.equal(result.ok, false);
    assert.ok(result.differences.some(d => d.table === 'diary' && d.reason === 'count'));
    assert.ok(result.differences.some(d =>
      d.table === 'diary' && d.key === `["${diary.id}"]` && d.reason === 'missing-row'));
    const diaryColumns = Object.keys(diary);
    await shared.run(`INSERT INTO diary (${diaryColumns.join(', ')}) VALUES (${diaryColumns.map(() => '?').join(', ')})`,
      ...diaryColumns.map(column => diary[column]));
    assert.equal((await verifyManifest(shared, sharedManifest)).ok, true);

    // A non-demo site is an unregistered row: verification fails on scope.
    const siteId = randomUUID();
    await shared.run(`INSERT INTO sites (id, code, name, created_at, demo_sandbox)
      VALUES (?, 'NON-DEMO', 'Synthetic non-demo site', '2026-11-01T08:00:00.000Z', FALSE)`, siteId);
    result = await verifyManifest(shared, sharedManifest);
    assert.equal(result.ok, false);
    assert.ok(result.differences.some(d => d.table === 'sites' && d.reason === 'count'));
    assert.ok(result.differences.some(d =>
      d.table === 'sites' && d.key === `["${siteId}"]` && d.reason === 'extra-row'));
    await shared.run('DELETE FROM sites WHERE id = ?', siteId);
    assert.equal((await verifyManifest(shared, sharedManifest)).ok, true);

    // Changing only the excluded password_hash column leaves the manifest valid.
    const user = await shared.get('SELECT id, password_hash FROM users ORDER BY id LIMIT 1');
    await shared.run("UPDATE users SET password_hash = 'changed' WHERE id = ?", user.id);
    assert.equal((await verifyManifest(shared, sharedManifest)).ok, true);
    await shared.run('UPDATE users SET password_hash = ? WHERE id = ?', user.password_hash, user.id);
    assert.equal((await verifyManifest(shared, sharedManifest)).ok, true);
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
    await withDemoEnvironment(async () => {
      await assert.rejects(() => buildManifest(db, OPTIONS), /marker/i);
      await assert.rejects(() => verifyManifest(db, { format_version: FORMAT_VERSION, tables: {} }), /marker/i);
    });
  });

  await t.test('PostgreSQL parity on an isolated schema (PGlite)', async () => {
    const db = await wbsDatabase(t, 'pg');
    await seedDemo(db);
    const manifest = await buildManifest(db, OPTIONS);
    assert.match(manifest.aggregate_sha256, /^[0-9a-f]{64}$/);
    const result = await verifyManifest(db, manifest);
    assert.deepEqual(result, { ok: true, differences: [] });
  });
});
