import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { isPg, openTestDb } from './helpers/db.mjs';
import { deactivateAccount, reactivateAccount } from '../server/admin.mjs';
import { authenticate, createLoginLimiter, hashPassword, login, tokenHash } from '../server/auth.mjs';
import { readPasswordReset } from '../server/signup.mjs';

const PASSWORD = 'Synthetic-lifecycle-1!';
const RESET_TOKEN = 'reset-token-abcdefghijklmnopqrstuvwxyz12345';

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

const addInvitation = (db, { createdBy, email, used = false } = {}) => {
  const id = randomUUID();
  return db.run(
    `INSERT INTO invitations (id, email, token_hash, created_by, created_at, expires_at, used_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`,
  id, email, tokenHash(id), createdBy, new Date().toISOString(),
  new Date(Date.now() + 86400000).toISOString(), used ? new Date().toISOString() : null)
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
