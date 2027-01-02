// Mandatory ledger request on invitation emission (F-04 B1).
//
// POST /api/admin/invitations issues only from a ledger request that is
// approved for the same subject email, inside its approval validity window and
// within the site/role scope of the invitation being created. These tests go
// through the real listener with an administrator holding invitations.manage
// and prove the negative side as much as the issuance itself: a refused
// emission leaves no invitation row, sends no mail and moves no ledger row,
// while a well-formed id of an unknown request keeps the existing 404.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from '../server/http.mjs';
import { MailRejectedError } from '../server/auth-mail.mjs';
import { changePermission, INVITATION_PERMISSION } from '../server/admin.mjs';
import { createUser } from '../server/create-user.mjs';
import { createSite } from '../server/repository.mjs';
import * as governance from '../server/invitation-governance.mjs';
import { isPg, openTestDb } from './helpers/db.mjs';
import { requestListener } from './helpers/auth.mjs';
import { NOTICE_URL, approvedPrivacyConfig, useNoticeUrl } from './helpers/privacy.mjs';
import { database } from './helpers/procurement.mjs';

const KEY_ID = 'issue-gate';
const publicUrl = 'https://invite.example.invalid';
const password = 'Synthetic-chosen-password!';
const adminEmail = 'issue-gate-admin@example.invalid';
const PAST = '2020-01-01T00:00:00.000Z';

let ipSeq = 0;
// Every attempt is charged to its source address by the route limiter, so each
// emission comes from its own address of the documentation range.
const nextIp = () => `192.0.2.${++ipSeq}`;

function useInvitationsOpen(t) {
  const previous = process.env.INVITATIONS_OPEN;
  process.env.INVITATIONS_OPEN = '1';
  t.after(() => {
    if (previous === undefined) delete process.env.INVITATIONS_OPEN;
    else process.env.INVITATIONS_OPEN = previous;
  });
}

// The subject-email HMAC key of this suite exists only while its fixture runs:
// the key inventory other suites assert on is left as they found it.
function useLedgerKey(t) {
  const name = `INVITATION_LEDGER_HMAC_KEY_${KEY_ID}`;
  const previous = process.env[name];
  process.env[name] ??= 'ab'.repeat(32);
  t.after(() => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  });
}

async function openDatabase(t, driver) {
  if (driver === 'pglite') return database(t, 'pg');
  const opened = await openTestDb();
  t.after(opened.close);
  return opened.db;
}

async function fixture(t, db) {
  useInvitationsOpen(t);
  useNoticeUrl(t, NOTICE_URL);
  useLedgerKey(t);
  const mail = [];
  const request = requestListener(createServer(db, {
    mailer: async message => {
      mail.push(message);
      return { messageId: `<synthetic-${mail.length}@relay.example.invalid>`, transport: 'relay' };
    },
    publicUrl,
    privacyConfig: approvedPrivacyConfig(),
  }));
  const admin = await createUser(db, { email: adminEmail, name: 'Synthetic gate administrator', password });
  await changePermission(db, 'grant', INVITATION_PERMISSION, adminEmail);
  const cookie = (await request('/api/auth/login', { method: 'POST', body: { email: adminEmail, password } }))
    .headers['set-cookie'].split(';')[0];
  return {
    db, mail, admin,
    emit: body => request('/api/admin/invitations', { method: 'POST', body, cookie, ip: nextIp() }),
  };
}

const createRequest = (db, email, scope = {}) => governance.createInvitationRequest(db, {
  email,
  requester_ref: 'owner-1',
  subject_organisation: 'Synthetic organisation',
  purpose: 'Synthetic purpose',
  hmacKeyId: KEY_ID,
  ...scope,
});

// create -> verify -> approve, the only way a request becomes issue-able.
async function approve(db, email, scope = {}) {
  const created = await createRequest(db, email, scope);
  await governance.verifyInvitationRequest(db, created.id);
  // approval_ref is globally unique (migration 128): fresh ref per approval.
  await governance.approveInvitationRequest(db, created.id, { approver_ref: 'approver-1', approval_ref: `approval-${randomUUID()}` });
  return created.id;
}

const count = async (db, table) => Number((await db.get(`SELECT count(*) AS total FROM ${table}`)).total);
// Everything a refused emission must leave untouched.
const snapshot = async (db, mail) => ({
  invitations: await count(db, 'invitations'),
  requests: await count(db, 'invitation_requests'),
  events: await count(db, 'invitation_request_events'),
  mail: mail.length,
});
const head = (db, id) => db.get('SELECT status, version, invitation_id FROM invitation_requests WHERE id = ?', id);
const APPROVED_HEAD = { status: 'approved', version: 3, invitation_id: null };

