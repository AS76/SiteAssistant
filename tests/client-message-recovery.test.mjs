import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { openSqliteTestDb, openTestDb, isPg } from './helpers/db.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';
import { createSite } from '../server/repository.mjs';
import {
  createClientMessage, transitionClientMessage, listClientMessages, STUCK_SENDING_MS,
} from '../server/client-messages.mjs';
import {
  sendClientMessage, retryClientMessage, listClientMessageDeliveries,
  closeStuckClientMessage,
} from '../server/client-message-delivery.mjs';
import { createServer } from '../server/http.mjs';
import { MailOutcomeUnknownError, MailRejectedError } from '../server/auth-mail.mjs';
import { messages } from '../app/i18n.mjs';
import { canRetry, canCloseStuck, messageActions, messageSummaryKey } from '../app/client-messages-ui.mjs';

const pgSkip = isPg ? false : 'PostgreSQL not available locally';
const notStuck = error => error.status === 409 && error.code === 'CLIENT_MESSAGE_DELIVERY_NOT_STUCK';
const forbidden = error => error.status === 403;
const notFound = error => error.status === 404 && error.code === 'MESSAGE_NOT_FOUND';

const recipient = (email, kind = 'to') => ({ email, kind });

for (const driver of ['sqlite', 'pg']) test(`client message stuck-sending recovery ${driver}`, { skip: driver === 'pg' ? pgSkip : false }, async t => {
  const database = await (driver === 'sqlite' ? openSqliteTestDb() : openTestDb());
  const db = database.db;
  t.after(database.close);
  const auth = await authFixture(db);

  const siteA = await createSite(db, { code: randomUUID(), name: 'Synthetic recovery site A' });
  const siteB = await createSite(db, { code: randomUUID(), name: 'Synthetic recovery site B' });
  for (const role of ['owner', 'editor', 'verifier', 'viewer']) {
    await db.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)',
      siteA.id, auth.users[role].id, role);
  }
  await db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'owner')", siteB.id, auth.users.owner.id);

  const create = (overrides = {}, site = siteA, user = auth.users.owner) => createClientMessage(db, {
    site_id: site.id,
    subject: 'Synthetic recovery subject',
    body: 'Synthetic recovery body',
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
  // Leave a row exactly where an interrupted process would: claimed as sending
  // with no outcome recorded, and backdated past the threshold.
  const stuck = async (overrides = {}, ageMs = STUCK_SENDING_MS + 60_000, site = siteA) => {
    const approved = await approve(overrides, site);
    const old = new Date(Date.now() - ageMs).toISOString();
    await db.run(`UPDATE client_messages
      SET delivery_state = 'sending', sent_at = ?, sent_by = ?, updated_at = ? WHERE id = ?`,
    old, auth.users.owner.id, old, approved.id);
    return approved;
  };
  const recordingMailer = calls => async message => {
    calls.push(message);
    return { messageId: `<recovery-${calls.length}@example.invalid>`, transport: 'synthetic' };
  };
  const auditRows = async id => (await db.all(`SELECT * FROM audit_events
    WHERE entity_type = 'client_message' AND entity_id = ? ORDER BY at, id`, id))
    .map(row => ({ ...row, changes: typeof row.changes === 'string' ? JSON.parse(row.changes) : row.changes }));
  const deliveryRows = async id => db.all(`SELECT * FROM client_message_recipients
    WHERE message_id = ? ORDER BY ordinal, id`, id);

  await t.test('a stuck sending row is visible and the owner closes it as unknown with an audit event', async () => {
    const message = await stuck({ recipients: [recipient('one@example.invalid'), recipient('two@example.invalid', 'cc')] });
    const before = await db.get('SELECT * FROM client_messages WHERE id = ?', message.id);
    const listed = await listClientMessages(db, { siteId: siteA.id }, auth.users.viewer);
    assert.equal(listed.find(row => row.id === message.id).stuck_sending, true);
    const detail = await listClientMessageDeliveries(db, message.id, auth.users.viewer);
    assert.equal(detail.stuck_sending, true);

    const auditBefore = (await auditRows(message.id)).length;
    const closed = await closeStuckClientMessage(db, message.id, {}, auth.users.owner);

    assert.equal(closed.delivery_state, 'unknown');
    assert.equal(closed.stuck_sending, false);
    assert.equal(closed.sent_at, before.sent_at, 'the first handoff instant is preserved');
    assert.equal(closed.sent_by, before.sent_by);
    assert.equal((await db.get('SELECT delivery_state FROM client_messages WHERE id = ?', message.id)).delivery_state, 'unknown');
    const rows = await deliveryRows(message.id);
    assert.deepEqual(rows.map(row => row.delivery_state), ['unknown', 'unknown']);
    assert.ok(rows.every(row => row.delivery_attempts === 0 && row.acceptance_message_id === null && row.delivered_at === null));

    const audit = await auditRows(message.id);
    assert.equal(audit.length, auditBefore + 1);
    const event = audit.at(-1);
    assert.equal(event.action, 'update');
    assert.equal(event.site_id, siteA.id);
    assert.equal(event.actor, auth.users.owner.id);
    assert.equal(event.changes.delivery_state.from, 'sending');
    assert.equal(event.changes.delivery_state.to, 'unknown');
    assert.match(event.changes.note, /stuck/i);
    assert.match(event.changes.note, /2 recipients/);

    // Once closed it is no longer stuck and no resend is offered or accepted.
    await assert.rejects(() => closeStuckClientMessage(db, message.id, {}, auth.users.owner), notStuck);
    const calls = [];
    await assert.rejects(() => retryClientMessage(db, message.id,
      { mailer: recordingMailer(calls) }, auth.users.owner), error => error.code === 'CLIENT_MESSAGE_DELIVERY_UNKNOWN');
    assert.equal(calls.length, 0);
  });

  await t.test('recovery never alters an acceptance receipt already registered', async () => {
    const message = await stuck({
      recipients: [recipient('accepted@example.invalid'), recipient('pending@example.invalid')],
    });
    const [accepted] = await deliveryRows(message.id);
    const deliveredAt = new Date(Date.now() - 2 * 60_000).toISOString();
    await db.run(`UPDATE client_message_recipients
      SET delivery_state = 'accepted', delivery_attempts = 1, acceptance_message_id = ?, delivered_at = ?
      WHERE id = ?`, '<existing-receipt@example.invalid>', deliveredAt, accepted.id);
    const acceptedBefore = await db.get('SELECT * FROM client_message_recipients WHERE id = ?', accepted.id);

    await closeStuckClientMessage(db, message.id, {}, auth.users.owner);
    const acceptedAfter = await db.get('SELECT * FROM client_message_recipients WHERE id = ?', accepted.id);
    assert.deepEqual(acceptedAfter, acceptedBefore);
    const rows = await deliveryRows(message.id);
    assert.deepEqual(rows.map(row => row.delivery_state), ['accepted', 'unknown']);
  });

  await t.test('unsent, unknown, recent sending and rejected rows are untouched by recovery', async () => {
    const unsent = await approve();
    await assert.rejects(() => closeStuckClientMessage(db, unsent.id, {}, auth.users.owner), notStuck);
    assert.equal((await db.get('SELECT delivery_state FROM client_messages WHERE id = ?', unsent.id)).delivery_state, 'unsent');

    const unknown = await approve();
    await sendClientMessage(db, unknown.id, {
      mailer: async () => { throw new MailOutcomeUnknownError(); },
    }, auth.users.owner);
    await assert.rejects(() => closeStuckClientMessage(db, unknown.id, {}, auth.users.owner), notStuck);
    assert.equal((await db.get('SELECT delivery_state FROM client_messages WHERE id = ?', unknown.id)).delivery_state, 'unknown');
    assert.equal((await deliveryRows(unknown.id))[0].delivery_state, 'unknown');

    const recent = await stuck({}, STUCK_SENDING_MS - 60_000);
    const listed = await listClientMessages(db, { siteId: siteA.id }, auth.users.viewer);
    assert.equal(listed.find(row => row.id === recent.id).stuck_sending, false);
    await assert.rejects(() => closeStuckClientMessage(db, recent.id, {}, auth.users.owner), notStuck);
    assert.equal((await db.get('SELECT delivery_state FROM client_messages WHERE id = ?', recent.id)).delivery_state, 'sending');
    assert.equal((await deliveryRows(recent.id))[0].delivery_state, 'unsent');

    const rejected = await approve();
    await sendClientMessage(db, rejected.id, {
      mailer: async () => { throw new MailRejectedError(); },
    }, auth.users.owner);
    await assert.rejects(() => closeStuckClientMessage(db, rejected.id, {}, auth.users.owner), notStuck);
    assert.equal((await db.get('SELECT delivery_state FROM client_messages WHERE id = ?', rejected.id)).delivery_state, 'rejected');

    // The rejected retry path still works exactly as before.
    const calls = [];
    const retried = await retryClientMessage(db, rejected.id, { mailer: recordingMailer(calls) }, auth.users.owner);
    assert.equal(calls.length, 1);
    assert.equal(retried.delivery_state, 'accepted');
  });

  await t.test('the close is conditional and cannot clobber an outcome recorded concurrently', async () => {
    const message = await stuck();
    const receipt = '<concurrent-outcome@example.invalid>';
    const deliveredAt = new Date().toISOString();
    // The close read the stuck row, then a delivery outcome commits before the
    // close transaction runs its conditional UPDATE. Modelled by intercepting
    // the transaction entry point.
    const racing = new Proxy(db, {
      get(target, property) {
        if (property === 'transaction') {
          return fn => {
            return (async () => {
              await db.run(`UPDATE client_messages SET delivery_state = 'accepted', updated_at = ?, sent_at = ?, sent_by = ?
                WHERE id = ?`, deliveredAt, deliveredAt, auth.users.owner.id, message.id);
              await db.run(`UPDATE client_message_recipients
                SET delivery_state = 'accepted', delivery_attempts = 1,
                  acceptance_message_id = ?, delivered_at = ? WHERE message_id = ?`,
              receipt, deliveredAt, message.id);
              return db.transaction(fn);
            })();
          };
        }
        const value = target[property];
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    await assert.rejects(() => closeStuckClientMessage(racing, message.id, {}, auth.users.owner), notStuck);
    const after = await db.get('SELECT * FROM client_messages WHERE id = ?', message.id);
    assert.equal(after.delivery_state, 'accepted');
    const [row] = await deliveryRows(message.id);
    assert.equal(row.delivery_state, 'accepted');
    assert.equal(row.acceptance_message_id, receipt);
    assert.ok(row.delivered_at);
  });

  // A true PostgreSQL deadlock cannot be reproduced in this harness (the SQLite
  // driver is single-writer and the PostgreSQL fixture does not hold two
  // interleaved transactions), so this pins the shared lock order directly.
  await t.test('recovery and outcome transactions write recipients before the message row', async () => {
    const recordUpdates = target => {
      const transactions = [];
      const wrapped = new Proxy(target, {
        get(object, property) {
          if (property === 'transaction') {
            return fn => target.transaction(async tx => {
              const updates = [];
              transactions.push(updates);
              return fn({
                ...tx,
                run(sql, ...args) {
                  const match = /^\s*UPDATE\s+([a-z_]+)/i.exec(sql);
                  if (match) updates.push(match[1]);
                  return tx.run(sql, ...args);
                },
              });
            });
          }
          const value = object[property];
          return typeof value === 'function' ? value.bind(object) : value;
        },
      });
      return { wrapped, transactions };
    };

    const recoveryMessage = await stuck();
    const recovery = recordUpdates(db);
    await closeStuckClientMessage(recovery.wrapped, recoveryMessage.id, {}, auth.users.owner);
    assert.deepEqual(recovery.transactions,
      [['client_message_recipients', 'client_messages']]);

    const first = await approve();
    const send = recordUpdates(db);
    await sendClientMessage(send.wrapped, first.id, { mailer: recordingMailer([]) }, auth.users.owner);
    assert.deepEqual(send.transactions,
      [['client_message_recipients', 'client_messages']]);

    const retriedMessage = await approve();
    await sendClientMessage(db, retriedMessage.id, {
      mailer: async () => { throw new MailRejectedError(); },
    }, auth.users.owner);
    const retry = recordUpdates(db);
    await retryClientMessage(retry.wrapped, retriedMessage.id,
      { mailer: recordingMailer([]) }, auth.users.owner);
    // The claim transaction writes only the message row; the outcome writes
    // recipients before the message row, like recovery and the first send.
    assert.deepEqual(retry.transactions, [
      ['client_messages'],
      ['client_message_recipients', 'client_messages'],
    ]);
  });

  await t.test('only the site owner closes; a foreign site is a 404 before any role', async () => {
    const message = await stuck();
    await assert.rejects(() => closeStuckClientMessage(db, message.id, {}, auth.users.editor), forbidden);
    await assert.rejects(() => closeStuckClientMessage(db, message.id, {}, auth.users.viewer), forbidden);
    await assert.rejects(() => closeStuckClientMessage(db, message.id, {}, auth.users.verifier), forbidden);
    assert.equal((await db.get('SELECT delivery_state FROM client_messages WHERE id = ?', message.id)).delivery_state, 'sending');

    const foreign = await stuck({ recipients: [recipient('foreign@example.invalid')] }, undefined, siteB);
    await assert.rejects(() => closeStuckClientMessage(db, foreign.id, {}, auth.users.editor), notFound);
    assert.equal((await db.get('SELECT delivery_state FROM client_messages WHERE id = ?', foreign.id)).delivery_state, 'sending');
  });

  await t.test('the close route is owner-only, checks the body site and answers with the closed message', async () => {
    const api = requestListener(createServer(db, { mailer: recordingMailer([]) }));
    const message = await stuck();
    const path = `/api/sites/${siteA.id}/client-messages/${message.id}/close-stuck`;

    const denied = await api(path, { method: 'POST', body: {}, cookie: auth.cookies.editor });
    assert.equal(denied.status, 403);
    assert.equal((await db.get('SELECT delivery_state FROM client_messages WHERE id = ?', message.id)).delivery_state, 'sending');

    const mismatch = await api(path, { method: 'POST', body: { site_id: siteB.id }, cookie: auth.cookies.owner });
    assert.equal(mismatch.status, 400);
    assert.equal(mismatch.body.code, 'VALIDATION_ERROR');
    assert.equal((await db.get('SELECT delivery_state FROM client_messages WHERE id = ?', message.id)).delivery_state, 'sending');

    const closed = await api(path, { method: 'POST', body: { site_id: siteA.id }, cookie: auth.cookies.owner });
    assert.equal(closed.status, 200);
    assert.equal(closed.body.delivery_state, 'unknown');
    assert.equal(closed.body.stuck_sending, false);

    const again = await api(path, { method: 'POST', body: {}, cookie: auth.cookies.owner });
    assert.equal(again.status, 409);
    assert.equal(again.body.code, 'CLIENT_MESSAGE_DELIVERY_NOT_STUCK');
  });
});

test('the recovery UI rule is owner-only and follows the server stuck flag', () => {
  const stuck = { state: 'approved', delivery_state: 'sending', stuck_sending: true };
  assert.equal(canCloseStuck(stuck, 'owner'), true);
  for (const role of ['editor', 'viewer', 'verifier', undefined]) {
    assert.equal(canCloseStuck(stuck, role), false, String(role));
  }
  assert.equal(canCloseStuck({ ...stuck, stuck_sending: false }, 'owner'), false);
  assert.equal(canCloseStuck({ state: 'draft', delivery_state: 'sending', stuck_sending: true }, 'owner'), false);
  for (const delivery of ['unsent', 'accepted', 'rejected', 'unknown']) {
    assert.equal(canCloseStuck({ ...stuck, delivery_state: delivery }, 'owner'), false, delivery);
  }
  assert.equal(canCloseStuck({ state: 'approved', delivery_state: 'sending' }, 'owner'), false);

  assert.deepEqual(messageActions(stuck, 'owner'), [{ id: 'closeStuck', labelKey: 'clientActionCloseStuck' }]);
  assert.deepEqual(messageActions(stuck, 'editor'), []);
  assert.equal(messageSummaryKey(stuck), 'stuck');
  assert.equal(messageSummaryKey({ state: 'approved', delivery_state: 'sending' }), 'unknown');
  // Existing retry rule is unchanged.
  assert.equal(canRetry({ state: 'approved', delivery_state: 'rejected' }, 'editor'), true);
});

test('every recovery label exists in Italian and English', () => {
  const keys = [
    'clientActionCloseStuck', 'clientSummaryStuck', 'clientMessageDeliveryNotStuck',
    'clientMessageStuckClosed', 'clientDeliveryStuckHint',
  ];
  for (const language of ['it', 'en']) {
    for (const key of keys) assert.equal(typeof messages[language][key], 'string', `${language}: ${key}`);
  }
  assert.match(messages.en.clientDeliveryStuckHint, /15-minute/);
  assert.match(messages.it.clientDeliveryStuckHint, /15 minuti/);
});
