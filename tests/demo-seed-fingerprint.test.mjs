import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { DEMO_SEED_MARKER } from '../server/demo-seed-environment.mjs';
import { demoSeedFingerprint, fingerprintFromMarker } from '../server/demo-seed-fingerprint.mjs';
import * as demo from '../server/seed-demo.mjs';
import * as northline from '../server/seed-northline.mjs';
// S5 keeps the hse domain logic in the codebase while denying it at the grant
// level; this suite lifts the exclusion for the process to keep covering that
// logic (see tests/helpers/exclusion.mjs).
import { liftExcludedCapabilities } from './helpers/exclusion.mjs';
liftExcludedCapabilities();
import { transitionPurchaseOrderItem, updatePurchaseOrderItem } from '../server/purchase-orders.mjs';
import { approveTemplate, createTemplate } from '../server/hse-templates.mjs';
import { updateHseAsset } from '../server/hse-assets.mjs';
import { provisionDemoFixture, withDemoEnvironment } from './helpers/demo-seed.mjs';
import { wbsDatabase } from './helpers/wbs.mjs';

const fingerprintOf = db => db.get('SELECT marker FROM demo_seed_environment WHERE singleton = 1')
  .then(row => fingerprintFromMarker(row.marker));

async function snapshot(db) {
  const names = (await db.all(`SELECT name FROM main.sqlite_schema
    WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`)).map(row => row.name);
  return Object.fromEntries(await Promise.all(names.map(async table => [
    table,
    (await db.all(`SELECT * FROM "${table}"`)).map(row => JSON.stringify(row)).sort(),
  ])));
}

async function seedBoth(db) {
  await provisionDemoFixture(db);
  await demo.apply(db);
  await northline.apply(db, { password: 'synthetic-test-password-not-a-secret' });
}

async function modifyOperationalRows(db) {
  const task = await db.get(`SELECT t.* FROM tasks t JOIN sites s ON s.id = t.site_id
    WHERE s.code = 'FITT-01' ORDER BY t.id LIMIT 1`);
  await db.run("UPDATE tasks SET title = 'User edited fixture title' WHERE id = ?", task.id);
  const declaration = await db.get('SELECT * FROM progress_declarations ORDER BY id LIMIT 1');
  await db.run("UPDATE progress_declarations SET note = 'User review note preserved by apply', declared_percent = 71 WHERE id = ?", declaration.id);
  const attachment = await db.get(`SELECT a.* FROM attachments a JOIN sites s ON s.id = a.site_id
    WHERE s.code = 'FITT-01' ORDER BY a.id LIMIT 1`);
  await db.run("UPDATE attachments SET filename = 'user-renamed-fixture.txt' WHERE id = ?", attachment.id);

  const site = await db.get("SELECT id FROM sites WHERE code = 'NL-IT-01'");
  await db.run('UPDATE sites SET demo_sandbox = FALSE, module_preset = NULL WHERE id = ?', site.id);
  const diary = await db.get('SELECT * FROM diary WHERE site_id = ? ORDER BY id LIMIT 1', site.id);
  const customAttachmentId = randomUUID();
  await db.run(`INSERT INTO attachments
    (id, site_id, entity_type, entity_id, filename, mime, size, content_sha256, storage_locator, uploaded_by, created_at)
    VALUES (?, ?, 'diary', ?, 'user-added.txt', 'text/plain', 10, ?, ?, ?, ?)`,
  customAttachmentId, site.id, diary.id, 'a'.repeat(64), `synthetic/user/${customAttachmentId}.txt`, declaration.declared_by, '2026-12-08T12:00:00.000Z');

  const targetTask = await db.get('SELECT id FROM tasks WHERE site_id = ? ORDER BY id LIMIT 1', site.id);
  const customDeviationId = randomUUID();
  await db.run(`INSERT INTO deviations (id, site_id, title, status, created_at)
    VALUES (?, ?, 'User-created operational deviation', 'open', '2026-12-08T12:00:00.000Z')`, customDeviationId, site.id);
  await db.run("INSERT INTO deviation_links (deviation_id, entity_type, entity_id) VALUES (?, 'task', ?)",
    customDeviationId, targetTask.id);

  const declaredIds = new Set((await db.all('SELECT site_progress_item_id FROM progress_declarations WHERE site_id = ?', site.id))
    .map(row => row.site_progress_item_id));
  const item = await db.get('SELECT id FROM site_progress_items WHERE site_id = ? ORDER BY id', site.id);
  const freeItem = (await db.all('SELECT id FROM site_progress_items WHERE site_id = ? ORDER BY id', site.id))
    .find(row => !declaredIds.has(row.id)) ?? item;
  const actor = await db.get(`SELECT user_id FROM site_members WHERE site_id = ? AND role = 'editor' ORDER BY user_id LIMIT 1`, site.id);
  const customDeclarationId = randomUUID();
  await db.run(`INSERT INTO progress_declarations
    (id, site_id, site_progress_item_id, declared_percent, declared_by, declared_at, note, state, version, created_at, updated_at)
    VALUES (?, ?, ?, 42, ?, '2026-12-08T12:00:00.000Z', 'User declaration', 'declared', 1,
      '2026-12-08T12:00:00.000Z', '2026-12-08T12:00:00.000Z')`,
  customDeclarationId, site.id, freeItem.id, actor.user_id);

  return {
    site: await db.get('SELECT * FROM sites WHERE id = ?', site.id),
    task: await db.get('SELECT * FROM tasks WHERE id = ?', task.id),
    declaration: await db.get('SELECT * FROM progress_declarations WHERE id = ?', declaration.id),
    attachment: await db.get('SELECT * FROM attachments WHERE id = ?', attachment.id),
    customAttachment: await db.get('SELECT * FROM attachments WHERE id = ?', customAttachmentId),
    customLink: await db.get('SELECT * FROM deviation_links WHERE deviation_id = ?', customDeviationId),
    customDeclaration: await db.get('SELECT * FROM progress_declarations WHERE id = ?', customDeclarationId),
  };
}

