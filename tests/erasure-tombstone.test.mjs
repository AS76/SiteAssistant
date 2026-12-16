import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createUser } from '../server/create-user.mjs';
import { createSite } from '../server/repository.mjs';
import { createLoginLimiter, login, tokenHash } from '../server/auth.mjs';
import {
  applyErasure, applyTombstone, parseErasureArgs, planErasure, planTombstone, pseudonymisedEmail,
} from '../scripts/erasure-request.mjs';
import { openTestDb, isPg } from './helpers/db.mjs';

const password = 'Synthetic-password-123';
const email = 'tombstone-target@example.invalid';
const count = async (db, sql, ...params) => Number((await db.get(sql, ...params)).n);
const nowIso = () => new Date().toISOString();

async function withUser(t, overrides = {}) {
  const opened = await openTestDb();
  t.after(opened.close);
  const user = await createUser(opened.db, { email, name: 'Synthetic target', password, ...overrides });
  return { db: opened.db, user };
}

async function withOther(db, address = 'tombstone-other@example.invalid') {
  return createUser(db, { email: address, name: 'Synthetic other', password });
}

const addSession = (db, userId) => db.run(`INSERT INTO sessions (id, user_id, token_hash, created_at, expires_at)
  VALUES (?, ?, ?, ?, ?)`, randomUUID(), userId, `hash-${randomUUID()}`, nowIso(),
new Date(Date.now() + 86_400_000).toISOString());

const addCredential = (db, userId) => db.run(`INSERT INTO webauthn_credentials
  (id, user_id, credential_id, public_key, sign_count, transports, name, backup_eligible, backup_state, user_verified, created_at)
  VALUES (?, ?, ?, ?, 0, '[]', 'Synthetic passkey', TRUE, FALSE, TRUE, ?)`,
randomUUID(), userId, `cred-${randomUUID()}`, Buffer.from([1, 2]), nowIso());

const addChallenge = (db, userId) => db.run(`INSERT INTO webauthn_challenges (id, user_id, kind, challenge_hash, expires_at, created_at)
  VALUES (?, ?, 'authentication', ?, ?, ?)`, randomUUID(), userId, `hash-${randomUUID()}`,
new Date(Date.now() + 300_000).toISOString(), nowIso());

const addPasswordReset = (db, userId) => db.run('INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES (?, ?, ?)',
  userId, tokenHash(`reset-${randomUUID()}`), new Date(Date.now() + 600_000).toISOString());

const addPermission = (db, userId) => db.run('INSERT INTO user_permissions (user_id, permission, granted_at) VALUES (?, ?, ?)',
  userId, 'invitations.manage', nowIso());

async function addSiteMember(db, siteId, userId, role) {
  await db.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)', siteId, userId, role);
}

async function addModuleAccess(db, siteId, userId) {
  await db.run(`INSERT INTO member_module_access (id, site_id, user_id, module, allowed, created_at, updated_at)
    VALUES (?, ?, ?, 'logistics', TRUE, ?, ?)`, randomUUID(), siteId, userId, nowIso(), nowIso());
}

async function addViewSetting(db, siteId, userId) {
  await db.run(`INSERT INTO view_settings (id, site_id, module, name, owner_id, shared, payload, created_at, updated_at)
    VALUES (?, ?, 'tasks', 'Synthetic view', ?, FALSE, '{}', ?, ?)`, randomUUID(), siteId, userId, nowIso(), nowIso());
}

async function addDashboardLayout(db, siteId, userId) {
  await db.run(`INSERT INTO dashboard_layouts (id, site_id, owner_id, widgets_json, created_at, updated_at)
    VALUES (?, ?, ?, '{}', ?, ?)`, randomUUID(), siteId, userId, nowIso(), nowIso());
}

async function addRoleAssignment(db, siteId, userId, actorId, supersedesId = null) {
  await db.run(`INSERT INTO site_role_assignments (id, site_id, user_id, role, valid_from, supersedes_id,
    created_at, created_by, updated_at, updated_by)
    VALUES (?, ?, ?, 'editor', ?, ?, ?, ?, ?, ?)`, randomUUID(), siteId, userId, nowIso(), supersedesId,
  nowIso(), actorId, nowIso(), actorId);
}

async function addPermissionOverride(db, siteId, userId, actorId) {
  await db.run(`INSERT INTO site_permission_overrides (id, site_id, user_id, permission, effect, valid_from,
    created_at, created_by, updated_at, updated_by)
    VALUES (?, ?, ?, 'workforce_names', 'allow', ?, ?, ?, ?, ?)`, randomUUID(), siteId, userId, nowIso(),
  nowIso(), actorId, nowIso(), actorId);
}

