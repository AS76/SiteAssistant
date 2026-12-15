import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { isPg, openTestDb } from './helpers/db.mjs';
import { canManageInvitations, deactivateAccount, reactivateAccount } from '../server/admin.mjs';
import { authenticate, createLoginLimiter, hashPassword, login, tokenHash } from '../server/auth.mjs';
import { readPasswordReset } from '../server/signup.mjs';
import { activateInvitation, createInvitation, readInvitation, reissueInvitation, retryInvitation } from '../server/invitations.mjs';
import { assignRole, createSiteForUser, setMember, setOverride, updateModulePreset, updateSite } from '../server/repository.mjs';
import { saveModuleAccess } from '../server/module-access.mjs';

const PASSWORD = 'Synthetic-lifecycle-1!';
const RESET_TOKEN = 'reset-token-abcdefghijklmnopqrstuvwxyz12345';
const INVITE_PUBLIC_URL = 'https://invite.example.invalid';

// Invitation issuance is gated by the environment at call time; open it for
// the tests that mint invitations and restore the previous value afterwards.
function useInvitationsOpen(t) {
  const previous = process.env.INVITATIONS_OPEN;
  process.env.INVITATIONS_OPEN = '1';
  t.after(() => {
    if (previous === undefined) delete process.env.INVITATIONS_OPEN;
    else process.env.INVITATIONS_OPEN = previous;
  });
}

// Every detail payload of a committed lifecycle event must stay within this
// key set: never email, tokens, credential ids or IP.
const LIFECYCLE_DETAIL_KEYS = [
  'source', 'reason', 'changed', 'sites_revoked', 'sessions_revoked',
  'credentials_removed', 'memberships_removed', 'grants_removed',
];

async function fixture(t) {
  const database = await openTestDb();
  t.after(database.close);
  return database.db;
}

const assertDetailBounded = detail => {
  for (const key of Object.keys(detail)) {
    assert.ok(LIFECYCLE_DETAIL_KEYS.includes(key), `unexpected detail key: ${key}`);
  }
};

async function createUser(db, { email, demo = false, disabled = false } = {}) {
  const id = randomUUID();
  await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at, demo_sandbox, disabled_at)
    VALUES (?, ?, 'Synthetic user', ?, 'scrypt', ?, ${demo ? 'TRUE' : 'FALSE'}, ?)`,
  id, email, await hashPassword(PASSWORD), new Date().toISOString(),
  disabled ? new Date().toISOString() : null);
  return { id, email };
}

async function createSite(db, code) {
  const id = randomUUID();
  await db.run('INSERT INTO sites (id, code, name, created_at) VALUES (?, ?, ?, ?)',
    id, code, `Site ${code}`, new Date().toISOString());
  return { id, code };
}

const addMember = (db, siteId, userId, role = 'editor') => db.run(
  'INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)', siteId, userId, role);

const moduleGrant = (db, siteId, userId, module = 'tasks', allowed = 1) => db.run(
  `INSERT INTO member_module_access (id, site_id, user_id, module, allowed, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`,
randomUUID(), siteId, userId, module, allowed, new Date().toISOString(), new Date().toISOString());

const permissionGrant = (db, userId) => db.run(
  `INSERT INTO user_permissions (user_id, permission, granted_at) VALUES (?, 'invitations.manage', ?)`,
userId, new Date().toISOString());

const addPasswordReset = (db, userId) => db.run(
  'INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES (?, ?, ?)',
userId, tokenHash(RESET_TOKEN), new Date(Date.now() + 600000).toISOString());

const addCredential = (db, userId) => db.run(
  `INSERT INTO webauthn_credentials
    (id, user_id, credential_id, public_key, sign_count, transports, name, backup_eligible, backup_state, user_verified, created_at)
    VALUES (?, ?, ?, ?, 0, '[]', 'Synthetic passkey', TRUE, FALSE, TRUE, ?)`,
randomUUID(), userId, `cred-${randomUUID()}`, Buffer.from([1, 2]), new Date().toISOString());

const addChallenge = (db, userId) => db.run(
  `INSERT INTO webauthn_challenges (id, user_id, kind, challenge_hash, expires_at, created_at)
    VALUES (?, ?, 'authentication', ?, ?, ?)`,
randomUUID(), userId, tokenHash('synthetic-challenge'), new Date(Date.now() + 300000).toISOString(),
new Date().toISOString());

const addInvitation = (db, { createdBy, email, used = false, siteId = null, siteRole = null, token = null } = {}) => {
  const id = randomUUID();
  return db.run(
    `INSERT INTO invitations (id, email, token_hash, created_by, created_at, expires_at, used_at, site_id, site_role)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  id, email, tokenHash(token ?? id), createdBy, new Date().toISOString(),
  new Date(Date.now() + 86400000).toISOString(), used ? new Date().toISOString() : null,
  siteId, siteRole)
    .then(() => id);
};

const signIn = (db, email) => login(db, { email, password: PASSWORD }, {
  ip: '192.0.2.1', userAgent: 'Synthetic lifecycle test', limiter: createLoginLimiter(),
});

const authWith = (db, token) => authenticate(db, `sa_session=${token}`, { ip: '192.0.2.1' });

const lifecycleEvents = (db, event, outcome = 'success') => db.all(
  'SELECT * FROM auth_events WHERE event = ? AND outcome = ? ORDER BY created_at', event, outcome);

const count = async (db, sql, ...params) => Number((await db.get(sql, ...params)).total);

test('deactivation disables password, sessions, resets, passkeys, memberships and grants with one event', async t => {
  const db = await fixture(t);
  const user = await createUser(db, { email: 'deactivate@example.invalid' });
  const site = await createSite(db, 'LC-01');
  await addMember(db, site.id, user.id, 'editor');
  await moduleGrant(db, site.id, user.id);
  await permissionGrant(db, user.id);
  await addPasswordReset(db, user.id);
  await addCredential(db, user.id);
  await addChallenge(db, user.id);
  const { token } = await signIn(db, user.email);
  await t.assert.doesNotReject(authWith(db, token));
  await t.assert.doesNotReject(readPasswordReset(db, RESET_TOKEN));

  const result = await deactivateAccount(db, user.email, 'Offboarding');
  assert.equal(result.changed, true);
  const row = await db.get('SELECT disabled_at, password_hash FROM users WHERE id = ?', user.id);
  assert.ok(row.disabled_at);
  // The password hash survives: reactivation restores the identity.
  assert.ok(row.password_hash);

  await t.assert.rejects(signIn(db, user.email), { code: 'INVALID_CREDENTIALS' });
  await t.assert.rejects(authWith(db, token), { code: 'AUTH_REQUIRED' });
  await t.assert.rejects(readPasswordReset(db, RESET_TOKEN), { code: 'RESET_LINK_EXPIRED' });
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM webauthn_credentials WHERE user_id = ?', user.id), 0);
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM webauthn_challenges WHERE user_id = ?', user.id), 0);
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM site_members WHERE user_id = ?', user.id), 0);
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM member_module_access WHERE user_id = ?', user.id), 0);
  assert.ok((await db.get('SELECT revoked_at FROM user_permissions WHERE user_id = ?', user.id)).revoked_at);

  const events = await lifecycleEvents(db, 'account.deactivate');
  assert.equal(events.length, 1);
  const detail = JSON.parse(events[0].detail_json);
  assertDetailBounded(detail);
  assert.equal(detail.source, 'cli');
  assert.equal(detail.reason, 'Offboarding');
  assert.equal(detail.changed, true);
  assert.deepEqual({
    sites_revoked: detail.sites_revoked,
    sessions_revoked: detail.sessions_revoked,
    credentials_removed: detail.credentials_removed,
    memberships_removed: detail.memberships_removed,
    grants_removed: detail.grants_removed,
  }, { sites_revoked: 1, sessions_revoked: 1, credentials_removed: 2, memberships_removed: 1, grants_removed: 2 });
  const raw = events[0].detail_json;
  assert.ok(!raw.includes(user.email));
  assert.ok(!raw.includes(RESET_TOKEN));
  assert.ok(!raw.includes(token));
  assert.ok(!raw.includes('@'));
});

