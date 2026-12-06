import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { Readable, Writable } from 'node:stream';

import { openSqliteTestDb, openTestDb, isPg } from './helpers/db.mjs';
import { authFixture } from './helpers/auth.mjs';
import { MemoryObjectStorage } from './helpers/object-storage.mjs';
import { createSite } from '../server/repository.mjs';
import { createServer } from '../server/http.mjs';
import { snapshotHash } from '../server/correspondence.mjs';

const pgSkip = isPg ? false : 'PostgreSQL not available locally';
const pdf = Buffer.from('%PDF-1.7\nSynthetic correspondence\n%%EOF\n');
const png = Buffer.from('synthetic png bytes');
const base64 = value => value.toString('base64');
const pdfInput = { filename: 'synthetic-correspondence.pdf', content_type: 'application/pdf', data_base64: base64(pdf) };
const pngInput = { filename: 'synthetic-letter.png', content_type: 'image/png', data_base64: base64(png) };
const textSha = value => createHash('sha256').update(value).digest('hex');

// A real Writable exercises pipeline without opening a socket, so the download
// route is tested as it streams rather than through a JSON shortcut.
function invoke(server, path, { method = 'GET', body, rawBody, cookie, headers = {} } = {}) {
  const bytes = rawBody ?? (body === undefined ? null : Buffer.from(JSON.stringify(body)));
  const request = Readable.from(bytes ? [bytes] : []);
  Object.assign(request, {
    url: path, method,
    headers: { 'content-type': 'application/json', ...headers, ...(cookie ? { cookie } : {}) },
    socket: { remoteAddress: '127.0.0.1' },
  });
  const chunks = [], responseHeaders = {};
  const response = new Writable({ write(chunk, encoding, done) { chunks.push(Buffer.from(chunk)); done(); } });
  response.setHeader = (name, value) => { responseHeaders[name.toLowerCase()] = value; };
  response.writeHead = (status, extra = {}) => {
    response.status = status; response.headersSent = true;
    for (const [name, value] of Object.entries(extra)) response.setHeader(name, value);
  };
  return new Promise(resolve => {
    response.on('error', () => {});
    response.on('close', () => {
      const raw = Buffer.concat(chunks);
      resolve({
        status: response.status, headers: responseHeaders, raw, complete: response.writableFinished,
        body: responseHeaders['content-type']?.startsWith('application/json') && raw.length
          ? JSON.parse(raw.toString()) : null,
      });
    });
    server.emit('request', request, response);
  });
}