async function addRegistryLink(db, siteId, userId, actorId, personId = null) {
  const person = personId ?? randomUUID();
  if (!personId) {
    await db.run(`INSERT INTO registry_people (id, site_id, name, search_name, created_at, created_by)
      VALUES (?, ?, 'Synthetic person', 'synthetic person', ?, ?)`, person, siteId, nowIso(), actorId);
  }
  const id = randomUUID();
  await db.run(`INSERT INTO registry_account_links (id, site_id, person_id, account_id, valid_from, created_at, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?)`, id, siteId, person, userId, nowIso(), nowIso(), actorId);
  return { id, personId: person };
}

const addInvitationBy = (db, userId, address) => db.run(`INSERT INTO invitations (id, email, token_hash, created_by, created_at, expires_at)
  VALUES (?, ?, ?, ?, ?, ?)`, randomUUID(), address, `hash-${randomUUID()}`, userId, nowIso(),
new Date(Date.now() + 86_400_000).toISOString());

const addSignupRequest = (db, address) => db.run(`INSERT INTO signup_requests (id, email, decision_token_hash, status, requested_at)
  VALUES (?, ?, ?, 'pending', ?)`, randomUUID(), address, `hash-${randomUUID()}`, nowIso());

async function addWork(db, userId) {
  const site = await createSite(db, { code: 'TM-WORK', name: 'Synthetic tombstone work site' });
  await db.run(`INSERT INTO planning_import_runs (id, site_id, family, created_by, created_at)
    VALUES (?, ?, 'synthetic', ?, ?)`, randomUUID(), site.id, userId, nowIso());
  await db.run(`INSERT INTO tasks (id, site_id, title, executor, verifier, status, created_at, executor_id)
    VALUES (?, ?, 'Synthetic task', 'Synthetic executor', 'Synthetic verifier', 'todo', ?, ?)`,
  randomUUID(), site.id, nowIso(), userId);
  await db.run(`INSERT INTO audit_events (id, site_id, entity_type, entity_id, action, at, actor, changes)
    VALUES (?, ?, 'task', ?, 'update', ?, ?, '{}')`, randomUUID(), site.id, randomUUID(), nowIso(), userId);
  const attachmentId = randomUUID();
  await db.run(`INSERT INTO attachments (id, site_id, entity_type, entity_id, filename, mime, size,
    content_sha256, storage_locator, manifest_version, uploaded_by, created_at)
    VALUES (?, ?, 'task', ?, 'synthetic.txt', 'text/plain', 1, ?, ?, 'v1', ?, ?)`,
  attachmentId, site.id, randomUUID(), 'a'.repeat(64), `synthetic/${attachmentId}.txt`, userId, nowIso());
  return site;
}

const addAuthEvent = (db, userId) => db.run(`INSERT INTO auth_events (id, user_id, event, outcome, detail_json, created_at)
  VALUES (?, ?, 'login.success', 'success', '{}', ?)`, randomUUID(), userId, nowIso());

// ---------------------------------------------------------------------------
// CLI parsing
// ---------------------------------------------------------------------------

test('--mode parses, defaults to erase, and rejects unknown values and tombstone conflicts', () => {
  assert.deepStrictEqual(parseErasureArgs([email]), {
    target: email, retryObjects: null, json: false, apply: false, forceWithWork: false, dryRun: false, mode: 'erase',
  });
  assert.deepStrictEqual(parseErasureArgs([email, '--mode', 'erase']), parseErasureArgs([email]));
  assert.deepStrictEqual(parseErasureArgs([email, '--mode', 'tombstone', '--apply', '--json']).mode, 'tombstone');
  assert.throws(() => parseErasureArgs([email, '--mode']), { code: 'INVALID_COMMAND' });
  assert.throws(() => parseErasureArgs([email, '--mode', 'bogus']), { code: 'INVALID_COMMAND' });
  assert.throws(() => parseErasureArgs([email, '--mode', 'tombstone', '--force-with-work', '--apply']), { code: 'INVALID_COMMAND' });
  assert.throws(() => parseErasureArgs(['--mode', 'tombstone', '--retry-objects', randomUUID()]), { code: 'INVALID_COMMAND' });
  assert.throws(() => parseErasureArgs([email, '--mode', 'tombstone', '--mode', 'erase']), { code: 'INVALID_COMMAND' });
  assert.ok(!(() => { try { parseErasureArgs([email, '--mode', 'bogus']); } catch (error) { return error.message; } })().includes('bogus'));
});