test('reactivation restores identity only: the old password signs in, no access is restored', async t => {
  const db = await fixture(t);
  const user = await createUser(db, { email: 'restore@example.invalid' });
  const site = await createSite(db, 'LC-02');
  await addMember(db, site.id, user.id, 'editor');
  await moduleGrant(db, site.id, user.id);
  await permissionGrant(db, user.id);
  await addPasswordReset(db, user.id);
  await addCredential(db, user.id);
  await addInvitation(db, { createdBy: user.id, email: 'restore-pending@example.invalid' });
  const { token } = await signIn(db, user.email);
  await deactivateAccount(db, user.email);

  const result = await reactivateAccount(db, user.email, 'Returning');
  assert.equal(result.changed, true);
  assert.equal((await db.get('SELECT disabled_at FROM users WHERE id = ?', user.id)).disabled_at, null);
  // Before any new login nothing was restored: no session, passkey, reset,
  // membership, module grant, permission or pending invitation.
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM sessions WHERE user_id = ? AND revoked_at IS NULL', user.id), 0);
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM webauthn_credentials WHERE user_id = ?', user.id), 0);
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM password_resets WHERE user_id = ?', user.id), 0);
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM site_members WHERE user_id = ?', user.id), 0);
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM member_module_access WHERE user_id = ?', user.id), 0);
  assert.ok((await db.get('SELECT revoked_at FROM user_permissions WHERE user_id = ?', user.id)).revoked_at);
  assert.ok((await db.get('SELECT revoked_at FROM invitations WHERE created_by = ?', user.id)).revoked_at);
  // The old bearer stays dead: reactivation never resurrects a revoked session.
  await t.assert.rejects(authWith(db, token), { code: 'AUTH_REQUIRED' });
  // The existing password signs in again; that session is new, not restored.
  await t.assert.doesNotReject(signIn(db, user.email));
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM sessions WHERE user_id = ? AND revoked_at IS NULL', user.id), 1);

  const events = await lifecycleEvents(db, 'account.reactivate');
  assert.equal(events.length, 1);
  const detail = JSON.parse(events[0].detail_json);
  assertDetailBounded(detail);
  assert.equal(detail.source, 'cli');
  assert.equal(detail.reason, 'Returning');
  assert.equal(detail.changed, true);
  assert.ok(!events[0].detail_json.includes(user.email));
});

test('repeated transitions are no-ops with a single event each and no duplicate effects', async t => {
  const db = await fixture(t);
  const user = await createUser(db, { email: 'twice@example.invalid' });
  const site = await createSite(db, 'LC-03');
  await addMember(db, site.id, user.id, 'editor');
  const first = await deactivateAccount(db, user.email, 'First');
  assert.equal(first.changed, true);
  const second = await deactivateAccount(db, user.email, 'Second');
  assert.equal(second.changed, false);
  // The second attempt neither overwrites the original instant nor writes an event.
  assert.equal((await db.get('SELECT disabled_at FROM users WHERE id = ?', user.id)).disabled_at, first.disabled_at);
  assert.equal(await count(db, "SELECT COUNT(*) AS total FROM auth_events WHERE event = 'account.deactivate'"), 1);
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM site_members WHERE user_id = ?', user.id), 0);

  await reactivateAccount(db, user.email);
  const again = await reactivateAccount(db, user.email, 'Third');
  assert.equal(again.changed, false);
  assert.equal(await count(db, "SELECT COUNT(*) AS total FROM auth_events WHERE event = 'account.reactivate'"), 1);
  assert.equal((await db.get('SELECT disabled_at FROM users WHERE id = ?', user.id)).disabled_at, null);
});

test('a member without site ownership can be deactivated without touching another user', async t => {
  const db = await fixture(t);
  const target = await createUser(db, { email: 'target@example.invalid' });
  const other = await createUser(db, { email: 'other@example.invalid' });
  const site = await createSite(db, 'LC-04');
  await addMember(db, site.id, target.id, 'editor');
  await addMember(db, site.id, other.id, 'viewer');
  await moduleGrant(db, site.id, other.id);
  const { token: otherToken } = await signIn(db, other.email);

  const result = await deactivateAccount(db, target.email);
  assert.equal(result.changed, true);
  assert.equal((await db.get('SELECT disabled_at FROM users WHERE id = ?', other.id)).disabled_at, null);
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM site_members WHERE user_id = ?', other.id), 1);
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM member_module_access WHERE user_id = ?', other.id), 1);
  await t.assert.doesNotReject(authWith(db, otherToken));
});

test('the last enabled owner of one site is refused with LAST_OWNER and the site code', async t => {
  const db = await fixture(t);
  const owner = await createUser(db, { email: 'owner@example.invalid' });
  const site = await createSite(db, 'LC-05');
  await addMember(db, site.id, owner.id, 'owner');

  await t.assert.rejects(deactivateAccount(db, owner.email), error => {
    assert.equal(error.code, 'LAST_OWNER');
    assert.deepEqual(error.details.sites, ['LC-05']);
    assert.ok(error.message.includes('LC-05'));
    return true;
  });
  assert.equal((await db.get('SELECT disabled_at FROM users WHERE id = ?', owner.id)).disabled_at, null);
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM site_members WHERE user_id = ?', owner.id), 1);
  assert.equal(await count(db, "SELECT COUNT(*) AS total FROM auth_events WHERE event = 'account.deactivate'"), 0);
});

test('last ownership of one of several sites blocks deactivation even with a co-owner elsewhere', async t => {
  const db = await fixture(t);
  const owner = await createUser(db, { email: 'multi@example.invalid' });
  const co = await createUser(db, { email: 'co@example.invalid' });
  const solo = await createSite(db, 'LC-06');
  const shared = await createSite(db, 'LC-07');
  await addMember(db, solo.id, owner.id, 'owner');
  await addMember(db, shared.id, owner.id, 'owner');
  await addMember(db, shared.id, co.id, 'owner');

  await t.assert.rejects(deactivateAccount(db, owner.email), error => {
    assert.equal(error.code, 'LAST_OWNER');
    assert.deepEqual(error.details.sites, ['LC-06']);
    return true;
  });
  assert.equal((await db.get('SELECT disabled_at FROM users WHERE id = ?', owner.id)).disabled_at, null);
  assert.equal((await db.get('SELECT disabled_at FROM users WHERE id = ?', co.id)).disabled_at, null);
});

