import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from '../server/http.mjs';
import { createSite, DEMO_ROLE } from '../server/repository.mjs';
import { createAsset, getAsset } from '../server/assets.mjs';
import { archivePlace, createPlace, getPlace, listPlaceHistory, updatePlace } from '../server/places.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';

async function checkPlaces(t, { db, close }) {
  t.after(close);
  const site = await createSite(db, { code: randomUUID(), name: 'Example site' });
  const other = await createSite(db, { code: randomUUID(), name: 'Example other site' });
  const { users, cookies } = await authFixture(db, site);
  const owner = users.owner;
  await db.run("INSERT INTO site_members VALUES (?, ?, 'owner')", other.id, owner.id);
  const place = (kind, name, parentId, siteId = site.id) => createPlace(db, { siteId, kind, name, parentId }, owner);
  const building = await place('building', 'North building');
  const destination = await place('building', 'South building');
  const floor = await place('floor', 'Alpha floor', building.id);
  const room = await place('room', 'Alpha room', floor.id);
  const sameName = await place('room', room.name, floor.id);
  const special = await place('room', 'Alpha 100%_! room', floor.id);
  const archived = await place('room', 'Alpha retired room', floor.id);
  const foreign = await place('building', 'Alpha other building', null, other.id);
  await archivePlace(db, archived.id, {}, owner);

  const request = requestListener(createServer(db));
  const api = (path, { role = 'owner', method = 'GET', body } = {}) =>
    request(`/api/places${path}`, { method, body, cookie: cookies[role] });
  const collection = (filters = {}, role) => api(`?${new URLSearchParams({ siteId: site.id, ...filters })}`, { role });
  const ids = rows => rows.map(row => row.id);
  async function list(filters, role) {
    const result = await collection(filters, role);
    assert.equal(result.status, 200);
    assert.ok(Array.isArray(result.body));
    return result.body;
  }
  function expectError(result, status, code) {
    assert.equal(result.status, status);
    assert.equal(result.body.code, code);
  }

  await t.test('HTTP filters combine name, direct parent and status while keeping the flat response and order', async () => {
    // Select the expected members explicitly and apply the database's collation to their names.
    async function orderedIds(...places) {
      const placeholders = places.map(() => '?').join(', ');
      return ids(await db.all(`SELECT id FROM places WHERE id IN (${placeholders}) ORDER BY name, id`, ...ids(places)));
    }
    assert.deepEqual(ids(await list({})), await orderedIds(special, floor, room, sameName, building, destination));
    assert.deepEqual(ids(await list({ includeArchived: 1 })), await orderedIds(special, floor, archived, room, sameName, building, destination));
    assert.deepEqual(ids(await list({ parentId: 'root' })), [building.id, destination.id]);
    assert.deepEqual(ids(await list({ parentId: building.id })), [floor.id]);
    assert.deepEqual(ids(await list({ parentId: floor.id, q: '  ALPHA  ', status: 'active', includeArchived: 1 }, 'verifier')), await orderedIds(special, room, sameName));
    assert.deepEqual(ids(await list({ parentId: floor.id, q: 'RETIRED', status: 'archived' }, 'viewer')), [archived.id]);
    for (const q of ['%', '_', '!', '100%_!']) {
      const rows = await list({ q }, 'editor');
      assert.deepEqual(rows, [{ ...special }]);
    }
    assert.deepEqual(await list({ q: 'no such place' }), []);
    assert.deepEqual(await list({ parentId: floor.id, q: 'retired', status: 'active' }), []);
    assert.deepEqual(await list({ parentId: archived.id, includeArchived: 1 }), []);
  });

  await t.test('invalid filters and inaccessible parent references return the scoped HTTP errors', async () => {
    for (const filters of [{ q: '' }, { q: '  ' }, { q: '\0' }, { q: 'x'.repeat(201) },
      { status: '' }, { status: 'installed' }, { parentId: 'invalid' }]) {
      expectError(await collection(filters), 400, 'VALIDATION_ERROR');
    }
    expectError(await collection({ parentId: randomUUID() }), 404, 'REFERENCE_NOT_FOUND');
    expectError(await collection({ parentId: foreign.id }), 422, 'CROSS_SITE_REFERENCE');
    expectError(await collection({ parentId: foreign.id }, 'viewer'), 404, 'REFERENCE_NOT_FOUND');
    // No membership on the other site (F-22): the answer is the one for a site that does not exist.
    expectError(await collection({ siteId: other.id, q: 'Alpha' }, 'viewer'), 404, 'SITE_NOT_FOUND');
  });

  await t.test('reparenting preserves the subtree and asset history, and replaying the PATCH adds no audit', async () => {
    const asset = await createAsset(db, { siteId: site.id, tag: 'SYN-ALPHA', name: 'Example asset', category: 'synthetic',
      placeId: room.id, validFrom: '2026-01-01T08:00:00.000Z' }, users.editor);
    const beforeAsset = await getAsset(db, asset.id, owner);
    const body = { parentId: destination.id, reason: 'Example move' };
    const patch = input => api(`/${floor.id}`, { method: 'PATCH', body: input });
    const moved = await patch(body);
    assert.equal(moved.status, 200);
    assert.equal(moved.body.id, floor.id);
    assert.equal(moved.body.parent_id, destination.id);
    const replay = await patch(body);
    assert.equal(replay.status, 200);
    assert.deepEqual(replay.body, moved.body);
    assert.deepEqual(await list({ parentId: building.id }), []);
    assert.deepEqual(ids(await list({ parentId: destination.id })), [floor.id]);
    assert.deepEqual(ids((await getPlace(db, room.id, owner)).path), [site.id, destination.id, floor.id, room.id]);
    const afterAsset = await getAsset(db, asset.id, owner);
    assert.deepEqual(ids(afterAsset.currentPosition.path), [site.id, destination.id, floor.id, room.id]);
    assert.deepEqual(afterAsset, {
      ...beforeAsset, currentPosition: { ...beforeAsset.currentPosition, path: afterAsset.currentPosition.path },
    });
    const history = (await listPlaceHistory(db, floor.id, owner)).filter(event => event.action === 'move');
    assert.equal(history.length, 1);
    assert.deepEqual(history[0].changes.parent_id, { from: building.id, to: destination.id });
    assert.equal(history[0].changes.note, body.reason);

    const rerooted = await patch({ parentId: null });
    assert.equal(rerooted.status, 200);
    assert.equal(rerooted.body.parent_id, null);
    assert.deepEqual(ids((await getPlace(db, room.id, owner)).path), [site.id, floor.id, room.id]);
  });

  await t.test('invalid moves leave the place, its children and its audit unchanged', async () => {
    const before = await getPlace(db, floor.id, owner);
    const history = await listPlaceHistory(db, floor.id, owner);
    for (const [parentId, status, code] of [
      [floor.id, 409, 'PLACE_CYCLE'], [room.id, 409, 'PLACE_CYCLE'],
      [foreign.id, 422, 'CROSS_SITE_REFERENCE'], [randomUUID(), 404, 'REFERENCE_NOT_FOUND'],
    ]) {
      expectError(await api(`/${floor.id}`, { method: 'PATCH', body: { parentId, name: 'Rejected name' } }), status, code);
    }
    await db.run('DELETE FROM site_members WHERE site_id = ? AND user_id = ?', other.id, owner.id);
    expectError(await api(`/${floor.id}`, { method: 'PATCH', body: { parentId: foreign.id } }), 404, 'REFERENCE_NOT_FOUND');
    assert.deepEqual(await getPlace(db, floor.id, owner), before);
    assert.equal((await getPlace(db, room.id, owner)).parent_id, floor.id);
    assert.deepEqual(await listPlaceHistory(db, floor.id, owner), history);
  });

  await t.test('concurrent reciprocal moves leave a valid tree', async () => {
    const upper = await place('building', 'Concurrent building');
    const lower = await place('floor', 'Concurrent floor');
    const [attach, reverse] = await Promise.all([
      api(`/${lower.id}`, { method: 'PATCH', body: { parentId: upper.id } }),
      api(`/${upper.id}`, { method: 'PATCH', body: { parentId: lower.id } }),
    ]);
    assert.equal(attach.status, 200);
    // If the reverse request gets the lock first, the type check rejects it before a cycle exists.
    if (reverse.status === 422) expectError(reverse, 422, 'PLACE_KIND_ORDER');
    else expectError(reverse, 409, 'PLACE_CYCLE');
    assert.deepEqual(ids((await getPlace(db, lower.id, owner)).path), [site.id, upper.id, lower.id]);
    assert.equal((await getPlace(db, upper.id, owner)).parent_id, null);
    assert.deepEqual((await listPlaceHistory(db, upper.id, owner)).map(event => event.action), ['create']);
  });

  await t.test('a move and archive of its new parent serialize, so exactly one can commit', async () => {
    const parent = await place('building', 'Concurrent destination');
    const child = await place('room', 'Concurrent child');
    const [move, archive] = await Promise.all([
      api(`/${child.id}`, { method: 'PATCH', body: { parentId: parent.id } }),
      api(`/${parent.id}/archive`, { method: 'POST', body: {} }),
    ]);
    const parentAfter = await getPlace(db, parent.id, owner);
    const childAfter = await getPlace(db, child.id, owner);
    if (move.status === 200) {
      expectError(archive, 409, 'PLACE_HAS_ACTIVE_CHILDREN');
      assert.equal(parentAfter.status, 'active');
      assert.equal(childAfter.parent_id, parent.id);
    } else {
      expectError(move, 409, 'PLACE_ARCHIVED');
      assert.equal(archive.status, 200);
      assert.equal(parentAfter.status, 'archived');
      assert.equal(childAfter.parent_id, null);
    }
  });

  await t.test('owners manage places, editors and read-only roles can list them, and demo access is sandbox-scoped', async () => {
    const input = { siteId: site.id, kind: 'room', name: 'Example role test' };
    const created = await api('', { method: 'POST', body: input });
    assert.equal(created.status, 201);
    const path = `/${created.body.id}`;
    for (const role of ['editor', 'viewer', 'verifier']) {
      assert.ok(ids(await list({ q: input.name }, role)).includes(created.body.id));
      expectError(await api('', { role, method: 'POST', body: input }), 403, 'FORBIDDEN');
      expectError(await api(path, { role, method: 'PATCH', body: { name: 'Denied rename' } }), 403, 'FORBIDDEN');
      expectError(await api(path, { role, method: 'PATCH', body: { parentId: building.id } }), 403, 'FORBIDDEN');
      expectError(await api(`${path}/archive`, { role, method: 'POST', body: {} }), 403, 'FORBIDDEN');
    }
    assert.equal((await api(path, { method: 'PATCH', body: { name: 'Owner rename' } })).status, 200);
    assert.equal((await api(`${path}/archive`, { method: 'POST', body: {} })).status, 200);
    assert.equal((await api(path)).body.status, 'archived');
    assert.equal((await api(path, { method: 'DELETE' })).status, 404);
    assert.equal((await api(path)).body.status, 'archived');

    const sandbox = await createSite(db, { code: randomUUID(), name: 'Example sandbox' }, { demoSandbox: true });
    await db.run('UPDATE users SET demo_sandbox = TRUE WHERE id = ?', users.viewer.id);
    await db.run('UPDATE site_members SET role = ? WHERE site_id = ? AND user_id = ?', DEMO_ROLE, site.id, users.viewer.id);
    await db.run('INSERT INTO site_members VALUES (?, ?, ?)', sandbox.id, users.viewer.id, DEMO_ROLE);
    const demo = { role: 'viewer' }; // The existing session now resolves to demo_user in the sandbox.
    const sandboxPlace = await api('', { ...demo, method: 'POST', body: { ...input, siteId: sandbox.id } });
    assert.equal(sandboxPlace.status, 201);
    assert.equal(sandboxPlace.body.site_id, sandbox.id);
    assert.deepEqual(ids(await list({ siteId: sandbox.id }, demo.role)), [sandboxPlace.body.id]);
    // The demo membership on the production site is outside the demo scope (F-22):
    // the answer is the one for a site that does not exist.
    expectError(await api('', { ...demo, method: 'POST', body: input }), 404, 'SITE_NOT_FOUND');
    expectError(await api(`/${floor.id}`, { ...demo, method: 'PATCH', body: { parentId: building.id } }), 404, 'SITE_NOT_FOUND');
    expectError(await api(`/${floor.id}/archive`, { ...demo, method: 'POST', body: {} }), 404, 'SITE_NOT_FOUND');
    expectError(await collection({}, demo.role), 404, 'SITE_NOT_FOUND');
  });
}

const pgEnabled = process.env.DB_DRIVER === 'pg' && Boolean(process.env.DATABASE_URL_TEST);
const pgSkip = !pgEnabled && 'Requires DB_DRIVER=pg and DATABASE_URL_TEST for a dedicated test database.';

test('C-01a place filters, hierarchy and roles on SQLite', {
  skip: process.env.DB_DRIVER === 'pg' && pgSkip,
}, async t => {
  const { openSqliteTestDb } = await import('./helpers/db.mjs');
  await checkPlaces(t, await openSqliteTestDb());
});

test('C-01a place filters, hierarchy and roles on PostgreSQL', { skip: pgSkip }, async t => {
  const { openTestDb } = await import('./helpers/db.mjs');
  await checkPlaces(t, await openTestDb());
});