// ---------------------------------------------------------------------------
// Plan and apply
// ---------------------------------------------------------------------------

test('tombstone dry run reports the plan without writing and without the email', async t => {
  const { db, user } = await withUser(t);
  await addSession(db, user.id);
  const plan = await planTombstone(db, email);
  t.assert.strictEqual(plan.dryRun, true);
  t.assert.strictEqual(plan.applied, false);
  t.assert.strictEqual(plan.mode, 'tombstone');
  t.assert.strictEqual(plan.userId, user.id);
  t.assert.strictEqual(plan.alreadyTombstoned, false);
  t.assert.strictEqual(plan.demoSandbox, false);
  t.assert.deepStrictEqual(plan.lastOwnerSites, []);
  t.assert.deepStrictEqual(plan.account, [{ table: 'sessions', rows: 1 }]);
  t.assert.ok(plan.retained.authEventsWindowDays > 0);
  t.assert.match(plan.retained.note, /append-only/);
  t.assert.ok(!JSON.stringify(plan).includes(email));
  t.assert.ok(!JSON.stringify(plan).includes('password'));
  t.assert.strictEqual(await count(db, 'SELECT COUNT(*) AS n FROM users'), 1);
  t.assert.strictEqual(await count(db, 'SELECT COUNT(*) AS n FROM sessions'), 1);
  t.assert.strictEqual(await count(db, 'SELECT COUNT(*) AS n FROM auth_events'), 0);
});

test('apply tombstone pseudonymises the account, keeps business rows and clears every access row', async t => {
  const { db, user } = await withUser(t);
  const other = await withOther(db);
  const site = await createSite(db, { code: 'TM-FULL', name: 'Synthetic full site' });
  await addSiteMember(db, site.id, other.id, 'owner');
  await addSiteMember(db, site.id, user.id, 'viewer');
  await addSession(db, user.id);
  await addCredential(db, user.id);
  await addChallenge(db, user.id);
  await addPasswordReset(db, user.id);
  await addPermission(db, user.id);
  await addModuleAccess(db, site.id, user.id);
  await addViewSetting(db, site.id, user.id);
  await addDashboardLayout(db, site.id, user.id);
  await addRoleAssignment(db, site.id, user.id, other.id);
  await addPermissionOverride(db, site.id, user.id, other.id);
  await addRegistryLink(db, site.id, user.id, other.id);
  await addInvitationBy(db, user.id, 'invitee@example.invalid');
  await addInvitationBy(db, other.id, email);
  await addSignupRequest(db, email);
  await addWork(db, user.id);
  await addAuthEvent(db, user.id);

  const result = await applyTombstone(db, email);
  t.assert.strictEqual(result.applied, true);
  t.assert.strictEqual(result.mode, 'tombstone');
  t.assert.strictEqual(result.changed, true);
  t.assert.strictEqual(result.alreadyTombstoned, false);
  t.assert.ok(!JSON.stringify(result).includes(email));
  t.assert.ok(!JSON.stringify(result).includes(password));

  // Identity: pseudonymised, disabled, credentials neutralised.
  const row = await db.get('SELECT * FROM users WHERE id = ?', user.id);
  t.assert.strictEqual(row.email, pseudonymisedEmail(user.id));
  t.assert.strictEqual(row.name, 'Erased account');
  t.assert.strictEqual(row.password_algo, 'erased');
  t.assert.strictEqual(row.password_hash, '');
  t.assert.ok(row.disabled_at);

  // Access state: gone.
  for (const [table, column] of [['sessions', 'user_id'], ['webauthn_credentials', 'user_id'],
    ['webauthn_challenges', 'user_id'], ['password_resets', 'user_id'], ['user_permissions', 'user_id'],
    ['member_module_access', 'user_id'], ['view_settings', 'owner_id'], ['dashboard_layouts', 'owner_id'],
    ['site_role_assignments', 'user_id'], ['site_permission_overrides', 'user_id']]) {
    t.assert.strictEqual(await count(db, `SELECT COUNT(*) AS n FROM ${table} WHERE ${column} = ?`, user.id), 0, table);
  }
  t.assert.strictEqual(await count(db, 'SELECT COUNT(*) AS n FROM invitations'), 0);
  t.assert.strictEqual(await count(db, 'SELECT COUNT(*) AS n FROM signup_requests'), 0);
  t.assert.strictEqual(await count(db, 'SELECT COUNT(*) AS n FROM registry_account_links WHERE account_id = ?', user.id), 0);
  // The other user's owner membership survives.
  t.assert.strictEqual(await count(db, 'SELECT COUNT(*) AS n FROM site_members'), 1);
  t.assert.strictEqual(await count(db, 'SELECT COUNT(*) AS n FROM site_members WHERE user_id = ?', other.id), 1);

  // Business rows and attribution: untouched, still pointing at the UUID.
  t.assert.strictEqual(await count(db, 'SELECT COUNT(*) AS n FROM planning_import_runs WHERE created_by = ?', user.id), 1);
  t.assert.strictEqual(await count(db, 'SELECT COUNT(*) AS n FROM attachments WHERE uploaded_by = ?', user.id), 1);
  t.assert.strictEqual(await count(db, 'SELECT COUNT(*) AS n FROM tasks WHERE executor_id = ?', user.id), 1);
  t.assert.strictEqual(await count(db, 'SELECT COUNT(*) AS n FROM audit_events WHERE actor = ?', user.id), 1);
  t.assert.strictEqual(await count(db, "SELECT COUNT(*) AS n FROM auth_events WHERE event = 'login.success' AND user_id = ?", user.id), 1);

  // Exactly one success event with bounded counts.
  const events = await db.all("SELECT user_id, outcome, detail_json FROM auth_events WHERE event = 'account.pseudonymised'");
  t.assert.strictEqual(events.length, 1);
  t.assert.strictEqual(events[0].user_id, user.id);
  t.assert.strictEqual(events[0].outcome, 'success');
  const detail = JSON.parse(events[0].detail_json);
  t.assert.strictEqual(detail.source, 'cli');
  t.assert.strictEqual(detail.changed, true);
  t.assert.strictEqual(detail.cleared.sessions, 1);
  t.assert.strictEqual(detail.cleared.invitations, 2);
  t.assert.ok(!events[0].detail_json.includes(email));
  t.assert.ok(!events[0].detail_json.includes('hash'));

  // The password can never authenticate again, for the old or the new address.
  for (const address of [email, pseudonymisedEmail(user.id)]) {
    await assert.rejects(login(db, { email: address, password }, { ip: '192.0.2.1', userAgent: 'test', limiter: createLoginLimiter() }),
      error => error.code === 'INVALID_CREDENTIALS');
  }
});

