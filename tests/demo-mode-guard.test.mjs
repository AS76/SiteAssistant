import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { closeDb, openDb } from '../server/db.mjs';
import { DEMO_SEED_MARKER, assertDemoRuntimeBoundary } from '../server/demo-seed-environment.mjs';
import { checkHygiene } from '../scripts/demo-identity-hygiene.mjs';
import { openSqliteTestDb } from './helpers/db.mjs';

const hygieneScript = fileURLToPath(new URL('../scripts/demo-identity-hygiene.mjs', import.meta.url));
const serverEntry = fileURLToPath(new URL('../server/index.mjs', import.meta.url));
const seedEntry = fileURLToPath(new URL('../server/seed-demo.mjs', import.meta.url));

// Temporary SQLite only: no network, no S3, no external services.
async function tempDirectory(t) {
  const directory = await mkdtemp(join(tmpdir(), 'demo-mode-guard-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

async function fixtureDb(t) {
  const directory = await tempDirectory(t);
  const path = join(directory, 'app.db');
  const db = await openDb(path, { driver: 'sqlite' });
  return { path, db };
}

function insertSite(db, code, { sandbox = true } = {}) {
  return db.run(`INSERT INTO sites (id, code, name, created_at, demo_sandbox)
    VALUES (?, ?, ?, ?, ?)`, randomUUID(), code, `Site ${code}`, '2026-11-01T08:00:00.000Z', sandbox ? 1 : 0);
}

function insertUser(db, email, { disabledAt = null } = {}) {
  return db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at, disabled_at)
    VALUES (?, ?, ?, 'unused', 'scrypt', '2026-11-01T08:00:00.000Z', ?)`,
  randomUUID(), email, `User ${email}`, disabledAt);
}

function runHygieneCheck(path) {
  return spawnSync(process.execPath, [hygieneScript, '--check'], {
    env: { ...process.env, DB_DRIVER: 'sqlite', DATA_DIR: path, DATABASE_URL: '' },
    encoding: 'utf8',
    timeout: 30_000,
  });
}

// --- Runtime boundary ------------------------------------------------------

test('an unmarked database passes the boundary even under NODE_ENV=production', async () => {
  const { db, close } = await openSqliteTestDb();
  try {
    await assertDemoRuntimeBoundary(db, { NODE_ENV: 'production' });
  } finally {
    await close();
  }
});

test('a database without the marker table passes as a normal non-demo database', async () => {
  const { db, close } = await openSqliteTestDb(':memory:', { migrate: false });
  try {
    await assertDemoRuntimeBoundary(db, { NODE_ENV: 'production' });
  } finally {
    await close();
  }
});

test('a valid marker passes with APP_ENV=demo and a non-production NODE_ENV', async () => {
  const { db, close } = await openSqliteTestDb();
  try {
    await db.run('INSERT INTO demo_seed_environment (singleton, marker) VALUES (1, ?)', DEMO_SEED_MARKER);
    await assertDemoRuntimeBoundary(db, { NODE_ENV: 'test', APP_ENV: 'demo' });
  } finally {
    await close();
  }
});

test('a valid marker refuses to serve under NODE_ENV=production', async () => {
  const { db, close } = await openSqliteTestDb();
  try {
    await db.run('INSERT INTO demo_seed_environment (singleton, marker) VALUES (1, ?)', DEMO_SEED_MARKER);
    await assert.rejects(() => assertDemoRuntimeBoundary(db, { NODE_ENV: 'production', APP_ENV: 'demo' }),
      /Marked demo database cannot be served in production\./);
  } finally {
    await close();
  }
});

for (const appEnv of [undefined, 'staging', 'production']) {
  test(`a valid marker refuses to serve without APP_ENV=demo (APP_ENV ${appEnv ?? 'unset'})`, async () => {
    const { db, close } = await openSqliteTestDb();
    try {
      await db.run('INSERT INTO demo_seed_environment (singleton, marker) VALUES (1, ?)', DEMO_SEED_MARKER);
      await assert.rejects(() => assertDemoRuntimeBoundary(db, { NODE_ENV: 'test', APP_ENV: appEnv }),
        /Marked demo database requires APP_ENV=demo\./);
    } finally {
      await close();
    }
  });
}

test('a marker with an unexpected value is refused outright', async () => {
  const { db, close } = await openSqliteTestDb();
  try {
    await db.run('INSERT INTO demo_seed_environment (singleton, marker) VALUES (1, ?)', 'siteassistant-other-v2');
    await assert.rejects(() => assertDemoRuntimeBoundary(db, { NODE_ENV: 'test', APP_ENV: 'demo' }),
      /Invalid demo database marker\./);
  } finally {
    await close();
  }
});

test('an unexpected query error fails closed instead of serving', async () => {
  const broken = { async get() { throw new Error('connection lost'); } };
  await assert.rejects(() => assertDemoRuntimeBoundary(broken, { NODE_ENV: 'test', APP_ENV: 'demo' }), /connection lost/);
});

// --- Hygiene check helper --------------------------------------------------

test('checkHygiene accepts a clean sandbox with synthetic owners and members', () => {
  const rows = [
    { email: 'owner@siteassistant.invalid', disabled_at: null, role: 'owner', site_code: 'SB-01' },
    { email: 'viewer@siteassistant.example', disabled_at: null, role: 'viewer', site_code: 'SB-01' },
    { email: 'owner@northline.invalid', disabled_at: null, role: 'owner', site_code: 'SB-02' },
  ];
  assert.deepEqual(checkHygiene(rows, ['SB-01', 'SB-02']), { nonSyntheticSites: [], missingOwnerSites: [] });
});

test('checkHygiene names a sandbox site with a non-synthetic member', () => {
  const rows = [
    { email: 'owner@siteassistant.invalid', disabled_at: null, role: 'owner', site_code: 'SB-01' },
    { email: 'person@example.com', disabled_at: null, role: 'viewer', site_code: 'SB-01' },
  ];
  assert.deepEqual(checkHygiene(rows, ['SB-01']), { nonSyntheticSites: ['SB-01'], missingOwnerSites: [] });
});

test('checkHygiene names a sandbox site with no active synthetic owner', () => {
  assert.deepEqual(checkHygiene([], ['SB-01']), { nonSyntheticSites: [], missingOwnerSites: ['SB-01'] });
});

test('checkHygiene ignores a disabled synthetic owner and rows outside the sandbox', () => {
  const rows = [
    { email: 'owner@siteassistant.invalid', disabled_at: '2026-01-01T00:00:00Z', role: 'owner', site_code: 'SB-01' },
    { email: 'person@example.com', disabled_at: null, role: 'owner', site_code: 'PROD-01' },
  ];
  assert.deepEqual(checkHygiene(rows, ['SB-01']), { nonSyntheticSites: [], missingOwnerSites: ['SB-01'] });
});

// --- Hygiene --check subprocess --------------------------------------------

test('--check exits 0 on a clean sandbox fixture', async t => {
  const { db, path } = await fixtureDb(t);
  for (const [code, owner] of [['SB-01', 'owner1@siteassistant.invalid'], ['SB-02', 'owner2@northline.invalid']]) {
    await insertSite(db, code);
    await insertUser(db, owner);
  }
  const members = await db.all('SELECT id, code FROM sites ORDER BY code');
  const owners = await db.all("SELECT id, email FROM users WHERE email IN ('owner1@siteassistant.invalid', 'owner2@northline.invalid')");
  for (const site of members) {
    const owner = owners.find(user => site.code === 'SB-01' ? user.email === 'owner1@siteassistant.invalid' : user.email === 'owner2@northline.invalid');
    await db.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)', site.id, owner.id, 'owner');
  }
  await closeDb(db);

  const result = runHygieneCheck(path);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Demo identity hygiene: clean\./);
});

test('--check exits 1 and names the site, never the email, for a non-synthetic member', async t => {
  const { db, path } = await fixtureDb(t);
  await insertSite(db, 'SB-01');
  await insertUser(db, 'owner@siteassistant.invalid');
  await insertUser(db, 'person@example.com');
  const site = await db.get("SELECT id FROM sites WHERE code = 'SB-01'");
  const owner = await db.get("SELECT id FROM users WHERE email = 'owner@siteassistant.invalid'");
  const outsider = await db.get("SELECT id FROM users WHERE email = 'person@example.com'");
  await db.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)', site.id, owner.id, 'owner');
  await db.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)', site.id, outsider.id, 'viewer');
  await closeDb(db);

  const result = runHygieneCheck(path);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /non-synthetic-member: SB-01/);
  assert.equal(result.stdout.includes('person@example.com'), false);
});

test('--check exits 1 for a sandbox site with no active synthetic owner', async t => {
  const { db, path } = await fixtureDb(t);
  await insertSite(db, 'SB-01');
  await insertSite(db, 'SB-02');
  await insertUser(db, 'owner@siteassistant.invalid');
  const site = await db.get("SELECT id FROM sites WHERE code = 'SB-01'");
  const owner = await db.get("SELECT id FROM users WHERE email = 'owner@siteassistant.invalid'");
  await db.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)', site.id, owner.id, 'owner');
  await closeDb(db);

  const result = runHygieneCheck(path);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /missing-active-synthetic-owner: SB-02/);
});

test('--check writes nothing', async t => {
  const { db, path } = await fixtureDb(t);
  await insertSite(db, 'SB-01');
  await closeDb(db);

  const before = await stat(path);
  const result = runHygieneCheck(path);
  assert.equal(result.status, 1);
  const after = await stat(path);
  assert.equal(after.size, before.size);
  assert.equal(after.mtimeMs, before.mtimeMs);
});

// --- Server process refusal ------------------------------------------------

test('the server process refuses a marked demo database under NODE_ENV=production', async t => {
  const { db, path } = await fixtureDb(t);
  await db.run('INSERT INTO demo_seed_environment (singleton, marker) VALUES (1, ?)', DEMO_SEED_MARKER);
  await closeDb(db);

  const result = spawnSync(process.execPath, [serverEntry], {
    env: { ...process.env, DB_DRIVER: 'sqlite', DATA_DIR: path, DATABASE_URL: '', NODE_ENV: 'production', APP_ENV: '', PORT: '0' },
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.equal(result.error, undefined);
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout.includes('listening'), false);
  assert.match(result.stderr, /Marked demo database cannot be served in production\./);
});

test('the server process refuses a marked demo database without APP_ENV=demo', async t => {
  const { db, path } = await fixtureDb(t);
  await db.run('INSERT INTO demo_seed_environment (singleton, marker) VALUES (1, ?)', DEMO_SEED_MARKER);
  await closeDb(db);

  const result = spawnSync(process.execPath, [serverEntry], {
    env: { ...process.env, DB_DRIVER: 'sqlite', DATA_DIR: path, DATABASE_URL: '', NODE_ENV: 'test', APP_ENV: '', PORT: '0' },
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.equal(result.error, undefined);
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout.includes('listening'), false);
  assert.match(result.stderr, /Marked demo database requires APP_ENV=demo\./);
});

// --- Existing FITT production guard ----------------------------------------

test('the FITT seed refuses NODE_ENV=production before any write', async t => {
  const directory = await tempDirectory(t);
  const path = join(directory, 'app.db');

  const result = spawnSync(process.execPath, [seedEntry, '--apply'], {
    env: { ...process.env, DB_DRIVER: 'sqlite', DATA_DIR: path, DATABASE_URL: '', NODE_ENV: 'production', APP_ENV: '' },
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.equal(result.error, undefined);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Synthetic seed is disabled in production\./);
  assert.equal(Boolean((await stat(path, { throwIfNoEntry: false }))?.isFile()), false);
});
