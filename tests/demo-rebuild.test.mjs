import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { openDb, closeDb } from '../server/db.mjs';
import { verifyPassword } from '../server/auth.mjs';
import { mediaPlan } from '../server/seed-demo.mjs';
import {
  assertEmptyDemoDatabase,
  openPostgresForInspection,
  resolveSqlitePath,
} from '../server/demo-provisioning.mjs';
import { SqliteStorage } from '../server/storage/sqlite.mjs';
import { checkHygiene } from '../scripts/demo-identity-hygiene.mjs';
import { wbsDatabase } from './helpers/wbs.mjs';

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

// Counts of the complete synthetic demo: FITT (five sites, five deterministic
// owners, one attachment per media entry and one evidence editor) followed by
// Northline (two sites, eleven users and its own attachments). They are pinned so
// a silent change in either generator or in the apply order fails here. The FITT
// media count comes from the plan, never from a guessed number.
const FITT_MEDIA = mediaPlan().length;
const NORTHLINE_ATTACHMENTS = 118;
const EXPECTED = {
  sites: 7,
  users: 17,
  site_members: 24,
  tasks: 82,
  diary: 249,
  attachments: NORTHLINE_ATTACHMENTS + FITT_MEDIA,
  demo_seed_records: 8504 + FITT_MEDIA,
  demo_sandbox_sites: 7,
};

const FITT_SITES = ['FITT-01', 'FITT-02', 'FITT-03', 'FITT-04', 'FITT-05'];

const fittOwners = db => db.all(`SELECT s.code AS site_code, u.id AS user_id, u.email, u.name,
  u.password_algo, u.disabled_at, m.role
  FROM site_members m JOIN users u ON u.id = m.user_id JOIN sites s ON s.id = m.site_id
  WHERE s.code LIKE 'FITT-%' AND m.role = 'owner' ORDER BY s.code, u.id`);

// The invariant H4-3 exists for: five FITT sites, one enabled synthetic owner each.
async function assertOneSyntheticOwnerPerSite(db) {
  const owners = await fittOwners(db);
  assert.deepEqual(owners.map(row => row.site_code), FITT_SITES, 'each FITT site has exactly one owner');
  for (const [index, owner] of owners.entries()) {
    const code = FITT_SITES[index];
    assert.equal(owner.email, `${code.toLowerCase()}@fitt.invalid`);
    assert.ok(owner.email.endsWith('.invalid'), `${code}: the owner must use a synthetic .invalid domain`);
    assert.equal(owner.name, `Synthetic owner ${code}`);
    assert.equal(owner.password_algo, 'scrypt');
    assert.equal(owner.disabled_at, null, `${code}: the owner must be enabled`);
    assert.equal(owner.role, 'owner');
  }
  assert.equal(new Set(owners.map(owner => owner.user_id)).size, FITT_SITES.length, 'owner ids are distinct');
  return owners;
}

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

