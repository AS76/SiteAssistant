import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { openSqliteTestDb, openTestDb, isPg } from './helpers/db.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';
import { createSite } from '../server/repository.mjs';
import { createClientMessage, transitionClientMessage } from '../server/client-messages.mjs';
import { createServer } from '../server/http.mjs';
import { MailNotConfiguredError } from '../server/auth-mail.mjs';

const pgSkip = isPg ? false : 'PostgreSQL not available locally';
const recipient = (email, kind = 'to') => ({ email, kind });

for (const driver of ['sqlite', 'pg']) test(`client message HTTP API ${driver}`, { skip: driver === 'pg' ? pgSkip : false }, async t => {
  const database = await (driver === 'sqlite' ? openSqliteTestDb() : openTestDb());
  const db = database.db;
  t.after(database.close);
  const auth = await authFixture(db);

  const siteA = await createSite(db, { code: randomUUID(), name: 'Synthetic message API site A' });
  const siteB = await createSite(db, { code: randomUUID(), name: 'Synthetic message API site B' });
  for (const role of ['owner', 'editor', 'verifier', 'viewer']) {
    await db.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)',
      siteA.id, auth.users[role].id, role);
  }
  // The owner also owns the second site, so the foreign-site cases are about
  // the caller's membership, not about a user who exists nowhere.
  await db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'owner')",
    siteB.id, auth.users.owner.id);

  // The transport is injected and never leaves the process. `mode` lets one
  // test force a transport refusal without building a second server.
  const calls = [];
  let mode = 'accept';
  const mailer = async message => {
    calls.push(message);
    if (mode === 'not-configured') throw new MailNotConfiguredError();
    return { messageId: `<synthetic-${calls.length}@example.invalid>`, transport: 'synthetic' };
  };
  const api = requestListener(createServer(db, { mailer }));
  const call = (method, path, { body, as = 'owner' } = {}) =>
    api(path, { method, body, cookie: auth.cookies[as] });

  const input = (overrides = {}) => ({
    subject: 'Synthetic API subject',
    body: 'Synthetic API body',
    locale: 'it',
    recipients: [recipient('client@example.invalid')],
    ...overrides,
  });
  const createViaModule = (site, user = auth.users.owner, overrides = {}) =>
    createClientMessage(db, { site_id: site.id, ...input(overrides) }, user);
  const approveViaModule = async (site, user = auth.users.owner, overrides = {}) => {
    const created = await createViaModule(site, user, overrides);
    await transitionClientMessage(db, created.id, { to: 'in_review' }, user);
    await transitionClientMessage(db, created.id, { to: 'approved' }, user);
    return created;
  };
  const collection = site => `/api/sites/${site.id}/client-messages`;
  const detail = (site, id) => `${collection(site)}/${id}`;

  await t.test('create answers 201, the list answers 200 and get reads one', async () => {
    const created = await call('POST', collection(siteA), { body: input() });
    assert.equal(created.status, 201);
    assert.equal(created.body.subject, 'Synthetic API subject');
    assert.equal(created.body.state, 'draft');
    assert.equal(created.body.site_id, siteA.id);
    assert.equal(created.body.recipients.length, 1);
    assert.equal(created.body.recipients[0].email, 'client@example.invalid');

    const listed = await call('GET', collection(siteA));
    assert.equal(listed.status, 200);
    assert.ok(listed.body.some(row => row.id === created.body.id), 'the created message is listed');

    const read = await call('GET', detail(siteA, created.body.id));
    assert.equal(read.status, 200);
    assert.equal(read.body.id, created.body.id);
    assert.equal(read.body.recipients[0].email, 'client@example.invalid');
  });

  await t.test('a message of another site is 404 on every detail route', async () => {
    const foreign = await createViaModule(siteB);
    const paths = {
      get: ['GET', detail(siteB, foreign.id)],
      patch: ['PATCH', detail(siteB, foreign.id), { subject: 'Changed elsewhere' }],
      delete: ['DELETE', detail(siteB, foreign.id)],
      transition: ['POST', `${detail(siteB, foreign.id)}/transition`, { to: 'in_review' }],
      send: ['POST', `${detail(siteB, foreign.id)}/send`, {}],
      events: ['GET', `${detail(siteB, foreign.id)}/events`],
      deliveries: ['GET', `${detail(siteB, foreign.id)}/deliveries`],
    };
    for (const [name, [method, path, body]] of Object.entries(paths)) {
      const before = calls.length;
      const response = await call(method, path, { body, as: 'editor' });
      assert.equal(response.status, 404, `${name} must not confirm another site's message`);
      assert.equal(response.body.code, 'MESSAGE_NOT_FOUND', name);
      assert.equal(calls.length, before, `${name} must not reach the transport`);
    }
    const after = await db.get('SELECT * FROM client_messages WHERE id = ?', foreign.id);
    assert.equal(after.state, 'draft', 'a foreign write must not move the record');
  });

  await t.test('a viewer cannot create or approve', async () => {
    const denied = await call('POST', collection(siteA), { body: input(), as: 'viewer' });
    assert.equal(denied.status, 403);
    assert.equal(denied.body.code, 'FORBIDDEN');

    const created = await call('POST', collection(siteA), { body: input() });
    const review = await call('POST', `${detail(siteA, created.body.id)}/transition`,
      { body: { to: 'in_review' } });
    assert.equal(review.status, 200);
    const approved = await call('POST', `${detail(siteA, created.body.id)}/transition`,
      { body: { to: 'approved' }, as: 'viewer' });
    assert.equal(approved.status, 403, 'approval is the owner\'s decision');
    assert.equal(approved.body.code, 'FORBIDDEN');
  });

  await t.test('a body site_id that disagrees with the path is a 400, never a move', async () => {
    const created = await call('POST', collection(siteA), {
      body: input({ site_id: siteB.id }),
    });
    assert.equal(created.status, 400);
    assert.equal(created.body.code, 'VALIDATION_ERROR');

    const draft = await createViaModule(siteA);
    const patched = await call('PATCH', detail(siteA, draft.id), {
      body: { site_id: siteB.id, subject: 'Moved?' },
    });
    assert.equal(patched.status, 400);
    assert.equal(patched.body.code, 'VALIDATION_ERROR');
    assert.equal((await db.get('SELECT site_id FROM client_messages WHERE id = ?', draft.id)).site_id, siteA.id);
  });

  await t.test('draft to in_review, owner approval, then the state locks the edit', async () => {
    const created = await call('POST', collection(siteA), { body: input() });
    const id = created.body.id;

    const review = await call('POST', `${detail(siteA, id)}/transition`,
      { body: { to: 'in_review' }, as: 'editor' });
    assert.equal(review.status, 200);
    assert.equal(review.body.state, 'in_review');

    const approved = await call('POST', `${detail(siteA, id)}/transition`,
      { body: { to: 'approved' } });
    assert.equal(approved.status, 200);
    assert.equal(approved.body.state, 'approved');
    assert.equal(approved.body.approved_by, auth.users.owner.id);

    const locked = await call('PATCH', detail(siteA, id), { body: { subject: 'Changed' } });
    assert.equal(locked.status, 409);
    assert.equal(locked.body.code, 'CLIENT_MESSAGE_LOCKED');

    const events = await call('GET', `${detail(siteA, id)}/events`);
    assert.equal(events.status, 200);
    assert.deepEqual(events.body.map(event => event.to_state), ['in_review', 'approved']);
  });

  await t.test('a message that is not approved cannot be sent', async () => {
    const draft = await call('POST', collection(siteA), { body: input() });
    const before = calls.length;
    const refused = await call('POST', `${detail(siteA, draft.body.id)}/send`, { body: {} });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, 'CLIENT_MESSAGE_NOT_APPROVED');
    assert.equal(calls.length, before, 'nothing leaves the process before approval');
  });

  await t.test('a failing transport is recorded per recipient and send still answers 200', async () => {
    const approved = await approveViaModule(siteA);
    mode = 'not-configured';
    try {
      const sent = await call('POST', `${detail(siteA, approved.id)}/send`, { body: {} });
      assert.equal(sent.status, 200);
      assert.equal(sent.body.delivery_state, 'rejected');
      assert.equal(sent.body.recipients[0].delivery_state, 'rejected');
      assert.equal(sent.body.recipients[0].last_delivery_error, 'MAIL_NOT_CONFIGURED');
      assert.equal(sent.body.recipients[0].delivered_at, null);
    } finally {
      mode = 'accept';
    }

    const deliveries = await call('GET', `${detail(siteA, approved.id)}/deliveries`);
    assert.equal(deliveries.status, 200);
    assert.equal(deliveries.body.delivery_state, 'rejected');
    assert.equal(deliveries.body.recipients[0].delivery_attempts, 1);
  });

  await t.test('a send naming a stale version is refused before the transport', async () => {
    const approved = await approveViaModule(siteA);
    const before = calls.length;
    const stale = await call('POST', `${detail(siteA, approved.id)}/send`, { body: { version: 999 } });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.code, 'MESSAGE_CONFLICT');
    assert.equal(calls.length, before, 'a stale screen must not reach the transport');

    // The unpinned send is the accepted path, so the same message still goes
    // out once the caller stops naming a revision it never saw.
    const accepted = await call('POST', `${detail(siteA, approved.id)}/send`, { body: {} });
    assert.equal(accepted.status, 200);
    assert.equal(accepted.body.delivery_state, 'accepted');
    assert.equal(accepted.body.recipients[0].delivery_state, 'accepted');
  });

  await t.test('templates list the defaults and a PUT override shows up', async () => {
    const listed = await call('GET', `/api/sites/${siteA.id}/client-message-templates`);
    assert.equal(listed.status, 200);
    const defaultProgress = listed.body.find(row => row.code === 'progress_update' && row.locale === 'it');
    assert.ok(defaultProgress, 'the built-in template is listed for a site with no override');
    assert.equal(defaultProgress.source, 'default');
    assert.ok(listed.body.some(row => row.code === 'deviation_notice' && row.locale === 'en'));

    const saved = await call('PUT', `/api/sites/${siteA.id}/client-message-templates`, {
      body: { code: 'progress_update', locale: 'it', subject: 'Synthetic override', body: 'Synthetic override body' },
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.source, 'site');
    assert.equal(saved.body.subject, 'Synthetic override');

    const after = await call('GET', `/api/sites/${siteA.id}/client-message-templates`);
    const overridden = after.body.find(row => row.code === 'progress_update' && row.locale === 'it');
    assert.equal(overridden.subject, 'Synthetic override');
    assert.equal(overridden.source, 'site');
    const untouched = after.body.find(row => row.code === 'progress_update' && row.locale === 'en');
    assert.equal(untouched.source, 'default', 'an override is per code and locale only');
  });
});
