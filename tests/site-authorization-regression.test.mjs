import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { openTestDb } from './helpers/db.mjs';
import { requestListener } from './helpers/auth.mjs';
import { createServer } from '../server/http.mjs';
import {
  correctAssignment,
  countDiary,
  createDiary,
  listDiary,
  listSites,
  listTasks,
  requireRole,
  revokeRole,
  setMember,
} from '../server/repository.mjs';
import { moduleAllowed } from '../server/module-access.mjs';

async function fixture(t) {
  const database = await openTestDb();
  t.after(database.close);
  const { db } = database;
  const siteId = randomUUID();
  const at = new Date().toISOString();
  await db.run('INSERT INTO sites (id, code, name, module_preset, created_at) VALUES (?, ?, ?, ?, ?)',
    siteId, `AUTH-${siteId}`, 'Synthetic authorization regression', 'standard', at);

  async function addUser() {
    const id = randomUUID();
    const user = { id, email: `${id}@example.invalid` };
    await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
      VALUES (?, ?, 'Synthetic authorization user', 'synthetic', 'scrypt', ?)`,
    user.id, user.email, at);
    return user;
  }

  async function addAssignment(user, role, { validFrom = '2020-01-01T00:00:00.000Z', validTo = null } = {}) {
    const assignment = { id: randomUUID(), site_id: siteId, user_id: user.id, role, valid_from: validFrom, valid_to: validTo };
    await db.run(`INSERT INTO site_role_assignments
      (id, site_id, user_id, role, valid_from, valid_to, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    assignment.id, siteId, user.id, role, validFrom, validTo, at, at);
    return assignment;
  }

  async function addLegacyMember(user, role) {
    await db.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)', siteId, user.id, role);
  }

  async function shadowEvents() {
    return (await db.all('SELECT * FROM authorization_shadow_events WHERE site_id = ? ORDER BY observed_at, id', siteId))
      .map(event => ({
        ...event,
        legacy_allowed: Boolean(event.legacy_allowed),
        shadow_allowed: Boolean(event.shadow_allowed),
      }));
  }

  return { db, siteId, addUser, addAssignment, addLegacyMember, shadowEvents };
}

test('revoking the last effective owner is rejected without affecting legacy access', async t => {
  const { db, siteId, addUser, addAssignment, addLegacyMember } = await fixture(t);
  const owner = await addUser();
  await addLegacyMember(owner, 'owner');
  const assignment = await addAssignment(owner, 'owner');
  await assert.rejects(revokeRole(db, siteId, assignment.id, { reason: 'last owner' }, owner),
    error => error.status === 409 && error.code === 'LAST_OWNER_REQUIRED');
  assert.equal(await requireRole(db, siteId, owner, ['owner']), 'owner');
});

test('assignment revocation cannot remove stale legacy membership or module access', async t => {
  const { db, siteId, addUser, addAssignment, addLegacyMember } = await fixture(t);
  const owner = await addUser(), subject = await addUser();
  await addLegacyMember(owner, 'owner');
  await addAssignment(owner, 'owner');
  await addLegacyMember(subject, 'owner');
  const assignment = await addAssignment(subject, 'viewer');
  await revokeRole(db, siteId, assignment.id, { reason: 'assignment ended' }, owner);
  assert.equal(await requireRole(db, siteId, subject, ['owner']), 'owner');
  assert.equal(await moduleAllowed(db, siteId, subject, 'overview'), true);
});

test('unscoped diary lists include legacy members and exclude assignment-only users', async t => {
  const { db, siteId, addUser, addAssignment, addLegacyMember } = await fixture(t);
  const owner = await addUser(), legacyUser = await addUser(), assignedUser = await addUser();
  await addLegacyMember(owner, 'owner');
  await addAssignment(owner, 'owner');
  const legacyAssignment = await addAssignment(legacyUser, 'viewer');
  await addLegacyMember(legacyUser, 'viewer');
  await addAssignment(assignedUser, 'viewer');
  const entry = await createDiary(db, {
    siteId, operational_date: '2026-01-15', shift: 'day', plan: 'Synthetic authorization regression',
  });
  await revokeRole(db, siteId, legacyAssignment.id, { reason: 'assignment ended' }, owner);
  assert.deepEqual((await listDiary(db, {}, legacyUser)).map(({ id }) => id), [entry.id]);
  assert.equal(await countDiary(db, {}, legacyUser), 1);
  assert.deepEqual(await listDiary(db, {}, assignedUser), []);
  assert.equal(await countDiary(db, {}, assignedUser), 0);
});

