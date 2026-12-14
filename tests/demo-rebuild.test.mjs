import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openDb, closeDb } from '../server/db.mjs';
import { SqliteStorage } from '../server/storage/sqlite.mjs';

// The rebuild command is exercised as the CLI, like the other demo commands: the
// seed modules resolve DEMO_REFERENCE_DAY when they load, so each rebuild gets a
// fresh process with its own environment. Every database is a temporary SQLite
// file; no S3, no network and no previous demo are involved. The S3 variables
// are emptied on every run so a configured host environment cannot turn the
// attachment test into a network call.
const REPO_ROOT = join(import.meta.dirname, '..');
const REFERENCE_DAY = '2026-12-08';
const SEED_PASSWORD = 'synthetic-demo-password';
const MARKER = 'siteassistant-demo-v1';

// Counts of the complete synthetic demo: FITT (five sites, one evidence owner)
// followed by Northline (two sites, eleven users). They are pinned so a silent
// change in either generator or in the apply order fails here.
const EXPECTED = {
  sites: 7,
  users: 12,
  site_members: 19,
  tasks: 82,
  diary: 249,
  attachments: 118,
  demo_seed_records: 6758,
  demo_sandbox_sites: 7,
};

const BASE_ENV = {
  APP_ENV: 'demo',
  NODE_ENV: 'test',
  DEMO_REFERENCE_DAY: REFERENCE_DAY,
  DB_DRIVER: 'sqlite',
  DATABASE_URL: '',
  NORTHLINE_SEED_PASSWORD: SEED_PASSWORD,
  S3_ENDPOINT: '',
  S3_BUCKET: '',
  S3_ACCESS_KEY: '',
  S3_SECRET_KEY: '',
  S3_REGION: '',
};

function cli(args, { path, env = {} } = {}) {
  return spawnSync(process.execPath, ['scripts/demo-rebuild.mjs', ...args], {
    cwd: REPO_ROOT,
    env: { ...process.env, ...BASE_ENV, DATA_DIR: path ?? '', ...env },
    encoding: 'utf8',
  });
}

