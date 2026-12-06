import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { openSqliteTestDb, openTestDb, isPg } from './helpers/db.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';
import { createSite } from '../server/repository.mjs';
import { createClientMessage, transitionClientMessage } from '../server/client-messages.mjs';
import { sendClientMessage, retryClientMessage } from '../server/client-message-delivery.mjs';
import { createServer } from '../server/http.mjs';
import { MailNotConfiguredError, MailOutcomeUnknownError, MailRejectedError } from '../server/auth-mail.mjs';
import { messages } from '../app/i18n.mjs';
import { canRetry, canSend, messageActions } from '../app/client-messages-ui.mjs';

const pgSkip = isPg ? false : 'PostgreSQL not available locally';
const notApproved = error => error.status === 409 && error.code === 'CLIENT_MESSAGE_NOT_APPROVED';
const alreadySent = error => error.status === 409 && error.code === 'CLIENT_MESSAGE_ALREADY_SENT';
const deliveryUnknown = error => error.status === 409 && error.code === 'CLIENT_MESSAGE_DELIVERY_UNKNOWN';
const deliveryConflict = error => error.status === 409 && error.code === 'CLIENT_MESSAGE_DELIVERY_CONFLICT';
const messageConflict = error => error.status === 409 && error.code === 'MESSAGE_CONFLICT';
const notFound = error => error.status === 404 && error.code === 'MESSAGE_NOT_FOUND';
const forbidden = error => error.status === 403;

const recipient = (email, kind = 'to') => ({ email, kind });

