import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { guardDatabaseTarget, main } from '../scripts/inspection-legacy-migration.mjs';
import { appendAuditEvent, listAuditEvents } from '../server/audit.mjs';
import { findTemplate } from '../server/checklists.mjs';
import { getInspection } from '../server/hse-inspections.mjs';
import { seedTemplateCatalogue } from '../server/hse-templates.mjs';
import { migrate } from '../server/migrations/index.mjs';
import { createSite } from '../server/repository.mjs';
import { translatePlaceholders } from '../server/storage/pg.mjs';
import { SqliteStorage } from '../server/storage/sqlite.mjs';
// S5 keeps the hse domain logic in the codebase while denying it at the grant
// level; this suite lifts the exclusion for the process to keep covering that
// logic (see tests/helpers/exclusion.mjs).
import { liftExcludedCapabilities } from "./helpers/exclusion.mjs";
liftExcludedCapabilities();

const AT = '2026-01-31T12:00:00.000Z';
const SOURCE = 'legacy_migration_cli';
const TARGET = './synthetic.db';
const items = findTemplate('it_lifting').items;
const templateFields = ['template_id', 'template_code', 'template_version', 'template_content_hash'];
const linkFields = [...templateFields, 'legacy_source', 'legacy_id'];
const fields = (row, names) => Object.fromEntries(names.map(name => [name, row[name]]));

async function memoryDatabase(t, driver) {
  if (driver === 'sqlite') {
    const db = new SqliteStorage(':memory:');
    t.after(() => db.close());
    await db.exec('PRAGMA foreign_keys = ON');
    return db;
  }
  const pg = new PGlite();
  t.after(() => pg.close());
  const adapt = connection => {
    const query = (sql, values) => connection.query(translatePlaceholders(sql), values);
    return {
      exec: sql => connection.exec(sql),
      all: async (sql, ...values) => (await query(sql, values)).rows,
      get: async (sql, ...values) => (await query(sql, values)).rows[0],
      run: async (sql, ...values) => ({ rowCount: (await query(sql, values)).affectedRows }),
      isUniqueViolation: error => error.code === '23505',
    };
  };
  return { ...adapt(pg), transaction: fn => pg.transaction(tx => fn(adapt(tx))) };
}