function cli(args, { path, env = {}, cwd = REPO_ROOT } = {}) {
  // The script is named absolutely so a test can also run it from a scratch
  // working directory (the ./data/app.db fallback is resolved against it).
  return spawnSync(process.execPath, [join(REPO_ROOT, 'scripts', 'demo-rebuild.mjs'), ...args], {
    cwd,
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

// resolveSqlitePath reads DATA_DIR from the process environment, so a test scopes
// the value and restores it: this suite shares its process with every other one.
async function withDataDir(value, operation) {
  const previous = process.env.DATA_DIR;
  try {
    if (value === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = value;
    return await operation();
  } finally {
    if (previous === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = previous;
  }
}

// Wraps an executor so every statement it receives is recorded before it runs.
// A refusal that "happens before a write" is proven by the absence of any
// non-SELECT statement, not by comparing rows after the fact alone.
function recordStatements(db, statements) {
  const wrap = method => async (sql, ...params) => {
    statements.push({ method, sql });
    return db[method](sql, ...params);
  };
  return { ...db, all: wrap('all'), get: wrap('get'), run: wrap('run'), exec: wrap('exec') };
}

const isWrite = ({ sql }) => /^\s*(?:INSERT|UPDATE|DELETE|MERGE|CREATE|ALTER|DROP|TRUNCATE|COMMENT|GRANT|REVOKE)\b/i.test(sql);

async function countsOf(db, tables) {
  return Object.fromEntries(await Promise.all(tables.map(async table => [
    table, Number((await db.get(`SELECT COUNT(*) AS count FROM ${table}`)).count),
  ])));
}

// A stand-in for a PgStorage-like executor: it answers the inspection queries and
// fails loudly if anything ever tries to write through it.
function fakePostgres(tables) {
  const calls = [];
  let open = true;
  return {
    get calls() { return calls; },
    get isOpen() { return open; },
    kind: 'pg',
    all: async sql => {
      calls.push({ method: 'all', sql });
      if (/information_schema\.tables/.test(sql)) return tables.map(name => ({ name }));
      return [];
    },
    get: async sql => { calls.push({ method: 'get', sql }); return undefined; },
    run: async sql => {
      calls.push({ method: 'run', sql });
      throw new Error(`Unexpected write before the empty check: ${sql}`);
    },
    exec: async sql => {
      calls.push({ method: 'exec', sql });
      throw new Error(`Unexpected write before the empty check: ${sql}`);
    },
    close: async () => { open = false; },
  };
}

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
    // FITT first (one attachment per media entry), then Northline (two sites,
    // 118 attachments): the totals above are their sum, and each generator keeps
    // its own count.
    assert.equal(report.counts.northline.sites, 2);
    assert.equal(report.counts.fitt.attachments, FITT_MEDIA);
    assert.equal(report.counts.northline.attachments, NORTHLINE_ATTACHMENTS);
    assert.ok(report.counts.fitt.tasks > 0 && report.counts.fitt.diary > 0);
    assert.equal(report.manifest_path, manifestPath);
    assert.equal(report.manifest.dialect, 'sqlite');
    assert.equal(report.manifest.reference_day, REFERENCE_DAY);
    assert.match(report.manifest.aggregate_sha256, /^[0-9a-f]{64}$/);
    assert.equal(report.attachments, null);

    await readOnly(path, async db => {
      assert.ok((await db.all('SELECT marker FROM demo_seed_environment'))
        .every(row => row.marker.startsWith(`${MARKER}:fgate-v1:`)));
      const sites = await db.all('SELECT code, demo_sandbox FROM sites ORDER BY code');
      assert.deepEqual(sites.map(site => site.code),
        ['FITT-01', 'FITT-02', 'FITT-03', 'FITT-04', 'FITT-05', 'NL-IT-01', 'NL-UK-01']);
      // The rebuild always provisions the sandbox flag, so no site can be
      // mistaken for a real installation.
      for (const site of sites) assert.equal(Number(site.demo_sandbox), 1, site.code);
      // The ledger covers both datasets, including the Northline ownership rows.
      assert.ok(Number((await db.get("SELECT COUNT(*) AS count FROM demo_seed_records WHERE table_name = 'sites'")).count) >= 7);
      assert.ok(Number((await db.get("SELECT COUNT(*) AS count FROM demo_seed_records WHERE table_name LIKE 'northline:%'")).count) > 0);
      // H3-6d: a rebuilt demo contains no structured medical certification.
      assert.equal(Number((await db.get("SELECT COUNT(*) AS count FROM employee_certifications WHERE category = 'medical'")).count), 0);
    });
  });

  await t.test('the rebuild provisions one deterministic synthetic owner per FITT site', async () => {
    await readOnly(path, async db => {
      const owners = await assertOneSyntheticOwnerPerSite(db);
      // The file did not exist before this rebuild and the command never calls
      // server/seed.mjs: the accounts exist without the base seed or any
      // pre-existing user, and the two are counted in the totals.
      assert.equal(Number((await db.get('SELECT COUNT(*) AS count FROM users')).count), EXPECTED.users);
      assert.equal(Number((await db.get('SELECT COUNT(*) AS count FROM site_members')).count), EXPECTED.site_members);
      const ledgerUsers = Number((await db.get("SELECT COUNT(*) AS count FROM demo_seed_records WHERE table_name = 'users'")).count);
      assert.equal(ledgerUsers, owners.length + 1, 'the five owners and the evidence account are ledger entries');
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
  // The owner accounts carry the same deterministic identity in both rebuilds,
  // so a rebuild neither duplicates nor renames them.
  assert.deepEqual(await readOnly(secondPath, fittOwners), await readOnly(firstPath, fittOwners));
});

test('reapplying the FITT seed never duplicates a FITT owner', async t => {
  const directory = await tempDirectory(t);
  const path = join(directory, 'demo.db');
  const build = cli(['--json'], { path });
  assert.equal(build.status, 0, build.stderr);
  const before = await readOnly(path, fittOwners);
  assert.equal(before.length, FITT_SITES.length);

  const reapply = spawnSync(process.execPath, [join(REPO_ROOT, 'server', 'seed-demo.mjs'), '--apply'], {
    cwd: REPO_ROOT, env: { ...process.env, ...BASE_ENV, DATA_DIR: path }, encoding: 'utf8',
  });
  assert.equal(reapply.status, 0, reapply.stderr);
  assert.deepEqual(await readOnly(path, fittOwners), before, 'the five deterministic owners are unchanged');
  assert.deepEqual(await tableCounts(path, ['users', 'site_members']),
    { users: EXPECTED.users, site_members: EXPECTED.site_members });

  // An explicit second membership insert for the same deterministic account is a
  // primary-key conflict: the seed's pair cannot become two owners.
  const db = new SqliteStorage(path);
  t.after(() => db.close());
  const owner = before[0];
  const attempt = await db.run(`INSERT INTO site_members (site_id, user_id, role)
    SELECT id, ?, 'owner' FROM sites WHERE code = ? ON CONFLICT (site_id, user_id) DO NOTHING`,
  owner.user_id, owner.site_code);
  assert.equal(Number(attempt.rowCount), 0);
  assert.equal(Number((await db.get(`SELECT COUNT(*) AS count FROM site_members
    WHERE user_id = ? AND role = 'owner'`, owner.user_id)).count), 1);
});

test('DEMO_FITT_PASSWORD gives the five owners a usable password', async t => {
  const directory = await tempDirectory(t);
  const path = join(directory, 'demo.db');
  const password = 'Synthetic-fitt-owner-passphrase!';
  const build = cli(['--json'], { path, env: { DEMO_FITT_PASSWORD: password } });
  assert.equal(build.status, 0, build.stderr);
  await readOnly(path, async db => {
    const owners = await fittOwners(db);
    assert.equal(owners.length, FITT_SITES.length);
    for (const owner of owners) {
      const { password_hash: hash } = await db.get('SELECT password_hash FROM users WHERE id = ?', owner.user_id);
      // A real scrypt hash, not the 'unusable' marker of the evidence account.
      assert.equal(await verifyPassword(password, hash), true, `${owner.email} must accept DEMO_FITT_PASSWORD`);
      assert.equal(await verifyPassword('not-the-demo-password', hash), false);
    }
  });
});

test('the rebuilt demo leaves the synthetic-owner invariant with real teeth', async t => {
  const directory = await tempDirectory(t);
  const path = join(directory, 'demo.db');
  const build = cli(['--json'], { path });
  assert.equal(build.status, 0, build.stderr);

  const audit = () => readOnly(path, async db => {
    const sites = await db.all('SELECT id, code FROM sites WHERE demo_sandbox = TRUE ORDER BY code');
    const rows = await db.all(`SELECT u.email, u.disabled_at, m.role, s.code AS site_code
      FROM users u JOIN site_members m ON m.user_id = u.id JOIN sites s ON s.id = m.site_id
      WHERE s.demo_sandbox = TRUE`);
    return checkHygiene(rows, sites.map(site => site.code));
  });
  // Positive: every sandbox site has an active synthetic owner and every member
  // address is synthetic.
  assert.deepEqual(await audit(), { nonSyntheticSites: [], missingOwnerSites: [] });

  const db = new SqliteStorage(path);
  t.after(() => db.close());
  const owner = (await readOnly(path, fittOwners))[0];

  // Negative: removing the owner is reported for that site, not ignored.
  await db.run('DELETE FROM site_members WHERE role = \'owner\' AND user_id = ?', owner.user_id);
  assert.deepEqual(await audit(), { nonSyntheticSites: [], missingOwnerSites: [owner.site_code] });
  await db.run(`INSERT INTO site_members (site_id, user_id, role)
    SELECT id, ?, 'owner' FROM sites WHERE code = ?`, owner.user_id, owner.site_code);
  assert.deepEqual(await audit(), { nonSyntheticSites: [], missingOwnerSites: [] });

  // Negative: an owner on a real-looking domain is a violation even though a
  // synthetic owner still exists on the site.
  const realDomain = randomUUID();
  await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
    VALUES (?, 'person@example.com', 'Synthetic real-domain owner', 'unusable', 'scrypt', ?)`,
  realDomain, '2026-11-01T08:00:00.000Z');
  await db.run(`INSERT INTO site_members (site_id, user_id, role)
    SELECT id, ?, 'owner' FROM sites WHERE code = 'FITT-02'`, realDomain);
  assert.deepEqual(await audit(), { nonSyntheticSites: ['FITT-02'], missingOwnerSites: [] });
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
    assert.ok((await db.all('SELECT marker FROM demo_seed_environment'))
        .every(row => row.marker.startsWith(`${MARKER}:fgate-v1:`)));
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

test('--upload-attachments-only retries an existing marked demo without rebuilding it', async t => {
  const directory = await tempDirectory(t);
  const path = join(directory, 'demo.db');
  const build = cli(['--json'], { path });
  assert.equal(build.status, 0, build.stderr);
  const before = await tableCounts(path, ['sites', 'users', 'attachments', 'demo_seed_records']);

  const failed = cli(['--upload-attachments-only', '--json'], {
    path, env: { S3_ENDPOINT: '', S3_BUCKET: '', S3_ACCESS_KEY: '', S3_SECRET_KEY: '' },
  });
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /STORAGE_NOT_CONFIGURED/);
  assert.deepEqual(await tableCounts(path, ['sites', 'users', 'attachments', 'demo_seed_records']), before);
});

test('--upload-attachments-only requires the reference day', async t => {
  const directory = await tempDirectory(t);
  const path = join(directory, 'demo.db');
  const build = cli(['--json'], { path });
  assert.equal(build.status, 0, build.stderr);

  const missing = cli(['--upload-attachments-only', '--json'], {
    path, env: { DEMO_REFERENCE_DAY: '', S3_ENDPOINT: '', S3_BUCKET: '', S3_ACCESS_KEY: '', S3_SECRET_KEY: '' },
  });
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /DEMO_REFERENCE_DAY/);
});

test('upload-only starts Northline descriptors in a fresh process', async t => {
  const directory = await tempDirectory(t);
  const path = join(directory, 'demo.db');
  const build = cli(['--json'], { path });
  assert.equal(build.status, 0, build.stderr);

  const probe = join(directory, 'upload-probe.mjs');
  const moduleUrl = pathToFileURL(join(REPO_ROOT, 'server', 'demo-provisioning.mjs')).href;
  await writeFile(probe, `
    import { uploadDemoAttachments } from ${JSON.stringify(moduleUrl)};
    const written = [];
    const storage = {
      async put(key) { written.push(key); },
      async get() { throw new Error('a created object is never read back'); },
    };
    const result = await uploadDemoAttachments({ path: process.env.DEMO_DB, storage });
    console.log(JSON.stringify({ result, written }));
  `);
  const run = spawnSync(process.execPath, [probe], {
    env: { ...process.env, ...BASE_ENV, DEMO_DB: path, DATA_DIR: path },
    encoding: 'utf8',
  });
  assert.equal(run.status, 0, run.stderr);
  const { result, written } = JSON.parse(run.stdout);
  assert.equal(result.attachments.created, EXPECTED.attachments);
  assert.equal(new Set(written).size, EXPECTED.attachments);
  assert.equal(written.filter(key => key.startsWith('synthetic/northline/')).length, NORTHLINE_ATTACHMENTS);
  assert.equal(written.filter(key => key.startsWith('synthetic/fitt/')).length, FITT_MEDIA);
});

test('the SQLite path rule refuses an empty target and falls back to ./data/app.db', async t => {
  await t.test('an explicit path wins over DATA_DIR', async () => {
    await withDataDir('/srv/siteassistant', async () => {
      assert.equal(resolveSqlitePath('/tmp/explicit.db'), '/tmp/explicit.db');
    });
  });

  await t.test('a non-empty DATA_DIR stands in for a missing path', async () => {
    await withDataDir('/srv/siteassistant', async () => {
      assert.equal(resolveSqlitePath(undefined), '/srv/siteassistant');
      assert.equal(resolveSqlitePath(null), '/srv/siteassistant');
    });
  });

  await t.test('an empty or whitespace-only DATA_DIR falls back to ./data/app.db', async () => {
    for (const value of ['', '   ']) {
      await withDataDir(value, async () => assert.equal(resolveSqlitePath(undefined), './data/app.db'));
    }
    // An unset DATA_DIR and an empty one select the same documented default.
    await withDataDir(undefined, async () => assert.equal(resolveSqlitePath(), './data/app.db'));
  });

  await t.test('an explicit empty or whitespace-only path is refused', async () => {
    // An empty pathname would make SQLite open a temporary database that reports
    // success and disappears on close: it is a mistake, never the default.
    for (const value of ['', '   ', '\n', '\t']) {
      assert.throws(() => resolveSqlitePath(value), /database path is empty/);
    }
  });
});

test('DATA_DIR="" rebuilds the ./data/app.db fallback', async t => {
  const directory = await tempDirectory(t);
  // The default is resolved against the working directory, exactly like the
  // server's own DATA_DIR default.
  await mkdir(join(directory, 'data'), { recursive: true });
  const build = cli(['--json'], { env: { DATA_DIR: '' }, cwd: directory });
  assert.equal(build.status, 0, build.stderr);
  const fallback = join(directory, 'data', 'app.db');
  assert.equal(await exists(fallback), true);
  assert.deepEqual(counts(JSON.parse(build.stdout)), EXPECTED);
  await readOnly(fallback, async db => {
    assert.ok((await db.all('SELECT marker FROM demo_seed_environment'))
        .every(row => row.marker.startsWith(`${MARKER}:fgate-v1:`)));
  });
});

test('an explicitly empty database path is refused before any database is opened', async t => {
  const directory = await tempDirectory(t);
  // `--database ''` never reaches the resolver: the parser refuses the value.
  const empty = cli(['--database', '', '--json'], { env: { DATA_DIR: '' }, cwd: directory });
  assert.notEqual(empty.status, 0);
  assert.match(empty.stderr, /--database requires a non-empty value/);
  // Whitespace is a value to the parser and a mistake to the resolver.
  const blank = cli(['--database', '   ', '--json'], { env: { DATA_DIR: '' }, cwd: directory });
  assert.notEqual(blank.status, 0);
  assert.match(blank.stderr, /database path is empty/);
  // Neither refusal opened anything: no fallback file and no stray target.
  assert.equal(await exists(join(directory, 'data', 'app.db')), false);
});

test('PostgreSQL is opened for inspection only, without migrations or catalogue seeds', async () => {
  const target = fakePostgres(['schema_migrations', 'sites', 'users', 'demo_seed_environment', 'demo_seed_records']);
  let opened;
  const db = await openPostgresForInspection('pg', {
    open: async (location, options) => {
      opened = { location, options };
      return target;
    },
  });
  assert.equal(db, target);
  // The default openDb path migrates and rewrites the HSE catalogue; the
  // inspection must ask for neither.
  assert.deepEqual(opened, { location: undefined, options: { driver: 'pg', migrate: false, initializeSchema: false } });
  assert.ok(target.calls.length > 0);
  assert.deepEqual(target.calls.filter(isWrite), [], 'no migration or catalogue write before the empty check');
});

test('a PostgreSQL target without the demo schema fails before any write', async () => {
  const target = fakePostgres([]);
  await assert.rejects(
    () => openPostgresForInspection('pg', { open: async () => target }),
    /Apply the database migrations .*before rebuilding the demo/,
  );
  assert.deepEqual(target.calls.filter(isWrite), []);
  // A failed inspection closes its own connection instead of leaking it.
  assert.equal(target.isOpen, false);
});

test('the empty check refuses an occupied HSE table without writing (PGlite)', async t => {
  const db = await wbsDatabase(t, 'pg');
  const at = '2026-11-01T08:00:00.000Z';
  const site = randomUUID(), asset = randomUUID(), inspection = randomUUID();
  await db.run(`INSERT INTO sites (id, code, name, created_at)
    VALUES (?, 'HSE-SYNTH', 'Synthetic HSE site', ?)`, site, at);
  await db.run(`INSERT INTO hse_assets (id, site_id, kind, category, name, template_code, created_at, updated_at)
    VALUES (?, ?, 'site_work', 'synthetic', 'Synthetic asset', 'SYNTHETIC', ?, ?)`, asset, site, at, at);
  await db.run(`INSERT INTO hse_inspections (id, site_id, asset_id, performed_on, performed_by, mode, outcome, created_at, updated_at)
    VALUES (?, ?, ?, '2026-11-01', 'Synthetic inspector', 'internal', 'pass', ?, ?)`, inspection, site, asset, at, at);
  const watched = ['hse_inspections', 'hse_inspection_items', 'form_templates', 'form_template_items', 'sites'];
  const before = await countsOf(db, watched);

  // The check runs through a recorder: a refusal must issue reads only, so the
  // HSE catalogue backfill that openDb performs by default can never precede it.
  const statements = [];
  await assert.rejects(
    () => assertEmptyDemoDatabase(recordStatements(db, statements)),
    /Database is not empty: .*hse_inspections \(1\)/,
  );
  assert.ok(statements.length > 0);
  assert.deepEqual(statements.filter(isWrite), [], 'the empty check writes nothing before it refuses');
  assert.deepEqual(await countsOf(db, watched), before);
});

// A real-PostgreSQL rebuild is the H4-1b residual: the suite provisions temporary
// SQLite files only, and the PostgreSQL CI job shares one database across all
// suites. Set DEMO_REBUILD_PG_URL to a dedicated, empty PostgreSQL database to
// exercise the same command, the same marker and the same manifest contract on
// PostgreSQL. The rebuild itself never migrates: the test prepares the schema the
// way an operator must, then the command inspects that schema before it writes.
test('PostgreSQL rebuild on a dedicated migrated empty database (opt-in, H4-1b residual)', {
  skip: process.env.DEMO_REBUILD_PG_URL
    ? false
    : 'Set DEMO_REBUILD_PG_URL to a dedicated, empty PostgreSQL database (H4-1b residual).',
}, async t => {
  const directory = await tempDirectory(t);
  const manifestPath = join(directory, 'manifest.json');
  const env = { DB_DRIVER: 'pg', DATABASE_URL: process.env.DEMO_REBUILD_PG_URL, DATA_DIR: '' };

  // Migrations are an operator step; the rebuild only proves the schema exists.
  await closeDb(await openDb(process.env.DEMO_REBUILD_PG_URL, { driver: 'pg' }));

  const build = cli(['--manifest', manifestPath, '--json'], { env });
  assert.equal(build.status, 0, build.stderr);
  const report = JSON.parse(build.stdout);
  assert.equal(report.dialect, 'pg');
  assert.deepEqual(counts(report), EXPECTED);

  const verify = cli(['--verify', manifestPath], { env });
  assert.equal(verify.status, 0, verify.stderr);
  assert.match(verify.stdout, /^OK: database matches /);
});
