import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { openTestDb } from './helpers/db.mjs';
import { migrate } from '../server/migrations/index.mjs';
import { translatePlaceholders } from '../server/storage/pg.mjs';
import { withSavepoint } from '../server/storage/savepoint.mjs';
import {
  assignRole,
  correctAssignment,
  effectivePermissions,
  requireRole,
  revokeRole,
  ROLES,
  SITE_ROLE_KEYS,
  setOverride,
  updateSite,
} from '../server/repository.mjs';

async function seedSpecialistAssignment(db, siteId, userId, role, validFrom, validTo = null) {
  const id = randomUUID(), at = new Date().toISOString();
  await db.run(`INSERT INTO site_role_assignments
    (id, site_id, user_id, role, valid_from, valid_to, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, id, siteId, userId, role, validFrom, validTo, at, at);
  return { id };
}

test('legacy membership roles and site assignment role keys stay separate', () => {
  assert.deepEqual(ROLES, ['owner', 'editor', 'demo_user', 'verifier', 'viewer']);
  assert.deepEqual(SITE_ROLE_KEYS, [
    'owner', 'site_manager', 'supervisor', 'hse', 'quality', 'pm',
    'contractor_admin', 'worker', 'viewer', 'demo_user', 'editor', 'verifier',
  ]);
});

test('site role assignments and permission overrides', async t => {
  const database = await openTestDb();
  t.after(database.close);
  const { db } = database;
  const siteA = randomUUID(), siteB = randomUUID();
  const owner = { id: randomUUID() }, subject = { id: randomUUID() }, editor = { id: randomUUID() };
  const at = '2026-01-01T00:00:00.000Z';

  for (const [id, code] of [[siteA, 'ROLES-A'], [siteB, 'ROLES-B']]) {
    await db.run('INSERT INTO sites (id, code, name, module_preset, created_at) VALUES (?, ?, ?, ?, ?)',
      id, code, code, 'standard', at);
  }
  for (const [index, user] of [owner, subject, editor].entries()) {
    await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
      VALUES (?, ?, ?, ?, 'scrypt', ?)`, user.id, `roles-${index}@example.invalid`, `Role user ${index}`, 'synthetic', at);
  }

  for (const siteId of [siteA, siteB]) {
    await db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'owner')", siteId, owner.id);
    await db.run(`INSERT INTO site_role_assignments
      (id, site_id, user_id, role, valid_from, created_at, updated_at)
      VALUES (?, ?, ?, 'owner', '2020-01-01', ?, ?)`, randomUUID(), siteId, owner.id, at, at);
  }

  const ownerActor = owner;
  await t.test('active assignments union their per-role perimeters', async () => {
    const viewer = await assignRole(db, siteA, { user_id: subject.id, role: 'viewer', valid_from: '2020-01-01' }, ownerActor);
    assert.deepEqual(await effectivePermissions(db, siteA, subject.id), ['read']);
    await revokeRole(db, siteA, viewer.id, { reason: 'union setup' }, ownerActor);
    await seedSpecialistAssignment(db, siteA, subject.id, 'worker', '2020-01-01');
    await seedSpecialistAssignment(db, siteA, subject.id, 'quality', '2020-01-01');
    assert.deepEqual(await effectivePermissions(db, siteA, subject.id), ['read', 'verify', 'workforce_names', 'write']);

    // No role takes precedence over another: the union keeps the permissions
    // each template grants, even when another template does not grant that module
    // (pm's workforce_names row is not allowed, hse's is).
    const cumulative = randomUUID();
    await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
      VALUES (?, 'cumulative@example.invalid', 'Cumulative roles', 'synthetic', 'scrypt', ?)`, cumulative, at);
    await seedSpecialistAssignment(db, siteA, cumulative, 'pm', '2020-01-01');
    await seedSpecialistAssignment(db, siteA, cumulative, 'hse', '2020-01-01');
    assert.deepEqual(await effectivePermissions(db, siteA, cumulative),
      ['delete', 'manage', 'read', 'verify', 'workforce_names', 'write']);
  });

  await t.test('valid_from is inclusive and valid_to is exclusive, and future or expired roles are excluded', async () => {
    const datedUser = randomUUID();
    await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
      VALUES (?, 'dated@example.invalid', 'Dated user', 'synthetic', 'scrypt', ?)`, datedUser, at);
    await assignRole(db, siteA, {
      user_id: datedUser, role: 'viewer', valid_from: '2020-01-01', valid_to: '2020-12-31',
    }, ownerActor);
    await seedSpecialistAssignment(db, siteA, datedUser, 'quality', '2999-01-01');
    // valid_from is inclusive: the first instant of the window is admitted.
    assert.deepEqual(await effectivePermissions(db, siteA, datedUser, '2020-01-01'), ['read']);
    // valid_to is exclusive: the boundary instant 2020-12-31T00:00:00.000Z is
    // already outside the window, while the preceding millisecond is inside.
    assert.deepEqual(await effectivePermissions(db, siteA, datedUser, '2020-12-31'), []);
    assert.deepEqual(await effectivePermissions(db, siteA, datedUser, '2020-12-30T23:59:59.999Z'), ['read']);
    assert.deepEqual(await effectivePermissions(db, siteA, datedUser, '2021-01-01'), []);
    assert.deepEqual(await effectivePermissions(db, siteA, datedUser, '2999-01-01'), ['read', 'verify', 'workforce_names', 'write']);
  });

  await t.test('revocation is immediate and never deletes the assignment', async () => {
    const assignment = await assignRole(db, siteA, { user_id: subject.id, role: 'viewer', valid_from: '2020-01-01' }, ownerActor);
    const revoked = await revokeRole(db, siteA, assignment.id, { reason: 'access ended' }, ownerActor);
    assert.ok(revoked.revoked_at);
    assert.equal(revoked.revoked_by, owner.id);
    assert.ok(await db.get('SELECT id FROM site_role_assignments WHERE id = ?', assignment.id));
    assert.ok(!(await effectivePermissions(db, siteA, subject.id)).includes('manage'));
    const onlyRevokedUser = randomUUID();
    await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
      VALUES (?, ?, 'Revoked user', 'synthetic', 'scrypt', ?)`, onlyRevokedUser, 'revoked@example.invalid', at);
    const only = await assignRole(db, siteA, { user_id: onlyRevokedUser, role: 'viewer', valid_from: '2020-01-01' }, ownerActor);
    await revokeRole(db, siteA, only.id, { reason: 'immediate' }, ownerActor);
    assert.deepEqual(await effectivePermissions(db, siteA, onlyRevokedUser), []);
  });

  await t.test('an override on another site cannot deny access here', async () => {
    await assignRole(db, siteA, { user_id: subject.id, role: 'viewer', valid_from: '2020-01-01' }, ownerActor);
    await setOverride(db, siteB, { user_id: subject.id, permission: 'read', effect: 'deny', valid_from: '2020-01-01' }, ownerActor);
    assert.ok((await effectivePermissions(db, siteA, subject.id)).includes('read'));
  });

  await t.test('deny wins even when an allow override is also active', async () => {
    await setOverride(db, siteA, { user_id: subject.id, permission: 'verify', effect: 'allow', valid_from: '2020-01-01' }, ownerActor);
    await setOverride(db, siteB, { user_id: subject.id, permission: 'verify', effect: 'deny', valid_from: '2020-01-01' }, ownerActor);
    await setOverride(db, siteA, { user_id: subject.id, permission: 'verify', effect: 'deny', valid_from: '2020-01-01' }, ownerActor);
    assert.ok(!(await effectivePermissions(db, siteA, subject.id)).includes('verify'));
    assert.ok((await effectivePermissions(db, siteB, subject.id)).includes('read') === false);

    // An allow adds a permission the role does not hold; a later deny for the
    // same permission removes it again and leaves the other grants untouched.
    const overrideUser = randomUUID();
    await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
      VALUES (?, 'override-order@example.invalid', 'Override order', 'synthetic', 'scrypt', ?)`, overrideUser, at);
    await assignRole(db, siteA, { user_id: overrideUser, role: 'viewer', valid_from: '2020-01-01' }, ownerActor);
    assert.deepEqual(await effectivePermissions(db, siteA, overrideUser), ['read']);
    await setOverride(db, siteA, {
      user_id: overrideUser, permission: 'write', effect: 'allow', valid_from: '2020-01-01',
    }, ownerActor);
    assert.deepEqual(await effectivePermissions(db, siteA, overrideUser), ['read', 'write']);
    await setOverride(db, siteA, {
      user_id: overrideUser, permission: 'write', effect: 'deny', valid_from: '2020-01-01',
    }, ownerActor);
    assert.deepEqual(await effectivePermissions(db, siteA, overrideUser), ['read']);
  });

  await t.test('revoked, expired or superseded deny overrides stop applying', async () => {
    const ids = { revoked: randomUUID(), expired: randomUUID(), superseded: randomUUID() };
    for (const [name, id] of Object.entries(ids)) {
      await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
        VALUES (?, ?, 'Inactive override', 'synthetic', 'scrypt', ?)`, id, `override-${name}@example.invalid`, at);
      await assignRole(db, siteA, { user_id: id, role: 'viewer', valid_from: '2020-01-01' }, ownerActor);
    }

    const revoked = await setOverride(db, siteA, {
      user_id: ids.revoked, permission: 'read', effect: 'deny', valid_from: '2020-01-01',
    }, ownerActor);
    assert.deepEqual(await effectivePermissions(db, siteA, ids.revoked), []);
    await db.run('UPDATE site_permission_overrides SET revoked_at = ?, revoked_by = ? WHERE id = ?',
      '2020-06-01T00:00:00.000Z', owner.id, revoked.id);
    assert.deepEqual(await effectivePermissions(db, siteA, ids.revoked), ['read']);

    await setOverride(db, siteA, {
      user_id: ids.expired, permission: 'read', effect: 'deny',
      valid_from: '2020-01-01', valid_to: '2020-12-31',
    }, ownerActor);
    assert.deepEqual(await effectivePermissions(db, siteA, ids.expired, '2020-06-01T00:00:00.000Z'), []);
    assert.deepEqual(await effectivePermissions(db, siteA, ids.expired, '2021-01-01T00:00:00.000Z'), ['read']);

    const superseded = await setOverride(db, siteA, {
      user_id: ids.superseded, permission: 'read', effect: 'deny', valid_from: '2020-01-01',
    }, ownerActor);
    assert.deepEqual(await effectivePermissions(db, siteA, ids.superseded, '2020-06-01T00:00:00.000Z'), []);
    await db.run(`INSERT INTO site_permission_overrides
      (id, site_id, user_id, permission, effect, valid_from, valid_to, revoked_at, revoked_by,
       supersedes_id, reason, created_at, created_by, updated_at, updated_by)
      VALUES (?, ?, ?, 'read', 'allow', '2020-01-01T00:00:00.000Z', NULL, NULL, NULL, ?,
       'synthetic supersession', ?, ?, ?, ?)`,
    randomUUID(), siteA, ids.superseded, superseded.id, at, owner.id, at, owner.id);
    assert.deepEqual(await effectivePermissions(db, siteA, ids.superseded, '2020-06-01T00:00:00.000Z'), ['read']);
  });

  await t.test('a retroactive correction supersedes without changing the original', async () => {
    const original = await seedSpecialistAssignment(db, siteA, editor.id, 'site_manager', '2020-01-01');
    const before = await db.get('SELECT * FROM site_role_assignments WHERE id = ?', original.id);
    const correction = await correctAssignment(db, siteA, original.id, {
      role: 'viewer', valid_from: '2020-01-01', reason: 'retroactive correction',
    }, ownerActor);
    assert.equal(correction.supersedes_id, original.id);
    assert.deepEqual({ ...await db.get('SELECT * FROM site_role_assignments WHERE id = ?', original.id) }, { ...before });
    assert.deepEqual(await effectivePermissions(db, siteA, editor.id, '2020-06-01'), ['read']);
    for (const id of [original.id, correction.id]) {
      await assert.rejects(correctAssignment(db, siteA, id, { role: 'viewer', reason: 'invalid second correction' }, ownerActor),
        error => error.status === 409 && error.code === 'ROLE_ASSIGNMENT_CORRECTION_CONFLICT');
    }
  });

  await t.test('a non-manager cannot escalate their own or another users privileges', async () => {
    await assert.rejects(
      assignRole(db, siteA, { user_id: editor.id, role: 'owner', valid_from: '2020-01-01' }, editor),
      error => error.status === 404 && error.code === 'SITE_NOT_FOUND',
    );
    await assert.rejects(
      setOverride(db, siteA, { user_id: editor.id, permission: 'manage', effect: 'allow' }, editor),
      error => error.status === 404 && error.code === 'SITE_NOT_FOUND',
    );
    assert.ok(!(await effectivePermissions(db, siteA, editor.id)).includes('manage'));
  });

  await t.test('role mutations write only revocation audit and never shadow rows', async () => {
    const events = await db.all('SELECT * FROM audit_events');
    assert.equal(events.length, 3);
    assert.ok(events.every(event => event.entity_type === 'site_role_assignment' && event.action === 'revoke'));
    assert.deepEqual(await db.all('SELECT * FROM authorization_shadow_events'), []);
  });
});

test('revocation keeps the grant motivation and records the revocation note in audit', async t => {
  const database = await openTestDb();
  t.after(database.close);
  const { db } = database;
  const siteId = randomUUID();
  const owner = { id: randomUUID() }, subject = { id: randomUUID() };
  const at = '2026-01-01T00:00:00.000Z';
  await db.run('INSERT INTO sites (id, code, name, module_preset, created_at) VALUES (?, ?, ?, ?, ?)',
    siteId, 'REVOKE-AUDIT', 'Revoke audit', 'standard', at);
  for (const [index, user] of [owner, subject].entries()) {
    await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
      VALUES (?, ?, ?, 'synthetic', 'scrypt', ?)`, user.id, `revoke-audit-${index}@example.invalid`, `Revoke user ${index}`, at);
  }
  await db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'owner')", siteId, owner.id);
  await db.run(`INSERT INTO site_role_assignments
    (id, site_id, user_id, role, valid_from, created_at, updated_at)
    VALUES (?, ?, ?, 'owner', ?, ?, ?)`, randomUUID(), siteId, owner.id, at, at, at);

  const revokeEvents = id => db.all(`SELECT * FROM audit_events
    WHERE entity_type = 'site_role_assignment' AND action = 'revoke' AND entity_id = ?`, id);

  await t.test('a stated revocation reason is audited instead of overwriting the grant reason', async () => {
    const assignment = await assignRole(db, siteId,
      { user_id: subject.id, role: 'viewer', valid_from: '2020-01-01', reason: 'Original grant motivation' }, owner);
    const revoked = await revokeRole(db, siteId, assignment.id, { reason: 'Access X' }, owner);
    assert.equal(revoked.reason, 'Original grant motivation');
    assert.equal((await db.get('SELECT reason FROM site_role_assignments WHERE id = ?', assignment.id)).reason,
      'Original grant motivation');
    assert.ok(revoked.revoked_at);
    const events = await revokeEvents(assignment.id);
    assert.equal(events.length, 1);
    assert.equal(events[0].site_id, siteId);
    assert.equal(events[0].actor, owner.id);
    const changes = JSON.parse(events[0].changes);
    assert.equal(changes.note, 'Access X');
    assert.equal(changes.reason, undefined);
    assert.deepEqual(changes.revoked_by, { from: null, to: owner.id });
    assert.deepEqual(changes.revoked_at, { from: null, to: revoked.revoked_at });
  });

  await t.test('a revocation without a reason keeps the grant reason intact', async () => {
    const assignment = await assignRole(db, siteId,
      { user_id: subject.id, role: 'viewer', valid_from: '2021-01-01', reason: 'Second grant motivation' }, owner);
    const revoked = await revokeRole(db, siteId, assignment.id, {}, owner);
    assert.equal(revoked.reason, 'Second grant motivation');
    assert.equal((await db.get('SELECT reason FROM site_role_assignments WHERE id = ?', assignment.id)).reason,
      'Second grant motivation');
    const events = await revokeEvents(assignment.id);
    assert.equal(events.length, 1);
    const changes = JSON.parse(events[0].changes);
    assert.equal(changes.note, '');
  });
});