test('site-filtered task and diary reads retain legacy access and reject assignment-only users', async t => {
  const { db, siteId, addUser, addAssignment, addLegacyMember } = await fixture(t);
  const owner = await addUser(), legacyUser = await addUser(), assignedUser = await addUser();
  await addLegacyMember(owner, 'owner');
  await addAssignment(owner, 'owner');
  const legacyAssignment = await addAssignment(legacyUser, 'viewer');
  await addLegacyMember(legacyUser, 'viewer');
  await addAssignment(assignedUser, 'viewer');
  await revokeRole(db, siteId, legacyAssignment.id, { reason: 'assignment ended' }, owner);
  for (const list of [listTasks, listDiary]) {
    assert.deepEqual(await list(db, { siteId }, legacyUser), []);
    assert.deepEqual(await list(db, { siteId }, assignedUser), []);
  }
  for (const [user, status] of [[legacyUser, 200], [assignedUser, 404]]) {
    const request = requestListener(createServer(db, { authBypassUser: user.email, allowAuthBypass: true }));
    for (const collection of ['tasks', 'diary']) {
      const response = await request(`/api/${collection}?site_id=${siteId}`);
      assert.equal(response.status, status, `${collection} (${status}): ${JSON.stringify(response.body)}`);
    }
  }
});

test('an owner assignment whose validity already ended is not protected by the last-owner guard', async t => {
  const { db, siteId, addUser, addAssignment, addLegacyMember } = await fixture(t);
  const manager = await addUser(), expiredOwner = await addUser();
  await addLegacyMember(manager, 'owner');
  const expired = await addAssignment(expiredOwner, 'owner', {
    validFrom: '2020-01-01T00:00:00.000Z', validTo: '2020-01-02T00:00:00.000Z',
  });
  const revoked = await revokeRole(db, siteId, expired.id, { reason: 'expired access' }, manager);
  assert.ok(revoked.revoked_at);
});

test('a correction that expires the last owner assignment is rejected', async t => {
  const { db, siteId, addUser, addAssignment, addLegacyMember } = await fixture(t);
  const owner = await addUser();
  await addLegacyMember(owner, 'owner');
  const assignment = await addAssignment(owner, 'owner');
  await assert.rejects(correctAssignment(db, siteId, assignment.id, {
    valid_to: '2020-01-02T00:00:00.000Z', reason: 'expire the only owner',
  }, owner), error => error.status === 409 && error.code === 'LAST_OWNER_REQUIRED');
  assert.equal(await db.get('SELECT id FROM site_role_assignments WHERE supersedes_id = ?', assignment.id), undefined);
  assert.equal(await requireRole(db, siteId, owner, ['owner']), 'owner');
});

test('a legacy site with no assignment rows keeps its existing authorization', async t => {
  const { db, siteId, addUser, addLegacyMember } = await fixture(t);
  const owner = await addUser(), viewer = await addUser();
  await addLegacyMember(owner, 'owner');
  await addLegacyMember(viewer, 'viewer');
  assert.equal(await requireRole(db, siteId, owner, ['owner']), 'owner');
  assert.equal(await requireRole(db, siteId, viewer), 'viewer');
  assert.equal(await moduleAllowed(db, siteId, viewer, 'overview'), true);
});

test('setMember changes only legacy membership and never synchronizes assignments', async t => {
  const { db, siteId, addUser, addLegacyMember } = await fixture(t);
  const owner = await addUser(), subject = await addUser();
  await addLegacyMember(owner, 'owner');
  await addLegacyMember(subject, 'viewer');
  // An explicit module decision: the standard preset would grant `tools`.
  await db.run(`INSERT INTO member_module_access (id, site_id, user_id, module, allowed, created_at, updated_at)
    VALUES (?, ?, ?, 'tools', FALSE, ?, ?)`, randomUUID(), siteId, subject.id, new Date().toISOString(), new Date().toISOString());
  await setMember(db, siteId, { user_id: subject.id, role: 'editor' }, owner);
  assert.equal(await requireRole(db, siteId, subject, ['editor']), 'editor');
  assert.equal(await moduleAllowed(db, siteId, subject, 'tools'), false);
  assert.equal(await db.get('SELECT id FROM site_role_assignments WHERE site_id = ? AND user_id = ?', siteId, subject.id), undefined);
  await setMember(db, siteId, { user_id: subject.id, role: null }, owner);
  await assert.rejects(requireRole(db, siteId, subject), error => error.status === 404 && error.code === 'SITE_NOT_FOUND');
  assert.equal(await db.get('SELECT id FROM site_role_assignments WHERE site_id = ? AND user_id = ?', siteId, subject.id), undefined);
  // The removal clears the explicit decisions, so a re-add starts from the preset.
  assert.deepEqual(await db.all('SELECT module FROM member_module_access WHERE site_id = ? AND user_id = ?', siteId, subject.id), []);
  await setMember(db, siteId, { user_id: subject.id, role: 'editor' }, owner);
  assert.equal(await moduleAllowed(db, siteId, subject, 'tools'), true);
  assert.equal(await moduleAllowed(db, siteId, subject, 'logistics'), false);
  assert.deepEqual(await db.all('SELECT module FROM member_module_access WHERE site_id = ? AND user_id = ?', siteId, subject.id), []);
  assert.equal(await db.get('SELECT id FROM site_role_assignments WHERE site_id = ? AND user_id = ?', siteId, subject.id), undefined);
});