async function assertOperationalRows(db, expected) {
  assert.deepEqual(await db.get('SELECT * FROM sites WHERE id = ?', expected.site.id), expected.site);
  assert.deepEqual(await db.get('SELECT * FROM tasks WHERE id = ?', expected.task.id), expected.task);
  assert.deepEqual(await db.get('SELECT * FROM progress_declarations WHERE id = ?', expected.declaration.id), expected.declaration);
  assert.deepEqual(await db.get('SELECT * FROM attachments WHERE id = ?', expected.attachment.id), expected.attachment);
  assert.deepEqual(await db.get('SELECT * FROM attachments WHERE id = ?', expected.customAttachment.id), expected.customAttachment);
  assert.deepEqual(await db.get('SELECT * FROM deviation_links WHERE deviation_id = ?', expected.customLink.deviation_id), expected.customLink);
  assert.deepEqual(await db.get('SELECT * FROM progress_declarations WHERE id = ?', expected.customDeclaration.id), expected.customDeclaration);
}

test('fgate-v1 is stable, anchor-sensitive and covers every generation source', async t => {
  const first = await demoSeedFingerprint('2026-12-08');
  assert.match(first, /^fgate-v1:[a-f0-9]{64}$/);
  assert.equal(await demoSeedFingerprint('2026-12-08'), first);
  assert.notEqual(await demoSeedFingerprint('2026-12-09'), first);

  const directory = await mkdtemp(join(tmpdir(), 'demo-fingerprint-recipe-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const sources = ['checklists.mjs', 'correspondence.mjs', 'demo-fixture-dates.mjs', 'demo-media.mjs',
    'demo-reference-day.mjs', 'demo-seed-registry.mjs', 'deviations.mjs', 'seed-demo.mjs', 'seed-northline.mjs',
    'wbs.mjs', 'demo-seed-fingerprint.mjs'];
  await Promise.all(sources.map(name => cp(join('server', name), join(directory, name))));
  const copied = await import(pathToFileURL(join(directory, 'demo-seed-fingerprint.mjs')));
  const original = await copied.demoSeedFingerprint('2026-12-08');
  const checklistPath = join(directory, 'checklists.mjs');
  await writeFile(checklistPath, `${await readFile(checklistPath, 'utf8')}\n// recipe revision\n`);
  assert.notEqual(await copied.demoSeedFingerprint('2026-12-08'), original);
});

test('first seed records the fingerprint; legacy and incompatible apply refuse with zero writes', async t => {
  const db = await wbsDatabase(t, 'sqlite');
  await withDemoEnvironment(async () => {
    await provisionDemoFixture(db);
    assert.equal(await fingerprintOf(db), null);
    await demo.apply(db);
    const fingerprint = await fingerprintOf(db);
    assert.match(fingerprint, /^fgate-v1:[a-f0-9]{64}$/);

    await db.run('UPDATE demo_seed_environment SET marker = ? WHERE singleton = 1', DEMO_SEED_MARKER);
    const legacy = await snapshot(db);
    await assert.rejects(demo.apply(db), /legacy database without fingerprint[\s\S]*Apply refused before any database write[\s\S]*demo:rebuild/);
    assert.deepEqual(await snapshot(db), legacy, 'legacy refusal changed the database');
    await assert.rejects(northline.apply(db), /legacy database without fingerprint/);
    assert.deepEqual(await snapshot(db), legacy, 'Northline legacy refusal changed the database');

    await db.run('UPDATE demo_seed_environment SET marker = ? WHERE singleton = 1',
      `${DEMO_SEED_MARKER}:fgate-v1:${'0'.repeat(64)}`);
    const incompatible = await snapshot(db);
    await assert.rejects(demo.apply(db), /fingerprint mismatch[\s\S]*Apply refused before any database write[\s\S]*demo:rebuild/);
    assert.deepEqual(await snapshot(db), incompatible, 'incompatible refusal changed the database');
    await assert.rejects(northline.apply(db), /fingerprint mismatch/);
    assert.deepEqual(await snapshot(db), incompatible, 'Northline incompatible refusal changed the database');
  });
});

test('compatible reapply preserves fixture edits and user declarations, attachments and links', async t => {
  const db = await wbsDatabase(t, 'sqlite');
  await withDemoEnvironment(async () => {
    await seedBoth(db);
    const fingerprint = await fingerprintOf(db);
    const expected = await modifyOperationalRows(db);
    await demo.apply(db);
    await northline.apply(db);
    await assertOperationalRows(db, expected);
    assert.equal(await fingerprintOf(db), fingerprint);
  });
});

test('compatible reapply preserves a purchase line completed through the domain', async t => {
  const db = await wbsDatabase(t, 'sqlite');
  await withDemoEnvironment(async () => {
    await provisionDemoFixture(db);
    await demo.apply(db);
    const line = await db.get(`SELECT i.* FROM purchase_order_items i
      JOIN purchase_orders o ON o.id = i.purchase_order_id
      JOIN sites s ON s.id = o.site_id
      WHERE s.code = 'FITT-02' AND o.po_no = 'PO-002' AND i.line_no = 10`);
    const owner = await db.get(`SELECT u.* FROM users u
      JOIN site_members m ON m.user_id = u.id
      JOIN purchase_orders o ON o.site_id = m.site_id
      WHERE o.id = ? AND m.role = 'owner'`, line.purchase_order_id);
    const completed = await transitionPurchaseOrderItem(db, line.id, { status: 'completed' }, owner);
    assert.equal(completed.status, 'completed');

    await demo.apply(db);

    assert.deepEqual(await db.get('SELECT * FROM purchase_order_items WHERE id = ?', line.id), completed);
  });
});

test('compatible reapply preserves an inspection when the asset moves to a custom checklist', async t => {
  const db = await wbsDatabase(t, 'sqlite');
  await withDemoEnvironment(async () => {
    await provisionDemoFixture(db);
    await demo.apply(db);
    const asset = await db.get(`SELECT a.* FROM hse_assets a JOIN hse_inspections i ON i.asset_id = a.id
      JOIN sites s ON s.id = a.site_id WHERE s.code = 'FITT-01' ORDER BY i.id LIMIT 1`);
    const owner = await db.get(`SELECT u.* FROM users u JOIN site_members m ON m.user_id = u.id
      JOIN sites s ON s.id = m.site_id WHERE s.code = 'FITT-01' AND m.role = 'owner'`);
    const inspectionBefore = await db.all('SELECT * FROM hse_inspections WHERE asset_id = ? ORDER BY id', asset.id);
    const itemsBefore = await db.all(`SELECT i.* FROM hse_inspection_items i
      JOIN hse_inspections h ON h.id = i.inspection_id WHERE h.asset_id = ? ORDER BY i.id`, asset.id);
    assert.ok(inspectionBefore.length > 0);

    const template = await createTemplate(db, { siteId: asset.site_id, code: 'synthetic_custom_checklist',
      kind: asset.kind, category: 'synthetic_custom', title: 'Synthetic custom checklist',
      intervalMonths: 6, reference: 'Synthetic reference', source: 'Synthetic source',
      referenceStatus: 'VERIFICATO', frequencyVerified: true,
      items: [{ code: 'custom_check', label: 'Custom check', critical: true }] }, owner);
    await approveTemplate(db, template.id, asset.site_id, owner);
    await updateHseAsset(db, asset.id, { templateCode: 'synthetic_custom_checklist' }, owner);

    await demo.apply(db);

    assert.deepEqual(await db.all('SELECT * FROM hse_inspections WHERE asset_id = ? ORDER BY id', asset.id), inspectionBefore);
    assert.deepEqual(await db.all(`SELECT i.* FROM hse_inspection_items i
      JOIN hse_inspections h ON h.id = i.inspection_id WHERE h.asset_id = ? ORDER BY i.id`, asset.id), itemsBefore);
  });
});

test('compatible reapply resolves a packaged purchase line by id after a renumber', async t => {
  const db = await wbsDatabase(t, 'sqlite');
  await withDemoEnvironment(async () => {
    await provisionDemoFixture(db);
    await demo.apply(db);
    const line = await db.get(`SELECT i.* FROM purchase_order_items i
      JOIN purchase_orders o ON o.id = i.purchase_order_id
      JOIN sites s ON s.id = o.site_id
      WHERE s.code = 'FITT-02' AND o.po_no = 'PO-002' AND i.line_no = 10`);
    const owner = await db.get(`SELECT u.* FROM users u
      JOIN site_members m ON m.user_id = u.id
      JOIN purchase_orders o ON o.site_id = m.site_id
      WHERE o.id = ? AND m.role = 'owner'`, line.purchase_order_id);
    const renamed = await updatePurchaseOrderItem(db, line.id, { lineNo: 11 }, owner);
    assert.equal(renamed.line_no, 11);

    await demo.apply(db);

    assert.equal((await db.get('SELECT line_no FROM purchase_order_items WHERE id = ?', line.id)).line_no, 11);
  });
});

test('rebuildDemo with an explicit reference day fingerprints the resolved anchor', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'demo-fgate-anchor-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'anchor.db');
  const probe = join(directory, 'anchor-probe.mjs');
  const repoRoot = join(import.meta.dirname, '..');
  const url = name => pathToFileURL(join(repoRoot, 'server', name)).href;
  await writeFile(probe, `
    import { rebuildDemo } from ${JSON.stringify(url('demo-provisioning.mjs'))};
    import { SqliteStorage } from ${JSON.stringify(url('storage/sqlite.mjs'))};
    import { fingerprintFromMarker } from ${JSON.stringify(url('demo-seed-fingerprint.mjs'))};
    const report = await rebuildDemo({ path: process.env.PROBE_DB, referenceDay: '2026-12-08' });
    const db = new SqliteStorage(process.env.PROBE_DB, { readOnly: true });
    const row = await db.get('SELECT marker FROM demo_seed_environment WHERE singleton = 1');
    await db.close();
    console.log(JSON.stringify({ ok: report.ok, fingerprint: fingerprintFromMarker(row.marker) }));
  `);
  const env = { ...process.env, APP_ENV: 'demo', DB_DRIVER: 'sqlite', DATA_DIR: '' };
  delete env.DEMO_REFERENCE_DAY;
  const rebuilt = spawnSync(process.execPath, [probe], { env: { ...env, PROBE_DB: dbPath }, encoding: 'utf8' });
  assert.equal(rebuilt.status, 0, rebuilt.stderr);
  const out = JSON.parse(rebuilt.stdout.trim().split('\n').pop());
  assert.equal(out.ok, true);
  assert.equal(out.fingerprint, await demoSeedFingerprint('2026-12-08'));

  const applied = spawnSync(process.execPath, [join(repoRoot, 'server', 'seed-demo.mjs'), '--apply'], {
    env: { ...env, DEMO_REFERENCE_DAY: '2026-12-08', DATA_DIR: dbPath }, encoding: 'utf8', cwd: repoRoot,
  });
  assert.equal(applied.status, 0, applied.stderr);
});