test('after tombstone the old email no longer resolves and the UUID reports the tombstoned state', async t => {
  const { db, user } = await withUser(t);
  await applyTombstone(db, email);
  await assert.rejects(() => planTombstone(db, email), error => {
    t.assert.strictEqual(error.code, 'ERASURE_USER_NOT_FOUND');
    t.assert.ok(!error.message.includes(email));
    return true;
  });
  const plan = await planTombstone(db, user.id);
  t.assert.strictEqual(plan.alreadyTombstoned, true);
  t.assert.deepStrictEqual(plan.account, []);
  t.assert.deepStrictEqual(plan.lastOwnerSites, []);
  t.assert.ok(!JSON.stringify(plan).includes(email));
});

test('repeating tombstone is a safe no-op without a duplicate event', async t => {
  const { db, user } = await withUser(t);
  const first = await applyTombstone(db, email);
  t.assert.strictEqual(first.changed, true);
  const second = await applyTombstone(db, user.id);
  t.assert.strictEqual(second.applied, true);
  t.assert.strictEqual(second.changed, false);
  t.assert.strictEqual(second.alreadyTombstoned, true);
  t.assert.deepStrictEqual(second.cleared.sessions, 0);
  t.assert.strictEqual(await count(db, "SELECT COUNT(*) AS n FROM auth_events WHERE event = 'account.pseudonymised'"), 1);
  t.assert.strictEqual(await count(db, 'SELECT COUNT(*) AS n FROM users'), 1);
});

