import { provisionDemoFixture, withDemoEnvironment } from './helpers/demo-seed.mjs';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { handoverContentHash, supersedeRevision } from '../server/handover-dossiers.mjs';
import { publishWeek } from '../server/weekly-commitments.mjs';
import { exportZipChunks, prepareHandoverExport } from '../server/handover-export.mjs';
import { MemoryObjectStorage } from './helpers/object-storage.mjs';
import { readZipStore } from './helpers/zip.mjs';
import { wbsDatabase } from './helpers/wbs.mjs';

// The northline reset selects a row by its site and by the key the seed wrote.
// A row a person created in the demo is in neither set, so the delete does not
// select it — and that is exactly why it used to be lost: the fixture row it
// names was still deleted, either taking the person's row down a declared
// cascade or aborting the whole transaction on a foreign-key violation. These
// tests insert a row that points at a seeded row and move the reference day. The
// rebuild helper performs the explicit reset required by the fingerprint gate,
// so reset has to remove and rebuild the dataset around those user rows.

const IT = 'NL-IT-01';
const ANCHOR = '2026-11-19';
const MOVED = '2026-12-08';

let imports = 0;

// The dataset is built at module load, so a rebuild under another day is a
// second instance of the module. The env var is only read there; the database
// stays the same.
async function northlineAt(day) {
  const previous = process.env.DEMO_REFERENCE_DAY;
  if (day === undefined) delete process.env.DEMO_REFERENCE_DAY;
  else process.env.DEMO_REFERENCE_DAY = day;
  try {
    imports += 1;
    return await import(`../server/seed-northline.mjs?retention=${imports}`);
  } finally {
    if (previous === undefined) delete process.env.DEMO_REFERENCE_DAY;
    else process.env.DEMO_REFERENCE_DAY = previous;
  }
}

async function seeded(t, driver = 'sqlite') {
  const db = await wbsDatabase(t, driver);
  await provisionDemoFixture(db);
  const password = randomBytes(24).toString('base64url');
  const seed = await northlineAt(ANCHOR);
  await withDemoEnvironment(() => seed.apply(db, { password }));
  const site = (await db.get('SELECT id FROM sites WHERE code = ?', IT)).id;
  const user = (await db.get('SELECT id FROM users ORDER BY id LIMIT 1')).id;
  return { db, password, seed, site, user };
}

async function rebuild(db, password, day) {
  const module = await northlineAt(day);
  return withDemoEnvironment(async () => {
    await module.resetForRebuild(db);
    const result = await module.apply(db, { password });
    for (const planned of module.buildDataset().get('sites')) {
      const stored = await db.get('SELECT start_date, end_date FROM sites WHERE id = ?', planned.id);
      assert.deepEqual({ ...stored }, { start_date: planned.start_date, end_date: planned.end_date },
        'explicit rebuild must restore the current fixture window');
    }
    return result;
  });
}

const exists = async (db, table, id) => Boolean(await db.get(`SELECT 1 AS one FROM ${table} WHERE id = ?`, id));

test('a revision a person wrote on a seeded document survives the rebuild with its document', async t => {
  const { db, password, site, user } = await seeded(t);
  const document = await db.get(`SELECT id, site_id FROM documents
    WHERE site_id = ? ORDER BY id LIMIT 1`, site);
  const { seq } = await db.get('SELECT MAX(seq) AS seq FROM document_revisions WHERE document_id = ?', document.id);
  await db.run(`INSERT INTO document_revisions (id, document_id, site_id, seq, title, created_at, created_by)
    VALUES ('user-revision', ?, ?, ?, 'Revisione del valutatore', '2026-11-26T09:00:00.000Z', ?)`,
  document.id, document.site_id, seq + 1, user);

  await rebuild(db, password, MOVED);

  assert.ok(await exists(db, 'documents', document.id), 'the document the revision belongs to was deleted');
  assert.ok(await exists(db, 'document_revisions', 'user-revision'), 'the revision a person wrote was deleted');
  assert.equal((await db.get('SELECT title FROM document_revisions WHERE id = ?', 'user-revision')).title,
    'Revisione del valutatore');
});