test('an unregistered diary slot and its media stay untouched without parking or remapping', async t => {
  const db = await wbsDatabase(t, 'sqlite');
  await withDemoEnvironment(async () => {
    await provisionDemoFixture(db);
    await demo.apply(db);
    const planned = await db.get(`SELECT d.* FROM diary d JOIN sites s ON s.id = d.site_id
      WHERE s.code = 'FITT-01' AND EXISTS (SELECT 1 FROM attachments a
        WHERE a.entity_type = 'diary' AND a.entity_id = d.id) ORDER BY d.id LIMIT 1`);
    const fixtureAttachment = await db.get("SELECT * FROM attachments WHERE entity_type = 'diary' AND entity_id = ?", planned.id);
    await db.run('DELETE FROM attachments WHERE id = ?', fixtureAttachment.id);
    await db.run("DELETE FROM demo_seed_records WHERE table_name = 'attachments' AND record_id = ?", fixtureAttachment.id);
    await db.run('DELETE FROM diary WHERE id = ?', planned.id);
    await db.run("DELETE FROM demo_seed_records WHERE table_name = 'diary' AND record_id = ?", planned.id);
    const occupantId = randomUUID();
    await db.run(`INSERT INTO diary (id, site_id, operational_date, shift, plan, actual, created_at)
      VALUES (?, ?, ?, 'day', 'User-owned slot', 'User operational notes', '2026-12-08T12:00:00.000Z')`,
    occupantId, planned.site_id, planned.operational_date);
    const occupant = await db.get('SELECT * FROM diary WHERE id = ?', occupantId);

    await demo.apply(db);
    assert.deepEqual(await db.get('SELECT * FROM diary WHERE id = ?', occupantId), occupant);
    assert.equal(await db.get('SELECT id FROM diary WHERE id = ?', planned.id), undefined,
      'the occupied slot must not be replaced by a fixture identity');
    assert.equal(await db.get('SELECT * FROM attachments WHERE id = ?', fixtureAttachment.id), undefined,
      'fixture media must not move onto the user occupant');
    assert.equal(await db.get('SELECT id FROM attachments WHERE entity_id = ?', occupantId), undefined);
  });
});