for (const driver of ['sqlite', 'pg']) test(`client message retry ${driver}`, { skip: driver === 'pg' ? pgSkip : false }, async t => {
  const database = await (driver === 'sqlite' ? openSqliteTestDb() : openTestDb());
  const db = database.db;
  t.after(database.close);
  const auth = await authFixture(db);

  const siteA = await createSite(db, { code: randomUUID(), name: 'Synthetic retry site A' });
  const siteB = await createSite(db, { code: randomUUID(), name: 'Synthetic retry site B' });
  for (const role of ['owner', 'editor', 'verifier', 'viewer']) {
    await db.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)',
      siteA.id, auth.users[role].id, role);
  }
  await db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'owner')", siteB.id, auth.users.owner.id);

  const create = (overrides = {}, site = siteA, user = auth.users.owner) => createClientMessage(db, {
    site_id: site.id,
    subject: 'Synthetic retry subject',
    body: 'Synthetic retry body',
    locale: 'it',
    recipients: [recipient('client@example.invalid')],
    ...overrides,
  }, user);
  const approve = async (overrides = {}, site = siteA) => {
    const created = await create(overrides, site);
    await transitionClientMessage(db, created.id, { to: 'in_review' }, auth.users.owner);
    await transitionClientMessage(db, created.id, { to: 'approved' }, auth.users.owner);
    return created;
  };
  // A message whose first delivery refused every recipient, ready for a retry.
  const rejected = async (overrides = {}, site = siteA) => {
    const approved = await approve(overrides, site);
    await sendClientMessage(db, approved.id, {
      mailer: async () => { throw new MailRejectedError(); },
    }, auth.users.owner);
    return approved;
  };
  const recordingMailer = calls => async message => {
    calls.push(message);
    return { messageId: `<retry-${calls.length}@example.invalid>`, transport: 'synthetic' };
  };
  const auditRows = async id => (await db.all(`SELECT * FROM audit_events
    WHERE entity_type = 'client_message' AND entity_id = ? ORDER BY at, id`, id))
    .map(row => ({ ...row, changes: typeof row.changes === 'string' ? JSON.parse(row.changes) : row.changes }));
  const deliveryRows = async id => db.all(`SELECT * FROM client_message_recipients
    WHERE message_id = ? ORDER BY ordinal, id`, id);

  await t.test('a retry sends only the rejected address and leaves the accepted one untouched', async () => {
    const approved = await approve({
      recipients: [recipient('taken@example.invalid'), recipient('refused@example.invalid')],
    });
    await sendClientMessage(db, approved.id, {
      mailer: async message => {
        if (message.to === 'refused@example.invalid') throw new MailRejectedError();
        return { messageId: '<taken@example.invalid>', transport: 'synthetic' };
      },
    }, auth.users.owner);
    const before = await deliveryRows(approved.id);
    const acceptedBefore = before.find(row => row.email === 'taken@example.invalid');
    assert.equal(acceptedBefore.delivery_state, 'accepted');
    assert.equal(acceptedBefore.delivery_attempts, 1);

    const calls = [];
    const retried = await retryClientMessage(db, approved.id, { mailer: recordingMailer(calls) }, auth.users.owner);

    // Exactly the refused address is delivered again: no second copy reaches the
    // address the transport had already accepted.
    assert.equal(calls.length, 1);
    assert.equal(calls[0].to, 'refused@example.invalid');
    assert.equal(retried.delivery_state, 'accepted');

    const after = await deliveryRows(approved.id);
    const acceptedAfter = after.find(row => row.email === 'taken@example.invalid');
    const refusedAfter = after.find(row => row.email === 'refused@example.invalid');
    // The accepted row is evidence, not a retry target: nothing on it may move.
    assert.equal(acceptedAfter.delivery_state, 'accepted');
    assert.equal(acceptedAfter.delivery_attempts, 1);
    assert.equal(acceptedAfter.acceptance_message_id, '<taken@example.invalid>');
    assert.equal(refusedAfter.delivery_state, 'accepted');
    assert.equal(refusedAfter.delivery_attempts, 2);
    assert.equal(refusedAfter.last_delivery_error, null);
    assert.equal(refusedAfter.acceptance_message_id, '<retry-1@example.invalid>');
    assert.ok(Number.isFinite(Date.parse(refusedAfter.delivered_at)));
  });

  await t.test('the summary after a successful retry is accepted when every address is', async () => {
    const approved = await rejected();
    const retried = await retryClientMessage(db, approved.id,
      { mailer: recordingMailer([]) }, auth.users.owner);
    assert.equal(retried.delivery_state, 'accepted');
    assert.equal((await deliveryRows(approved.id))[0].delivery_state, 'accepted');
  });

  await t.test('a retry that fails again stays rejected and counts the new attempt', async () => {
    const approved = await rejected();
    const retried = await retryClientMessage(db, approved.id, {
      mailer: async () => { throw new MailRejectedError(); },
    }, auth.users.owner);
    assert.equal(retried.delivery_state, 'rejected');
    const [row] = await deliveryRows(approved.id);
    assert.equal(row.delivery_state, 'rejected');
    assert.equal(row.delivery_attempts, 2);
    assert.equal(row.last_delivery_error, 'MAIL_REJECTED');
  });

  await t.test('an accepted message is refused as already sent', async () => {
    const approved = await approve();
    await sendClientMessage(db, approved.id, { mailer: recordingMailer([]) }, auth.users.owner);
    const calls = [];
    await assert.rejects(() => retryClientMessage(db, approved.id,
      { mailer: recordingMailer(calls) }, auth.users.owner), alreadySent);
    assert.equal(calls.length, 0);
  });

  await t.test('an unknown outcome needs a human decision, not a retry', async () => {
    const approved = await approve();
    await sendClientMessage(db, approved.id, {
      mailer: async () => { throw new MailOutcomeUnknownError(); },
    }, auth.users.owner);
    const calls = [];
    await assert.rejects(() => retryClientMessage(db, approved.id,
      { mailer: recordingMailer(calls) }, auth.users.owner), deliveryUnknown);
    assert.equal(calls.length, 0);
    assert.equal((await deliveryRows(approved.id))[0].delivery_state, 'unknown');
  });

  await t.test('an unsent message is a conflict, never a retry', async () => {
    const approved = await approve();
    const calls = [];
    await assert.rejects(() => retryClientMessage(db, approved.id,
      { mailer: recordingMailer(calls) }, auth.users.owner), deliveryConflict);
    assert.equal(calls.length, 0);
    assert.equal((await db.get('SELECT delivery_state FROM client_messages WHERE id = ?', approved.id)).delivery_state, 'unsent');
  });

  await t.test('a message that is not approved is refused before the claim', async () => {
    const draft = await create();
    const calls = [];
    await assert.rejects(() => retryClientMessage(db, draft.id,
      { mailer: recordingMailer(calls) }, auth.users.owner), notApproved);
    assert.equal(calls.length, 0);
  });

  await t.test('a retry naming a stale version is refused before the transport', async () => {
    const approved = await rejected();
    const calls = [];
    await assert.rejects(() => retryClientMessage(db, approved.id,
      { mailer: recordingMailer(calls), version: 999 }, auth.users.owner), messageConflict);
    assert.equal(calls.length, 0);
    // The message is still rejected and can be retried with the current revision.
    const current = await db.get('SELECT version FROM client_messages WHERE id = ?', approved.id);
    const retried = await retryClientMessage(db, approved.id, {
      mailer: recordingMailer(calls), version: current.version,
    }, auth.users.owner);
    assert.equal(retried.delivery_state, 'accepted');
  });

  await t.test('two concurrent retries cannot both deliver', async () => {
    const approved = await rejected();
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    let entered;
    const started = new Promise(resolve => { entered = resolve; });
    const calls = [];
    const blockingMailer = async message => {
      calls.push(message);
      entered();
      await gate;
      return { messageId: '<concurrent-retry@example.invalid>', transport: 'synthetic' };
    };

    const first = retryClientMessage(db, approved.id, { mailer: blockingMailer }, auth.users.owner);
    await started;
    // The first claim is committed and its transport call is in flight, so the
    // second retry finds the message taken instead of delivering it again.
    await assert.rejects(() => retryClientMessage(db, approved.id,
      { mailer: recordingMailer(calls) }, auth.users.owner), deliveryConflict);
    release();
    const retried = await first;

    assert.equal(calls.length, 1);
    assert.equal(retried.delivery_state, 'accepted');
    assert.equal((await deliveryRows(approved.id))[0].delivery_attempts, 2);
  });

  await t.test('a retry writes one audit event with the retry note and coverage', async () => {
    const approved = await rejected({
      recipients: [recipient('one@example.invalid'), recipient('two@example.invalid')],
    });
    const before = (await auditRows(approved.id)).length;
    await retryClientMessage(db, approved.id, { mailer: recordingMailer([]) }, auth.users.owner);
    const rows = await auditRows(approved.id);
    assert.equal(rows.length, before + 1);
    const event = rows.at(-1);
    assert.equal(event.action, 'update');
    assert.equal(event.site_id, siteA.id);
    assert.equal(event.actor, auth.users.owner.id);
    assert.equal(event.changes.delivery_state.from, 'rejected');
    assert.equal(event.changes.delivery_state.to, 'accepted');
    assert.match(event.changes.note, /retry/i);
    assert.match(event.changes.note, /2 of 2 recipients/);
  });

  await t.test('only owner and editor retry; a foreign site is a 404 before any role', async () => {
    const approved = await rejected();
    const calls = [];
    await assert.rejects(() => retryClientMessage(db, approved.id,
      { mailer: recordingMailer(calls) }, auth.users.viewer), forbidden);
    await assert.rejects(() => retryClientMessage(db, approved.id,
      { mailer: recordingMailer(calls) }, auth.users.verifier), forbidden);
    assert.equal(calls.length, 0);

    const foreign = await rejected({ recipients: [recipient('foreign@example.invalid')] }, siteB);
    // The editor belongs to site A only, so site B's message does not exist here.
    await assert.rejects(() => retryClientMessage(db, foreign.id,
      { mailer: recordingMailer(calls) }, auth.users.editor), notFound);
    assert.equal(calls.length, 0);
  });

  await t.test('the retry route accepts a matching site and refuses a disagreeing one', async () => {
    const api = requestListener(createServer(db, { mailer: recordingMailer([]) }));
    const message = await rejected();
    const path = `/api/sites/${siteA.id}/client-messages/${message.id}/retry`;

    const mismatch = await api(path, { method: 'POST', body: { site_id: siteB.id }, cookie: auth.cookies.owner });
    assert.equal(mismatch.status, 400);
    assert.equal(mismatch.body.code, 'VALIDATION_ERROR');
    // A refused body never reaches the transport: the message stays retryable.
    assert.equal((await db.get('SELECT delivery_state FROM client_messages WHERE id = ?', message.id)).delivery_state, 'rejected');

    const accepted = await api(path, { method: 'POST', body: { site_id: siteA.id }, cookie: auth.cookies.owner });
    assert.equal(accepted.status, 200);
    assert.equal(accepted.body.delivery_state, 'accepted');
  });

  // The path names the site. A message of another site must not be reached
  // through it, even by a caller who may send on that other site: the URL would
  // otherwise describe a delivery that never happened where it claims.
  await t.test('a route naming another site never reaches the message', async () => {
    const calls = [];
    const api = requestListener(createServer(db, { mailer: recordingMailer(calls) }));
    const foreign = await rejected({ recipients: [recipient('foreign-retry@example.invalid')] }, siteB);
    const path = `/api/sites/${siteA.id}/client-messages/${foreign.id}/retry`;
    const response = await api(path, { method: 'POST', body: { site_id: siteA.id }, cookie: auth.cookies.owner });
    assert.equal(response.status, 404);
    assert.equal(response.body.code, 'MESSAGE_NOT_FOUND');
    assert.equal(calls.length, 0);
    assert.equal((await db.get('SELECT delivery_state FROM client_messages WHERE id = ?', foreign.id)).delivery_state, 'rejected');

    const sendPath = `/api/sites/${siteA.id}/client-messages/${foreign.id}/send`;
    const sent = await api(sendPath, { method: 'POST', body: {}, cookie: auth.cookies.owner });
    assert.equal(sent.status, 404);
    assert.equal(sent.body.code, 'MESSAGE_NOT_FOUND');
    assert.equal(calls.length, 0);
  });

  // The claim is taken before the recipient snapshot is read, so a retry that
  // arrives after another one accepted every address does not resend anything.
  await t.test('a retry with nothing left to send does not resend and does not hold the claim', async () => {
    const approved = await approve({ recipients: [recipient('once@example.invalid')] });
    await sendClientMessage(db, approved.id, {
      mailer: async () => { throw new MailRejectedError(); },
    }, auth.users.owner);
    const calls = [];
    await retryClientMessage(db, approved.id, { mailer: recordingMailer(calls) }, auth.users.owner);
    assert.equal(calls.length, 1);
    assert.equal((await db.get('SELECT delivery_state FROM client_messages WHERE id = ?', approved.id)).delivery_state, 'accepted');

    // The summary is accepted now, so a second retry is refused before any claim.
    await assert.rejects(() => retryClientMessage(db, approved.id,
      { mailer: recordingMailer(calls) }, auth.users.owner), alreadySent);
    assert.equal(calls.length, 1);
  });

  // A transport that is not configured is a configuration defect, not a retry.
  // It must be refused before the claim, or the message stays in sending and can
  // never be retried even after the configuration is repaired.
  await t.test('an unconfigured transport leaves the message retryable', async () => {
    const message = await rejected({ recipients: [recipient('unconfigured@example.invalid')] });
    const brokenTransport = async () => { throw new Error('must not be called'); };
    brokenTransport.assertConfigured = () => { throw new MailNotConfiguredError(); };
    await assert.rejects(() => retryClientMessage(db, message.id,
      { mailer: brokenTransport }, auth.users.owner), error => error.code === 'MAIL_NOT_CONFIGURED');
    assert.equal((await db.get('SELECT delivery_state FROM client_messages WHERE id = ?', message.id)).delivery_state, 'rejected');

    // Once the transport works, the message is still retryable.
    const calls = [];
    const retried = await retryClientMessage(db, message.id, { mailer: recordingMailer(calls) }, auth.users.owner);
    assert.equal(calls.length, 1);
    assert.equal(retried.delivery_state, 'accepted');
  });
});

