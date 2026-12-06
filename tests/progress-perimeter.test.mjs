import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { openSqliteTestDb, openTestDb, isPg } from './helpers/db.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';
import { createSite } from '../server/repository.mjs';
import { createServer } from '../server/http.mjs';
import { countSiteProgress, listSiteProgress } from '../server/site-progress.mjs';
import { memberProgressPerimeter, progressPerimeterClause } from '../server/progress-perimeter.mjs';

const pgSkip = isPg ? false : 'PostgreSQL not available locally';
// A single synthetic instant: nothing here depends on the host clock or zone.
const at = '2026-01-15T08:00:00.000Z';
const unauthenticated = error => error.status === 401 && error.code === 'UNAUTHENTICATED';

for (const driver of ['sqlite', 'pg']) test(`progress perimeter ${driver}`, { skip: driver === 'pg' ? pgSkip : false }, async t => {
  const database = await (driver === 'sqlite' ? openSqliteTestDb() : openTestDb());
  const db = database.db;
  t.after(database.close);
  const auth = await authFixture(db);
  const api = requestListener(createServer(db));
  const call = (path, { as = 'editor' } = {}) => api(path, { cookie: auth.cookies[as] });
  const own = (site, as = 'editor', extra = '') =>
    call(`/api/site-progress?site_id=${site.id}&own=1${extra}`, { as });
  let sourceRow = 0;

  // Every scenario gets its own site: tables are shared by the test database, so
  // a stray row from another case must never be able to explain a result.
  const siteOf = async label => {
    const site = await createSite(db, { code: randomUUID(), name: `Synthetic perimeter ${label}` });
    for (const role of ['owner', 'editor', 'viewer']) {
      await db.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)',
        site.id, auth.users[role].id, role);
    }
    // Assignments only count while the task reconciliation is adopted, the same
    // rule the task view applies; a rolled-back site is exercised separately.
    await db.run(`INSERT INTO reconciliation_adoptions (site_id, module, enabled, revision, changed_at, changed_by)
      VALUES (?, 'tasks', TRUE, 1, ?, ?)`, site.id, at, auth.users.owner.id);
    return site;
  };
  const setAdoption = (site, enabled) => db.run(
    "UPDATE reconciliation_adoptions SET enabled = ? WHERE site_id = ? AND module = 'tasks'", enabled, site.id);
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
  // The crew attribution is a projection fact, not a member property: it is
  // read from workforce_team_links and never copied into the mapping.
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
  const assignTeam = async (site, taskId, teamId, { validTo = null } = {}) => {
    const batchId = randomUUID();
    await db.run(`INSERT INTO reconciliation_batches
      (site_id, module, id, adoption_revision, decision_hash, decided_at, decided_by)
      VALUES (?, 'tasks', ?, 1, 'synthetic', ?, ?)`, site.id, batchId, at, auth.users.owner.id);
    await db.run(`INSERT INTO task_assignment_links
      (site_id, task_id, field, version, team_id, snapshot, valid_from, valid_to, end_action, batch_id, module)
      VALUES (?, ?, 'executor', 1, ?, '{}', ?, ?, ?, ?, 'tasks')`,
    site.id, taskId, teamId, at, validTo, validTo == null ? null : 'superseded', batchId);
  };
  const item = async (site, wbsId) => {
    const id = randomUUID();
    await db.run(`INSERT INTO site_progress_items (id, site_id, wbs_id, description, source_row, created_at)
      VALUES (?, ?, ?, 'Synthetic progress item', ?, ?)`, id, site.id, wbsId, ++sourceRow, at);
    return id;
  };

  await t.test('a linked member sees only the WBS of tasks currently assigned to the crew', async () => {
    const site = await siteOf('crew');
    const inScope = await wbs(site, '1'), otherTeam = await wbs(site, '2'),
      ended = await wbs(site, '3'), unassigned = await wbs(site, '4');
    const crewA = await crew(site, 'Synthetic crew A'), crewB = await crew(site, 'Synthetic crew B');
    const alice = await employee(site, 'A'), bob = await employee(site, 'B');
    await attribute(site, alice, crewA);
    await attribute(site, bob, crewB);
    await link(site, auth.users.editor.id, alice);
    await assignTeam(site, await task(site, inScope), crewA);
    await assignTeam(site, await task(site, otherTeam), crewB);
    // A superseded assignment is history: it must not keep its WBS in scope.
    await assignTeam(site, await task(site, ended), crewA, { validTo: '2026-02-15T08:00:00.000Z' });
    const visible = await item(site, inScope);
    const foreignTeam = await item(site, otherTeam);
    const superseded = await item(site, ended);
    const noTask = await item(site, unassigned);
    const noWbs = await item(site, null);

    assert.deepEqual(await memberProgressPerimeter(db, site.id, auth.users.editor.id),
      { linked: true, employeeId: alice, teamId: crewA });
    // The item of the other crew, the superseded one, the unassigned one and the
    // one without a WBS node all stay out of the perimeter.
    const rows = await listSiteProgress(db, { siteId: site.id, own: true }, auth.users.editor);
    assert.deepEqual(rows.map(row => row.id), [visible]);
    assert.equal(await countSiteProgress(db, { siteId: site.id, own: true }, auth.users.editor), 1);

    // Without `own` the result is exactly what it was before this filter existed.
    const all = await listSiteProgress(db, { siteId: site.id }, auth.users.editor);
    assert.deepEqual(new Set(all.map(row => row.id)),
      new Set([visible, foreignTeam, superseded, noTask, noWbs]));
    assert.deepEqual((await listSiteProgress(db, { siteId: site.id, own: false }, auth.users.editor))
      .map(row => row.id), all.map(row => row.id));
    assert.equal(await countSiteProgress(db, { siteId: site.id, own: false }, auth.users.editor), all.length);

    // `own` is one more conjunct: it composes with the WBS filter already there.
    assert.deepEqual((await listSiteProgress(db, { siteId: site.id, own: true, wbsId: inScope },
      auth.users.editor)).map(row => row.id), [visible]);
    assert.deepEqual(await listSiteProgress(db, { siteId: site.id, own: true, wbsId: otherTeam },
      auth.users.editor), []);
  });

  await t.test('the HTTP filter is own=1 and passes through the same perimeter', async () => {
    const site = await siteOf('http');
    const inScope = await wbs(site, '1'), otherTeam = await wbs(site, '2');
    const crewA = await crew(site, 'Synthetic crew A'), crewB = await crew(site, 'Synthetic crew B');
    const alice = await employee(site, 'A'), bob = await employee(site, 'B');
    await attribute(site, alice, crewA);
    await attribute(site, bob, crewB);
    await link(site, auth.users.editor.id, alice);
    await assignTeam(site, await task(site, inScope), crewA);
    await assignTeam(site, await task(site, otherTeam), crewB);
    const mine = await item(site, inScope);
    await item(site, otherTeam);

    const filtered = await own(site);
    assert.equal(filtered.status, 200);
    assert.deepEqual(filtered.body.map(row => row.id), [mine]);
    assert.equal(filtered.headers['x-total-count'], '1');
    // own=0 and no own keep the whole site, as before.
    const whole = await call(`/api/site-progress?site_id=${site.id}`);
    assert.equal(whole.status, 200);
    assert.equal(whole.body.length, 2);
    const explicit = await call(`/api/site-progress?site_id=${site.id}&own=0`);
    assert.equal(explicit.status, 200);
    assert.deepEqual(explicit.body.map(row => row.id), whole.body.map(row => row.id));
    // Anything other than 0 or 1 is refused, never treated as "all".
    for (const value of ['2', 'true', '', 'all']) {
      const bad = await call(`/api/site-progress?site_id=${site.id}&own=${value}`);
      assert.equal(bad.status, 400, value);
      assert.equal(bad.body.code, 'VALIDATION_ERROR');
    }
    assert.deepEqual((await own(site, 'viewer')).body, []);
  });

  await t.test('without a link or a crew the perimeter is empty, not an error', async () => {
    const site = await siteOf('unlinked');
    const node = await wbs(site, '1');
    const crewA = await crew(site, 'Synthetic crew');
    const alice = await employee(site, 'A');
    await attribute(site, alice, crewA);
    await assignTeam(site, await task(site, node), crewA);
    await item(site, node);

    // No mapping: fail-closed, and the rest of the site is still readable.
    assert.deepEqual(await memberProgressPerimeter(db, site.id, auth.users.viewer.id),
      { linked: false, employeeId: null, teamId: null });
    assert.deepEqual(await listSiteProgress(db, { siteId: site.id, own: true }, auth.users.viewer), []);
    assert.equal(await countSiteProgress(db, { siteId: site.id, own: true }, auth.users.viewer), 0);
    assert.equal((await listSiteProgress(db, { siteId: site.id }, auth.users.viewer)).length, 1);
    const response = await own(site, 'viewer');
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, []);
    assert.equal(response.headers['x-total-count'], '0');

    // A team link with a null team_id attributes the employee to no crew. Even
    // with a task assigned to a real crew on the same WBS, the perimeter is
    // empty rather than "everything".
    const bare = await siteOf('null-team'), bareNode = await wbs(bare, '1');
    const bareCrew = await crew(bare, 'Synthetic crew'), worker = await employee(bare, 'C');
    await db.run(`INSERT INTO workforce_team_links
      (site_id, employee_id, source_namespace, source_employee_no, team_id, team_label, fact_date)
      VALUES (?, ?, 'synthetic-source', 'SYN-1', NULL, 'Synthetic crew', '2026-01-15')`,
    bare.id, worker);
    await link(bare, auth.users.editor.id, worker);
    await assignTeam(bare, await task(bare, bareNode), bareCrew);
    await item(bare, bareNode);
    assert.deepEqual(await memberProgressPerimeter(db, bare.id, auth.users.editor.id),
      { linked: true, employeeId: worker, teamId: null });
    assert.deepEqual(await listSiteProgress(db, { siteId: bare.id, own: true }, auth.users.editor), []);
    assert.equal(await countSiteProgress(db, { siteId: bare.id, own: true }, auth.users.editor), 0);
  });

  await t.test('a disappeared employee keeps the link but loses the crew', async () => {
    const site = await siteOf('gone');
    const node = await wbs(site, '1');
    const crewA = await crew(site, 'Synthetic crew');
    const alice = await employee(site, 'A');
    await attribute(site, alice, crewA);
    await link(site, auth.users.editor.id, alice);
    await assignTeam(site, await task(site, node), crewA);
    await item(site, node);

    assert.deepEqual((await listSiteProgress(db, { siteId: site.id, own: true }, auth.users.editor))
      .map(row => row.id).length, 1);
    // An HR promotion deletes the replaceable projection row and keeps the link
    // tables as provenance: the mapping survives, the old crew must not.
    await db.run('DELETE FROM employees WHERE id = ?', alice);
    assert.deepEqual(await memberProgressPerimeter(db, site.id, auth.users.editor.id),
      { linked: true, employeeId: alice, teamId: null });
    assert.deepEqual(await listSiteProgress(db, { siteId: site.id, own: true }, auth.users.editor), []);
    // The historical link is still visible as a link, not silently removed.
    assert.equal(Number((await db.get(`SELECT count(*) AS total FROM site_member_workforce_links
      WHERE site_id = ? AND member_id = ?`, site.id, auth.users.editor.id)).total), 1);
  });

  await t.test('the perimeter never leaks another site', async () => {
    const home = await siteOf('home'), foreign = await siteOf('foreign');
    const homeNode = await wbs(home, '1'), foreignNode = await wbs(foreign, '1');
    const homeCrew = await crew(home, 'Home crew'), foreignCrew = await crew(foreign, 'Foreign crew');
    const homeWorker = await employee(home, 'H'), foreignWorker = await employee(foreign, 'F');
    await attribute(home, homeWorker, homeCrew);
    await attribute(foreign, foreignWorker, foreignCrew);
    // The same login is linked on both sites, to a different crew on each.
    await link(home, auth.users.editor.id, homeWorker);
    await link(foreign, auth.users.editor.id, foreignWorker);
    await assignTeam(home, await task(home, homeNode), homeCrew);
    await assignTeam(foreign, await task(foreign, foreignNode), foreignCrew);
    const mine = await item(home, homeNode), theirs = await item(foreign, foreignNode);

    const rows = await listSiteProgress(db, { siteId: home.id, own: true }, auth.users.editor);
    assert.deepEqual(rows.map(row => row.id), [mine]);
    assert.ok(rows.every(row => row.site_id === home.id));
    assert.ok(rows.every(row => row.id !== theirs));
    assert.equal(await countSiteProgress(db, { siteId: home.id, own: true }, auth.users.editor), 1);
    // The other site keeps its own perimeter, never the union of the two.
    assert.deepEqual((await listSiteProgress(db, { siteId: foreign.id, own: true }, auth.users.editor))
      .map(row => row.id), [theirs]);
  });

  // Rolling back a task reconciliation disables adoption for the whole task
  // module: the rows that remain open stop being current, so they must stop
  // selecting progress items too.
  await t.test('disabling task reconciliation empties the perimeter', async () => {
    const site = await siteOf('rollback');
    const node = await wbs(site, '1');
    const crewA = await crew(site, 'Rollback crew');
    const worker = await employee(site, 'R');
    await attribute(site, worker, crewA);
    await link(site, auth.users.editor.id, worker);
    await assignTeam(site, await task(site, node), crewA);
    await item(site, node);

    assert.equal(await countSiteProgress(db, { siteId: site.id, own: true }, auth.users.editor), 1);
    await setAdoption(site, false);
    assert.equal(await countSiteProgress(db, { siteId: site.id, own: true }, auth.users.editor), 0);
    assert.deepEqual(await listSiteProgress(db, { siteId: site.id, own: true }, auth.users.editor), []);

    // The full site view is unaffected: only the own-activities filter narrows.
    assert.equal(await countSiteProgress(db, { siteId: site.id }, auth.users.editor), 1);
  });

  // An archived crew is not current either: the task view hides it and the
  // perimeter must agree, or a supervisor would see items nobody is assigned to.
  await t.test('an archived crew leaves the perimeter', async () => {
    const site = await siteOf('archived');
    const node = await wbs(site, '1');
    const crewA = await crew(site, 'Archived crew');
    const worker = await employee(site, 'X');
    await attribute(site, worker, crewA);
    await link(site, auth.users.editor.id, worker);
    await assignTeam(site, await task(site, node), crewA);
    await item(site, node);

    assert.equal(await countSiteProgress(db, { siteId: site.id, own: true }, auth.users.editor), 1);
    await db.run('UPDATE registry_teams SET archived_at = ? WHERE site_id = ? AND id = ?', at, site.id, crewA);
    assert.equal(await countSiteProgress(db, { siteId: site.id, own: true }, auth.users.editor), 0);
  });

  await t.test('the filter needs a caller and an unknown member is not found', async () => {
    const site = await siteOf('caller');
    await assert.rejects(listSiteProgress(db, { siteId: site.id, own: true }), unauthenticated);
    await assert.rejects(countSiteProgress(db, { siteId: site.id, own: true }), unauthenticated);
    // A login that is not a member of the site has no perimeter there: the same
    // "not found" as the mapping, never "everything".
    const outsider = await createSite(db, { code: randomUUID(), name: 'Synthetic perimeter only owner' });
    await db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'owner')",
      outsider.id, auth.users.owner.id);
    await assert.rejects(listSiteProgress(db, { siteId: outsider.id, own: true }, auth.users.editor),
      error => error.status === 404 && error.code === 'MEMBER_NOT_FOUND');
    // A malformed id is still a validation error before any query.
    await assert.rejects(listSiteProgress(db, { siteId: 'not-a-uuid', own: true }, auth.users.editor),
      error => error.status === 400 && error.code === 'VALIDATION_ERROR');
  });

  await t.test('the clause is fail-closed without a team and binds a team otherwise', () => {
    assert.deepEqual(progressPerimeterClause(null), { sql: '1 = 0', values: [] });
    const teamId = randomUUID(), fragment = progressPerimeterClause(teamId);
    assert.deepEqual(fragment.values, [teamId]);
    assert.match(fragment.sql, /l\.valid_to IS NULL/);
    assert.match(fragment.sql, /l\.team_id = \?/);
  });
});
