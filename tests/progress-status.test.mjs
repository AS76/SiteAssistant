import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { openSqliteTestDb, openTestDb, isPg } from './helpers/db.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';
import { createSite } from '../server/repository.mjs';
import { createServer } from '../server/http.mjs';
import { progressStatusForItem } from '../server/progress-status.mjs';

const pgSkip = isPg ? false : 'PostgreSQL not available locally';
// One synthetic instant: the assertions never depend on the host clock or zone.
const at = '2026-01-15T08:00:00.000Z';
const DAY = 24 * 60 * 60 * 1000;
const later = (timestamp, days) => new Date(Date.parse(timestamp) + days * DAY);

for (const driver of ['sqlite', 'pg']) test(`progress status ${driver}`, { skip: driver === 'pg' ? pgSkip : false }, async t => {
  const database = await (driver === 'sqlite' ? openSqliteTestDb() : openTestDb());
  const db = database.db;
  t.after(database.close);
  const auth = await authFixture(db);
  const api = requestListener(createServer(db));
  const call = (method, path, { body, as = 'owner' } = {}) =>
    api(path, { method, body, cookie: auth.cookies[as] });
  let sourceRow = 0;

  // Every scenario gets its own site: tables are shared by the test database, so
  // a stray row from another case must never be able to explain a result.
  const newSite = async label => {
    const site = await createSite(db, { code: randomUUID(), name: `Synthetic status ${label}` });
    for (const role of ['owner', 'editor', 'verifier', 'viewer']) {
      await db.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)',
        site.id, auth.users[role].id, role);
    }
    // Task assignments only count while the task reconciliation is adopted.
    await db.run(`INSERT INTO reconciliation_adoptions (site_id, module, enabled, revision, changed_at, changed_by)
      VALUES (?, 'tasks', TRUE, 1, ?, ?)`, site.id, at, auth.users.owner.id);
    return site;
  };
  const wbs = async (site, code) => {
    const id = randomUUID();
    await db.run(`INSERT INTO project_structure (id, site_id, wbs_code, level, created_at)
      VALUES (?, ?, ?, 0, ?)`, id, site.id, code, at);
    return id;
  };
  const crew = async (site, name) => {
    const id = randomUUID();
    await db.run(`INSERT INTO registry_teams (id, site_id, name, search_name, created_at, created_by)
      VALUES (?, ?, ?, ?, ?, ?)`, id, site.id, name, name.toLowerCase(), at, auth.users.owner.id);
    return id;
  };
  const employee = async (site, no) => {
    const id = randomUUID();
    await db.run(`INSERT INTO employees (id, site_id, employee_no, first_name, last_name, created_at)
      VALUES (?, ?, ?, 'Synthetic', 'Worker', ?)`, id, site.id, `SYN-${no}`, at);
    return id;
  };
  const attribute = (site, employeeId, teamId) => db.run(`INSERT INTO workforce_team_links
    (site_id, employee_id, source_namespace, source_employee_no, team_id, team_label, fact_date)
    VALUES (?, ?, 'synthetic-source', 'SYN-1', ?, 'Synthetic crew', '2026-01-15')`,
  site.id, employeeId, teamId);
  const link = (site, memberId, employeeId) => db.run(`INSERT INTO site_member_workforce_links
    (site_id, member_id, employee_id, created_at, created_by) VALUES (?, ?, ?, ?, ?)`,
  site.id, memberId, employeeId, at, auth.users.owner.id);
  const task = async (site, wbsId) => {
    const id = randomUUID();
    await db.run(`INSERT INTO tasks (id, site_id, title, executor, verifier, status, created_at, wbs_id)
      VALUES (?, ?, 'Synthetic task', 'Synthetic crew', 'Synthetic reviewer', 'todo', ?, ?)`,
    id, site.id, at, wbsId);
    return id;
  };
  const assignTeam = async (site, taskId, teamId) => {
    const batchId = randomUUID();
    await db.run(`INSERT INTO reconciliation_batches
      (site_id, module, id, adoption_revision, decision_hash, decided_at, decided_by)
      VALUES (?, 'tasks', ?, 1, 'synthetic', ?, ?)`, site.id, batchId, at, auth.users.owner.id);
    await db.run(`INSERT INTO task_assignment_links
      (site_id, task_id, field, version, team_id, snapshot, valid_from, valid_to, end_action, batch_id, module)
      VALUES (?, ?, 'executor', 1, ?, '{}', ?, NULL, NULL, ?, 'tasks')`,
    site.id, taskId, teamId, at, batchId);
  };
  const item = async (site, wbsId) => {
    const id = randomUUID();
    await db.run(`INSERT INTO site_progress_items (id, site_id, wbs_id, description, source_row, created_at)
      VALUES (?, ?, ?, 'Synthetic progress item', ?, ?)`, id, site.id, wbsId, ++sourceRow, at);
    return id;
  };
  // An item inside the verifier's derived perimeter: the verifier is linked to
  // an employee, the employee is attributed to a crew, and a site task on the
  // item's WBS node is currently assigned to that crew.
  const scope = async (site, memberId = auth.users.verifier.id) => {
    const wbsId = await wbs(site, '1');
    const crewId = await crew(site, 'Synthetic crew A');
    const employeeId = await employee(site, 'A');
    await attribute(site, employeeId, crewId);
    await link(site, memberId, employeeId);
    await assignTeam(site, await task(site, wbsId), crewId);
    return { wbsId, crewId, employeeId, itemId: await item(site, wbsId) };
  };

  const declare = (itemId, percent, { as = 'editor', version } = {}) =>
    call('POST', `/api/site-progress/${itemId}/declarations`, { as, body: { percent, version } });
  const reconcile = (declarationId, decision, { as = 'owner', verifiedPercent, note, version } = {}) =>
    call('POST', `/api/site-progress/declarations/${declarationId}/reconcile`, {
      as, body: { decision, verified_percent: verifiedPercent, note, version },
    });

  await t.test('an undeclared item reads as undeclared and is not stagnating', async () => {
    const site = await newSite('undeclared');
    const itemId = await item(site, await wbs(site, '1'));
    const status = await progressStatusForItem(db, itemId, auth.users.owner, { now: new Date(at) });
    assert.equal(status.site_progress_item_id, itemId);
    assert.equal(status.state, 'undeclared');
    assert.equal(status.consolidated_percent, null);
    assert.equal(status.declared_percent, null);
    assert.equal(status.verified_percent, null);
    assert.equal(status.declared_by, null);
    assert.equal(status.declared_at, null);
    assert.equal(status.verified_by, null);
    assert.equal(status.verified_at, null);
    assert.equal(status.version, null);
    assert.equal(status.last_activity_at, null);
    assert.equal(status.stagnating, false);
    assert.equal(status.stagnation_days, 14);
  });

  await t.test('a declaration is a self check and consolidates to the declared percent', async () => {
    const site = await newSite('declared');
    const { itemId } = await scope(site);
    const declared = await declare(itemId, 40);
    assert.equal(declared.status, 201);

    const status = await progressStatusForItem(db, itemId, auth.users.editor, {
      now: new Date(declared.body.declared_at),
    });
    assert.equal(status.state, 'declared');
    assert.equal(status.consolidated_percent, 40);
    assert.equal(status.declared_percent, 40);
    assert.equal(status.verified_percent, null);
    assert.equal(status.declared_by, auth.users.editor.id);
    assert.equal(status.declared_at, declared.body.declared_at);
    assert.equal(status.verified_by, null);
    assert.equal(status.verified_at, null);
    assert.equal(status.version, 1);
    assert.equal(status.last_activity_at, declared.body.declared_at);
    assert.equal(status.stagnating, false);
    // No actor name is added by this reading beyond the declaration endpoints.
    assert.equal(Object.hasOwn(status, 'declared_by_name'), false);
    assert.equal(Object.hasOwn(status, 'verified_by_name'), false);

    const listed = await call('GET', `/api/site-progress/status?site_id=${site.id}`, { as: 'editor' });
    assert.equal(listed.status, 200);
    assert.equal(listed.body.length, 1);
    assert.equal(listed.body[0].site_progress_item_id, itemId);
    assert.equal(listed.body[0].state, 'declared');
    assert.equal(listed.body[0].consolidated_percent, 40);
  });

  await t.test('a verification by another person consolidates to the verified percent', async () => {
    const site = await newSite('verified');
    const { itemId } = await scope(site);
    const declared = await declare(itemId, 40);
    const verified = await reconcile(declared.body.id, 'verified', { verifiedPercent: 35, version: 1 });
    assert.equal(verified.status, 200);
    assert.equal(verified.body.state, 'verified');

    const status = await progressStatusForItem(db, itemId, auth.users.owner);
    assert.equal(status.state, 'verified');
    assert.equal(status.consolidated_percent, 35);
    assert.equal(status.declared_percent, 40);
    assert.equal(status.verified_percent, 35);
    assert.equal(status.declared_by, auth.users.editor.id);
    assert.equal(status.verified_by, auth.users.owner.id);
    assert.equal(status.verified_at, verified.body.verified_at);
    assert.equal(status.version, 2);
    assert.equal(status.last_activity_at, verified.body.verified_at);
    assert.equal(status.stagnating, false);
  });

  await t.test('a verification signed by the declarer is not an independent verification', async () => {
    const site = await newSite('self-signed');
    const { itemId } = await scope(site);
    const declared = await declare(itemId, 60);
    // The reconcile path refuses this (PROGRESS_DECLARATION_SELF_VERIFY), so the
    // row can only come from outside it. The reading must still not present it
    // as an independent verification.
    await db.run(`UPDATE progress_declarations SET state = 'verified', verified_percent = 90,
      verified_by = ?, verified_at = ?, version = 2, updated_at = ? WHERE id = ?`,
    auth.users.editor.id, at, at, declared.body.id);
    await db.run(`INSERT INTO progress_declaration_events
      (id, declaration_id, site_id, event, from_percent, to_percent, actor_id, at, note, version)
      VALUES (?, ?, ?, 'verified', 60, 90, ?, ?, 'Synthetic self signature', 2)`,
    randomUUID(), declared.body.id, site.id, auth.users.editor.id, at);

    const status = await progressStatusForItem(db, itemId, auth.users.editor);
    assert.equal(status.state, 'declared');
    assert.equal(status.consolidated_percent, 60);
    assert.equal(status.verified_percent, null);
  });

  await t.test('a rejection is a decision, not a verification', async () => {
    const site = await newSite('rejected');
    const { itemId } = await scope(site);
    const declared = await declare(itemId, 70);
    const rejected = await reconcile(declared.body.id, 'rejected', { note: 'Synthetic reason', version: 1 });
    assert.equal(rejected.status, 200);
    assert.equal(rejected.body.state, 'rejected');

    const status = await progressStatusForItem(db, itemId, auth.users.owner);
    assert.equal(status.state, 'rejected');
    // No verified percentage exists: the declaration's own value is consolidated.
    assert.equal(status.consolidated_percent, 70);
    assert.equal(status.declared_percent, 70);
    assert.equal(status.verified_percent, null);
    assert.equal(status.verified_by, null);
    assert.equal(status.verified_at, null);
    assert.equal(status.version, 2);
    // The rejection is the last recorded act, not the original declaration.
    assert.equal(status.last_activity_at, rejected.body.updated_at);
    assert.notEqual(status.last_activity_at, declared.body.declared_at);
  });

  await t.test('a redeclaration after a verification does not inherit the old verification', async () => {
    const site = await newSite('redeclared');
    const { itemId } = await scope(site);
    const declared = await declare(itemId, 40);
    await reconcile(declared.body.id, 'verified', { verifiedPercent: 35, version: 1 });
    const redeclared = await declare(itemId, 50, { version: 2 });
    assert.equal(redeclared.status, 201);
    assert.equal(redeclared.body.version, 3);

    const status = await progressStatusForItem(db, itemId, auth.users.owner);
    assert.equal(status.state, 'declared');
    assert.equal(status.consolidated_percent, 50);
    assert.equal(status.declared_percent, 50);
    assert.equal(status.verified_percent, null);
    assert.equal(status.verified_by, null);
    assert.equal(status.verified_at, null);
    assert.equal(status.version, 3);
    assert.equal(status.last_activity_at, redeclared.body.declared_at);
  });

  await t.test('site-wide roles see the whole site, perimeter roles only their own items', async () => {
    const site = await newSite('perimeter');
    const { itemId: insideId } = await scope(site);
    const outsideId = await item(site, await wbs(site, '2'));

    const ownerList = await call('GET', `/api/site-progress/status?site_id=${site.id}`, { as: 'owner' });
    assert.equal(ownerList.status, 200);
    assert.deepEqual(ownerList.body.map(row => row.site_progress_item_id).sort(), [insideId, outsideId].sort());

    const verifierList = await call('GET', `/api/site-progress/status?site_id=${site.id}`, { as: 'verifier' });
    assert.equal(verifierList.status, 200);
    assert.deepEqual(verifierList.body.map(row => row.site_progress_item_id), [insideId]);

    // A viewer has no link: the perimeter selects nothing, never everything.
    const viewerList = await call('GET', `/api/site-progress/status?site_id=${site.id}`, { as: 'viewer' });
    assert.equal(viewerList.status, 200);
    assert.deepEqual(viewerList.body, []);

    const inside = await progressStatusForItem(db, insideId, auth.users.verifier);
    assert.equal(inside.state, 'undeclared');
    await assert.rejects(progressStatusForItem(db, outsideId, auth.users.verifier),
      error => error.status === 404 && error.code === 'SITE_PROGRESS_ITEM_NOT_FOUND');

    // A member of another site learns nothing: the site and its items are 404.
    const siteB = await createSite(db, { code: randomUUID(), name: 'Synthetic status cross B' });
    await db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'owner')",
      siteB.id, auth.users.owner.id);
    const foreignItem = await item(siteB, await wbs(siteB, 'B1'));
    const foreignList = await call('GET', `/api/site-progress/status?site_id=${siteB.id}`, { as: 'editor' });
    assert.equal(foreignList.status, 404);
    assert.equal(foreignList.body.code, 'SITE_NOT_FOUND');
    await assert.rejects(progressStatusForItem(db, foreignItem, auth.users.editor),
      error => error.status === 404 && error.code === 'SITE_PROGRESS_ITEM_NOT_FOUND');
    const ownerB = await call('GET', `/api/site-progress/status?site_id=${siteB.id}`, { as: 'owner' });
    assert.equal(ownerB.status, 200);
    assert.deepEqual(ownerB.body.map(row => row.site_progress_item_id), [foreignItem]);
  });

  await t.test('stagnation follows the threshold and the latest recorded act', async () => {
    const site = await newSite('stagnation');
    const { itemId } = await scope(site);
    const declared = await declare(itemId, 50);
    const declaredAt = declared.body.declared_at;

    const recent = await progressStatusForItem(db, itemId, auth.users.owner, { now: later(declaredAt, 13) });
    assert.equal(recent.stagnating, false);
    assert.equal(recent.last_activity_at, declaredAt);

    const stale = await progressStatusForItem(db, itemId, auth.users.owner, { now: later(declaredAt, 15) });
    assert.equal(stale.stagnating, true);
    assert.equal(stale.stagnation_days, 14);

    // The threshold is a parameter, not a stored per-site value.
    const relaxed = await progressStatusForItem(db, itemId, auth.users.owner, {
      now: later(declaredAt, 20), stagnationDays: 30,
    });
    assert.equal(relaxed.stagnating, false);
    assert.equal(relaxed.stagnation_days, 30);

    // A verified item is closed by a decision and never stagnates.
    const verifiedDeclaration = await declare(itemId, 60, { version: 1 });
    assert.equal(verifiedDeclaration.status, 201);
    await reconcile(verifiedDeclaration.body.id, 'verified', { verifiedPercent: 60, version: 2 });
    const verified = await progressStatusForItem(db, itemId, auth.users.owner, { now: later(declaredAt, 100) });
    assert.equal(verified.state, 'verified');
    assert.equal(verified.stagnating, false);

    // A rejection is not a verification: the item can still be stagnating.
    const rejectedDeclaration = await declare(itemId, 65, { version: 3 });
    assert.equal(rejectedDeclaration.status, 201);
    await reconcile(rejectedDeclaration.body.id, 'rejected', { note: 'Synthetic reason', version: 4 });
    const rejected = await progressStatusForItem(db, itemId, auth.users.owner, {
      now: later(rejectedDeclaration.body.declared_at, 20),
    });
    assert.equal(rejected.state, 'rejected');
    assert.equal(rejected.stagnating, true);
  });

  await t.test('a status read writes nothing and appends no audit event', async () => {
    const site = await newSite('read-only');
    const { itemId } = await scope(site);
    const declared = await declare(itemId, 55);
    await reconcile(declared.body.id, 'verified', { verifiedPercent: 50, version: 1 });

    const beforeDeclaration = await db.get('SELECT * FROM progress_declarations WHERE site_id = ?', site.id);
    const beforeEvents = await db.all('SELECT * FROM progress_declaration_events WHERE site_id = ? ORDER BY id', site.id);
    const beforeAudit = await db.all(`SELECT * FROM audit_events
      WHERE site_id = ? AND entity_type = 'progress_declaration' ORDER BY id`, site.id);

    const listed = await call('GET', `/api/site-progress/status?site_id=${site.id}`, { as: 'owner' });
    assert.equal(listed.status, 200);
    assert.equal(listed.body.length, 1);
    assert.equal(listed.body[0].state, 'verified');
    await progressStatusForItem(db, itemId, auth.users.owner);
    await call('GET', `/api/site-progress/status?site_id=${site.id}&stagnation_days=30`, { as: 'owner' });

    assert.deepEqual(await db.get('SELECT * FROM progress_declarations WHERE site_id = ?', site.id), beforeDeclaration);
    assert.deepEqual(await db.all('SELECT * FROM progress_declaration_events WHERE site_id = ? ORDER BY id', site.id), beforeEvents);
    assert.deepEqual(await db.all(`SELECT * FROM audit_events
      WHERE site_id = ? AND entity_type = 'progress_declaration' ORDER BY id`, site.id), beforeAudit);
  });

  await t.test('a detached declaration is not part of the site item list', async () => {
    const site = await newSite('detached');
    const { itemId } = await scope(site);
    const declared = await declare(itemId, 45);
    await db.run('DELETE FROM site_progress_items WHERE id = ?', itemId);

    const detached = await db.get('SELECT * FROM progress_declarations WHERE id = ?', declared.body.id);
    assert.equal(detached.site_progress_item_id, null);

    const listed = await call('GET', `/api/site-progress/status?site_id=${site.id}`, { as: 'owner' });
    assert.equal(listed.status, 200);
    assert.deepEqual(listed.body, []);
    await assert.rejects(progressStatusForItem(db, itemId, auth.users.owner),
      error => error.status === 404 && error.code === 'SITE_PROGRESS_ITEM_NOT_FOUND');
  });

  await t.test('invalid ids and thresholds are rejected before reading', async () => {
    const site = await newSite('validation');
    const itemId = await item(site, await wbs(site, '1'));

    assert.equal((await call('GET', '/api/site-progress/status')).status, 400);
    assert.equal((await call('GET', '/api/site-progress/status?site_id=not-a-uuid')).status, 400);
    const badDays = await call('GET', `/api/site-progress/status?site_id=${site.id}&stagnation_days=abc`);
    assert.equal(badDays.status, 400);
    assert.equal(badDays.body.code, 'VALIDATION_ERROR');
    const unknown = await call('GET', `/api/site-progress/status?site_id=${randomUUID()}`, { as: 'owner' });
    assert.equal(unknown.status, 404);
    assert.equal(unknown.body.code, 'SITE_NOT_FOUND');
    await assert.rejects(progressStatusForItem(db, 'not-a-uuid', auth.users.owner),
      error => error.status === 400 && error.code === 'VALIDATION_ERROR');
    // Sanity: the valid item is still readable and unchanged.
    const status = await progressStatusForItem(db, itemId, auth.users.owner);
    assert.equal(status.state, 'undeclared');
  });
});