test('a superseded owner row is not treated as currently effective by the guard', async t => {
  const { db, siteId, addUser, addAssignment, addLegacyMember } = await fixture(t);
  const owner = await addUser(), otherOwner = await addUser(), manager = await addUser();
  await addLegacyMember(manager, 'owner');
  const original = await addAssignment(owner, 'owner');
  const surviving = await addAssignment(otherOwner, 'owner');
  await correctAssignment(db, siteId, original.id, { role: 'viewer', reason: 'historical correction' }, manager);
  await db.run('UPDATE site_role_assignments SET valid_to = ? WHERE id = ?', '2020-01-02T00:00:00.000Z', surviving.id);
  const revoked = await revokeRole(db, siteId, original.id, { reason: 'close superseded history' }, manager);
  assert.ok(revoked.revoked_at);
});

test('simultaneous revocations of different owners leave exactly one effective owner', async t => {
  const { db, siteId, addUser, addAssignment, addLegacyMember } = await fixture(t);
  const manager = await addUser(), firstOwner = await addUser(), secondOwner = await addUser();
  await addLegacyMember(manager, 'owner');
  const first = await addAssignment(firstOwner, 'owner');
  const second = await addAssignment(secondOwner, 'owner');
  const results = await Promise.all([first, second].map(assignment =>
    revokeRole(db, siteId, assignment.id, { reason: 'concurrent owner removal' }, manager)
      .then(() => ({ ok: true }))
      .catch(error => ({ ok: false, status: error.status, code: error.code }))));
  assert.equal(results.filter(result => result.ok).length, 1);
  assert.equal(results.filter(result => !result.ok && result.status === 409 && result.code === 'LAST_OWNER_REQUIRED').length, 1);
  const owners = await db.all(`SELECT user_id FROM site_role_assignments
    WHERE site_id = ? AND role = 'owner' AND revoked_at IS NULL`, siteId);
  assert.equal(owners.length, 1);
});

test('shadow divergence is recorded in its own sanitized, rate-limited table', async t => {
  const { db, siteId, addUser, addLegacyMember, shadowEvents } = await fixture(t);
  const viewer = await addUser();
  await addLegacyMember(viewer, 'viewer');
  assert.equal(await requireRole(db, siteId, viewer), 'viewer');
  assert.equal(await requireRole(db, siteId, viewer), 'viewer');
  const events = await shadowEvents();
  assert.equal(events.length, 1);
  assert.deepEqual(Object.keys(events[0]).sort(), ['action', 'id', 'legacy_allowed', 'legacy_roles_count',
    'module', 'observed_at', 'reason_code', 'shadow_allowed', 'shadow_roles_count', 'site_id']);
  assert.deepEqual({
    site_id: events[0].site_id, module: events[0].module, action: events[0].action,
    legacy_allowed: events[0].legacy_allowed, shadow_allowed: events[0].shadow_allowed,
    legacy_roles_count: events[0].legacy_roles_count, shadow_roles_count: events[0].shadow_roles_count,
    reason_code: events[0].reason_code,
  }, {
    site_id: siteId, module: 'site', action: 'read',
    legacy_allowed: true, shadow_allowed: false, legacy_roles_count: 1, shadow_roles_count: 0,
    reason_code: 'LEGACY_ALLOWED_SHADOW_DENIED',
  });
  assert.deepEqual(await db.all('SELECT * FROM audit_events WHERE site_id = ?', siteId), []);
});

