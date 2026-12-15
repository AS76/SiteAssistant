// The FITT media attachment contract: one row per media entry, one declared object
// per row, deterministic bytes and a locator the upload can reproduce.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
  assertAttachmentContract,
  declaredAttachmentLocators,
  fittMediaAttachment,
  materialiseAttachmentObjects,
  mediaBody,
  mediaFilename,
} from '../server/demo-media.mjs';
import { apply, mediaPlan } from '../server/seed-demo.mjs';
import { uploadDemoAttachments } from '../server/demo-provisioning.mjs';
import { provisionDemoFixture, withDemoEnvironment } from './helpers/demo-seed.mjs';
import { wbsDatabase } from './helpers/wbs.mjs';

const FITT_STORAGE_PREFIX = 'synthetic/fitt/';
const build = entry => fittMediaAttachment(entry, {
  siteId: 'synthetic-site', uploadedBy: 'synthetic-owner', createdAt: '2026-11-01T08:00:00.000Z',
});
const ATTACHMENTS = mediaPlan().map(build);
const ROWS = ATTACHMENTS.map(attachment => attachment.row);
const OBJECTS = ATTACHMENTS.map(attachment => attachment.object);
const PERSISTED = new Map(ROWS.map(row => [row.storage_locator, row.content_sha256]));

const textStream = text => (async function* stream() { yield Buffer.from(text, 'utf8'); })();

async function seededFitt(t) {
  const db = await wbsDatabase(t, 'sqlite');
  await provisionDemoFixture(db);
  await withDemoEnvironment(() => apply(db));
  return db;
}

test('every FITT media entry has exactly one attachment row and one declared object', () => {
  const entries = mediaPlan();
  const declared = declaredAttachmentLocators();
  assert.equal(ROWS.length, entries.length, 'one row per media entry');
  assert.equal(OBJECTS.length, entries.length, 'one declared object per media entry');
  assert.equal(declared.length, entries.length, 'one declared locator per media entry');
  assert.deepEqual(declared, OBJECTS.map(object => object.storageLocator));
  assert.equal(new Set(declared).size, declared.length, 'declared locators are unique');
  assert.equal(new Set(ROWS.map(row => row.id)).size, ROWS.length, 'attachment row ids are unique');
  // The plan count and the plan itself must answer the same question.
  assert.equal(entries.length, new Set(entries.map(entry => `${entry.site}/${entry.kind}/${entry.index}`)).size);
});

test('the row body, size, hash and locator follow the declared identity', () => {
  for (const [index, entry] of mediaPlan().entries()) {
    const row = ROWS[index];
    const object = OBJECTS[index];
    const filename = mediaFilename(entry);
    const body = mediaBody(entry);
    assert.equal(row.filename, filename);
    assert.equal(row.storage_locator, `${FITT_STORAGE_PREFIX}${entry.site}/${entry.kind}/${filename}`);
    assert.ok(row.storage_locator.startsWith(`${FITT_STORAGE_PREFIX}${entry.site}/${entry.kind}/`));
    assert.equal(row.entity_type, entry.entity_type);
    assert.equal(row.entity_id, entry.entity_id);
    assert.equal(row.mime, 'text/plain');
    assert.equal(object.mime, 'text/plain');
    assert.equal(object.sample, body);
    assert.ok(body.includes(filename), 'the body names its own file');
    assert.ok(body.includes(entry.prompt), 'the body carries the synthetic prompt');
    assert.match(body, /synthetic text placeholder/);
    assert.equal(row.size, Buffer.byteLength(body, 'utf8'));
    assert.equal(row.content_sha256, createHash('sha256').update(body, 'utf8').digest('hex'));
  }
  assert.doesNotThrow(() => assertAttachmentContract({ rows: ROWS, objects: OBJECTS, label: 'FITT' }));
});

