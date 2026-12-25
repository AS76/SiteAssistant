import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { openSqliteTestDb, openTestDb, isPg } from './helpers/db.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';
import { createSite } from '../server/repository.mjs';
import { createServer } from '../server/http.mjs';
import { createLoginLimiter, hashPassword, login } from '../server/auth.mjs';
import {
  createMemberWorkforceLink, listMemberWorkforceLinks, removeMemberWorkforceLink,
} from '../server/member-workforce-links.mjs';

const pgSkip = isPg ? false : 'PostgreSQL not available locally';

for (const driver of ['sqlite', 'pg']) test(`member–workforce links ${driver}`, { skip: driver === 'pg' ? pgSkip : false }, async t => {
  const database = await (driver === 'sqlite' ? openSqliteTestDb() : openTestDb());
  const db = database.db;
  t.after(database.close);
  const auth = await authFixture(db);

  // Two sites with the same owner: the second one exists so a membership from
  // another site can be offered to a write and must not be linked.
  const siteA = await createSite(db, { code: randomUUID(), name: 'Synthetic member link site A' });
  const siteB = await createSite(db, { code: randomUUID(), name: 'Synthetic member link site B' });
  for (const role of ['owner', 'editor', 'verifier', 'viewer']) {
    await db.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)',
      siteA.id, auth.users[role].id, role);
  }
  await db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'owner')",
    siteB.id, auth.users.owner.id);

  // A genuine member of site B only: an account that can be offered to a write
  // on site A without being one of its members.
  const outsider = { id: randomUUID(), email: 'outsider@example.invalid', name: 'Example outsider' };
  await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
    VALUES (?, ?, ?, ?, 'scrypt', ?)`, outsider.id, outsider.email, outsider.name,
  await hashPassword('Synthetic-test-password!'), new Date().toISOString());
  await db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'editor')", siteB.id, outsider.id);
  const outsiderLogin = await login(db, { email: outsider.email, password: 'Synthetic-test-password!' },
    { limiter: createLoginLimiter() });
  auth.cookies.outsider = `sa_session=${outsiderLogin.token}`;

  const at = new Date().toISOString();
  const employee = async (site = siteA, names = {}) => {
    const id = randomUUID();
    await db.run(`INSERT INTO employees (id, site_id, employee_no, first_name, last_name, created_at)
      VALUES (?, ?, ?, ?, ?, ?)`, id, site.id, `SYN-${id.slice(0, 8)}`,
    names.first_name ?? 'Synthetic', names.last_name ?? 'Worker', at);
    return id;
  };

  const api = requestListener(createServer(db));
  const call = (method, path, { body, as = 'owner' } = {}) =>
    api(path, { method, body, cookie: auth.cookies[as] });
  const collection = site => `/api/sites/${site.id}/member-workforce-links`;
  const detail = (site, memberId) => `${collection(site)}/${memberId}`;
  // Each case starts from no mapping at all; the audit trail is left alone.
  const reset = () => db.run('DELETE FROM site_member_workforce_links');

  await t.test('without a link the list is empty and the perimeter grants nothing', async () => {
    const listed = await call('GET', collection(siteA));
    assert.equal(listed.status, 200);
    assert.deepEqual(listed.body, []);
    // The same absence through the module: the permission slice of the next
    // shard reads this list, so an empty list is the whole perimeter.
    assert.deepEqual(await listMemberWorkforceLinks(db, siteA.id, auth.users.owner), []);
  });

  await t.test('create, read and remove a link, with the team derived from the workforce projection', async () => {
    await reset();
    const worker = await employee();
    const created = await call('PUT', detail(siteA, auth.users.editor.id), { body: { employee_id: worker } });
    assert.equal(created.status, 201);
    assert.equal(created.body.site_id, siteA.id);
    assert.equal(created.body.member_id, auth.users.editor.id);
    assert.equal(created.body.employee_id, worker);
    assert.equal(created.body.member_name, 'Example editor');
    assert.equal(created.body.member_email, 'editor@example.invalid');
    // No team link yet: the field is null, not a guess from the name.
    assert.equal(created.body.team_id, null);
    assert.equal(created.body.team_label, null);

    // The crew is read from workforce_team_links, never copied into this table.
    await db.run(`INSERT INTO workforce_team_links
      (site_id, employee_id, source_namespace, source_employee_no, team_label, fact_date)
      VALUES (?, ?, 'synthetic-source', 'SYN-1', 'Synthetic crew', ?)`,
    siteA.id, worker, at);
    const listed = await call('GET', collection(siteA));
    assert.equal(listed.status, 200);
    assert.equal(listed.body.length, 1);
    assert.equal(listed.body[0].team_label, 'Synthetic crew');
    const stored = await db.get(`SELECT count(*) AS total FROM site_member_workforce_links
      WHERE site_id = ? AND member_id = ?`, siteA.id, auth.users.editor.id);
    assert.equal(Number(stored.total), 1);

    const removed = await call('DELETE', detail(siteA, auth.users.editor.id));
    assert.equal(removed.status, 200);
    assert.deepEqual(removed.body, { site_id: siteA.id, member_id: auth.users.editor.id });
    assert.deepEqual((await call('GET', collection(siteA))).body, []);
    // Removing an already removed link is a missing resource, not a 500.
    const again = await call('DELETE', detail(siteA, auth.users.editor.id));
    assert.equal(again.status, 404);
    assert.equal(again.body.code, 'MEMBER_WORKFORCE_LINK_NOT_FOUND');
  });

  await t.test('a disappeared employee keeps the link but loses the derived team', async () => {
    await reset();
    const worker = await employee();
    await call('PUT', detail(siteA, auth.users.editor.id), { body: { employee_id: worker } });
    await db.run(`INSERT INTO workforce_team_links
      (site_id, employee_id, source_namespace, source_employee_no, team_label, fact_date)
      VALUES (?, ?, 'synthetic-source', 'SYN-1', 'Synthetic crew', ?)`,
    siteA.id, worker, at);
    assert.equal((await call('GET', collection(siteA))).body[0].team_label, 'Synthetic crew');

    // An HR promotion deletes the replaceable projection row and keeps the link
    // tables as provenance. The mapping survives, the old crew must not.
    await db.run('DELETE FROM employees WHERE id = ?', worker);
    const listed = await call('GET', collection(siteA));
    assert.equal(listed.status, 200);
    assert.equal(listed.body.length, 1);
    assert.equal(listed.body[0].employee_id, worker);
    assert.equal(listed.body[0].team_id, null);
    assert.equal(listed.body[0].team_label, null);
  });

  await t.test('the site in the body cannot disagree with the path', async () => {
    await reset();
    const worker = await employee();
    const mismatch = await call('PUT', detail(siteA, auth.users.verifier.id), {
      body: { site_id: siteB.id, employee_id: worker },
    });
    assert.equal(mismatch.status, 400);
    assert.equal(mismatch.body.code, 'VALIDATION_ERROR');
    const missing = await call('PUT', detail(siteA, auth.users.verifier.id), { body: {} });
    assert.equal(missing.status, 400);
    assert.equal(missing.body.code, 'VALIDATION_ERROR');
    assert.deepEqual((await call('GET', collection(siteA))).body, []);
  });

  await t.test('a member of another site is not found and is never linked', async () => {
    await reset();
    const worker = await employee(siteB);
    const crossSite = await call('PUT', detail(siteA, outsider.id), { body: { employee_id: worker } });
    // The outsider is a member of site B only, so site A has no such member.
    assert.equal(crossSite.status, 404);
    assert.equal(crossSite.body.code, 'MEMBER_NOT_FOUND');
    assert.deepEqual((await call('GET', collection(siteA))).body, []);
    // Linking the very same employee on the site the member belongs to works.
    const linked = await call('PUT', detail(siteB, outsider.id), { body: { employee_id: worker } });
    assert.equal(linked.status, 201);
    assert.equal(linked.body.site_id, siteB.id);
  });

  await t.test('a duplicate is refused for the member and for the employee', async () => {
    await reset();
    const first = await employee();
    const second = await employee();
    const created = await call('PUT', detail(siteA, auth.users.owner.id), { body: { employee_id: first } });
    assert.equal(created.status, 201);

    // The same member cannot own a second employee.
    const sameMember = await call('PUT', detail(siteA, auth.users.owner.id), { body: { employee_id: second } });
    assert.equal(sameMember.status, 409);
    assert.equal(sameMember.body.code, 'MEMBER_WORKFORCE_LINK_EXISTS');

    // The same employee cannot answer to a second member.
    const sameEmployee = await call('PUT', detail(siteA, auth.users.viewer.id), { body: { employee_id: first } });
    assert.equal(sameEmployee.status, 409);
    assert.equal(sameEmployee.body.code, 'MEMBER_WORKFORCE_LINK_EXISTS');

    // Neither refused write created a second row.
    assert.equal((await call('GET', collection(siteA))).body.length, 1);
  });

  await t.test('only an owner reads or writes the mapping', async () => {
    await reset();
    const worker = await employee();
    assert.equal((await call('GET', collection(siteA), { as: 'editor' })).status, 403);
    assert.equal((await call('GET', collection(siteA), { as: 'viewer' })).status, 403);
    assert.equal((await call('PUT', detail(siteA, auth.users.editor.id), {
      body: { employee_id: worker }, as: 'editor',
    })).status, 403);
    assert.equal((await call('DELETE', detail(siteA, auth.users.viewer.id), { as: 'viewer' })).status, 403);
    // The caller has no membership on the site: the gate answers as for a site
    // that does not exist (F-22).
    assert.equal((await call('GET', collection(siteB), { as: 'editor' })).status, 404);
    assert.deepEqual((await call('GET', collection(siteA))).body, []);
  });

  await t.test('an employee with the same name as the member is not matched', async () => {
    await reset();
    // A workforce person whose first and last name equal the member's display
    // name. Nothing in the module compares names or addresses, so the only way
    // this row could appear is a link that was never declared.
    const lookalike = await employee(siteA, { first_name: 'Example', last_name: 'verifier' });
    const listed = await call('GET', collection(siteA));
    assert.ok(listed.body.every(row => row.employee_id !== lookalike));

    const linked = await employee(siteA, { first_name: 'Someone', last_name: 'Else' });
    const created = await createMemberWorkforceLink(db,
      siteA.id, { memberId: auth.users.verifier.id, employeeId: linked }, auth.users.owner);
    const after = await call('GET', collection(siteA));
    assert.ok(after.body.some(row => row.member_id === auth.users.verifier.id && row.employee_id === linked));
    assert.ok(after.body.every(row => row.employee_id !== lookalike));
    assert.equal(created.employee_id, linked);
  });

  await t.test('each write is audited as a member–workforce link and stays owner-only', async () => {
    await reset();
    const worker = await employee();
    const created = await createMemberWorkforceLink(db,
      siteA.id, { memberId: auth.users.owner.id, employeeId: worker }, auth.users.owner);
    const audit = await db.all(`SELECT entity_type, entity_id, action FROM audit_events
      WHERE site_id = ? AND entity_type = 'member_workforce_link' ORDER BY at, id`, siteA.id);
    assert.ok(audit.some(row => row.action === 'create' && row.entity_id === auth.users.owner.id));
    await removeMemberWorkforceLink(db, siteA.id, auth.users.owner.id, auth.users.owner);
    assert.ok((await db.all(`SELECT action FROM audit_events
      WHERE site_id = ? AND entity_type = 'member_workforce_link'`, siteA.id)).some(row => row.action === 'delete'));

    // The audit trail names a login and a workforce person: a verifier may read
    // the log but neither the filtered type nor the unfiltered listing.
    const filtered = await call('GET',
      `/api/audit-events?site_id=${siteA.id}&entity_type=member_workforce_link`, { as: 'verifier' });
    assert.equal(filtered.status, 403);
    const unfiltered = await call('GET', `/api/audit-events?site_id=${siteA.id}`, { as: 'verifier' });
    assert.equal(unfiltered.status, 200);
    assert.ok(unfiltered.body.every(row => row.entity_type !== 'member_workforce_link'));
    const ownerView = await call('GET',
      `/api/audit-events?site_id=${siteA.id}&entity_type=member_workforce_link`);
    assert.equal(ownerView.status, 200);
    assert.ok(ownerView.body.some(row => row.entity_id === auth.users.owner.id));
    assert.equal(created.member_id, auth.users.owner.id);
  });
});