test('approved role templates enforce S1 assignment and permission boundaries', async t => {
  const database = await openTestDb();
  t.after(database.close);
  const { db } = database;
  const siteId = randomUUID();
  const owner = { id: randomUUID() };
  const at = '2026-01-01T00:00:00.000Z';
  await db.run('INSERT INTO sites (id, code, name, module_preset, created_at) VALUES (?, ?, ?, ?, ?)',
    siteId, 'S1-ROLES', 'S1 roles', 'standard', at);
  await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
    VALUES (?, 's1-owner@example.invalid', 'S1 owner', 'synthetic', 'scrypt', ?)`, owner.id, at);
  await db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'owner')", siteId, owner.id);
  await db.run(`INSERT INTO site_role_assignments
    (id, site_id, user_id, role, valid_from, created_at, updated_at)
    VALUES (?, ?, ?, 'owner', ?, ?, ?)`, randomUUID(), siteId, owner.id, at, at, at);

  async function target(email) {
    const id = randomUUID();
    await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
      VALUES (?, ?, 'S1 subject', 'synthetic', 'scrypt', ?)`, id, email, at);
    return { id };
  }

  await t.test('site_manager and quality assignments are rejected while specialist roles are disabled', async () => {
    const user = await target('s1-keys@example.invalid');
    for (const role of ['site_manager', 'quality']) {
      await assert.rejects(assignRole(db, siteId, { user_id: user.id, role, valid_from: at }, owner),
        error => error.status === 409 && error.code === 'ROLE_NOT_ENABLED');
    }
    assert.equal(await db.get('SELECT id FROM site_role_assignments WHERE site_id = ? AND user_id = ?', siteId, user.id), undefined);
  });

  await t.test('revoking mid-day denies the very next permission request', async () => {
    const user = await target('s1-revoked@example.invalid');
    const assignment = await seedSpecialistAssignment(db, siteId, user.id, 'worker', '2026-06-15T08:00:00.000Z');
    assert.deepEqual(await effectivePermissions(db, siteId, user.id, '2026-06-15T12:30:00.000Z'), ['read', 'write']);
    await revokeRole(db, siteId, assignment.id, { reason: 'mid-day revocation' }, owner);
    assert.deepEqual(await effectivePermissions(db, siteId, user.id), []);
  });

  await t.test('a pm override can be stored without enabling the specialist assignment', async () => {
    const user = await target('s1-pm@example.invalid');
    await assert.rejects(assignRole(db, siteId, { user_id: user.id, role: 'pm', valid_from: at }, owner),
      error => error.status === 409 && error.code === 'ROLE_NOT_ENABLED');
    assert.deepEqual(await effectivePermissions(db, siteId, user.id), []);
    await setOverride(db, siteId, {
      user_id: user.id, permission: 'workforce_names', effect: 'allow', valid_from: at,
    }, owner);
    assert.ok((await effectivePermissions(db, siteId, user.id)).includes('workforce_names'));
    assert.equal(await db.get("SELECT id FROM site_role_assignments WHERE site_id = ? AND role = 'pm'", siteId), undefined);
  });

  await t.test('legacy editor and verifier assignments retain their capabilities', async () => {
    const editor = await target('s1-editor@example.invalid');
    const verifier = await target('s1-verifier@example.invalid');
    await assignRole(db, siteId, { user_id: editor.id, role: 'editor', valid_from: at }, owner);
    await assignRole(db, siteId, { user_id: verifier.id, role: 'verifier', valid_from: at }, owner);
    assert.deepEqual(await effectivePermissions(db, siteId, editor.id), ['delete', 'read', 'write']);
    assert.deepEqual(await effectivePermissions(db, siteId, verifier.id), ['read', 'verify', 'write']);
  });

  await t.test('viewer is read-only and permissions come from role_templates', async () => {
    const user = await target('s1-viewer@example.invalid');
    await assignRole(db, siteId, { user_id: user.id, role: 'viewer', valid_from: at }, owner);
    assert.deepEqual(await effectivePermissions(db, siteId, user.id), ['read']);
    await assert.rejects(
      setOverride(db, siteId, { user_id: user.id, permission: 'write', effect: 'allow' }, user),
      error => error.status === 404 && error.code === 'SITE_NOT_FOUND',
    );
    await db.run("UPDATE role_templates SET allowed = FALSE WHERE role_key = 'viewer' AND action = 'read'");
    assert.deepEqual(await effectivePermissions(db, siteId, user.id), []);
  });
});

