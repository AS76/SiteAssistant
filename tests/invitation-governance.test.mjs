// Invitation governance ledger module tests (slice 2, F-04).
// Negative proofs over the state machine and the ledger guarantees:
// wrong-status transitions, approval evidence, the emission gate
// (INVITATION_NOT_APPROVED), event-trail integrity (version uniqueness,
// append-only), head identity immutability, the access-expiry sweep,
// HMAC pseudonymisation and ledger survival past the invitations
// retention purge. The driver loop follows invitation-ledger-schema.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { translatePlaceholders } from '../server/storage/pg.mjs';
import { openSqliteTestDb, openTestDb, isPg } from './helpers/db.mjs';
import { migrate } from '../server/migrations/index.mjs';
import { RepositoryError } from '../server/repository.mjs';
import * as governance from '../server/invitation-governance.mjs';

// Key material for the subject-email HMAC, per the module contract:
// INVITATION_LEDGER_HMAC_KEY_<KEYID>, 32 or 64 hex characters.
process.env.INVITATION_LEDGER_HMAC_KEY_keyA = 'ab'.repeat(32);
process.env.INVITATION_LEDGER_HMAC_KEY_keyB = 'cd'.repeat(32);

const PAST = '2020-01-01T00:00:00.000Z';
const FUTURE = '2099-01-01T00:00:00.000Z';
let emailSeq = 0;
const freshEmail = () => `lead.${++emailSeq}@example.invalid`;
// approval_ref is globally unique (migration 128), so every approval in
// this suite needs its own ref; the first one stays 'approval-1'.
let approvalSeq = 0;
const freshApprovalRef = () => `approval-${++approvalSeq}`;

async function expectError(promise, { code, message } = {}) {
  let caught;
  try { await promise; } catch (error) { caught = error; }
  assert.ok(caught, 'expected the call to be rejected');
  if (code) {
    assert.ok(caught instanceof RepositoryError, `expected a RepositoryError, got: ${caught}`);
    assert.equal(caught.code, code);
  }
  if (message) assert.match(String(caught.message ?? ''), message);
  return caught;
}

const createRequest = (db, overrides = {}) => governance.createInvitationRequest(db, {
  email: freshEmail(),
  requester_ref: 'owner-1',
  subject_organisation: 'Synthetic organisation',
  purpose: 'Synthetic purpose',
  ...overrides,
});

async function flowToApproved(db, approvalRef = freshApprovalRef()) {
  const created = await createRequest(db);
  await governance.verifyInvitationRequest(db, created.id);
  await governance.approveInvitationRequest(db, created.id, {
    approver_ref: 'approver-1',
    approval_ref: approvalRef,
  });
  return created.id;
}

async function flowToActivated(db, accessExpiresAt) {
  const id = await flowToApproved(db);
  await governance.issueInvitationRequest(db, id);
  await governance.recordActivationInvitationRequest(db, id, { access_expires_at: accessExpiresAt });
  return id;
}

const rowOf = (db, id) => db.get('SELECT * FROM invitation_requests WHERE id = ?', id);
const eventsOf = (db, id) => governance.listInvitationRequestEvents(db, id);

// Expire the approval window of an approved row: approved_at and
// approval_valid_until are updatable (non-identity) columns, so a test can
// rewind the clock without touching the module.
const expireApprovalWindow = (db, id) => db.run(
  'UPDATE invitation_requests SET approved_at = ?, approval_valid_until = ? WHERE id = ?',
  PAST, '2020-01-02T00:00:00.000Z', id);

async function temporaryPGlite(t) {
  const pg = new PGlite();
  t.after(() => pg.close());
  await pg.exec('CREATE SCHEMA migration_test; SET search_path TO migration_test;');
  const adapt = connection => ({
    exec: sql => connection.exec(sql),
    get: async (sql, ...params) => (await connection.query(translatePlaceholders(sql), params)).rows[0],
    all: async (sql, ...params) => (await connection.query(translatePlaceholders(sql), params)).rows,
    run: (sql, ...params) => connection.query(translatePlaceholders(sql), params),
  });
  return { db: { ...adapt(pg), transaction: fn => pg.transaction(tx => fn(adapt(tx))) }, pg };
}