test('assignments never create operational authority and shadow-only decisions are recorded', async t => {
  const { db, siteId, addUser, addAssignment, shadowEvents } = await fixture(t);
  const assignedUser = await addUser();
  await addAssignment(assignedUser, 'viewer');
  await assert.rejects(requireRole(db, siteId, assignedUser), error => error.status === 404 && error.code === 'SITE_NOT_FOUND');
  assert.equal(await moduleAllowed(db, siteId, assignedUser, 'overview'), false);
  assert.deepEqual(await listSites(db, assignedUser), []);
  const events = await shadowEvents();
  assert.equal(events.length, 2);
  for (const module of ['site', 'overview']) {
    const event = events.find(current => current.module === module);
    assert.ok(event, module);
    assert.equal(event.legacy_allowed, false);
    assert.equal(event.shadow_allowed, true);
    assert.equal(event.legacy_roles_count, 0);
    assert.equal(event.shadow_roles_count, 1);
    assert.equal(event.reason_code, 'LEGACY_DENIED_SHADOW_ALLOWED');
  }
});

test('a shadow computation failure is logged and the legacy allow decision continues', async t => {
  const { db, siteId, addUser, addLegacyMember, shadowEvents } = await fixture(t);
  const owner = await addUser();
  await addLegacyMember(owner, 'owner');
  const failingDb = {
    get: db.get.bind(db), run: db.run.bind(db), isUniqueViolation: db.isUniqueViolation.bind(db),
    all: async (sql, ...values) => {
      if (sql.includes('FROM site_role_assignments')) throw new Error('synthetic shadow failure');
      return db.all(sql, ...values);
    },
  };
  const errors = t.mock.method(console, 'error', () => {});
  assert.equal(await requireRole(failingDb, siteId, owner, ['owner']), 'owner');
  assert.equal(errors.mock.callCount(), 1);
  assert.deepEqual(await shadowEvents(), []);
});

// F-22: a non-member must not be able to tell an existing site from one that
// does not exist; a member without the required role still gets 403.
test('a non-member gets the same 404 for an existing site and for a missing one (F-22)', async t => {
  const { db, siteId, addUser, addLegacyMember } = await fixture(t);
  const owner = await addUser(), viewer = await addUser(), stranger = await addUser();
  await addLegacyMember(owner, 'owner');
  await addLegacyMember(viewer, 'viewer');
  const missingSiteId = randomUUID();
  const notFound = { status: 404, code: 'SITE_NOT_FOUND', message: 'Site not found.' };
  const rejection = async (id, user) => {
    try { await requireRole(db, id, user); } catch (error) {
      return { status: error.status, code: error.code, message: error.message };
    }
    return assert.fail('requireRole accepted a caller with no membership');
  };

  const errors = t.mock.method(console, 'error', () => {});
  assert.deepEqual(await rejection(siteId, stranger), notFound);
  assert.deepEqual(await rejection(missingSiteId, stranger), notFound);
  // A malformed identifier never reaches the shadow observation and answers the same way.
  assert.deepEqual(await rejection('not-a-site-id', stranger), notFound);
  assert.deepEqual(await rejection(randomUUID(), owner), notFound);
  assert.equal(errors.mock.callCount(), 0);
  // The site is already known to a member: an insufficient role stays a 403.
  await assert.rejects(requireRole(db, siteId, viewer, ['owner']),
    error => error.status === 403 && error.code === 'FORBIDDEN');

  // Over HTTP the two answers are identical: status, code, body, statements run, no log.
  const statements = [];
  const recording = new Proxy(db, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof value !== 'function' || !['get', 'all', 'run', 'exec'].includes(property)) return value;
      return (...args) => { statements.push(`${property}:${String(args[0])}`); return value.apply(target, args); };
    },
  });
  const request = requestListener(createServer(recording, { authBypassUser: stranger.email, allowAuthBypass: true }));
  const foreign = await request(`/api/tasks?site_id=${siteId}`);
  const foreignStatements = statements.splice(0);
  const missing = await request(`/api/tasks?site_id=${missingSiteId}`);
  const memberDenied = await requestListener(createServer(db, { authBypassUser: viewer.email, allowAuthBypass: true }))(
    `/api/sites/${siteId}/members`);
  assert.equal(foreign.status, 404);
  assert.deepEqual(foreign.body, { error: 'Site not found.', code: 'SITE_NOT_FOUND' });
  assert.deepEqual({ status: missing.status, body: missing.body }, { status: foreign.status, body: foreign.body });
  assert.deepEqual(statements, foreignStatements);
  assert.equal(errors.mock.callCount(), 0);
  assert.equal(memberDenied.status, 403);
  assert.equal(memberDenied.body.code, 'FORBIDDEN');
});