test('an event a person recorded on a seeded task survives the rebuild', async t => {
  const { db, password, site } = await seeded(t);
  const task = await db.get('SELECT id FROM tasks WHERE site_id = ? ORDER BY id LIMIT 1', site);
  await db.run(`INSERT INTO task_events (task_id, at, actor, from_status, to_status, note)
    VALUES (?, '2026-11-27T09:30:00.000Z', 'Valutatore', 'in_progress', 'in_progress', 'Nota del valutatore')`,
  task.id);

  await rebuild(db, password, MOVED);

  const event = await db.get(`SELECT note FROM task_events
    WHERE task_id = ? AND note = 'Nota del valutatore'`, task.id);
  assert.ok(event, 'the event a person recorded on the task was deleted');
});

test('an NCR a person filed against a seeded place survives with the place it names', async t => {
  const { db, password, site, user } = await seeded(t);
  const place = await db.get('SELECT id, site_id FROM places WHERE site_id = ? ORDER BY id LIMIT 1', site);
  const { number } = await db.get('SELECT MAX(number) AS number FROM quality_ncrs WHERE site_id = ?', site);
  await db.run(`INSERT INTO quality_ncrs (id, site_id, number, display_number, title, description,
      severity, source, status, place_id, responsible_company_name, created_at, created_by, updated_at)
    VALUES ('user-ncr', ?, ?, 'NCR-VAL-1', 'Rilievo del valutatore', 'Descrizione', 'high', 'internal',
      'draft', ?, 'Impresa di prova', '2026-11-26T10:00:00.000Z', ?, '2026-11-26T10:00:00.000Z')`,
  site, number + 1, place.id, user);

  await rebuild(db, password, MOVED);

  assert.ok(await exists(db, 'quality_ncrs', 'user-ncr'), 'the NCR a person filed was deleted');
  assert.ok(await exists(db, 'places', place.id), 'the place the NCR names was deleted');
});

test('the NCR counter keeps the number a user NCR already took', async t => {
  const { db, password, site, user } = await seeded(t);
  const { number } = await db.get('SELECT MAX(number) AS number FROM quality_ncrs WHERE site_id = ?', site);
  await db.run(`INSERT INTO quality_ncrs (id, site_id, number, display_number, title, description,
      severity, source, status, responsible_company_name, created_at, created_by, updated_at)
    VALUES ('user-ncr', ?, ?, 'NCR-VAL-2', 'Rilievo del valutatore', 'Descrizione', 'high', 'internal',
      'draft', 'Impresa di prova', '2026-11-26T10:00:00.000Z', ?, '2026-11-26T10:00:00.000Z')`,
  site, number + 1, user);
  await db.run('UPDATE quality_ncr_counters SET last_number = ? WHERE site_id = ?', number + 1, site);

  await rebuild(db, password, MOVED);

  const counter = await db.get('SELECT last_number FROM quality_ncr_counters WHERE site_id = ?', site);
  assert.equal(counter?.last_number, number + 1, 'the counter was reset under a number already issued');
  assert.ok(await exists(db, 'quality_ncrs', 'user-ncr'));
});

test('a row a person wrote on a table without site_id survives with the parents it names', async t => {
  const { db, password, site } = await seeded(t);
  const pair = await db.get(`SELECT p.id AS package_id, i.id AS item_id
    FROM packages p
    JOIN purchase_order_items i ON i.purchase_order_id = p.purchase_order_id
    WHERE p.site_id = ?
      AND NOT EXISTS (SELECT 1 FROM package_items existing
        WHERE existing.package_id = p.id AND existing.purchase_order_item_id = i.id)
    ORDER BY p.id, i.id LIMIT 1`, site);
  assert.ok(pair, 'no free package/order-item pair in the fixture');
  await db.run(`INSERT INTO package_items (id, package_id, purchase_order_item_id, quantity_packed, description, created_at)
    VALUES ('user-package-item', ?, ?, 1, 'Collo aggiunto dal valutatore', '2026-11-27T11:00:00.000Z')`,
  pair.package_id, pair.item_id);

  await rebuild(db, password, MOVED);

  assert.ok(await exists(db, 'package_items', 'user-package-item'), 'the row a person wrote was deleted');
  assert.ok(await exists(db, 'packages', pair.package_id), 'the package it names was deleted');
  assert.ok(await exists(db, 'purchase_order_items', pair.item_id), 'the order line it names was deleted');
});

