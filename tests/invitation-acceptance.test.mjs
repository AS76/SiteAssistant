import test from 'node:test';
import { createServer } from '../server/http.mjs';
import { createInvitation, listInvitations, reissueInvitation, retryInvitation } from '../server/invitations.mjs';
import { changePermission, INVITATION_PERMISSION } from '../server/admin.mjs';
import { createUser } from '../server/create-user.mjs';
import { MailDeliveryError, MailOutcomeUnknownError, MailRejectedError } from '../server/auth-mail.mjs';
import { openTestDb } from './helpers/db.mjs';
import { requestListener } from './helpers/auth.mjs';
import { NOTICE_URL, approvedPrivacyConfig, useNoticeUrl } from './helpers/privacy.mjs';
import { approvedRequest } from './helpers/invitation-ledger.mjs';

const publicUrl = 'https://invite.example.invalid';
const password = 'Synthetic-chosen-password!';
const adminEmail = 'receipt-admin@example.invalid';
const messageId = '<synthetic-1790000000000@relay.example.invalid>';

function useInvitationsOpen(t) {
  const previous = process.env.INVITATIONS_OPEN;
  process.env.INVITATIONS_OPEN = '1';
  t.after(() => {
    if (previous === undefined) delete process.env.INVITATIONS_OPEN;
    else process.env.INVITATIONS_OPEN = previous;
  });
}

async function fixture(t, mailer) {
  useInvitationsOpen(t);
  useNoticeUrl(t, NOTICE_URL);
  const opened = await openTestDb();
  t.after(opened.close);
  const db = opened.db;
  const admin = await createUser(db, { email: adminEmail, name: 'Synthetic admin', password });
  await changePermission(db, 'grant', INVITATION_PERMISSION, adminEmail);
  const request = requestListener(createServer(db, { mailer, publicUrl, privacyConfig: approvedPrivacyConfig() }));
  const cookie = (await request('/api/auth/login', { method: 'POST', body: { email: adminEmail, password } }))
    .headers['set-cookie'].split(';')[0];
  return {
    db, admin, request, cookie,
    // The emission route issues only from an approved ledger request, so every
    // invitation carries the id of the request approved for its subject email.
    invite: async body => request('/api/admin/invitations', {
      method: 'POST', body: { ...body, request_id: await approvedRequest(db, body.email) }, cookie,
    }),
  };
}

const receiptFields = body => ({
  delivery_status: body.delivery_status,
  acceptance_state: body.acceptance_state,
  acceptance_phase: body.acceptance_phase,
  acceptance_message_id: body.acceptance_message_id,
  acceptance_at: body.acceptance_at,
  delivered_at: body.delivered_at,
  last_delivery_error: body.last_delivery_error,
});

test('the API persists an acceptance receipt and never presents acceptance as delivery', async t => {
  const f = await fixture(t, async () => ({ messageId, transport: 'relay' }));
  const response = await f.invite({ email: 'acceptance@example.invalid' });
  t.assert.strictEqual(response.status, 201);
  t.assert.deepStrictEqual(receiptFields(response.body), {
    delivery_status: 'sent',
    acceptance_state: 'accepted',
    acceptance_phase: 'acceptance',
    acceptance_message_id: messageId,
    acceptance_at: response.body.acceptance_at,
    delivered_at: null,
    last_delivery_error: null,
  });
  t.assert.ok(Number.isFinite(Date.parse(response.body.acceptance_at)));
  t.assert.strictEqual(response.body.delivery_attempts, 1);

  const row = await f.db.get('SELECT * FROM invitations WHERE id = ?', response.body.id);
  t.assert.strictEqual(row.acceptance_message_id, messageId);
  t.assert.strictEqual(row.acceptance_at, response.body.acceptance_at);
  t.assert.strictEqual(row.delivered_at, null);

  const [listed] = await listInvitations(f.db);
  t.assert.strictEqual(listed.id, response.body.id);
  t.assert.strictEqual(listed.acceptance_state, 'accepted');
  t.assert.strictEqual(listed.acceptance_message_id, messageId);
  t.assert.strictEqual(listed.delivered_at, null);

  const events = await f.db.all("SELECT event, outcome, detail_json FROM auth_events WHERE event LIKE 'invitation!_%' ESCAPE '!' ORDER BY event");
  t.assert.deepStrictEqual(events.map(event => [event.event, event.outcome, JSON.parse(event.detail_json)]), [
    ['invitation_accepted', 'success', { invitation_id: response.body.id, attempt: 1 }],
    ['invitation_created', 'success', { invitation_id: response.body.id }],
  ]);
  const sent = await f.db.get("SELECT user_id, outcome, detail_json FROM auth_events WHERE event = 'invitation.sent'");
  t.assert.strictEqual(sent.user_id, f.admin.id);
  t.assert.strictEqual(sent.outcome, 'success');
  t.assert.deepStrictEqual(JSON.parse(sent.detail_json), { invitation_id: response.body.id, attempt: 1 });
  t.assert.ok(!events.some(event => event.event === 'invitation_delivered'));
});

