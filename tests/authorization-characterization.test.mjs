// Characterization of the current authorization surface (D1-D8).
// These tests pin observable behavior of the existing code so that a future
// authorization ADR can show exactly what changes. They are not specifications:
// every subtest documents behavior that is expected to be revisited, and none of
// them asserts that the public API supports the raw rows used below.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { openTestDb } from './helpers/db.mjs';
import {
  assignRole,
  compareModuleShadowDecision,
  effectivePermissions,
  effectiveSiteRoles,
  requireRole,
  setOverride,
  WRITE_ROLES,
} from '../server/repository.mjs';
import { moduleAllowed } from '../server/module-access.mjs';

const AT = '2026-01-01T00:00:00.000Z';

// Direct assignment insert: used only to materialize data-model states that
// assignRole deliberately refuses (specialist roles) or that need exact dates.
async function seedAssignment(db, siteId, userId, role, validFrom, validTo = null) {
  const id = randomUUID(), at = new Date().toISOString();
  await db.run(`INSERT INTO site_role_assignments
    (id, site_id, user_id, role, valid_from, valid_to, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, id, siteId, userId, role, validFrom, validTo, at, at);
  return id;
}

test('authorization characterization (D1-D8)', async t => {
  const database = await openTestDb();
  t.after(database.close);
  const { db } = database;

  async function site(code) {
    const id = randomUUID();
    await db.run('INSERT INTO sites (id, code, name, module_preset, created_at) VALUES (?, ?, ?, ?, ?)',
      id, code, code, 'standard', AT);
    return id;
  }

  async function user(email) {
    const id = randomUUID();
    await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
      VALUES (?, ?, ?, 'synthetic', 'scrypt', ?)`, id, email, email, AT);
    return { id, email };
  }

  // An owner with both the legacy membership role and the matching assignment:
  // roleMutationContext requires the legacy membership to accept mutations.
  async function ownerOf(siteId, email) {
    const owner = await user(email);
    await db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'owner')", siteId, owner.id);
    await seedAssignment(db, siteId, owner.id, 'owner', '2020-01-01');
    return owner;
  }

  async function memberOf(siteId, target, role) {
    await db.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)', siteId, target.id, role);
  }

  await t.test('CHARACTERIZATION D1 — assignRole refuses specialist roles with ROLE_NOT_ENABLED', async () => {
    // Current behavior; expected to change after the authorization ADR.
    const siteId = await site('CHAR-D1');
    const owner = await ownerOf(siteId, 'd1-owner@example.invalid');
    const target = await user('d1-subject@example.invalid');

    // site_manager and quality are valid role keys that are not enabled legacy roles;
    // pm is present in role_templates but equally not enabled for assignment.
    for (const role of ['site_manager', 'quality', 'pm']) {
      await assert.rejects(
        assignRole(db, siteId, { user_id: target.id, role, valid_from: AT }, owner),
        error => error.status === 409 && error.code === 'ROLE_NOT_ENABLED',
        `${role} must be rejected with 409 ROLE_NOT_ENABLED`,
      );
    }

    assert.equal(await db.get(
      'SELECT id FROM site_role_assignments WHERE site_id = ? AND user_id = ?', siteId, target.id,
    ), undefined);
  });

  await t.test('CHARACTERIZATION D2 — a deny override on the tasks module does not affect module access', async () => {
    // Current behavior; expected to change after the authorization ADR.
    const siteId = await site('CHAR-D2');
    const owner = await ownerOf(siteId, 'd2-owner@example.invalid');
    const target = await user('d2-subject@example.invalid');
    await memberOf(siteId, target, 'viewer');
    await assignRole(db, siteId, { user_id: target.id, role: 'viewer', valid_from: AT }, owner);

    const permissionsBefore = await effectivePermissions(db, siteId, target.id);
    assert.ok(await moduleAllowed(db, siteId, target, 'tasks'));

    // permission is a free-text column here: 'tasks' is a module name, not a
    // permission key produced by role_templates, so the override cannot subtract
    // anything from effectivePermissions and moduleAllowed ignores it entirely.
    await setOverride(db, siteId, {
      user_id: target.id, permission: 'tasks', effect: 'deny', valid_from: AT,
    }, owner);

    assert.deepEqual(await effectivePermissions(db, siteId, target.id), permissionsBefore);
    assert.ok(await moduleAllowed(db, siteId, target, 'tasks'),
      'moduleAllowed keeps reading the legacy membership row, not the override');
  });

  await t.test('CHARACTERIZATION D3 — valid_to is exclusive for permissions and site roles', async () => {
    // Resolved: the owner-approved half-open rule is valid_from <= at < valid_to,
    // enforced by effectivePermissions and by the effective_site_members view
    // (migration 108). Historical trace, kept as documentation and not as a live
    // assertion: this characterization originally recorded a divergence in which
    // effectivePermissions compared with `>=` and effectiveSiteRoles with `>`, so
    // the same instant admitted a permission and denied the matching site role.
    const siteId = await site('CHAR-D3');
    const owner = await ownerOf(siteId, 'd3-owner@example.invalid');
    const target = await user('d3-subject@example.invalid');
    const boundary = '2026-06-30T00:00:00.000Z';

    await assignRole(db, siteId, {
      user_id: target.id, role: 'viewer', valid_from: '2026-01-01', valid_to: boundary,
    }, owner);

    // Both projections now agree: the exact end instant is empty.
    assert.deepEqual(await effectivePermissions(db, siteId, target.id, boundary), []);
    assert.deepEqual(await effectiveSiteRoles(db, siteId, target.id, boundary), []);

    // The last effective millisecond stays admitted by both projections.
    assert.deepEqual(await effectiveSiteRoles(db, siteId, target.id, '2026-06-29T23:59:59.999Z'), ['viewer']);
    assert.deepEqual(await effectivePermissions(db, siteId, target.id, '2026-06-29T23:59:59.999Z'), ['read']);
    assert.deepEqual(await effectivePermissions(db, siteId, target.id, '2026-06-30T00:00:00.001Z'), []);
  });

  await t.test('CHARACTERIZATION D4 — shadow comparison ignores overrides and always records the read action', async () => {
    // Current behavior; expected to change after the authorization ADR.
    const siteId = await site('CHAR-D4');
    const owner = await ownerOf(siteId, 'd4-owner@example.invalid');
    const covered = await user('d4-covered@example.invalid');
    await memberOf(siteId, covered, 'editor');
    await assignRole(db, siteId, { user_id: covered.id, role: 'editor', valid_from: AT }, owner);
    await setOverride(db, siteId, {
      user_id: covered.id, permission: 'tasks', effect: 'deny', valid_from: AT,
    }, owner);

    // Legacy membership allows tasks, the site role projection allows tasks too:
    // the deny override is never consulted by compareModuleShadowDecision.
    assert.ok(await moduleAllowed(db, siteId, covered, 'tasks'));
    assert.equal((await db.all(
      'SELECT id FROM authorization_shadow_events WHERE site_id = ?', siteId,
    )).length, 0, 'the override deny produces no shadow evidence at all');

    // A legacy member with no assignment does diverge; the recorded action is the
    // hardcoded 'read' and the evidence carries only role counts, never the
    // override or the 'verify' capability.
    const legacyOnly = await user('d4-legacy-only@example.invalid');
    await memberOf(siteId, legacyOnly, 'editor');
    assert.ok(await moduleAllowed(db, siteId, legacyOnly, 'tasks'));
    const events = await db.all(
      'SELECT module, action, legacy_allowed, shadow_allowed, reason_code FROM authorization_shadow_events WHERE site_id = ?',
      siteId,
    );
    assert.equal(events.length, 1);
    assert.equal(events[0].module, 'tasks');
    assert.equal(events[0].action, 'read');
    assert.equal(events[0].reason_code, 'LEGACY_ALLOWED_SHADOW_DENIED');
    assert.equal(
      await db.get("SELECT count(*) AS n FROM authorization_shadow_events WHERE site_id = ? AND action = 'verify'", siteId)
        .then(row => Number(row.n)),
      0,
    );
  });

  await t.test('CHARACTERIZATION D5 — assignments union their capabilities while requireRole reads one legacy role', async () => {
    // Current behavior; expected to change after the authorization ADR.
    const siteId = await site('CHAR-D5');
    await ownerOf(siteId, 'd5-owner@example.invalid');
    const target = await user('d5-subject@example.invalid');

    // Legacy membership and site role projection disagree on purpose.
    await memberOf(siteId, target, 'viewer');
    await seedAssignment(db, siteId, target.id, 'worker', '2020-01-01');
    await seedAssignment(db, siteId, target.id, 'quality', '2020-01-01');

    assert.deepEqual(await effectivePermissions(db, siteId, target.id),
      ['read', 'verify', 'workforce_names', 'write']);
    assert.deepEqual(await effectiveSiteRoles(db, siteId, target.id).then(roles => roles.sort()),
      ['quality', 'worker']);

    // requireRole still authorizes from the single legacy membership row.
    await assert.rejects(
      requireRole(db, siteId, target, WRITE_ROLES),
      error => error.status === 403 && error.code === 'FORBIDDEN',
    );
    // The legacy role is permissive enough for the generic ROLES list.
    const viewer = await user('d5-viewer@example.invalid');
    await memberOf(siteId, viewer, 'viewer');
    assert.equal(await requireRole(db, siteId, viewer), 'viewer');
  });

  await t.test('CHARACTERIZATION D6 — role_templates.perimeter is not consulted by effectivePermissions', async () => {
    // Current behavior; expected to change after the authorization ADR.
    const siteId = await site('CHAR-D6');
    const owner = await ownerOf(siteId, 'd6-owner@example.invalid');
    const target = await user('d6-subject@example.invalid');
    await assignRole(db, siteId, { user_id: target.id, role: 'viewer', valid_from: AT }, owner);

    assert.deepEqual(await effectivePermissions(db, siteId, target.id), ['read']);

    // The column is part of the template primary key but never filtered on: the
    // join is on role_key and allowed only, so a perimeter change is inert.
    await db.run("UPDATE role_templates SET perimeter = 'organization' WHERE role_key = 'viewer'");
    assert.deepEqual(await effectivePermissions(db, siteId, target.id), ['read']);
    assert.equal(
      await db.get("SELECT perimeter FROM role_templates WHERE role_key = 'viewer' AND module = '*' AND action = 'read'")
        .then(row => row.perimeter),
      'organization',
    );
    await db.run("UPDATE role_templates SET perimeter = 'site' WHERE role_key = 'viewer'");
  });

  await t.test('CHARACTERIZATION D7 — setOverride accepts an unknown permission string', async () => {
    // Current behavior; expected to change after the authorization ADR.
    const siteId = await site('CHAR-D7');
    const owner = await ownerOf(siteId, 'd7-owner@example.invalid');
    const target = await user('d7-subject@example.invalid');

    // No validation against role_templates or a permission catalogue: the text is
    // stored verbatim and then surfaces in the effective permission set.
    const stored = await setOverride(db, siteId, {
      user_id: target.id, permission: 'not_a_permission', effect: 'allow', valid_from: AT,
    }, owner);
    assert.equal(stored.permission, 'not_a_permission');
    assert.deepEqual(await effectivePermissions(db, siteId, target.id), ['not_a_permission']);
  });

  await t.test('CHARACTERIZATION D8 — legacy viewer plus editor assignment diverges as read, not write', async () => {
    // Current behavior; expected to change after the authorization ADR.
    const siteId = await site('CHAR-D8');
    const owner = await ownerOf(siteId, 'd8-owner@example.invalid');
    const target = await user('d8-subject@example.invalid');
    await memberOf(siteId, target, 'viewer');
    const assignmentId = await assignRole(db, siteId, { user_id: target.id, role: 'editor', valid_from: AT }, owner);
    assert.ok(assignmentId.id);

    // The shadow callback supplied by moduleAllowed mirrors the module grant, so
    // the legacy viewer and the editor assignment agree on 'tasks' and no event is
    // written; the capability gap (read vs write) is invisible to that comparison.
    const before = (await db.all('SELECT id FROM authorization_shadow_events WHERE site_id = ?', siteId)).length;

    // Driving the comparison explicitly, with the editor role granting the shadow
    // side, records the divergence under the hardcoded 'read' action.
    await compareModuleShadowDecision(db, siteId, target, 'tasks', 'viewer', false,
      shadowRoles => shadowRoles.includes('editor'));

    const after = await db.all(
      'SELECT module, action, legacy_allowed, shadow_allowed, reason_code FROM authorization_shadow_events WHERE site_id = ?',
      siteId,
    );
    // The fixture is fully migrated, so authorization_shadow_events is writable
    // here: a missing event is a regression, not an unsupported environment.
    assert.equal(after.length, before + 1);
    const event = after.find(row => row.module === 'tasks');
    assert.equal(event.action, 'read');
    assert.equal(event.reason_code, 'LEGACY_DENIED_SHADOW_ALLOWED');
    assert.equal(
      await db.get("SELECT count(*) AS n FROM authorization_shadow_events WHERE site_id = ? AND action = 'write'", siteId)
        .then(row => Number(row.n)),
      0,
      'the editor capability is never recorded as a write action',
    );

    // The legacy decision still governs module access for this user.
    assert.ok(await moduleAllowed(db, siteId, target, 'tasks'));
  });
});