// A user successor names the seeded revision through supersedes_id, so the
// retention walk keeps that revision. Its references are part of the retained
// revision: they must survive too, or the content hash no longer verifies and
// the exported dossier loses its scope and files.
test('a superseding revision keeps the seeded revision references, hash and export after rebuild', async t => {
  const { db, password, seed, site } = await seeded(t);
  const siteRow = await db.get('SELECT * FROM sites WHERE id = ?', site);
  const owner = await db.get('SELECT * FROM users WHERE email = ?',
    `owner.${siteRow.jurisdiction.toLowerCase()}@northline.invalid`);
  const dossier = await db.get('SELECT * FROM handover_dossiers WHERE site_id = ?', site);
  const revision = await db.get('SELECT * FROM handover_dossier_revisions WHERE id = ?',
    dossier.current_revision_id);
  const seededRefs = await db.all(`SELECT id FROM handover_revision_refs
    WHERE revision_id = ? ORDER BY position, id`, revision.id);
  assert.equal(seededRefs.length, 4);

  const successor = await supersedeRevision(db, revision.id, owner, {},
    { siteId: site, dossierId: dossier.id });
  assert.equal(successor.supersedes_id, revision.id);

  await rebuild(db, password, MOVED);

  assert.ok(await exists(db, 'handover_dossier_revisions', revision.id),
    'the seeded revision named by the user successor was deleted');
  assert.ok(await exists(db, 'handover_dossier_revisions', successor.id),
    'the user successor revision was deleted');
  const refs = await db.all(`SELECT * FROM handover_revision_refs
    WHERE revision_id = ? ORDER BY position, id`, revision.id);
  assert.deepEqual(refs.map(ref => ref.id), seededRefs.map(ref => ref.id),
    'the surviving seeded revision lost its references');
  const surviving = await db.get('SELECT * FROM handover_dossier_revisions WHERE id = ?', revision.id);
  assert.equal(surviving.content_hash, handoverContentHash(surviving, refs),
    'the surviving seeded revision content hash no longer verifies');

  const storage = new MemoryObjectStorage();
  const referenceIds = refs.filter(ref => ['document', 'evidence'].includes(ref.ref_kind))
    .map(ref => ref.ref_id);
  const persisted = new Map((await db.all(
    `SELECT storage_locator, content_sha256 FROM attachments WHERE site_id = ?
      AND id IN (${referenceIds.map(() => '?').join(', ')})`, site, ...referenceIds))
    .map(row => [row.storage_locator, row.content_sha256]));
  await seed.materialiseAttachmentObjects({
    storage, objects: seed.declaredAttachmentObjects(), persistedSha256: persisted,
  });
  const prepared = await prepareHandoverExport(db, {
    siteId: site, dossierId: dossier.id, revisionId: revision.id,
    lang: siteRow.jurisdiction === 'IT' ? 'it' : 'en',
  }, owner, storage);
  const chunks = [];
  for await (const chunk of exportZipChunks(prepared)) chunks.push(chunk);
  const zip = readZipStore(Buffer.concat(chunks));
  const manifest = JSON.parse(zip.entries.find(entry => entry.name === 'manifest.json').data.toString('utf8'));
  const dossierJson = JSON.parse(zip.entries.find(entry => entry.name === 'dossier.json').data.toString('utf8'));
  assert.equal(manifest.revision_id, revision.id);
  assert.equal(manifest.revision_content_hash, surviving.content_hash);
  assert.equal(manifest.hash_valid, true);
  assert.equal(dossierJson.revision.hash_valid, true);
  assert.equal(dossierJson.refs.length, 4);
});