// The pure rules the screen uses to decide whether the button exists. They are
// assertions about the same table the server enforces, not a second source of
// truth: the server refuses every call the button would not offer.
test('canRetry shows the retry button only for a rejected, approved message and a sending role', () => {
  const approved = delivery => ({ state: 'approved', delivery_state: delivery });
  for (const role of ['owner', 'editor']) assert.equal(canRetry(approved('rejected'), role), true, role);
  for (const role of ['viewer', 'verifier', undefined]) assert.equal(canRetry(approved('rejected'), role), false, String(role));
  for (const delivery of ['unsent', 'sending', 'accepted', 'unknown']) {
    assert.equal(canRetry(approved(delivery), 'owner'), false, delivery);
  }
  for (const state of ['draft', 'in_review', 'rejected', 'cancelled']) {
    assert.equal(canRetry({ state, delivery_state: 'rejected' }, 'owner'), false, state);
  }
  // Send and retry never coexist: an unsent message has no retry and a rejected
  // one has no first send left.
  assert.equal(canSend(approved('rejected'), 'owner'), false);
  assert.equal(canRetry(approved('unsent'), 'owner'), false);
});

test('messageActions offers retry instead of send for a rejected delivery', () => {
  const ids = (message, role) => messageActions(message, role).map(action => action.id);
  const approved = delivery => ({ state: 'approved', delivery_state: delivery });
  assert.deepEqual(messageActions(approved('rejected'), 'owner'), [{ id: 'retry', labelKey: 'clientActionRetry' }]);
  assert.deepEqual(messageActions(approved('rejected'), 'editor'), [{ id: 'retry', labelKey: 'clientActionRetry' }]);
  assert.deepEqual(ids(approved('rejected'), 'viewer'), []);
  assert.deepEqual(ids(approved('unknown'), 'owner'), []);
  assert.deepEqual(ids(approved('accepted'), 'owner'), []);
  assert.deepEqual(ids(approved('unsent'), 'owner'), ['send']);
});

test('every retry label exists in Italian and English', () => {
  const keys = [
    'clientActionRetry', 'clientMessageDeliveryUnknown', 'clientDeliveryAttempts', 'clientDeliveryError',
    'clientDeliveryUnknownHint', 'clientDeliveryErrorMAIL_NOT_CONFIGURED', 'clientDeliveryErrorMAIL_REJECTED',
    'clientDeliveryErrorMAIL_OUTCOME_UNKNOWN', 'clientDeliveryErrorMAIL_UNAVAILABLE',
  ];
  for (const language of ['it', 'en']) {
    for (const key of keys) assert.equal(typeof messages[language][key], 'string', `${language}: ${key}`);
  }
  assert.ok(messages.it.clientDeliveryAttempts.includes('{count}'));
  assert.ok(messages.en.clientDeliveryError.includes('{code}'));
});
