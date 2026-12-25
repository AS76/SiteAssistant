import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { archiveAsset, createAsset, installAsset, replaceAsset } from '../server/assets.mjs';
import { createServer } from '../server/http.mjs';
import { saveModuleAccess } from '../server/module-access.mjs';
import { createPlace } from '../server/places.mjs';
import { createSite } from '../server/repository.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';

const start = '2024-02-01T10:00:00.000Z';
const effectiveAt = '2024-02-02T12:34:56.789Z';
const reason = 'Synthetic replacement';

async function checkReplacement(t, { db, close }) {
  t.after(close);
  const newSite = (name, options) => createSite(db, { code: randomUUID(), name }, options);
  const site = await newSite('Example site');
  const other = await newSite('Other example site');
  const { users, cookies } = await authFixture(db, site);
  const owner = users.owner;
  await db.run("INSERT INTO site_members VALUES (?, ?, 'owner')", other.id, owner.id);
  const room = siteId => createPlace(db, { siteId, kind: 'room', name: 'Example room' }, owner);
  const origin = await room(site.id);
  const asset = (tag, extra = {}) => createAsset(db, { siteId: site.id, name: tag, tag, category: 'pump', ...extra }, owner);
  const installed = (tag, extra) => asset(tag, { status: 'installed', installedOn: start.slice(0, 10),
    placeId: origin.id, validFrom: start, serialNumber: `SERIAL-${tag}`, ...extra });

  const request = requestListener(createServer(db));
  const api = async (path, { role = 'owner', key, ...options } = {}) => {
    const { status, body } = await request(`/api/assets${path}`, {
      ...options, cookie: cookies[role], headers: key === undefined ? {} : { 'idempotency-key': key },
    });
    return { status, body };
  };
  const replace = (id, body, { key = randomUUID(), ...options } = {}) =>
    api(`/${id}/replace`, { ...options, method: 'POST', body, key });
  const propose = (id, role) => api(`/${id}/tag-transfer-proposal`, { role, method: 'POST', body: {} });
  const archive = (id, body = {}, { key, ...options } = {}) =>
    api(`/${id}/archive`, { ...options, method: 'POST', body, key });
  const read = async (path, role) => {
    const result = await api(path, { role });
    assert.equal(result.status, 200);
    return result.body;
  };
  const detail = (id, role) => read(`/${id}`, role);
  const positions = (id, role) => read(`/${id}/positions`, role);
  const audit = id => db.all(`SELECT action, changes FROM audit_events
    WHERE entity_type = 'asset' AND entity_id = ? ORDER BY at, id`, id);
  const assertError = (result, status, code) => {
    assert.equal(result.status, status);
    assert.equal(result.body.code, code);
  };

  await t.test('links two existing records and closes the old position once, with historical reads and a separate proposal', async () => {
    const outgoing = await installed('SYN-OUT');
    const incoming = await asset('SYN-IN', { serialNumber: 'SERIAL-SYN-IN' });
    const input = { successorId: incoming.id, effectiveAt, reason };
    const key = randomUUID();
    const [saved, replay] = await Promise.all([replace(outgoing.id, input, { key }), replace(outgoing.id, input, { key })]);
    assert.equal(saved.status, 200);
    assert.equal(saved.body.status, 'replaced');
    assert.equal(saved.body.serial_number, outgoing.serial_number);
    assert.equal(saved.body.successorId, incoming.id);
    assert.equal(saved.body.effectiveAt, effectiveAt);
    assert.deepEqual(replay, saved);
    assertError(await replace(outgoing.id, { ...input, reason: 'Different reason' }, { key }), 409, 'IDEMPOTENCY_KEY_REUSED');
    assertError(await replace(outgoing.id, input), 422, 'ASSET_STATUS_TRANSITION');

    const oldRecord = await detail(outgoing.id, 'viewer');
    const newRecord = await detail(incoming.id, 'verifier');
    assert.equal(oldRecord.currentPosition, null);
    assert.equal(oldRecord.serial_number, outgoing.serial_number);
    assert.equal(newRecord.serial_number, incoming.serial_number);
    assert.deepEqual(oldRecord.successor, { id: incoming.id, tag: incoming.tag, name: incoming.name,
      effectiveAt, reason, tagTransferProposal: null });
    assert.deepEqual(newRecord.predecessor, { id: outgoing.id, tag: outgoing.tag, name: outgoing.name,
      effectiveAt, reason, tagTransferProposal: null });
    assert.equal(oldRecord.predecessor, null);
    assert.equal(newRecord.successor, null);
    assert.equal(newRecord.status, 'planned');
    assert.deepEqual(await positions(incoming.id), []);
    const history = await positions(outgoing.id, 'verifier');
    assert.deepEqual(history.map(row => [row.place_id, row.valid_from, row.valid_to]), [[origin.id, start, effectiveAt]]);
    assert.equal(oldRecord.statusHistory.at(-1).effectiveAt, effectiveAt);
    assert.equal((await audit(outgoing.id)).length, 2);
    assert.deepEqual((await read(`?siteId=${site.id}`)).map(row => row.id).sort(), [outgoing.id, incoming.id].sort());

    assertError(await propose(outgoing.id, 'viewer'), 403, 'FORBIDDEN');
    assertError(await propose(incoming.id), 409, 'ASSET_REPLACEMENT_REQUIRED');
    const proposal = await propose(outgoing.id);
    assert.equal(proposal.status, 200);
    assert.equal(proposal.body.status, 'pending');
    assert.equal(proposal.body.tag, outgoing.tag);
    assert.deepEqual(await propose(outgoing.id), proposal);
    const beforeArchive = await detail(outgoing.id);
    const proposedSuccessor = await detail(incoming.id);
    assert.deepEqual(beforeArchive.successor.tagTransferProposal, proposal.body);
    assert.deepEqual(proposedSuccessor.predecessor.tagTransferProposal, proposal.body);
    assert.equal(beforeArchive.tag, outgoing.tag);
    assert.equal(proposedSuccessor.tag, incoming.tag);
    assert.equal((await audit(outgoing.id)).length, 3);
    await archiveAsset(db, outgoing.id, {}, owner);
    assert.deepEqual((await detail(outgoing.id, 'viewer')).successor,
      { ...beforeArchive.successor, tag: outgoing.tag, tagTransferProposal: null });
    assert.deepEqual((await detail(incoming.id, 'viewer')).predecessor,
      { ...proposedSuccessor.predecessor, tagTransferProposal: null });
    assert.equal((await detail(incoming.id, 'viewer')).tag, outgoing.tag);
    assert.deepEqual(await positions(outgoing.id), history);
    assert.deepEqual(await replace(outgoing.id, input, { key }), saved);
  });

  await t.test('transfers the proposed tag on archival and consumes the proposal with successor audit', async () => {
    const outgoing = await installed('SYN-TAG-OUT');
    const incoming = await asset('SYN-TAG-IN');
    assert.equal((await replace(outgoing.id, { successorId: incoming.id, effectiveAt, reason })).status, 200);
    assert.equal((await propose(outgoing.id)).status, 200);
    const history = await positions(outgoing.id);

    assert.equal((await archive(outgoing.id)).status, 200);
    const transferred = await detail(incoming.id);
    assert.equal(transferred.tag, outgoing.tag);
    assert.equal(transferred.predecessor.tagTransferProposal, null);
    assert.equal((await detail(outgoing.id)).successor.tagTransferProposal, null);
    assert.equal((await detail(outgoing.id)).tag, outgoing.tag);
    const tagEvents = (await audit(incoming.id)).filter(event => event.action === 'update' && JSON.parse(event.changes).tag);
    assert.equal(tagEvents.length, 1);
    const transfer = JSON.parse(tagEvents[0].changes);
    assert.deepEqual(transfer.tag, { from: incoming.tag, to: outgoing.tag });
    assert.deepEqual(await positions(outgoing.id), history);
  });

  await t.test('applies the proposed tag recorded at proposal time, not a later edit, and consumes the stale proposal', async () => {
    const outgoing = await installed('SYN-STALE-A');
    const incoming = await asset('SYN-STALE-IN');
    assert.equal((await replace(outgoing.id, { successorId: incoming.id, effectiveAt, reason })).status, 200);
    assert.equal((await propose(outgoing.id)).status, 200);
    // Edit the predecessor tag after the proposal was recorded.
    const edited = await api(`/${outgoing.id}`, { method: 'PATCH', key: randomUUID(),
      body: { revision: (await detail(outgoing.id)).revision, tag: 'SYN-STALE-B' } });
    assert.equal(edited.status, 200);
    assert.equal(edited.body.tag, 'SYN-STALE-B');

    assert.equal((await archive(outgoing.id)).status, 200);
    const successor = await detail(incoming.id);
    // The tag captured in the proposal was SYN-STALE-A; the later SYN-STALE-B edit must not transfer.
    assert.equal(successor.tag, 'SYN-STALE-A');
    assert.equal(successor.predecessor.tagTransferProposal, null);
  });

  await t.test('does not transfer a tag or add successor events without a proposal', async () => {
    const outgoing = await installed('SYN-NO-PROPOSAL-OUT');
    const incoming = await asset('SYN-NO-PROPOSAL-IN');
    assert.equal((await replace(outgoing.id, { successorId: incoming.id, effectiveAt, reason })).status, 200);
    const before = await detail(incoming.id);
    const events = await audit(incoming.id);

    assert.equal((await archive(outgoing.id)).status, 200);
    assert.deepEqual(await detail(incoming.id), before);
    assert.deepEqual(await audit(incoming.id), events);
  });

  await t.test('rolls back archival and the proposal when another active asset takes the tag', async () => {
    const outgoing = await installed('SYN-CONFLICT-OUT');
    const incoming = await asset('SYN-CONFLICT-IN');
    const occupant = await asset('SYN-CONFLICT-THIRD');
    assert.equal((await replace(outgoing.id, { successorId: incoming.id, effectiveAt, reason })).status, 200);
    assert.equal((await propose(outgoing.id)).status, 200);
    const before = await detail(outgoing.id);
    const beforeSuccessor = await detail(incoming.id);
    const beforeOccupant = await detail(occupant.id);
    const history = await positions(outgoing.id);
    const predecessorEvents = await audit(outgoing.id);
    const successorEvents = await audit(incoming.id);
    let injected = false;
    const conflictingDb = {
      get: db.get.bind(db),
      isUniqueViolation: db.isUniqueViolation.bind(db),
      transaction: write => db.transaction(tx => write({ ...tx, get: async (sql, ...params) => {
        const row = await tx.get(sql, ...params);
        if (!injected && sql.startsWith('UPDATE assets SET archived_at')) {
          injected = true;
          await tx.run('UPDATE assets SET tag = ? WHERE id = ?', outgoing.tag, occupant.id);
        }
        return row;
      } })),
    };
    const key = randomUUID();
    await assert.rejects(archiveAsset(conflictingDb, outgoing.id, {}, owner, key), error => {
      assert.equal(error.status, 409);
      assert.equal(error.code, 'DUPLICATE_ASSET_TAG');
      return true;
    });

    assert.deepEqual(await detail(outgoing.id), before);
    assert.deepEqual(await detail(incoming.id), beforeSuccessor);
    assert.deepEqual(await detail(occupant.id), beforeOccupant);
    assert.deepEqual(await positions(outgoing.id), history);
    assert.deepEqual(await audit(outgoing.id), predecessorEvents);
    assert.deepEqual(await audit(incoming.id), successorEvents);
    assert.equal(await db.get('SELECT key FROM idempotency_keys WHERE key = ?', key), undefined);
  });

  await t.test('replays archival without a second tag transfer or successor audit', async () => {
    const outgoing = await installed('SYN-REPLAY-OUT');
    const incoming = await asset('SYN-REPLAY-IN');
    assert.equal((await replace(outgoing.id, { successorId: incoming.id, effectiveAt, reason })).status, 200);
    assert.equal((await propose(outgoing.id)).status, 200);
    const key = randomUUID();
    const saved = await archive(outgoing.id, {}, { key });
    assert.equal(saved.status, 200);
    const transferred = await detail(incoming.id);
    const events = await audit(incoming.id);
    assert.equal(transferred.tag, outgoing.tag);
    assert.equal(events.filter(event => event.action === 'update' && JSON.parse(event.changes).tag).length, 1);

    assert.deepEqual(await archive(outgoing.id, {}, { key }), saved);
    assert.deepEqual(await detail(incoming.id), transferred);
    assert.deepEqual(await audit(incoming.id), events);
  });

  await t.test('leaves the proposal intact when the successor is already archived', async () => {
    const outgoing = await installed('SYN-ARCHIVED-OUT');
    const incoming = await asset('SYN-ARCHIVED-IN');
    assert.equal((await replace(outgoing.id, { successorId: incoming.id, effectiveAt, reason })).status, 200);
    const proposal = await propose(outgoing.id);
    assert.equal(proposal.status, 200);
    assert.equal((await archive(incoming.id)).status, 200);
    const beforeSuccessor = await detail(incoming.id);
    const successorEvents = await audit(incoming.id);

    assert.equal((await archive(outgoing.id)).status, 200);
    const successor = await detail(incoming.id);
    assert.equal(successor.tag, incoming.tag);
    assert.deepEqual(successor.predecessor.tagTransferProposal, proposal.body);
    assert.deepEqual(successor, beforeSuccessor);
    assert.deepEqual(await audit(incoming.id), successorEvents);
  });

  await t.test('rejects invalid successors and event times with no mutation', async () => {
    const outgoing = await installed('SYN-INVALID');
    const incoming = await asset('SYN-AVAILABLE');
    const foreign = await asset('SYN-FOREIGN', { siteId: other.id });
    const inactive = await asset('SYN-INACTIVE');
    await archiveAsset(db, inactive.id, {}, owner);
    const input = { successorId: incoming.id, effectiveAt, reason };
    const before = await detail(outgoing.id);
    const history = await positions(outgoing.id);
    const events = await audit(outgoing.id);
    for (const [fields, status, code] of [
      [{ successorId: outgoing.id }, 422, 'ASSET_SUCCESSOR_SELF'],
      [{ successorId: foreign.id }, 422, 'CROSS_SITE_REFERENCE'],
      [{ successorId: randomUUID() }, 404, 'REFERENCE_NOT_FOUND'],
      [{ successorId: inactive.id }, 409, 'ASSET_SUCCESSOR_INACTIVE'],
      [{ effectiveAt: start }, 409, 'POSITION_TIME_CONFLICT'],
      [{ effectiveAt: '9999-01-01T00:00:00.000Z' }, 422, 'POSITION_IN_FUTURE'],
      [{ reason: '' }, 400, 'VALIDATION_ERROR'],
      [{ transferTag: true }, 400, 'VALIDATION_ERROR'],
    ]) assertError(await replace(outgoing.id, { ...input, ...fields }), status, code);
    assertError(await api(`/${outgoing.id}/replace`, { method: 'POST', body: input }), 400, 'VALIDATION_ERROR');
    assertError(await api(`/${outgoing.id}`, { method: 'PATCH', body: { status: 'replaced', reason } }), 422, 'ASSET_SUCCESSOR_REQUIRED');
    assert.deepEqual(await detail(outgoing.id), before);
    assert.deepEqual(await positions(outgoing.id), history);
    assert.deepEqual(await audit(outgoing.id), events);
    assert.equal((await detail(incoming.id)).predecessor, null);
  });

  await t.test('serializes competing predecessors and preserves both directions through a chain', async () => {
    const predecessors = [await installed('SYN-RACE-A'), await installed('SYN-RACE-B')];
    const successor = await asset('SYN-RACE-C', { placeId: origin.id, validFrom: start });
    const tail = await asset('SYN-RACE-D');
    await installAsset(db, successor.id, { placeId: origin.id, effectiveAt }, owner, randomUUID());
    const input = { successorId: successor.id, effectiveAt, reason };
    const results = await Promise.all(predecessors.map(record => replace(record.id, input)));
    const winner = results.findIndex(result => result.status === 200);
    assert.ok(winner >= 0);
    assertError(results[1 - winner], 409, 'ASSET_SUCCESSOR_LINKED');
    assert.equal((await detail(predecessors[1 - winner].id)).status, 'installed');
    const next = { ...input, successorId: tail.id };
    assertError(await replace(successor.id, { ...next, effectiveAt: '2024-02-02T12:00:00.000Z' }), 409, 'ASSET_REPLACEMENT_TIME_CONFLICT');
    assert.equal((await replace(successor.id, { ...next, effectiveAt: '2024-02-03T12:00:00.000Z' })).status, 200);
    const middle = await detail(successor.id, 'verifier');
    assert.equal(middle.predecessor.id, predecessors[winner].id);
    assert.equal(middle.successor.id, tail.id);
    assert.equal((await detail(tail.id)).predecessor.id, successor.id);
  });

  await t.test('rolls back the link, state, position, audit and replay reservation together', async () => {
    const outgoing = await installed('SYN-ROLLBACK');
    const incoming = await asset('SYN-ROLLBACK-IN');
    const input = { successorId: incoming.id, effectiveAt, reason };
    const key = randomUUID();
    const before = await detail(outgoing.id);
    const history = await positions(outgoing.id);
    const events = await audit(outgoing.id);
    const interrupted = {
      get: db.get.bind(db),
      isUniqueViolation: db.isUniqueViolation.bind(db),
      transaction: write => db.transaction(tx => write({ ...tx, run: async (sql, ...params) => {
        if (sql.startsWith('UPDATE idempotency_keys SET body')) {
          assert.equal((await tx.get('SELECT status FROM assets WHERE id = ?', outgoing.id)).status, 'replaced');
          const interval = await tx.get('SELECT valid_to FROM asset_positions WHERE asset_id = ?', outgoing.id);
          assert.equal(new Date(interval.valid_to).toISOString(), effectiveAt);
          assert.equal((await tx.get('SELECT successor_id FROM asset_replacements WHERE predecessor_id = ?', outgoing.id)).successor_id,
            incoming.id);
          assert.ok(await tx.get("SELECT id FROM audit_events WHERE entity_type = 'asset' AND entity_id = ? AND action = 'update'", outgoing.id));
          throw new Error('Synthetic storage failure');
        }
        return tx.run(sql, ...params);
      } })),
    };
    await assert.rejects(replaceAsset(interrupted, outgoing.id, input, owner, key), /Synthetic storage failure/);
    assert.deepEqual(await detail(outgoing.id), before);
    assert.deepEqual(await positions(outgoing.id), history);
    assert.deepEqual(await audit(outgoing.id), events);
    assert.equal((await detail(incoming.id)).predecessor, null);
    assert.equal(await db.get('SELECT key FROM idempotency_keys WHERE key = ?', key), undefined);
    assert.equal((await replace(outgoing.id, input, { key })).status, 200);
  });

  await t.test('checks editor permissions and sandbox membership on writes and replay', async () => {
    const outgoing = await installed('SYN-ROLES');
    const incoming = await asset('SYN-ROLES-IN');
    const input = { successorId: incoming.id, effectiveAt, reason };
    const key = randomUUID();
    const editor = { role: 'editor', key };
    const grant = allowed => saveModuleAccess(db, { siteId: site.id, memberId: users.editor.id, module: 'assets_write', allowed }, owner);
    for (const role of ['viewer', 'verifier']) assertError(await replace(outgoing.id, input, { role }), 403, 'FORBIDDEN');
    await grant(false);
    assertError(await replace(outgoing.id, input, editor), 403, 'MODULE_FORBIDDEN');
    await grant(true);
    const foreign = await asset('SYN-HIDDEN', { siteId: other.id });
    assertError(await replace(outgoing.id, { ...input, successorId: foreign.id }, editor), 404, 'REFERENCE_NOT_FOUND');
    assert.equal((await replace(outgoing.id, input, editor)).status, 200);
    await grant(false);
    assertError(await replace(outgoing.id, input, editor), 403, 'MODULE_FORBIDDEN');
    assertError(await propose(outgoing.id, 'editor'), 403, 'MODULE_FORBIDDEN');

    const ordinary = await installed('SYN-ORDINARY');
    const sandbox = await newSite('Example sandbox', { demoSandbox: true });
    await db.run("INSERT INTO site_members VALUES (?, ?, 'owner')", sandbox.id, owner.id);
    await db.run('UPDATE users SET demo_sandbox = TRUE WHERE id = ?', users.viewer.id);
    await db.run("UPDATE site_members SET role = 'demo_user' WHERE site_id = ? AND user_id = ?", site.id, users.viewer.id);
    await db.run("INSERT INTO site_members VALUES (?, ?, 'demo_user')", sandbox.id, users.viewer.id);
    const sandboxRoom = await room(sandbox.id);
    const demo = await installed('SYN-DEMO', { siteId: sandbox.id, placeId: sandboxRoom.id });
    const demoSuccessor = await asset('SYN-DEMO-IN', { siteId: sandbox.id });
    // The demo membership on the production site is outside the demo scope (F-22):
    // the answer is the one for a site that does not exist.
    assertError(await replace(ordinary.id, input, { role: 'viewer' }), 404, 'SITE_NOT_FOUND');
    assert.equal((await detail(ordinary.id)).status, 'installed');
    assert.equal((await replace(demo.id, { ...input, successorId: demoSuccessor.id }, { role: 'viewer' })).status, 200);
    assert.equal((await propose(demo.id, 'viewer')).status, 200);
  });
}

const pgSkip = !(process.env.DB_DRIVER === 'pg' && process.env.DATABASE_URL_TEST) &&
  'Requires DB_DRIVER=pg and DATABASE_URL_TEST for a dedicated test database.';

test('C-01d asset replacement on SQLite', { skip: process.env.DB_DRIVER === 'pg' && pgSkip }, async t => {
  const { openSqliteTestDb } = await import('./helpers/db.mjs');
  await checkReplacement(t, await openSqliteTestDb());
});

test('C-01d asset replacement on PostgreSQL', { skip: pgSkip, timeout: 30000 }, async t => {
  const { openTestDb } = await import('./helpers/db.mjs');
  await checkReplacement(t, await openTestDb());
});
