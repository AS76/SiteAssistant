import assert from 'node:assert/strict';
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
    task: await db.get('SELECT * FROM tasks WHERE id = ?', task.id),
    declaration: await db.get('SELECT * FROM progress_declarations WHERE id = ?', declaration.id),
    attachment: await db.get('SELECT * FROM attachments WHERE id = ?', attachment.id),
    customAttachment: await db.get('SELECT * FROM attachments WHERE id = ?', customAttachmentId),
    customLink: await db.get('SELECT * FROM deviation_links WHERE deviation_id = ?', customDeviationId),
    customDeclaration: await db.get('SELECT * FROM progress_declarations WHERE id = ?', customDeclarationId),
  };
}

async function assertOperationalRows(db, expected) {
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
  const sources = ['checklists.mjs', 'demo-fixture-dates.mjs', 'demo-media.mjs', 'demo-reference-day.mjs',
    'seed-demo.mjs', 'seed-northline.mjs', 'demo-seed-fingerprint.mjs'];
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

test('explicit reset restores fixture user edits while preserving non-fixture rows and the other ledger', async t => {
  const db = await wbsDatabase(t, 'sqlite');
  await withDemoEnvironment(async () => {
    await seedBoth(db);
    const siteId = randomUUID();
    await db.run(`INSERT INTO sites (id, code, name, created_at, demo_sandbox)
      VALUES (?, 'USER-ONLY', 'User-created survivor', '2026-12-08T12:00:00.000Z', FALSE)`, siteId);
    const declaration = await db.get('SELECT * FROM progress_declarations ORDER BY id LIMIT 1');
    const original = await db.get('SELECT declared_percent, note FROM progress_declarations WHERE id = ?', declaration.id);
    await db.run("UPDATE progress_declarations SET declared_percent = 17, note = 'Reset must restore this fixture' WHERE id = ?", declaration.id);
    const fittLedger = (await db.all(`SELECT table_name, record_id FROM demo_seed_records
      WHERE table_name NOT LIKE 'northline:%' ORDER BY table_name, record_id`)).map(row => JSON.stringify(row));

    // This two-step Northline reset/apply is explicit recovery, not an implicit
    // apply upgrade. It deliberately discards edits made to fixture rows.
    await northline.reset(db);
    await northline.apply(db);
    assert.deepEqual(await db.get('SELECT declared_percent, note FROM progress_declarations WHERE id = ?', declaration.id), original,
      'reset/rebuild must return fixture rows to their seeded state');
    assert.equal((await db.get('SELECT id, code FROM sites WHERE id = ?', siteId)).code, 'USER-ONLY');
    assert.deepEqual((await db.all(`SELECT table_name, record_id FROM demo_seed_records
      WHERE table_name NOT LIKE 'northline:%' ORDER BY table_name, record_id`)).map(row => JSON.stringify(row)), fittLedger,
    'the unrelated FITT ledger was changed by Northline reset/rebuild');
  });
});