test('concurrent deactivations of the two enabled owners of one site: exactly one succeeds', async t => {
  const db = await fixture(t);
  const firstOwner = await createUser(db, { email: 'race-first@example.invalid' });
  const secondOwner = await createUser(db, { email: 'race-second@example.invalid' });
  const site = await createSite(db, 'LC-R1');
  await addMember(db, site.id, firstOwner.id, 'owner');
  await addMember(db, site.id, secondOwner.id, 'owner');

  // The serialized local driver cannot interleave two write transactions, so
  // the race is forced deterministically: the second deactivation's first
  // last-owner read is replayed against the pre-commit state (both owners
  // still enabled) — the exact snapshot READ COMMITTED hands the loser of the
  // site-lock race on PostgreSQL. Its recheck after the shared site lock
  // still reads the real, committed state, so the guard must refuse with
  // LAST_OWNER instead of leaving the site without an enabled owner. On the
  // real-PostgreSQL CI job the same deactivateAccount path runs unchanged
  // against the actual engine, where the site lock genuinely blocks the
  // concurrent transaction; the replay only pins the interleaving that the
  // engine produces nondeterministically. The counters assert that the
  // forced read really fired and that the guarded transaction still
  // rechecked the guard under the site lock (two guard reads, never one).
  const replay = { armed: true, guardReads: 0 };
  const raced = connection => ({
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
    deactivateAccount(db, firstOwner.email, 'Race'),
    deactivateAccount(raced(db), secondOwner.email, 'Race'),
  ]);
  assert.equal(settled.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(settled.filter(result => result.status === 'rejected').length, 1);
  const refused = settled.find(result => result.status === 'rejected').reason;
  assert.equal(refused.code, 'LAST_OWNER');
  assert.deepEqual(refused.details.sites, ['LC-R1']);
  assert.equal(replay.armed, false);
  assert.equal(replay.guardReads, 2);

  // Exactly one enabled owner remains, the loser is untouched, and exactly
  // one successful deactivation event was written (the refusal writes none).
  const winner = settled.find(result => result.status === 'fulfilled').value;
  const loserId = winner.user_id === firstOwner.id ? secondOwner.id : firstOwner.id;
  assert.ok((await db.get('SELECT disabled_at FROM users WHERE id = ?', winner.user_id)).disabled_at);
  assert.equal((await db.get('SELECT disabled_at FROM users WHERE id = ?', loserId)).disabled_at, null);
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM site_members WHERE user_id = ?', winner.user_id), 0);
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM site_members WHERE user_id = ?', loserId), 1);
  assert.equal(await count(db, "SELECT COUNT(*) AS total FROM auth_events WHERE event = 'account.deactivate'"), 1);
  assert.equal(await count(db, "SELECT COUNT(*) AS total FROM auth_events WHERE event = 'account.deactivate' AND outcome = 'failure'"), 0);
});

test('concurrent deactivations serialize on the shared site locks on PostgreSQL',
  { skip: !isPg, timeout: 30000 }, async t => {
    const { db, reopen, close } = await openTestDb();
    const peer = await reopen();
    t.after(async () => { await peer.close(); await close(); });
    const firstOwner = await createUser(db, { email: 'pg-race-first@example.invalid' });
    const secondOwner = await createUser(db, { email: 'pg-race-second@example.invalid' });
    // Two shared sites: both deactivations lock the same site rows in the
    // same deterministic site-id order, so the loser blocks on the first
    // shared lock and the winner completes without a deadlock.
    const first = await createSite(db, 'LC-PR1');
    const second = await createSite(db, 'LC-PR2');
    for (const site of [first, second]) {
      await addMember(db, site.id, firstOwner.id, 'owner');
      await addMember(db, site.id, secondOwner.id, 'owner');
    }

    const { promise: locked, resolve: notifyLocked } = Promise.withResolvers();
    const { promise: release, resolve: releaseFirst } = Promise.withResolvers();
    const { promise: attempted, resolve: notifyAttempt } = Promise.withResolvers();
    t.signal.addEventListener('abort', releaseFirst, { once: true });
    const interceptLock = (connection, intercept) => {
      let remaining = 1;
      return {
        transaction: fn => connection.transaction(tx => fn({
          ...tx,
          run: (sql, ...params) => {
            if (sql === 'UPDATE sites SET id = id WHERE id = ?' && remaining > 0) {
              remaining -= 1;
              return intercept(() => tx.run(sql, ...params));
            }
            return tx.run(sql, ...params);
          },
        })),
      };
    };
    // The first deactivation takes its first site lock and holds it.
    const winner = deactivateAccount(interceptLock(db, async run => {
      const result = await run();
      notifyLocked();
      await release;
      return result;
    }), firstOwner.email, 'Race');
    await Promise.race([locked, winner]);
    // The second deactivation reaches the site-level boundary before either
    // transaction commits: its first site lock attempt blocks on the shared
    // row, then rechecks the guard and is refused once the winner commits.
    const loser = deactivateAccount(interceptLock(peer, run => {
      notifyAttempt();
      return run();
    }), secondOwner.email, 'Race');
    await Promise.race([attempted, loser]).finally(releaseFirst);
    const settled = await Promise.allSettled([winner, loser]);
    assert.equal(settled.filter(result => result.status === 'fulfilled').length, 1);
    const refused = settled.find(result => result.status === 'rejected');
    assert.ok(refused);
    assert.equal(refused.reason.code, 'LAST_OWNER');
    // The losing transaction rechecked under both site locks and reports both
    // stranded sites, in code order.
    assert.deepEqual(refused.reason.details.sites, ['LC-PR1', 'LC-PR2']);
    // The first transaction to hold the shared site lock wins; the loser's
    // transaction aborted before any mutation.
    assert.ok((await db.get('SELECT disabled_at FROM users WHERE id = ?', firstOwner.id)).disabled_at);
    assert.equal((await db.get('SELECT disabled_at FROM users WHERE id = ?', secondOwner.id)).disabled_at, null);
    assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM site_members WHERE user_id = ?', firstOwner.id), 0);
    assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM site_members WHERE user_id = ?', secondOwner.id), 2);
    assert.equal(await count(db, "SELECT COUNT(*) AS total FROM auth_events WHERE event = 'account.deactivate'"), 1);
    assert.equal(await count(db, "SELECT COUNT(*) AS total FROM auth_events WHERE event = 'account.deactivate' AND outcome = 'failure'"), 0);
  });

// ---------------------------------------------------------------------------
// PostgreSQL lock-order regression for the deactivation/activation deadlock:
// both `deactivateAccount` and `activateInvitation` must take invitation row
// locks before any site row lock, in every order they can interleave. A real
// second connection holds the conflicting row lock while the tested
// transaction blocks on it, and the statement interceptor pins the exact
// statement order deterministically. The wait itself is engine-guaranteed:
// a FOR UPDATE/UPDATE on a locked row must block in READ COMMITTED, so the
// catalog polling below only waits for the lock manager to show the wait.
//
// A row-lock wait is not visible as a non-granted relation lock: the blocked
// backend's wait appears in pg_locks as a non-granted `transactionid` entry
// with no relation (the `tuple` entry that names the relation is granted to
// the first waiter). The blocked backend is therefore found by scanning
// non-granted locks and keeping the backend that `pg_blocking_pids` reports
// as directly blocked by the peer pid; the peer holds exactly one row lock,
// so being blocked by it means being blocked on that row. The ordering is
// then proven from the granted relation-level locks the blocked backend
// already holds (`holds`) plus the deterministic statement-order
// interceptor; absence of a site row lock is checked by statement order,
// never via pg_locks, because the guard SELECT holds a granted AccessShare
// relation lock on `sites` that is not a row lock.
// ---------------------------------------------------------------------------

const waitForBlocked = async (probe, schema, { blockedBy, holds = [], without = [] }) => {
  const deadline = Date.now() + 10000;
  for (;;) {
    const candidates = await probe.all(
      `SELECT DISTINCT l.pid FROM pg_locks l WHERE NOT l.granted AND l.pid <> pg_backend_pid()`);
    for (const { pid } of candidates) {
      const blockers = await probe.all(
        'SELECT unnest(pg_blocking_pids(?::integer)) AS blocker', pid);
      if (!blockers.some(row => row.blocker === blockedBy)) continue;
      const locks = await probe.all(`SELECT l.granted, c.relname FROM pg_locks l
        JOIN pg_class c ON c.oid = l.relation
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = ? AND c.relname IN ('users', 'invitations', 'sites')
          AND l.pid = ?`, schema, pid);
      const granted = locks.filter(row => row.granted).map(row => row.relname);
      for (const relation of holds) {
        assert.ok(granted.includes(relation), `the blocked backend must hold a lock on ${relation}`);
      }
      for (const relation of without) {
        assert.ok(!granted.includes(relation), `the blocked backend must not hold a lock on ${relation}`);
      }
      return;
    }
    if (Date.now() > deadline) throw new Error('no backend was ever blocked on the peer row lock');
    await delay(25);
  }
};

test('deactivation locks pending invitations before every site lock on PostgreSQL',
  { skip: !isPg, timeout: 30000 }, async t => {
    const { db, reopen, close } = await openTestDb();
    const peer = await reopen();
    const probe = await reopen();
    const owner = await createUser(db, { email: 'lock-order-owner@example.invalid' });
    const coOwner = await createUser(db, { email: 'lock-order-co-owner@example.invalid' });
    const site = await createSite(db, 'LC-LO1');
    await addMember(db, site.id, owner.id, 'owner');
    await addMember(db, site.id, coOwner.id, 'owner');
    const pending = await addInvitation(db, {
      createdBy: owner.id, email: 'lock-order-invitee@example.invalid',
      siteId: site.id, siteRole: 'editor',
    });
    // Negative control: an unrelated pending invitation on the same site must
    // neither block the deactivation nor be revoked by it.
    const unrelated = await addInvitation(db, {
      createdBy: coOwner.id, email: 'lock-order-unrelated@example.invalid',
      siteId: site.id, siteRole: 'editor',
    });

    const { promise: held, resolve: notifyHeld } = Promise.withResolvers();
    const { promise: release, resolve: releaseInvitation } = Promise.withResolvers();
    // The peer holds the pending invitation's row lock, so the deactivation's
    // FOR UPDATE must block on it — before any site lock statement can run.
    // Its backend pid is captured inside the transaction so the blocked
    // deactivation can be identified unambiguously in pg_locks.
    const holder = peer.transaction(async tx => {
      const [{ pid }] = await tx.all('SELECT pg_backend_pid() AS pid');
      await tx.all('SELECT id FROM invitations WHERE id = ? FOR UPDATE', pending);
      notifyHeld(pid);
      await release;
    });
    t.after(async () => {
      releaseInvitation();
      await Promise.allSettled([holder]);
      await probe.close();
      await peer.close();
      await close();
    });
    const peerPid = await held;

    const order = [];
    const { promise: reached, resolve: notifyReached } = Promise.withResolvers();
    const intercept = connection => ({
      transaction: fn => connection.transaction(tx => fn({
        ...tx,
        all: (sql, ...params) => {
          if (sql.trimStart().startsWith('SELECT id FROM invitations')) {
            order.push('invitation');
            notifyReached();
          }
          return tx.all(sql, ...params);
        },
        run: (sql, ...params) => {
          if (sql === 'UPDATE sites SET id = id WHERE id = ?') order.push('site');
          return tx.run(sql, ...params);
        },
      })),
    });
    const deactivation = deactivateAccount(intercept(db), owner.email, 'Lock order');
    await Promise.race([reached, deactivation]);
    // The first statement to reach the interception is the invitation lock:
    // no site lock statement has been issued yet.
    assert.deepEqual(order, ['invitation']);
    const schema = (await probe.get('SELECT current_schema() AS schema')).schema;
    // While blocked on the invitation row, the backend holds the target user
    // lock: the invitation lock precedes every site lock (the interceptor
    // above has proven no site lock statement ran yet).
    // NOTE: refuseLastOwner()'s guard SELECT joins sites, so the backend also
    // holds a granted AccessShare relation lock on `sites`; that is not a
    // site row lock, so its absence must not be asserted here.
    await waitForBlocked(probe, schema, { blockedBy: peerPid, holds: ['users'] });

    releaseInvitation();
    await holder;
    const result = await deactivation;
    assert.equal(result.changed, true);
    assert.equal(result.invitations_revoked, 1);
    // The pending invitation is revoked consistently; the unrelated one is not.
    assert.ok((await db.get('SELECT revoked_at FROM invitations WHERE id = ?', pending)).revoked_at);
    assert.equal((await db.get('SELECT revoked_at FROM invitations WHERE id = ?', unrelated)).revoked_at, null);
    // The site lock was taken after the invitation lock.
    assert.deepEqual(order, ['invitation', 'site']);
  });

test('activation keeps the invitation lock before the site lock on PostgreSQL',
  { skip: !isPg, timeout: 30000 }, async t => {
    const { db, reopen, close } = await openTestDb();
    const peer = await reopen();
    const probe = await reopen();
    const inviter = await createUser(db, { email: 'lock-order-inviter@example.invalid' });
    await permissionGrant(db, inviter.id);
    const site = await createSite(db, 'LC-LO2');
    await addMember(db, site.id, inviter.id, 'owner');
    // 43 characters: the exact activation token shape.
    const token = 'a'.repeat(43);
    const pending = await addInvitation(db, {
      createdBy: inviter.id, email: 'lock-order-activator@example.invalid',
      siteId: site.id, siteRole: 'editor', token,
    });
    const invitation = await readInvitation(db, token);

    const { promise: held, resolve: notifyHeld } = Promise.withResolvers();
    const { promise: release, resolve: releaseSite } = Promise.withResolvers();
    // The peer holds the site row lock the activation must take after marking
    // the invitation used. Its backend pid is captured inside the transaction
    // so the blocked activation can be identified unambiguously in pg_locks.
    const holder = peer.transaction(async tx => {
      const [{ pid }] = await tx.all('SELECT pg_backend_pid() AS pid');
      await tx.all('SELECT id FROM sites WHERE id = ? FOR UPDATE', site.id);
      notifyHeld(pid);
      await release;
    });
    t.after(async () => {
      releaseSite();
      await Promise.allSettled([holder]);
      await probe.close();
      await peer.close();
      await close();
    });
    const peerPid = await held;

    const order = [];
    const { promise: reached, resolve: notifyReached } = Promise.withResolvers();
    const intercept = connection => ({
      transaction: fn => connection.transaction(tx => fn({
        ...tx,
        get: (sql, ...params) => {
          if (sql.trimStart().startsWith('UPDATE invitations SET used_at')) order.push('invitation');
          return tx.get(sql, ...params);
        },
        run: (sql, ...params) => {
          if (sql === 'UPDATE sites SET id = id WHERE id = ?') {
            order.push('site');
            notifyReached();
          }
          return tx.run(sql, ...params);
        },
      })),
    });
    const activation = activateInvitation(intercept(db), invitation, PASSWORD, PASSWORD, {
      ip: '192.0.2.1', userAgent: 'Synthetic lock-order test',
    });
    await Promise.race([reached, activation]);
    // The invitation lock statement precedes the site lock statement.
    assert.deepEqual(order, ['invitation', 'site']);
    const schema = (await probe.get('SELECT current_schema() AS schema')).schema;
    // While blocked on the site row, the backend already holds the invitation
    // row lock: activation still follows the invitation→site order.
    await waitForBlocked(probe, schema, { blockedBy: peerPid, holds: ['invitations'] });

    releaseSite();
    await holder;
    const session = await activation;
    assert.ok(session);
    // The invitation was used, not revoked, and the membership landed with the
    // invited role.
    assert.ok((await db.get('SELECT used_at FROM invitations WHERE id = ?', pending)).used_at);
    const member = await db.get('SELECT role FROM site_members WHERE site_id = ? AND user_id = ?',
      site.id, (await db.get("SELECT id FROM users WHERE email = 'lock-order-activator@example.invalid'")).id);
    assert.equal(member.role, 'editor');
  });

// ---------------------------------------------------------------------------
// Invitation-issuance race with deactivation. `createInvitation` and
// `reissueInvitation` serialize on the issuing account's user row — the same
// first lock `deactivateAccount` takes — and recheck authority after the lock,
// so a pending invitation minted by a disabled account cannot survive the
// deactivation that won the race. The deterministic serialized-driver tests
// below pin the two commit orders; the PostgreSQL tests pin the blocking
// behavior itself with a real second connection.
// ---------------------------------------------------------------------------

test('a disabled user loses invitation authority even with a live permission row', async t => {
  const db = await fixture(t);
  const user = await createUser(db, { email: 'authority@example.invalid' });
  await permissionGrant(db, user.id);
  assert.equal(await canManageInvitations(db, user.id), true);
  await db.run('UPDATE users SET disabled_at = ? WHERE id = ?', new Date().toISOString(), user.id);
  assert.equal(await canManageInvitations(db, user.id), false);
});

test('an invitation committed before deactivation wins the user lock and is revoked by it', async t => {
  useInvitationsOpen(t);
  const db = await fixture(t);
  const actor = await createUser(db, { email: 'issuer-first@example.invalid' });
  await permissionGrant(db, actor.id);
  const invitation = await createInvitation(db, 'invitee-first@example.invalid', actor.id, {
    mailer: async () => {}, publicUrl: INVITE_PUBLIC_URL,
  });
  assert.ok(invitation.id);
  const result = await deactivateAccount(db, actor.email);
  assert.equal(result.changed, true);
  assert.equal(result.invitations_revoked, 1);
  assert.ok((await db.get('SELECT revoked_at FROM invitations WHERE id = ?', invitation.id)).revoked_at);
});

test('after deactivation commits the post-lock authority recheck refuses creation with FORBIDDEN', async t => {
  useInvitationsOpen(t);
  const db = await fixture(t);
  const actor = await createUser(db, { email: 'issuer-after@example.invalid' });
  await permissionGrant(db, actor.id);
  await deactivateAccount(db, actor.email);
  await t.assert.rejects(createInvitation(db, 'invitee-after@example.invalid', actor.id, {
    mailer: async () => {}, publicUrl: INVITE_PUBLIC_URL,
  }), { status: 403, code: 'FORBIDDEN' });
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM invitations'), 0);
});

test('a deactivated creator cannot reissue and no replacement invitation is minted', async t => {
  useInvitationsOpen(t);
  const db = await fixture(t);
  const creator = await createUser(db, { email: 'reissue-creator@example.invalid' });
  await permissionGrant(db, creator.id);
  const pending = await addInvitation(db, { createdBy: creator.id, email: 'reissue-invitee@example.invalid' });
  await deactivateAccount(db, creator.email);
  await t.assert.rejects(reissueInvitation(db, 'reissue-invitee@example.invalid', {
    mailer: async () => {}, publicUrl: INVITE_PUBLIC_URL,
  }), { status: 404, code: 'INVITATION_NOT_FOUND' });
  // The revoked previous invitation is the only row: the refusal minted nothing.
  const rows = await db.all('SELECT id, revoked_at FROM invitations WHERE email = ?', 'reissue-invitee@example.invalid');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, pending);
  assert.ok(rows[0].revoked_at);
});

