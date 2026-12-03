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
  await db.run('INSERT INTO sites (id, code, name, created_at) VALUES (?, ?, ?, ?)',
    siteId, `AUTH-${siteId}`, 'Synthetic authorization regression', at);

  async function addUser() {
    const id = randomUUID();
    const user = { id, email: `${id}@example.invalid` };
    await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
      VALUES (?, ?, 'Synthetic authorization user', 'synthetic', 'scrypt', ?)`,
    user.id, user.email, at);
    return user;
  }

  async function addAssignment(user, role, { validFrom = '2020-01-01T00:00:00.000Z', validTo = null } = {}) {
    const assignment = {
      id: randomUUID(), site_id: siteId, user_id: user.id, role,
      valid_from: validFrom, valid_to: validTo,
    };
    await db.run(`INSERT INTO site_role_assignments
      (id, site_id, user_id, role, valid_from, valid_to, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    assignment.id, siteId, user.id, role, validFrom, validTo, at, at);
    return assignment;
  }

  async function addLegacyMember(user, role) {
    await db.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)', siteId, user.id, role);
  }

  return { db, siteId, addUser, addAssignment, addLegacyMember };
}

test('revoking the last effective owner is rejected without removing access', async t => {
  const { db, siteId, addUser, addAssignment } = await fixture(t);
  const owner = await addUser();
  const assignment = await addAssignment(owner, 'owner');

  await assert.rejects(
    revokeRole(db, siteId, assignment.id, { reason: 'last owner' }, owner),
    error => error.status === 409 && error.code === 'LAST_OWNER_REQUIRED',
  );
  assert.equal(await requireRole(db, siteId, owner, ['owner']), 'owner');
});

test('assignment revocation denies the very next role and module checks despite stale legacy membership', async t => {
  const { db, siteId, addUser, addAssignment, addLegacyMember } = await fixture(t);
  const owner = await addUser(), subject = await addUser();
  await addAssignment(owner, 'owner');
  const assignment = await addAssignment(subject, 'viewer');
  await addLegacyMember(subject, 'owner');

  assert.equal(await requireRole(db, siteId, subject, ['viewer']), 'viewer');
  assert.equal(await moduleAllowed(db, siteId, subject, 'overview'), true);
  await revokeRole(db, siteId, assignment.id, { reason: 'access ended' }, owner);
  await assert.rejects(
    requireRole(db, siteId, subject),
    error => error.status === 403 && error.code === 'FORBIDDEN',
  );
  assert.equal(await moduleAllowed(db, siteId, subject, 'overview'), false);
});

test('unscoped diary lists exclude revoked backfilled members but retain assigned readers', async t => {
  const { db, siteId, addUser, addAssignment, addLegacyMember } = await fixture(t);
  const owner = await addUser(), revokedUser = await addUser(), assignedUser = await addUser();
  await addAssignment(owner, 'owner');
  const revokedAssignment = await addAssignment(revokedUser, 'viewer');
  await addAssignment(assignedUser, 'viewer');
  await addLegacyMember(revokedUser, 'viewer');
  await addLegacyMember(assignedUser, 'viewer');
  const entry = await createDiary(db, {
    siteId, operational_date: '2026-01-15', shift: 'day', plan: 'Synthetic authorization regression',
  });

  await revokeRole(db, siteId, revokedAssignment.id, { reason: 'assignment ended' }, owner);

  assert.deepEqual(await listDiary(db, {}, revokedUser), []);
  assert.equal(await countDiary(db, {}, revokedUser), 0);
  assert.deepEqual((await listDiary(db, {}, assignedUser)).map(({ id }) => id), [entry.id]);
  assert.equal(await countDiary(db, {}, assignedUser), 1);
});

