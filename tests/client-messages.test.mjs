import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { openSqliteTestDb, openTestDb, isPg } from './helpers/db.mjs';
import { authFixture } from './helpers/auth.mjs';
import { createSite } from '../server/repository.mjs';
import {
  listClientMessages, getClientMessage, createClientMessage, updateClientMessage, deleteClientMessage,
  listClientMessageTemplates, upsertClientMessageTemplate, renderClientMessageTemplate,
} from '../server/client-messages.mjs';

const pgSkip = isPg ? false : 'PostgreSQL not available locally';
const validation = error => error.status === 400 && error.code === 'VALIDATION_ERROR';
const notFound = error => error.status === 404 && error.code === 'MESSAGE_NOT_FOUND';
const forbidden = error => error.status === 403;
const siteNotFound = error => error.status === 404 && error.code === 'SITE_NOT_FOUND';

for (const driver of ['sqlite', 'pg']) test(`client messages ${driver}`, { skip: driver === 'pg' ? pgSkip : false }, async t => {
  const database = await (driver === 'sqlite' ? openSqliteTestDb() : openTestDb());
  const db = database.db;
  t.after(database.close);
  const auth = await authFixture(db);

  const siteA = await createSite(db, { code: randomUUID(), name: 'Synthetic client site A' });
  const siteB = await createSite(db, { code: randomUUID(), name: 'Synthetic client site B' });
  for (const role of ['owner', 'editor', 'verifier', 'viewer']) {
    await db.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)',
      siteA.id, auth.users[role].id, role);
  }
  // The owner also belongs to site B, so a message there is legitimate for
  // them and invisible to the viewer, who only belongs to site A.
  await db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'owner')", siteB.id, auth.users.owner.id);

  const recipient = (email, kind = 'to', name = null) => ({ email, name, kind });
  const base = {
    site_id: siteA.id,
    subject: 'Synthetic subject',
    body: 'Synthetic body',
    locale: 'it',
    recipients: [recipient('client@example.invalid')],
  };
  const create = (overrides, user = auth.users.owner) => createClientMessage(db, { ...base, ...overrides }, user);

  await t.test('subject and body are required and bounded', async () => {
    await assert.rejects(() => create({ subject: '   ' }), validation);
    await assert.rejects(() => create({ subject: undefined }), validation);
    await assert.rejects(() => create({ subject: 'x'.repeat(201) }), validation);
    await assert.rejects(() => create({ body: '   ' }), validation);
    await assert.rejects(() => create({ body: undefined }), validation);
    await assert.rejects(() => create({ body: 'x'.repeat(20001) }), validation);
    await assert.rejects(() => create({ locale: 'fr' }), validation);
    await assert.rejects(() => create({ activity_ref: 'x'.repeat(121) }), validation);
  });

  await t.test('recipients are validated conservatively', async () => {
    await assert.rejects(() => create({ recipients: [] }), validation);
    await assert.rejects(() => create({ recipients: undefined }), validation);
    await assert.rejects(() => create({ recipients: [recipient('not-an-email')] }), validation);
    await assert.rejects(() => create({ recipients: [recipient('two@@example.invalid')] }), validation);
    await assert.rejects(() => create({ recipients: [recipient('client@example')] }), validation);
    await assert.rejects(() => create({ recipients: [recipient('a b@example.invalid')] }), validation);
    await assert.rejects(() => create({
      recipients: [recipient('client@example.invalid'), recipient('CLIENT@example.invalid')],
    }), validation);
    await assert.rejects(() => create({ recipients: [recipient('client@example.invalid', 'cc')] }), validation);
    await assert.rejects(() => create({ recipients: [recipient('client@example.invalid', 'bcc')] }), validation);
    await assert.rejects(() => create({
      recipients: [recipient('client@example.invalid', 'reply-to')],
    }), validation);
    const many = Array.from({ length: 51 }, (_, index) => recipient(`client${index}@example.invalid`));
    await assert.rejects(() => create({ recipients: many }), validation);
    // The same address may be a direct recipient and a copy: the bucket differs.
    const both = await create({ recipients: [recipient('client@example.invalid'), recipient('CLIENT@example.invalid', 'cc')] });
    assert.deepEqual(both.recipients.map(row => [row.email, row.kind, row.ordinal]),
      [['client@example.invalid', 'to', 0], ['CLIENT@example.invalid', 'cc', 1]]);
  });

  await t.test('only owner and editor write, every role reads', async () => {
    await assert.rejects(() => create({}, auth.users.viewer), forbidden);
    await assert.rejects(() => create({}, auth.users.verifier), forbidden);
    const created = await create({}, auth.users.editor);
    assert.equal(created.site_id, siteA.id);
    assert.equal(created.created_by, auth.users.editor.id);
    const listed = await listClientMessages(db, { siteId: siteA.id }, auth.users.viewer);
    assert.ok(listed.some(message => message.id === created.id));
    assert.equal((await getClientMessage(db, created.id, auth.users.viewer)).subject, created.subject);
  });

  await t.test('a message lists newest first and keeps a stable recipient order', async () => {
    const first = await create({
      subject: 'First',
      recipients: [
        recipient('one@example.invalid', 'to', 'Example One'),
        recipient('two@example.invalid', 'cc', 'Example Two'),
        recipient('three@example.invalid', 'bcc'),
      ],
    });
    const second = await create({ subject: 'Second' });
    await db.run('UPDATE client_messages SET created_at = ? WHERE id = ?', '2026-01-01T00:00:00.000Z', first.id);
    await db.run('UPDATE client_messages SET created_at = ? WHERE id = ?', '2026-01-02T00:00:00.000Z', second.id);
    const listed = await listClientMessages(db, { siteId: siteA.id }, auth.users.viewer);
    const justCreated = listed.filter(message => [first.id, second.id].includes(message.id));
    assert.deepEqual(justCreated.map(message => message.id), [second.id, first.id]);
    const ordered = listed.find(message => message.id === first.id);
    assert.deepEqual(ordered.recipients.map(row => [row.ordinal, row.kind, row.name]),
      [[0, 'to', 'Example One'], [1, 'cc', 'Example Two'], [2, 'bcc', null]]);
  });

  await t.test('activity_ref is optional, trimmed and stored as null when empty', async () => {
    const without = await create({ activity_ref: '   ' });
    assert.equal(without.activity_ref, null);
    const withRef = await create({ activity_ref: '  WBS-1.2  ' });
    assert.equal(withRef.activity_ref, 'WBS-1.2');
  });

  await t.test('a message of another site is a 404, never a 403 leak', async () => {
    const other = await createClientMessage(db, { ...base, site_id: siteB.id, subject: 'Site B only' }, auth.users.owner);
    const listedA = await listClientMessages(db, { siteId: siteA.id }, auth.users.viewer);
    assert.ok(!listedA.some(message => message.id === other.id));
    await assert.rejects(() => listClientMessages(db, { siteId: siteB.id }, auth.users.viewer), siteNotFound);
    await assert.rejects(() => getClientMessage(db, other.id, auth.users.viewer), notFound);
    await assert.rejects(() => updateClientMessage(db, other.id, { subject: 'Hijack' }, auth.users.viewer), notFound);
    await assert.rejects(() => deleteClientMessage(db, other.id, auth.users.viewer), notFound);
    // The owner belongs to both sites; naming site A while updating a site B
    // message cannot move it and must not confirm that the message exists.
    await assert.rejects(() => updateClientMessage(db, other.id, { site_id: siteA.id, subject: 'Moved' }, auth.users.owner), notFound);
    assert.equal((await getClientMessage(db, other.id, auth.users.owner)).site_id, siteB.id);
  });

  await t.test('update replaces the recipient set atomically and keeps ordinals stable', async () => {
    const created = await create({
      subject: 'Before',
      recipients: [recipient('old-one@example.invalid'), recipient('old-two@example.invalid', 'cc')],
    });
    const updated = await updateClientMessage(db, created.id, {
      subject: 'After',
      recipients: [
        recipient('new-one@example.invalid', 'to', 'Example One'),
        recipient('new-two@example.invalid', 'to', 'Example Two'),
        recipient('new-three@example.invalid', 'bcc'),
      ],
    }, auth.users.editor);
    assert.equal(updated.subject, 'After');
    assert.deepEqual(updated.recipients.map(row => [row.ordinal, row.email, row.kind]),
      [[0, 'new-one@example.invalid', 'to'], [1, 'new-two@example.invalid', 'to'], [2, 'new-three@example.invalid', 'bcc']]);
    assert.ok(!updated.recipients.some(row => row.email.startsWith('old-')));
    const stored = await db.all('SELECT email FROM client_message_recipients WHERE message_id = ? ORDER BY ordinal', created.id);
    assert.deepEqual(stored.map(row => row.email),
      ['new-one@example.invalid', 'new-two@example.invalid', 'new-three@example.invalid']);
    // Omitting recipients leaves the current set untouched.
    const partial = await updateClientMessage(db, created.id, { subject: 'Partial' }, auth.users.editor);
    assert.equal(partial.recipients.length, 3);
    // An invalid replacement rolls back: the previous set is still there.
    await assert.rejects(() => updateClientMessage(db, created.id, { recipients: [] }, auth.users.editor), validation);
    assert.equal((await getClientMessage(db, created.id, auth.users.owner)).recipients.length, 3);
  });

  await t.test('only owner and editor delete, and recipients go with the message', async () => {
    const created = await create({ recipients: [recipient('delete@example.invalid')] });
    await assert.rejects(() => deleteClientMessage(db, created.id, auth.users.viewer), forbidden);
    const deleted = await deleteClientMessage(db, created.id, auth.users.editor);
    assert.deepEqual(deleted, { id: created.id, site_id: siteA.id });
    await assert.rejects(() => getClientMessage(db, created.id, auth.users.owner), notFound);
    assert.deepEqual(await db.all('SELECT * FROM client_message_recipients WHERE message_id = ?', created.id), []);
  });

  await t.test('templates merge the built-in defaults with the site overrides', async () => {
    const fresh = await createSite(db, { code: randomUUID(), name: 'Synthetic template site' });
    await db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'owner')", fresh.id, auth.users.owner.id);
    await db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'viewer')", fresh.id, auth.users.viewer.id);
    const defaults = await listClientMessageTemplates(db, { siteId: fresh.id }, auth.users.viewer);
    assert.deepEqual(defaults.map(row => [row.code, row.locale, row.source]),
      [['deviation_notice', 'it', 'default'], ['deviation_notice', 'en', 'default'],
        ['progress_update', 'it', 'default'], ['progress_update', 'en', 'default']]);
    assert.ok(defaults.every(row => row.id === null && row.updated_at === null));
    assert.ok(defaults.every(row => row.subject.includes('{site}')));

    const override = await upsertClientMessageTemplate(db, {
      site_id: fresh.id, code: 'Progress_Update', locale: 'it',
      subject: 'Oggetto personalizzato per {site}', body: 'Corpo personalizzato: {summary}',
    }, auth.users.owner);
    assert.equal(override.code, 'progress_update');
    assert.equal(override.source, 'site');
    assert.ok(override.id);

    const merged = await listClientMessageTemplates(db, { siteId: fresh.id }, auth.users.viewer);
    assert.equal(merged.length, 4);
    const italian = merged.find(row => row.code === 'progress_update' && row.locale === 'it');
    assert.equal(italian.source, 'site');
    assert.equal(italian.subject, 'Oggetto personalizzato per {site}');
    const english = merged.find(row => row.code === 'progress_update' && row.locale === 'en');
    assert.equal(english.source, 'default');

    const again = await upsertClientMessageTemplate(db, {
      site_id: fresh.id, code: 'progress_update', locale: 'it',
      subject: 'Secondo oggetto', body: 'Secondo corpo',
    }, auth.users.owner);
    assert.equal(again.id, override.id);
    assert.equal((await listClientMessageTemplates(db, { siteId: fresh.id }, auth.users.viewer))
      .find(row => row.code === 'progress_update' && row.locale === 'it').subject, 'Secondo oggetto');

    await upsertClientMessageTemplate(db, {
      site_id: fresh.id, code: 'diary_summary', locale: 'en', subject: 'Custom', body: 'Custom body',
    }, auth.users.owner);
    const withCustom = await listClientMessageTemplates(db, { siteId: fresh.id }, auth.users.viewer);
    assert.ok(withCustom.some(row => row.code === 'diary_summary' && row.locale === 'en' && row.source === 'site'));
    assert.ok(!withCustom.some(row => row.code === 'diary_summary' && row.locale === 'it'));
    await assert.rejects(() => upsertClientMessageTemplate(db, {
      site_id: fresh.id, code: 'progress_update', locale: 'it', subject: 'Nope', body: 'Nope',
    }, auth.users.viewer), forbidden);
  });

  await t.test('render replaces known placeholders and leaves unknown ones visible', async () => {
    const rendered = renderClientMessageTemplate('progress_update', 'it', {
      site: 'Synthetic site', date: '2026-12-05', summary: 'Work is on schedule',
    });
    assert.equal(rendered.code, 'progress_update');
    assert.equal(rendered.locale, 'it');
    assert.ok(rendered.subject.includes('Synthetic site'));
    assert.ok(rendered.body.includes('Work is on schedule'));
    assert.ok(!rendered.body.includes('{site}'));
    assert.ok(!rendered.body.includes('{summary}'));
    assert.ok(rendered.body.includes('{activity_ref}'));

    const partial = renderClientMessageTemplate('deviation_notice', 'en', { summary: 'Example deviation' });
    assert.ok(partial.body.includes('Example deviation'));
    assert.ok(partial.subject.includes('{site}'));
    assert.equal(renderClientMessageTemplate('unknown_code', 'it', {}), null);
    assert.equal(renderClientMessageTemplate('progress_update', 'fr', {}), null);
  });

  await t.test('a stale partial update is a conflict, not a silent overwrite', async () => {
    const created = await createClientMessage(db, {
      site_id: siteA.id, subject: 'Original', body: 'Body', locale: 'it',
      recipients: [{ email: 'first@example.invalid' }],
    }, auth.users.owner);
    assert.equal(created.version, 0);

    // First writer changes the recipient set and keeps the subject.
    const first = await updateClientMessage(db, created.id, {
      recipients: [{ email: 'second@example.invalid', kind: 'to' }], version: 0,
    }, auth.users.owner);
    assert.equal(first.subject, 'Original');
    assert.equal(first.version, 1);
    assert.deepEqual(first.recipients.map(r => r.email), ['second@example.invalid']);

    // Second writer still holds version 0 and would otherwise restore the old
    // subject over the first writer's field.
    await assert.rejects(
      () => updateClientMessage(db, created.id, { subject: 'Late', version: 0 }, auth.users.owner),
      error => error.code === 'MESSAGE_CONFLICT');

    const after = await getClientMessage(db, created.id, auth.users.owner);
    assert.equal(after.subject, 'Original');
    assert.equal(after.version, 1);
  });

  await t.test('sequential partial updates keep the fields they do not touch', async () => {
    const created = await createClientMessage(db, {
      site_id: siteA.id, subject: 'Keep me', body: 'First body', locale: 'en',
      activity_ref: 'WBS-1', recipients: [{ email: 'a@example.invalid' }],
    }, auth.users.owner);
    const one = await updateClientMessage(db, created.id, { body: 'Second body' }, auth.users.owner);
    const two = await updateClientMessage(db, created.id, { subject: 'Changed' }, auth.users.owner);
    assert.equal(one.activity_ref, 'WBS-1');
    assert.equal(two.body, 'Second body');
    assert.equal(two.activity_ref, 'WBS-1');
    assert.equal(two.version, 2);
  });
});