test('retry cannot resurrect a revoked or used invitation', async t => {
  const db = await fixture(t);
  const creator = await createUser(db, { email: 'retry-creator@example.invalid' });
  const revoked = await addInvitation(db, { createdBy: creator.id, email: 'retry-revoked@example.invalid' });
  await db.run('UPDATE invitations SET revoked_at = ? WHERE id = ?', new Date().toISOString(), revoked);
  const used = await addInvitation(db, { createdBy: creator.id, email: 'retry-used@example.invalid', used: true });
  const options = { mailer: async () => {}, publicUrl: INVITE_PUBLIC_URL };
  await t.assert.rejects(retryInvitation(db, revoked, options), { status: 404, code: 'INVITATION_NOT_FOUND' });
  await t.assert.rejects(retryInvitation(db, 'retry-used@example.invalid', options), { status: 404, code: 'INVITATION_NOT_FOUND' });
  // Neither attempt minted a row or claimed delivery on the dead invitations.
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM invitations'), 2);
  assert.equal((await db.get('SELECT delivery_attempts FROM invitations WHERE id = ?', revoked)).delivery_attempts, 0);
  assert.equal((await db.get('SELECT delivery_attempts FROM invitations WHERE id = ?', used)).delivery_attempts, 0);
});

// Holds the first `UPDATE users SET id = id` statement of a transaction — the
// user row lock `deactivateAccount` takes — until the caller releases it, and
// reports the backend pid that owns the lock.
function holdUserLock(connection, intercept) {
  let remaining = 1;
  return {
    transaction: fn => connection.transaction(tx => fn({
      ...tx,
      get: (sql, ...params) => {
        if (sql.trimStart().startsWith('UPDATE users SET id = id') && remaining > 0) {
          remaining -= 1;
          return intercept(tx, () => tx.get(sql, ...params));
        }
        return tx.get(sql, ...params);
      },
    })),
  };
}

