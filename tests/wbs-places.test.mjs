import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from '../server/http.mjs';
import { createSite } from '../server/repository.mjs';
import { createWbs, importWbs, updateWbs } from '../server/wbs.mjs';
import { createPlace, archivePlace, updatePlace } from '../server/places.mjs';
import { saveModuleAccess } from '../server/module-access.mjs';
import { applyFamily } from '../server/planning-import.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';
import { wbsDatabase, wbsSource } from './helpers/wbs.mjs';

function expectError(result, status, code) {
  assert.equal(result.status, status);
  assert.equal(result.body.code, code);
}

for (const driver of ['sqlite', 'pg']) test(`C-01i WBS–place mappings (${driver})`, async t => {
  const db = await wbsDatabase(t, driver);
  const site = await createSite(db, { code: 'SYN-MAIN', name: 'Synthetic mapping site' });
  const foreign = await createSite(db, { code: 'SYN-OTHER', name: 'Synthetic foreign site' });
  const { users, cookies } = await authFixture(db, site);
  const owner = users.owner;
  await db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'owner')", foreign.id, owner.id);
  const request = requestListener(createServer(db, { production: false, authBypassUser: '' }));
  const api = async (path, { role = 'owner', key, body } = {}) => {
    const { status, body: data } = await request(path, {
      method: body === undefined ? 'GET' : 'POST', body, cookie: cookies[role],
      headers: key ? { 'idempotency-key': key } : {},
    });
    return { status, body: data };
  };
  const wbs = (wbs_code, parent_id = null, at = site) =>
    createWbs(db, { site_id: at.id, wbs_code, parent_id, description: `Synthetic ${wbs_code}` }, owner);
  const place = (name, { kind = 'room', parentId = null, at = site } = {}) =>
    createPlace(db, { siteId: at.id, kind, name, parentId }, owner);
  const fromWbs = id => `/api/wbs/${id}/places`;
  const fromPlace = id => `/api/places/${id}/wbs`;
  const link = (node, location, input = {}, options) =>
    api(fromWbs(node.id), { ...options, body: { placeId: location.id, ...input } });
  const unlink = (node, id, input, options) => api(`${fromWbs(node.id)}/${id}/unlink`, { ...options, body: input });
  const read = async (path, options) => {
    const result = await api(path, options);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    return result.body;
  };

  const north = await place('North building', { kind: 'building' });
  const south = await place('South building', { kind: 'building' });
  const roomA = await place('Pump room', { parentId: north.id });
  const roomB = await place('Control room', { parentId: north.id });
  const foreignPlace = await place('Foreign room', { at: foreign });
  const parent = await wbs('SYN-PARENT');
  const first = await wbs('SYN-FIRST', parent.id);
  const second = await wbs('SYN-SECOND');
  const foreignWbs = await wbs('SYN-FOREIGN', null, foreign);
  let firstLink;
  const createKey = randomUUID(), unlinkKey = randomUUID();
  const createInput = { reason: 'Physical work coverage' };

  await t.test('links are explicit, many-to-many and filterable in both directions', async () => {
    assert.deepEqual(await read(fromWbs(first.id)), { links: [] });
    assert.deepEqual(await read(fromPlace(roomA.id)), { links: [] });
    const added = await link(first, roomA, createInput, { key: createKey });
    assert.equal(added.status, 201);
    firstLink = added.body;
    assert.deepEqual([firstLink.version, firstLink.active, firstLink.provenance, firstLink.created_by, firstLink.reason],
      [1, true, 'explicit', owner.id, createInput.reason]);
    assert.deepEqual(firstLink.recorded_path.map(entry => entry.id), [north.id, roomA.id]);
    assert.deepEqual(firstLink.place.path, firstLink.recorded_path);
    assert.equal((await link(first, roomB)).status, 201);
    assert.equal((await link(second, roomA)).status, 201);
    assert.equal((await link(second, roomB)).status, 201);
    expectError(await link(first, roomA), 409, 'WBS_PLACE_LINK_EXISTS');
    assert.deepEqual(await link(first, roomA, createInput, { key: createKey }), added);
    expectError(await link(first, roomB, createInput, { key: createKey }), 409, 'IDEMPOTENCY_KEY_REUSED');

    const links = (await read(fromWbs(first.id), { role: 'viewer' })).links;
    assert.deepEqual(new Set(links.map(row => row.place.id)), new Set([roomA.id, roomB.id]));
    assert.deepEqual(new Set((await read(fromPlace(roomA.id), { role: 'editor' })).links.map(row => row.wbs.id)),
      new Set([first.id, second.id]));
    const nodes = await read(`/api/wbs?site_id=${site.id}&place_id=${roomA.id}`);
    assert.deepEqual(new Set(nodes.map(row => row.id)), new Set([first.id, second.id]));
    assert.ok(nodes.every(row => !Object.hasOwn(row, 'children')));
    const places = await read(`/api/places?siteId=${site.id}&wbs_id=${first.id}`);
    assert.deepEqual(new Set(places.map(row => row.id)), new Set([roomA.id, roomB.id]));
    assert.equal(Number((await db.get('SELECT COUNT(*) AS total FROM wbs_place_links')).total), 4);
  });

  await t.test('database constraints reject duplicate active pairs and cross-site endpoints', async () => {
    const insert = ({ siteId = site.id, wbsId = first.id, placeId = roomA.id, version = 2,
      from = '2026-01-01T00:00:00.000Z', to = null, endedBy = null, endReason = null, provenance = 'explicit' } = {}) =>
      db.run(`INSERT INTO wbs_place_links
        (id, site_id, wbs_id, place_id, version, valid_from, valid_to, created_by, ended_by, end_reason, provenance, recorded_path)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]')`,
      randomUUID(), siteId, wbsId, placeId, version, from, to, owner.id, endedBy, endReason, provenance);
    const to = '2026-01-02T00:00:00.000Z';
    await assert.rejects(insert(), error => db.isUniqueViolation(error));
    await assert.rejects(insert({ version: 1, to, endedBy: owner.id, endReason: 'Synthetic end' }), error => db.isUniqueViolation(error));
    await assert.rejects(insert({ wbsId: foreignWbs.id }), /foreign key/i);
    await assert.rejects(insert({ placeId: foreignPlace.id }), /foreign key/i);
    await assert.rejects(insert({ version: 0 }), /check constraint/i);
    await assert.rejects(insert({ to }), /check constraint/i);
    await assert.rejects(insert({ to, from: to, endedBy: owner.id, endReason: 'Synthetic end' }), /check constraint/i);
    await assert.rejects(insert({ provenance: 'inferred' }), /check constraint/i);
    assert.equal(Number((await db.get('SELECT COUNT(*) AS total FROM wbs_place_links')).total), 4);
  });

  await t.test('concurrent writes leave one active row, with identical replay for the same key', async () => {
    const results = await Promise.all([link(first, south), link(first, south)]);
    assert.deepEqual(results.map(row => row.status).sort(), [201, 409]);
    expectError(results.find(row => row.status === 409), 409, 'WBS_PLACE_LINK_EXISTS');
    const key = randomUUID();
    const retries = await Promise.all([link(second, south, {}, { key }), link(second, south, {}, { key })]);
    assert.equal(retries[0].status, 201);
    assert.deepEqual(retries[0], retries[1]);
    const rows = await db.all('SELECT * FROM wbs_place_links WHERE place_id = ? AND valid_to IS NULL', south.id);
    assert.equal(rows.length, 2);
    assert.ok(rows.every(row => row.version === 1));
  });

  await t.test('membership, module grants and role checks cover reads, writes, replay and filters', async () => {
    for (const path of [fromWbs(first.id), fromPlace(roomA.id)]) {
      assert.equal((await api(path, { role: 'anonymous' })).status, 401);
      assert.equal((await api(path, { role: 'viewer' })).status, 200);
      assert.equal((await api(path, { role: 'editor' })).status, 200);
    }
    assert.equal((await link(first, north, {}, { role: 'anonymous' })).status, 401);
    for (const role of ['viewer', 'editor']) {
      expectError(await link(first, roomA, createInput, { role, key: createKey }), 403, 'FORBIDDEN');
      expectError(await link(first, north, {}, { role }), 403, 'FORBIDDEN');
      expectError(await unlink(first, firstLink.id, { reason: 'Denied' }, { role }), 403, 'FORBIDDEN');
    }
    const grant = allowed => saveModuleAccess(db, { siteId: site.id, memberId: users.verifier.id, module: 'wbs', allowed }, owner);
    await grant(false);
    for (const path of [fromWbs(first.id), fromPlace(roomA.id), `/api/wbs?site_id=${site.id}&place_id=${roomA.id}`,
      `/api/places?siteId=${site.id}&wbs_id=${first.id}`, `/api/audit?site_id=${site.id}&entity_type=wbs_place_link`]) {
      expectError(await api(path, { role: 'verifier' }), 403, 'MODULE_FORBIDDEN');
    }
    assert.ok((await read(`/api/places?siteId=${site.id}`, { role: 'verifier' })).length);
    const audit = await read(`/api/audit-events?site_id=${site.id}`, { role: 'verifier' });
    assert.ok(audit.length > 0 && !audit.some(event => event.entity_type === 'wbs_place_link'));
    await grant(true);

    expectError(await link(first, foreignPlace), 422, 'CROSS_SITE_REFERENCE');
    expectError(await link(foreignWbs, roomA), 422, 'CROSS_SITE_REFERENCE');
    expectError(await api(`/api/places?siteId=${site.id}&wbs_id=${foreignWbs.id}`), 422, 'CROSS_SITE_REFERENCE');
    expectError(await api(`/api/wbs?site_id=${site.id}&place_id=${foreignPlace.id}`), 422, 'CROSS_SITE_REFERENCE');
    assert.equal((await link(foreignWbs, foreignPlace)).status, 201);
    // No membership on the foreign site (F-22): the answer is the one for a site that does not exist.
    for (const path of [fromWbs(foreignWbs.id), fromPlace(foreignPlace.id)]) {
      expectError(await api(path, { role: 'viewer' }), 404, 'SITE_NOT_FOUND');
    }
    assert.equal(Number((await db.get('SELECT COUNT(*) AS total FROM wbs_place_links WHERE site_id = ?', foreign.id)).total), 1);
    expectError(await api(fromWbs(randomUUID())), 404, 'WBS_NOT_FOUND');
    expectError(await api(fromPlace(randomUUID())), 404, 'PLACE_NOT_FOUND');
    expectError(await link(first, { id: randomUUID() }), 404, 'REFERENCE_NOT_FOUND');
    expectError(await unlink(second, firstLink.id, { reason: 'Wrong WBS node' }), 404, 'WBS_PLACE_LINK_NOT_FOUND');
  });

  await t.test('both guards detect stale writes, unlink preserves history, and audit records the closed row', async () => {
    expectError(await unlink(first, firstLink.id, { reason: 'Obsolete', expectedLinkId: randomUUID() }), 409, 'WBS_PLACE_LINK_CHANGED');
    expectError(await unlink(first, firstLink.id, { reason: 'Obsolete', expectedVersion: 2 }), 409, 'WBS_PLACE_LINK_CHANGED');
    const endInput = { reason: 'Scope finished', expectedLinkId: firstLink.id, expectedVersion: 1 };
    const closed = await unlink(first, firstLink.id, endInput, { key: unlinkKey });
    assert.equal(closed.status, 200);
    assert.deepEqual([closed.body.id, closed.body.active, closed.body.ended_by, closed.body.end_reason],
      [firstLink.id, false, owner.id, 'Scope finished']);
    assert.ok(closed.body.valid_to > firstLink.valid_from);
    assert.deepEqual(await unlink(first, firstLink.id, endInput, { key: unlinkKey }), closed);
    expectError(await unlink(first, firstLink.id, { ...endInput, reason: 'Changed' }, { key: unlinkKey }), 409, 'IDEMPOTENCY_KEY_REUSED');
    expectError(await unlink(first, firstLink.id, { reason: 'Closed once' }), 409, 'WBS_PLACE_LINK_NOT_ACTIVE');
    expectError(await unlink(first, firstLink.id, endInput, { key: unlinkKey, role: 'editor' }), 403, 'FORBIDDEN');
    assert.deepEqual((await link(first, roomA, createInput, { key: createKey })).body, firstLink);
    assert.ok(!(await read(fromWbs(first.id))).links.some(row => row.id === firstLink.id));
    const historyPaths = [fromWbs(first.id), fromPlace(roomA.id)];
    for (const path of historyPaths) {
      assert.equal((await read(`${path}?include_history=1`)).links.find(row => row.id === firstLink.id).active, false);
      assert.ok((await read(`${path}?as_of=${firstLink.valid_from.replace('Z', '%2B00:00')}&include_history=1`))
        .links.some(row => row.id === firstLink.id));
      assert.ok(!(await read(`${path}?as_of=${closed.body.valid_to}`)).links.some(row => row.id === firstLink.id));
      expectError(await api(`${path}?as_of=2026-02-30T00:00:00Z`), 400, 'VALIDATION_ERROR');
    }

    const relinked = await link(first, roomA);
    assert.equal(relinked.status, 201);
    assert.equal(relinked.body.version, 2);
    assert.notEqual(relinked.body.id, firstLink.id);
    assert.ok(relinked.body.valid_from >= closed.body.valid_to);
    expectError(await unlink(first, firstLink.id, { reason: 'Wrong revision' }), 409, 'WBS_PLACE_LINK_NOT_ACTIVE');
    assert.ok((await read(fromWbs(first.id))).links.some(row => row.id === relinked.body.id));
    const events = await read(`/api/audit?site_id=${site.id}&entity_type=wbs_place_link&entity_id=${firstLink.id}`);
    assert.deepEqual(events.map(event => event.action), ['delete', 'create']);
    assert.ok(events.every(event => event.actor === owner.id && event.site_id === site.id));
    const [ended, created] = events.map(event => JSON.parse(event.changes));
    assert.equal(created.reason, createInput.reason);
    assert.equal(created.place_id, roomA.id);
    assert.equal(created.wbs_id, first.id);
    assert.equal(ended.id, firstLink.id);
    assert.equal(ended.valid_to, closed.body.valid_to);
    assert.equal(ended.ended_by, owner.id);
    assert.equal(ended.note, endInput.reason);
    assert.equal(ended.end_reason, endInput.reason);
  });

  await t.test('renames and moves retain link identity, with current and recorded paths distinct', async () => {
    const initial = (await read(fromWbs(first.id))).links.find(row => row.place_id === roomA.id);
    await updatePlace(db, roomA.id, { parentId: south.id, name: 'Renamed pump room' }, owner);
    const renamed = await updateWbs(db, first.id, { parent_id: null, description: 'Renamed work' }, owner);
    assert.equal(renamed.id, first.id);
    assert.equal(renamed.parent_id, null);
    const current = (await read(fromWbs(first.id))).links.find(row => row.place_id === roomA.id);
    assert.deepEqual([current.id, current.version, current.recorded_path], [initial.id, initial.version, initial.recorded_path]);
    assert.deepEqual(current.place.path.map(entry => entry.name), ['South building', 'Renamed pump room']);
    assert.equal(current.place.name, 'Renamed pump room');
    const reverse = (await read(fromPlace(roomA.id))).links.find(row => row.wbs_id === first.id);
    assert.equal(reverse.wbs.description, 'Renamed work');
    // Moving a native node below a new parent exposes the effective level, not only its source level.
    await updateWbs(db, second.id, { parent_id: parent.id }, owner);
    assert.equal((await read(fromPlace(roomA.id))).links.find(row => row.wbs_id === second.id).wbs.level, parent.level + 1);
  });

  await t.test('archived and missing endpoints block new links while explicit unlink stays available', async () => {
    await archivePlace(db, roomA.id, { reason: 'Room retired' }, owner);
    expectError(await link(parent, roomA), 409, 'PLACE_ARCHIVED');
    const archived = (await read(fromWbs(first.id))).links.find(row => row.place_id === roomA.id);
    assert.ok(archived.active && archived.place.archived_at);
    assert.ok((await read(fromPlace(roomA.id))).links.some(row => row.id === archived.id));
    await updateWbs(db, first.id, { archived: true }, owner);
    expectError(await link(first, north), 409, 'WBS_NOT_LINKABLE');
    assert.ok((await read(fromPlace(roomA.id))).links.find(row => row.id === archived.id).wbs.archived_at);
    assert.equal((await unlink(first, archived.id, { reason: 'Retired mapping' })).status, 200);
    assert.ok((await read(`${fromWbs(first.id)}?include_history=1`)).links.some(row => row.id === archived.id && !row.active));
  });

  await t.test('reimport preserves source snapshots and link revisions through removal and return', async () => {
    const source = await wbsSource(db, site, [
      { wbs_code: 'IMPORT-A', level: 0, description: 'Source work' },
      { wbs_code: 'IMPORT-B', level: 0, description: 'Other source work' },
    ]);
    await importWbs(db, site.id, owner);
    const node = await db.get('SELECT * FROM project_structure WHERE site_id = ? AND wbs_code = ?', site.id, 'IMPORT-A');
    const saved = await link(node, roomB);
    assert.equal(saved.status, 201);
    const persisted = () => db.all('SELECT * FROM wbs_place_links WHERE wbs_id = ? ORDER BY version', node.id);
    const raw = batch => db.all('SELECT * FROM source_snapshot.time_schedule WHERE _batch_id = ? ORDER BY _source_row', batch.batchId);
    const original = await raw(source);
    const rows = await persisted();
    const promote = async input => {
      const batch = await wbsSource(db, site, input, { scopeId: source.scopeId });
      const snapshot = await raw(batch);
      await importWbs(db, site.id, owner);
      assert.deepEqual(await raw(batch), snapshot);
      assert.deepEqual(await persisted(), rows);
    };
    await promote([{ ...source.rows[0], description: 'Updated source work' }, source.rows[1]]);
    assert.equal((await read(fromPlace(roomB.id))).links.find(row => row.id === saved.body.id).wbs.description, 'Updated source work');
    await promote([source.rows[1]]);
    assert.equal((await read(fromPlace(roomB.id))).links.find(row => row.id === saved.body.id).wbs.missing_from_source, true);
    assert.equal((await read(fromWbs(node.id))).links[0].id, saved.body.id);
    expectError(await link(node, north), 409, 'WBS_NOT_LINKABLE');
    await promote(source.rows);
    assert.equal((await read(fromPlace(roomB.id))).links.find(row => row.id === saved.body.id).wbs.missing_from_source, false);
    assert.equal((await link(node, north)).status, 201);
    assert.deepEqual(await raw(source), original);
  });

  await t.test('mapping leaves existing task WBS, task locations, progress and asset positions intact', async () => {
    // Build independent synthetic records through their existing entry points before taking the snapshots.
    const asset = await api('/api/assets', { body: { siteId: site.id, name: 'Synthetic pump', tag: 'SYN-PUMP',
      category: 'synthetic', placeId: roomB.id, validFrom: '2026-01-01T00:00:00.000Z' } });
    assert.equal(asset.status, 201);
    const task = await api('/api/tasks', { body: { siteId: site.id, title: 'Synthetic work order',
      area: 'Independent task area', executor: 'Synthetic crew', verifier: 'Synthetic checker',
      wbsId: second.id, placeId: roomB.id, assetId: asset.body.id } });
    assert.equal(task.status, 201);
    await applyFamily(db, { siteId: site.id, family: 'site_progress_items', user: owner,
      rows: [{ key: 'synthetic-progress', values: { description: 'Synthetic progress work', progress_pct: 38 },
        source_row: 2, identity_state: 'observed' }] });
    const tables = ['tasks', 'task_locations', 'site_progress_items', 'assets', 'asset_positions'];
    const snapshot = () => Promise.all(tables.map(table => db.all(`SELECT * FROM ${table} WHERE site_id = ?`, site.id)));
    const baseline = await snapshot();
    assert.ok(baseline.every(rows => rows.length === 1));
    assert.equal(baseline[0][0].wbs_id, second.id);
    assert.equal(Number(baseline[2][0].progress_pct), 38);
    const saved = await link(second, north);
    assert.equal(saved.status, 201);
    assert.equal((await unlink(second, saved.body.id, { reason: 'Independent mapping withdrawn' })).status, 200);
    assert.deepEqual(await snapshot(), baseline);
  });

  await t.test('demo sessions can manage links within their sandbox and cannot reach another site', async () => {
    const sandbox = await createSite(db, { code: 'SYN-DEMO', name: 'Synthetic demo site' }, { demoSandbox: true });
    const secondSandbox = await createSite(db, { code: 'SYN-DEMO-2', name: 'Second synthetic demo site' }, { demoSandbox: true });
    for (const at of [sandbox, secondSandbox]) {
      await db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'owner')", at.id, owner.id);
    }
    const demoNode = await wbs('DEMO-WORK', null, sandbox);
    const demoRoom = await place('Demo room', { at: sandbox });
    const parallelNode = await wbs('OTHER-DEMO-WORK', null, secondSandbox);
    const parallelRoom = await place('Other demo room', { at: secondSandbox });
    const demo = users.viewer, parallelDemo = users.editor;
    for (const [user, at] of [[demo, sandbox], [parallelDemo, secondSandbox]]) {
      await db.run('UPDATE users SET demo_sandbox = TRUE WHERE id = ?', user.id);
      await db.run("UPDATE site_members SET role = 'demo_user' WHERE site_id = ? AND user_id = ?", site.id, user.id);
      await db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'demo_user')", at.id, user.id);
    }
    const key = randomUUID();
    const saved = await link(demoNode, demoRoom, {}, { key, role: 'viewer' });
    assert.equal(saved.status, 201);
    assert.equal(saved.body.created_by, demo.id);
    expectError(await link(parallelNode, parallelRoom, {}, { key, role: 'editor' }), 409, 'IDEMPOTENCY_KEY_REUSED');
    // No membership on the second sandbox (F-22): the answer is the one for a site that does not exist.
    expectError(await link(parallelNode, parallelRoom, {}, { role: 'viewer' }), 404, 'SITE_NOT_FOUND');
    expectError(await link(demoNode, parallelRoom, {}, { role: 'viewer' }), 404, 'REFERENCE_NOT_FOUND');
    // The demo viewer has no visible membership on any of these sites (F-22):
    // the answer is the one for a site that does not exist.
    for (const path of [fromWbs(first.id), fromPlace(roomB.id), fromWbs(parallelNode.id), fromPlace(parallelRoom.id)]) {
      expectError(await api(path, { role: 'viewer' }), 404, 'SITE_NOT_FOUND');
    }
    assert.equal((await unlink(demoNode, saved.body.id, { reason: 'Demo unlink' }, { role: 'viewer' })).status, 200);
  });

  await t.test('link and unlink accept only the explicit request fields', async () => {
    for (const input of [{ provenance: 'explicit' }, { reason: null }, { reason: '  ' }, { reason: 'x'.repeat(2001) }]) {
      expectError(await link(second, north, input), 400, 'VALIDATION_ERROR');
    }
    expectError(await link(second, { id: 'bad-id' }), 400, 'VALIDATION_ERROR');
    expectError(await link(second, north, {}, { key: 'bad-key' }), 400, 'VALIDATION_ERROR');
    const active = (await read(fromWbs(second.id))).links[0];
    for (const input of [{}, { reason: '  ' }, { reason: 'Close', expectedVersion: 0 }, { reason: 'Close', expectedLinkId: 'invalid' },
      { reason: 'Close', siteId: site.id }]) {
      expectError(await unlink(second, active.id, input), 400, 'VALIDATION_ERROR');
    }
  });
});
