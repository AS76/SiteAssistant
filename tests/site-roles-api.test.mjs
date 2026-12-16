import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from '../server/http.mjs';
import { effectivePermissions } from '../server/repository.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';
import { openTestDb } from './helpers/db.mjs';

async function fixture(t) {
  const database = await openTestDb();
  t.after(database.close);
  const db = database.db;
  const auth = await authFixture(db);
  const api = requestListener(createServer(db));
  const siteId = await addSite(db, auth.users.owner.id);
  for (const role of ['editor', 'verifier', 'viewer']) {
    await db.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)', siteId, auth.users[role].id, role);
  }
  return { db, auth, api, siteId };
}

async function addSite(db, ownerId) {
  const siteId = randomUUID(), at = new Date().toISOString();
  await db.run('INSERT INTO sites (id, code, name, module_preset, created_at) VALUES (?, ?, ?, ?, ?)',
    siteId, `ROLES-API-${siteId}`, 'Synthetic roles API site', 'standard', at);
  await db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'owner')", siteId, ownerId);
  await db.run(`INSERT INTO site_role_assignments
    (id, site_id, user_id, role, valid_from, created_at, updated_at)
    VALUES (?, ?, ?, 'owner', '2020-01-01', ?, ?)`, randomUUID(), siteId, ownerId, at, at);
  return siteId;
}

const roleInput = (userId, roleKey) => ({
  user_id: userId, role_key: roleKey, valid_from: '2020-01-01', reason: 'synthetic API test',
});

function assertError(response, status, code) {
  assert.equal(response.status, status);
  assert.equal(response.body.code, code);
}

test('site role API persists legacy role_key and returns scoped assignments, history and templates', async t => {
  const { db, auth, api, siteId } = await fixture(t);
  const assigned = await api(`/api/sites/${siteId}/roles`, {
    method: 'POST', body: roleInput(auth.users.viewer.id, 'viewer'), cookie: auth.cookies.owner,
  });
  assert.equal(assigned.status, 201);
  assert.equal(assigned.body.role_key, 'viewer');
  assert.equal(assigned.body.role, undefined);
  const saved = await db.get('SELECT role AS role_key FROM site_role_assignments WHERE id = ?', assigned.body.id);
  assert.equal(saved.role_key, 'viewer');

  const editor = await api(`/api/sites/${siteId}/roles`, {
    method: 'POST', body: roleInput(auth.users.editor.id, 'editor'), cookie: auth.cookies.owner,
  });
  assert.equal(editor.status, 201);
  const ownerRead = await api(`/api/sites/${siteId}/roles`, { cookie: auth.cookies.owner });
  assert.equal(ownerRead.status, 200);
  assert.equal(ownerRead.body.assignments.filter(({ user_id }) => user_id === auth.users.viewer.id).length, 1);
  assert.ok(ownerRead.body.history.some(({ role_key }) => role_key === 'owner'));
  assert.equal(ownerRead.body.role_templates.find(({ role_key, module }) => role_key === 'pm' && module === 'workforce_names').allowed, false);
  assert.equal(ownerRead.body.role_templates.every(({ allowed }) => typeof allowed === 'boolean'), true);
  assert.equal((await api(`/api/sites/${siteId}/roles`, { cookie: auth.cookies.editor })).status, 200);
  assertError(await api(`/api/sites/${siteId}/roles`, { cookie: auth.cookies.viewer }), 403, 'FORBIDDEN');
  assertError(await api(`/api/sites/${siteId}/roles`, {
    method: 'POST', body: roleInput(auth.users.verifier.id, 'viewer'), cookie: auth.cookies.editor,
  }), 403, 'FORBIDDEN');

  const specialist = await api(`/api/sites/${siteId}/roles`, {
    method: 'POST', body: roleInput(auth.users.viewer.id, 'quality'), cookie: auth.cookies.owner,
  });
  assertError(specialist, 409, 'ROLE_NOT_ENABLED');
  assert.equal(await db.get("SELECT id FROM site_role_assignments WHERE site_id = ? AND role = 'quality'", siteId), undefined);
  assertError(await api(`/api/sites/${siteId}/roles`, {
    method: 'POST', body: roleInput(auth.users.viewer.id, 'not-a-role'), cookie: auth.cookies.owner,
  }), 400, 'VALIDATION_ERROR');
  assertError(await api(`/api/sites/${siteId}/roles`, {
    method: 'POST', body: roleInput(randomUUID(), 'viewer'), cookie: auth.cookies.owner,
  }), 404, 'USER_NOT_FOUND');
  assertError(await api(`/api/sites/${randomUUID()}/roles`, { cookie: auth.cookies.owner }), 404, 'SITE_NOT_FOUND');

  const otherSite = await addSite(db, auth.users.owner.id);
  assertError(await api(`/api/sites/${otherSite}/roles/${assigned.body.id}/revoke`, {
    method: 'POST', body: { reason: 'wrong site' }, cookie: auth.cookies.owner,
  }), 404, 'ROLE_ASSIGNMENT_NOT_FOUND');
});