for (const driver of ['sqlite', 'pg']) test(`correspondence register ${driver}`,
  { skip: driver === 'pg' ? pgSkip : false }, async t => {
    const database = await (driver === 'sqlite' ? openSqliteTestDb() : openTestDb());
    const db = database.db;
    t.after(database.close);
    const auth = await authFixture(db);
    const storage = new MemoryObjectStorage();
    const server = createServer(db, { storage });
    const call = (method, path, options = {}) => invoke(server, path, { method, ...options });

    // The register reuses the strict documents module: every test site grants it
    // explicitly to editor, verifier and viewer unless the test is about the gate.
    const grant = (site, userId) => db.run(`INSERT INTO member_module_access
      (id, site_id, user_id, module, allowed, created_at, updated_at)
      VALUES (?, ?, ?, 'documents', TRUE, ?, ?)`,
    randomUUID(), site.id, userId, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');

    const newSite = async (label, { documentsGrant = true } = {}) => {
      const site = await createSite(db, { code: randomUUID(), name: `Synthetic correspondence ${label}` });
      for (const role of ['owner', 'editor', 'verifier', 'viewer']) {
        await db.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)',
          site.id, auth.users[role].id, role);
      }
      if (documentsGrant) {
        for (const role of ['editor', 'verifier', 'viewer']) await grant(site, auth.users[role].id);
      }
      return site;
    };

    const draftRevision = async (site, label = 'A', role = 'editor') => {
      const document = await call('POST', '/api/documents', {
        cookie: auth.cookies[role],
        body: {
          site_id: site.id, number: `DOC-${randomUUID().slice(0, 8).toUpperCase()}`,
          title: 'Synthetic correspondence document', category: 'drawing', issuer: 'Synthetic issuer',
        },
      });
      assert.equal(document.status, 201);
      const revision = await call('POST', `/api/documents/${document.body.id}/revisions`, {
        cookie: auth.cookies[role], body: { label },
      });
      assert.equal(revision.status, 201);
      await call('POST', `/api/documents/revisions/${revision.body.id}/attachment`, {
        cookie: auth.cookies[role], body: pdfInput,
      });
      return { ...revision.body, documentNumber: document.body.number };
    };
    const issuedRevision = async (site, label = 'A', role = 'editor') => {
      const revision = await draftRevision(site, label, role);
      const issued = await call('POST', `/api/documents/revisions/${revision.id}/issue`, {
        cookie: auth.cookies.owner, body: {},
      });
      assert.equal(issued.status, 200);
      return { ...issued.body, documentNumber: revision.documentNumber };
    };

    const create = (site, overrides = {}, role = 'editor') => call('POST', '/api/correspondence', {
      cookie: auth.cookies[role],
      body: {
        site_id: site.id, kind: 'rfi', number: `RFI-${randomUUID().slice(0, 8).toUpperCase()}`,
        subject: 'Synthetic RFI subject', body: 'Synthetic RFI question', direction: 'outgoing',
        counterparty: 'Synthetic authority', response_required: true, ...overrides,
      },
    });
    const patch = (id, body, role = 'editor') =>
      call('PATCH', `/api/correspondence/${id}`, { cookie: auth.cookies[role], body });
    const event = (id, body, role = 'editor') =>
      call('POST', `/api/correspondence/${id}/events`, { cookie: auth.cookies[role], body });
    const items = (id, body, role = 'editor') =>
      call('POST', `/api/correspondence/${id}/transmittal-items`, { cookie: auth.cookies[role], body });
    const upload = (id, input = pdfInput, role = 'editor') =>
      call('POST', `/api/correspondence/${id}/attachment`, { cookie: auth.cookies[role], body: input });
    const download = (id, attachmentId, role = 'viewer') =>
      call('GET', `/api/correspondence/${id}/attachments/${attachmentId}`, { cookie: auth.cookies[role] });
    const remove = (id, attachmentId, role = 'editor') =>
      call('DELETE', `/api/correspondence/${id}/attachments/${attachmentId}`, { cookie: auth.cookies[role] });
    const detail = (id, role = 'viewer') =>
      call('GET', `/api/correspondence/${id}`, { cookie: auth.cookies[role] });
    const auditRows = site => db.all(`SELECT * FROM audit_events
      WHERE site_id = ? AND entity_type IN ('correspondence', 'correspondence_snapshot',
        'correspondence_transmittal_item') ORDER BY at, id`, site.id);

    await t.test('create records the act once, reads write nothing and the database owns numbering', async () => {
      const site = await newSite('create');
      const created = await create(site, {
        number: '  rfi-100  ', response_required: true, due_date: '2026-07-01',
        recipients: [{ kind: 'to', name: 'Synthetic recipient', email: 'recipient@example.invalid' }],
      });
      assert.equal(created.status, 201);
      assert.equal(created.body.kind, 'rfi');
      assert.equal(created.body.number, 'RFI-100');
      assert.equal(created.body.displayNumber, 'rfi-100');
      assert.equal(created.body.status, 'open');
      assert.equal(created.body.version, 1);
      assert.equal(created.body.responseRequired, true);
      assert.equal(created.body.dueDate, '2026-07-01');
      assert.equal(created.body.amendsCorrespondenceId, null);
      assert.deepEqual(created.body.recipients, [
        { kind: 'to', name: 'Synthetic recipient', email: 'recipient@example.invalid', ordinal: 1 },
      ]);
      assert.equal(created.body.events.length, 1);
      assert.equal(created.body.events[0].event, 'recorded');
      assert.equal(created.body.events[0].channel, null);
      assert.equal(created.body.events[0].effectiveAt, null);
      assert.equal(created.body.events[0].actorId, auth.users.editor.id);
      assert.ok(created.body.events[0].recordedAt);
      assert.equal(created.body.events[0].version, 1);
      assert.deepEqual(created.body.snapshots, []);

      const audit = await auditRows(site);
      assert.equal(audit.length, 1);
      assert.equal(audit[0].entity_type, 'correspondence');
      assert.equal(audit[0].action, 'create');
      assert.equal(audit[0].actor, auth.users.editor.id);
      assert.equal(JSON.parse(audit[0].changes).display_number, 'rfi-100');

      const read = await detail(created.body.id);
      assert.equal(read.status, 200);
      assert.equal(read.body.number, 'RFI-100');
      assert.equal((await auditRows(site)).length, 1, 'a read is not an act');
      const list = await call('GET', `/api/correspondence?site_id=${site.id}`, { cookie: auth.cookies.viewer });
      assert.equal(list.status, 200);
      assert.equal(list.body.length, 1);

      const duplicate = await create(site, { number: 'RFI-100' }, 'owner');
      assert.equal(duplicate.status, 409);
      assert.equal(duplicate.body.code, 'CORRESPONDENCE_NUMBER_EXISTS');
      assert.equal((await auditRows(site)).length, 1);

      // Numbering is unique per site and kind, not per site alone.
      assert.equal((await create(site, { kind: 'letter', number: 'RFI-100' })).status, 201);
      const other = await newSite('create other');
      assert.equal((await create(other, { number: 'RFI-100' })).status, 201);
    });

    await t.test('the strict module and the write role gate reads and writes', async () => {
      const site = await newSite('gate', { documentsGrant: false });
      const hidden = await call('GET', `/api/correspondence?site_id=${site.id}`, { cookie: auth.cookies.editor });
      assert.equal(hidden.status, 403);
      assert.equal(hidden.body.code, 'MODULE_FORBIDDEN');
      const editorWrite = await create(site);
      assert.equal(editorWrite.status, 403);
      assert.equal(editorWrite.body.code, 'MODULE_FORBIDDEN');
      for (const role of ['viewer', 'verifier']) {
        const denied = await create(site, {}, role);
        assert.equal(denied.status, 403, role);
        assert.equal(denied.body.code, 'FORBIDDEN', role);
      }

      await grant(site, auth.users.editor.id);
      assert.equal((await call('GET', `/api/correspondence?site_id=${site.id}`, { cookie: auth.cookies.editor })).status, 200);
      const created = await create(site);
      assert.equal(created.status, 201);
      const viewerHidden = await detail(created.body.id, 'viewer');
      assert.equal(viewerHidden.status, 403);
      assert.equal(viewerHidden.body.code, 'MODULE_FORBIDDEN');
      await grant(site, auth.users.viewer.id);
      assert.equal((await detail(created.body.id, 'viewer')).status, 200);
      const viewerWrite = await patch(created.body.id, { version: 1, subject: 'Synthetic update' }, 'viewer');
      assert.equal(viewerWrite.status, 403);
      assert.equal(viewerWrite.body.code, 'FORBIDDEN');
    });

    await t.test('content updates are versioned and freeze after transmission', async () => {
      const site = await newSite('update');
      const created = await create(site);
      assert.equal(created.status, 201);
      const id = created.body.id;

      const stale = await patch(id, { version: 99, subject: 'Synthetic stale' });
      assert.equal(stale.status, 409);
      assert.equal(stale.body.code, 'CORRESPONDENCE_CONFLICT');

      const updated = await patch(id, {
        version: 1, subject: 'Synthetic updated subject', body: 'Synthetic updated body',
        counterparty: 'Synthetic updated authority', due_date: '2026-08-01', response_required: false,
      });
      assert.equal(updated.status, 200);
      assert.equal(updated.body.version, 2);
      assert.equal(updated.body.subject, 'Synthetic updated subject');
      assert.equal(updated.body.responseRequired, false);

      const replay = await patch(id, { version: 1, subject: 'Synthetic replay' });
      assert.equal(replay.status, 409);
      assert.equal(replay.body.code, 'CORRESPONDENCE_CONFLICT');

      const transmitted = await event(id, { event: 'transmitted', channel: 'pec', version: 2 });
      assert.equal(transmitted.status, 200);
      assert.equal(transmitted.body.version, 3);
      assert.equal(transmitted.body.status, 'open');
      assert.equal(transmitted.body.snapshots.length, 1);

      const after = await patch(id, { version: 3, subject: 'Synthetic rewrite' });
      assert.equal(after.status, 409);
      assert.equal(after.body.code, 'CORRESPONDENCE_ALREADY_TRANSMITTED');
      assert.equal((await detail(id)).body.subject, 'Synthetic updated subject');
    });

    await t.test('transitions are kind-aware, answerable-only and terminal', async () => {
      const site = await newSite('transitions');

      const rfi = await create(site, { response_required: true });
      const answered = await event(rfi.body.id, { event: 'answered', version: 1 });
      assert.equal(answered.status, 200);
      assert.equal(answered.body.status, 'answered');
      const secondAnswer = await event(rfi.body.id, { event: 'answered', version: 2 });
      assert.equal(secondAnswer.status, 409);
      assert.equal(secondAnswer.body.code, 'CORRESPONDENCE_INVALID_TRANSITION');
      const closed = await event(rfi.body.id, { event: 'closed', version: 2 });
      assert.equal(closed.status, 200);
      assert.equal(closed.body.status, 'closed');
      const secondClose = await event(rfi.body.id, { event: 'closed', version: 3 });
      assert.equal(secondClose.status, 409);
      assert.equal(secondClose.body.code, 'CORRESPONDENCE_INVALID_TRANSITION');
      const closedCancel = await event(rfi.body.id, { event: 'cancelled', version: 3, note: 'Synthetic cancellation' });
      assert.equal(closedCancel.status, 409);
      assert.equal(closedCancel.body.code, 'CORRESPONDENCE_INVALID_TRANSITION');

      const notAnswerable = await create(site, { response_required: false });
      const refused = await event(notAnswerable.body.id, { event: 'answered', version: 1 });
      assert.equal(refused.status, 409);
      assert.equal(refused.body.code, 'CORRESPONDENCE_NOT_ANSWERABLE');
      assert.equal((await detail(notAnswerable.body.id)).body.status, 'open');

      const instruction = await create(site, { kind: 'instruction', response_required: true });
      assert.equal((await event(instruction.body.id, { event: 'answered', version: 1 })).body.status, 'answered');
      const letter = await create(site, { kind: 'letter', response_required: false });
      assert.equal((await event(letter.body.id, { event: 'closed', version: 1 })).body.status, 'closed');

      const naive = await create(site);
      const naiveInstant = await event(naive.body.id, {
        event: 'transmitted', channel: 'email', version: 1,
        effective_at: '2026-01-15T09:30:00', note: 'No offset supplied',
      });
      assert.equal(naiveInstant.status, 400);
      assert.equal(naiveInstant.body.code, 'VALIDATION_ERROR');
      const impossible = await event(naive.body.id, {
        event: 'transmitted', channel: 'email', version: 1,
        effective_at: '2026-02-30T09:30:00Z', note: 'Impossible calendar date',
      });
      assert.equal(impossible.status, 400);
      assert.equal(impossible.body.code, 'VALIDATION_ERROR');

      const cancellable = await create(site);
      const short = await event(cancellable.body.id, { event: 'cancelled', version: 1, note: 'ab' });
      assert.equal(short.status, 400);
      assert.equal(short.body.code, 'VALIDATION_ERROR');
      const cancelled = await event(cancellable.body.id, {
        event: 'cancelled', version: 1, note: 'Synthetic cancellation',
      });
      assert.equal(cancelled.status, 200);
      assert.equal(cancelled.body.status, 'cancelled');
      const secondCancel = await event(cancellable.body.id, {
        event: 'cancelled', version: 2, note: 'Synthetic second cancellation',
      });
      assert.equal(secondCancel.status, 409);
      assert.equal(secondCancel.body.code, 'CORRESPONDENCE_INVALID_TRANSITION');

      const transmitted = await create(site);
      const missingChannel = await event(transmitted.body.id, { event: 'transmitted', version: 1 });
      assert.equal(missingChannel.status, 400);
      const badChannel = await event(transmitted.body.id, {
        event: 'transmitted', channel: 'carrier-pigeon', version: 1,
      });
      assert.equal(badChannel.status, 400);
      const recorded = await event(transmitted.body.id, { event: 'recorded', version: 1 });
      assert.equal(recorded.status, 400);
    });

    await t.test('transmittal items name an exact issued revision and are replaced before transmission', async () => {
      const site = await newSite('items');
      const other = await newSite('items other');
      const transmittal = await create(site, {
        kind: 'transmittal', number: 'TRS-1', recipients: [{ kind: 'to', name: 'Synthetic recipient' }],
      });
      assert.equal(transmittal.status, 201);
      const id = transmittal.body.id;
      const first = await issuedRevision(site, 'A');

      const wrongKind = await create(site, { kind: 'rfi', number: 'RFI-ITEMS' });
      const notTransmittal = await items(wrongKind.body.id, { version: 1, items: [first.id] });
      assert.equal(notTransmittal.status, 400);
      assert.equal(notTransmittal.body.code, 'CORRESPONDENCE_NOT_TRANSMITTAL');

      const empty = await items(id, { version: 1, items: [] });
      assert.equal(empty.status, 400);
      assert.equal(empty.body.code, 'CORRESPONDENCE_ITEMS_REQUIRED');

      const draft = await draftRevision(site, 'D');
      const draftRefused = await items(id, { version: 1, items: [{ document_revision_id: draft.id }] });
      assert.equal(draftRefused.status, 409);
      assert.equal(draftRefused.body.code, 'CORRESPONDENCE_REVISION_NOT_ISSUED');

      const foreign = await issuedRevision(other, 'A');
      const crossSite = await items(id, { version: 1, items: [{ document_revision_id: foreign.id }] });
      assert.equal(crossSite.status, 404);
      assert.equal(crossSite.body.code, 'CORRESPONDENCE_REVISION_NOT_FOUND');

      const set = await items(id, { version: 1, items: [{ document_revision_id: first.id }] });
      assert.equal(set.status, 200);
      assert.equal(set.body.version, 2);
      assert.equal(set.body.items.length, 1);
      assert.equal(set.body.items[0].documentRevisionId, first.id);
      assert.equal(set.body.items[0].documentNumber, first.documentNumber);
      assert.equal(set.body.items[0].revisionLabel, 'A');

      const stale = await items(id, { version: 1, items: [first.id] });
      assert.equal(stale.status, 409);
      assert.equal(stale.body.code, 'CORRESPONDENCE_CONFLICT');

      const second = await issuedRevision(site, 'B');
      const replaced = await items(id, { version: 2, document_revision_ids: [first.id, second.id] });
      assert.equal(replaced.status, 200);
      assert.equal(replaced.body.items.length, 2);
      assert.equal(replaced.body.version, 3);

      const transmitted = await event(id, { event: 'transmitted', channel: 'portal', version: 3 });
      assert.equal(transmitted.status, 200);
      assert.equal(transmitted.body.snapshots.length, 1);
      assert.equal(transmitted.body.snapshots[0].content.kind, 'transmittal');
      // The evidence names the exact list that was transmitted, not only the
      // head's optional revision.
      assert.deepEqual(transmitted.body.snapshots[0].content.items, [
        { documentRevisionId: first.id, documentNumber: first.documentNumber, revisionLabel: 'A' },
        { documentRevisionId: second.id, documentNumber: second.documentNumber, revisionLabel: 'B' },
      ]);
      const frozen = await items(id, { version: 4, items: [first.id] });
      assert.equal(frozen.status, 409);
      assert.equal(frozen.body.code, 'CORRESPONDENCE_ALREADY_TRANSMITTED');
    });

    await t.test('a transmittal requires a to recipient and at least one item at transmission', async () => {
      const site = await newSite('transmittal');
      const noRecipient = await create(site, {
        kind: 'transmittal', number: 'TRS-NORECIPIENT', recipients: [{ kind: 'cc', name: 'Synthetic copy' }],
      });
      assert.equal(noRecipient.status, 400);
      assert.equal(noRecipient.body.code, 'VALIDATION_ERROR');

      const transmittal = await create(site, {
        kind: 'transmittal', number: 'TRS-EMPTY', recipients: [{ kind: 'to', name: 'Synthetic recipient' }],
      });
      const empty = await event(transmittal.body.id, { event: 'transmitted', channel: 'pec', version: 1 });
      assert.equal(empty.status, 409);
      assert.equal(empty.body.code, 'CORRESPONDENCE_ITEMS_REQUIRED');

      const revision = await issuedRevision(site, 'A');
      assert.equal((await items(transmittal.body.id, { version: 1, items: [revision.id] })).status, 200);
      const transmitted = await event(transmittal.body.id, { event: 'transmitted', channel: 'pec', version: 2 });
      assert.equal(transmitted.status, 200);
    });

    await t.test('attachments are multiple, downloadable and frozen with the snapshot manifest', async () => {
      const site = await newSite('attachments');
      const created = await create(site);
      const id = created.body.id;

      const first = await upload(id);
      assert.equal(first.status, 201);
      assert.equal(first.body.entity_type, 'correspondence');
      assert.equal(first.body.entity_id, id);
      assert.equal(first.body.mime, 'application/pdf');
      const second = await upload(id, pngInput);
      assert.equal(second.status, 201);
      assert.equal((await detail(id)).body.attachments.length, 2);

      const file = await download(id, first.body.id);
      assert.equal(file.status, 200);
      assert.equal(file.complete, true);
      assert.deepEqual(file.raw, pdf);
      assert.equal(file.headers['content-type'], 'application/pdf');

      assert.equal((await upload(id, pdfInput, 'viewer')).status, 403);
      const mismatch = await upload(id, {
        filename: 'synthetic-correspondence.pdf', content_type: 'image/png', data_base64: base64(pdf),
      });
      assert.equal(mismatch.status, 415);
      assert.equal(mismatch.body.code, 'UNSUPPORTED_MEDIA_TYPE');

      assert.equal((await remove(id, second.body.id)).status, 204);
      const afterFiles = await detail(id);
      assert.equal(afterFiles.body.attachments.length, 1);
      // Every file change advances the version: a stale reviewer cannot
      // snapshot an attachment set they did not see.
      const currentVersion = afterFiles.body.version;
      assert.ok(currentVersion > 1);
      const stale = await event(id, {
        event: 'transmitted', channel: 'handover', version: 1, note: 'Stale transmission',
      });
      assert.equal(stale.status, 409);
      assert.equal(stale.body.code, 'CORRESPONDENCE_CONFLICT');

      const effectiveAt = '2026-01-15T09:30:00.000Z';
      const transmitted = await event(id, {
        event: 'transmitted', channel: 'handover', version: currentVersion, effective_at: effectiveAt,
        note: 'Synthetic transmission note',
      });
      assert.equal(transmitted.status, 200);
      const snapshot = transmitted.body.snapshots[0];
      assert.equal(snapshot.content.number, created.body.number);
      assert.equal(snapshot.content.subject, created.body.subject);
      assert.equal(snapshot.content.responseRequired, true);
      assert.equal(snapshot.recipients.length, 0);
      assert.equal(snapshot.attachments.length, 1);
      assert.equal(snapshot.attachments[0].id, first.body.id);
      assert.equal(snapshot.attachments[0].filename, 'synthetic-correspondence.pdf');
      assert.equal(snapshot.attachments[0].mime, 'application/pdf');
      assert.equal(snapshot.attachments[0].size, pdf.length);
      assert.equal(snapshot.attachments[0].sha256, textSha(pdf));
      assert.equal(snapshot.snapshotHash, snapshotHash(snapshot.content, snapshot.recipients, snapshot.attachments));

      const transmission = transmitted.body.events.find(row => row.event === 'transmitted');
      assert.equal(transmission.effectiveAt, effectiveAt);
      assert.notEqual(transmission.recordedAt, transmission.effectiveAt);

      const frozenUpload = await upload(id, pdfInput);
      assert.equal(frozenUpload.status, 409);
      assert.equal(frozenUpload.body.code, 'CORRESPONDENCE_LOCKED');
      const frozenDelete = await remove(id, first.body.id);
      assert.equal(frozenDelete.status, 409);
      assert.equal(frozenDelete.body.code, 'CORRESPONDENCE_LOCKED');
      assert.equal((await download(id, first.body.id)).status, 200, 'reading evidence stays possible');

      const again = await detail(id);
      assert.equal(again.body.snapshots[0].snapshotHash, snapshot.snapshotHash, 'hash is stable across reads');
    });

    await t.test('due flags require response_required and open, on both boundaries', async () => {
      const site = await newSite('due');
      const now = '2026-07-10T12:00:00.000Z';
      const overdue = await create(site, { number: 'DUE-OVERDUE', due_date: '2026-07-09', response_required: true });
      const today = await create(site, { number: 'DUE-TODAY', due_date: '2026-07-10', response_required: true });
      const horizon = await create(site, { number: 'DUE-HORIZON', due_date: '2026-07-17', response_required: true });
      const beyond = await create(site, { number: 'DUE-BEYOND', due_date: '2026-07-18', response_required: true });
      const noObligation = await create(site, {
        number: 'DUE-NO-OBLIGATION', due_date: '2026-07-01', response_required: false,
      });
      const answered = await create(site, { number: 'DUE-ANSWERED', due_date: '2026-07-01', response_required: true });
      assert.equal((await event(answered.body.id, { event: 'answered', version: 1 })).status, 200);

      const list = await call('GET', `/api/correspondence?site_id=${site.id}&now=${encodeURIComponent(now)}`,
        { cookie: auth.cookies.viewer });
      assert.equal(list.status, 200);
      const byNumber = Object.fromEntries(list.body.map(row => [row.number, row]));
      assert.deepEqual([byNumber['DUE-OVERDUE'].overdue, byNumber['DUE-OVERDUE'].dueSoon], [true, false]);
      assert.deepEqual([byNumber['DUE-TODAY'].overdue, byNumber['DUE-TODAY'].dueSoon], [false, true]);
      assert.deepEqual([byNumber['DUE-HORIZON'].overdue, byNumber['DUE-HORIZON'].dueSoon], [false, true]);
      assert.deepEqual([byNumber['DUE-BEYOND'].overdue, byNumber['DUE-BEYOND'].dueSoon], [false, false]);
      assert.deepEqual([byNumber['DUE-NO-OBLIGATION'].overdue, byNumber['DUE-NO-OBLIGATION'].dueSoon], [false, false]);
      assert.deepEqual([byNumber['DUE-ANSWERED'].overdue, byNumber['DUE-ANSWERED'].dueSoon], [false, false]);

      const overdueOnly = await call('GET',
        `/api/correspondence?site_id=${site.id}&due=overdue&now=${encodeURIComponent(now)}`,
        { cookie: auth.cookies.viewer });
      assert.deepEqual(overdueOnly.body.map(row => row.number), ['DUE-OVERDUE']);
      const soonOnly = await call('GET',
        `/api/correspondence?site_id=${site.id}&due=due_soon&now=${encodeURIComponent(now)}&due_soon_days=7`,
        { cookie: auth.cookies.viewer });
      assert.deepEqual(soonOnly.body.map(row => row.number).sort(), ['DUE-HORIZON', 'DUE-TODAY']);
      const zero = await call('GET',
        `/api/correspondence?site_id=${site.id}&due=due_soon&now=${encodeURIComponent(now)}&due_soon_days=0`,
        { cookie: auth.cookies.viewer });
      assert.deepEqual(zero.body.map(row => row.number), ['DUE-TODAY']);
      // The decoded value is used by the module, not the raw text.
      assert.equal((await call('GET', `/api/correspondence?site_id=${site.id}&now=nonsense`,
        { cookie: auth.cookies.viewer })).status, 400);
    });

    await t.test('another site ids are 404 on every correspondence route', async () => {
      const siteA = await newSite('cross A');
      const siteB = await newSite('cross B');
      await db.run('DELETE FROM site_members WHERE site_id = ? AND user_id = ?', siteB.id, auth.users.editor.id);
      await db.run('DELETE FROM member_module_access WHERE site_id = ? AND user_id = ?', siteB.id, auth.users.editor.id);

      const foreign = await create(siteB, { number: 'RFI-CROSS' }, 'owner');
      assert.equal(foreign.status, 201);
      const foreignRevision = await issuedRevision(siteB, 'A', 'owner');
      const ownTransmittal = await create(siteA, {
        kind: 'transmittal', number: 'TRS-CROSS', recipients: [{ kind: 'to', name: 'Synthetic recipient' }],
      });

      for (const [method, path, body] of [
        ['GET', `/api/correspondence/${foreign.body.id}`, undefined],
        ['PATCH', `/api/correspondence/${foreign.body.id}`, { version: 1, subject: 'Synthetic' }],
        ['POST', `/api/correspondence/${foreign.body.id}/events`, { event: 'closed', version: 1 }],
        ['POST', `/api/correspondence/${foreign.body.id}/transmittal-items`, { version: 1, items: [foreignRevision.id] }],
        ['POST', `/api/correspondence/${foreign.body.id}/attachment`, pdfInput],
        ['GET', `/api/correspondence/${foreign.body.id}/attachments/${randomUUID()}`, undefined],
        ['DELETE', `/api/correspondence/${foreign.body.id}/attachments/${randomUUID()}`, undefined],
      ]) {
        const response = await call(method, path, { cookie: auth.cookies.editor, body });
        assert.equal(response.status, 404, `${method} ${path}`);
        assert.equal(response.body.code, 'CORRESPONDENCE_NOT_FOUND', `${method} ${path}`);
      }

      const crossSiteRevision = await items(ownTransmittal.body.id, {
        version: 1, items: [{ document_revision_id: foreignRevision.id }],
      });
      assert.equal(crossSiteRevision.status, 404);
      assert.equal(crossSiteRevision.body.code, 'CORRESPONDENCE_REVISION_NOT_FOUND');
      // The owner still reads the foreign site.
      assert.equal((await detail(foreign.body.id, 'owner')).status, 200);
    });

    await t.test('a later integration is a new row linked to the original', async () => {
      const site = await newSite('amends');
      const original = await create(site, { number: 'RFI-ORIGINAL' });
      assert.equal(original.status, 201);
      assert.equal((await event(original.body.id, { event: 'transmitted', channel: 'email', version: 1 })).status, 200);
      const originalBefore = (await detail(original.body.id)).body;

      const integration = await create(site, {
        number: 'RFI-INTEGRATION', amends_correspondence_id: original.body.id,
      });
      assert.equal(integration.status, 201);
      assert.equal(integration.body.amendsCorrespondenceId, original.body.id);
      assert.equal(integration.body.snapshots.length, 0);

      const originalAfter = (await detail(original.body.id)).body;
      assert.equal(originalAfter.snapshots.length, 1);
      assert.equal(originalAfter.snapshots[0].snapshotHash, originalBefore.snapshots[0].snapshotHash);
      assert.equal(originalAfter.version, originalBefore.version);

      const other = await newSite('amends other');
      const foreign = await create(other, { number: 'RFI-FOREIGN' });
      const crossSite = await create(site, { number: 'RFI-CROSS-AMEND', amends_correspondence_id: foreign.body.id });
      assert.equal(crossSite.status, 404);
      assert.equal(crossSite.body.code, 'CORRESPONDENCE_NOT_FOUND');
    });

    await t.test('audit records each act once and never leaks subject text without the module', async () => {
      const site = await newSite('audit');
      const created = await create(site, { number: 'AUD-1' });
      assert.equal((await auditRows(site)).length, 1);
      assert.equal((await patch(created.body.id, { version: 1, subject: 'Synthetic audited' })).status, 200);
      assert.equal((await auditRows(site)).length, 2);
      const read = await detail(created.body.id);
      assert.equal(read.status, 200);
      assert.equal((await auditRows(site)).length, 2, 'read writes no audit');

      assert.equal((await event(created.body.id, { event: 'transmitted', channel: 'pec', version: 2 })).status, 200);
      const rows = await auditRows(site);
      assert.equal(rows.length, 3);
      assert.deepEqual(rows.map(row => `${row.entity_type}:${row.action}`).sort(), [
        'correspondence:create', 'correspondence:update', 'correspondence_snapshot:create',
      ]);

      // A reviewer without the documents module is denied the audit snapshots,
      // which name subjects and recipients; the owner still reads them.
      const closedSite = await newSite('audit hidden', { documentsGrant: false });
      await create(closedSite, { number: 'AUD-HIDDEN' }, 'owner');
      const denied = await call('GET',
        `/api/audit?site_id=${closedSite.id}&entity_type=correspondence`, { cookie: auth.cookies.verifier });
      assert.equal(denied.status, 403);
      assert.equal(denied.body.code, 'MODULE_FORBIDDEN');
      const allowed = await call('GET',
        `/api/audit?site_id=${closedSite.id}&entity_type=correspondence`, { cookie: auth.cookies.owner });
      assert.equal(allowed.status, 200);
      assert.equal(allowed.body.length, 1);
      // The unfiltered listing hides the same rows from the module-less reviewer.
      const unfiltered = await call('GET', `/api/audit?site_id=${closedSite.id}`, { cookie: auth.cookies.verifier });
      assert.equal(unfiltered.status, 200);
      assert.equal(unfiltered.body.length, 0);
    });

    await t.test('concurrent duplicate numbers and stale versions are refused, never duplicated', async () => {
      const site = await newSite('concurrency');
      const body = {
        site_id: site.id, kind: 'notice', number: 'NOT-CONCURRENT', subject: 'Synthetic concurrent',
        body: 'Synthetic body', direction: 'outgoing', counterparty: 'Synthetic authority',
        response_required: false,
      };
      const answers = await Promise.all([
        call('POST', '/api/correspondence', { cookie: auth.cookies.editor, body }),
        call('POST', '/api/correspondence', { cookie: auth.cookies.editor, body }),
      ]);
      assert.deepEqual(answers.map(answer => answer.status).sort(), [201, 409]);
      assert.equal(answers.find(answer => answer.status === 409).body.code, 'CORRESPONDENCE_NUMBER_EXISTS');
      assert.equal((await db.all(`SELECT id FROM correspondence WHERE site_id = ? AND kind = 'notice' AND number = 'NOT-CONCURRENT'`,
        site.id)).length, 1);

      const created = answers.find(answer => answer.status === 201).body;
      const events = await Promise.all([
        event(created.id, { event: 'closed', version: 1 }),
        event(created.id, { event: 'closed', version: 1 }),
      ]);
      assert.deepEqual(events.map(answer => answer.status).sort(), [200, 409]);
      assert.equal(events.find(answer => answer.status === 409).body.code, 'CORRESPONDENCE_CONFLICT');
      assert.equal((await detail(created.id)).body.status, 'closed');
      assert.equal((await db.all(`SELECT id FROM correspondence_events WHERE correspondence_id = ? AND event = 'closed'`,
        created.id)).length, 1);
    });

    await t.test('events and snapshots refuse rewrites and cascade only with the parent', async () => {
      const site = await newSite('immutable');
      const created = await create(site, {
        kind: 'transmittal', number: 'TRS-IMMUTABLE',
        recipients: [{ kind: 'to', name: 'Synthetic recipient' }],
      });
      const revision = await issuedRevision(site, 'A');
      assert.equal((await items(created.body.id, { version: 1, items: [revision.id] })).status, 200);
      assert.equal((await event(created.body.id, {
        event: 'transmitted', channel: 'post', version: 2,
      })).status, 200);

      await assert.rejects(() => db.run("UPDATE correspondence_events SET note = 'Synthetic rewrite' WHERE correspondence_id = ?",
        created.body.id), /append-only/i);
      await assert.rejects(() => db.run('DELETE FROM correspondence_events WHERE correspondence_id = ?',
        created.body.id), /append-only/i);
      await assert.rejects(() => db.run("UPDATE correspondence_snapshots SET content = '{}' WHERE correspondence_id = ?",
        created.body.id), /immutable/i);
      await assert.rejects(() => db.run('DELETE FROM correspondence_snapshots WHERE correspondence_id = ?',
        created.body.id), /immutable/i);
      // TRUNCATE fires no row trigger: only PostgreSQL has it, and the
      // statement-level trigger must still refuse.
      if (driver === 'pg') await assert.rejects(() => db.run('TRUNCATE correspondence_snapshots'), /immutable/i);

      // Removing the parent is the only deletion: the cascade takes its own
      // history and snapshot with it.
      await db.run('DELETE FROM correspondence WHERE id = ?', created.body.id);
      assert.deepEqual(await db.all('SELECT id FROM correspondence_events WHERE correspondence_id = ?', created.body.id), []);
      assert.deepEqual(await db.all('SELECT id FROM correspondence_snapshots WHERE correspondence_id = ?', created.body.id), []);
      assert.deepEqual(await db.all('SELECT id FROM correspondence_transmittal_items WHERE correspondence_id = ?', created.body.id), []);
    });
  });