test('the apply persists one FITT attachment per media entry with the owner and the target row clock', async t => {
  const db = await seededFitt(t);
  const entries = mediaPlan();
  const stored = await db.all(`SELECT * FROM attachments WHERE storage_locator LIKE '${FITT_STORAGE_PREFIX}%'`);
  assert.equal(stored.length, entries.length, 'row count equals mediaPlan().length');

  const expectedTypes = Object.fromEntries([...Map.groupBy(entries, entry => entry.entity_type)]
    .map(([type, group]) => [type, group.length]));
  const types = await db.all(`SELECT entity_type, COUNT(*) AS count FROM attachments
    WHERE storage_locator LIKE '${FITT_STORAGE_PREFIX}%' GROUP BY entity_type ORDER BY entity_type`);
  assert.deepEqual(Object.fromEntries(types.map(row => [row.entity_type, Number(row.count)])), expectedTypes);

  // Every row names a row that exists: a diary or HSE attachment without its
  // target would be a broken demo link.
  assert.equal(Number((await db.get(`SELECT COUNT(*) AS count FROM attachments a
    WHERE a.entity_type = 'diary' AND a.storage_locator LIKE '${FITT_STORAGE_PREFIX}%'
      AND NOT EXISTS (SELECT 1 FROM diary d WHERE d.id = a.entity_id)`)).count), 0);
  assert.equal(Number((await db.get(`SELECT COUNT(*) AS count FROM attachments a
    WHERE a.entity_type = 'hse_event' AND a.storage_locator LIKE '${FITT_STORAGE_PREFIX}%'
      AND NOT EXISTS (SELECT 1 FROM hse_events e WHERE e.id = a.entity_id)`)).count), 0);

  // created_at follows the reference-day shift of the target row, not a second clock.
  const clockDrift = await db.all(`SELECT a.storage_locator FROM attachments a
      JOIN diary d ON d.id = a.entity_id
      WHERE a.entity_type = 'diary' AND a.created_at <> d.created_at
    UNION ALL
    SELECT a.storage_locator FROM attachments a
      JOIN hse_events e ON e.id = a.entity_id
      WHERE a.entity_type = 'hse_event' AND a.created_at <> e.created_at`);
  assert.deepEqual(clockDrift, []);

  // The uploader is the site's own synthetic owner from H4-3.
  const uploaders = await db.all(`SELECT DISTINCT u.email FROM attachments a
    JOIN users u ON u.id = a.uploaded_by
    WHERE a.storage_locator LIKE '${FITT_STORAGE_PREFIX}%' ORDER BY u.email`);
  const sites = [...new Set(entries.map(entry => entry.site))].sort();
  assert.deepEqual(uploaders.map(row => row.email), sites.map(site => `${site.toLowerCase()}@fitt.invalid`));

  // The stored rows are exactly the declared rows, byte identity included.
  const persisted = new Map(stored.map(row => [row.storage_locator, row]));
  assert.deepEqual([...persisted.keys()].sort(), [...declaredAttachmentLocators()].sort());
  for (const row of ROWS) {
    const storedRow = persisted.get(row.storage_locator);
    assert.ok(storedRow, `missing row ${row.storage_locator}`);
    assert.equal(storedRow.id, row.id);
    assert.equal(storedRow.filename, row.filename);
    assert.equal(Number(storedRow.size), row.size);
    assert.equal(storedRow.content_sha256, row.content_sha256);
  }
});

test('the materialiser writes the exact declared bytes and hash', async () => {
  const writes = new Map();
  const storage = {
    async put(key, body, { mime, sha256 }) { writes.set(key, { body, mime, sha256 }); },
    async get() { throw new Error('a created object is never read back'); },
  };
  const result = await materialiseAttachmentObjects({ storage, objects: OBJECTS, persistedSha256: PERSISTED });
  assert.deepEqual(result, { created: OBJECTS.length, existing: 0, skipped: 0 });
  for (const object of OBJECTS) {
    const write = writes.get(object.storageLocator);
    assert.ok(write, `missing upload ${object.storageLocator}`);
    assert.deepEqual(write.body, Buffer.from(object.sample, 'utf8'));
    assert.equal(write.mime, 'text/plain');
    assert.equal(write.sha256, createHash('sha256').update(object.sample).digest('hex'));
  }
});