test('assignment revocation does not remove legacy authority and corrections supersede', async t => {
  const { db, auth, api, siteId } = await fixture(t);
  const editor = await api(`/api/sites/${siteId}/roles`, {
    method: 'POST', body: roleInput(auth.users.editor.id, 'editor'), cookie: auth.cookies.owner,
  });
  assert.equal((await api(`/api/sites/${siteId}/roles`, { cookie: auth.cookies.editor })).status, 200);
  const revoked = await api(`/api/sites/${siteId}/roles/${editor.body.id}/revoke`, {
    method: 'POST', body: { reason: 'assignment ended' }, cookie: auth.cookies.owner,
  });
  assert.equal(revoked.status, 200);
  assert.ok(revoked.body.revoked_at);
  assert.equal((await api(`/api/sites/${siteId}/roles`, { cookie: auth.cookies.editor })).status, 200);

  const original = await api(`/api/sites/${siteId}/roles`, {
    method: 'POST', body: roleInput(auth.users.viewer.id, 'viewer'), cookie: auth.cookies.owner,
  });
  const before = await db.get('SELECT * FROM site_role_assignments WHERE id = ?', original.body.id);
  const corrected = await api(`/api/sites/${siteId}/roles/${original.body.id}/correct`, {
    method: 'POST', body: { valid_from: '2020-01-02', valid_to: '2030-01-01', reason: 'date correction' },
    cookie: auth.cookies.owner,
  });
  assert.equal(corrected.status, 201);
  assert.equal(corrected.body.supersedes_id, original.body.id);
  assert.equal(corrected.body.valid_from, '2020-01-02T00:00:00.000Z');
  assert.deepEqual({ ...await db.get('SELECT * FROM site_role_assignments WHERE id = ?', original.body.id) }, { ...before });
  const listed = await api(`/api/sites/${siteId}/roles`, { cookie: auth.cookies.owner });
  const viewerActive = listed.body.assignments.filter(({ user_id }) => user_id === auth.users.viewer.id);
  assert.deepEqual(viewerActive.map(({ id }) => id), [corrected.body.id]);
  assert.equal(listed.body.history.filter(({ user_id }) => user_id === auth.users.viewer.id).length, 2);
  for (const id of [original.body.id, corrected.body.id]) {
    const conflict = await api(`/api/sites/${siteId}/roles/${id}/correct`, {
      method: 'POST', body: { reason: 'invalid correction chain' }, cookie: auth.cookies.owner,
    });
    assertError(conflict, 409, 'ROLE_ASSIGNMENT_CORRECTION_CONFLICT');
  }
});

