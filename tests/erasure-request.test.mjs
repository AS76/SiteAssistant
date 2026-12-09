import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createUser } from '../server/create-user.mjs';
import { createSite } from '../server/repository.mjs';
import { applyErasure, parseErasureArgs, planErasure } from '../scripts/erasure-request.mjs';
import { openTestDb } from './helpers/db.mjs';

const password = 'Synthetic-password-123';
const email = 'erasure-target@example.invalid';

async function withUser(t) {
  const opened = await openTestDb();
  t.after(opened.close);
  const user = await createUser(opened.db, { email, name: 'Synthetic target', password });
  return { db: opened.db, user };
}

async function addSession(db, userId) {
  const now = new Date();
  await db.run(`INSERT INTO sessions (id, user_id, token_hash, created_at, expires_at)
    VALUES (?, ?, ?, ?, ?)`, randomUUID(), userId, `hash-${randomUUID()}`, now.toISOString(),
  new Date(now.getTime() + 86_400_000).toISOString());
}

async function addWork(db, userId) {
  const site = await createSite(db, { code: 'TEST-ERASURE', name: 'Synthetic erasure site' });
  await db.run(`INSERT INTO planning_import_runs (id, site_id, family, created_by, created_at)
    VALUES (?, ?, 'synthetic', ?, ?)`, randomUUID(), site.id, userId, new Date().toISOString());
  return site;
}

test('dry run reports the plan without writing', async t => {
  const { db, user } = await withUser(t);
  await addSession(db, user.id);
  const plan = await planErasure(db, email);
  t.assert.strictEqual(plan.dryRun, true);
  t.assert.strictEqual(plan.applied, false);
  t.assert.strictEqual(plan.userId, user.id);
  t.assert.deepStrictEqual(plan.account, [{ table: 'users', rows: 1 }, { table: 'sessions', rows: 1 }]);
  t.assert.ok(plan.retained.authEventsWindowDays > 0);
  t.assert.match(plan.retained.note, /append-only/);
  t.assert.ok(!JSON.stringify(plan).includes(email));
  t.assert.strictEqual((await db.get('SELECT COUNT(*) AS n FROM users')).n, 1);
  t.assert.strictEqual((await db.get('SELECT COUNT(*) AS n FROM sessions')).n, 1);
  t.assert.strictEqual((await db.get('SELECT COUNT(*) AS n FROM auth_events')).n, 0);
});

test('apply removes an account without work and leaves the erasure audit event', async t => {
  const { db, user } = await withUser(t);
  await addSession(db, user.id);
  const result = await applyErasure(db, email);
  t.assert.strictEqual(result.applied, true);
  t.assert.strictEqual(result.deleted.users, 1);
  t.assert.strictEqual((await db.get('SELECT COUNT(*) AS n FROM users')).n, 0);
  t.assert.strictEqual((await db.get('SELECT COUNT(*) AS n FROM sessions')).n, 0);
  const events = await db.all("SELECT user_id, event, outcome, detail_json FROM auth_events WHERE event = 'account.erased'");
  t.assert.strictEqual(events.length, 1);
  t.assert.strictEqual(events[0].user_id, user.id);
  t.assert.strictEqual(events[0].outcome, 'success');
  const detail = JSON.parse(events[0].detail_json);
  t.assert.strictEqual(detail.source, 'cli');
  t.assert.strictEqual(detail.deleted.sessions, 1);
  t.assert.ok(!events[0].detail_json.includes(email));
});

test('apply refuses work rows without the explicit force option', async t => {
  const { db, user } = await withUser(t);
  await addWork(db, user.id);
  const plan = await planErasure(db, email);
  t.assert.strictEqual(plan.requiresForceWithWork, true);
  t.assert.deepStrictEqual(plan.work, [{ table: 'planning_import_runs', deleted: 1, anonymized: 0 }]);
  await assert.rejects(() => applyErasure(db, email), error => {
    t.assert.strictEqual(error.code, 'ERASURE_WORK_REQUIRES_FORCE');
    t.assert.ok(!error.message.includes(email));
    return true;
  });
  t.assert.strictEqual((await db.get('SELECT COUNT(*) AS n FROM users')).n, 1);
  t.assert.strictEqual((await db.get('SELECT COUNT(*) AS n FROM planning_import_runs')).n, 1);
  t.assert.strictEqual((await db.get('SELECT COUNT(*) AS n FROM auth_events')).n, 0);
});

test('an integrity blocker is named with its constraint and row count', async t => {
  const { db, user } = await withUser(t);
  const other = await createUser(db, { email: 'erasure-other@example.invalid', name: 'Other', password });
  const site = await addWork(db, user.id);
  const now = new Date().toISOString();
  await db.run(`INSERT INTO places (id, site_id, kind, name, created_at, updated_at, created_by)
    VALUES (?, ?, 'zone', 'Synthetic place', ?, ?, ?)`, randomUUID(), site.id, now, now, user.id);
  const place = await db.get('SELECT id FROM places');
  await db.run(`INSERT INTO assets (id, site_id, tag, name, category, status, created_at, updated_at, revision)
    VALUES (?, ?, 'T-1', 'Synthetic asset', 'tool', 'planned', ?, ?, 1)`, randomUUID(), site.id, now, now);
  const asset = await db.get('SELECT id FROM assets');
  await db.run(`INSERT INTO asset_positions (asset_id, place_id, site_id, valid_from, created_by, recorded_path)
    VALUES (?, ?, ?, ?, ?, 'root')`, asset.id, place.id, site.id, now, other.id);
  const plan = await planErasure(db, email);
  t.assert.strictEqual(plan.blockers.length, 1);
  t.assert.match(plan.blockers[0].constraint, /asset_positions/);
  t.assert.strictEqual(plan.blockers[0].rows, 1);
  await assert.rejects(() => applyErasure(db, email, { forceWithWork: true }), error => {
    t.assert.strictEqual(error.code, 'ERASURE_BLOCKED');
    return true;
  });
  t.assert.strictEqual((await db.get('SELECT COUNT(*) AS n FROM users')).n, 2);
});

test('an unknown subject is reported without echoing the supplied address', async t => {
  const { db } = await withUser(t);
  await assert.rejects(() => planErasure(db, 'missing-person@example.invalid'), error => {
    t.assert.strictEqual(error.code, 'ERASURE_USER_NOT_FOUND');
    t.assert.ok(!error.message.includes('missing-person'));
    return true;
  });
});

test('the command requires --apply and rejects force without it', () => {
  assert.deepStrictEqual(parseErasureArgs([email]), { target: email, json: false, apply: false, forceWithWork: false, dryRun: false });
  assert.throws(() => parseErasureArgs([email, '--force-with-work']), { code: 'INVALID_COMMAND' });
  assert.throws(() => parseErasureArgs([email, '--apply', '--dry-run']), { code: 'INVALID_COMMAND' });
});