const holdDeactivation = (connection, { notifyLocked, release }) => holdUserLock(connection, async (tx, run) => {
  const result = await run();
  const [{ pid }] = await tx.all('SELECT pg_backend_pid() AS pid');
  notifyLocked(pid);
  await release;
  return result;
});

test('creation is serialized on the actor user row on PostgreSQL: it blocks on deactivation and is refused after it commits',
  { skip: !isPg, timeout: 30000 }, async t => {
    useInvitationsOpen(t);
    const { db, reopen, close } = await openTestDb();
    const peer = await reopen();
    const probe = await reopen();
    t.after(async () => { await probe.close(); await peer.close(); await close(); });
    const actor = await createUser(db, { email: 'pg-issuer@example.invalid' });
    await permissionGrant(db, actor.id);

    const { promise: locked, resolve: notifyLocked } = Promise.withResolvers();
    const { promise: release, resolve: releaseUser } = Promise.withResolvers();
    t.signal.addEventListener('abort', releaseUser, { once: true });
    // Deactivation acquires the actor's user row lock and holds it, so the
    // concurrent creation is forced to reach the same row lock before the
    // deactivation commits — the exact serialization the fix relies on.
    const deactivation = deactivateAccount(holdDeactivation(db, { notifyLocked, release }), actor.email, 'Race');
    const deactivationPid = await Promise.race([locked, deactivation]);

    const creation = createInvitation(peer, 'pg-invitee@example.invalid', actor.id, {
      mailer: async () => {}, publicUrl: INVITE_PUBLIC_URL,
    });
    const schema = (await probe.get('SELECT current_schema() AS schema')).schema;
    // While blocked on the user row, the creation backend holds the users
    // relation lock and nothing on invitations: the user lock is first.
    await waitForBlocked(probe, schema, { blockedBy: deactivationPid, holds: ['users'], without: ['invitations'] });

    releaseUser();
    const settled = await Promise.allSettled([deactivation, creation]);
    // No deadlock: both transactions complete, exactly one outcome each.
    assert.equal(settled[0].status, 'fulfilled');
    assert.equal(settled[0].value.changed, true);
    // The post-lock authority recheck sees the committed deactivation.
    assert.equal(settled[1].status, 'rejected');
    assert.equal(settled[1].reason.code, 'FORBIDDEN');
    assert.equal(settled[1].reason.status, 403);
    // The disabled issuer kept no pending invitation.
    assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM invitations WHERE created_by = ?', actor.id), 0);
    assert.equal(await count(db, "SELECT COUNT(*) AS total FROM invitations WHERE email = 'pg-invitee@example.invalid' AND used_at IS NULL AND revoked_at IS NULL"), 0);
  });

