import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { createSite } from '../server/repository.mjs';
import { createWbs, updateWbs, reconcileWbsSource } from '../server/wbs.mjs';
import { saveModuleAccess } from '../server/module-access.mjs';
import { listAuditEvents } from '../server/audit.mjs';
import { authFixture } from './helpers/auth.mjs';
import { wbsDatabase } from './helpers/wbs.mjs';

const events = (db, siteId, entityId) => db.all(
  `SELECT * FROM audit_events WHERE site_id = ? AND entity_type = 'wbs' AND entity_id = ? ORDER BY at, id`, siteId, entityId);
const changesOf = row => JSON.parse(row.changes);

for (const driver of ['sqlite', 'pg']) test(`WBS audit ${driver}: create, update, import and append-only`, async t => {
  const db = await wbsDatabase(t, driver);
  const auth = await authFixture(db);
  const site = await createSite(db, { code: randomUUID(), name: 'Synthetic audit site' });
  for (const [role, user] of Object.entries(auth.users)) await db.run('INSERT INTO site_members VALUES (?, ?, ?)', site.id, user.id, role);
  const owner = auth.users.owner;

  await t.test('a manual create writes one event with author and values', async () => {
    const node = await createWbs(db, { site_id: site.id, wbs_code: '1', description: 'Synthetic root' }, owner);
    const rows = await events(db, site.id, node.id);
    t.assert.strictEqual(rows.length, 1);
    t.assert.strictEqual(rows[0].action, 'create');
    t.assert.strictEqual(changesOf(rows[0]).note, 'manual', 'a manual create is labelled as such');
    t.assert.strictEqual(rows[0].actor, owner.id);
    t.assert.ok(rows[0].at, 'event instant is recorded');
    const changes = changesOf(rows[0]);
    t.assert.strictEqual(changes.wbs_code, '1');
    t.assert.strictEqual(changes.description, 'Synthetic root');
  });

  await t.test('an update records only the fields that changed, with before and after', async () => {
    const node = await createWbs(db, { site_id: site.id, wbs_code: '2', description: 'Before' }, owner);
    await updateWbs(db, node.id, { description: 'After' }, owner);
    const rows = await events(db, site.id, node.id);
    t.assert.strictEqual(rows.length, 2);
    const update = rows.find(row => row.action === 'update');
    t.assert.ok(update, 'update event exists');
    const changes = changesOf(update);
    t.assert.deepStrictEqual(changes.description, { from: 'Before', to: 'After' });
    t.assert.strictEqual(changes.note, 'manual', 'a manual edit is labelled as such');
    t.assert.ok(!('wbs_code' in changes), 'unchanged fields are not reported');
    t.assert.ok(!('sort_order' in changes), 'a field that was never set is not invented');
  });

  await t.test('an update that changes nothing writes no event', async () => {
    const node = await createWbs(db, { site_id: site.id, wbs_code: '3', description: 'Same' }, owner);
    const before = (await events(db, site.id, node.id)).length;
    await updateWbs(db, node.id, { description: 'Same' }, owner);
    t.assert.strictEqual((await events(db, site.id, node.id)).length, before);
  });

  await t.test('archiving is its own action, not a silent update', async () => {
    const node = await createWbs(db, { site_id: site.id, wbs_code: '4', description: 'To archive' }, owner);
    await updateWbs(db, node.id, { archived: true }, owner);
    const rows = await events(db, site.id, node.id);
    t.assert.strictEqual(rows.at(-1).action, 'archive');
  });

  await t.test('an import records a create then an update only when values differ', async () => {
    const id = randomUUID(), base = Date.now();
    const instant = minutes => new Date(base + minutes * 60000).toISOString();
    await reconcileWbsSource(db, { site: site.id, id, scope: 'planning-upload', run: 'run-1', user: owner, at: instant(0),
      values: { wbs_code: '5', description: 'From source', parent_id: null, sort_order: 1, level: 0 } });
    let rows = await events(db, site.id, id);
    t.assert.strictEqual(rows.length, 1);
    t.assert.strictEqual(rows[0].action, 'create');
    t.assert.strictEqual(changesOf(rows[0]).note, 'import:source', 'the import event declares the source layer');

    // Same values again: nothing changed, so nothing is recorded.
    await reconcileWbsSource(db, { site: site.id, id, scope: 'planning-upload', run: 'run-2', user: owner, at: instant(1),
      values: { wbs_code: '5', description: 'From source', parent_id: null, sort_order: 1, level: 0 } });
    t.assert.strictEqual((await events(db, site.id, id)).length, 1);

    await reconcileWbsSource(db, { site: site.id, id, scope: 'planning-upload', run: 'run-3', user: owner, at: instant(2),
      values: { wbs_code: '5', description: 'Changed by source', parent_id: null, sort_order: 1, level: 0 } });
    rows = await events(db, site.id, id);
    t.assert.strictEqual(rows.length, 2);
    t.assert.strictEqual(rows.at(-1).action, 'update');
    t.assert.deepStrictEqual(changesOf(rows.at(-1)).description, { from: 'From source', to: 'Changed by source' });
    t.assert.strictEqual(changesOf(rows.at(-1)).note, 'import:source');
  });

  await t.test('earlier events are never rewritten by later changes', async () => {
    const node = await createWbs(db, { site_id: site.id, wbs_code: '6', description: 'First' }, owner);
    const snapshot = await events(db, site.id, node.id);
    await updateWbs(db, node.id, { description: 'Second' }, owner);
    await updateWbs(db, node.id, { description: 'Third' }, owner);
    const after = await events(db, site.id, node.id);
    t.assert.deepStrictEqual(after.slice(0, snapshot.length), snapshot);
    t.assert.strictEqual(after.length, snapshot.length + 2);
  });
});

test('WBS audit permissions: a reader without the WBS module cannot read WBS events', async t => {
  const db = await wbsDatabase(t, 'sqlite');
  const auth = await authFixture(db);
  const site = await createSite(db, { code: randomUUID(), name: 'Synthetic audit permissions' });
  for (const [role, user] of Object.entries(auth.users)) await db.run('INSERT INTO site_members VALUES (?, ?, ?)', site.id, user.id, role);

  const node = await createWbs(db, { site_id: site.id, wbs_code: '1', description: 'Confidential root' }, auth.users.owner);
  t.assert.strictEqual((await events(db, site.id, node.id)).length, 1);

  // The verifier keeps review rights but loses the wbs module.
  await saveModuleAccess(db, { siteId: site.id, memberId: auth.users.verifier.id, module: 'wbs', allowed: false }, auth.users.owner);

  await t.test('the explicit entity request is refused', async () => {
    await t.assert.rejects(
      () => listAuditEvents(db, { siteId: site.id, entityType: 'wbs' }, auth.users.verifier),
      error => error.code === 'MODULE_FORBIDDEN',
    );
  });

  await t.test('the unfiltered listing excludes WBS events instead of leaking them', async () => {
    const listed = await listAuditEvents(db, { siteId: site.id }, auth.users.verifier);
    t.assert.ok(!listed.some(row => row.entity_type === 'wbs'), 'no WBS event is readable by a reader without the module');
    const owner = await listAuditEvents(db, { siteId: site.id }, auth.users.owner);
    t.assert.ok(owner.some(row => row.entity_type === 'wbs'), 'the owner still reads them');
  });
});
