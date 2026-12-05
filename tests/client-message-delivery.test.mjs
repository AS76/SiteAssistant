import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { openSqliteTestDb, openTestDb, isPg } from './helpers/db.mjs';
import { authFixture } from './helpers/auth.mjs';
import { createSite } from '../server/repository.mjs';
import { createClientMessage, transitionClientMessage } from '../server/client-messages.mjs';
import { sendClientMessage, listClientMessageDeliveries } from '../server/client-message-delivery.mjs';
import { MailOutcomeUnknownError, MailRejectedError } from '../server/auth-mail.mjs';

const pgSkip = isPg ? false : 'PostgreSQL not available locally';
const notApproved = error => error.status === 409 && error.code === 'CLIENT_MESSAGE_NOT_APPROVED';
const alreadySent = error => error.status === 409 && error.code === 'CLIENT_MESSAGE_ALREADY_SENT';
const deliveryConflict = error => error.status === 409 && error.code === 'CLIENT_MESSAGE_DELIVERY_CONFLICT';
const notFound = error => error.status === 404 && error.code === 'MESSAGE_NOT_FOUND';
const forbidden = error => error.status === 403;

const recipient = (email, kind = 'to') => ({ email, kind });

for (const driver of ['sqlite', 'pg']) test(`client message delivery ${driver}`, { skip: driver === 'pg' ? pgSkip : false }, async t => {
  const database = await (driver === 'sqlite' ? openSqliteTestDb() : openTestDb());
  const db = database.db;
  t.after(database.close);
  const auth = await authFixture(db);

  const siteA = await createSite(db, { code: randomUUID(), name: 'Synthetic delivery site A' });
  const siteB = await createSite(db, { code: randomUUID(), name: 'Synthetic delivery site B' });
  for (const role of ['owner', 'editor', 'verifier', 'viewer']) {
    await db.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)',
      siteA.id, auth.users[role].id, role);
  }
  await db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'owner')", siteB.id, auth.users.owner.id);

  const create = (overrides = {}, site = siteA, user = auth.users.owner) => createClientMessage(db, {
    site_id: site.id,
    subject: 'Synthetic delivery subject',
    body: 'Synthetic delivery body',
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
  // The fake mailer records its argument and returns a receipt the same shape
  // the real transports return. The receipt is what the outcome records.
  const recordingMailer = calls => async message => {
    calls.push(message);
    return { messageId: `<delivery-${calls.length}@example.invalid>`, transport: 'synthetic' };
  };
  const auditRows = async id => (await db.all(`SELECT * FROM audit_events
    WHERE entity_type = 'client_message' AND entity_id = ? ORDER BY at, id`, id))
    .map(row => ({ ...row, changes: typeof row.changes === 'string' ? JSON.parse(row.changes) : row.changes }));
  const deliveryRows = async id => db.all(`SELECT * FROM client_message_recipients
    WHERE message_id = ? ORDER BY ordinal, id`, id);

  await t.test('a draft is refused and nothing is handed to the transport', async () => {
    const draft = await create();
    const calls = [];
    await assert.rejects(() => sendClientMessage(db, draft.id, { mailer: recordingMailer(calls) }, auth.users.owner),
      notApproved);
    assert.equal(calls.length, 0);
    const rows = await deliveryRows(draft.id);
    assert.ok(rows.every(row => row.delivery_state === 'unsent' && row.delivery_attempts === 0));
    const message = await db.get('SELECT * FROM client_messages WHERE id = ?', draft.id);
    assert.equal(message.delivery_state, 'unsent');
    assert.equal(message.sent_at, null);
    assert.equal(message.sent_by, null);
  });

  await t.test('a rejected message is refused too', async () => {
    const rejected = await create();
    await transitionClientMessage(db, rejected.id, { to: 'in_review' }, auth.users.owner);
    await transitionClientMessage(db, rejected.id, { to: 'rejected', note: 'Synthetic rejection' }, auth.users.owner);
    const calls = [];
    await assert.rejects(() => sendClientMessage(db, rejected.id, { mailer: recordingMailer(calls) }, auth.users.owner),
      notApproved);
    assert.equal(calls.length, 0);
    assert.equal((await db.get('SELECT delivery_state FROM client_messages WHERE id = ?', rejected.id)).delivery_state, 'unsent');
  });

  await t.test('an approved message is accepted once and a second send is refused', async () => {
    const approved = await approve({ body: 'Line one\nLine two' });
    const calls = [];
    const sent = await sendClientMessage(db, approved.id, { mailer: recordingMailer(calls) }, auth.users.owner);

    assert.equal(calls.length, 1);
    assert.equal(calls[0].to, 'client@example.invalid');
    assert.equal(calls[0].subject, 'Synthetic delivery subject');
    assert.equal(calls[0].text, 'Line one\nLine two');
    assert.equal(calls[0].html, '<p>Line one<br>Line two</p>');

    assert.equal(sent.delivery_state, 'accepted');
    assert.equal(sent.sent_by, auth.users.owner.id);
    assert.ok(Number.isFinite(Date.parse(sent.sent_at)));
    const [row] = await deliveryRows(approved.id);
    assert.equal(row.delivery_state, 'accepted');
    assert.equal(row.delivery_attempts, 1);
    assert.equal(row.last_delivery_error, null);
    assert.equal(row.acceptance_message_id, '<delivery-1@example.invalid>');
    assert.ok(Number.isFinite(Date.parse(row.delivered_at)));

    await assert.rejects(() => sendClientMessage(db, approved.id, { mailer: recordingMailer(calls) }, auth.users.owner),
      alreadySent);
    assert.equal(calls.length, 1, 'a second send must not reach the transport');
  });

  await t.test('the body is escaped into the HTML alternative, never treated as markup', async () => {
    const approved = await approve({ body: '<script>alert("x")</script> & more' });
    const calls = [];
    await sendClientMessage(db, approved.id, { mailer: recordingMailer(calls) }, auth.users.owner);
    assert.equal(calls[0].text, '<script>alert("x")</script> & more');
    assert.equal(calls[0].html,
      '<p>&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; more</p>');
  });

  await t.test('two concurrent claims cannot both send', async () => {
    const approved = await approve();
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    let entered;
    const started = new Promise(resolve => { entered = resolve; });
    const calls = [];
    const blockingMailer = async message => {
      calls.push(message);
      entered();
      await gate;
      return { messageId: '<concurrent@example.invalid>', transport: 'synthetic' };
    };

    const first = sendClientMessage(db, approved.id, { mailer: blockingMailer }, auth.users.owner);
    await started;
    // The first claim is committed and the transport call is in flight, so the
    // second sender finds the row taken instead of delivering it again.
    await assert.rejects(() => sendClientMessage(db, approved.id, { mailer: recordingMailer(calls) }, auth.users.owner),
      deliveryConflict);
    release();
    const sent = await first;

    assert.equal(calls.length, 1);
    assert.equal(sent.delivery_state, 'accepted');
    assert.equal((await deliveryRows(approved.id))[0].delivery_attempts, 1);
  });

  await t.test('a throwing mailer records rejected per recipient and on the message', async () => {
    const approved = await approve({
      recipients: [recipient('first@example.invalid'), recipient('second@example.invalid', 'cc')],
    });
    const calls = [];
    const failing = async message => {
      calls.push(message);
      // A refused message and an unexpected failure are both rejection: the
      // distinction stays in the per-recipient code, not in the state.
      if (message.to === 'first@example.invalid') throw new MailRejectedError();
      throw new Error('synthetic transport failure');
    };
    const sent = await sendClientMessage(db, approved.id, { mailer: failing }, auth.users.owner);

    assert.equal(calls.length, 2);
    assert.equal(sent.delivery_state, 'rejected');
    const rows = await deliveryRows(approved.id);
    assert.deepEqual(rows.map(row => row.delivery_state), ['rejected', 'rejected']);
    assert.deepEqual(rows.map(row => row.last_delivery_error), ['MAIL_REJECTED', 'MAIL_UNAVAILABLE']);
    assert.ok(rows.every(row => row.delivery_attempts === 1));
    assert.ok(rows.every(row => row.delivered_at === null && row.acceptance_message_id === null));
  });

  await t.test('an unproven outcome is recorded as unknown and never as accepted', async () => {
    const approved = await approve();
    const calls = [];
    const ambiguous = async message => {
      calls.push(message);
      throw new MailOutcomeUnknownError();
    };
    const sent = await sendClientMessage(db, approved.id, { mailer: ambiguous }, auth.users.owner);

    assert.equal(calls.length, 1);
    assert.equal(sent.delivery_state, 'unknown');
    assert.notEqual(sent.delivery_state, 'accepted');
    const [row] = await deliveryRows(approved.id);
    assert.equal(row.delivery_state, 'unknown');
    assert.equal(row.last_delivery_error, 'MAIL_OUTCOME_UNKNOWN');
    assert.equal(row.delivered_at, null);
    assert.equal(row.acceptance_message_id, null);
  });

  await t.test('a partly accepted message is not accepted and the rows keep the split', async () => {
    const approved = await approve({
      recipients: [recipient('taken@example.invalid'), recipient('refused@example.invalid')],
    });
    const mailer = async message => {
      if (message.to === 'refused@example.invalid') throw new MailRejectedError();
      return { messageId: '<partial@example.invalid>', transport: 'synthetic' };
    };
    const sent = await sendClientMessage(db, approved.id, { mailer }, auth.users.owner);

    assert.equal(sent.delivery_state, 'rejected');
    const rows = await deliveryRows(approved.id);
    assert.deepEqual(rows.map(row => [row.email, row.delivery_state]),
      [['taken@example.invalid', 'accepted'], ['refused@example.invalid', 'rejected']]);
  });

  await t.test('a bcc address is only ever the envelope of its own delivery', async () => {
    const approved = await approve({
      recipients: [recipient('direct@example.invalid'), recipient('hidden@example.invalid', 'bcc')],
    });
    const calls = [];
    await sendClientMessage(db, approved.id, { mailer: recordingMailer(calls) }, auth.users.owner);

    assert.equal(calls.length, 2);
    assert.deepEqual(calls.map(call => call.to), ['direct@example.invalid', 'hidden@example.invalid']);
    // The direct delivery carries no trace of the blind recipient, and neither
    // message has a Cc header the transport would have to represent.
    assert.ok(!calls[0].to.includes('hidden@example.invalid'));
    assert.ok(calls.every(call => call.cc === undefined));
  });

  await t.test('the send is one advisory audit event with the state and recipient count', async () => {
    const approved = await approve({
      recipients: [recipient('audit-one@example.invalid'), recipient('audit-two@example.invalid')],
    });
    const before = (await auditRows(approved.id)).length;
    await sendClientMessage(db, approved.id, { mailer: recordingMailer([]) }, auth.users.owner);
    const rows = await auditRows(approved.id);
    assert.equal(rows.length, before + 1);
    const event = rows.at(-1);
    assert.equal(event.action, 'update');
    assert.equal(event.site_id, siteA.id);
    assert.equal(event.actor, auth.users.owner.id);
    assert.equal(event.changes.delivery_state.from, 'unsent');
    assert.equal(event.changes.delivery_state.to, 'accepted');
    assert.match(event.changes.note, /accepted/i);
    assert.match(event.changes.note, /2 recipients/);
  });

  await t.test('only owner and editor send; a foreign site is a 404 before any role', async () => {
    const approved = await approve();
    const calls = [];
    await assert.rejects(() => sendClientMessage(db, approved.id, { mailer: recordingMailer(calls) }, auth.users.viewer),
      forbidden);
    await assert.rejects(() => sendClientMessage(db, approved.id, { mailer: recordingMailer(calls) }, auth.users.verifier),
      forbidden);
    assert.equal(calls.length, 0);

    const foreign = await approve({ recipients: [recipient('foreign@example.invalid')] }, siteB);
    // The editor belongs to site A only, so site B's message does not exist here.
    await assert.rejects(() => sendClientMessage(db, foreign.id, { mailer: recordingMailer(calls) }, auth.users.editor),
      notFound);
    assert.equal(calls.length, 0);
    assert.equal((await db.get('SELECT delivery_state FROM client_messages WHERE id = ?', foreign.id)).delivery_state, 'unsent');
  });

  await t.test('the delivery view lists the per-recipient outcome under the same site gate', async () => {
    const approved = await approve();
    await sendClientMessage(db, approved.id, { mailer: recordingMailer([]) }, auth.users.owner);
    const view = await listClientMessageDeliveries(db, approved.id, auth.users.viewer);
    assert.equal(view.delivery_state, 'accepted');
    assert.equal(view.sent_by, auth.users.owner.id);
    assert.equal(view.recipients.length, 1);
    assert.equal(view.recipients[0].email, 'client@example.invalid');
    assert.equal(view.recipients[0].delivery_state, 'accepted');
    assert.equal(view.recipients[0].delivery_attempts, 1);

    const foreign = await approve({ recipients: [recipient('foreign-view@example.invalid')] }, siteB);
    await assert.rejects(() => listClientMessageDeliveries(db, foreign.id, auth.users.editor), notFound);
  });

  await t.test('a failed outcome write leaves the message claimed, never accepted', async () => {
    const approved = await approve();
    const failing = new Proxy(db, {
      get(target, property) {
        if (property === 'transaction') {
          return fn => db.transaction(tx => fn({
            ...tx,
            run(sql, ...args) {
              if (/UPDATE client_message_recipients/i.test(sql)) throw new Error('synthetic outcome failure');
              return tx.run(sql, ...args);
            },
          }));
        }
        const value = target[property];
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    await assert.rejects(
      () => sendClientMessage(failing, approved.id, { mailer: recordingMailer([]) }, auth.users.owner),
      /synthetic outcome failure/);
    // The claim is committed and the outcome never was: the message stays taken
    // rather than being reported as sent or becoming sendable again.
    const after = await db.get('SELECT delivery_state FROM client_messages WHERE id = ?', approved.id);
    assert.equal(after.delivery_state, 'sending');
    const [row] = await deliveryRows(approved.id);
    assert.equal(row.delivery_state, 'unsent');
  });
});