async function tempDirectory(t) {
  const directory = await mkdtemp(join(tmpdir(), 'demo-rebuild-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

const exists = async path => Boolean((await stat(path, { throwIfNoEntry: false }))?.isFile());

// Read-only queries through the same storage adapter the server uses.
async function readOnly(path, operation) {
  const db = new SqliteStorage(path, { readOnly: true });
  try {
    return await operation(db);
  } finally {
    await db.close();
  }
}

async function tableCounts(path, tables) {
  return readOnly(path, async db => Object.fromEntries(await Promise.all(tables.map(async table => [
    table, Number((await db.get(`SELECT COUNT(*) AS count FROM ${table}`)).count),
  ]))));
}

const counts = report => Object.fromEntries(['sites', 'users', 'site_members', 'tasks', 'diary',
  'attachments', 'demo_seed_records', 'demo_sandbox_sites'].map(key => [key, report.totals[key]]));

test('SQLite rebuild from a missing file', async t => {
  const directory = await tempDirectory(t);
  const path = join(directory, 'demo.db');
  const manifestPath = join(directory, 'demo-manifest.json');
  assert.equal(await exists(path), false);

  const build = cli(['--manifest', manifestPath, '--json'], { path });
  assert.equal(build.status, 0, build.stderr);
  const report = JSON.parse(build.stdout);

  await t.test('the command marks and seeds the database in the documented order', async () => {
    assert.equal(report.ok, true);
    assert.equal(report.dialect, 'sqlite');
    assert.equal(report.marker, MARKER);
    assert.equal(report.reference_day, REFERENCE_DAY);
    assert.deepEqual(counts(report), EXPECTED);
    // FITT first (no attachments), then Northline (two sites, 118 attachments).
    assert.equal(report.counts.northline.sites, 2);
    assert.equal(report.counts.northline.attachments, EXPECTED.attachments);
    assert.ok(report.counts.fitt.tasks > 0 && report.counts.fitt.diary > 0);
    assert.equal(report.manifest_path, manifestPath);
    assert.equal(report.manifest.dialect, 'sqlite');
    assert.equal(report.manifest.reference_day, REFERENCE_DAY);
    assert.match(report.manifest.aggregate_sha256, /^[0-9a-f]{64}$/);
    assert.equal(report.attachments, null);

    await readOnly(path, async db => {
      assert.deepEqual((await db.all('SELECT marker FROM demo_seed_environment')).map(row => row.marker), [MARKER]);
      const sites = await db.all('SELECT code, demo_sandbox FROM sites ORDER BY code');
      assert.deepEqual(sites.map(site => site.code),
        ['FITT-01', 'FITT-02', 'FITT-03', 'FITT-04', 'FITT-05', 'NL-IT-01', 'NL-UK-01']);
      // The rebuild always provisions the sandbox flag, so no site can be
      // mistaken for a real installation.
      for (const site of sites) assert.equal(Number(site.demo_sandbox), 1, site.code);
      // The ledger covers both datasets, including the Northline ownership rows.
      assert.ok(Number((await db.get("SELECT COUNT(*) AS count FROM demo_seed_records WHERE table_name = 'sites'")).count) >= 7);
      assert.ok(Number((await db.get("SELECT COUNT(*) AS count FROM demo_seed_records WHERE table_name LIKE 'northline:%'")).count) > 0);
    });
  });

  await t.test('the manifest carries the recorded metadata and covers the seeded tables', async () => {
    assert.equal(await exists(manifestPath), true);
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    assert.equal(manifest.dialect, 'sqlite');
    assert.equal(manifest.dataset, 'demo');
    assert.equal(manifest.reference_day, REFERENCE_DAY);
    assert.equal(manifest.aggregate_sha256, report.manifest.aggregate_sha256);
    assert.equal(manifest.tables.sites.count, String(EXPECTED.sites));
    assert.equal(manifest.tables.users.count, String(EXPECTED.users));
    assert.equal(manifest.tables.demo_seed_records.count, String(EXPECTED.demo_seed_records));
    assert.equal(manifest.tables.demo_seed_environment, undefined);
  });

  await t.test('--verify passes and repeated verification leaves every count unchanged', async () => {
    const before = await tableCounts(path, ['sites', 'users', 'attachments', 'demo_seed_records', 'tasks']);
    for (let attempt = 0; attempt < 2; attempt++) {
      const verify = cli(['--verify', manifestPath], { path });
      assert.equal(verify.status, 0, verify.stderr);
      assert.match(verify.stdout, /^OK: database matches /);
    }
    assert.deepEqual(await tableCounts(path, ['sites', 'users', 'attachments', 'demo_seed_records', 'tasks']), before);
  });
});

test('two independent rebuilds with the same reference day agree on the aggregate hash', async t => {
  const first = await tempDirectory(t);
  const second = await tempDirectory(t);
  const firstPath = join(first, 'demo.db');
  const secondPath = join(second, 'demo.db');
  const firstManifest = join(first, 'manifest.json');
  const secondManifest = join(second, 'manifest.json');

  const firstRun = cli(['--manifest', firstManifest, '--json'], { path: firstPath });
  assert.equal(firstRun.status, 0, firstRun.stderr);
  const secondRun = cli(['--manifest', secondManifest, '--json'], { path: secondPath });
  assert.equal(secondRun.status, 0, secondRun.stderr);

  const firstReport = JSON.parse(firstRun.stdout);
  const secondReport = JSON.parse(secondRun.stdout);
  assert.equal(secondReport.manifest.aggregate_sha256, firstReport.manifest.aggregate_sha256);
  assert.deepEqual(secondReport.totals, firstReport.totals);
  // The manifest document itself is canonical: same inputs, same bytes.
  assert.equal(await readFile(secondManifest, 'utf8'), await readFile(firstManifest, 'utf8'));
});

test('an existing file without tables is migrated and seeded', async t => {
  const directory = await tempDirectory(t);
  const path = join(directory, 'demo.db');
  // `touch demo.db` names an empty target: nothing exists to preserve, so the
  // rebuild creates the schema instead of refusing.
  await writeFile(path, '');
  const build = cli(['--json'], { path });
  assert.equal(build.status, 0, build.stderr);
  assert.deepEqual(counts(JSON.parse(build.stdout)), EXPECTED);
  await readOnly(path, async db => {
    assert.deepEqual((await db.all('SELECT marker FROM demo_seed_environment')).map(row => row.marker), [MARKER]);
  });
});

test('a failed apply removes the SQLite file the command created', async t => {
  const directory = await tempDirectory(t);
  const path = join(directory, 'demo.db');
  // An empty password is refused by the Northline applier after the FITT rows
  // were written inside the provisioning transaction: the rollback must leave
  // nothing behind on disk, and no marker anywhere.
  const failed = cli(['--json'], { path, env: { NORTHLINE_SEED_PASSWORD: '' } });
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /Invalid NORTHLINE_SEED_PASSWORD/);
  for (const suffix of ['', '-wal', '-shm', '-journal']) assert.equal(await exists(`${path}${suffix}`), false, suffix || 'file');
});

test('a failed apply leaves an existing empty database unmarked and unchanged', async t => {
  const directory = await tempDirectory(t);
  const path = join(directory, 'demo.db');
  // A migrated, empty database is the second supported starting point.
  await closeDb(await openDb(path, { driver: 'sqlite' }));
  const before = await tableCounts(path, ['sites', 'users', 'demo_seed_environment', 'demo_seed_records', 'tasks']);

  const failed = cli(['--json'], { path, env: { NORTHLINE_SEED_PASSWORD: '' } });
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /Invalid NORTHLINE_SEED_PASSWORD/);
  assert.equal(await exists(path), true);
  assert.deepEqual(await tableCounts(path, ['sites', 'users', 'demo_seed_environment', 'demo_seed_records', 'tasks']), before);
  await readOnly(path, async db => {
    assert.deepEqual(await db.all('SELECT * FROM demo_seed_environment'), []);
    assert.equal(Number((await db.get('SELECT COUNT(*) AS count FROM sites')).count), 0);
  });
});

test('the rebuild refuses a database that already holds business rows', async t => {
  const directory = await tempDirectory(t);
  const path = join(directory, 'demo.db');
  const db = await openDb(path, { driver: 'sqlite' });
  await db.run(`INSERT INTO sites (id, code, name, created_at, demo_sandbox)
    VALUES ('site-non-demo', 'NON-DEMO', 'Synthetic non-demo site', '2026-11-01T08:00:00.000Z', FALSE)`);
  await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
    VALUES ('user-non-demo', 'non-demo@example.invalid', 'Synthetic non-demo user', 'unusable', 'scrypt',
      '2026-11-01T08:00:00.000Z')`);
  await closeDb(db);
  const before = await tableCounts(path, ['sites', 'users', 'demo_seed_environment', 'demo_seed_records', 'tasks']);

  const refused = cli(['--json'], { path });
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /not empty: sites \(1\), users \(1\)/);
  assert.deepEqual(await tableCounts(path, ['sites', 'users', 'demo_seed_environment', 'demo_seed_records', 'tasks']), before);
  await readOnly(path, async db => {
    assert.deepEqual(await db.all('SELECT * FROM demo_seed_environment'), []);
  });
});

test('the rebuild refuses the legacy 054 ledger before writing', async t => {
  const directory = await tempDirectory(t);
  const path = join(directory, 'demo.db');
  const db = await openDb(path, { driver: 'sqlite' });
  await db.run("INSERT INTO demo_seed_records (table_name, record_id) VALUES ('sites', 'legacy-id')");
  await closeDb(db);
  const before = await tableCounts(path, ['sites', 'users', 'demo_seed_environment', 'demo_seed_records']);

  const refused = cli(['--json'], { path });
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /Legacy 054 demo ledger is not empty/);
  assert.deepEqual(await tableCounts(path, ['sites', 'users', 'demo_seed_environment', 'demo_seed_records']), before);
});

test('the rebuild refuses without a demo environment before creating anything', async t => {
  const directory = await tempDirectory(t);
  const path = join(directory, 'demo.db');
  const noDemo = cli(['--json'], { path, env: { APP_ENV: '' } });
  assert.notEqual(noDemo.status, 0);
  assert.match(noDemo.stderr, /requires APP_ENV=demo/);
  assert.equal(await exists(path), false);

  const production = cli(['--json'], { path, env: { NODE_ENV: 'production' } });
  assert.notEqual(production.status, 0);
  assert.match(production.stderr, /disabled in production/);
  assert.equal(await exists(path), false);
});

test('--upload-attachments without configured storage fails and keeps the seeded rows', async t => {
  const directory = await tempDirectory(t);
  const path = join(directory, 'demo.db');
  const manifestPath = join(directory, 'manifest.json');

  const failed = cli(['--upload-attachments', '--manifest', manifestPath, '--json'], {
    path, env: { S3_ENDPOINT: '', S3_BUCKET: '', S3_ACCESS_KEY: '', S3_SECRET_KEY: '' },
  });
  assert.notEqual(failed.status, 0);
  // The storage validates its configuration before the first request, so the
  // failure happens with no object written at all.
  assert.match(failed.stderr, /STORAGE_NOT_CONFIGURED/);
  // The committed database stays complete and marked: the rows are the demo
  // metadata, and only the upload was refused.
  assert.deepEqual(await tableCounts(path, ['sites', 'users', 'attachments', 'demo_seed_records', 'demo_seed_environment']),
    { sites: EXPECTED.sites, users: EXPECTED.users, attachments: EXPECTED.attachments,
      demo_seed_records: EXPECTED.demo_seed_records, demo_seed_environment: 1 });
  const verify = cli(['--verify', manifestPath], { path });
  assert.equal(verify.status, 0, verify.stderr);
});

// A real-PostgreSQL rebuild is the H4-1b residual: the suite provisions temporary
// SQLite files only, and the PostgreSQL CI job shares one database across all
// suites. Set DEMO_REBUILD_PG_URL to a dedicated empty database to exercise the
// same command, the same marker and the same manifest contract on PostgreSQL.
test('PostgreSQL rebuild on a dedicated empty database (opt-in, H4-1b residual)', {
  skip: process.env.DEMO_REBUILD_PG_URL
    ? false
    : 'Set DEMO_REBUILD_PG_URL to a dedicated, empty PostgreSQL database (H4-1b residual).',
}, async t => {
  const directory = await tempDirectory(t);
  const manifestPath = join(directory, 'manifest.json');
  const env = { DB_DRIVER: 'pg', DATABASE_URL: process.env.DEMO_REBUILD_PG_URL, DATA_DIR: '' };

  const build = cli(['--manifest', manifestPath, '--json'], { env });
  assert.equal(build.status, 0, build.stderr);
  const report = JSON.parse(build.stdout);
  assert.equal(report.dialect, 'pg');
  assert.deepEqual(counts(report), EXPECTED);

  const verify = cli(['--verify', manifestPath], { env });
  assert.equal(verify.status, 0, verify.stderr);
  assert.match(verify.stdout, /^OK: database matches /);
});
