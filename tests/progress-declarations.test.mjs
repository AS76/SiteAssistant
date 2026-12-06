import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { openSqliteTestDb, openTestDb, isPg } from './helpers/db.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';
import { createSite } from '../server/repository.mjs';
import { createServer } from '../server/http.mjs';

const pgSkip = isPg ? false : 'PostgreSQL not available locally';
// One synthetic instant: the assertions never depend on the host clock or zone.
const at = '2026-01-15T08:00:00.000Z';

for (const driver of ['sqlite', 'pg']) test(`progress declarations ${driver}`, { skip: driver === 'pg' ? pgSkip : false }, async t => {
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
    const site = await createSite(db, { code: randomUUID(), name: `Synthetic declaration ${label}` });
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
  const auditRows = site => db.all(`SELECT * FROM audit_events
    WHERE site_id = ? AND entity_type = 'progress_declaration' ORDER BY at, id`, site.id);
  // PostgreSQL returns NUMERIC as text; the assertions compare numbers.
  const eventRows = async declarationId => (await db.all(`SELECT * FROM progress_declaration_events
    WHERE declaration_id = ? ORDER BY version, at, id`, declarationId)).map(row => ({
    ...row,
    from_percent: row.from_percent == null ? null : Number(row.from_percent),
    to_percent: row.to_percent == null ? null : Number(row.to_percent),
    version: Number(row.version),
  }));
  const declarationCount = async site => Number((await db.get(
    'SELECT count(*) AS total FROM progress_declarations WHERE site_id = ?', site.id)).total);

  await t.test('a non-owner role inside its perimeter may declare on its own item', async () => {
    const site = await newSite('verifier-declare');
    const { itemId } = await scope(site);
    const declared = await call('POST', `/api/site-progress/${itemId}/declarations`, {
      as: 'verifier', body: { percent: 45 },
    });
    assert.equal(declared.status, 201);
    assert.equal(declared.body.declared_by, auth.users.verifier.id);
    assert.equal(declared.body.version, 1);
    assert.equal(declared.body.state, 'declared');
  });

  await t.test('a declaration inside the perimeter records one event and one audit row', async () => {
    const site = await newSite('inside');
    const { itemId } = await scope(site);
    const created = await call('POST', `/api/site-progress/${itemId}/declarations`, {
      as: 'editor', body: { percent: 25, note: 'Synthetic progress note' },
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.declared_percent, 25);
    assert.equal(created.body.version, 1);
    assert.equal(created.body.state, 'declared');
    assert.equal(created.body.declared_by, auth.users.editor.id);
    assert.equal(created.body.note, 'Synthetic progress note');
    assert.equal(created.body.verified_percent, null);
    assert.equal(created.body.verified_by, null);
    assert.equal(created.body.verified_at, null);

    const listed = await call('GET', `/api/site-progress/${itemId}/declarations`, { as: 'editor' });
    assert.equal(listed.status, 200);
    assert.equal(listed.body.length, 1);
    assert.equal(listed.body[0].id, created.body.id);
    assert.equal(listed.body[0].declared_by_name, 'Example editor');
    // A viewer without a link is outside the perimeter: on read the item is
    // hidden as not found, and a declaration is refused by the role gate.
    const viewerRead = await call('GET', `/api/site-progress/${itemId}/declarations`, { as: 'viewer' });
    assert.equal(viewerRead.status, 404);
    const viewerWrite = await call('POST', `/api/site-progress/${itemId}/declarations`, {
      as: 'viewer', body: { percent: 30 },
    });
    assert.equal(viewerWrite.status, 403);
    assert.equal(viewerWrite.body.code, 'FORBIDDEN');

    const events = await call('GET', `/api/site-progress/declarations/${created.body.id}/events`, { as: 'editor' });
    assert.equal(events.status, 200);
    assert.equal(events.body.length, 1);
    assert.equal(events.body[0].event, 'declared');
    assert.equal(events.body[0].from_percent, null);
    assert.equal(events.body[0].to_percent, 25);
    assert.equal(events.body[0].version, 1);
    assert.equal(events.body[0].actor_id, auth.users.editor.id);
    assert.equal(events.body[0].actor_name, 'Example editor');

    const audit = await auditRows(site);
    assert.equal(audit.length, 1);
    assert.equal(audit[0].entity_id, created.body.id);
    assert.equal(audit[0].action, 'create');
    assert.equal(audit[0].actor, auth.users.editor.id);
  });

  await t.test('declaring outside the derived perimeter is refused and writes nothing', async () => {
    const site = await newSite('outside');
    await scope(site);
    // A second WBS node with no task assignment is outside the verifier's perimeter.
    const outsideItem = await item(site, await wbs(site, '2'));
    const refused = await call('POST', `/api/site-progress/${outsideItem}/declarations`, {
      as: 'verifier', body: { percent: 40 },
    });
    assert.equal(refused.status, 403);
    assert.equal(refused.body.code, 'PROGRESS_DECLARATION_OUTSIDE_PERIMETER');
    assert.equal(await declarationCount(site), 0);
    assert.deepEqual(await auditRows(site), []);
    assert.deepEqual(await db.all(`SELECT * FROM progress_declaration_events WHERE site_id = ?`, site.id), []);
  });

  await t.test('no link or no crew grants no perimeter, while the owner may still declare', async () => {
    const site = await newSite('fail-closed');
    const { itemId, employeeId } = await scope(site);

    // The explicit link disappears: the verifier has no perimeter at all.
    await db.run('DELETE FROM site_member_workforce_links WHERE site_id = ? AND member_id = ?',
      site.id, auth.users.verifier.id);
    const unlinked = await call('POST', `/api/site-progress/${itemId}/declarations`, {
      as: 'verifier', body: { percent: 30 },
    });
    assert.equal(unlinked.status, 403);
    assert.equal(unlinked.body.code, 'PROGRESS_DECLARATION_OUTSIDE_PERIMETER');

    // The link is back but the crew attribution is gone: still no perimeter.
    await link(site, auth.users.verifier.id, employeeId);
    await db.run('DELETE FROM workforce_team_links WHERE site_id = ? AND employee_id = ?', site.id, employeeId);
    const crewless = await call('POST', `/api/site-progress/${itemId}/declarations`, {
      as: 'verifier', body: { percent: 30 },
    });
    assert.equal(crewless.status, 403);
    assert.equal(crewless.body.code, 'PROGRESS_DECLARATION_OUTSIDE_PERIMETER');
    assert.equal(await declarationCount(site), 0);

    // The documented exception: the owner declares on any item of the site,
    // without a member–workforce link of their own.
    const owner = await call('POST', `/api/site-progress/${itemId}/declarations`, {
      as: 'owner', body: { percent: 35 },
    });
    assert.equal(owner.status, 201);
    assert.equal(owner.body.declared_by, auth.users.owner.id);
    assert.equal(await declarationCount(site), 1);
  });

  await t.test('a second declaration without the current version is a conflict', async () => {
    const site = await newSite('double');
    const { itemId } = await scope(site);
    const first = await call('POST', `/api/site-progress/${itemId}/declarations`, {
      as: 'editor', body: { percent: 40 },
    });
    assert.equal(first.status, 201);
    const second = await call('POST', `/api/site-progress/${itemId}/declarations`, {
      as: 'editor', body: { percent: 60 },
    });
    assert.equal(second.status, 409);
    assert.equal(second.body.code, 'PROGRESS_DECLARATION_CONFLICT');

    const listed = await call('GET', `/api/site-progress/${itemId}/declarations`, { as: 'editor' });
    assert.equal(listed.body.length, 1);
    assert.equal(listed.body[0].declared_percent, 40);
    assert.equal(listed.body[0].version, 1);
    assert.equal(listed.body[0].state, 'declared');
    assert.equal((await eventRows(first.body.id)).length, 1);
    assert.equal((await auditRows(site)).length, 1);
  });

  await t.test('a stale version is a conflict and does not advance the declaration', async () => {
    const site = await newSite('stale');
    const { itemId } = await scope(site);
    const first = await call('POST', `/api/site-progress/${itemId}/declarations`, {
      as: 'editor', body: { percent: 10 },
    });
    const second = await call('POST', `/api/site-progress/${itemId}/declarations`, {
      as: 'editor', body: { percent: 20, version: 1 },
    });
    assert.equal(second.status, 201);
    assert.equal(second.body.version, 2);
    const stale = await call('POST', `/api/site-progress/${itemId}/declarations`, {
      as: 'editor', body: { percent: 30, version: 1 },
    });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.code, 'PROGRESS_DECLARATION_CONFLICT');
    const listed = await call('GET', `/api/site-progress/${itemId}/declarations`, { as: 'editor' });
    assert.equal(listed.body[0].declared_percent, 20);
    assert.equal(listed.body[0].version, 2);
    assert.equal((await eventRows(first.body.id)).length, 2);
    assert.equal((await auditRows(site)).length, 2);
  });

  await t.test('a redeclaration supersedes the prior verification and clears its fields', async () => {
    const site = await newSite('supersede');
    const { itemId } = await scope(site);
    const declared = await call('POST', `/api/site-progress/${itemId}/declarations`, {
      as: 'editor', body: { percent: 40 },
    });
    const verified = await call('POST', `/api/site-progress/declarations/${declared.body.id}/reconcile`, {
      as: 'owner', body: { decision: 'verified', verified_percent: 35, version: 1 },
    });
    assert.equal(verified.status, 200);
    assert.equal(verified.body.state, 'verified');
    assert.equal(verified.body.verified_percent, 35);
    assert.equal(verified.body.verified_by, auth.users.owner.id);
    assert.ok(verified.body.verified_at);
    assert.equal(verified.body.version, 2);
    // The declaration keeps its declared value; only the verification is new.
    assert.equal(verified.body.declared_percent, 40);

    const redeclared = await call('POST', `/api/site-progress/${itemId}/declarations`, {
      as: 'editor', body: { percent: 50, version: 2 },
    });
    assert.equal(redeclared.status, 201);
    assert.equal(redeclared.body.state, 'declared');
    assert.equal(redeclared.body.declared_percent, 50);
    assert.equal(redeclared.body.version, 3);
    assert.equal(redeclared.body.verified_percent, null);
    assert.equal(redeclared.body.verified_by, null);
    assert.equal(redeclared.body.verified_at, null);

    const events = await eventRows(declared.body.id);
    assert.deepEqual(events.map(event => [event.event, event.from_percent, event.to_percent, event.version]), [
      ['declared', null, 40, 1],
      ['verified', 40, 35, 2],
      ['redeclared', 40, 50, 3],
    ]);
    assert.equal((await auditRows(site)).length, 3);
  });

  await t.test('the author can never reconcile their own declaration, owners included', async () => {
    const site = await newSite('self-verify');
    const { itemId } = await scope(site);
    const declared = await call('POST', `/api/site-progress/${itemId}/declarations`, {
      as: 'owner', body: { percent: 60 },
    });
    assert.equal(declared.status, 201);
    const self = await call('POST', `/api/site-progress/declarations/${declared.body.id}/reconcile`, {
      as: 'owner', body: { decision: 'verified', verified_percent: 55, version: 1 },
    });
    assert.equal(self.status, 403);
    assert.equal(self.body.code, 'PROGRESS_DECLARATION_SELF_VERIFY');
    const untouched = await call('GET', `/api/site-progress/${itemId}/declarations`, { as: 'owner' });
    assert.equal(untouched.body[0].state, 'declared');
    assert.equal(untouched.body[0].version, 1);

    // Another member with a reconcile role can verify it, even outside the
    // perimeter: reconciliation is a site-level review, not a declaration.
    const other = await call('POST', `/api/site-progress/declarations/${declared.body.id}/reconcile`, {
      as: 'editor', body: { decision: 'verified', verified_percent: 55, version: 1 },
    });
    assert.equal(other.status, 200);
    assert.equal(other.body.state, 'verified');
    assert.equal(other.body.verified_percent, 55);
    assert.equal(other.body.verified_by, auth.users.editor.id);
  });

  await t.test('the audit listing applies the progress gate and the derived perimeter', async () => {
    const site = await newSite('audit-scope');
    const { itemId } = await scope(site);
    const declared = await call('POST', `/api/site-progress/${itemId}/declarations`, {
      as: 'owner', body: { percent: 65 },
    });
    assert.equal(declared.status, 201);
    const filtered = `/api/audit-events?site_id=${site.id}&entity_type=progress_declaration`;
    const unfiltered = `/api/audit-events?site_id=${site.id}`;

    // The owner declares site-wide and reads the declaration audit row.
    const ownerFiltered = await call('GET', filtered, { as: 'owner' });
    assert.equal(ownerFiltered.status, 200);
    assert.equal(ownerFiltered.body.length, 1);
    assert.equal(ownerFiltered.body[0].entity_id, declared.body.id);

    // A second declaration sits outside the verifier's perimeter.
    const outsideItem = await item(site, await wbs(site, '2'));
    const outside = await call('POST', `/api/site-progress/${outsideItem}/declarations`, {
      as: 'owner', body: { percent: 15 },
    });
    assert.equal(outside.status, 201);

    // The verifier is linked into the first item's crew: the filtered listing
    // shows that declaration and never the outside one.
    const verifierFiltered = await call('GET', filtered, { as: 'verifier' });
    assert.equal(verifierFiltered.status, 200);
    assert.equal(verifierFiltered.body.length, 1);
    assert.equal(verifierFiltered.body[0].entity_id, declared.body.id);
    const verifierAll = await call('GET', unfiltered, { as: 'verifier' });
    assert.equal(verifierAll.status, 200);
    assert.equal(verifierAll.body.filter(row => row.entity_type === 'progress_declaration').length, 1);

    // A second site where the verifier has no link at all: neither listing
    // discloses the declaration or its percentage.
    const bare = await newSite('audit-scope-none');
    const bareItem = await item(bare, await wbs(bare, '1'));
    const bareDeclaration = await call('POST', `/api/site-progress/${bareItem}/declarations`, {
      as: 'owner', body: { percent: 20 },
    });
    assert.equal(bareDeclaration.status, 201);
    const bareFiltered = await call('GET', `/api/audit-events?site_id=${bare.id}&entity_type=progress_declaration`, { as: 'verifier' });
    assert.equal(bareFiltered.status, 200);
    assert.equal(bareFiltered.body.length, 0);
    const bareAll = await call('GET', `/api/audit-events?site_id=${bare.id}`, { as: 'verifier' });
    assert.equal(bareAll.status, 200);
    assert.equal(bareAll.body.filter(row => row.entity_type === 'progress_declaration').length, 0);
  });

  await t.test('a rejection needs a note and leaves no verified percentage', async () => {
    const site = await newSite('reject');
    const { itemId } = await scope(site);
    const declared = await call('POST', `/api/site-progress/${itemId}/declarations`, {
      as: 'owner', body: { percent: 70 },
    });
    const bare = await call('POST', `/api/site-progress/declarations/${declared.body.id}/reconcile`, {
      as: 'editor', body: { decision: 'rejected', version: 1 },
    });
    assert.equal(bare.status, 400);
    assert.equal(bare.body.code, 'VALIDATION_ERROR');
    const short = await call('POST', `/api/site-progress/declarations/${declared.body.id}/reconcile`, {
      as: 'editor', body: { decision: 'rejected', note: 'ab', version: 1 },
    });
    assert.equal(short.status, 400);
    const contradictory = await call('POST', `/api/site-progress/declarations/${declared.body.id}/reconcile`, {
      as: 'editor', body: { decision: 'rejected', note: 'Synthetic reason', verified_percent: 50, version: 1 },
    });
    assert.equal(contradictory.status, 400);
    const rejected = await call('POST', `/api/site-progress/declarations/${declared.body.id}/reconcile`, {
      as: 'editor', body: { decision: 'rejected', note: 'Synthetic reason', version: 1 },
    });
    assert.equal(rejected.status, 200);
    assert.equal(rejected.body.state, 'rejected');
    assert.equal(rejected.body.verified_percent, null);
    assert.equal(rejected.body.verified_by, null);
    assert.equal(rejected.body.version, 2);
    const events = await eventRows(declared.body.id);
    assert.equal(events.at(-1).event, 'rejected');
    assert.equal(events.at(-1).note, 'Synthetic reason');
    assert.equal(events.at(-1).to_percent, null);
    // The rejection's actor is only in the history: the declaration clears it.
    const history = await call('GET', `/api/site-progress/declarations/${declared.body.id}/events`, { as: 'owner' });
    assert.equal(history.status, 200);
    assert.equal(history.body.at(-1).event, 'rejected');
    assert.equal(history.body.at(-1).actor_name, 'Example editor');
    assert.equal(history.body.at(-1).note, 'Synthetic reason');
  });

  await t.test('invalid percentages, notes and versions are rejected before writing', async () => {
    const site = await newSite('validation');
    const { itemId } = await scope(site);
    for (const percent of [101, -1, 150]) {
      const invalid = await call('POST', `/api/site-progress/${itemId}/declarations`, {
        as: 'editor', body: { percent },
      });
      assert.equal(invalid.status, 400, `percent ${percent}`);
      assert.equal(invalid.body.code, 'VALIDATION_ERROR');
    }
    assert.equal((await call('POST', `/api/site-progress/${itemId}/declarations`, {
      as: 'editor', body: { percent: '50' },
    })).status, 400);
    assert.equal((await call('POST', `/api/site-progress/${itemId}/declarations`, {
      as: 'editor', body: { percent: 50, note: 'x'.repeat(2001) },
    })).status, 400);
    assert.equal((await call('POST', `/api/site-progress/${itemId}/declarations`, {
      as: 'editor', body: { percent: 50, version: 1.5 },
    })).status, 400);
    assert.equal((await call('POST', '/api/site-progress/not-a-uuid/declarations', {
      as: 'editor', body: { percent: 50 },
    })).status, 400);
    assert.equal((await call('POST', `/api/site-progress/${randomUUID()}/declarations`, {
      as: 'editor', body: { percent: 50 },
    })).status, 404);
    assert.equal(await declarationCount(site), 0);
    assert.deepEqual(await auditRows(site), []);
  });

  await t.test('ids of another site are not found on declare, list, reconcile and events', async () => {
    const siteA = await newSite('cross A');
    await scope(siteA);
    // Site B has the owner only: the editor is a member of site A, not of B.
    const siteB = await createSite(db, { code: randomUUID(), name: 'Synthetic declaration cross B' });
    await db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'owner')",
      siteB.id, auth.users.owner.id);
    const foreignItem = await item(siteB, await wbs(siteB, 'B1'));

    const declare = await call('POST', `/api/site-progress/${foreignItem}/declarations`, {
      as: 'editor', body: { percent: 20 },
    });
    assert.equal(declare.status, 404);
    assert.equal(declare.body.code, 'SITE_PROGRESS_ITEM_NOT_FOUND');
    assert.equal((await call('GET', `/api/site-progress/${foreignItem}/declarations`, { as: 'editor' })).status, 404);

    // The owner of both sites creates the declaration in site B.
    const created = await call('POST', `/api/site-progress/${foreignItem}/declarations`, {
      as: 'owner', body: { percent: 20 },
    });
    assert.equal(created.status, 201);
    const reconcile = await call('POST', `/api/site-progress/declarations/${created.body.id}/reconcile`, {
      as: 'editor', body: { decision: 'verified', verified_percent: 20, version: 1 },
    });
    assert.equal(reconcile.status, 404);
    assert.equal(reconcile.body.code, 'PROGRESS_DECLARATION_NOT_FOUND');
    const events = await call('GET', `/api/site-progress/declarations/${created.body.id}/events`, { as: 'editor' });
    assert.equal(events.status, 404);
    assert.equal(events.body.code, 'PROGRESS_DECLARATION_NOT_FOUND');
    // The owner of site B still reads all four resources there.
    assert.equal((await call('GET', `/api/site-progress/${foreignItem}/declarations`, { as: 'owner' })).status, 200);
  });
});