// A user publication of the reference week freezes one of the seeded
// commitments, so the retention walk keeps the commitment head. Its event
// trail belongs to that surviving head: deleting it would let the moved-day
// apply reinsert the same event ids with new dates around an unchanged
// commitment, corrupting the history the frozen snapshot points at.
test('a surviving seeded commitment keeps its original events and dates after rebuild', async t => {
  const { db, password, site } = await seeded(t);
  const siteRow = await db.get('SELECT * FROM sites WHERE id = ?', site);
  const owner = await db.get('SELECT * FROM users WHERE email = ?',
    `owner.${siteRow.jurisdiction.toLowerCase()}@northline.invalid`);
  const published = await publishWeek(db, siteRow.id, '2026-11-16', {}, owner);
  const frozen = await db.all(`SELECT commitment_id FROM weekly_commitment_snapshot_items
    WHERE snapshot_id = ? ORDER BY commitment_id`, published.id);
  assert.ok(frozen.length > 0, 'the user publication has no frozen cohort');
  const ids = frozen.map(row => row.commitment_id);
  const placeholders = ids.map(() => '?').join(', ');
  const commitmentsBefore = await db.all(`SELECT * FROM weekly_commitments
    WHERE id IN (${placeholders}) ORDER BY id`, ...ids);
  const eventsBefore = await db.all(`SELECT * FROM weekly_commitment_events
    WHERE commitment_id IN (${placeholders}) ORDER BY id`, ...ids);
  assert.ok(eventsBefore.length > 0, 'the frozen commitment has no events');

  await rebuild(db, password, MOVED);

  const commitmentsAfter = await db.all(`SELECT * FROM weekly_commitments
    WHERE id IN (${placeholders}) ORDER BY id`, ...ids);
  const eventsAfter = await db.all(`SELECT * FROM weekly_commitment_events
    WHERE commitment_id IN (${placeholders}) ORDER BY id`, ...ids);
  assert.deepEqual(commitmentsAfter, commitmentsBefore,
    'the retained commitment was re-dated by the rebuild');
  assert.deepEqual(eventsAfter, eventsBefore,
    'the surviving commitment events were deleted or re-dated by the rebuild');
});

// A table row per table, with the identity columns of the ledger and of the
// auto-numbered events removed: those move when a rebuild re-inserts a row and
// say nothing about the fixture.
async function snapshot(db) {
  const tables = await db.all(`SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`);
  const names = tables.map(row => row.name);
  const result = {};
  for (const table of names) {
    if (table === 'demo_seed_environment') continue;
    let rows = await db.all(`SELECT * FROM ${table}`);
    if (table === 'task_events') {
      result[table] = rows.map(({ id, ...rest }) => JSON.stringify(rest)).sort();
      continue;
    }
    // A task event's id is allocated by the database, so the ledger records it
    // and a rebuild hands the re-inserted row a new one. The id says nothing
    // about the fixture: drop both rows that carry it.
    if (table === 'demo_seed_records') {
      rows = rows.filter(row => !row.table_name.endsWith('task_events'));
    }
    result[table] = rows.map(row => JSON.stringify(row)).sort();
  }
  return result;
}

test('two anchor moves leave a clean dataset plus the work a person did, unchanged', async t => {
  const { db, password, site, user } = await seeded(t);
  const clean = await snapshot(db);

  const document = await db.get('SELECT id, site_id FROM documents WHERE site_id = ? ORDER BY id LIMIT 1', site);
  const { seq } = await db.get('SELECT MAX(seq) AS seq FROM document_revisions WHERE document_id = ?', document.id);
  const task = await db.get('SELECT id FROM tasks WHERE site_id = ? ORDER BY id LIMIT 1', site);
  const place = await db.get('SELECT id FROM places WHERE site_id = ? ORDER BY id LIMIT 1', site);
  const pair = await db.get(`SELECT p.id AS package_id, i.id AS item_id
    FROM packages p JOIN purchase_order_items i ON i.purchase_order_id = p.purchase_order_id
    WHERE p.site_id = ? AND NOT EXISTS (SELECT 1 FROM package_items existing
      WHERE existing.package_id = p.id AND existing.purchase_order_item_id = i.id)
    ORDER BY p.id, i.id LIMIT 1`, site);
  const { number } = await db.get('SELECT MAX(number) AS number FROM quality_ncrs WHERE site_id = ?', site);

  await db.run(`INSERT INTO document_revisions (id, document_id, site_id, seq, title, created_at, created_by)
    VALUES ('user-revision', ?, ?, ?, 'Revisione del valutatore', '2026-11-26T09:00:00.000Z', ?)`,
  document.id, document.site_id, seq + 1, user);
  await db.run(`INSERT INTO task_events (task_id, at, actor, from_status, to_status, note)
    VALUES (?, '2026-11-27T09:30:00.000Z', 'Valutatore', 'in_progress', 'in_progress', 'Nota del valutatore')`,
  task.id);
  await db.run(`INSERT INTO quality_ncrs (id, site_id, number, display_number, title, description,
      severity, source, status, place_id, responsible_company_name, created_at, created_by, updated_at)
    VALUES ('user-ncr', ?, ?, 'NCR-VAL-3', 'Rilievo del valutatore', 'Descrizione', 'high', 'internal',
      'draft', ?, 'Impresa di prova', '2026-11-26T10:00:00.000Z', ?, '2026-11-26T10:00:00.000Z')`,
  site, number + 1, place.id, user);
  await db.run('UPDATE quality_ncr_counters SET last_number = ? WHERE site_id = ?', number + 1, site);
  await db.run(`INSERT INTO package_items (id, package_id, purchase_order_item_id, quantity_packed, description, created_at)
    VALUES ('user-package-item', ?, ?, 1, 'Collo aggiunto dal valutatore', '2026-11-27T11:00:00.000Z')`,
  pair.package_id, pair.item_id);

  await rebuild(db, password, MOVED);
  await rebuild(db, password, ANCHOR);

  const trip = await snapshot(db);
  const userRows = new Set(['user-revision', 'user-ncr', 'user-package-item']);
  const kept = ['Nota del valutatore'];
  for (const [table, rows] of Object.entries(trip)) {
    const before = new Set(clean[table] ?? []);
    const extra = rows.filter(row => !before.has(row));
    for (const row of extra) {
      const parsed = JSON.parse(row);
      if (table === 'quality_ncr_counters') {
        // The counter is state, not a fixture copy: the person's NCR took a
        // number from it and that is exactly the work that has to remain.
        assert.equal(parsed.site_id, site);
        assert.equal(parsed.last_number, number + 1);
        continue;
      }
      assert.ok(userRows.has(parsed.id) || kept.includes(parsed.note), `${table}: unexpected row after two moves: ${row}`);
    }
  }
  for (const [table, rows] of Object.entries(clean)) {
    const after = new Set(trip[table] ?? []);
    for (const row of rows) {
      if (after.has(row)) continue;
      const parsed = JSON.parse(row);
      // The counter is state: the person's NCR consumed a number, and that is
      // precisely the user work that has to stay.
      assert.equal(table, 'quality_ncr_counters', `the move did not restore ${table}: ${row}`);
      assert.equal(parsed.site_id, site);
    }
  }
});