async function fixture(t, driver) {
  const db = await memoryDatabase(t, driver);
  await migrate(db, { driver, demoSandbox: false });
  await seedTemplateCatalogue(db);
  const dir = await mkdtemp(join(tmpdir(), 'inspection-legacy-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const site = await createSite(db, { code: 'SYNTHETIC', name: 'Synthetic site' });
  const other = await createSite(db, { code: 'OTHER', name: 'Other synthetic site' });
  const owner = { id: randomUUID() };
  await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
    VALUES (?, 'owner@example.invalid', 'Synthetic owner', 'unused', 'scrypt', ?)`, owner.id, AT);
  await db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'owner')", site.id, owner.id);

  const assetForSite = new Map();
  for (const { id } of [site, other]) {
    const asset = randomUUID();
    assetForSite.set(id, asset);
    // The asset's current catalogue code has changed since the lifting inspection.
    await db.run(`INSERT INTO hse_assets (id, site_id, kind, category, name, template_code, created_at, updated_at)
      VALUES (?, ?, 'ppe', 'ppe', 'Synthetic subject', 'it_ppe', ?, ?)`, asset, id, AT, AT);
  }
  const template = await db.get(`SELECT id AS template_id, code AS template_code, version AS template_version,
    content_hash AS template_content_hash FROM form_templates WHERE id = 'tpl_it_lifting_v1'`);

  async function insertInspection({ siteId = site.id, snapshot = items, linked = false, legacy = false } = {}) {
    const id = randomUUID();
    const link = linked ? template : { template_id: null, template_code: null, template_version: null, template_content_hash: null };
    await db.run(`INSERT INTO hse_inspections (id, site_id, asset_id, performed_on, performed_by, mode, outcome,
      computed_outcome, declared_outcome, outcome_source, notes, created_at, updated_at,
      ${linkFields.join(', ')})
      VALUES (?, ?, ?, '2026-01-31', 'Synthetic inspector', 'internal', 'pass', 'fail', 'pass',
        'backfilled', 'Original inspection note', ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, siteId, assetForSite.get(siteId), AT, AT, ...templateFields.map(field => link[field]),
    legacy ? 'synthetic_import' : null, legacy ? 'original-reference' : null);
    for (const [index, item] of snapshot.entries()) {
      await db.run(`INSERT INTO hse_inspection_items (id, inspection_id, item_code, label, result, note, position)
        VALUES (?, ?, ?, ?, ?, ?, ?)`, randomUUID(), id, item.code, item.label,
      index === 0 ? 'not_ok' : 'ok', index === 0 ? 'Original item note' : null, item.position ?? index);
    }
    return id;
  }

  const id = {
    exact: await insertInspection({ legacy: true }),
    linked: await insertInspection({ linked: true }),
    label: await insertInspection({ snapshot: [{ ...items[0], label: 'Different label' }, ...items.slice(1)] }),
    position: await insertInspection({ snapshot: [{ ...items[0], position: items.length }, ...items.slice(1)] }),
    count: await insertInspection({ snapshot: items.slice(1).map((item, index) => ({ ...item, position: index + 1 })) }),
    empty: await insertInspection({ snapshot: [] }),
    other: await insertInspection({ siteId: other.id }),
  };
  await appendAuditEvent(db, {
    entityType: 'hse_inspection', action: 'create', actor: owner.id, at: AT,
    after: { id: id.exact, site_id: site.id, outcome: 'pass', notes: 'Original inspection note' },
  });

  const path = name => join(dir, name);
  async function run(mode, { siteId = site.id, report, key, env = {} } = {}) {
    // Exercise the PostgreSQL statement path against PGlite without a network target.
    const location = driver === 'pg' ? 'postgresql://example.invalid/siteassistant_test' : TARGET;
    const stdout = [], stderr = [];
    const argv = ['--db', location, '--site', siteId, `--${mode}`];
    if (report) argv.push('--report', report);
    if (key) argv.push('--key', key);
    const status = await main(argv, {
      env,
      open: async target => {
        t.assert.strictEqual(target.driver, driver);
        t.assert.strictEqual(target.location, location);
        // Retain the in-memory fixture across separate CLI invocations.
        return { all: (...args) => db.all(...args), get: (...args) => db.get(...args),
          transaction: fn => db.transaction(fn), isUniqueViolation: cause => db.isUniqueViolation(cause),
          close: async () => {} };
      },
      write: line => stdout.push(line), error: line => stderr.push(line),
    });
    return { status, stderr, stdout: stdout[0], json: stdout.length ? JSON.parse(stdout[0]) : undefined };
  }

  const audit = () => listAuditEvents(db, { siteId: site.id, entityType: 'hse_inspection' }, owner);
  const stored = id => db.get('SELECT * FROM hse_inspections WHERE id = ?', id);
  return { db, id, owner, other, site, template, run, path, audit, stored, insertInspection };
}

for (const driver of ['sqlite', 'pg']) {
  test(`legacy inspection CLI on ${driver === 'pg' ? 'PGlite' : 'SQLite'}`, async t => {
    const { db, id, owner, other, site, template, run, path, audit, stored, insertInspection } = await fixture(t, driver);
    const before = { total: 6, templateLinked: 1, unlinked: 5, exactSnapshotMatches: 2, linkable: 1 };
    const anomalyIds = [id.label, id.position, id.count].sort();
    const anomalies = { no_template_match: { count: 3, rowIds: anomalyIds }, no_items: { count: 1, rowIds: [id.empty] } };
    const header = mode => ({ schemaVersion: 1, mode, siteId: site.id });
    const original = await getInspection(db, id.exact, owner);
    const originalRow = await stored(id.exact);
    const originalAudit = await audit();

    await t.test('inventory counts, item counts and anomalies are site-scoped', async t => {
      const artifact = path('inventory.json');
      const { status, json, stdout, stderr } = await run('inventory', { report: artifact });
      t.assert.strictEqual(status, 0, stderr.join('\n'));
      t.assert.deepStrictEqual(json, {
        ...header('inventory'), before, anomalies,
        rows: [
          { id: id.exact, itemCount: items.length, templateId: null, exactSnapshotTemplateCodes: ['it_lifting'], classification: 'linkable' },
          { id: id.linked, itemCount: items.length, templateId: template.template_id, exactSnapshotTemplateCodes: ['it_lifting'], classification: 'template_linked' },
          { id: id.empty, itemCount: 0, templateId: null, exactSnapshotTemplateCodes: [], classification: 'anomaly:no_items' },
          ...anomalyIds.map(rowId => ({ id: rowId, itemCount: items.length - Number(rowId === id.count),
            templateId: null, exactSnapshotTemplateCodes: [], classification: 'anomaly:no_template_match' })),
        ].sort((a, b) => a.id.localeCompare(b.id)),
      });
      t.assert.strictEqual(await readFile(artifact, 'utf8'), stdout + '\n');
      t.assert.match(stderr[0], /total=6 linked=1 unlinked=5 linkable=1/);
      t.assert.strictEqual((await run('inventory', { siteId: other.id })).json.before.total, 1);
    });

    await t.test('dry-run emits a stable exact proposal and leaves data untouched', async t => {
      const artifact = path('dry-run.json');
      const { status, json, stdout, stderr } = await run('dry-run', { report: artifact });
      t.assert.strictEqual(status, 0, stderr.join('\n'));
      t.assert.deepStrictEqual(json, {
        ...header('dry-run'), before, anomalies, proposed: [{ id: id.exact, classification: 'linkable', ...template }],
      });
      t.assert.strictEqual(await readFile(artifact, 'utf8'), stdout + '\n');
      t.assert.deepStrictEqual(await stored(id.exact), originalRow);
      t.assert.deepStrictEqual(await audit(), originalAudit);
      t.assert.deepStrictEqual(await db.all('SELECT * FROM idempotency_keys'), []);
    });

    const key = randomUUID(), applyReport = path('apply.json');
    let applied, later;
    await t.test('apply reclassifies, preserves history, and replays the original report', async t => {
      const fresh = await insertInspection();
      const result = await run('apply', { report: applyReport, key });
      t.assert.strictEqual(result.status, 0, result.stderr.join('\n'));
      applied = result.json;
      t.assert.deepStrictEqual({ ...applied, rows: applied.rows.map(row => row.id) }, {
        ...header('apply'), key, before: { ...before, total: 7, unlinked: 6, linkable: 2, exactSnapshotMatches: 3 },
        anomalies, applied: 2, rows: [id.exact, fresh].sort(),
      });
      for (const row of applied.rows) {
        t.assert.deepStrictEqual(row.after, { ...template, legacy_source: SOURCE, legacy_id: row.id });
        t.assert.deepStrictEqual(fields(await stored(row.id), linkFields), row.after);
      }
      t.assert.deepStrictEqual(applied.rows.find(row => row.id === id.exact).before, fields(originalRow, linkFields));
      for (const rowId of [...anomalyIds, id.empty, id.other]) t.assert.strictEqual((await stored(rowId)).template_id, null);
      t.assert.strictEqual((await stored(id.linked)).legacy_source, null);
      t.assert.deepStrictEqual(await getInspection(db, id.exact, owner), { ...original, ...template });
      const events = await audit();
      t.assert.strictEqual(events.length, originalAudit.length + applied.applied);
      t.assert.deepStrictEqual(events.filter(event => event.action === 'create'), originalAudit);
      for (const row of applied.rows) {
        const updates = events.filter(event => event.action === 'update' && event.entity_id === row.id);
        t.assert.strictEqual(updates.length, 1);
        const changes = Object.fromEntries(linkFields.map(field => [field, { from: row.before[field], to: row.after[field] }]));
        t.assert.deepStrictEqual(JSON.parse(updates[0].changes), { ...changes, note: `${SOURCE}:apply` });
      }
      const saved = await db.get('SELECT route, body FROM idempotency_keys WHERE key = ?', key);
      t.assert.strictEqual(saved.route, 'cli:inspection-legacy-migration:apply');
      t.assert.deepStrictEqual(JSON.parse(saved.body), applied);

      const replay = await run('apply', { report: path('replay.json'), key });
      t.assert.strictEqual(replay.status, 0);
      t.assert.strictEqual(replay.stdout, result.stdout);
      t.assert.strictEqual(await readFile(path('replay.json'), 'utf8'), await readFile(applyReport, 'utf8'));
      t.assert.deepStrictEqual(await audit(), events);
      const wrongSite = await run('apply', { siteId: other.id, report: path('wrong-site.json'), key });
      t.assert.strictEqual(wrongSite.status, 1);
      t.assert.match(wrongSite.stderr[0], /already used for another request/);
      t.assert.strictEqual((await stored(id.other)).template_id, null);

      const emptyKey = randomUUID(), emptyReport = path('zero.json');
      const zero = await run('apply', { report: emptyReport, key: emptyKey });
      t.assert.strictEqual(zero.status, 1);
      t.assert.strictEqual(zero.json.applied, 0);
      t.assert.strictEqual(zero.json.before.linkable, 0);
      t.assert.deepStrictEqual(zero.json.rows, []);
      t.assert.deepStrictEqual(JSON.parse(await readFile(emptyReport, 'utf8')), zero.json);
      t.assert.deepStrictEqual(await audit(), events);

      later = await insertInspection();
      const zeroReplay = await run('apply', { report: path('zero-replay.json'), key: emptyKey });
      t.assert.strictEqual(zeroReplay.status, 1);
      t.assert.deepStrictEqual(zeroReplay.json, zero.json);
      const next = await run('apply', { report: path('later.json'), key: randomUUID() });
      t.assert.strictEqual(next.status, 0, next.stderr.join('\n'));
      t.assert.deepStrictEqual(next.json.rows.map(row => row.id), [later]);
    });

    await t.test('rollback refuses drift atomically, restores only the reported rows and audits the restores', async t => {
      const appliedFile = await readFile(applyReport, 'utf8');
      const events = await audit();
      const [first, last] = applied.rows;
      const editedReport = path('edited-apply.json');
      await writeFile(editedReport, JSON.stringify({ ...applied, applied: 1, rows: [first] }));
      const edited = await run('rollback', { report: editedReport });
      t.assert.strictEqual(edited.status, 1);
      t.assert.match(edited.stderr[0], /does not match a report recorded in this database/);
      t.assert.strictEqual((await stored(first.id)).legacy_source, SOURCE);
      t.assert.deepStrictEqual(await audit(), events);
      await t.assert.rejects(readFile(editedReport + '.rollback.json'), { code: 'ENOENT' });

      await db.run('UPDATE hse_inspections SET legacy_source = ? WHERE id = ?', 'changed', last.id);
      const refused = await run('rollback', { report: applyReport });
      t.assert.strictEqual(refused.status, 1);
      t.assert.match(refused.stderr[0], /template or legacy fields changed/);
      t.assert.strictEqual((await stored(first.id)).legacy_source, SOURCE);
      t.assert.strictEqual((await stored(last.id)).legacy_source, 'changed');
      t.assert.deepStrictEqual(await audit(), events);
      t.assert.strictEqual(await readFile(applyReport, 'utf8'), appliedFile);
      await t.assert.rejects(readFile(applyReport + '.rollback.json'), { code: 'ENOENT' });

      await db.run('UPDATE hse_inspections SET legacy_source = ? WHERE id = ?', SOURCE, last.id);
      const restored = await run('rollback', { report: applyReport });
      t.assert.strictEqual(restored.status, 0, restored.stderr.join('\n'));
      t.assert.deepStrictEqual(restored.json, {
        ...header('rollback'), restored: applied.applied,
        rows: applied.rows.map(({ id, before, after }) => ({ id, before: after, after: before })),
      });
      t.assert.strictEqual(await readFile(applyReport, 'utf8'), appliedFile);
      t.assert.deepStrictEqual(JSON.parse(await readFile(applyReport + '.rollback.json', 'utf8')), restored.json);
      t.assert.deepStrictEqual(await stored(id.exact), originalRow);
      t.assert.deepStrictEqual(await getInspection(db, id.exact, owner), original);
      t.assert.strictEqual((await stored(later)).template_id, template.template_id);
      const after = await audit();
      t.assert.strictEqual(after.length, events.length + applied.applied);
      t.assert.deepStrictEqual(after.filter(event => !JSON.parse(event.changes).note?.endsWith(':rollback')), events);
      for (const row of restored.json.rows) {
        const [event] = after.filter(event => event.entity_id === row.id && JSON.parse(event.changes).note === `${SOURCE}:rollback`);
        const changes = Object.fromEntries(linkFields.map(field => [field, { from: row.before[field], to: row.after[field] }]));
        t.assert.deepStrictEqual(JSON.parse(event.changes), { ...changes, note: `${SOURCE}:rollback` });
        t.assert.deepStrictEqual(fields(await stored(row.id), linkFields), row.after);
      }
    });
  });
}

test('database guard refuses the operational target and DATABASE_URL mismatches before opening', async t => {
  for (const url of ['postgres://example.invalid/siteassistant', 'postgresql://example.invalid/%73iteassistant']) {
    t.assert.throws(() => guardDatabaseTarget(url), /operational database/);
  }
  t.assert.throws(() => guardDatabaseTarget('postgresql://example.invalid/'), /explicit database name/);
  t.assert.throws(() => guardDatabaseTarget('postgresql://example.invalid/copy?dbname=siteassistant'), /explicit database name/);
  const location = 'postgresql://example.invalid/siteassistant_test';
  t.assert.throws(() => guardDatabaseTarget(location, 'postgresql://example.invalid/other'), /match DATABASE_URL/);
  t.assert.deepStrictEqual(guardDatabaseTarget(location, location), { driver: 'pg', location, databaseName: 'siteassistant_test' });
  t.assert.deepStrictEqual(guardDatabaseTarget(TARGET), { driver: 'sqlite', location: TARGET });
  const errors = [];
  t.assert.strictEqual(await main(['--db', location, '--site', randomUUID(), '--inventory'], {
    env: { DATABASE_URL: 'postgresql://example.invalid/other' },
    open: () => t.assert.fail('The CLI must refuse the target before connecting'),
    error: line => errors.push(line),
  }), 2);
  t.assert.match(errors[0], /match DATABASE_URL/);
});