test('a definitive refusal is recorded before acceptance and surfaces as 503', async t => {
  const f = await fixture(t, async () => { throw new MailRejectedError(); });
  const response = await f.invite({ email: 'refused@example.invalid' });
  t.assert.strictEqual(response.status, 503);
  t.assert.strictEqual(response.body.code, 'MAIL_REJECTED');
  t.assert.deepStrictEqual(receiptFields(response.body), {
    delivery_status: 'failed',
    acceptance_state: 'rejected',
    acceptance_phase: 'pre_acceptance',
    acceptance_message_id: null,
    acceptance_at: null,
    delivered_at: null,
    last_delivery_error: 'MAIL_REJECTED',
  });
  const event = await f.db.get("SELECT outcome, detail_json FROM auth_events WHERE event = 'invitation_delivery_failed'");
  t.assert.strictEqual(event.outcome, 'failure');
  t.assert.deepStrictEqual(JSON.parse(event.detail_json), { invitation_id: response.body.id, attempt: 1, code: 'MAIL_REJECTED' });
});

test('a transient failure stays retryable and the retry records its own receipt', async t => {
  const f = await fixture(t, async () => {});
  let attempts = 0;
  const failed = await createInvitation(f.db, 'transient@example.invalid', f.admin.id, {
    publicUrl,
    mailer: async () => { attempts += 1; throw new MailDeliveryError(); },
  });
  t.assert.strictEqual(failed.delivery_status, 'failed');
  t.assert.strictEqual(failed.acceptance_state, 'rejected');
  t.assert.strictEqual(failed.acceptance_phase, 'pre_acceptance');
  t.assert.strictEqual(failed.last_delivery_error, 'MAIL_UNAVAILABLE');

  const sent = await retryInvitation(f.db, failed.id, {
    publicUrl,
    mailer: async () => ({ messageId, transport: 'relay' }),
  });
  t.assert.strictEqual(attempts, 1);
  t.assert.strictEqual(sent.id, failed.id);
  t.assert.strictEqual(sent.delivery_attempts, 2);
  t.assert.strictEqual(sent.delivery_status, 'sent');
  t.assert.strictEqual(sent.acceptance_state, 'accepted');
  t.assert.strictEqual(sent.acceptance_message_id, messageId);
  t.assert.strictEqual(sent.delivered_at, null);
});

test('an unverifiable acceptance stays unknown, returns 502 and is not retried automatically', async t => {
  const f = await fixture(t, async () => { throw new MailOutcomeUnknownError(); });
  const response = await f.invite({ email: 'unknown@example.invalid' });
  t.assert.strictEqual(response.status, 502);
  t.assert.strictEqual(response.body.code, 'MAIL_OUTCOME_UNKNOWN');
  t.assert.deepStrictEqual(receiptFields(response.body), {
    delivery_status: 'pending',
    acceptance_state: 'unknown',
    acceptance_phase: 'acceptance',
    acceptance_message_id: null,
    acceptance_at: null,
    delivered_at: null,
    last_delivery_error: 'MAIL_OUTCOME_UNKNOWN',
  });
  const event = await f.db.get("SELECT outcome, detail_json FROM auth_events WHERE event = 'invitation_delivery_unknown'");
  t.assert.strictEqual(event.outcome, 'unknown');
  t.assert.deepStrictEqual(JSON.parse(event.detail_json), { invitation_id: response.body.id, attempt: 1, code: 'MAIL_OUTCOME_UNKNOWN' });

  let sends = 0;
  await t.assert.rejects(
    retryInvitation(f.db, response.body.id, { publicUrl, mailer: async () => { sends += 1; } }),
    { code: 'INVITATION_DELIVERY_CONFLICT' },
  );
  t.assert.strictEqual(sends, 0, 'An unknown acceptance must not be resent automatically');

  const replacement = await reissueInvitation(f.db, 'unknown@example.invalid', {
    publicUrl,
    mailer: async () => { sends += 1; return { messageId, transport: 'relay' }; },
  });
  t.assert.notStrictEqual(replacement.id, response.body.id);
  t.assert.strictEqual(replacement.acceptance_state, 'accepted');
  t.assert.strictEqual(sends, 1);
  t.assert.ok((await f.db.get('SELECT revoked_at FROM invitations WHERE id = ?', response.body.id)).revoked_at);
});

test('a bounce has no evidence flow, so acceptance is never rewritten as delivery', async t => {
  const f = await fixture(t, async () => ({ messageId, transport: 'relay' }));
  const created = await f.invite({ email: 'bounce@example.invalid' });
  t.assert.strictEqual(created.status, 201);

  // A later bounce arrives out of band and the API has no route that ingests it.
  const bounce = await f.request(`/api/admin/invitations/${created.body.id}/bounce`, {
    method: 'POST', body: { message_id: messageId }, cookie: f.cookie,
  });
  t.assert.strictEqual(bounce.status, 404);
  t.assert.strictEqual(bounce.body.code, 'NOT_FOUND');

  const row = await f.db.get('SELECT delivery_status, acceptance_state, acceptance_message_id, delivered_at FROM invitations WHERE id = ?', created.body.id);
  t.assert.deepStrictEqual({ ...row }, {
    delivery_status: 'sent',
    acceptance_state: 'accepted',
    acceptance_message_id: messageId,
    delivered_at: null,
  });
  const [listed] = await listInvitations(f.db);
  t.assert.strictEqual(listed.delivered_at, null);
  t.assert.strictEqual(listed.acceptance_state, 'accepted');
});