for (const driver of ['sqlite', 'pg']) {
  test(`invitation governance module ${driver}`, async t => {
    let db;
    if (driver === 'sqlite') {
      const database = await openSqliteTestDb();
      db = database.db;
      t.after(() => database.close());
    } else if (isPg) {
      const database = await openTestDb();
      db = database.db;
      t.after(() => database.close());
    } else {
      const database = await temporaryPGlite(t);
      db = database.db;
      await migrate(db, { driver: 'pg', demoSandbox: false });
    }

    // Each driver gets a fresh database, so its first approval is approval-1.
    approvalSeq = 0;
    await t.test('the full flow records one event per transition with contiguous versions', async () => {
      const id = await flowToActivated(db, FUTURE);
      const row = await rowOf(db, id);
      assert.equal(row.status, 'activated');
      assert.equal(row.version, 5);
      assert.equal(row.approver_ref, 'approver-1');
      assert.equal(row.approval_ref, 'approval-1');
      assert.ok(new Date(row.approval_valid_until).getTime() > Date.now());
      assert.equal(new Date(row.access_expires_at).toISOString(), FUTURE);
      const events = await eventsOf(db, id);
      assert.deepEqual(events.map(event => [event.event, event.version]), [
        ['requested', 1], ['verified', 2], ['approved', 3], ['issued', 4], ['activated', 5],
      ]);
    });

    await t.test('transitions from the wrong status are rejected without writing', async () => {
      const requested = (await createRequest(db)).id;
      await expectError(governance.issueInvitationRequest(db, requested), { code: 'INVITATION_TRANSITION' });
      await expectError(governance.recordActivationInvitationRequest(db, requested), { code: 'INVITATION_TRANSITION' });
      await expectError(governance.suspendInvitationRequest(db, requested), { code: 'INVITATION_TRANSITION' });
      await expectError(governance.reinstateInvitationRequest(db, requested), { code: 'INVITATION_TRANSITION' });
      await expectError(governance.expireApprovalInvitationRequest(db, requested), { code: 'INVITATION_TRANSITION' });
      await expectError(governance.expireAccessInvitationRequest(db, requested), { code: 'INVITATION_TRANSITION' });

      const verified = (await createRequest(db)).id;
      await governance.verifyInvitationRequest(db, verified);
      await expectError(governance.verifyInvitationRequest(db, verified), { code: 'INVITATION_TRANSITION' });

      const approved = await flowToApproved(db);
      await expectError(governance.recordActivationInvitationRequest(db, approved), { code: 'INVITATION_TRANSITION' });
      await expectError(governance.suspendInvitationRequest(db, approved), { code: 'INVITATION_TRANSITION' });

      const activated = await flowToActivated(db, FUTURE);
      await expectError(governance.verifyInvitationRequest(db, activated), { code: 'INVITATION_TRANSITION' });
      await expectError(governance.reinstateInvitationRequest(db, activated), { code: 'INVITATION_TRANSITION' });

      const denied = (await createRequest(db)).id;
      await governance.denyInvitationRequest(db, denied, { reason: 'synthetic refusal' });
      await expectError(governance.verifyInvitationRequest(db, denied), { code: 'INVITATION_TRANSITION' });
      await expectError(governance.suspendInvitationRequest(db, denied), { code: 'INVITATION_TRANSITION' });

      // Rejected attempts rolled back: only the legitimate transitions remain.
      assert.equal((await rowOf(db, requested)).status, 'requested');
      assert.equal((await rowOf(db, verified)).status, 'verified');
      assert.equal((await rowOf(db, approved)).status, 'approved');
      assert.equal((await rowOf(db, activated)).status, 'activated');
      assert.equal((await rowOf(db, denied)).status, 'denied');
      assert.deepEqual((await eventsOf(db, requested)).map(event => event.event), ['requested']);
      assert.deepEqual((await eventsOf(db, denied)).map(event => event.event), ['requested', 'denied']);
    });

    await t.test('approval requires approver_ref and approval_ref', async () => {
      const id = (await createRequest(db)).id;
      await governance.verifyInvitationRequest(db, id);
      await expectError(governance.approveInvitationRequest(db, id), { code: 'VALIDATION_ERROR' });
      await expectError(governance.approveInvitationRequest(db, id, { approver_ref: 'approver-1' }), { code: 'VALIDATION_ERROR' });
      await expectError(governance.approveInvitationRequest(db, id, { approval_ref: 'approval-1' }), { code: 'VALIDATION_ERROR' });
      const row = await rowOf(db, id);
      assert.equal(row.status, 'verified');
      assert.equal(row.approver_ref, null);
      assert.equal(row.approval_ref, null);
      assert.equal(row.approved_at, null);
      assert.deepEqual((await eventsOf(db, id)).map(event => event.event), ['requested', 'verified']);
    });

    await t.test('an approval_ref already used by another request is refused without writing', async () => {
      const first = await flowToApproved(db);
      const firstRef = (await rowOf(db, first)).approval_ref;
      const second = (await createRequest(db)).id;
      await governance.verifyInvitationRequest(db, second);
      // The trimmed stored value is what collides.
      await expectError(governance.approveInvitationRequest(db, second, {
        approver_ref: 'approver-1',
        approval_ref: `  ${firstRef}  `,
      }), { code: 'APPROVAL_REF_IN_USE' });
      const rejected = await rowOf(db, second);
      assert.equal(rejected.status, 'verified');
      assert.equal(rejected.approver_ref, null);
      assert.equal(rejected.approval_ref, null);
      assert.equal(rejected.approved_at, null);
      assert.deepEqual((await eventsOf(db, second)).map(event => event.event), ['requested', 'verified']);
      // approver_ref stays free text: the same approver with a fresh
      // approval_ref approves fine.
      await governance.approveInvitationRequest(db, second, {
        approver_ref: 'approver-1',
        approval_ref: freshApprovalRef(),
      });
      assert.equal((await rowOf(db, second)).status, 'approved');
      // No case-folding: a differently-cased ref is a different ref.
      const third = (await createRequest(db)).id;
      await governance.verifyInvitationRequest(db, third);
      await governance.approveInvitationRequest(db, third, {
        approver_ref: 'approver-2',
        approval_ref: firstRef.toUpperCase(),
      });
      assert.equal((await rowOf(db, third)).approval_ref, firstRef.toUpperCase());
      // Multiple NULL approval_ref values coexist (unapproved requests).
      const pending = [(await createRequest(db)).id, (await createRequest(db)).id];
      for (const pendingId of pending) assert.equal((await rowOf(db, pendingId)).approval_ref, null);
    });

    await t.test('re-approving the same request with its own ref keeps the transition error', async () => {
      const id = await flowToApproved(db);
      const ownRef = (await rowOf(db, id)).approval_ref;
      await expectError(governance.approveInvitationRequest(db, id, {
        approver_ref: 'approver-1',
        approval_ref: ownRef,
      }), { code: 'INVITATION_TRANSITION' });
      assert.equal((await rowOf(db, id)).status, 'approved');
    });

    if (driver === 'sqlite') {
      await t.test('two simultaneous approvals with the same ref produce one success and one conflict', async () => {
        const ref = freshApprovalRef();
        const contenders = [];
        for (let i = 0; i < 2; i++) {
          const contender = (await createRequest(db)).id;
          await governance.verifyInvitationRequest(db, contender);
          contenders.push(contender);
        }
        const results = await Promise.allSettled(contenders.map(id => governance.approveInvitationRequest(db, id, {
          approver_ref: 'approver-1',
          approval_ref: ref,
        })));
        const fulfilled = results.filter(result => result.status === 'fulfilled');
        const rejected = results.filter(result => result.status === 'rejected');
        assert.equal(fulfilled.length, 1);
        assert.equal(rejected.length, 1);
        assert.equal(rejected[0].reason.code, 'APPROVAL_REF_IN_USE');
        const owners = await db.all('SELECT id, status FROM invitation_requests WHERE approval_ref = ?', ref);
        assert.equal(owners.length, 1);
        assert.equal(owners[0].status, 'approved');
        const loser = contenders.find(id => id !== owners[0].id);
        assert.equal((await rowOf(db, loser)).status, 'verified');
      });
    }

    await t.test('issue is rejected from any status other than approved', async () => {
      const requested = (await createRequest(db)).id;
      await expectError(governance.issueInvitationRequest(db, requested), { code: 'INVITATION_TRANSITION' });
      const verified = (await createRequest(db)).id;
      await governance.verifyInvitationRequest(db, verified);
      await expectError(governance.issueInvitationRequest(db, verified), { code: 'INVITATION_TRANSITION' });
      const activated = await flowToActivated(db, FUTURE);
      await expectError(governance.issueInvitationRequest(db, activated), { code: 'INVITATION_TRANSITION' });
    });

    await t.test('an expired approval cannot be issued (INVITATION_NOT_APPROVED)', async () => {
      const id = await flowToApproved(db);
      await expireApprovalWindow(db, id);
      await expectError(governance.issueInvitationRequest(db, id), { code: 'INVITATION_NOT_APPROVED' });
      // The module can then close the approval explicitly; a terminal
      // request is also no longer issue-able.
      await governance.expireApprovalInvitationRequest(db, id);
      assert.equal((await rowOf(db, id)).status, 'expired');
      await expectError(governance.issueInvitationRequest(db, id), { code: 'INVITATION_TRANSITION' });
      // A still-valid approval cannot be force-expired.
      const valid = await flowToApproved(db);
      await expectError(governance.expireApprovalInvitationRequest(db, valid), { code: 'INVITATION_APPROVAL_NOT_EXPIRED' });
    });

    await t.test('event version duplicates are rejected (UNIQUE) and versions stay contiguous', async () => {
      const id = (await createRequest(db)).id;
      await governance.verifyInvitationRequest(db, id);
      const insertEvent = version => db.run(
        `INSERT INTO invitation_request_events
         (id, request_id, event, actor_kind, actor_ref, at, version)
         VALUES (?, ?, 'approved', 'user', 'u1', ?, ?)`,
        randomUUID(), id, PAST, version);
      await expectError(insertEvent(2), { message: /unique/i });
      await expectError(insertEvent(1), { message: /unique/i });
      assert.deepEqual((await eventsOf(db, id)).map(event => event.version), [1, 2]);
    });

    await t.test('the event trail is append-only', async () => {
      const id = (await createRequest(db)).id;
      const event = (await eventsOf(db, id))[0];
      await expectError(
        db.run('UPDATE invitation_request_events SET note = ? WHERE id = ?', 'rewrite', event.id),
        { message: /append-only/i });
      await expectError(
        db.run('DELETE FROM invitation_request_events WHERE id = ?', event.id),
        { message: /append-only/i });
      assert.ok(await db.get('SELECT id FROM invitation_request_events WHERE id = ?', event.id));
    });

    await t.test('head identity columns are immutable', async () => {
      const id = (await createRequest(db)).id;
      const attempts = [
        ['id', randomUUID()],
        ['requested_at', FUTURE],
        ['requester_kind', 'external_request'],
        ['requester_ref', 'someone-else'],
        ['subject_email_hmac', 'ab'.repeat(32)],
        ['hmac_key_id', 'keyB'],
        ['subject_organisation', 'Other organisation'],
        ['purpose', 'Other purpose'],
      ];
      for (const [column, value] of attempts) {
        await expectError(
          db.run(`UPDATE invitation_requests SET ${column} = ? WHERE id = ?`, value, id),
          { message: /identity/i });
      }
      const row = await rowOf(db, id);
      assert.equal(row.id, id);
      assert.equal(row.requester_ref, 'owner-1');
      assert.equal(row.requester_kind, 'owner_initiated');
      assert.equal(row.hmac_key_id, 'keyA');
    });

    await t.test('expire-due marks due accesses access_expired and is idempotent', async () => {
      const due = await flowToActivated(db, PAST);
      const notDue = await flowToActivated(db, FUTURE);
      const suspendedDue = await flowToActivated(db, PAST);
      await governance.suspendInvitationRequest(db, suspendedDue);
      const first = await governance.expireDueInvitationRequests(db);
      assert.equal(first.count, 2);
      assert.deepEqual([...first.expired].sort(), [due, suspendedDue].sort());
      assert.equal((await rowOf(db, due)).status, 'access_expired');
      assert.equal((await rowOf(db, suspendedDue)).status, 'access_expired');
      assert.equal((await rowOf(db, notDue)).status, 'activated');
      const lastEvent = (await eventsOf(db, due)).at(-1);
      assert.equal(lastEvent.event, 'access_expired');
      const second = await governance.expireDueInvitationRequests(db);
      assert.equal(second.count, 0);
      assert.deepEqual(second.expired, []);
      // A not-due access cannot be force-expired either.
      await expectError(governance.expireAccessInvitationRequest(db, notDue), { code: 'INVITATION_ACCESS_NOT_EXPIRED' });
    });

    await t.test('HMAC is deterministic, keyed and normalised; no clear email in rows', async () => {
      // The key ids this suite owns are the ones it configures below; other
      // suites sharing this process add their own id to the same environment,
      // so the assertion covers these two ids and their order, not the whole
      // environment. The default key stays keyA, proved by `defaulted` below.
      const configured = governance.hmacKeyIds();
      assert.ok(configured.includes('keyA') && configured.includes('keyB'));
      assert.deepEqual(configured.filter(id => id === 'keyA' || id === 'keyB'), ['keyA', 'keyB']);
      const email = freshEmail();
      const digest = governance.subjectEmailHmac(email, 'keyA');
      assert.equal(digest, governance.subjectEmailHmac(email, 'keyA'));
      assert.match(digest, /^[0-9a-f]{64}$/);
      assert.notEqual(digest, governance.subjectEmailHmac(email, 'keyB'));
      assert.equal(governance.subjectEmailHmac(`  ${email.toUpperCase()}  `, 'keyA'), digest);

      // Cross-key duplicate guard: the same email cannot hold two live
      // requests under different configured keys (key rotation safety).
      const first = await createRequest(db, { email, hmacKeyId: 'keyA' });
      await assert.rejects(
        () => createRequest(db, { email, hmacKeyId: 'keyB' }),
        error => error.code === 'INVITATION_REQUEST_EXISTS');

      // A distinct email still defaults to the first configured key.
      const defaulted = await createRequest(db);
      assert.equal((await rowOf(db, defaulted.id)).hmac_key_id, 'keyA');

      // Terminal status frees the subject: a new request under another key is
      // allowed (the ledger keeps the full history).
      await governance.denyInvitationRequest(db, first.id, { note: 'test' });
      const second = await createRequest(db, { email, hmacKeyId: 'keyB' });
      assert.equal((await rowOf(db, second.id)).hmac_key_id, 'keyB');
      assert.equal((await rowOf(db, second.id)).subject_email_hmac, governance.subjectEmailHmac(email, 'keyB'));

      const rows = [
        ...(await db.all('SELECT * FROM invitation_requests')),
        ...(await db.all('SELECT * FROM invitation_request_events')),
      ];
      assert.ok(rows.length >= 3);
      for (const ledgerRow of rows) {
        assert.ok(!JSON.stringify(ledgerRow).includes(email), `clear email ${email} leaked into a ledger row`);
        if (ledgerRow.subject_email_hmac !== undefined) {
          assert.match(String(ledgerRow.subject_email_hmac ?? ''), /^[0-9a-f]{64}$/);
        }
      }
    });

    await t.test('a retention DELETE on invitations leaves the ledger intact', async () => {
      const id = (await createRequest(db)).id;
      await governance.verifyInvitationRequest(db, id);
      const userId = randomUUID();
      await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
        VALUES (?, ?, ?, ?, ?, ?)`, userId, 'retention@example.invalid', 'Retention owner', 'synthetic', 'scrypt', PAST);
      await db.run(`INSERT INTO invitations (id, email, token_hash, created_by, created_at, expires_at, locale)
        VALUES (?, ?, ?, ?, ?, ?, 'en')`,
        randomUUID(), 'retention@example.invalid', 'synthetic-token-hash', userId, PAST, FUTURE);
      assert.equal(Number((await db.get('SELECT count(*) AS total FROM invitations')).total), 1);
      await db.run('DELETE FROM invitations');
      assert.equal(Number((await db.get('SELECT count(*) AS total FROM invitations')).total), 0);
      const row = await rowOf(db, id);
      assert.equal(row.status, 'verified');
      const events = await eventsOf(db, id);
      assert.deepEqual(events.map(event => event.event), ['requested', 'verified']);
      const totalEvents = await db.get('SELECT count(*) AS total FROM invitation_request_events WHERE request_id = ?', id);
      assert.equal(Number(totalEvents.total), 2);
    });
  });
}

describe('invitation governance issue eligibility gate', () => {
  for (const driver of ['sqlite', 'pg']) {
    test(`invitation governance issue eligibility gate ${driver}`, async t => {
      let db;
      if (driver === 'sqlite') {
        const database = await openSqliteTestDb();
        db = database.db;
        t.after(() => database.close());
      } else if (isPg) {
        const database = await openTestDb();
        db = database.db;
        t.after(() => database.close());
      } else {
        const database = await temporaryPGlite(t);
        db = database.db;
        await migrate(db, { driver: 'pg', demoSandbox: false });
      }

      approvalSeq = 0;
      // Approve a request created from `overrides` (email, site_id and
      // site_role included) through the standard create -> verify ->
      // approve flow.
      const approveRequest = async overrides => {
        const created = await createRequest(db, overrides);
        await governance.verifyInvitationRequest(db, created.id);
        await governance.approveInvitationRequest(db, created.id, {
          approver_ref: 'approver-1',
          approval_ref: freshApprovalRef(),
        });
        return created;
      };
      const seedSite = async () => {
        const siteId = randomUUID();
        await db.run('INSERT INTO sites (id, code, name, created_at) VALUES (?, ?, ?, ?)',
          siteId, randomUUID(), 'Synthetic site', '2026-01-01T00:00:00.000Z');
        return siteId;
      };

      await t.test('an approved request matching the email is returned with options.now inside the validity window', async () => {
        const email = 'gate.approved@example.invalid';
        const created = await approveRequest({ email });
        const row = await rowOf(db, created.id);
        // options.now is past approved_at but inside the validity window.
        const now = new Date(Date.parse(row.approved_at) + 60 * 1000);
        const result = await governance.assertApprovedForIssue(db, created.id, email, { now });
        assert.equal(result.id, created.id);
        assert.equal(result.status, 'approved');
        // The same call with an ISO string as options.now.
        const isoResult = await governance.assertApprovedForIssue(db, created.id, email, { now: row.approved_at });
        assert.equal(isoResult.id, created.id);
        // Without options the default reference time (Date.now) applies.
        const defaultResult = await governance.assertApprovedForIssue(db, created.id, email);
        assert.equal(defaultResult.id, created.id);
      });

      await t.test('the request site and role must match the issuing scope', async () => {
        const siteId = await seedSite();
        const email = 'gate.site@example.invalid';
        const created = await approveRequest({ email, site_id: siteId, site_role: 'owner' });
        // The matching scope passes.
        const result = await governance.assertApprovedForIssue(db, created.id, email, { siteId, siteRole: 'owner' });
        assert.equal(result.id, created.id);
        // A different site id is rejected.
        await expectError(governance.assertApprovedForIssue(db, created.id, email, { siteId: randomUUID(), siteRole: 'owner' }), { code: 'INVITATION_NOT_APPROVED' });
        // The request is bound to a site, so a null site is rejected.
        await expectError(governance.assertApprovedForIssue(db, created.id, email, { siteId: null, siteRole: 'owner' }), { code: 'INVITATION_NOT_APPROVED' });
        // A different site role is rejected.
        await expectError(governance.assertApprovedForIssue(db, created.id, email, { siteId, siteRole: 'editor' }), { code: 'INVITATION_NOT_APPROVED' });
        // A request without a site is rejected when a site scope is required.
        const global = await approveRequest({ email: 'gate.global@example.invalid' });
        await expectError(governance.assertApprovedForIssue(db, global.id, 'gate.global@example.invalid', { siteId, siteRole: 'owner' }), { code: 'INVITATION_NOT_APPROVED' });
      });

      await t.test('a request that is not approved is rejected', async () => {
        const requested = await createRequest(db, { email: 'gate.requested@example.invalid' });
        await expectError(governance.assertApprovedForIssue(db, requested.id, 'gate.requested@example.invalid'), { code: 'INVITATION_NOT_APPROVED' });
        const verified = await createRequest(db, { email: 'gate.verified@example.invalid' });
        await governance.verifyInvitationRequest(db, verified.id);
        await expectError(governance.assertApprovedForIssue(db, verified.id, 'gate.verified@example.invalid'), { code: 'INVITATION_NOT_APPROVED' });
      });

      await t.test('an expired approval is rejected', async () => {
        const email = 'gate.expired@example.invalid';
        const created = await approveRequest({ email });
        const row = await rowOf(db, created.id);
        // options.now beyond the validity window.
        await expectError(governance.assertApprovedForIssue(db, created.id, email, {
          now: new Date(Date.parse(row.approval_valid_until) + 1000),
        }), { code: 'INVITATION_NOT_APPROVED' });
        // The stored window rewound.
        await expireApprovalWindow(db, created.id);
        await expectError(governance.assertApprovedForIssue(db, created.id, email), { code: 'INVITATION_NOT_APPROVED' });
      });

      await t.test('a different subject email is rejected', async () => {
        const created = await approveRequest({ email: 'gate.email@example.invalid' });
        await expectError(governance.assertApprovedForIssue(db, created.id, 'other@example.invalid'), { code: 'INVITATION_NOT_APPROVED' });
      });

      await t.test('a missing request id is not found', async () => {
        await expectError(governance.assertApprovedForIssue(db, randomUUID(), 'gate.missing@example.invalid'), { code: 'INVITATION_REQUEST_NOT_FOUND' });
        await expectError(governance.assertApprovedForIssue(db, undefined, 'gate.missing@example.invalid'), { code: 'INVITATION_REQUEST_NOT_FOUND' });
      });

      await t.test('issueInvitationRequest records the invitation_id in the head and the issued event note', async () => {
        const created = await approveRequest({ email: 'gate.issue@example.invalid' });
        await governance.issueInvitationRequest(db, created.id, { invitation_id: 'inv-emission-1' });
        const row = await rowOf(db, created.id);
        assert.equal(row.status, 'issued');
        assert.equal(row.invitation_id, 'inv-emission-1');
        const events = await eventsOf(db, created.id);
        const issuedEvent = events.find(event => event.event === 'issued');
        assert.equal(issuedEvent.note, 'inv-emission-1');
      });
    });
  }
});