test('with fixtures only the rebuild still restores the same rows, counts and dates', async t => {
  const { db, password, seed } = await seeded(t);
  const anchor = await snapshot(db);
  assert.deepEqual(seed.plan().counts,
    Object.fromEntries(Object.keys(seed.plan().counts).map(table => [table, anchor[table].length])));

  await rebuild(db, password, MOVED);
  await rebuild(db, password, ANCHOR);

  assert.deepEqual(await snapshot(db), anchor);
});

// Ledger entries written before the timestamp normalisation store a composite
// key with a `Date.toString()` value. The scope already translates them back
// (`recordIdValues`), but a membership check that compares the raw entry with
// the ISO key a row produces now sees the seed's own row as unregistered: it
// keeps the open asset position, and the insert for the new day then collides on
// the `asset_positions_open` index. The rewrite below is the legacy shape.
test('a readable timestamp in a ledger key does not keep the open positions alive', async t => {
  const { db, password, site } = await seeded(t);
  const iso = /^\d{4}-\d{2}-\d{2}T/;
  const entries = await db.all(`SELECT record_id FROM demo_seed_records
    WHERE table_name IN ('asset_positions', 'northline:asset_positions')`);
  for (const { record_id: recordId } of entries) {
    const values = JSON.parse(recordId);
    const legacy = JSON.stringify(values.map(value => iso.test(value) ? new Date(value).toString() : value));
    if (legacy !== recordId) {
      await db.run('UPDATE demo_seed_records SET record_id = ? WHERE record_id = ?', legacy, recordId);
    }
  }
  assert.ok(entries.some(({ record_id: recordId }) => JSON.parse(recordId).some(value => iso.test(value))),
    'no composite ledger key carried a timestamp to rewrite');
  assert.ok(await db.get(`SELECT 1 AS one FROM demo_seed_records
    WHERE table_name = 'northline:asset_positions' AND record_id LIKE '% GMT%' LIMIT 1`),
  'the ledger did not keep the legacy readable shape');

  await rebuild(db, password, MOVED);

  const positions = await db.all('SELECT asset_id, valid_from, valid_to FROM asset_positions ORDER BY asset_id, valid_from');
  assert.equal(positions.length, 40, 'the rebuild left the previous day positions behind');
  const open = positions.filter(position => position.valid_to === null);
  assert.equal(new Set(open.map(position => position.asset_id)).size, open.length, 'an asset has two open positions');
  // A clean apply on the same day is the reference: the legacy ledger entry must
  // not change the outcome of the rebuild by a single row.
  const clean = await seeded(t);
  await rebuild(clean.db, clean.password, MOVED);
  const expected = await clean.db.all('SELECT asset_id, valid_from, valid_to FROM asset_positions ORDER BY asset_id, valid_from');
  assert.equal(clean.site, site);
  assert.deepEqual(positions, expected);
});