// In-process PostgreSQL (PGlite) so the transaction-abort semantics are real:
// a failed statement puts PostgreSQL in 25P02 until a ROLLBACK/ROLLBACK TO.
async function pgliteDatabase(t) {
  const pg = new PGlite();
  t.after(() => pg.close());
  const adapt = connection => ({
    exec: sql => connection.exec(sql),
    all: async (sql, ...values) => (await connection.query(translatePlaceholders(sql), values)).rows,
    get: async (sql, ...values) => (await connection.query(translatePlaceholders(sql), values)).rows[0],
    run: async (sql, ...values) => ({ rowCount: (await connection.query(translatePlaceholders(sql), values)).affectedRows }),
    isUniqueViolation: error => error.code === '23505',
  });
  const db = {
    ...adapt(pg),
    transaction: fn => pg.transaction(tx => fn({
      ...adapt(tx),
      // Same helper the production pg executor uses, against real PostgreSQL.
      savepoint: (name, run) => withSavepoint(sql => tx.exec(sql), name, run),
    })),
  };
  await migrate(db, { driver: 'pg' });
  return { db };
}

test('a failing shadow insert is isolated by a savepoint and cannot abort the operation', async t => {
  const { db } = await pgliteDatabase(t);
  const siteId = randomUUID(), owner = { id: randomUUID() };
  const at = new Date().toISOString();
  await db.run('INSERT INTO sites (id, code, name, module_preset, created_at) VALUES (?, ?, ?, ?, ?)',
    siteId, `SHADOW-SP-${siteId}`, 'Shadow savepoint', 'standard', at);
  await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
    VALUES (?, ?, 'Shadow owner', 'synthetic', 'scrypt', ?)`, owner.id, `${owner.id}@example.invalid`, at);
  await db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'owner')", siteId, owner.id);
  // Legacy owner without a matching assignment: every requireRole diverges and
  // tries to write a shadow event.
  await db.exec('ALTER TABLE authorization_shadow_events ADD CONSTRAINT reject_shadow_event CHECK (FALSE)');
  const errors = t.mock.method(console, 'error', () => {});

  await t.test('the same transaction keeps working after the shadow insert fails', async () => {
    let role, name;
    await db.transaction(async tx => {
      role = await requireRole(tx, siteId, owner, ['owner']);
      // Without the savepoint this statement fails with 25P02.
      await tx.run("UPDATE sites SET name = 'Committed after shadow failure' WHERE id = ?", siteId);
      name = (await tx.get('SELECT name FROM sites WHERE id = ?', siteId)).name;
    });
    assert.equal(role, 'owner');
    assert.equal(name, 'Committed after shadow failure');
    assert.equal((await db.get('SELECT name FROM sites WHERE id = ?', siteId)).name, 'Committed after shadow failure');
  });

  await t.test('an operational updateSite transaction commits despite the shadow failure', async () => {
    const updated = await updateSite(db, siteId, { time_zone: 'Europe/Rome' }, owner);
    assert.equal(updated.time_zone, 'Europe/Rome');
    assert.equal((await db.get('SELECT time_zone FROM sites WHERE id = ?', siteId)).time_zone, 'Europe/Rome');
  });

  await t.test('no shadow row is stored and the minute deduplication entry is released', async () => {
    assert.deepEqual(await db.all('SELECT * FROM authorization_shadow_events'), []);
    // One logged failure per attempt (one requireRole plus the two inside
    // updateSite) proves the deduplication key was removed after each failed
    // insert instead of suppressing the following attempt.
    assert.equal(errors.mock.callCount(), 3);
  });
});

test('transaction savepoints reject unsafe names and roll back only their own work', async t => {
  const database = await openTestDb();
  t.after(database.close);
  const { db } = database;
  const at = new Date().toISOString();
  await assert.rejects(
    db.transaction(tx => tx.savepoint('bad name', async () => {})),
    /Invalid savepoint name/,
  );
  await db.transaction(async tx => {
    await assert.rejects(tx.savepoint('isolated', async () => {
      await tx.run('INSERT INTO sites (id, code, name, module_preset, created_at) VALUES (?, ?, ?, ?, ?)',
        randomUUID(), 'SP-ROLLED-BACK', 'Rolled back', 'standard', at);
      throw new Error('synthetic savepoint failure');
    }), /synthetic savepoint failure/);
    assert.equal(await tx.get("SELECT id FROM sites WHERE code = 'SP-ROLLED-BACK'"), undefined);
    await tx.run('INSERT INTO sites (id, code, name, module_preset, created_at) VALUES (?, ?, ?, ?, ?)',
      randomUUID(), 'SP-COMMITTED', 'Committed', 'standard', at);
  });
  assert.ok(await db.get("SELECT id FROM sites WHERE code = 'SP-COMMITTED'"));
});
