// Half-open temporal boundary: valid_from <= at < valid_to applies uniformly to
// role assignments, permission overrides, the effective_site_members view, the
// last-owner guard and the 'verify' capability of the quality registers.
// Owner-approved correction (migration 108); no enforcement change.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { openSqliteTestDb } from './helpers/db.mjs';
import { migrate } from '../server/migrations/index.mjs';
import { translatePlaceholders } from '../server/storage/pg.mjs';
import { withSavepoint } from '../server/storage/savepoint.mjs';
import {
  assignRole,
  correctAssignment,
  effectivePermissions,
  effectiveSiteRoles,
  revokeRole,
  setOverride,
} from '../server/repository.mjs';
import { createNcr, recordNcrEvent } from '../server/quality.mjs';
import { createWir, recordWirEvent } from '../server/wir.mjs';

const T = '2026-06-30T00:00:00.000Z';
const BEFORE = '2026-06-29T23:59:59.999Z';
const AFTER = '2026-06-30T00:00:00.001Z';
const AT = '2026-01-01T00:00:00.000Z';
const WINDOW_START = '2026-01-01';

// In-process PostgreSQL (PGlite) so the pg dialect runs locally; a real
// PostgreSQL runs only in CI through DB_DRIVER=pg. The timestamptz parser
// matches server/storage/pg.mjs, which returns ISO strings rather than Dates.
async function pgliteDatabase(t) {
  const pg = new PGlite();
  t.after(() => pg.close());
  const parsers = { 1184: value => new Date(value).toISOString() };
  const adapt = connection => ({
    exec: sql => connection.exec(sql),
    all: async (sql, ...values) =>
      (await connection.query(translatePlaceholders(sql), values, { parsers })).rows,
    get: async (sql, ...values) =>
      (await connection.query(translatePlaceholders(sql), values, { parsers })).rows[0],
    run: async (sql, ...values) => ({
      rowCount: (await connection.query(translatePlaceholders(sql), values, { parsers })).affectedRows,
    }),
    isUniqueViolation: error => error.code === '23505',
  });
  const db = {
    ...adapt(pg),
    transaction: fn => pg.transaction(tx => fn({
      ...adapt(tx),
      savepoint: (name, run) => withSavepoint(sql => tx.exec(sql), name, run),
    })),
  };
  await migrate(db, { driver: 'pg' });
  return { db };
}