for (const driver of [isPg ? 'postgresql' : 'sqlite', 'pglite']) {
  test(`invitation emission requires an approved ledger request (${driver})`, async t => {
    const db = await openDatabase(t, driver);
    const f = await fixture(t, db);

    await t.test('an emission without a request_id is refused and changes nothing', async () => {
      // The approved request for this very email exists: the ledger must not
      // move for an emission that does not name it.
      const email = 'gate.missing@example.invalid';
      const requestId = await approve(db, email);
      const before = await snapshot(db, f.mail);
      const response = await f.emit({ email });
      assert.equal(response.status, 409);
      assert.equal(response.body.code, 'INVITATION_NOT_APPROVED');
      assert.deepEqual(await db.all('SELECT id FROM invitations'), []);
      assert.deepEqual(await snapshot(db, f.mail), before);
      assert.deepEqual({ ...await head(db, requestId) }, APPROVED_HEAD);
    });

    await t.test('a request_id that is not a non-empty string is refused the same way', async () => {
      const shapes = [['empty string', ''], ['blank', '   '], ['null', null], ['number', 42]];
      for (const [label, request_id] of shapes) {
        const email = `gate.shape.${label.replace(/\s+/g, '-')}@example.invalid`;
        const requestId = await approve(db, email);
        const before = await snapshot(db, f.mail);
        const response = await f.emit({ email, request_id });
        assert.equal(response.status, 409, label);
        assert.equal(response.body.code, 'INVITATION_NOT_APPROVED', label);
        assert.deepEqual(await db.all('SELECT id FROM invitations WHERE email = ?', email), [], label);
        assert.deepEqual(await snapshot(db, f.mail), before, label);
        assert.deepEqual({ ...await head(db, requestId) }, APPROVED_HEAD, label);
      }
    });

    await t.test('an approved request for the same email issues the invitation and links it to the ledger', async () => {
      const email = 'gate.issued@example.invalid';
      const requestId = await approve(db, email);
      const before = await snapshot(db, f.mail);
      const response = await f.emit({ email, request_id: requestId });
      assert.equal(response.status, 201);
      const rows = await db.all('SELECT id, email, created_by FROM invitations WHERE email = ?', email);
      assert.deepEqual(rows.map(row => [row.id, row.email, row.created_by]), [[response.body.id, email, f.admin.id]]);
      assert.equal(f.mail.length, before.mail + 1);
      assert.equal(f.mail.at(-1).to, email);
      // The head carries the created invitation and the trail names it too.
      assert.deepEqual({ ...await head(db, requestId) }, { status: 'issued', version: 4, invitation_id: response.body.id });
      const events = await governance.listInvitationRequestEvents(db, requestId);
      assert.deepEqual(events.map(event => [event.event, event.version]), [
        ['requested', 1], ['verified', 2], ['approved', 3], ['issued', 4],
      ]);
      const issued = events.at(-1);
      assert.equal(issued.note, response.body.id);
      assert.equal(issued.actor_kind, 'user');
      assert.equal(issued.actor_ref, f.admin.id);
      const after = await snapshot(db, f.mail);
      assert.equal(after.invitations, before.invitations + 1);
      assert.equal(after.requests, before.requests);
      assert.equal(after.events, before.events + 1);
    });

    await t.test('a failed delivery still links the invitation to the ledger', async () => {
      const email = 'gate.failed-delivery@example.invalid';
      const requestId = await approve(db, email);
      const failing = requestListener(createServer(db, {
        mailer: async () => { throw new MailRejectedError(); },
        publicUrl,
        privacyConfig: approvedPrivacyConfig(),
      }));
      const login = await failing('/api/auth/login', { method: 'POST', body: { email: adminEmail, password }, ip: nextIp() });
      assert.equal(login.status, 200);
      const cookie = login.headers['set-cookie'].split(';')[0];
      const response = await failing('/api/admin/invitations', {
        method: 'POST', body: { email, request_id: requestId }, cookie, ip: nextIp(),
      });
      assert.equal(response.status, 503);
      // The invitation row exists even though the mail was refused: the
      // ledger head keeps the link so activation and retry can still find
      // the request.
      const [created] = await db.all('SELECT id FROM invitations WHERE email = ?', email);
      assert.ok(created.id);
      assert.deepEqual({ ...await head(db, requestId) }, { status: 'issued', version: 4, invitation_id: created.id });
    });

    await t.test('a request that is not approved cannot issue', async () => {
      const cases = [
        ['requested', async () => {}],
        ['verified', id => governance.verifyInvitationRequest(db, id)],
        ['denied', id => governance.denyInvitationRequest(db, id, { reason: 'synthetic refusal' })],
      ];
      for (const [status, prepare] of cases) {
        const email = `gate.status.${status}@example.invalid`;
        const created = await createRequest(db, email);
        await prepare(created.id);
        const before = await snapshot(db, f.mail);
        const headBefore = { ...await head(db, created.id) };
        const response = await f.emit({ email, request_id: created.id });
        assert.equal(response.status, 409, status);
        assert.equal(response.body.code, 'INVITATION_NOT_APPROVED', status);
        assert.deepEqual(await db.all('SELECT id FROM invitations WHERE email = ?', email), [], status);
        assert.deepEqual(await snapshot(db, f.mail), before, status);
        assert.deepEqual({ ...await head(db, created.id) }, headBefore, status);
      }
    });

    await t.test('an approved request past its approval window cannot issue', async () => {
      const email = 'gate.expired@example.invalid';
      const requestId = await approve(db, email);
      // Rewind the stored window (a non-identity column) instead of waiting for it.
      await db.run('UPDATE invitation_requests SET approved_at = ?, approval_valid_until = ? WHERE id = ?',
        PAST, '2020-01-02T00:00:00.000Z', requestId);
      const before = await snapshot(db, f.mail);
      const headBefore = { ...await head(db, requestId) };
      const response = await f.emit({ email, request_id: requestId });
      assert.equal(response.status, 409);
      assert.equal(response.body.code, 'INVITATION_NOT_APPROVED');
      assert.deepEqual(await db.all('SELECT id FROM invitations WHERE email = ?', email), []);
      assert.deepEqual(await snapshot(db, f.mail), before);
      assert.deepEqual({ ...await head(db, requestId) }, headBefore);
    });

    await t.test('an approved request for another subject email cannot issue', async () => {
      const email = 'gate.other-subject@example.invalid';
      const requestId = await approve(db, 'gate.requested-subject@example.invalid');
      const before = await snapshot(db, f.mail);
      const headBefore = { ...await head(db, requestId) };
      const response = await f.emit({ email, request_id: requestId });
      assert.equal(response.status, 409);
      assert.equal(response.body.code, 'INVITATION_NOT_APPROVED');
      assert.deepEqual(await db.all('SELECT id FROM invitations WHERE email = ?', email), []);
      assert.deepEqual(await snapshot(db, f.mail), before);
      assert.deepEqual({ ...await head(db, requestId) }, headBefore);
    });

    await t.test('the request must carry the same site and role as the invitation', async () => {
      const site = await createSite(db, { code: 'GATE-SCOPE-A', name: 'Synthetic gate site A' });
      const other = await createSite(db, { code: 'GATE-SCOPE-B', name: 'Synthetic gate site B' });
      await db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'owner')", site.id, f.admin.id);
      const mismatches = [
        ['role', { site_id: site.id, site_role: 'viewer' }, { cantiere_id: site.id, role: 'editor' }],
        ['site', { site_id: site.id, site_role: 'viewer' }, { cantiere_id: other.id, role: 'viewer' }],
        ['request-without-site', {}, { cantiere_id: site.id, role: 'viewer' }],
        ['invitation-without-site', { site_id: site.id, site_role: 'viewer' }, {}],
      ];
      for (const [label, scope, fields] of mismatches) {
        const email = `gate.scope.${label}@example.invalid`;
        const requestId = await approve(db, email, scope);
        const before = await snapshot(db, f.mail);
        const headBefore = { ...await head(db, requestId) };
        // The ledger gate answers before the site authority of the emission is
        // even considered, so a scope mismatch is never a 403.
        const response = await f.emit({ email, request_id: requestId, ...fields });
        assert.equal(response.status, 409, label);
        assert.equal(response.body.code, 'INVITATION_NOT_APPROVED', label);
        assert.deepEqual(await db.all('SELECT id FROM invitations WHERE email = ?', email), [], label);
        assert.deepEqual(await snapshot(db, f.mail), before, label);
        assert.deepEqual({ ...await head(db, requestId) }, headBefore, label);
      }
      // The matching scope is the control: same email, same site, same role.
      const email = 'gate.scope.match@example.invalid';
      const requestId = await approve(db, email, { site_id: site.id, site_role: 'viewer' });
      const before = await snapshot(db, f.mail);
      const response = await f.emit({ email, request_id: requestId, cantiere_id: site.id, role: 'viewer' });
      assert.equal(response.status, 201);
      assert.deepEqual({ ...await head(db, requestId) }, { status: 'issued', version: 4, invitation_id: response.body.id });
      assert.equal((await snapshot(db, f.mail)).invitations, before.invitations + 1);
      assert.equal(f.mail.length, before.mail + 1);
    });

    await t.test('a well-formed id of a request that does not exist is still not found', async () => {
      const email = 'gate.unknown@example.invalid';
      const before = await snapshot(db, f.mail);
      const response = await f.emit({ email, request_id: randomUUID() });
      assert.equal(response.status, 404);
      assert.equal(response.body.code, 'INVITATION_REQUEST_NOT_FOUND');
      assert.deepEqual(await db.all('SELECT id FROM invitations WHERE email = ?', email), []);
      assert.deepEqual(await snapshot(db, f.mail), before);
    });
  });
}