test('correction API accepts only enabled legacy role keys', async t => {
  const { db, auth, api, siteId } = await fixture(t);
  const original = await api(`/api/sites/${siteId}/roles`, {
    method: 'POST', body: roleInput(auth.users.viewer.id, 'viewer'), cookie: auth.cookies.owner,
  });
  const corrected = await api(`/api/sites/${siteId}/roles/${original.body.id}/correct`, {
    method: 'POST', body: { role_key: 'editor', reason: 'role_key correction' }, cookie: auth.cookies.owner,
  });
  assert.equal(corrected.status, 201);
  assert.equal(corrected.body.role_key, 'editor');
  assert.equal(corrected.body.supersedes_id, original.body.id);
  assert.equal((await db.get('SELECT role FROM site_role_assignments WHERE id = ?', corrected.body.id)).role, 'editor');

  const legacyOriginal = await api(`/api/sites/${siteId}/roles`, {
    method: 'POST', body: roleInput(auth.users.editor.id, 'viewer'), cookie: auth.cookies.owner,
  });
  const legacyCorrected = await api(`/api/sites/${siteId}/roles/${legacyOriginal.body.id}/correct`, {
    method: 'POST', body: { role: 'verifier', reason: 'legacy role correction' }, cookie: auth.cookies.owner,
  });
  assert.equal(legacyCorrected.status, 201);
  assert.equal(legacyCorrected.body.role_key, 'verifier');

  assertError(await api(`/api/sites/${siteId}/roles/${legacyOriginal.body.id}/correct`, {
    method: 'POST', body: { role_key: 'not-a-role' }, cookie: auth.cookies.owner,
  }), 400, 'VALIDATION_ERROR');
  const specialistOriginal = await api(`/api/sites/${siteId}/roles`, {
    method: 'POST', body: roleInput(auth.users.verifier.id, 'viewer'), cookie: auth.cookies.owner,
  });
  assertError(await api(`/api/sites/${siteId}/roles/${specialistOriginal.body.id}/correct`, {
    method: 'POST', body: { role_key: 'quality', reason: 'disabled role' }, cookie: auth.cookies.owner,
  }), 409, 'ROLE_NOT_ENABLED');
});

test('legacy assignments preserve operational reads after correction', async t => {
  const { auth, api, siteId } = await fixture(t);
  const original = await api(`/api/sites/${siteId}/roles`, {
    method: 'POST', body: roleInput(auth.users.viewer.id, 'viewer'), cookie: auth.cookies.owner,
  });
  const corrected = await api(`/api/sites/${siteId}/roles/${original.body.id}/correct`, {
    method: 'POST', body: { role_key: 'editor', reason: 'correct stored role' }, cookie: auth.cookies.owner,
  });
  assert.equal(corrected.status, 201);

  for (const path of [`/api/sites/${siteId}`, `/api/wbs?site_id=${siteId}`, `/api/site-progress?site_id=${siteId}`]) {
    const response = await api(path, { cookie: auth.cookies.viewer });
    assert.equal(response.status, 200, path);
  }
});

test('permission overrides remain observable calculations without changing legacy access', async t => {
  const { db, auth, api, siteId } = await fixture(t);
  await api(`/api/sites/${siteId}/roles`, {
    method: 'POST', body: roleInput(auth.users.viewer.id, 'viewer'), cookie: auth.cookies.owner,
  });
  const allowed = await api(`/api/sites/${siteId}/overrides`, {
    method: 'POST', cookie: auth.cookies.owner,
    body: { user_id: auth.users.viewer.id, module: 'workforce_names', action: 'read', allowed: true,
      valid_from: '2020-01-01', reason: 'synthetic shadow allow' },
  });
  assert.equal(allowed.status, 201);
  assert.equal(allowed.body.allowed, true);
  assert.ok((await effectivePermissions(db, siteId, auth.users.viewer.id)).includes('workforce_names'));

  const denied = await api(`/api/sites/${siteId}/overrides`, {
    method: 'POST', cookie: auth.cookies.owner,
    body: { user_id: auth.users.viewer.id, module: 'workforce_names', action: 'read', allowed: false,
      valid_from: '2020-01-01', reason: 'synthetic shadow deny' },
  });
  assert.equal(denied.status, 201);
  assert.equal(denied.body.allowed, false);
  assert.ok(!(await effectivePermissions(db, siteId, auth.users.viewer.id)).includes('workforce_names'));
  assertError(await api(`/api/sites/${siteId}/overrides`, {
    method: 'POST', cookie: auth.cookies.owner,
    body: { user_id: auth.users.viewer.id, module: 'workforce_names', action: 'read' },
  }), 400, 'VALIDATION_ERROR');
});