test('the last enabled owner is refused with LAST_OWNER and the site codes, and nothing changes', async t => {
  const { db, user } = await withUser(t);
  const site = await createSite(db, { code: 'TM-OWNER', name: 'Synthetic owned site' });
  await addSiteMember(db, site.id, user.id, 'owner');
  const plan = await planTombstone(db, email);
  t.assert.deepStrictEqual(plan.lastOwnerSites, ['TM-OWNER']);
  await assert.rejects(() => applyTombstone(db, email), error => {
    t.assert.strictEqual(error.code, 'LAST_OWNER');
    t.assert.deepStrictEqual(error.details.sites, ['TM-OWNER']);
    t.assert.ok(error.message.includes('TM-OWNER'));
    t.assert.ok(!error.message.includes(email));
    return true;
  });
  const row = await db.get('SELECT email, disabled_at FROM users WHERE id = ?', user.id);
  t.assert.strictEqual(row.email, email);
  t.assert.strictEqual(row.disabled_at, null);
  t.assert.strictEqual(await count(db, 'SELECT COUNT(*) AS n FROM site_members'), 1);
  t.assert.strictEqual(await count(db, "SELECT COUNT(*) AS n FROM auth_events WHERE event = 'account.pseudonymised'"), 0);
});

test('demo accounts are refused with DEMO_ACCOUNT, consistent with deactivation', async t => {
  const { db, user } = await withUser(t);
  await db.run('UPDATE users SET demo_sandbox = TRUE WHERE id = ?', user.id);
  const plan = await planTombstone(db, email);
  t.assert.strictEqual(plan.demoSandbox, true);
  await assert.rejects(() => applyTombstone(db, email), error => {
    t.assert.strictEqual(error.code, 'DEMO_ACCOUNT');
    return true;
  });
  t.assert.strictEqual((await db.get('SELECT email, disabled_at FROM users WHERE id = ?', user.id)).email, email);
  t.assert.strictEqual(await count(db, "SELECT COUNT(*) AS n FROM auth_events WHERE event = 'account.pseudonymised'"), 0);
});

test('a role assignment supersedes chain is detached and deleted without a constraint error', async t => {
  const { db, user } = await withUser(t);
  const other = await withOther(db);
  const site = await createSite(db, { code: 'TM-ROLES', name: 'Synthetic roles site' });
  await addSiteMember(db, site.id, other.id, 'owner');
  const original = randomUUID();
  await db.run(`INSERT INTO site_role_assignments (id, site_id, user_id, role, valid_from,
    created_at, created_by, updated_at, updated_by)
    VALUES (?, ?, ?, 'editor', ?, ?, ?, ?, ?)`, original, site.id, user.id, nowIso(), nowIso(), other.id, nowIso(), other.id);
  await db.run(`INSERT INTO site_role_assignments (id, site_id, user_id, role, valid_from, supersedes_id,
    created_at, created_by, updated_at, updated_by)
    VALUES (?, ?, ?, 'verifier', ?, ?, ?, ?, ?, ?)`, randomUUID(), site.id, user.id, nowIso(), original,
  nowIso(), other.id, nowIso(), other.id);
  await applyTombstone(db, email);
  t.assert.strictEqual(await count(db, 'SELECT COUNT(*) AS n FROM site_role_assignments WHERE user_id = ?', user.id), 0);
});

test('a registry link referenced by an authority snapshot is revoked and kept; an unreferenced one is deleted', async t => {
  const { db, user } = await withUser(t);
  const other = await withOther(db);
  const siteA = await createSite(db, { code: 'TM-LINK-A', name: 'Synthetic links site A' });
  const siteB = await createSite(db, { code: 'TM-LINK-B', name: 'Synthetic links site B' });
  const referenced = await addRegistryLink(db, siteA.id, user.id, other.id);
  const role = randomUUID();
  await db.run(`INSERT INTO registry_authority_roles (id, site_id, person_id, role, valid_from, valid_to, created_at, created_by)
    VALUES (?, ?, ?, 'executor', ?, ?, ?, ?)`, role, siteA.id, referenced.personId, nowIso(),
  new Date(Date.now() + 86_400_000).toISOString(), nowIso(), other.id);
  await db.run(`INSERT INTO registry_authority_snapshots (id, site_id, authority_role_id, account_link_id, recorded_at, actor_id, evidence)
    VALUES (?, ?, ?, ?, ?, ?, '{}')`, randomUUID(), siteA.id, role, referenced.id, nowIso(), other.id);
  const unreferenced = await addRegistryLink(db, siteB.id, user.id, other.id);
  const result = await applyTombstone(db, email);
  t.assert.strictEqual(result.cleared.registry_account_links_revoked, 2);
  t.assert.strictEqual(result.cleared.registry_account_links_deleted, 1);
  const kept = await db.get('SELECT revoked_at FROM registry_account_links WHERE id = ?', referenced.id);
  t.assert.ok(kept);
  t.assert.ok(kept.revoked_at);
  t.assert.strictEqual(await count(db, 'SELECT COUNT(*) AS n FROM registry_account_links WHERE id = ?', unreferenced.id), 0);
  t.assert.strictEqual(await count(db, 'SELECT COUNT(*) AS n FROM registry_authority_snapshots'), 1);
  t.assert.strictEqual(await count(db, 'SELECT COUNT(*) AS n FROM registry_people'), 2);
});

