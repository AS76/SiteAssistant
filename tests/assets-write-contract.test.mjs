import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { replaceAsset } from '../server/assets.mjs';
import { createServer } from '../server/http.mjs';
import { moduleAllowed, saveModuleAccess } from '../server/module-access.mjs';
import { createPlace } from '../server/places.mjs';
import { createSite } from '../server/repository.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';

const start = '2024-02-01T10:00:00.000Z';
const installation = '2024-02-02T10:00:00.000Z';
const transfer = '2024-02-03T10:00:00.000Z';
const replacement = '2024-02-04T10:00:00.000Z';

function expectError(result, status, code) {
  assert.equal(result.status, status);
  assert.equal(result.body.code, code);
}

async function checkWriteContract(t, { db, close }) {
  t.after(close);
  const newSite = (name, options) => createSite(db, { code: randomUUID(), name }, options);
  const site = await newSite('Example site');
  const { users, cookies } = await authFixture(db, site);
  const room = (name, siteId = site.id) => createPlace(db, { siteId, name, kind: 'room' }, users.owner);
  const origin = await room('Example origin');
  const destination = await room('Example destination');
  const request = requestListener(createServer(db));
  const api = async (path, { role = 'owner', key, ...options } = {}) => {
    const { status, body } = await request(`/api/assets${path}`, {
      ...options, cookie: cookies[role], headers: key === undefined ? {} : { 'idempotency-key': key },
    });
    return { status, body };
  };
  const inputFor = (tag, extra) => ({ siteId: site.id, tag, name: 'Synthetic pump', category: 'pump', ...extra });
  const create = (body, options) => api('', { ...options, method: 'POST', body });
  const edit = (id, body, options) => api(`/${id}`, { ...options, method: 'PATCH', body });
  const command = (id, action, body, key) => api(`/${id}/${action}`, { method: 'POST', body, key });
  const audit = async id => (await api(`/${id}/history`)).body;
  const detail = async id => (await api(`/${id}`)).body;
  const positions = async id => (await api(`/${id}/positions`)).body;
  const savedKey = key => db.get('SELECT key FROM idempotency_keys WHERE key = ?', key);

  await t.test('creation and edits replay the original result, while new writes compare revisions', async () => {
    const input = inputFor('SYN-REVISIONS', { placeId: origin.id, validFrom: start });
    const key = randomUUID();
    const reversed = Object.fromEntries(Object.entries(input).reverse());
    const [created, concurrent] = await Promise.all([create(input, { key }), create(reversed, { key })]);
    assert.equal(created.status, 201);
    const { id, revision } = created.body;
    assert.equal(revision, 1);
    assert.deepEqual(concurrent, created);
    assert.deepEqual(await create(input, { key }), created);
    expectError(await create({ ...input, name: 'Changed input' }, { key }), 409, 'IDEMPOTENCY_KEY_REUSED');
    expectError(await edit(id, { revision, name: 'Changed input' }, { key }), 409, 'IDEMPOTENCY_KEY_REUSED');
    assert.equal((await api(`?siteId=${site.id}&tag=${input.tag}`)).body.length, 1);
    assert.equal((await positions(id)).length, 1);
    assert.equal((await audit(id)).length, 1);

    const editKey = randomUUID();
    const update = { revision, name: 'Revised pump' };
    const edited = await edit(id, update, { key: editKey });
    assert.equal(edited.status, 200);
    assert.equal(edited.body.revision, 2);
    assert.deepEqual(await edit(id, update, { key: editKey }), edited);
    expectError(await edit(id, { ...update, revision: 2 }, { key: editKey }), 409, 'IDEMPOTENCY_KEY_REUSED');
    expectError(await edit(id, { revision: '2', name: 'Invalid revision' }), 400, 'VALIDATION_ERROR');

    const raceKeys = [randomUUID(), randomUUID()];
    const results = await Promise.all(raceKeys.map((raceKey, index) =>
      edit(id, { revision: 2, name: `Concurrent edit ${index}` }, { key: raceKey })));
    const winner = results.findIndex(result => result.status === 200);
    assert.notEqual(winner, -1);
    assert.equal(results[winner].body.revision, 3);
    expectError(results[1 - winner], 409, 'ASSET_REVISION_CONFLICT');
    assert.equal(await savedKey(raceKeys[1 - winner]), undefined);
    assert.deepEqual(await edit(id, update, { key: editKey }), edited);
    assert.deepEqual(await create(input, { key }), created);
    assert.equal((await detail(id)).name, results[winner].body.name);
    assert.equal((await detail(id)).revision, 3);
    assert.equal((await audit(id)).length, 3);
    assert.equal((await positions(id)).length, 1);
  });

  await t.test('event replays retain effective dates, positions, audit and separate tags', async () => {
    const { body: outgoing } = await create(inputFor('SYN-OUT', { placeId: origin.id, validFrom: start }));
    const { body: successor } = await create(inputFor('SYN-IN'));
    const installInput = { revision: 1, placeId: origin.id, effectiveAt: installation };
    const installKey = randomUUID();
    const installed = await command(outgoing.id, 'install', installInput, installKey);
    assert.equal(installed.status, 200);
    assert.equal(installed.body.revision, 2);
    assert.equal(installed.body.installed_on, installation.slice(0, 10));

    const moveKey = randomUUID();
    const move = { revision: 2, placeId: destination.id, validFrom: transfer };
    const moved = await command(outgoing.id, 'move', move, moveKey);
    assert.equal(moved.status, 201);
    assert.equal(moved.body.revision, 3);

    const replaceKey = randomUUID();
    const replace = { revision: 3, successorId: successor.id, effectiveAt: replacement, reason: 'Synthetic replacement' };
    const replaced = await command(outgoing.id, 'replace', replace, replaceKey);
    assert.equal(replaced.status, 200);
    assert.equal(replaced.body.revision, 4);
    assert.equal((await detail(successor.id)).revision, 2);
    const proposalKey = randomUUID();
    const proposal = await command(outgoing.id, 'tag-transfer-proposal', { revision: 4 }, proposalKey);
    assert.equal(proposal.status, 200);
    assert.equal(proposal.body.status, 'pending');
    assert.equal((await detail(successor.id)).revision, 3);

    const archiveInput = { revision: 5, reason: 'Synthetic archive' };
    const archiveKey = randomUUID();
    const archived = await command(outgoing.id, 'archive', archiveInput, archiveKey);
    assert.equal(archived.status, 200);
    assert.equal(archived.body.revision, 6);
    assert.equal(archived.body.status, 'replaced');
    assert.equal(archived.body.tag, outgoing.tag);
    assert.equal((await detail(successor.id)).tag, outgoing.tag);
    assert.deepEqual(await positions(successor.id), []);
    for (const [action, body, key, saved] of [
      ['install', installInput, installKey, installed], ['move', move, moveKey, moved],
      ['replace', replace, replaceKey, replaced], ['tag-transfer-proposal', { revision: 4 }, proposalKey, proposal],
      ['archive', archiveInput, archiveKey, archived],
    ]) {
      assert.deepEqual(await command(outgoing.id, action, body, key), saved);
      assert.deepEqual(await command(outgoing.id, action, body, key), saved);
    }
    assert.equal((await detail(outgoing.id)).revision, 6);
    assert.equal((await detail(successor.id)).revision, 4);
    assert.deepEqual((await positions(outgoing.id)).map(row => [row.place_id, row.valid_from, row.valid_to]),
      [[origin.id, start, transfer], [destination.id, transfer, replacement]]);
    const events = await audit(outgoing.id);
    assert.equal(events.length, 6);
    assert.deepEqual(Object.fromEntries(events.map(event => [event.kind, event.effectiveAt])), {
      create: null, install: installation, move: transfer, replace: replacement,
      proposeTagTransfer: null, archive: archived.body.archived_at,
    });

    const { body: active } = await create(inputFor('SYN-DECOMMISSION', { status: 'installed',
      installedOn: start.slice(0, 10), placeId: origin.id, validFrom: start }));
    const decommission = { revision: 1, status: 'decommissioned', reason: 'Synthetic decommission' };
    const decommissionKey = randomUUID();
    const changed = await edit(active.id, decommission, { key: decommissionKey });
    assert.equal(changed.status, 200);
    assert.equal(changed.body.revision, 2);
    assert.equal(changed.body.archived_at, null);
    assert.deepEqual(await edit(active.id, decommission, { key: decommissionKey }), changed);
    assert.equal((await positions(active.id))[0].valid_to, changed.body.updated_at);
    const activeEvents = await audit(active.id);
    assert.equal(activeEvents.length, 2);
    assert.equal(activeEvents.find(event => event.kind === 'decommission').effectiveAt, changed.body.updated_at);
  });

  await t.test('pre-revision installation and replacement keys retain their stored responses', async () => {
    const { body: outgoing } = await create(inputFor('SYN-LEGACY-OUT', { placeId: origin.id, validFrom: start }));
    const { body: successor } = await create(inputFor('SYN-LEGACY-IN'));
    for (const [action, body, fingerprint] of [
      ['install', { placeId: origin.id, effectiveAt: installation }, [origin.id, installation, null]],
      ['replace', { successorId: successor.id, effectiveAt: replacement, reason: 'Synthetic replacement' },
        [successor.id, replacement, 'Synthetic replacement']],
    ]) {
      const key = randomUUID();
      const first = await command(outgoing.id, action, body, key);
      assert.equal(first.status, 200);
      const requestHash = createHash('sha256').update(JSON.stringify([users.owner.id, ...fingerprint])).digest('hex');
      const saved = { ...first.body };
      delete saved.revision;
      await db.run('UPDATE idempotency_keys SET request_hash = ?, body = ? WHERE key = ?', requestHash, JSON.stringify(saved), key);
      assert.deepEqual(await command(outgoing.id, action, body, key), { status: 200, body: saved });
    }
    assert.equal((await detail(outgoing.id)).revision, 3);
    assert.equal((await audit(outgoing.id)).length, 3);
  });

  // F-14: assets_write is module visibility, not authority. The owner can grant
  // the flag to a viewer or a verifier, and the server must still refuse every
  // write, because writing an asset requires an edit role. The flag is asserted
  // first, so the refusal cannot come from a missing module grant.
  await t.test('an explicit assets_write grant never lets a viewer or verifier write', async () => {
    // A site of its own, so the grant never leaks into the other cases: the same
    // four fixture accounts join it with the roles they already hold.
    const grantSite = await newSite('Example grant site');
    for (const role of ['owner', 'editor', 'verifier', 'viewer']) {
      await db.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)', grantSite.id, users[role].id, role);
    }
    const grantRoom = await createPlace(db, { siteId: grantSite.id, name: 'Example grant room', kind: 'room' }, users.owner);
    const input = inputFor('SYN-GRANT', { siteId: grantSite.id });
    const created = await create(input, { key: randomUUID() });
    assert.equal(created.status, 201);
    const { id, revision } = created.body;
    const update = { revision, name: 'Reader revision' };
    for (const role of ['viewer', 'verifier']) {
      await saveModuleAccess(db, { siteId: grantSite.id, memberId: users[role].id, module: 'assets_write', allowed: true }, users.owner);
      assert.equal(await moduleAllowed(db, grantSite.id, users[role], 'assets_write'), true, `${role} holds the assets_write flag`);
      assert.equal((await api(`/${id}`, { role })).status, 200, `${role} still reads the asset`);
      const key = randomUUID();
      expectError(await create(inputFor(`SYN-GRANT-${role}`, { siteId: grantSite.id }), { role, key }), 403, 'FORBIDDEN');
      expectError(await edit(id, update, { role, key }), 403, 'FORBIDDEN');
      expectError(await api(`/${id}/install`, { method: 'POST', role, key,
        body: { revision, placeId: grantRoom.id, effectiveAt: installation } }), 403, 'FORBIDDEN');
      assert.equal(await savedKey(key), undefined, `${role}: a refused write stores no idempotency key`);
    }
    const unchanged = await detail(id);
    assert.equal(unchanged.revision, revision, 'no refused write advanced the revision');
    assert.equal(unchanged.name, input.name, 'no refused write changed the asset');
    assert.equal((await audit(id)).length, 1, 'only the owner creation is audited');
  });

  await t.test('write and replay respect membership, module access and sandbox isolation', async () => {
    const input = inputFor('SYN-ROLES');
    const key = randomUUID();
    const editor = { role: 'editor', key };
    const grant = allowed => saveModuleAccess(db, { siteId: site.id, memberId: users.editor.id, module: 'assets_write', allowed }, users.owner);
    await grant(false);
    expectError(await create(input, editor), 403, 'MODULE_FORBIDDEN');
    assert.equal(await savedKey(key), undefined);
    await grant(true);
    const created = await create(input, editor);
    assert.equal(created.status, 201);
    assert.deepEqual(await create(input, editor), created);
    expectError(await create(input, { key }), 409, 'IDEMPOTENCY_KEY_REUSED');

    const { id, revision } = created.body;
    const editKey = randomUUID();
    const update = { revision, name: 'Editor revision' };
    const edited = await edit(id, update, { role: 'editor', key: editKey });
    assert.equal(edited.status, 200);
    for (const role of ['viewer', 'verifier']) {
      assert.equal((await api(`/${id}`, { role })).status, 200);
      expectError(await edit(id, update, { role, key: editKey }), 403, 'FORBIDDEN');
      expectError(await create(inputFor(`SYN-${role}`), { role, key: randomUUID() }), 403, 'FORBIDDEN');
    }
    await grant(false);
    expectError(await create(input, editor), 403, 'MODULE_FORBIDDEN');
    expectError(await edit(id, update, { role: 'editor', key: editKey }), 403, 'MODULE_FORBIDDEN');
    const placeWrite = await request('/api/places', { method: 'POST', cookie: cookies.editor,
      body: { siteId: site.id, name: 'Example room', kind: 'room' } });
    expectError(placeWrite, 403, 'FORBIDDEN');

    const sandbox = await newSite('Example sandbox', { demoSandbox: true });
    await db.run('UPDATE users SET demo_sandbox = TRUE WHERE id = ?', users.viewer.id);
    await db.run("UPDATE site_members SET role = 'demo_user' WHERE site_id = ? AND user_id = ?", site.id, users.viewer.id);
    await db.run("INSERT INTO site_members VALUES (?, ?, 'demo_user')", sandbox.id, users.viewer.id);
    // The demo membership on the production site is outside the demo scope (F-22):
    // the answer is the one for a site that does not exist.
    expectError(await create(inputFor('SYN-DEMO'), { role: 'viewer', key: randomUUID() }), 404, 'SITE_NOT_FOUND');
    expectError(await edit(id, update, { role: 'viewer', key: randomUUID() }), 404, 'SITE_NOT_FOUND');
    assert.equal((await create(inputFor('SYN-DEMO', { siteId: sandbox.id }), { role: 'viewer', key: randomUUID() })).status, 201);
    assert.equal((await detail(id)).revision, 2);
    assert.equal((await audit(id)).length, 2);
  });

  await t.test('failed writes roll back records, revisions, intervals, links, audit and keys', async () => {
    const other = await newSite('Other example site');
    await db.run("INSERT INTO site_members VALUES (?, ?, 'owner')", other.id, users.owner.id);
    const foreign = await room('Other example room', other.id);
    const key = randomUUID();
    const input = inputFor('SYN-ROLLBACK', { status: 'installed', installedOn: start.slice(0, 10),
      validFrom: start, placeId: foreign.id });
    expectError(await create(input, { key }), 422, 'CROSS_SITE_REFERENCE');
    assert.deepEqual((await api(`?siteId=${site.id}&tag=${input.tag}`)).body, []);
    assert.equal(await savedKey(key), undefined);
    const created = await create({ ...input, placeId: origin.id }, { key });
    assert.equal(created.status, 201);
    const outgoing = created.body;
    const { body: successor } = await create(inputFor('SYN-ROLLBACK-SUCCESSOR'));
    const replaceKey = randomUUID();
    const replace = { revision: 1, successorId: successor.id, effectiveAt: replacement, reason: 'Synthetic replacement' };
    const intervals = await positions(outgoing.id);
    const failure = new Error('Synthetic audit write failure');
    const failingDb = {
      get: db.get.bind(db),
      isUniqueViolation: db.isUniqueViolation.bind(db),
      transaction: write => db.transaction(tx => write({ ...tx, run(sql, ...args) {
        if (sql.startsWith('INSERT INTO audit_events')) throw failure;
        return tx.run(sql, ...args);
      } })),
    };
    await assert.rejects(replaceAsset(failingDb, outgoing.id, replace, users.owner, replaceKey), error => error === failure);
    const afterFailure = await detail(outgoing.id);
    assert.equal(afterFailure.revision, 1);
    assert.equal(afterFailure.status, 'installed');
    assert.equal(afterFailure.successor, null);
    assert.equal((await detail(successor.id)).revision, 1);
    assert.deepEqual(await positions(outgoing.id), intervals);
    assert.equal((await audit(outgoing.id)).length, 1);
    assert.equal(await savedKey(replaceKey), undefined);
    assert.equal((await command(outgoing.id, 'replace', replace, replaceKey)).status, 200);
  });
}

const pgSkip = !(process.env.DB_DRIVER === 'pg' && process.env.DATABASE_URL_TEST) &&
  'Requires DB_DRIVER=pg and DATABASE_URL_TEST for a dedicated test database.';

test('C-01b asset write contract on SQLite', { skip: process.env.DB_DRIVER === 'pg' && pgSkip }, async t => {
  const { openSqliteTestDb } = await import('./helpers/db.mjs');
  await checkWriteContract(t, await openSqliteTestDb());
});

test('C-01b asset write contract on PostgreSQL', { skip: pgSkip, timeout: 30000 }, async t => {
  const { openTestDb } = await import('./helpers/db.mjs');
  await checkWriteContract(t, await openTestDb());
});
