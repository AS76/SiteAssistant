import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from '../server/http.mjs';
import { createSite, createTask } from '../server/repository.mjs';
import { createPlace, updatePlace, archivePlace } from '../server/places.mjs';
import { createAsset, archiveAsset, getAsset } from '../server/assets.mjs';
import { createWbs } from '../server/wbs.mjs';
import { saveModuleAccess } from '../server/module-access.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';

async function checkTaskLocations(t, { db, close }) {
  t.after(close);
  const site = await createSite(db, { code: randomUUID(), name: 'Example site' });
  const other = await createSite(db, { code: randomUUID(), name: 'Example other site' });
  const { users, cookies } = await authFixture(db, site);
  const owner = users.owner;
  await db.run("INSERT INTO site_members VALUES (?, ?, 'owner')", other.id, owner.id);
  const place = (name, { siteId = site.id, kind = 'room', parentId } = {}) =>
    createPlace(db, { siteId, kind, name, parentId }, owner);
  const building = await place('Original building', { kind: 'building' });
  const newBuilding = await place('Destination building', { kind: 'building' });
  const room = await place('Original room', { parentId: building.id });
  const otherRoom = await place('Second room', { parentId: building.id });
  const foreign = await place('Foreign room', { siteId: other.id });
  const asset = await createAsset(db, { siteId: site.id, tag: 'SYN-01', name: 'Example asset', category: 'synthetic',
    placeId: otherRoom.id, validFrom: '2024-01-01T00:00:00.000Z' }, users.editor);
  const foreignAsset = await createAsset(db, { siteId: other.id, tag: 'SYN-02', name: 'Other asset', category: 'synthetic' }, owner);
  const wbs = await createWbs(db, { site_id: site.id, wbs_code: 'SYN-WBS' }, owner);

  const request = requestListener(createServer(db));
  const api = async (path, { role = 'owner', key, ...options } = {}) => {
    const { status, body } = await request(path, { ...options, cookie: cookies[role], headers: key ? { 'idempotency-key': key } : {} });
    return { status, body };
  };
  const location = (id, options) => api(`/api/tasks/${id}/location`, options);
  const set = (id, body, options) => location(id, { ...options, body, method: 'PUT' });
  const unlink = (id, linkId, options) => api(`/api/tasks/${id}/location?linkId=${linkId}`, { ...options, method: 'DELETE' });
  const data = { siteId: site.id, title: 'Synthetic task', area: 'Original  unmanaged area',
    executor: 'Example executor', verifier: 'Example reviewer', wbsId: wbs.id };
  const post = (body, options) => api('/api/tasks', { ...options, method: 'POST', body: { ...data, ...body } });
  const assertError = (result, status, code) => {
    assert.equal(result.status, status);
    assert.equal(result.body.code, code);
  };
  const read = async (id, options) => {
    const result = await location(id, options);
    assert.equal(result.status, 200);
    return result.body;
  };

  await t.test('legacy area and WBS coexist with an independently managed place and asset', async () => {
    const legacy = await post({}, { role: 'verifier', key: randomUUID() });
    assert.equal(legacy.status, 201);
    assert.equal(legacy.body.wbs_id, wbs.id);
    assert.equal(legacy.body.area, data.area);
    assert.equal(Object.hasOwn(legacy.body, 'location'), false);
    const id = legacy.body.id;
    assert.deepEqual(await read(id), { area: data.area, current: null, history: [] });

    const assetBefore = await getAsset(db, asset.id, owner);
    assert.equal(assetBefore.currentPosition.place_id, otherRoom.id);
    const result = await set(id, { placeId: room.id, assetId: asset.id, expectedLinkId: null });
    assert.equal(result.status, 200);
    assert.equal(result.body.asset_id, asset.id);
    assert.equal(result.body.place_id, room.id);
    assert.equal(result.body.linked_by, owner.id);
    assert.deepEqual(await set(id, { placeId: room.id, assetId: asset.id }), result);
    assert.deepEqual(await read(id), { area: data.area, current: result.body, history: [] });
    assert.deepEqual(await getAsset(db, asset.id, owner), assetBefore);

    const patch = await api(`/api/tasks/${id}`, { method: 'PATCH', body: { wbsId: null } });
    assert.equal(patch.status, 200);
    assert.equal(patch.body.wbs_id, null);
    assert.equal((await read(id)).current.id, result.body.id);
    const removed = await unlink(id, result.body.id);
    assert.equal(removed.status, 204);
    assert.equal((await unlink(id, result.body.id)).status, 204);
    const listed = await read(id, { role: 'viewer' });
    assert.equal(listed.area, data.area);
    assert.equal(listed.current, null);
    assert.deepEqual(listed.history.map(row => [row.id, row.end_action, row.ended_by]), [[result.body.id, 'removed', owner.id]]);
  });

  await t.test('write roles and tasks module access also govern replay and history', async () => {
    const { body: task } = await post();
    const body = { placeId: room.id };
    for (const role of ['verifier', 'viewer']) {
      assert.equal((await location(task.id, { role })).status, 200);
      assertError(await set(task.id, body, { role }), 403, 'FORBIDDEN');
      assertError(await post(body, { role }), 403, 'FORBIDDEN');
    }
    const key = randomUUID();
    const editor = await set(task.id, body, { role: 'editor', key });
    assert.equal(editor.status, 200);
    assert.equal(editor.body.linked_by, users.editor.id);
    assertError(await unlink(task.id, editor.body.id, { role: 'viewer' }), 403, 'FORBIDDEN');

    const grant = allowed => saveModuleAccess(db, { siteId: site.id, memberId: users.editor.id, module: 'tasks', allowed }, owner);
    await grant(false);
    assertError(await location(task.id, { role: 'editor' }), 403, 'MODULE_FORBIDDEN');
    assertError(await set(task.id, body, { role: 'editor', key }), 403, 'MODULE_FORBIDDEN');
    assertError(await unlink(task.id, editor.body.id, { role: 'editor' }), 403, 'MODULE_FORBIDDEN');
    assertError(await post(body, { role: 'editor' }), 403, 'MODULE_FORBIDDEN');
    await grant(true);
    assert.equal((await unlink(task.id, editor.body.id, { role: 'editor' })).status, 204);
  });

  await t.test('former links retain their path and resolve archived references on closed tasks', async () => {
    const historical = await place('Historical room', { parentId: building.id });
    const historicalAsset = await createAsset(db, { siteId: site.id, tag: 'SYN-HISTORY',
      name: 'Historical asset', category: 'synthetic' }, owner);
    const { body: task } = await post({ placeId: historical.id, assetId: historicalAsset.id });
    const initial = task.location;
    assert.deepEqual(initial.recorded_path.map(node => node.name), ['Example site', 'Original building', 'Historical room']);
    await updatePlace(db, historical.id, { name: 'Renamed room', parentId: newBuilding.id }, owner);
    const replacement = await set(task.id, { placeId: otherRoom.id, expectedLinkId: initial.id });
    assert.equal(replacement.status, 200);
    await archiveAsset(db, historicalAsset.id, {}, owner);
    await archivePlace(db, historical.id, {}, owner);
    await db.run("UPDATE tasks SET status = 'closed' WHERE id = ?", task.id);

    const closed = await read(task.id, { role: 'verifier' });
    assert.equal(closed.current.id, replacement.body.id);
    assert.equal(closed.history.length, 1);
    const former = closed.history[0];
    assert.equal(former.end_action, 'replaced');
    assert.deepEqual(former.recorded_path, initial.recorded_path);
    assert.equal(former.place.name, 'Renamed room');
    assert.equal(former.place.status, 'archived');
    assert.equal(former.asset.status, 'planned');
    assert.equal(former.asset.tag, 'SYN-HISTORY');
    assert.ok(former.asset.archived_at);

    assert.equal((await unlink(task.id, initial.id)).status, 204);
    assert.equal((await read(task.id)).current.id, replacement.body.id);
    for (const [table, id] of [['places', historical.id], ['assets', historicalAsset.id], ['tasks', task.id]]) {
      await assert.rejects(db.run(`DELETE FROM ${table} WHERE id = ?`, id), /foreign key/i);
    }
    assert.deepEqual(await read(task.id), closed);
  });

  await t.test('same-site checks reject foreign and unavailable targets without partial writes', async () => {
    const inactive = await place('Unavailable room');
    await archivePlace(db, inactive.id, {}, owner);
    const inactiveAsset = await createAsset(db, { siteId: site.id, tag: 'SYN-OLD', name: 'Unavailable asset', category: 'synthetic' }, owner);
    await archiveAsset(db, inactiveAsset.id, {}, owner);
    const { body: task } = await post();
    const before = await db.get('SELECT count(*) AS total FROM tasks');
    for (const [special, status, code] of [
      [{ placeId: foreign.id }, 422, 'CROSS_SITE_REFERENCE'],
      [{ placeId: room.id, assetId: foreignAsset.id }, 422, 'CROSS_SITE_REFERENCE'],
      [{ placeId: inactive.id }, 409, 'PLACE_ARCHIVED'],
      [{ placeId: room.id, assetId: inactiveAsset.id }, 409, 'TASK_LOCATION_ASSET_INACTIVE'],
      [{ placeId: randomUUID() }, 404, 'REFERENCE_NOT_FOUND'],
      [{ assetId: asset.id }, 400, 'VALIDATION_ERROR'],
    ]) {
      assertError(await set(task.id, special), status, code);
      assertError(await post(special, { key: randomUUID() }), status, code);
    }
    assert.deepEqual(await db.get('SELECT count(*) AS total FROM tasks'), before);
    assert.deepEqual(await read(task.id), { area: data.area, current: null, history: [] });
    assertError(await set(task.id, { placeId: foreign.id }, { role: 'editor' }), 404, 'REFERENCE_NOT_FOUND');
    assertError(await set(task.id, { placeId: room.id, assetId: foreignAsset.id }, { role: 'editor' }), 404, 'REFERENCE_NOT_FOUND');

    const { body: link } = await set(task.id, { placeId: room.id, assetId: asset.id });
    const foreignTask = await createTask(db, { ...data, siteId: other.id, wbsId: null });
    for (const [column, id] of [['place_id', foreign.id], ['asset_id', foreignAsset.id], ['task_id', foreignTask.id]]) {
      await assert.rejects(db.run(`UPDATE task_locations SET ${column} = ? WHERE id = ?`, id, link.id), /foreign key/i);
    }
  });

  await t.test('creation and updates replay deterministically before and after an archive or unlink', async () => {
    const replayRoom = await place('Queued room');
    const newTask = { title: 'Explicit queued task', placeId: replayRoom.id };
    const createKey = randomUUID();
    const results = await Promise.all([post(newTask, { key: createKey }), post(newTask, { key: createKey })]);
    assert.deepEqual(results[0], results[1]);
    assert.equal(results[0].status, 201);
    const task = results[0].body;
    assert.ok(task.location.id);
    assert.equal(Number((await db.get('SELECT count(*) AS n FROM tasks WHERE title = ?', newTask.title)).n), 1);

    await archivePlace(db, replayRoom.id, {}, owner);
    assert.equal((await read(task.id)).current.place.status, 'archived');
    assert.deepEqual(await post(newTask, { key: createKey }), results[0]);
    assertError(await post(newTask, { key: randomUUID() }), 409, 'PLACE_ARCHIVED');
    assertError(await post({ ...newTask, area: 'Different area' }, { key: createKey }), 409, 'IDEMPOTENCY_KEY_REUSED');

    const input = { placeId: room.id, expectedLinkId: task.location.id };
    const key = randomUUID();
    const result = await set(task.id, input, { key });
    assert.equal(result.status, 200);
    assertError(await set(task.id, { placeId: otherRoom.id, expectedLinkId: task.location.id }), 409, 'TASK_LOCATION_CHANGED');
    const removeKey = randomUUID();
    assert.equal((await unlink(task.id, result.body.id, { key: removeKey })).status, 204);
    assert.equal((await unlink(task.id, result.body.id, { key: removeKey })).status, 204);
    assert.deepEqual(await set(task.id, input, { key }), result);
    const listed = await read(task.id);
    assert.equal(listed.current, null);
    assert.deepEqual(listed.history.map(link => [link.version, link.end_action]), [[2, 'removed'], [1, 'replaced']]);
  });

  await t.test('concurrent choices with the same expected link commit once', async () => {
    const { body: task } = await post();
    const results = await Promise.all([
      set(task.id, { placeId: room.id, expectedLinkId: null }),
      set(task.id, { placeId: otherRoom.id, expectedLinkId: null }),
    ]);
    assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
    assert.equal(results.find(result => result.status === 409).body.code, 'TASK_LOCATION_CHANGED');
    const saved = await read(task.id);
    assert.equal(saved.current.id, results.find(result => result.status === 200).body.id);
    assert.deepEqual(saved.history, []);
  });

  await t.test('demo user is restricted to sites flagged as sandbox', async () => {
    const sandbox = await createSite(db, { code: randomUUID(), name: 'Example sandbox' }, { demoSandbox: true });
    await db.run("INSERT INTO site_members VALUES (?, ?, 'owner')", sandbox.id, owner.id);
    const sandboxRoom = await place('Demo room', { siteId: sandbox.id });
    const { body: ordinary } = await post();
    const demo = users.viewer;
    await db.run('UPDATE users SET demo_sandbox = TRUE WHERE id = ?', demo.id);
    await db.run("UPDATE site_members SET role = 'demo_user' WHERE site_id = ? AND user_id = ?", site.id, demo.id);
    await db.run("INSERT INTO site_members VALUES (?, ?, 'demo_user')", sandbox.id, demo.id);
    const sandboxTask = await createTask(db, { ...data, siteId: sandbox.id, wbsId: null });
    // The demo membership on the production site is outside the demo scope (F-22):
    // the answer is the one for a site that does not exist.
    assertError(await set(ordinary.id, { placeId: room.id }, { role: 'viewer' }), 404, 'SITE_NOT_FOUND');
    assertError(await post({ placeId: room.id }, { role: 'viewer' }), 404, 'SITE_NOT_FOUND');
    assertError(await location(ordinary.id, { role: 'viewer' }), 404, 'SITE_NOT_FOUND');
    const saved = await set(sandboxTask.id, { placeId: sandboxRoom.id }, { role: 'viewer' });
    assert.equal(saved.status, 200);
    assert.equal((await unlink(sandboxTask.id, saved.body.id, { role: 'viewer' })).status, 204);
  });
}

const pgEnabled = process.env.DB_DRIVER === 'pg' && Boolean(process.env.DATABASE_URL_TEST);
const pgSkip = !pgEnabled && 'Requires DB_DRIVER=pg and DATABASE_URL_TEST for a dedicated test database.';

test('C-01f task locations on SQLite', { skip: process.env.DB_DRIVER === 'pg' && pgSkip }, async t => {
  const { openSqliteTestDb } = await import('./helpers/db.mjs');
  await checkTaskLocations(t, await openSqliteTestDb());
});
test('C-01f task locations on PostgreSQL', { skip: pgSkip, timeout: 30000 }, async t => {
  const { openTestDb } = await import('./helpers/db.mjs');
  await checkTaskLocations(t, await openTestDb());
});