test('a second identical upload is counted as existing, not created', async () => {
  const conflict = Object.assign(new Error('storage'), { code: 'STORAGE_CONFLICT' });
  const samples = new Map(OBJECTS.map(object => [object.storageLocator, object.sample]));
  const storage = {
    async put() { throw conflict; },
    async get(key) { return textStream(samples.get(key)); },
  };
  const result = await materialiseAttachmentObjects({ storage, objects: OBJECTS, persistedSha256: PERSISTED });
  assert.deepEqual(result, { created: 0, existing: OBJECTS.length, skipped: 0 });
});

test('the contract fails on a row without an object or an object without a row', () => {
  const [first] = ROWS;
  assert.throws(
    () => assertAttachmentContract({ rows: ROWS, objects: OBJECTS.slice(1), label: 'FITT' }),
    error => error.message.includes('row(s) without a declared object') && error.message.includes(first.storage_locator),
  );
  assert.throws(
    () => assertAttachmentContract({ rows: ROWS.slice(1), objects: OBJECTS, label: 'FITT' }),
    error => error.message.includes('declared object(s) without a row') && error.message.includes(first.storage_locator),
  );
});

test('the contract fails on duplicate locators', () => {
  const duplicated = [...OBJECTS, OBJECTS[0]];
  assert.throws(
    () => assertAttachmentContract({ rows: ROWS, objects: duplicated, label: 'FITT' }),
    /duplicate declared locator/,
  );
  assert.throws(
    () => assertAttachmentContract({ rows: [...ROWS, ROWS[0]], objects: OBJECTS, label: 'FITT' }),
    /duplicate row locator/,
  );
});

test('drifted row bytes fail before that object is written and name the locator', async () => {
  const [first] = ROWS;
  const persistedSha256 = new Map(PERSISTED);
  persistedSha256.set(first.storage_locator, 'deadbeef');
  const writes = [];
  const storage = {
    async put(key) { writes.push(key); },
    async get() { throw new Error('no read expected'); },
  };
  await assert.rejects(
    () => materialiseAttachmentObjects({ storage, objects: [OBJECTS[0]], persistedSha256 }),
    error => error.message.includes('drifted from the seed sample') && error.message.includes(first.storage_locator),
  );
  assert.deepEqual(writes, [], 'the drifted object is never uploaded');
});

test('upload-only writes the declared FITT bytes for an existing marked demo', async t => {
  const db = await seededFitt(t);
  const writes = new Map();
  const storage = {
    async put(key, body, { mime, sha256 }) { writes.set(key, { body, mime, sha256 }); },
    async get() { throw new Error('a created object is never read back'); },
  };
  // This test file imports seed-demo (and therefore seed-northline) before the
  // upload path runs, so Northline has already resolved its own fallback day.
  const result = await withDemoEnvironment(() => uploadDemoAttachments({ db, storage, referenceDay: '2026-11-19' }));
  assert.equal(result.ok, true);
  assert.equal(result.dialect, 'sqlite');
  assert.equal(result.attachments.created, mediaPlan().length);
  assert.equal(writes.size, mediaPlan().length);
  for (const object of OBJECTS) {
    const write = writes.get(object.storageLocator);
    assert.ok(write, `missing upload ${object.storageLocator}`);
    assert.deepEqual(write.body, Buffer.from(object.sample, 'utf8'));
    assert.equal(write.mime, 'text/plain');
  }
});

test('upload-only refuses an unmarked database before any storage write', async t => {
  const db = await wbsDatabase(t, 'sqlite');
  let writes = 0;
  const storage = {
    async put() { writes += 1; },
    async get() { throw new Error('no read expected'); },
  };
  await assert.rejects(
    () => withDemoEnvironment(() => uploadDemoAttachments({ db, storage, referenceDay: '2026-11-19' })),
    /marker is missing or invalid/,
  );
  assert.equal(writes, 0);
});