test('site-filtered task and diary reads reject revoked assignments despite stale membership', async t => {
  const { db, siteId, addUser, addAssignment, addLegacyMember } = await fixture(t);
  const owner = await addUser(), revokedUser = await addUser(), assignedUser = await addUser();
  await addAssignment(owner, 'owner');
  const revokedAssignment = await addAssignment(revokedUser, 'viewer');
  await addAssignment(assignedUser, 'viewer');
  await addLegacyMember(revokedUser, 'viewer');
  await addLegacyMember(assignedUser, 'viewer');

  await revokeRole(db, siteId, revokedAssignment.id, { reason: 'assignment ended' }, owner);

  for (const list of [listTasks, listDiary]) {
    await assert.rejects(
      list(db, { siteId }, revokedUser),
      error => error.status === 403 && error.code === 'FORBIDDEN',
    );
  }
  for (const [user, status] of [[revokedUser, 403], [assignedUser, 200]]) {
    const request = requestListener(createServer(db, { authBypassUser: user.email }));
    for (const collection of ['tasks', 'diary']) {
      const response = await request(`/api/${collection}?site_id=${siteId}`);
      assert.equal(response.status, status, `${collection} (${status}): ${JSON.stringify(response.body)}`);
    }
  }
});

test('an owner assignment whose validity already ended is not an effective owner', async t => {
  const { db, siteId, addUser, addAssignment } = await fixture(t);
  const manager = await addUser(), expiredOwner = await addUser();
  await addAssignment(manager, 'site_manager');
  const expired = await addAssignment(expiredOwner, 'owner', {
    validFrom: '2020-01-01T00:00:00.000Z', validTo: '2020-01-02T00:00:00.000Z',
  });

  const revoked = await revokeRole(db, siteId, expired.id, { reason: 'expired access' }, manager);
  assert.ok(revoked.revoked_at);
});

test('a correction that expires the last owner assignment is rejected', async t => {
  const { db, siteId, addUser, addAssignment } = await fixture(t);
  const owner = await addUser();
  const assignment = await addAssignment(owner, 'owner');

  await assert.rejects(
    correctAssignment(db, siteId, assignment.id, {
      valid_to: '2020-01-02T00:00:00.000Z', reason: 'expire the only owner',
    }, owner),
    error => error.status === 409 && error.code === 'LAST_OWNER_REQUIRED',
  );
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

test('setMember synchronizes assignments when changing and removing legacy members', async t => {
  const { db, siteId, addUser, addLegacyMember } = await fixture(t);
  const owner = await addUser(), subject = await addUser();
  await addLegacyMember(owner, 'owner');
  await addLegacyMember(subject, 'viewer');

  await setMember(db, siteId, { user_id: subject.id, role: 'editor' }, owner);
  const assigned = await db.get(`SELECT role, revoked_at FROM site_role_assignments
    WHERE site_id = ? AND user_id = ? AND revoked_at IS NULL`, siteId, subject.id);
  assert.equal(assigned.role, 'editor');
  assert.equal(assigned.revoked_at, null);
  assert.equal(await requireRole(db, siteId, subject, ['editor']), 'editor');
  assert.equal(await requireRole(db, siteId, owner, ['owner']), 'owner');

  await setMember(db, siteId, { user_id: subject.id, role: null }, owner);
  await assert.rejects(
    requireRole(db, siteId, subject),
    error => error.status === 403 && error.code === 'FORBIDDEN',
  );
  assert.equal(await db.get(`SELECT id FROM site_role_assignments
    WHERE site_id = ? AND user_id = ? AND revoked_at IS NULL`, siteId, subject.id), undefined);
});

test('a superseded owner row is not treated as currently effective', async t => {
  const { db, siteId, addUser, addAssignment } = await fixture(t);
  const owner = await addUser(), otherOwner = await addUser(), manager = await addUser();
  const original = await addAssignment(owner, 'owner');
  const surviving = await addAssignment(otherOwner, 'owner');
  await addAssignment(manager, 'site_manager');
  await correctAssignment(db, siteId, original.id, { role: 'viewer', reason: 'historical correction' }, owner);
  await db.run('UPDATE site_role_assignments SET valid_to = ? WHERE id = ?', '2020-01-02T00:00:00.000Z', surviving.id);

  const revoked = await revokeRole(db, siteId, original.id, { reason: 'close superseded history' }, manager);
  assert.ok(revoked.revoked_at);
});

test('simultaneous revocations of different owners leave exactly one effective owner', async t => {
  const { db, siteId, addUser, addAssignment } = await fixture(t);
  const manager = await addUser(), firstOwner = await addUser(), secondOwner = await addUser();
  await addAssignment(manager, 'site_manager');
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