// The reference graph is read with the other driver's catalogue (`pg_constraint`
// instead of `pragma_foreign_key_list`) and the join is quoted the same way the
// seed-demo reset quotes it, so the five cases are exercised once on PostgreSQL
// too. One database carries all of them; each case has its own row.
test('the same five rows survive the rebuild on PostgreSQL', async t => {
  const { db, password, site, user } = await seeded(t, 'pg');
  // PostgreSQL's keys are uuids; the sqlite cases above can use readable ones.
  const revisionId = randomUUID();
  const ncrId = randomUUID();
  const itemId = randomUUID();
  const document = await db.get('SELECT id, site_id FROM documents WHERE site_id = ? ORDER BY id LIMIT 1', site);
  const { seq } = await db.get('SELECT MAX(seq) AS seq FROM document_revisions WHERE document_id = ?', document.id);
  const task = await db.get('SELECT id FROM tasks WHERE site_id = ? ORDER BY id LIMIT 1', site);
  const place = await db.get('SELECT id FROM places WHERE site_id = ? ORDER BY id LIMIT 1', site);
  const pair = await db.get(`SELECT p.id AS package_id, i.id AS item_id
    FROM packages p JOIN purchase_order_items i ON i.purchase_order_id = p.purchase_order_id
    WHERE p.site_id = ? AND NOT EXISTS (SELECT 1 FROM package_items existing
      WHERE existing.package_id = p.id AND existing.purchase_order_item_id = i.id)
    ORDER BY p.id, i.id LIMIT 1`, site);
  const { number } = await db.get('SELECT MAX(number) AS number FROM quality_ncrs WHERE site_id = ?', site);

  await db.run(`INSERT INTO document_revisions (id, document_id, site_id, seq, title, created_at, created_by)
    VALUES (?, ?, ?, ?, 'Revisione del valutatore', '2026-11-26T09:00:00.000Z', ?)`,
  revisionId, document.id, document.site_id, seq + 1, user);
  await db.run(`INSERT INTO task_events (task_id, at, actor, from_status, to_status, note)
    VALUES (?, '2026-11-27T09:30:00.000Z', 'Valutatore', 'in_progress', 'in_progress', 'Nota del valutatore')`,
  task.id);
  await db.run(`INSERT INTO quality_ncrs (id, site_id, number, display_number, title, description,
      severity, source, status, place_id, responsible_company_name, created_at, created_by, updated_at)
    VALUES (?, ?, ?, 'NCR-VAL-4', 'Rilievo del valutatore', 'Descrizione', 'high', 'internal',
      'draft', ?, 'Impresa di prova', '2026-11-26T10:00:00.000Z', ?, '2026-11-26T10:00:00.000Z')`,
  ncrId, site, number + 1, place.id, user);
  await db.run('UPDATE quality_ncr_counters SET last_number = ? WHERE site_id = ?', number + 1, site);
  await db.run(`INSERT INTO package_items (id, package_id, purchase_order_item_id, quantity_packed, description, created_at)
    VALUES (?, ?, ?, 1, 'Collo aggiunto dal valutatore', '2026-11-27T11:00:00.000Z')`,
  itemId, pair.package_id, pair.item_id);

  await rebuild(db, password, MOVED);

  for (const [table, id] of [['document_revisions', revisionId], ['quality_ncrs', ncrId],
    ['package_items', itemId]]) {
    assert.ok(await exists(db, table, id), `${table}: the row a person wrote was deleted`);
  }
  assert.ok(await db.get(`SELECT 1 AS one FROM task_events WHERE task_id = ? AND note = 'Nota del valutatore'`, task.id));
  assert.equal((await db.get('SELECT last_number FROM quality_ncr_counters WHERE site_id = ?', site)).last_number,
    number + 1);
});