test('concurrent tombstones of the two enabled owners of one site: exactly one succeeds', async t => {
  const opened = await openTestDb();
  t.after(opened.close);
  const db = opened.db;
  const firstOwner = await createUser(db, { email: 'tomb-race-first@example.invalid', name: 'First', password });
  const secondOwner = await createUser(db, { email: 'tomb-race-second@example.invalid', name: 'Second', password });
  const site = await createSite(db, { code: 'TM-R1', name: 'Synthetic race site' });
  await addSiteMember(db, site.id, firstOwner.id, 'owner');
  await addSiteMember(db, site.id, secondOwner.id, 'owner');

  // Same deterministic replay as the account-lifecycle race: the serialized
  // local driver cannot interleave two write transactions, so the loser's
  // first last-owner read is forced to see the pre-commit state, exactly the
  // stale snapshot READ COMMITTED hands the loser of the site-lock race on
  // PostgreSQL. The post-lock recheck still reads committed state and must
  // refuse with LAST_OWNER.
  const replay = { armed: true, guardReads: 0 };
  const raced = connection => ({
    get: (...args) => connection.get(...args),
    all: (...args) => connection.all(...args),
    run: (...args) => connection.run(...args),
    transaction: fn => connection.transaction(tx => fn({
      ...tx,
      all: (sql, ...params) => {
        if (sql.trimStart().startsWith('SELECT s.code FROM site_members')) {
          replay.guardReads += 1;
          if (replay.armed) {
            replay.armed = false;
            return Promise.resolve([]); // stale pre-commit snapshot
          }
        }
        return tx.all(sql, ...params);
      },
    })),
  });

  const settled = await Promise.allSettled([
    applyTombstone(db, firstOwner.email),
    applyTombstone(raced(db), secondOwner.email, { dialect: isPg ? 'pg' : 'sqlite' }),
  ]);
  assert.equal(settled.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(settled.filter(result => result.status === 'rejected').length, 1);
  const refused = settled.find(result => result.status === 'rejected').reason;
  assert.equal(refused.code, 'LAST_OWNER');
  assert.deepEqual(refused.details.sites, ['TM-R1']);
  assert.equal(replay.armed, false);
  assert.equal(replay.guardReads, 2);

  const winner = settled.find(result => result.status === 'fulfilled').value;
  const loserId = winner.userId === firstOwner.id ? secondOwner.id : firstOwner.id;
  assert.ok((await db.get('SELECT disabled_at FROM users WHERE id = ?', winner.userId)).disabled_at);
  assert.equal((await db.get('SELECT disabled_at FROM users WHERE id = ?', loserId)).disabled_at, null);
  assert.equal(await count(db, 'SELECT COUNT(*) AS n FROM site_members WHERE user_id = ?', winner.userId), 0);
  assert.equal(await count(db, 'SELECT COUNT(*) AS n FROM site_members WHERE user_id = ?', loserId), 1);
  assert.equal(await count(db, "SELECT COUNT(*) AS n FROM auth_events WHERE event = 'account.pseudonymised'"), 1);
});

// ---------------------------------------------------------------------------
// Full erase mode regression
// ---------------------------------------------------------------------------

test('erase mode remains the default and still deletes the account', async t => {
  const { db, user } = await withUser(t);
  await addSession(db, user.id);
  const plan = await planErasure(db, email);
  t.assert.strictEqual(plan.dryRun, true);
  t.assert.deepStrictEqual(plan.account, [{ table: 'users', rows: 1 }, { table: 'sessions', rows: 1 }]);
  const result = await applyErasure(db, email);
  t.assert.strictEqual(result.applied, true);
  t.assert.strictEqual(result.deleted.users, 1);
  t.assert.strictEqual(await count(db, 'SELECT COUNT(*) AS n FROM users'), 0);
  t.assert.strictEqual(await count(db, 'SELECT COUNT(*) AS n FROM sessions'), 0);
  const events = await db.all("SELECT user_id, outcome FROM auth_events WHERE event = 'account.erased'");
  t.assert.strictEqual(events.length, 1);
  t.assert.strictEqual(events[0].user_id, null);
  t.assert.strictEqual(events[0].outcome, 'success');
});