for (const driver of ['sqlite', 'pglite']) test(`temporal boundary ${driver}`, async t => {
  const database = driver === 'sqlite' ? await openSqliteTestDb() : await pgliteDatabase(t);
  t.after(database.close);
  const { db } = database;

  async function site(code) {
    const id = randomUUID();
    await db.run('INSERT INTO sites (id, code, name, created_at) VALUES (?, ?, ?, ?)',
      id, `${code}-${randomUUID().slice(0, 8)}`, code, AT);
    return id;
  }

  async function user(email) {
    const id = randomUUID();
    await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
      VALUES (?, ?, ?, 'synthetic', 'scrypt', ?)`, id, email, email, AT);
    return { id, email };
  }

  async function assignment(siteId, userId, role, validFrom = WINDOW_START, validTo = null) {
    const id = randomUUID();
    await db.run(`INSERT INTO site_role_assignments
      (id, site_id, user_id, role, valid_from, valid_to, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, id, siteId, userId, role, validFrom, validTo, AT, AT);
    return id;
  }

  async function ownerOf(siteId, email) {
    const owner = await user(email);
    await db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'owner')", siteId, owner.id);
    await assignment(siteId, owner.id, 'owner', '2020-01-01');
    return owner;
  }

  await t.test('T-1ms is allowed while T and T+1ms are denied for permissions and site roles', async () => {
    const siteId = await site('BOUNDARY');
    const owner = await ownerOf(siteId, 'boundary-owner@example.invalid');
    const subject = await user('boundary-subject@example.invalid');
    await assignRole(db, siteId, {
      user_id: subject.id, role: 'viewer', valid_from: WINDOW_START, valid_to: T,
    }, owner);

    assert.deepEqual(await effectivePermissions(db, siteId, subject.id, BEFORE), ['read']);
    assert.deepEqual(await effectiveSiteRoles(db, siteId, subject.id, BEFORE), ['viewer']);
    assert.deepEqual(await effectivePermissions(db, siteId, subject.id, T), []);
    assert.deepEqual(await effectiveSiteRoles(db, siteId, subject.id, T), []);
    assert.deepEqual(await effectivePermissions(db, siteId, subject.id, AFTER), []);
    assert.deepEqual(await effectiveSiteRoles(db, siteId, subject.id, AFTER), []);
  });

  await t.test('an open valid_to keeps the assignment effective without a boundary', async () => {
    const siteId = await site('OPEN-END');
    const owner = await ownerOf(siteId, 'open-owner@example.invalid');
    const subject = await user('open-subject@example.invalid');
    await assignRole(db, siteId, { user_id: subject.id, role: 'viewer', valid_from: WINDOW_START }, owner);

    for (const instant of [BEFORE, T, AFTER]) {
      assert.deepEqual(await effectivePermissions(db, siteId, subject.id, instant), ['read']);
      assert.deepEqual(await effectiveSiteRoles(db, siteId, subject.id, instant), ['viewer']);
    }
  });

  await t.test('revocation is immediate and never deletes the assignment', async () => {
    const siteId = await site('REVOKE');
    const owner = await ownerOf(siteId, 'revoke-owner@example.invalid');
    const subject = await user('revoke-subject@example.invalid');
    const created = await assignRole(db, siteId, { user_id: subject.id, role: 'viewer', valid_from: WINDOW_START }, owner);
    assert.deepEqual(await effectivePermissions(db, siteId, subject.id, T), ['read']);

    const revoked = await revokeRole(db, siteId, created.id, { reason: 'access ended' }, owner);
    assert.ok(revoked.revoked_at);
    // The window itself still admits T; only revoked_at removes the assignment.
    assert.equal(revoked.valid_to, null);
    assert.deepEqual(await effectivePermissions(db, siteId, subject.id, revoked.revoked_at), []);
    assert.deepEqual(await effectiveSiteRoles(db, siteId, subject.id, revoked.revoked_at), []);
    assert.ok(await db.get('SELECT id FROM site_role_assignments WHERE id = ?', created.id));
  });

  await t.test('supersession keeps history and moves the projection at the successor valid_from', async () => {
    const siteId = await site('SUPERSEDE');
    const owner = await ownerOf(siteId, 'supersede-owner@example.invalid');
    const subject = await user('supersede-subject@example.invalid');
    const predecessor = await assignRole(db, siteId, {
      user_id: subject.id, role: 'viewer', valid_from: WINDOW_START,
    }, owner);
    const successor = await correctAssignment(db, siteId, predecessor.id, {
      role: 'editor', valid_from: T, reason: 'synthetic correction',
    }, owner);
    assert.equal(successor.supersedes_id, predecessor.id);
    assert.ok(await db.get('SELECT id FROM site_role_assignments WHERE id = ?', predecessor.id),
      'the predecessor row is retained as history');

    // Existing rule, untouched by the boundary correction: a successor removes
    // the predecessor from the projection at every instant, including the ones
    // that precede the successor's own valid_from.
    assert.deepEqual(await effectiveSiteRoles(db, siteId, subject.id, BEFORE), []);
    // From the successor valid_from the corrected role is the effective one.
    assert.deepEqual(await effectiveSiteRoles(db, siteId, subject.id, T), ['editor']);
    assert.deepEqual(await effectivePermissions(db, siteId, subject.id, T), ['delete', 'read', 'write']);
    assert.deepEqual(await effectiveSiteRoles(db, siteId, subject.id, AFTER), ['editor']);
  });

  await t.test('an override shares the assignment boundary for deny and allow', async () => {
    const siteId = await site('OVERRIDE');
    const owner = await ownerOf(siteId, 'override-owner@example.invalid');
    const denied = await user('override-deny@example.invalid');
    const allowed = await user('override-allow@example.invalid');
    await assignRole(db, siteId, { user_id: denied.id, role: 'viewer', valid_from: WINDOW_START }, owner);

    await setOverride(db, siteId, {
      user_id: denied.id, permission: 'read', effect: 'deny', valid_from: WINDOW_START, valid_to: T,
    }, owner);
    assert.deepEqual(await effectivePermissions(db, siteId, denied.id, BEFORE), []);
    assert.deepEqual(await effectivePermissions(db, siteId, denied.id, T), ['read']);
    assert.deepEqual(await effectivePermissions(db, siteId, denied.id, AFTER), ['read']);

    await setOverride(db, siteId, {
      user_id: allowed.id, permission: 'write', effect: 'allow', valid_from: WINDOW_START, valid_to: T,
    }, owner);
    assert.deepEqual(await effectivePermissions(db, siteId, allowed.id, BEFORE), ['write']);
    assert.deepEqual(await effectivePermissions(db, siteId, allowed.id, T), []);
    assert.deepEqual(await effectivePermissions(db, siteId, allowed.id, AFTER), []);
  });

  await t.test('UTC and an equivalent offset instant produce the same decision', async () => {
    const siteId = await site('OFFSET');
    const owner = await ownerOf(siteId, 'offset-owner@example.invalid');
    const subject = await user('offset-subject@example.invalid');
    await assignRole(db, siteId, {
      user_id: subject.id, role: 'viewer', valid_from: WINDOW_START, valid_to: T,
    }, owner);

    // effectivePermissions normalizes every accepted ISO instant to UTC, so an
    // offset input decides exactly like the UTC instant it denotes.
    for (const instant of [T, '2026-06-30T02:00:00.000+02:00', '2026-06-29T19:00:00.000-05:00']) {
      assert.deepEqual(await effectivePermissions(db, siteId, subject.id, instant), []);
    }
    for (const instant of [BEFORE, '2026-06-30T01:59:59.999+02:00', '2026-06-29T18:59:59.999-05:00']) {
      assert.deepEqual(await effectivePermissions(db, siteId, subject.id, instant), ['read']);
    }
    // effectiveSiteRoles is a projection whose asOf the server always supplies
    // as new Date().toISOString(); normalizing the offset form by the caller
    // yields the same decision on both dialects.
    for (const instant of [T, '2026-06-30T02:00:00.000+02:00', '2026-06-29T19:00:00.000-05:00']) {
      assert.deepEqual(await effectiveSiteRoles(db, siteId, subject.id, new Date(instant).toISOString()), []);
    }
    for (const instant of [BEFORE, '2026-06-30T01:59:59.999+02:00', '2026-06-29T18:59:59.999-05:00']) {
      assert.deepEqual(await effectiveSiteRoles(db, siteId, subject.id, new Date(instant).toISOString()), ['viewer']);
    }
  });

  await t.test('the effective_site_members view applies the same half-open window', async () => {
    const siteId = await site('VIEW');
    const open = await user('view-open@example.invalid');
    const expired = await user('view-expired@example.invalid');
    const future = await user('view-future@example.invalid');
    await assignment(siteId, open.id, 'viewer');
    await assignment(siteId, expired.id, 'viewer', '2020-01-01', AT);
    await assignment(siteId, future.id, 'viewer', '2999-01-01');

    const visible = async userId => Boolean(await db.get(
      'SELECT assignment_id FROM effective_site_members WHERE site_id = ? AND user_id = ?', siteId, userId));
    assert.equal(await visible(open.id), true);
    assert.equal(await visible(expired.id), false);
    assert.equal(await visible(future.id), false);

    if (driver === 'sqlite') {
      // SQLite evaluates 'now' per statement, so the exact equality instant
      // cannot be reproduced; the predicate itself is pinned instead.
      const view = await db.get("SELECT sql FROM main.sqlite_schema WHERE name = 'effective_site_members'");
      assert.match(view.sql, /a\.valid_to > strftime/);
      assert.ok(!/a\.valid_to >=/.test(view.sql), 'the view must not keep the inclusive predicate');
      return;
    }
    // PostgreSQL fixes CURRENT_TIMESTAMP at transaction start, so the exact
    // boundary instant is reproducible: valid_to equal to now is already out,
    // valid_from equal to now is still in.
    await db.transaction(async tx => {
      const endsNow = randomUUID(), startsNow = randomUUID();
      await tx.run(`INSERT INTO site_role_assignments
        (id, site_id, user_id, role, valid_from, valid_to, created_at, updated_at)
        VALUES (?, ?, ?, 'viewer', '2020-01-01', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      endsNow, siteId, open.id);
      await tx.run(`INSERT INTO site_role_assignments
        (id, site_id, user_id, role, valid_from, valid_to, created_at, updated_at)
        VALUES (?, ?, ?, 'viewer', CURRENT_TIMESTAMP, NULL, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      startsNow, siteId, future.id);
      assert.equal(await tx.get('SELECT assignment_id FROM effective_site_members WHERE assignment_id = ?', endsNow),
        undefined, 'valid_to equal to now is already outside the window');
      assert.ok(await tx.get('SELECT assignment_id FROM effective_site_members WHERE assignment_id = ?', startsNow),
        'valid_from equal to now is inside the window');
    });
  });

  await t.test('the last-owner guard cannot be bypassed at T or after revocation', async s => {
    s.mock.timers.enable({ apis: ['Date'], now: Date.parse(T) });
    s.after(() => s.mock.timers.reset());

    const siteId = await site('LAST-OWNER');
    const actor = await ownerOf(siteId, 'last-actor@example.invalid');
    const ending = await user('last-ending@example.invalid');
    const covering = await user('last-covering@example.invalid');
    const later = await user('last-later@example.invalid');
    for (const peer of [ending, covering, later]) {
      await db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'owner')", siteId, peer.id);
    }
    const actorAssignment = await db.get(
      'SELECT id FROM site_role_assignments WHERE site_id = ? AND user_id = ?', siteId, actor.id);
    // An owner whose window ends exactly at T does not cover the site at T.
    await assignment(siteId, ending.id, 'owner', '2020-01-01', T);
    await assert.rejects(
      revokeRole(db, siteId, actorAssignment.id, { reason: 'synthetic' }, actor),
      error => error.status === 409 && error.code === 'LAST_OWNER_REQUIRED',
      'an owner expiring at T is not an effective owner at T');

    // A second open-ended owner satisfies the guard.
    const coveringAssignment = await assignment(siteId, covering.id, 'owner', '2020-01-01');
    await revokeRole(db, siteId, actorAssignment.id, { reason: 'synthetic handover' }, actor);

    // The revoked actor no longer covers: a further open-ended owner is needed
    // before the current open-ended owner can hand over in turn.
    const laterAssignment = await assignment(siteId, later.id, 'owner', '2020-01-01');
    await revokeRole(db, siteId, coveringAssignment, { reason: 'synthetic handover' }, covering);
    assert.ok(await db.get('SELECT id FROM site_role_assignments WHERE id = ?', coveringAssignment),
      'revocation keeps the row as history');

    // After that revocation the expired-at-T owner and the revoked owners never
    // count as cover, so the last effective owner cannot be revoked.
    await assert.rejects(
      revokeRole(db, siteId, laterAssignment, { reason: 'synthetic' }, later),
      error => error.status === 409 && error.code === 'LAST_OWNER_REQUIRED',
      'owners that end at T or are revoked never count as cover');
  });
});