test('explicit reset restores fixture user edits while preserving non-fixture rows and the other ledger', async t => {
  const db = await wbsDatabase(t, 'sqlite');
  await withDemoEnvironment(async () => {
    await seedBoth(db);
    const siteId = randomUUID();
    await db.run(`INSERT INTO sites (id, code, name, created_at, demo_sandbox)
      VALUES (?, 'USER-ONLY', 'User-created survivor', '2026-12-08T12:00:00.000Z', FALSE)`, siteId);
    const fittSite = await db.get("SELECT * FROM sites WHERE code = 'FITT-01'");
    const fittDiary = await db.get('SELECT * FROM diary WHERE site_id = ? ORDER BY id LIMIT 1', fittSite.id);
    await db.run("UPDATE sites SET name = 'User edited shell', start_date = '2020-01-01' WHERE id = ?", fittSite.id);
    await db.run("UPDATE diary SET plan = 'User edited fixture plan' WHERE id = ?", fittDiary.id);
    await demo.resetAndApply(db);
    assert.deepEqual({ ...await db.get('SELECT name, start_date FROM sites WHERE id = ?', fittSite.id) },
      { name: fittSite.name, start_date: fittSite.start_date }, 'FITT shell metadata was not restored');
    assert.equal((await db.get('SELECT plan FROM diary WHERE id = ?', fittDiary.id)).plan, fittDiary.plan,
      'FITT fixture edit must be discarded only by explicit reset');

    const declaration = await db.get('SELECT * FROM progress_declarations ORDER BY id LIMIT 1');
    const original = await db.get('SELECT declared_percent, note FROM progress_declarations WHERE id = ?', declaration.id);
    await db.run("UPDATE progress_declarations SET declared_percent = 17, note = 'Reset must restore this fixture' WHERE id = ?", declaration.id);
    const fittLedger = (await db.all(`SELECT fixture.table_name, fixture.record_id FROM demo_seed_records AS fixture
      WHERE fixture.table_name NOT LIKE 'northline:%' AND NOT EXISTS (
        SELECT 1 FROM demo_seed_records AS owner
        WHERE owner.table_name = 'northline:' || fixture.table_name AND owner.record_id = fixture.record_id
      ) ORDER BY fixture.table_name, fixture.record_id`)).map(row => JSON.stringify(row));

    // This two-step Northline reset/apply is explicit recovery, not an implicit
    // apply upgrade. It deliberately discards edits made to fixture rows.
    await northline.reset(db);
    await northline.apply(db);
    assert.deepEqual(await db.get('SELECT declared_percent, note FROM progress_declarations WHERE id = ?', declaration.id), original,
      'reset/rebuild must return fixture rows to their seeded state');
    assert.equal((await db.get('SELECT id, code FROM sites WHERE id = ?', siteId)).code, 'USER-ONLY');
    assert.deepEqual((await db.all(`SELECT fixture.table_name, fixture.record_id FROM demo_seed_records AS fixture
      WHERE fixture.table_name NOT LIKE 'northline:%' AND NOT EXISTS (
        SELECT 1 FROM demo_seed_records AS owner
        WHERE owner.table_name = 'northline:' || fixture.table_name AND owner.record_id = fixture.record_id
      ) ORDER BY fixture.table_name, fixture.record_id`)).map(row => JSON.stringify(row)), fittLedger,
    'the non-prefixed fixture ledger changed during Northline reset/rebuild');
  });
});
