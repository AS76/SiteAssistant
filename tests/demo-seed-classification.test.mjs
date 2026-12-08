import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { classifyUnregistered, reset, resetAndApply } from '../server/seed-demo.mjs';
import { buildDataset } from '../server/seed-northline.mjs';
import { formatClassification, logisticsTables } from '../server/demo-seed-classification.mjs';
import { fixtureRecordId, keyForRecord, northlineLedgerPrefix, recordNorthlineFixtures } from '../server/demo-seed-registry.mjs';
import { createShipment } from '../server/shipments.mjs';
import { SqliteStorage } from '../server/storage/sqlite.mjs';
import { isPg, openSqliteTestDb, openTestDb } from './helpers/db.mjs';
import { provisionDemoFixture, withDemoEnvironment } from './helpers/demo-seed.mjs';
import { wbsDatabase } from './helpers/wbs.mjs';

const stamp = '2026-10-20T16:00:00.000Z';
const counts = { packages: 8, package_items: 6, shipments: 4, shipment_packages: 9 };
const deleteOrder = ['shipment_packages', 'package_items', 'shipments', 'packages'];
const rowRef = (table, row) => createHash('sha256').update(JSON.stringify([table, fixtureRecordId(table, row)])).digest('hex');

async function insert(db, table, row) {
  const columns = Object.keys(row);
  const params = columns.map(key => row[key]);
  await db.run(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${params.map(() => '?').join(', ')})`, ...params);
}

async function addSite(db, code, demo) {
  const id = randomUUID();
  await db.run(`INSERT INTO sites (id, code, name, created_at, demo_sandbox) VALUES (?, ?, ?, ?, ${demo ? 'TRUE' : 'FALSE'})`,
    id, code, 'Synthetic reconciliation site', stamp);
  return id;
}

async function addOrderAndPackage(db, site, suffix) {
  const order = { id: randomUUID(), site_id: site, po_no: `PO-${suffix}`, supplier_name: 'Synthetic supplier',
    ordered_on: '2026-10-20', status: 'open', created_at: stamp, updated_at: stamp };
  const pack = { id: randomUUID(), site_id: site, purchase_order_id: order.id, package_no: `PKG-${suffix}`,
    status: 'closed', created_at: stamp, updated_at: stamp };
  await insert(db, 'purchase_orders', order);
  await insert(db, 'packages', pack);
  return pack;
}

async function observedShape(db) {
  await provisionDemoFixture(db);
  const current = buildDataset();
  const historical = new Map();
  // One archived shipment used another primary key. Its site and business
  // number still match the current generator, as does its exact package link.
  const shipment = current.get('shipments')[0];
  const assignment = current.get('shipment_packages').find(row => row.shipment_id === shipment.id);
  shipment.id = assignment.shipment_id = randomUUID();
  // Recorded fixture parents and children, with the ledger omissions observed
  // by the reviewer. The archived synthetic generator also emitted five
  // extra packages with assignments that the current generator omits.
  const registeredCounts = { packages: 5, package_items: 2, shipments: 0, shipment_packages: 0 };
  for (const site of current.get('sites')) {
    await insert(db, 'sites', site);
    await db.run('UPDATE sites SET demo_sandbox = TRUE WHERE id = ?', site.id);
    await recordNorthlineFixtures(db, 'sites', [site]);
  }
  for (const table of logisticsTables.filter(table => table !== 'shipment_receipts')) {
    const rows = current.get(table);
    for (const row of rows) {
      await insert(db, table, table === 'purchase_order_items' ? { ...row, wbs_id: null } : row);
    }
    const registered = registeredCounts[table] ?? rows.length;
    await recordNorthlineFixtures(db, table, rows.slice(0, registered));
    if (registered < rows.length) historical.set(table, rows.slice(registered));
  }
  for (let index = 0; index < 5; index++) {
    const shipment = current.get('shipments')[index % 4];
    const order = current.get('purchase_orders').find(row => row.site_id === shipment.site_id);
    const pack = { id: randomUUID(), site_id: shipment.site_id, purchase_order_id: order.id,
      package_no: `ARCHIVED-PKG-${index + 1}`, status: 'closed', created_at: stamp, updated_at: stamp };
    const assignment = { shipment_id: shipment.id, package_id: pack.id };
    await insert(db, 'packages', pack);
    await insert(db, 'shipment_packages', assignment);
    historical.get('packages').push(pack);
    historical.get('shipment_packages').push(assignment);
  }

  const nonDemo = await addSite(db, 'SYNTHETIC-NON-DEMO', false);
  const pack = await addOrderAndPackage(db, nonDemo, 'PROTECTED');
  const protectedShipment = { id: randomUUID(), site_id: nonDemo, shipment_no: current.get('shipments')[0].shipment_no,
    status: 'planned', created_at: stamp, updated_at: stamp };
  await insert(db, 'shipments', protectedShipment);
  await insert(db, 'shipment_packages', { shipment_id: protectedShipment.id, package_id: pack.id });
  return { historical, protectedShipment };
}

async function snapshot(db) {
  const entries = await Promise.all(['sites', 'users', 'site_members', ...logisticsTables, 'demo_seed_records',
    'demo_seed_environment', 'schema_migrations', 'audit_events'].map(async table => [
    table, (await db.all(`SELECT * FROM ${table}`)).map(row => JSON.stringify(row)).sort(),
  ]));
  return Object.fromEntries(entries);
}

function assertObservedReport(report) {
  assert.deepEqual(Object.fromEntries(report.tables.filter(group => group.count).map(({ table, count }) => [table, count])), counts);
  const shipments = report.tables.find(group => group.table === 'shipments').rows;
  const links = report.tables.find(group => group.table === 'shipment_packages').rows;
  const packs = report.tables.find(group => group.table === 'packages').rows;
  assert.ok(shipments.every(row => row.origin === 'legacy-seed' && row.matches.includes('Northline')));
  assert.ok(shipments.every(row => row.fingerprint.clock.created_at.evidence === 'matches-fixture-clock'));
  assert.equal(packs.filter(row => row.origin === 'undetermined').length, 5);
  assert.equal(links.filter(row => row.origin === 'undetermined').length, 5);
  assert.ok(links.every(row => row.links.some(link => link.table === 'packages')));
  assert.ok(links.some(row => row.links.some(link => link.table === 'packages' && link.registered)));
  for (const shipment of shipments) {
    const linked = links.filter(row => row.links.some(link => link.ref === shipment.ref));
    assert.ok(linked.length > 0 && linked.every(link => link.block === shipment.block));
  }
  assert.ok(report.tables.flatMap(group => group.rows).every(row => !Object.values(row.fingerprint.clock)
    .some(clock => clock.evidence === 'after-review-cutoff')));
}

async function requireApprovedRow(tx, table, archived) {
  const id = fixtureRecordId(table, archived);
  const { where, values } = keyForRecord(table, id);
  const row = await tx.get(`SELECT * FROM ${table} WHERE ${where}`, ...values);
  assert.ok(row, 'approved row still exists');
  const siteId = row.site_id ?? (table === 'package_items'
    ? (await tx.get('SELECT site_id FROM packages WHERE id = ?', row.package_id))?.site_id
    : (await tx.get('SELECT site_id FROM shipments WHERE id = ?', row.shipment_id))?.site_id);
  const site = await tx.get('SELECT code, demo_sandbox FROM sites WHERE id = ?', siteId);
  assert.ok(site?.demo_sandbox && ['NL-IT-01', 'NL-UK-01'].includes(site.code), 'approved Northline sandbox only');
  if (table === 'shipment_packages') {
    assert.equal((await tx.get('SELECT site_id FROM packages WHERE id = ?', row.package_id))?.site_id, siteId);
  } else if (table === 'package_items') {
    const line = await tx.get(`SELECT p.site_id, p.id AS order_id FROM purchase_order_items i
      JOIN purchase_orders p ON p.id = i.purchase_order_id WHERE i.id = ?`, row.purchase_order_item_id);
    assert.equal(line?.site_id, siteId);
    assert.equal(line?.order_id, (await tx.get('SELECT purchase_order_id FROM packages WHERE id = ?', row.package_id))?.purchase_order_id);
  } else if (table === 'packages') {
    assert.equal((await tx.get('SELECT site_id FROM purchase_orders WHERE id = ?', row.purchase_order_id))?.site_id, siteId);
  }
  for (const [field, expected] of Object.entries(archived)) {
    const actual = row[field];
    const comparable = actual instanceof Date
      ? (expected.length === 10 ? actual.toISOString().slice(0, 10) : actual.toISOString())
      : actual;
    assert.equal(typeof expected === 'number' ? Number(comparable) : comparable, expected, `archive mismatch in ${field}`);
  }
  assert.equal(await tx.get('SELECT 1 FROM demo_seed_records WHERE record_id = ? AND table_name IN (?, ?)',
    id, table, northlineLedgerPrefix + table), undefined, 'row must still be unregistered');
  return row;
}

function forbidClassifierWrites(db, afterLedgerRead = async () => {}) {
  return {
    get: (...args) => db.get(...args),
    transaction: fn => db.transaction(tx => fn({
      async all(sql, ...args) {
        assert.match(sql, /^SELECT\b/);
        const rows = await tx.all(sql, ...args);
        if (sql.startsWith('SELECT table_name, record_id FROM demo_seed_records')) await afterLedgerRead();
        return rows;
      },
      get(sql, ...args) {
        assert.match(sql, /^SELECT\b/);
        assert.doesNotMatch(sql, /FOR UPDATE/i);
        return tx.get(sql, ...args);
      },
      exec(sql) {
        assert.equal(sql, 'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
        return tx.exec(sql);
      },
      run: () => assert.fail('classification attempted to write'),
    })),
  };
}

for (const driver of ['sqlite', 'pg']) {
  const engine = driver === 'sqlite' ? 'SQLite' : isPg ? 'PostgreSQL' : 'PGlite';
  test(`${engine} legacy Northline reconciliation`, t => withDemoEnvironment(async () => {
    const fixture = driver === 'pg' && isPg ? await openTestDb() : null;
    if (fixture) t.after(fixture.close);
    const db = fixture?.db ?? await wbsDatabase(t, driver);
    const { historical, protectedShipment } = await observedShape(db);
    const before = await snapshot(db);
    const report = await classifyUnregistered(forbidClassifierWrites(db));
    assertObservedReport(report);
    assert.deepEqual(await snapshot(db), before);
    assert.deepEqual(await classifyUnregistered(forbidClassifierWrites(db)), report);
    assert.deepEqual(await snapshot(db), before);

    await t.test('conservation leaves atomic and standalone reset fail-closed', async () => {
      for (const execute of [resetAndApply, reset]) {
        await assert.rejects(execute(db), /Demo reset blocked: unregistered Northline logistics.*shipments: 4/);
        assert.deepEqual(await snapshot(db), before);
      }
    });

    await t.test('selective adoption changes only approved ledger entries and compensates exactly', async () => {
      const [shipment] = historical.get('shipments');
      await assert.rejects(db.transaction(tx => requireApprovedRow(tx, 'shipments', {
        ...shipment, shipment_no: 'NOT-IN-THE-ARCHIVE',
      })), /archive mismatch/);
      await db.transaction(async tx => {
        for (const [table, rows] of historical) {
          for (const row of rows) await requireApprovedRow(tx, table, row);
          await recordNorthlineFixtures(tx, table, rows);
        }
      });
      const adopted = await snapshot(db);
      const newLedger = new Set(adopted.demo_seed_records.filter(entry => !before.demo_seed_records.includes(entry))
        .map(entry => {
          const { table_name, record_id } = JSON.parse(entry);
          return JSON.stringify([table_name, record_id]);
        }));
      assert.deepEqual(newLedger, new Set([...historical].flatMap(([table, rows]) => rows.flatMap(row =>
        [table, northlineLedgerPrefix + table].map(name => JSON.stringify([name, fixtureRecordId(table, row)]))))));
      assert.deepEqual({ ...adopted, demo_seed_records: before.demo_seed_records }, before);
      assert.ok((await classifyUnregistered(db)).tables.every(group => group.count === 0));
      assert.deepEqual(await reset(db), { removed: 0, cascaded: {} });
      assert.deepEqual(await snapshot(db), adopted);
      await db.transaction(async tx => {
        for (const [table, rows] of historical) {
          for (const row of rows) {
            const result = await tx.run('DELETE FROM demo_seed_records WHERE record_id = ? AND table_name IN (?, ?)',
              fixtureRecordId(table, row), table, northlineLedgerPrefix + table);
            assert.equal(Number(result.rowCount), 2);
          }
        }
      });
      assert.deepEqual(await snapshot(db), before);
      assert.deepEqual(await classifyUnregistered(db), report);
    });

    await t.test('targeted deletion checks non-demo scope, rolls back on dependencies and restores from backup', async () => {
      await assert.rejects(db.transaction(tx => requireApprovedRow(tx, 'shipments', protectedShipment)), /sandbox only/);
      await assert.rejects(db.transaction(async tx => {
        // A parent delete with remaining links rolls back even a prior leaf delete.
        const item = historical.get('package_items')[0];
        assert.equal(Number((await tx.run('DELETE FROM package_items WHERE id = ?', item.id)).rowCount), 1);
        await tx.run('DELETE FROM shipments WHERE id = ?', historical.get('shipments')[0].id);
      }), /foreign key/i);
      assert.deepEqual(await snapshot(db), before);
      const backup = new Map();
      await db.transaction(async tx => {
        for (const table of deleteOrder) {
          const rows = [];
          for (const archived of historical.get(table)) rows.push(await requireApprovedRow(tx, table, archived));
          backup.set(table, rows);
        }
        for (const [table, rows] of backup) {
          for (const row of rows) {
            const { where, values } = keyForRecord(table, fixtureRecordId(table, row));
            assert.equal(Number((await tx.run(`DELETE FROM ${table} WHERE ${where}`, ...values)).rowCount), 1);
          }
        }
      });
      const remaining = { ...before };
      for (const [table, rows] of backup) {
        const removed = new Set(rows.map(row => JSON.stringify(row)));
        remaining[table] = remaining[table].filter(row => !removed.has(row));
      }
      assert.deepEqual(await snapshot(db), remaining);
      assert.ok((await classifyUnregistered(db)).tables.every(group => group.count === 0));
      assert.deepEqual(await reset(db), { removed: 0, cascaded: {} });
      assert.deepEqual(await snapshot(db), remaining);
      await db.transaction(async tx => {
        for (const table of [...deleteOrder].reverse()) {
          for (const row of backup.get(table)) await insert(tx, table, row);
        }
      });
      assert.deepEqual(await snapshot(db), before);
      assert.deepEqual(await classifyUnregistered(db), report);
    });
  }));
}

test('the read-only SQLite CLI prints stable JSON and a table without changing the database file', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'sa-classification-'));
  const file = join(directory, 'demo.db');
  const fixture = await openSqliteTestDb(file);
  t.after(async () => {
    await fixture.close();
    await rm(directory, { recursive: true, force: true });
  });
  const env = { ...process.env, APP_ENV: 'demo', DB_DRIVER: 'sqlite', DATA_DIR: file };
  delete env.DATABASE_URL;
  const run = () => spawnSync(process.execPath, ['server/seed-demo.mjs', '--classify-unregistered'], { env, encoding: 'utf8' });
  assert.match(run().stderr, /Demo database marker is missing or invalid/);
  await observedShape(fixture.db);
  const before = await readFile(file);
  const first = run();
  const second = run();
  assert.equal(first.status, 0, first.stderr);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(second.stdout, first.stdout);
  const [json, table] = first.stdout.trimEnd().split('\n\n');
  const report = JSON.parse(json);
  assertObservedReport(report);
  assert.match(table, /shipments +\|/);
  assert.equal(first.stdout.trimEnd(), formatClassification(report).trimEnd());
  assert.deepEqual(await readFile(file), before);
});

async function checkConcurrentWrite(reader, writer) {
  await provisionDemoFixture(writer);
  const site = await addSite(writer, 'SYNTHETIC-CONCURRENT', true);
  const pkg = await addOrderAndPackage(writer, site, 'CONCURRENT');
  const user = { id: randomUUID() };
  await insert(writer, 'users', { ...user, email: 'concurrent@example.invalid', name: 'Synthetic writer',
    password_hash: 'unusable', password_algo: 'scrypt', created_at: stamp });
  await insert(writer, 'site_members', { site_id: site, user_id: user.id, role: 'owner' });
  const before = await classifyUnregistered(reader);
  const input = { siteId: site, packageIds: [pkg.id], shipmentNo: 'APP-DURING-CLASSIFICATION' };
  let created;
  const inFlight = await classifyUnregistered(forbidClassifierWrites(reader, async () => {
    created = await createShipment(writer, input, user);
  }));
  assert.ok(created);
  assert.deepEqual(inFlight, before);
  const after = await classifyUnregistered(reader);
  const [shipment] = after.tables.find(group => group.table === 'shipments').rows;
  assert.equal(shipment.ref, rowRef('shipments', created));
  assert.equal(shipment.origin, 'undetermined');
  assert.equal(after.tables.find(group => group.table === 'shipment_packages').count, 1);
  assert.equal((await writer.get('SELECT COUNT(*) AS count FROM audit_events WHERE entity_type = ?', 'shipment')).count.toString(), '1');
}

test('SQLite classification observes a stable snapshot while the application commits a shipment in WAL mode',
  t => withDemoEnvironment(async () => {
    const directory = await mkdtemp(join(tmpdir(), 'sa-classification-concurrent-'));
    const file = join(directory, 'demo.db');
    const { db, close } = await openSqliteTestDb(file);
    await db.exec('PRAGMA journal_mode = WAL');
    const reader = new SqliteStorage(file, { readOnly: true });
    t.after(async () => { await reader.close(); await close(); await rm(directory, { recursive: true, force: true }); });
    await checkConcurrentWrite(reader, db);
  }));

test('PostgreSQL classification observes a stable snapshot while the application commits a shipment',
  { skip: !isPg }, t => withDemoEnvironment(async () => {
    const fixture = await openTestDb();
    t.after(fixture.close);
    await checkConcurrentWrite(fixture.db, fixture.db);
  }));

// A global table has no site and no ledger ownership: its rows must stay in the
// report but must not be counted as fixture defects. A ledger table keeps its
// teeth, so a dataset row without an entry is still an anomaly.
for (const driver of ['sqlite', 'pg']) {
  const engine = driver === 'sqlite' ? 'SQLite' : isPg ? 'PostgreSQL' : 'PGlite';
  test(`${engine} classification separates ledger ownership from global users`, t => withDemoEnvironment(async () => {
    const fixture = driver === 'pg' && isPg ? await openTestDb() : null;
    if (fixture) t.after(fixture.close);
    const db = fixture?.db ?? await wbsDatabase(t, driver);
    await provisionDemoFixture(db);
    const [site] = buildDataset().get('sites');
    await insert(db, 'sites', site);
    await db.run('UPDATE sites SET demo_sandbox = TRUE WHERE id = ?', site.id);
    const account = { id: randomUUID(), email: 'reporter@example.invalid', name: 'Synthetic reporter',
      password_hash: 'unusable', password_algo: 'scrypt', created_at: stamp };
    await insert(db, 'users', account);
    await insert(db, 'site_members', { site_id: site.id, user_id: account.id, role: 'viewer' });

    const report = await classifyUnregistered(db);
    const sites = report.tables.find(group => group.table === 'sites');
    assert.equal(sites.ownership, 'ledger');
    assert.equal(sites.count, 1);
    assert.equal(sites.anomalyCount, 1, 'an unregistered dataset site is an anomaly');
    const users = report.tables.find(group => group.table === 'users');
    assert.equal(users.ownership, 'global-untracked');
    assert.equal(users.count, 1, 'the account stays visible');
    assert.equal(users.anomalyCount, 0, 'a global account is not a fixture defect');

    await recordNorthlineFixtures(db, 'sites', [site]);
    const repaired = await classifyUnregistered(db);
    assert.equal(repaired.tables.find(group => group.table === 'sites').anomalyCount, 0);
    const visible = repaired.tables.find(group => group.table === 'users');
    assert.equal(visible.count, 1);
    assert.equal(visible.anomalyCount, 0);
    assert.match(formatClassification(repaired), /users\s+\|\s+global-untracked\s+\|\s+\(global\)/);
  }));
}