test('reissue is serialized on the original creator user row on PostgreSQL: it blocks and refuses after deactivation commits',
  { skip: !isPg, timeout: 30000 }, async t => {
    useInvitationsOpen(t);
    const { db, reopen, close } = await openTestDb();
    const peer = await reopen();
    const probe = await reopen();
    t.after(async () => { await probe.close(); await peer.close(); await close(); });
    const creator = await createUser(db, { email: 'pg-reissuer@example.invalid' });
    await permissionGrant(db, creator.id);
    const pending = await addInvitation(db, {
      createdBy: creator.id, email: 'pg-reissue-invitee@example.invalid',
    });

    const { promise: locked, resolve: notifyLocked } = Promise.withResolvers();
    const { promise: release, resolve: releaseUser } = Promise.withResolvers();
    t.signal.addEventListener('abort', releaseUser, { once: true });
    // The previous invitation is still pending while deactivation holds the
    // creator's user row lock: the reissue passes its outside read, then must
    // block on the same user row before touching any invitation.
    const deactivation = deactivateAccount(holdDeactivation(db, { notifyLocked, release }), creator.email, 'Race');
    const deactivationPid = await Promise.race([locked, deactivation]);

    const reissue = reissueInvitation(peer, 'pg-reissue-invitee@example.invalid', {
      mailer: async () => {}, publicUrl: INVITE_PUBLIC_URL,
    });
    const schema = (await probe.get('SELECT current_schema() AS schema')).schema;
    await waitForBlocked(probe, schema, { blockedBy: deactivationPid, holds: ['users'], without: ['invitations'] });

    releaseUser();
    const settled = await Promise.allSettled([deactivation, reissue]);
    assert.equal(settled[0].status, 'fulfilled');
    assert.equal(settled[0].value.changed, true);
    // Deactivation revoked the previous invitation; the blocked reissue must
    // refuse and must not mint a replacement for the disabled creator.
    assert.equal(settled[1].status, 'rejected');
    assert.equal(settled[1].reason.code, 'INVITATION_NOT_FOUND');
    assert.equal(settled[1].reason.status, 404);
    assert.ok((await db.get('SELECT revoked_at FROM invitations WHERE id = ?', pending)).revoked_at);
    assert.equal(await count(db, "SELECT COUNT(*) AS total FROM invitations WHERE email = 'pg-reissue-invitee@example.invalid' AND used_at IS NULL AND revoked_at IS NULL"), 0);
  });

test('demo accounts are refused with DEMO_ACCOUNT and stay untouched', async t => {
  const db = await fixture(t);
  const demo = await createUser(db, { email: 'demo@example.invalid', demo: true });
  const site = await createSite(db, 'LC-08');
  await addMember(db, site.id, demo.id, 'editor');

  await t.assert.rejects(deactivateAccount(db, demo.email), { status: 403, code: 'DEMO_ACCOUNT' });
  await t.assert.rejects(reactivateAccount(db, demo.email), { status: 403, code: 'DEMO_ACCOUNT' });
  assert.equal((await db.get('SELECT disabled_at FROM users WHERE id = ?', demo.id)).disabled_at, null);
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM site_members WHERE user_id = ?', demo.id), 1);
  assert.equal(await count(db, "SELECT COUNT(*) AS total FROM auth_events WHERE event LIKE 'account.%'"), 0);
});

test('an unknown email fails with USER_NOT_FOUND and one failure event per attempt', async t => {
  const db = await fixture(t);
  await t.assert.rejects(deactivateAccount(db, 'ghost@example.invalid', 'Nope'), { status: 404, code: 'USER_NOT_FOUND' });
  await t.assert.rejects(reactivateAccount(db, 'ghost@example.invalid'), { status: 404, code: 'USER_NOT_FOUND' });
  const events = await db.all("SELECT event, outcome, user_id, detail_json FROM auth_events WHERE event LIKE 'account.%'");
  assert.equal(events.length, 2);
  assert.deepEqual(events.map(row => row.event).sort(), ['account.deactivate', 'account.reactivate']);
  for (const event of events) {
    assert.equal(event.outcome, 'failure');
    assert.equal(event.user_id, null);
    assert.deepEqual(JSON.parse(event.detail_json), { source: 'cli', code: 'USER_NOT_FOUND' });
  }
});

test('a session minted just before deactivation cannot authenticate after commit', async t => {
  const db = await fixture(t);
  const user = await createUser(db, { email: 'stale@example.invalid' });
  const { token } = await signIn(db, user.email);
  await t.assert.doesNotReject(authWith(db, token));
  await deactivateAccount(db, user.email);
  await t.assert.rejects(authWith(db, token), { code: 'AUTH_REQUIRED' });
  await reactivateAccount(db, user.email);
  await t.assert.rejects(authWith(db, token), { code: 'AUTH_REQUIRED' });
});

test('reactivation does not restore a revoked invitation, membership or module override', async t => {
  const db = await fixture(t);
  const user = await createUser(db, { email: 'norestore@example.invalid' });
  const site = await createSite(db, 'LC-09');
  await addMember(db, site.id, user.id, 'editor');
  await moduleGrant(db, site.id, user.id, 'tasks', 0);
  const pending = await addInvitation(db, { createdBy: user.id, email: 'norestore-pending@example.invalid' });
  const used = await addInvitation(db, { createdBy: user.id, email: 'norestore-used@example.invalid', used: true });

  await deactivateAccount(db, user.email);
  assert.ok((await db.get('SELECT revoked_at FROM invitations WHERE id = ?', pending)).revoked_at);
  // Used invitations are history and are never touched.
  assert.equal((await db.get('SELECT revoked_at FROM invitations WHERE id = ?', used)).revoked_at, null);

  await reactivateAccount(db, user.email);
  assert.ok((await db.get('SELECT revoked_at FROM invitations WHERE id = ?', pending)).revoked_at);
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM site_members WHERE user_id = ?', user.id), 0);
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM member_module_access WHERE user_id = ?', user.id), 0);
  assert.equal((await db.get('SELECT revoked_at FROM invitations WHERE id = ?', used)).revoked_at, null);
});

