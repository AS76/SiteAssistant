import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { archiveAsset, createAsset, installAsset } from '../server/assets.mjs';
import { createServer } from '../server/http.mjs';
import { saveModuleAccess } from '../server/module-access.mjs';
import { archivePlace, createPlace, updatePlace } from '../server/places.mjs';
import { createSite } from '../server/repository.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';

const start = '2024-02-01T10:00:00.000Z';
const installation = '2024-02-02T12:34:56.789Z';

async function checkInstallation(t, { db, close }) {
  t.after(close);
  const newSite = name => createSite(db, { code: randomUUID(), name });
  const site = await newSite('Example site');
  const other = await newSite('Other example site');
  const { users, cookies } = await authFixture(db, site);
  const owner = users.owner;
  await db.run("INSERT INTO site_members VALUES (?, ?, 'owner')", other.id, owner.id);
  const place = (name, siteId = site.id) => createPlace(db, { siteId, name, kind: 'room' }, owner);
  const asset = (tag, extra = {}) => createAsset(db, { siteId: site.id, name: tag, tag, category: 'pump', ...extra }, owner);
  const origin = await place('Original room');
  const destination = await place('Destination room');
  const foreign = await place('Other example room', other.id);

  const request = requestListener(createServer(db));
  const api = async (path, { role = 'owner', key, ...options } = {}) => {
    const { status, body } = await request(`/api/assets${path}`, {
      ...options, cookie: cookies[role], headers: key === undefined ? {} : { 'idempotency-key': key },
    });
    return { status, body };
  };
  const install = (id, body, { key = randomUUID(), ...options } = {}) =>
    api(`/${id}/install`, { ...options, method: 'POST', body, key });
  const detail = async (id, role) => {
    const result = await api(`/${id}`, { role });
    assert.equal(result.status, 200);
    return result.body;
  };
  const positions = async (id, role) => {
    const result = await api(`/${id}/positions`, { role });
    assert.equal(result.status, 200);
    return result.body;
  };
  const audit = id => db.all(`SELECT action, changes FROM audit_events WHERE site_id = ?
    AND entity_type = 'asset' AND entity_id = ? ORDER BY at, id`, site.id, id);
  const assertError = (result, status, code) => {
    assert.equal(result.status, status);
    assert.equal(result.body.code, code);
  };
  const input = { placeId: destination.id, effectiveAt: installation, reason: 'Synthetic installation' };

  await t.test('one installation moves the asset, records the explicit timestamp and survives concurrent replay and archival', async () => {
    const record = await asset('SYN-MOVE', { placeId: origin.id, validFrom: start });
    await updatePlace(db, origin.id, { name: 'Renamed room' }, owner);
    const key = randomUUID();
    const [saved, replay] = await Promise.all([install(record.id, input, { key }), install(record.id, input, { key })]);
    assert.equal(saved.status, 200);
    assert.equal(saved.body.status, 'installed');
    assert.equal(saved.body.installed_on, installation.slice(0, 10));
    assert.deepEqual(replay, saved);
    assert.deepEqual(await install(record.id, { reason: input.reason, effectiveAt: installation, placeId: destination.id }, { key }), saved);
    assertError(await install(record.id, { ...input, placeId: origin.id }, { key }), 409, 'IDEMPOTENCY_KEY_REUSED');
    assertError(await install(record.id, input), 422, 'ASSET_STATUS_TRANSITION');

    const installed = await detail(record.id, 'viewer');
    assert.equal(installed.currentPosition.place_id, destination.id);
    assert.equal(installed.currentPosition.valid_from, installation);
    assert.deepEqual(installed.statusHistory.map(({ from, to, effectiveAt }) => [from, to, effectiveAt]),
      [[null, 'planned', null], ['planned', 'installed', installation]]);
    const history = await positions(record.id, 'verifier');
    assert.deepEqual(history.map(row => [row.place_id, row.valid_from, row.valid_to]),
      [[origin.id, start, installation], [destination.id, installation, null]]);
    assert.equal(JSON.parse(history[0].recorded_path).at(-1).name, 'Original room');
    assert.equal(history[1].reason, input.reason);
    const events = (await audit(record.id)).filter(event => event.action === 'update');
    assert.equal(events.length, 1);
    const changes = JSON.parse(events[0].changes);
    assert.deepEqual(changes.status, { from: 'planned', to: 'installed' });
    assert.deepEqual(changes.place_id, { from: origin.id, to: destination.id });

    const archived = await archiveAsset(db, record.id, { reason: 'Synthetic archiving' }, owner);
    assert.equal(archived.status, 'installed');
    assert.equal(archived.tag, record.tag);
    const archivedDetail = await detail(record.id, 'viewer');
    assert.equal(archivedDetail.currentPosition, null);
    assert.deepEqual(archivedDetail.statusHistory, installed.statusHistory);
    assert.deepEqual(await positions(record.id, 'viewer'), [history[0], { ...history[1], valid_to: archived.archived_at }]);
    assert.deepEqual(await install(record.id, input, { key }), saved);
    assertError(await install(record.id, input), 409, 'ASSET_ARCHIVED');
    assert.equal((await api(`?siteId=${site.id}`)).body.some(row => row.id === record.id), false);
    const at = await api(`?siteId=${site.id}&includeArchived=1&asOf=${installation}`, { role: 'viewer' });
    assert.equal(at.body.find(row => row.id === record.id).place_id, destination.id);
    assert.equal((await audit(record.id)).length, 3);
  });

  await t.test('installation opens a position or retains the existing interval for the selected place', async () => {
    const unpositioned = await asset('SYN-OPEN');
    assert.equal((await install(unpositioned.id, input)).status, 200);
    assert.deepEqual((await positions(unpositioned.id)).map(row => [row.place_id, row.valid_from, row.valid_to]),
      [[destination.id, installation, null]]);

    const positioned = await asset('SYN-KEEP', { placeId: destination.id, validFrom: start });
    const before = await positions(positioned.id);
    assert.equal((await install(positioned.id, input)).status, 200);
    assert.deepEqual(await positions(positioned.id), before);
    assert.equal((await detail(positioned.id)).statusHistory.at(-1).effectiveAt, installation);
  });

  await t.test('concurrent installations with different keys commit only one destination', async () => {
    const record = await asset('SYN-RACE');
    const places = [destination, origin];
    const results = await Promise.all(places.map(place => install(record.id, { ...input, placeId: place.id })));
    assert.deepEqual(results.map(result => result.status).sort(), [200, 422]);
    const winner = results.findIndex(result => result.status === 200);
    assertError(results[1 - winner], 422, 'ASSET_STATUS_TRANSITION');
    const history = await positions(record.id);
    assert.deepEqual(history.map(row => [row.place_id, row.valid_from, row.valid_to]), [[places[winner].id, installation, null]]);
    assert.equal((await audit(record.id)).length, 2);
  });

  await t.test('invalid dates, destinations and keys leave state, intervals and audit intact', async () => {
    const record = await asset('SYN-INVALID', { placeId: origin.id, validFrom: start });
    const inactive = await place('Archived room');
    await archivePlace(db, inactive.id, {}, owner);
    const before = await detail(record.id);
    const intervals = await positions(record.id);
    const events = await audit(record.id);
    const cases = [
      [{ effectiveAt: undefined }, 400, 'VALIDATION_ERROR'],
      [{ effectiveAt: '2024-02-30T12:34:56.789Z' }, 400, 'VALIDATION_ERROR'],
      [{ placeId: undefined }, 400, 'VALIDATION_ERROR'],
      [{ effectiveAt: '9999-01-01T00:00:00.000Z' }, 422, 'POSITION_IN_FUTURE'],
      [{ effectiveAt: start }, 409, 'POSITION_TIME_CONFLICT'],
      [{ placeId: origin.id, effectiveAt: '2024-02-01T09:59:59.999Z' }, 409, 'POSITION_TIME_CONFLICT'],
      [{ placeId: foreign.id }, 422, 'CROSS_SITE_REFERENCE'],
      [{ placeId: inactive.id }, 409, 'PLACE_ARCHIVED'],
      [{ placeId: randomUUID() }, 404, 'REFERENCE_NOT_FOUND'],
    ];
    for (const [fields, status, code] of cases) assertError(await install(record.id, { ...input, ...fields }), status, code);
    assertError(await api(`/${record.id}/install`, { method: 'POST', body: input }), 400, 'VALIDATION_ERROR');
    assertError(await install(record.id, input, { key: 'invalid' }), 400, 'VALIDATION_ERROR');
    assert.deepEqual(await detail(record.id), before);
    assert.deepEqual(await positions(record.id), intervals);
    assert.deepEqual(await audit(record.id), events);
  });

  await t.test('a failure after the audit rolls back both changes and the replay reservation', async () => {
    const record = await asset('SYN-ROLLBACK', { placeId: origin.id, validFrom: start });
    const before = await detail(record.id);
    const intervals = await positions(record.id);
    const events = await audit(record.id);
    const key = randomUUID();
    const interrupted = {
      get: db.get.bind(db),
      isUniqueViolation: db.isUniqueViolation.bind(db),
      transaction: write => db.transaction(tx => write({ ...tx, run: async (sql, ...params) => {
        if (sql.startsWith('UPDATE idempotency_keys SET body')) {
          assert.equal((await tx.get('SELECT status FROM assets WHERE id = ?', record.id)).status, 'installed');
          assert.equal((await tx.get('SELECT place_id FROM asset_positions WHERE asset_id = ? AND valid_to IS NULL', record.id)).place_id,
            destination.id);
          assert.ok(await tx.get("SELECT id FROM audit_events WHERE entity_type = 'asset' AND entity_id = ? AND action = 'update'", record.id));
          throw new Error('Synthetic storage failure');
        }
        return tx.run(sql, ...params);
      } })),
    };
    await assert.rejects(installAsset(interrupted, record.id, input, owner, key), /Synthetic storage failure/);
    assert.deepEqual(await detail(record.id), before);
    assert.deepEqual(await positions(record.id), intervals);
    assert.deepEqual(await audit(record.id), events);
    assert.equal(await db.get('SELECT key FROM idempotency_keys WHERE key = ?', key), undefined);
    assert.equal((await install(record.id, input, { key })).status, 200);
  });

  await t.test('asset mutation and replay enforce editor permission and sandbox membership', async () => {
    const record = await asset('SYN-ROLES');
    const key = randomUUID();
    const editor = { role: 'editor', key };
    const grant = allowed => saveModuleAccess(db, { siteId: site.id, memberId: users.editor.id, module: 'assets_write', allowed }, owner);
    for (const role of ['viewer', 'verifier']) {
      assert.equal((await detail(record.id, role)).status, 'planned');
      assertError(await install(record.id, input, { role, key }), 403, 'FORBIDDEN');
    }
    await grant(false);
    assertError(await install(record.id, input, editor), 403, 'MODULE_FORBIDDEN');
    assertError(await api(`/${record.id}/move`, { role: 'editor', method: 'POST', body: { placeId: destination.id } }), 403, 'MODULE_FORBIDDEN');
    await grant(true);
    assert.equal((await install(record.id, input, editor)).status, 200);
    await grant(false);
    assertError(await install(record.id, input, editor), 403, 'MODULE_FORBIDDEN');
    assertError(await install(record.id, input, { role: 'viewer', key }), 403, 'FORBIDDEN');

    const sandbox = await createSite(db, { code: randomUUID(), name: 'Example sandbox' }, { demoSandbox: true });
    await db.run("INSERT INTO site_members VALUES (?, ?, 'owner')", sandbox.id, owner.id);
    await db.run('UPDATE users SET demo_sandbox = TRUE WHERE id = ?', users.viewer.id);
    await db.run("UPDATE site_members SET role = 'demo_user' WHERE site_id = ? AND user_id = ?", site.id, users.viewer.id);
    await db.run("INSERT INTO site_members VALUES (?, ?, 'demo_user')", sandbox.id, users.viewer.id);
    const sandboxRoom = await place('Sandbox room', sandbox.id);
    const demoRecord = await asset('SYN-DEMO', { siteId: sandbox.id });
    const ordinary = await asset('SYN-ORDINARY');
    // The demo membership on the production site is outside the demo scope (F-22):
    // the answer is the one for a site that does not exist.
    assertError(await install(ordinary.id, input, { role: 'viewer' }), 404, 'SITE_NOT_FOUND');
    assert.equal((await detail(ordinary.id)).status, 'planned');
    assert.equal((await install(demoRecord.id, { ...input, placeId: sandboxRoom.id }, { role: 'viewer' })).status, 200);
  });
}

const pgSkip = !(process.env.DB_DRIVER === 'pg' && process.env.DATABASE_URL_TEST) &&
  'Requires DB_DRIVER=pg and DATABASE_URL_TEST for a dedicated test database.';

test('C-01c asset installation on SQLite', { skip: process.env.DB_DRIVER === 'pg' && pgSkip }, async t => {
  const { openSqliteTestDb } = await import('./helpers/db.mjs');
  await checkInstallation(t, await openSqliteTestDb());
});

test('C-01c asset installation on PostgreSQL', { skip: pgSkip, timeout: 30000 }, async t => {
  const { openTestDb } = await import('./helpers/db.mjs');
  await checkInstallation(t, await openTestDb());
});
