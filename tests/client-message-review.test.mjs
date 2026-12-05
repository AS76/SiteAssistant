import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { openSqliteTestDb, openTestDb, isPg } from './helpers/db.mjs';
import { authFixture } from './helpers/auth.mjs';
import { createSite } from '../server/repository.mjs';
import {
  createClientMessage, getClientMessage, updateClientMessage, deleteClientMessage,
  transitionClientMessage, listClientMessageStateEvents,
} from '../server/client-messages.mjs';

const pgSkip = isPg ? false : 'PostgreSQL not available locally';
const validation = error => error.status === 400 && error.code === 'VALIDATION_ERROR';
const notFound = error => error.status === 404 && error.code === 'MESSAGE_NOT_FOUND';
const forbidden = error => error.status === 403;
const locked = error => error.status === 409 && error.code === 'CLIENT_MESSAGE_LOCKED';
const refused = error => error.status === 409 && error.code === 'CLIENT_MESSAGE_TRANSITION';
const asPair = events => events.map(event => `${event.from_state}->${event.to_state}`).sort();

for (const driver of ['sqlite', 'pg']) test(`client message review ${driver}`, { skip: driver === 'pg' ? pgSkip : false }, async t => {
  const database = await (driver === 'sqlite' ? openSqliteTestDb() : openTestDb());
  const db = database.db;
  t.after(database.close);
  const auth = await authFixture(db);

  const siteA = await createSite(db, { code: randomUUID(), name: 'Synthetic review site A' });
  const siteB = await createSite(db, { code: randomUUID(), name: 'Synthetic review site B' });
  for (const role of ['owner', 'editor', 'verifier', 'viewer']) {
    await db.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)',
      siteA.id, auth.users[role].id, role);
  }
  await db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'owner')", siteB.id, auth.users.owner.id);

  const create = (overrides = {}, user = auth.users.editor) => createClientMessage(db, {
    site_id: siteA.id,
    subject: 'Synthetic review subject',
    body: 'Synthetic review body',
    locale: 'it',
    recipients: [{ email: 'client@example.invalid' }],
    ...overrides,
  }, user);
  const move = (id, to, user = auth.users.owner, note) => transitionClientMessage(db, id,
    note === undefined ? { to } : { to, note }, user);
  const events = async (id, user = auth.users.viewer) => listClientMessageStateEvents(db, id, user);
  const auditRows = async id => (await db.all(`SELECT * FROM audit_events
    WHERE entity_type = 'client_message' AND entity_id = ? ORDER BY at, id`, id))
    .map(row => ({ ...row, changes: typeof row.changes === 'string' ? JSON.parse(row.changes) : row.changes }));

  await t.test('a message starts as a draft and moves through review with recorded actors', async () => {
    const created = await create();
    assert.equal(created.state, 'draft');
    assert.equal(created.approved_at, null);
    assert.equal(created.approved_by, null);
    assert.deepEqual(await events(created.id), []);

    const submitted = await move(created.id, 'in_review', auth.users.editor);
    assert.equal(submitted.state, 'in_review');
    const approved = await move(created.id, 'approved', auth.users.owner);
    assert.equal(approved.state, 'approved');
    assert.equal(approved.approved_by, auth.users.owner.id);
    assert.ok(Number.isFinite(Date.parse(approved.approved_at)));

    const history = await events(created.id);
    assert.equal(history.length, 2);
    assert.deepEqual(asPair(history), ['draft->in_review', 'in_review->approved']);
    const actors = new Map(history.map(event => [`${event.from_state}->${event.to_state}`, event.actor]));
    assert.equal(actors.get('draft->in_review'), auth.users.editor.id);
    assert.equal(actors.get('in_review->approved'), auth.users.owner.id);
    assert.ok(history.every(event => event.note === null));
    assert.ok(history.every(event => event.actor_name));
    assert.ok(history[0].at <= history[1].at);

    const audit = await auditRows(created.id);
    assert.equal(audit.length, 2);
    assert.ok(audit.every(row => row.site_id === siteA.id));
    assert.deepEqual(audit.map(row => row.changes.state.from).sort(), ['draft', 'in_review']);
    assert.deepEqual(audit.map(row => row.changes.state.to).sort(), ['approved', 'in_review']);
    assert.deepEqual(audit.map(row => row.actor).sort(), [auth.users.editor.id, auth.users.owner.id].sort());
  });

  await t.test('an editor sends for review but cannot approve', async () => {
    const created = await create();
    await move(created.id, 'in_review', auth.users.editor);
    // Approval and rejection belong to the owner: the author's side cannot sign
    // off its own work.
    await assert.rejects(() => move(created.id, 'approved', auth.users.editor), forbidden);
    await assert.rejects(() => move(created.id, 'rejected', auth.users.editor, 'Not my call'), forbidden);
    assert.equal((await getClientMessage(db, created.id, auth.users.owner)).state, 'in_review');
    // A reader without a write role cannot move anything either.
    await assert.rejects(() => move(created.id, 'approved', auth.users.viewer), forbidden);
    await assert.rejects(() => move(created.id, 'rejected', auth.users.verifier, 'Not my call'), forbidden);
    assert.equal((await getClientMessage(db, created.id, auth.users.owner)).state, 'in_review');
  });

  await t.test('draft cannot jump to approved or be rejected before review, and unknown targets are invalid', async () => {
    const created = await create();
    await assert.rejects(() => move(created.id, 'approved'), refused);
    await assert.rejects(() => move(created.id, 'rejected', auth.users.owner, 'Synthetic note'), refused);
    await assert.rejects(() => transitionClientMessage(db, created.id, { to: 'sent' }, auth.users.owner), validation);
    await assert.rejects(() => transitionClientMessage(db, created.id, {}, auth.users.owner), validation);
    await assert.rejects(() => transitionClientMessage(db, created.id, { to: 42 }, auth.users.owner), validation);
    assert.equal((await getClientMessage(db, created.id, auth.users.owner)).state, 'draft');
    assert.deepEqual(await events(created.id), []);

    await move(created.id, 'in_review', auth.users.editor);
    await assert.rejects(() => move(created.id, 'in_review', auth.users.editor), refused);
    await assert.rejects(() => move(created.id, 'draft', auth.users.editor), refused);
    assert.equal((await getClientMessage(db, created.id, auth.users.owner)).state, 'in_review');
  });

  await t.test('a draft is cancelled without review, and a cancelled message stays cancelled', async () => {
    const created = await create();
    const cancelled = await move(created.id, 'cancelled', auth.users.editor);
    assert.equal(cancelled.state, 'cancelled');
    for (const target of ['in_review', 'approved', 'rejected', 'draft']) {
      await assert.rejects(() => move(created.id, target, auth.users.owner, 'Synthetic note'), refused);
    }
    assert.equal((await getClientMessage(db, created.id, auth.users.owner)).state, 'cancelled');
  });

  await t.test('an approved message is frozen for edit, delete and every transition', async () => {
    const created = await create();
    await move(created.id, 'in_review', auth.users.editor);
    await move(created.id, 'approved');
    const historyBefore = await events(created.id);
    const auditBefore = (await auditRows(created.id)).length;

    await assert.rejects(() => updateClientMessage(db, created.id, { subject: 'Late change' }, auth.users.owner), locked);
    await assert.rejects(() => updateClientMessage(db, created.id, { recipients: [] }, auth.users.owner), locked);
    await assert.rejects(() => deleteClientMessage(db, created.id, auth.users.owner), locked);
    for (const target of ['in_review', 'approved', 'rejected', 'draft', 'cancelled']) {
      await assert.rejects(() => move(created.id, target, auth.users.owner, 'Synthetic note'), refused);
    }

    const after = await getClientMessage(db, created.id, auth.users.owner);
    assert.equal(after.state, 'approved');
    assert.equal(after.subject, 'Synthetic review subject');
    assert.equal(after.recipients.length, 1);
    assert.deepEqual(await events(created.id), historyBefore);
    assert.equal((await auditRows(created.id)).length, auditBefore);
  });

  await t.test('a message in review cannot be edited or deleted', async () => {
    const created = await create();
    await move(created.id, 'in_review', auth.users.editor);
    await assert.rejects(() => updateClientMessage(db, created.id, { body: 'New body' }, auth.users.editor), locked);
    await assert.rejects(() => updateClientMessage(db, created.id, {
      recipients: [{ email: 'other@example.invalid' }],
    }, auth.users.owner), locked);
    await assert.rejects(() => deleteClientMessage(db, created.id, auth.users.owner), locked);
    const after = await getClientMessage(db, created.id, auth.users.owner);
    assert.equal(after.body, 'Synthetic review body');
    assert.deepEqual(after.recipients.map(row => row.email), ['client@example.invalid']);
    assert.equal(after.state, 'in_review');
  });

  await t.test('rejection needs a note and returns the message to draft for rework', async () => {
    const created = await create();
    await move(created.id, 'in_review', auth.users.editor);
    await assert.rejects(() => move(created.id, 'rejected', auth.users.owner), validation);
    await assert.rejects(() => move(created.id, 'rejected', auth.users.owner, '  '), validation);
    await assert.rejects(() => move(created.id, 'rejected', auth.users.owner, ' no'), validation);
    await assert.rejects(() => move(created.id, 'rejected', auth.users.owner, 'x'.repeat(2001)), validation);

    const rejected = await move(created.id, 'rejected', auth.users.owner, '  Missing the delivery date  ');
    assert.equal(rejected.state, 'rejected');
    const history = await events(created.id);
    assert.equal(history.at(-1).note, 'Missing the delivery date');
    // Rework is full edit, then back for review.
    const reworked = await updateClientMessage(db, created.id, { body: 'Body with the date' }, auth.users.editor);
    assert.equal(reworked.body, 'Body with the date');
    const redraft = await move(created.id, 'draft', auth.users.editor);
    assert.equal(redraft.state, 'draft');
    assert.deepEqual(asPair(await events(created.id)), ['draft->in_review', 'in_review->rejected', 'rejected->draft']);
  });

  await t.test('a cancelled message is deleted by the owner and takes its history with it', async () => {
    const created = await create();
    await move(created.id, 'in_review', auth.users.editor);
    await move(created.id, 'rejected', auth.users.owner, 'Synthetic reason');
    await move(created.id, 'cancelled', auth.users.editor);
    assert.equal((await events(created.id)).length, 3);
    await assert.rejects(() => updateClientMessage(db, created.id, { subject: 'Too late' }, auth.users.owner), locked);
    // The editor wrote it, but withdrawing a closed message is the owner's call.
    await assert.rejects(() => deleteClientMessage(db, created.id, auth.users.editor), forbidden);
    await deleteClientMessage(db, created.id, auth.users.owner);
    await assert.rejects(() => getClientMessage(db, created.id, auth.users.owner), notFound);
    assert.deepEqual(await db.all('SELECT * FROM client_message_state_events WHERE message_id = ?', created.id), []);
  });

  await t.test('the history is append-only and cannot be detached from a live message', async () => {
    const created = await create();
    await move(created.id, 'in_review', auth.users.editor);
    const [event] = await events(created.id);
    await assert.rejects(() => db.run("UPDATE client_message_state_events SET to_state = 'approved' WHERE id = ?", event.id),
      /append-only/);
    await assert.rejects(() => db.run('DELETE FROM client_message_state_events WHERE id = ?', event.id), /append-only/);
    assert.equal((await events(created.id)).length, 1);
  });

  await t.test('a message of another site is a 404 for every transition and for its history', async () => {
    const other = await createClientMessage(db, {
      site_id: siteB.id, subject: 'Site B only', body: 'Body', locale: 'en',
      recipients: [{ email: 'client@example.invalid' }],
    }, auth.users.owner);
    for (const target of ['in_review', 'approved', 'rejected', 'draft', 'cancelled']) {
      await assert.rejects(() => move(other.id, target, auth.users.viewer, 'Synthetic note'), notFound);
      await assert.rejects(() => move(other.id, target, auth.users.editor, 'Synthetic note'), notFound);
    }
    await assert.rejects(() => events(other.id, auth.users.viewer), notFound);
    // The owner belongs to both sites, so the transition is legitimate there
    // and never moves the message into this site.
    const moved = await move(other.id, 'in_review', auth.users.owner);
    assert.equal(moved.site_id, siteB.id);
    assert.equal(moved.state, 'in_review');
  });

  await t.test('a failed audit write leaves the state and the history where they were', async () => {
    const created = await create();
    const failing = {
      ...db,
      transaction: fn => db.transaction(tx => fn({
        ...tx,
        run(sql, ...args) {
          if (/INSERT INTO audit_events/i.test(sql)) throw new Error('synthetic audit failure');
          return tx.run(sql, ...args);
        },
      })),
    };
    await assert.rejects(() => transitionClientMessage(failing, created.id, { to: 'in_review' }, auth.users.editor),
      /synthetic audit failure/);
    const after = await getClientMessage(db, created.id, auth.users.owner);
    assert.equal(after.state, 'draft');
    assert.equal(after.version, 0);
    assert.deepEqual(await events(created.id), []);
    assert.deepEqual(await auditRows(created.id), []);
  });

  await t.test('a stale approval cannot freeze replacement content', async () => {
    const created = await createClientMessage(db, {
      site_id: siteA.id, subject: 'Cycle', body: 'First text', locale: 'it',
      recipients: [{ email: 'cycle@example.invalid' }],
    }, auth.users.owner);
    await transitionClientMessage(db, created.id, { to: 'in_review' }, auth.users.owner);
    // The reviewer reads the message here.
    const observed = await getClientMessage(db, created.id, auth.users.owner);

    // Meanwhile the author is rejected, reworks the text and resubmits.
    await transitionClientMessage(db, created.id, { to: 'rejected', note: 'Rewrite the dates' }, auth.users.owner);
    await transitionClientMessage(db, created.id, { to: 'draft' }, auth.users.owner);
    await updateClientMessage(db, created.id, { body: 'Second text' }, auth.users.owner);
    await transitionClientMessage(db, created.id, { to: 'in_review' }, auth.users.owner);

    // The stale approval still names the version it read: it must not freeze the
    // replacement text under the reviewer's name.
    await assert.rejects(
      () => transitionClientMessage(db, created.id, { to: 'approved', version: observed.version }, auth.users.owner),
      error => error.code === 'CLIENT_MESSAGE_TRANSITION');
    const current = await getClientMessage(db, created.id, auth.users.owner);
    assert.equal(current.state, 'in_review');
    assert.equal(current.body, 'Second text');
  });

  await t.test('a message that became cancelled cannot be deleted under a draft read', async () => {
    const created = await createClientMessage(db, {
      site_id: siteA.id, subject: 'Delete guard', body: 'Text', locale: 'it',
      recipients: [{ email: 'guard@example.invalid' }],
    }, auth.users.owner);
    const observed = await getClientMessage(db, created.id, auth.users.owner);
    await transitionClientMessage(db, created.id, { to: 'cancelled' }, auth.users.owner);
    // The editor still holds the draft they saw; the delete names that state and
    // version, so it cannot remove what is now cancelled at a stale version.
    await assert.rejects(
      () => deleteClientMessage(db, created.id, auth.users.editor),
      error => error.status === 409 || error.status === 403);
    assert.equal((await getClientMessage(db, created.id, auth.users.owner)).state, 'cancelled');
  });
});