test('the audit reason is bounded to 200 chars with no newlines', async t => {
  const db = await fixture(t);
  const user = await createUser(db, { email: 'reason@example.invalid' });
  const long = `${'x'.repeat(300)}\nsecond line`;
  await deactivateAccount(db, user.email, long);
  const event = await db.get(
    "SELECT detail_json FROM auth_events WHERE event = 'account.deactivate' AND outcome = 'success'");
  const detail = JSON.parse(event.detail_json);
  assert.equal(detail.reason.length, 200);
  assert.ok(!detail.reason.includes('\n'));
  assert.ok(!event.detail_json.includes('second line'));
});

// ---------------------------------------------------------------------------
// Access-grant race with deactivation. `createSiteForUser`, `setMember`, the
// role-mutation helpers, `saveModuleAccess` and the site-settings writers all
// acquire the actor's user row lock first — the same first lock
// `deactivateAccount` takes — and recheck authority after the lock, so a
// mutation that lost the race to a deactivation cannot commit a surviving
// grant. The serialized tests below pin both commit orders; the PostgreSQL
// tests pin the blocking behavior itself with a real second connection.
// ---------------------------------------------------------------------------

test('a deactivated account cannot create a site: refused with FORBIDDEN and nothing survives', async t => {
  const db = await fixture(t);
  const actor = await createUser(db, { email: 'site-race-deactivated@example.invalid' });
  const coOwner = await createUser(db, { email: 'site-race-deactivated-coowner@example.invalid' });
  const site = await createSite(db, 'LC-SR1');
  await addMember(db, site.id, actor.id, 'owner');
  await addMember(db, site.id, coOwner.id, 'owner');
  await deactivateAccount(db, actor.email);
  await t.assert.rejects(
    createSiteForUser(db, { code: 'LC-SR1-NEW', name: 'Race site' }, actor, { demoSandbox: false }),
    { status: 403, code: 'FORBIDDEN' });
  // The refused creation left no site and no membership behind.
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM sites'), 1);
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM site_members WHERE user_id = ?', actor.id), 0);
});

test('a site created just before deactivation is refused by the last-owner guard and no disabled owner remains', async t => {
  const db = await fixture(t);
  const actor = await createUser(db, { email: 'site-race-first@example.invalid' });
  const coOwner = await createUser(db, { email: 'site-race-first-coowner@example.invalid' });
  const existing = await createSite(db, 'LC-SR2');
  await addMember(db, existing.id, actor.id, 'owner');
  await addMember(db, existing.id, coOwner.id, 'owner');
  const created = await createSiteForUser(db, { code: 'LC-SR2-NEW', name: 'Race site' }, actor, { demoSandbox: false });
  assert.ok(created.id);
  assert.equal((await db.get('SELECT role FROM site_members WHERE site_id = ? AND user_id = ?', created.id, actor.id)).role, 'owner');
  // The creation won the race: deactivation refuses instead of leaving the
  // just-created site owned by a disabled account, and the account stays enabled.
  await t.assert.rejects(deactivateAccount(db, actor.email), { status: 409, code: 'LAST_OWNER' });
  assert.equal((await db.get('SELECT disabled_at FROM users WHERE id = ?', actor.id)).disabled_at, null);
  assert.equal((await db.get('SELECT role FROM site_members WHERE site_id = ? AND user_id = ?', created.id, actor.id)).role, 'owner');
});

test('a membership grant committed before the actor deactivation wins the actor lock and survives it', async t => {
  const db = await fixture(t);
  const actor = await createUser(db, { email: 'grant-first@example.invalid' });
  const coOwner = await createUser(db, { email: 'grant-first-coowner@example.invalid' });
  const target = await createUser(db, { email: 'grant-first-target@example.invalid' });
  const site = await createSite(db, 'LC-SR3');
  await addMember(db, site.id, actor.id, 'owner');
  await addMember(db, site.id, coOwner.id, 'owner');
  await setMember(db, site.id, { user_id: target.id, role: 'editor' }, actor);
  const result = await deactivateAccount(db, actor.email);
  assert.equal(result.changed, true);
  assert.equal(result.memberships_removed, 1);
  // The grant was committed while the actor was enabled: it stands. Only the
  // actor's own access is revoked.
  assert.equal((await db.get('SELECT role FROM site_members WHERE site_id = ? AND user_id = ?', site.id, target.id)).role, 'editor');
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM site_members WHERE user_id = ?', actor.id), 0);
});

test('a disabled actor cannot grant a membership: setMember refuses with FORBIDDEN', async t => {
  const db = await fixture(t);
  const actor = await createUser(db, { email: 'member-disabled-actor@example.invalid' });
  const coOwner = await createUser(db, { email: 'member-disabled-coowner@example.invalid' });
  const target = await createUser(db, { email: 'member-disabled-target@example.invalid' });
  const site = await createSite(db, 'LC-SR4');
  await addMember(db, site.id, actor.id, 'owner');
  await addMember(db, site.id, coOwner.id, 'owner');
  await deactivateAccount(db, actor.email);
  await t.assert.rejects(setMember(db, site.id, { user_id: target.id, role: 'editor' }, actor),
    { status: 403, code: 'FORBIDDEN' });
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM site_members WHERE user_id = ?', target.id), 0);
});

test('a disabled actor cannot assign a role or store a permission override', async t => {
  const db = await fixture(t);
  const actor = await createUser(db, { email: 'roles-disabled-actor@example.invalid' });
  const coOwner = await createUser(db, { email: 'roles-disabled-coowner@example.invalid' });
  const target = await createUser(db, { email: 'roles-disabled-target@example.invalid' });
  const site = await createSite(db, 'LC-SR5');
  await addMember(db, site.id, actor.id, 'owner');
  await addMember(db, site.id, coOwner.id, 'owner');
  await deactivateAccount(db, actor.email);
  await t.assert.rejects(assignRole(db, site.id, { user_id: target.id, role: 'editor' }, actor),
    { status: 403, code: 'FORBIDDEN' });
  await t.assert.rejects(setOverride(db, site.id, { user_id: target.id, permission: 'tasks', effect: 'allow' }, actor),
    { status: 403, code: 'FORBIDDEN' });
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM site_role_assignments WHERE user_id = ?', target.id), 0);
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM site_permission_overrides WHERE user_id = ?', target.id), 0);
});

test('a disabled actor cannot change module access: saveModuleAccess refuses with FORBIDDEN', async t => {
  const db = await fixture(t);
  const actor = await createUser(db, { email: 'modules-disabled-actor@example.invalid' });
  const coOwner = await createUser(db, { email: 'modules-disabled-coowner@example.invalid' });
  const target = await createUser(db, { email: 'modules-disabled-target@example.invalid' });
  const site = await createSite(db, 'LC-SR6');
  await addMember(db, site.id, actor.id, 'owner');
  await addMember(db, site.id, coOwner.id, 'owner');
  await deactivateAccount(db, actor.email);
  await t.assert.rejects(
    saveModuleAccess(db, { siteId: site.id, memberId: target.id, module: 'tasks', allowed: true }, actor),
    { status: 403, code: 'FORBIDDEN' });
  assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM member_module_access WHERE user_id = ?', target.id), 0);
});