// The 'verify' decision of the quality registers reads effectivePermissions with
// the wall clock, so a mocked Date is the only way to stand at T exactly.
test('verify parity between WIR inspection and NCR resolution verification at the boundary', async t => {
  const database = await openSqliteTestDb();
  t.after(database.close);
  const { db } = database;
  t.after(() => t.mock.timers.reset());

  const siteId = randomUUID();
  const owner = { id: randomUUID(), email: 'parity-owner@example.invalid' };
  const manager = { id: randomUUID(), email: 'parity-manager@example.invalid' };
  await db.run('INSERT INTO sites (id, code, name, created_at) VALUES (?, ?, ?, ?)',
    siteId, 'VERIFY-PARITY', 'Verify parity', AT);
  for (const account of [owner, manager]) {
    await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
      VALUES (?, ?, ?, 'synthetic', 'scrypt', ?)`, account.id, account.email, account.email, AT);
  }
  await db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'owner')", siteId, owner.id);
  await db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'viewer')", siteId, manager.id);
  // The manager holds no legacy capability: 'verify' comes only from the dated
  // site_manager assignment that ends at T.
  await db.run(`INSERT INTO site_role_assignments
    (id, site_id, user_id, role, valid_from, valid_to, created_at, updated_at)
    VALUES (?, ?, ?, 'site_manager', ?, ?, ?, ?)`,
  randomUUID(), siteId, manager.id, WINDOW_START, T, AT, AT);
  // The quality module is strict, so the manager needs an explicit grant.
  await db.run(`INSERT INTO member_module_access
    (id, site_id, user_id, module, allowed, created_at, updated_at)
    VALUES (?, ?, ?, 'quality', TRUE, ?, ?)`, randomUUID(), siteId, manager.id, AT, AT);
  const placeId = randomUUID();
  await db.run(`INSERT INTO places (id, site_id, kind, name, created_at, updated_at, created_by)
    VALUES (?, ?, 'zone', 'Synthetic zone', ?, ?, ?)`, placeId, siteId, AT, AT, owner.id);

  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(BEFORE) });
  const ncr = await createNcr(db, {
    site_id: siteId, title: 'Synthetic nonconformance', description: 'Synthetic description',
    severity: 'low', responsible_company_name: 'Synthetic company',
  }, owner);
  await db.run("UPDATE quality_ncrs SET status = 'response_accepted' WHERE id = ?", ncr.id);

  async function ncrVerdict() {
    try {
      await recordNcrEvent(db, ncr.id, {
        event: 'resolution_verified', version: 1,
        resolution_evidence_note: 'Synthetic evidence note',
      }, manager);
      return 'allowed';
    } catch (error) {
      if (error.status === 403) return 'denied';
      // Authorization passed; the register then asks for its evidence attachment.
      if (error.code === 'QUALITY_NCR_EVIDENCE_REQUIRED') return 'allowed';
      throw error;
    }
  }

  async function wirVerdict() {
    const wir = await createWir(db, {
      site_id: siteId, title: 'Synthetic work inspection', description: 'Synthetic description',
      place_id: placeId,
    }, owner);
    try {
      await recordWirEvent(db, wir.id, {
        event: 'inspected', version: wir.version, outcome: 'passed', note: 'Synthetic inspection note',
      }, manager);
      return 'allowed';
    } catch (error) {
      if (error.status === 403) return 'denied';
      throw error;
    }
  }

  for (const [instant, expected] of [[BEFORE, 'allowed'], [T, 'denied'], [AFTER, 'denied']]) {
    t.mock.timers.setTime(Date.parse(instant));
    const ncrDecision = await ncrVerdict();
    const wirDecision = await wirVerdict();
    assert.equal(ncrDecision, wirDecision, `NCR and WIR agree at ${instant}`);
    assert.equal(ncrDecision, expected, `verify is ${expected} at ${instant}`);
  }
});
