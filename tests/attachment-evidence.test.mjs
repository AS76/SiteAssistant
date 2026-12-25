import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { buffer } from 'node:stream/consumers';
import { createAsset } from '../server/assets.mjs';
import { createServer } from '../server/http.mjs';
import { saveModuleAccess } from '../server/module-access.mjs';
import { createPlace } from '../server/places.mjs';
import { createAttachment, createSite, createTask, getAttachment } from '../server/repository.mjs';
import { ObjectStorageError } from '../server/s3.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';
import { MemoryObjectStorage, taskEvidenceInput } from './helpers/object-storage.mjs';

async function evidenceContract(t, { db, close }) {
  t.after(close);
  const storage = new MemoryObjectStorage();
  const site = await createSite(db, { code: 'SYN-EVIDENCE', name: 'Example evidence site' });
  const { users, cookies } = await authFixture(db, site);
  const request = requestListener(createServer(db, { storage }));
  const api = (path, role = 'owner', options = {}) => request(path, { ...options, cookie: cookies[role] });
  const write = (path, role, body, key, method = 'POST') => api(path, role, {
    method, body, headers: key ? { 'idempotency-key': key } : {},
  });
  const upload = (body, role = 'editor', key) => write('/api/attachments', role, body, key);
  const byPlace = (place, role) => api(`/api/places/${place.id}/evidence`, role);
  const byAsset = (asset, role) => api(`/api/assets/${asset.id}/evidence`, role);
  const setAccess = (role, module, allowed) => saveModuleAccess(db, {
    siteId: site.id, memberId: users[role].id, module, allowed,
  }, users.owner);
  const addRoom = (name, siteId = site.id) => createPlace(db, { siteId, name, kind: 'room' }, users.owner);
  const room = await addRoom('Example installation room');
  const workshop = await addRoom('Example workshop');
  const destination = await addRoom('Example destination');
  const addAsset = tag => createAsset(db, {
    siteId: site.id, tag, name: 'Example pump', category: 'pump', serialNumber: `SER-${tag}`,
  }, users.owner);
  const outgoing = await addAsset('SYN-OUT');
  const successor = await addAsset('SYN-IN');
  const task = await createTask(db, { siteId: site.id, title: 'Example inspection', executor: 'Fixture crew', verifier: 'Fixture reviewer' });
  const taskLocationPath = `/api/tasks/${task.id}/location`;
  const input = { ...taskEvidenceInput(task.id), location: { placeId: workshop.id, assetId: outgoing.id } };
  const foreign = await createSite(db, { code: 'SYN-ELSEWHERE', name: 'Example second site' });
  await db.run("INSERT INTO site_members VALUES (?, ?, 'owner')", foreign.id, users.owner.id);
  const foreignRoom = await addRoom('Example foreign room', foreign.id);
  const foreignAsset = await createAsset(db, { siteId: foreign.id, tag: 'SYN-FOREIGN', name: 'Example foreign pump', category: 'pump' }, users.owner);

  for (const provenance of [undefined, { source: 'file' }, { source: ' ', reason: 'Synthetic' }, { reason: 'Synthetic' },
    { source: 'file', reason: ' ', uploaded_by: users.owner.id }]) {
    const bad = await upload({ ...input, provenance });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.code, 'ATTACHMENT_PROVENANCE_REQUIRED');
  }
  for (const role of ['viewer', 'verifier']) assert.equal((await upload(input, role)).status, 403);
  await setAccess('editor', 'assets_write', false);
  assert.equal((await upload(input)).body.code, 'MODULE_FORBIDDEN');
  await setAccess('editor', 'assets_write', true);
  assert.equal((await upload({ ...input, location: { placeId: workshop.id } })).status, 403);
  for (const location of [{ placeId: foreignRoom.id, assetId: outgoing.id }, { assetId: foreignAsset.id }]) {
    const denied = await upload({ ...input, location }, 'owner');
    assert.equal(denied.status, 422);
    assert.equal(denied.body.code, 'CROSS_SITE_REFERENCE');
    const hidden = await upload({ ...input, location });
    assert.equal(hidden.status, 404);
  }
  assert.deepEqual(storage.calls, []);
  assert.deepEqual(await db.all('SELECT id FROM attachments'), []);
  assert.deepEqual(await db.all('SELECT id FROM attachment_locations'), []);

  const key = randomUUID();
  const [created, concurrent] = await Promise.all([upload(input, 'editor', key), upload(input, 'editor', key)]);
  assert.equal(created.status, 201);
  assert.equal(concurrent.status, 201);
  assert.deepEqual(concurrent.body, created.body);
  const file = created.body;
  assert.equal(file.uploaded_by, users.editor.id);
  assert.equal(new Date(file.created_at).toISOString(), file.created_at);
  assert.deepEqual(file.provenance, input.provenance);
  assert.equal(file.entity_id, task.id);
  assert.ok(!Object.hasOwn(file, 'storage_locator'));
  assert.equal(storage.objects.size, 1);
  assert.equal((await db.all('SELECT id FROM attachment_locations')).length, 1);
  assert.equal((await upload({ ...input, provenance: { ...input.provenance, reason: 'Synthetic change' } }, 'editor', key)).body.code,
    'IDEMPOTENCY_KEY_REUSED');
  assert.equal((await api(`/api/attachments?site_id=${site.id}&entity_type=task&entity_id=${task.id}`, 'viewer')).body[0].id, file.id);

  const workshopEvidence = (await byPlace(workshop, 'viewer')).body[0];
  assert.equal(workshopEvidence.id, file.id);
  assert.equal(workshopEvidence.uploader_name, users.editor.name);
  assert.deepEqual(workshopEvidence.provenance, input.provenance);
  assert.equal(workshopEvidence.locations[0].source, 'attachment');
  assert.deepEqual(workshopEvidence.locations[0].recorded_path.map(node => node.name), [site.name, workshop.name]);
  assert.equal(workshopEvidence.locations[0].asset.id, outgoing.id);
  assert.deepEqual((await byAsset(outgoing, 'verifier')).body, [workshopEvidence]);
  assert.deepEqual((await byPlace(room, 'viewer')).body, []);
  await setAccess('viewer', 'tasks', false);
  assert.deepEqual((await byAsset(outgoing, 'viewer')).body, []);
  assert.deepEqual((await byPlace(workshop, 'viewer')).body, []);
  assert.equal((await api(`/api/attachments/${file.id}`, 'viewer')).status, 403);
  assert.equal((await api(`/api/attachments/${file.id}/location`, 'viewer')).status, 403);
  await setAccess('viewer', 'tasks', true);
  assert.deepEqual(await buffer((await getAttachment(db, file.id, users.viewer, storage)).stream), Buffer.from(input.data_base64, 'base64'));

  const install = await write(`/api/assets/${outgoing.id}/install`, 'editor', {
    placeId: room.id, effectiveAt: '2024-02-01T10:00:00.000Z', reason: 'Synthetic installation',
  }, randomUUID());
  assert.equal(install.status, 200);
  assert.equal((await byAsset(outgoing, 'viewer')).body[0].id, file.id);
  assert.deepEqual((await byPlace(room, 'viewer')).body, []);

  const legacyId = randomUUID(), legacyKey = 'synthetic/legacy/v1', legacyBytes = Buffer.from('%PDF synthetic legacy');
  const digest = createHash('sha256').update(legacyBytes).digest('hex');
  await storage.put(legacyKey, legacyBytes, { mime: 'application/pdf', sha256: digest });
  await db.run(`INSERT INTO attachments (id, site_id, entity_type, entity_id, filename, mime, size, content_sha256,
    storage_locator, uploaded_by, created_at) VALUES (?, ?, 'task', ?, ?, 'application/pdf', ?, ?, ?, ?, ?)`,
  legacyId, site.id, task.id, 'legacy-example.pdf', legacyBytes.length, digest, legacyKey, users.owner.id, '2024-01-01T00:00:00.000Z');
  const locatedTask = await write(taskLocationPath, 'editor', { placeId: room.id, assetId: outgoing.id }, randomUUID(), 'PUT');
  assert.equal(locatedTask.status, 200);
  const inherited = await upload(taskEvidenceInput(task.id), 'editor', randomUUID());
  assert.equal(inherited.status, 201);
  const atRoom = (await byPlace(room, 'viewer')).body;
  assert.equal(atRoom.length, 2);
  const legacy = atRoom.find(entry => entry.id === legacyId);
  assert.equal(legacy.provenance, null);
  assert.equal(legacy.locations[0].source, 'task');
  assert.equal(atRoom.find(entry => entry.id === inherited.body.id).locations[0].source, 'task');

  const taskMoved = await write(taskLocationPath, 'editor', { placeId: destination.id, expectedLinkId: locatedTask.body.id },
    randomUUID(), 'PUT');
  assert.equal(taskMoved.status, 200);
  const renamed = await write(`/api/places/${workshop.id}`, 'owner', { name: 'Example renamed workshop' }, undefined, 'PATCH');
  assert.equal(renamed.status, 200);
  const replacement = await write(`/api/assets/${outgoing.id}/replace`, 'editor', {
    successorId: successor.id, effectiveAt: '2024-02-02T11:00:00.000Z', reason: 'Synthetic replacement',
  }, randomUUID());
  assert.equal(replacement.status, 200);
  assert.equal((await write(`/api/assets/${outgoing.id}/archive`, 'editor', {}, randomUUID())).body.status, 'replaced');
  assert.equal((await write(`/api/places/${room.id}/archive`, 'owner', {})).status, 200);
  assert.equal((await write(`/api/places/${workshop.id}/archive`, 'owner', {})).status, 200);
  assert.equal((await api(`/api/assets/${successor.id}`, 'viewer')).body.tag, successor.tag);
  assert.deepEqual((await byAsset(successor, 'viewer')).body, []);

  const afterArchive = (await byPlace(workshop, 'viewer')).body[0];
  assert.equal(afterArchive.locations[0].recorded_path.at(-1).name, workshop.name);
  assert.equal(afterArchive.locations[0].place.name, renamed.body.name);
  assert.equal(afterArchive.locations[0].place.status, 'archived');
  assert.equal(afterArchive.locations[0].asset.status, 'replaced');
  assert.ok(afterArchive.locations[0].asset.archived_at);
  assert.equal((await byAsset(outgoing, 'viewer')).body.length, 3);
  assert.equal((await byPlace(room, 'verifier')).body.length, 2);
  assert.deepEqual((await byPlace(destination, 'viewer')).body, []);
  assert.deepEqual((await upload(input, 'editor', key)).body, file);
  assert.equal((await upload(input, 'editor', randomUUID())).status, 409);

  const locationPath = `/api/attachments/${file.id}/location`;
  const movedInput = { placeId: destination.id, expectedLinkId: afterArchive.locations[0].id };
  const moveKey = randomUUID();
  assert.equal((await write(locationPath, 'viewer', movedInput, moveKey, 'PUT')).status, 403);
  const moved = await write(locationPath, 'owner', movedInput, moveKey, 'PUT');
  assert.equal(moved.status, 200);
  const unlink = `${locationPath}?linkId=${moved.body.id}`;
  assert.equal((await api(unlink, 'owner', { method: 'DELETE' })).status, 204);
  assert.equal((await api(unlink, 'owner', { method: 'DELETE' })).status, 204);
  assert.deepEqual((await write(locationPath, 'owner', movedInput, moveKey, 'PUT')).body, moved.body);
  const versions = (await api(locationPath, 'verifier')).body;
  assert.equal(versions.current, null);
  assert.deepEqual(versions.history.map(link => link.end_action), ['removed', 'replaced']);
  assert.equal((await byPlace(destination, 'viewer')).body[0].locations[0].end_action, 'removed');
  assert.equal((await byPlace(workshop, 'viewer')).body[0].locations[0].end_action, 'replaced');
  for (const id of [file.id, legacyId, inherited.body.id]) {
    assert.equal((await api(`/api/attachments/${id}`, 'owner', { method: 'DELETE' })).body.code, 'ATTACHMENT_EVIDENCE_IN_USE');
  }

  const retryKey = randomUUID();
  const stagedInput = { ...taskEvidenceInput(task.id), location: { placeId: destination.id } };
  const failingDb = {
    get: db.get.bind(db), isUniqueViolation: db.isUniqueViolation.bind(db),
    transaction: write => db.transaction(tx => write({ ...tx, async run(sql, ...args) {
      const result = await tx.run(sql, ...args);
      if (sql.startsWith('INSERT INTO attachment_locations')) throw new Error('Synthetic failure after link insert');
      return result;
    } })),
  };
  const counts = async () => {
    const tables = await Promise.all(['attachments', 'attachment_locations', 'idempotency_keys']
      .map(table => db.get(`SELECT COUNT(*) AS count FROM ${table}`)));
    return [...tables.map(row => Number(row.count)), storage.objects.size];
  };
  const beforeFailure = await counts();
  const put = storage.put.bind(storage);
  storage.put = async (...args) => {
    await put(...args);
    throw new ObjectStorageError();
  };
  await assert.rejects(() => createAttachment(db, stagedInput, users.owner, storage, retryKey), { code: 'STORAGE_UNAVAILABLE' });
  assert.deepEqual(await counts(), beforeFailure);
  storage.put = put;
  await assert.rejects(() => createAttachment(failingDb, stagedInput, users.owner, storage, retryKey), /Synthetic failure/);
  assert.deepEqual(await counts(), beforeFailure);
  assert.equal((await upload(stagedInput, 'owner', retryKey)).status, 201);
  assert.deepEqual(await counts(), beforeFailure.map(count => count + 1));

  const sandbox = await createSite(db, { code: 'SYN-SANDBOX', name: 'Example sandbox' }, { demoSandbox: true });
  await db.run("INSERT INTO site_members VALUES (?, ?, 'owner')", sandbox.id, users.owner.id);
  const sandboxRoom = await addRoom('Example sandbox room', sandbox.id);
  const sandboxTask = await createTask(db, {
    siteId: sandbox.id, title: 'Example sandbox task', executor: 'Fixture crew', verifier: 'Fixture reviewer',
  });
  await db.run('UPDATE users SET demo_sandbox = TRUE WHERE id = ?', users.viewer.id);
  await db.run("UPDATE site_members SET role = 'demo_user' WHERE site_id = ? AND user_id = ?", site.id, users.viewer.id);
  await db.run("INSERT INTO site_members VALUES (?, ?, 'demo_user')", sandbox.id, users.viewer.id);
  // The demo membership on the production site is outside the demo scope (F-22):
  // the answer is the one for a site that does not exist.
  assert.equal((await upload(stagedInput, 'viewer', randomUUID())).status, 404);
  assert.equal((await byPlace(workshop, 'viewer')).status, 404);
  assert.equal((await upload({ ...taskEvidenceInput(sandboxTask.id), location: { placeId: sandboxRoom.id } }, 'viewer', randomUUID())).status, 201);
  assert.equal((await byPlace(sandboxRoom, 'viewer')).body.length, 1);
}

const pgEnabled = process.env.DB_DRIVER === 'pg' && Boolean(process.env.DATABASE_URL_TEST);
const pgSkip = !pgEnabled && 'Requires DB_DRIVER=pg and DATABASE_URL_TEST for a dedicated test database.';

test('C-01g attachment provenance, permissions, history, replay and rollback on SQLite', {
  skip: process.env.DB_DRIVER === 'pg' && pgSkip,
}, async t => {
  const { openSqliteTestDb } = await import('./helpers/db.mjs');
  await evidenceContract(t, await openSqliteTestDb());
});

test('C-01g attachment provenance, permissions, history, replay and rollback on PostgreSQL', {
  skip: pgSkip, timeout: 30000,
}, async t => {
  const { openTestDb } = await import('./helpers/db.mjs');
  await evidenceContract(t, await openTestDb());
});