test('a disabled actor cannot update site settings or the module preset', async t => {
  const db = await fixture(t);
  const actor = await createUser(db, { email: 'settings-disabled-actor@example.invalid' });
  const coOwner = await createUser(db, { email: 'settings-disabled-coowner@example.invalid' });
  const site = await createSite(db, 'LC-SR7');
  await addMember(db, site.id, actor.id, 'owner');
  await addMember(db, site.id, coOwner.id, 'owner');
  const before = await db.get('SELECT time_zone, module_preset FROM sites WHERE id = ?', site.id);
  await deactivateAccount(db, actor.email);
  await t.assert.rejects(updateSite(db, site.id, { time_zone: 'Europe/London' }, actor),
    { status: 403, code: 'FORBIDDEN' });
  await t.assert.rejects(updateModulePreset(db, site.id, { preset: 'minimal' }, actor),
    { status: 403, code: 'FORBIDDEN' });
  const after = await db.get('SELECT time_zone, module_preset FROM sites WHERE id = ?', site.id);
  assert.equal(after.time_zone, before.time_zone);
  assert.equal(after.module_preset, before.module_preset);
});

test('site creation is serialized on the actor user row on PostgreSQL: it blocks on deactivation and is refused after it commits',
  { skip: !isPg, timeout: 30000 }, async t => {
    const { db, reopen, close } = await openTestDb();
    const peer = await reopen();
    const probe = await reopen();
    t.after(async () => { await probe.close(); await peer.close(); await close(); });
    const actor = await createUser(db, { email: 'pg-site-race@example.invalid' });
    const coOwner = await createUser(db, { email: 'pg-site-race-coowner@example.invalid' });
    const site = await createSite(db, 'LC-SR8');
    await addMember(db, site.id, actor.id, 'owner');
    await addMember(db, site.id, coOwner.id, 'owner');

    const { promise: locked, resolve: notifyLocked } = Promise.withResolvers();
    const { promise: release, resolve: releaseUser } = Promise.withResolvers();
    t.signal.addEventListener('abort', releaseUser, { once: true });
    // Deactivation acquires the actor's user row lock and holds it, so the
    // concurrent creation is forced to reach the same row lock before the
    // deactivation commits — the exact serialization the fix relies on.
    const deactivation = deactivateAccount(holdDeactivation(db, { notifyLocked, release }), actor.email, 'Race');
    const deactivationPid = await Promise.race([locked, deactivation]);

    const creation = createSiteForUser(peer, { code: 'LC-SR8-NEW', name: 'Race site' }, actor, { demoSandbox: false });
    const schema = (await probe.get('SELECT current_schema() AS schema')).schema;
    // While blocked on the user row, the creation backend holds the users
    // relation lock and nothing on sites: the user lock is the first lock.
    await waitForBlocked(probe, schema, { blockedBy: deactivationPid, holds: ['users'], without: ['sites'] });

    releaseUser();
    const settled = await Promise.allSettled([deactivation, creation]);
    // No deadlock: both transactions complete, exactly one outcome each.
    assert.equal(settled[0].status, 'fulfilled');
    assert.equal(settled[0].value.changed, true);
    // The post-lock recheck sees the committed deactivation.
    assert.equal(settled[1].status, 'rejected');
    assert.equal(settled[1].reason.code, 'FORBIDDEN');
    assert.equal(settled[1].reason.status, 403);
    // No site and no membership survived the refused creation.
    assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM sites'), 1);
    assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM site_members WHERE user_id = ?', actor.id), 0);
  });

test('a membership grant is serialized on the actor user row on PostgreSQL: it blocks on deactivation and cannot grant to another user',
  { skip: !isPg, timeout: 30000 }, async t => {
    const { db, reopen, close } = await openTestDb();
    const peer = await reopen();
    const probe = await reopen();
    t.after(async () => { await probe.close(); await peer.close(); await close(); });
    const actor = await createUser(db, { email: 'pg-grant-race@example.invalid' });
    const coOwner = await createUser(db, { email: 'pg-grant-race-coowner@example.invalid' });
    const target = await createUser(db, { email: 'pg-grant-race-target@example.invalid' });
    const site = await createSite(db, 'LC-SR9');
    await addMember(db, site.id, actor.id, 'owner');
    await addMember(db, site.id, coOwner.id, 'owner');

    const { promise: locked, resolve: notifyLocked } = Promise.withResolvers();
    const { promise: release, resolve: releaseUser } = Promise.withResolvers();
    t.signal.addEventListener('abort', releaseUser, { once: true });
    const deactivation = deactivateAccount(holdDeactivation(db, { notifyLocked, release }), actor.email, 'Race');
    const deactivationPid = await Promise.race([locked, deactivation]);

    const grant = setMember(peer, site.id, { user_id: target.id, role: 'editor' }, actor);
    const schema = (await probe.get('SELECT current_schema() AS schema')).schema;
    await waitForBlocked(probe, schema, { blockedBy: deactivationPid, holds: ['users'], without: ['sites'] });

    releaseUser();
    const settled = await Promise.allSettled([deactivation, grant]);
    assert.equal(settled[0].status, 'fulfilled');
    assert.equal(settled[0].value.changed, true);
    // The blocked grant rechecks after the deactivation commits and refuses:
    // no membership for the other user survives.
    assert.equal(settled[1].status, 'rejected');
    assert.equal(settled[1].reason.code, 'FORBIDDEN');
    assert.equal(settled[1].reason.status, 403);
    assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM site_members WHERE user_id = ?', target.id), 0);
  });

test('a module-access grant is serialized on the actor user row on PostgreSQL: it blocks on deactivation and cannot grant to another user',
  { skip: !isPg, timeout: 30000 }, async t => {
    const { db, reopen, close } = await openTestDb();
    const peer = await reopen();
    const probe = await reopen();
    t.after(async () => { await probe.close(); await peer.close(); await close(); });
    const actor = await createUser(db, { email: 'pg-module-race@example.invalid' });
    const coOwner = await createUser(db, { email: 'pg-module-race-coowner@example.invalid' });
    const target = await createUser(db, { email: 'pg-module-race-target@example.invalid' });
    const site = await createSite(db, 'LC-SR10');
    await addMember(db, site.id, actor.id, 'owner');
    await addMember(db, site.id, coOwner.id, 'owner');

    const { promise: locked, resolve: notifyLocked } = Promise.withResolvers();
    const { promise: release, resolve: releaseUser } = Promise.withResolvers();
    t.signal.addEventListener('abort', releaseUser, { once: true });
    const deactivation = deactivateAccount(holdDeactivation(db, { notifyLocked, release }), actor.email, 'Race');
    const deactivationPid = await Promise.race([locked, deactivation]);

    const grant = saveModuleAccess(peer, { siteId: site.id, memberId: target.id, module: 'tasks', allowed: true }, actor);
    const schema = (await probe.get('SELECT current_schema() AS schema')).schema;
    await waitForBlocked(probe, schema, { blockedBy: deactivationPid, holds: ['users'], without: ['sites'] });

    releaseUser();
    const settled = await Promise.allSettled([deactivation, grant]);
    assert.equal(settled[0].status, 'fulfilled');
    assert.equal(settled[0].value.changed, true);
    assert.equal(settled[1].status, 'rejected');
    assert.equal(settled[1].reason.code, 'FORBIDDEN');
    assert.equal(settled[1].reason.status, 403);
    assert.equal(await count(db, 'SELECT COUNT(*) AS total FROM member_module_access WHERE user_id = ?', target.id), 0);
  });
