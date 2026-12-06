import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Readable, Writable } from 'node:stream';
import { buffer as consumeBuffer } from 'node:stream/consumers';

import { openSqliteTestDb, openTestDb, isPg } from './helpers/db.mjs';
import { authFixture } from './helpers/auth.mjs';
import { MemoryObjectStorage } from './helpers/object-storage.mjs';
import {
  createSite, createAttachment, listAttachments, getAttachment, deleteAttachment,
  MAX_CLIENT_MESSAGE_ATTACHMENT_BYTES,
} from '../server/repository.mjs';
import { createClientMessage, transitionClientMessage, deleteClientMessage } from '../server/client-messages.mjs';
import { addRevisionRef, createDossier, createRevision, publishRevision } from '../server/handover-dossiers.mjs';
import { createServer } from '../server/http.mjs';
import { ObjectStorageError } from '../server/s3.mjs';

const pgSkip = isPg ? false : 'PostgreSQL not available locally';
const pdf = Buffer.from('%PDF-1.7\nSynthetic client message document\n%%EOF\n');
const png = Buffer.from('synthetic png bytes');
const base64 = value => value.toString('base64');
const pdfInput = { filename: 'synthetic-report.pdf', content_type: 'application/pdf', data_base64: base64(pdf) };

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

for (const driver of ['sqlite', 'pg']) test(`client message attachments ${driver}`,
  { skip: driver === 'pg' ? pgSkip : false }, async t => {
    const database = await (driver === 'sqlite' ? openSqliteTestDb() : openTestDb());
    const db = database.db;
    t.after(database.close);
    const auth = await authFixture(db);

    const siteA = await createSite(db, { code: randomUUID(), name: 'Synthetic attachment site A' });
    const siteB = await createSite(db, { code: randomUUID(), name: 'Synthetic attachment site B' });
    for (const role of ['owner', 'editor', 'verifier', 'viewer']) {
      await db.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)',
        siteA.id, auth.users[role].id, role);
    }
    // The owner also belongs to site B; the viewer does not, so the foreign-site
    // cases are about the caller's membership, not about an unknown account.
    await db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'owner')",
      siteB.id, auth.users.owner.id);

    const storage = new MemoryObjectStorage();
    const server = createServer(db, { storage });
    const api = (method, path, options = {}) => invoke(server, path, { method, ...options });
    const collection = site => `/api/sites/${site.id}/client-messages`;
    const attachmentPath = (site, id) => `${collection(site)}/${id}/attachment`;
    const locator = id => `attachments/${siteA.id}/${id}/v1`;

    const newMessage = (site = siteA, user = auth.users.owner) => createClientMessage(db, {
      site_id: site.id,
      subject: 'Synthetic client message',
      body: 'Synthetic body',
      locale: 'it',
      recipients: [{ email: 'client@example.invalid', kind: 'to' }],
    }, user);
    const upload = (site, id, input = pdfInput, user = 'editor') =>
      api('POST', attachmentPath(site, id), { body: input, cookie: auth.cookies[user] });
    const download = (site, id, user = 'viewer') =>
      api('GET', attachmentPath(site, id), { cookie: auth.cookies[user] });

    await t.test('upload on a draft is readable by every site role and lists the metadata', async () => {
      const message = await newMessage();
      const created = await upload(siteA, message.id);
      assert.equal(created.status, 201);
      assert.equal(created.body.entity_type, 'client_message');
      assert.equal(created.body.entity_id, message.id);
      assert.equal(created.body.site_id, siteA.id);
      assert.equal(created.body.filename, 'synthetic-report.pdf');
      assert.equal(created.body.mime, 'application/pdf');
      assert.equal(created.body.size, pdf.length);
      assert.equal('storage_locator' in created.body, false);

      for (const role of ['owner', 'editor', 'verifier', 'viewer']) {
        const response = await download(siteA, message.id, role);
        assert.equal(response.status, 200, role);
        assert.equal(response.complete, true, role);
        assert.deepEqual(response.raw, pdf, role);
        assert.equal(response.headers['content-type'], 'application/pdf', role);
        assert.equal(response.headers['content-length'], String(pdf.length), role);
        assert.match(response.headers['content-disposition'], /filename\*=UTF-8''synthetic-report\.pdf/, role);
        assert.equal(response.headers['x-content-type-options'], 'nosniff', role);
      }

      const listed = await api('GET',
        `/api/attachments?site_id=${siteA.id}&entity_type=client_message&entity_id=${message.id}`,
        { cookie: auth.cookies.viewer });
      assert.equal(listed.status, 200);
      assert.deepEqual(listed.body.map(row => row.id), [created.body.id]);
    });

    await t.test('only an editor writes; a viewer and a verifier are refused before storage', async () => {
      const message = await newMessage();
      const before = storage.calls.length;
      for (const role of ['viewer', 'verifier']) {
        const response = await upload(siteA, message.id, pdfInput, role);
        assert.equal(response.status, 403, role);
        assert.equal(response.body.code, 'FORBIDDEN', role);
      }
      assert.equal(storage.calls.length, before, 'a refused upload must not touch object storage');
    });

    await t.test('another site is a 404 on upload and download, never a 403 that confirms it', async () => {
      const foreign = await newMessage(siteB);
      const foreignFile = await upload(siteB, foreign.id, pdfInput, 'owner');
      assert.equal(foreignFile.status, 201);

      // The viewer belongs to site A only: the message and its document are 404.
      assert.equal((await download(siteB, foreign.id, 'viewer')).status, 404);
      assert.equal((await upload(siteB, foreign.id, pdfInput, 'viewer')).status, 404);
      // A site B message requested through site A is 404 even for the owner.
      assert.equal((await download(siteA, foreign.id, 'owner')).status, 404);
      assert.equal((await upload(siteA, foreign.id, pdfInput, 'owner')).status, 404);
    });

    await t.test('in review and approved messages refuse the upload with CLIENT_MESSAGE_LOCKED', async () => {
      const message = await newMessage();
      await transitionClientMessage(db, message.id, { to: 'in_review' }, auth.users.owner);
      const before = storage.calls.length;
      const inReview = await upload(siteA, message.id);
      assert.equal(inReview.status, 409);
      assert.equal(inReview.body.code, 'CLIENT_MESSAGE_LOCKED');

      await transitionClientMessage(db, message.id, { to: 'approved' }, auth.users.owner);
      const approved = await upload(siteA, message.id);
      assert.equal(approved.status, 409);
      assert.equal(approved.body.code, 'CLIENT_MESSAGE_LOCKED');
      assert.equal(storage.calls.length, before, 'a locked message must not stage bytes');
    });

    await t.test('a rejected message accepts a corrected document', async () => {
      const message = await newMessage();
      await transitionClientMessage(db, message.id, { to: 'in_review' }, auth.users.owner);
      await transitionClientMessage(db, message.id, {
        to: 'rejected', note: 'Please correct the synthetic figure.',
      }, auth.users.owner);
      const response = await upload(siteA, message.id);
      assert.equal(response.status, 201);
      assert.equal(response.body.entity_id, message.id);
    });

    await t.test('a document uploaded on a draft stays downloadable after approval', async () => {
      const message = await newMessage();
      const created = await upload(siteA, message.id);
      assert.equal(created.status, 201);
      await transitionClientMessage(db, message.id, { to: 'in_review' }, auth.users.owner);
      await transitionClientMessage(db, message.id, { to: 'approved' }, auth.users.owner);
      const response = await download(siteA, message.id, 'viewer');
      assert.equal(response.status, 200);
      assert.deepEqual(response.raw, pdf);
      assert.equal((await api('DELETE', attachmentPath(siteA, message.id), { cookie: auth.cookies.owner })).status, 409);
    });

    await t.test('the declared type and the extension must both be allowed and must match', async () => {
      const message = await newMessage();
      const invalid = [
        { filename: 'note.txt', content_type: 'application/pdf' },
        { filename: 'report.pdf', content_type: 'text/plain' },
        { filename: 'page.html', content_type: 'text/html' },
        { filename: 'archive.zip', content_type: 'application/zip' },
        { filename: 'setup.exe', content_type: 'application/octet-stream' },
        { filename: 'script.sh', content_type: 'text/x-shellscript' },
        { filename: 'report', content_type: 'application/pdf' },
        { filename: 'report.svg', content_type: 'image/svg+xml' },
      ];
      for (const input of invalid) {
        const response = await upload(siteA, message.id, { ...input, data_base64: base64(pdf) });
        assert.equal(response.status, 415, `${input.content_type} as ${input.filename}`);
        assert.equal(response.body.code, 'UNSUPPORTED_MEDIA_TYPE', `${input.content_type} as ${input.filename}`);
      }
      const allowed = [
        { filename: 'image.png', content_type: 'image/png' },
        { filename: 'notes.txt', content_type: 'text/plain' },
        { filename: 'table.xlsx', content_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
        { filename: 'letter.docx', content_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
      ];
      for (const input of allowed) {
        const response = await upload(siteA, message.id, { ...input, data_base64: base64(pdf) });
        assert.equal(response.status, 201, `${input.content_type} as ${input.filename}`);
      }
    });

    await t.test('paths, control characters and dot names are refused as filenames', async () => {
      const message = await newMessage();
      for (const filename of ['../escape.pdf', 'folder/report.pdf', 'folder\\report.pdf', 'bad\r\nname.pdf', '.', '..']) {
        const response = await upload(siteA, message.id, { ...pdfInput, filename });
        assert.equal(response.status, 400, filename);
        assert.equal(response.body.code, 'VALIDATION_ERROR', filename);
      }
    });

    await t.test('the 10 MiB limit is exact and a larger document is refused', async () => {
      const message = await newMessage();
      const tooLarge = Buffer.alloc(MAX_CLIENT_MESSAGE_ATTACHMENT_BYTES + 1, 42);
      const rejected = await upload(siteA, message.id, {
        filename: 'too-large.pdf', content_type: 'application/pdf', data_base64: base64(tooLarge),
      });
      assert.equal(rejected.status, 413);
      assert.equal(rejected.body.code, 'ATTACHMENT_TOO_LARGE');

      const exact = Buffer.alloc(MAX_CLIENT_MESSAGE_ATTACHMENT_BYTES, 42);
      const accepted = await upload(siteA, message.id, {
        filename: 'exact.pdf', content_type: 'application/pdf', data_base64: base64(exact),
      });
      assert.equal(accepted.status, 201);
      assert.equal(accepted.body.size, MAX_CLIENT_MESSAGE_ATTACHMENT_BYTES);
    });

    await t.test('a second upload replaces the first document and removes the old object', async () => {
      const message = await newMessage();
      const first = await upload(siteA, message.id);
      assert.equal(first.status, 201);
      const second = await upload(siteA, message.id, {
        filename: 'synthetic-image.png', content_type: 'image/png', data_base64: base64(png),
      });
      assert.equal(second.status, 201);
      assert.notEqual(second.body.id, first.body.id);

      const listed = await listAttachments(db, { site_id: siteA.id, entity_type: 'client_message', entity_id: message.id }, auth.users.viewer);
      assert.deepEqual(listed.map(row => row.id), [second.body.id]);
      assert.equal(storage.objects.has(locator(first.body.id)), false);
      assert.equal(storage.objects.has(locator(second.body.id)), true);
    });

    await t.test('deleting a draft message removes its attachment in the same operation', async () => {
      const message = await newMessage();
      const created = await upload(siteA, message.id);
      assert.equal(created.status, 201);
      assert.equal(storage.objects.has(locator(created.body.id)), true);
      const deleted = await api('DELETE', `${collection(siteA)}/${message.id}`, { cookie: auth.cookies.owner });
      assert.equal(deleted.status, 200);
      assert.equal(await db.get('SELECT id FROM attachments WHERE entity_type = ? AND entity_id = ?',
        'client_message', message.id), undefined);
      assert.equal(storage.objects.has(locator(created.body.id)), false);
      assert.equal((await download(siteA, message.id, 'owner')).status, 404);
      assert.equal((await api('DELETE', `${collection(siteA)}/${message.id}`, { cookie: auth.cookies.owner })).status, 404);
    });

    await t.test('deleting an attachment directly follows the draft rule', async () => {
      const message = await newMessage();
      const created = await upload(siteA, message.id);
      assert.equal(created.status, 201);
      assert.equal((await api('DELETE', attachmentPath(siteA, message.id), { cookie: auth.cookies.viewer })).status, 403);
      assert.equal((await api('DELETE', attachmentPath(siteA, message.id), { cookie: auth.cookies.editor })).status, 204);
      assert.equal(storage.objects.has(locator(created.body.id)), false);
      assert.equal((await download(siteA, message.id, 'viewer')).status, 404);
    });

    await t.test('the generic attachment module accepts the new entity and audits the upload', async () => {
      const message = await newMessage();
      const file = await createAttachment(db, {
        entity_type: 'client_message', entity_id: message.id,
        filename: 'notes.txt', content_type: 'text/plain',
        data_base64: base64(Buffer.from('Synthetic note')),
      }, auth.users.editor, storage);
      assert.equal(file.entity_type, 'client_message');
      assert.equal((await listAttachments(db, { site_id: siteA.id, entity_type: 'client_message', entity_id: message.id }, auth.users.verifier)).length, 1);
      const download = await getAttachment(db, file.id, auth.users.viewer, storage);
      assert.equal((await consumeBuffer(download.stream)).toString(), 'Synthetic note');
      await deleteAttachment(db, file.id, auth.users.owner, storage);
    });

    await t.test('upload and download write client_message audit events', async () => {
      const message = await newMessage();
      const uploaded = await upload(siteA, message.id);
      assert.equal(uploaded.status, 201);
      const read = await download(siteA, message.id, 'verifier');
      assert.equal(read.status, 200);

      const events = await db.all(`SELECT action, entity_type, entity_id, actor, changes FROM audit_events
        WHERE site_id = ? AND entity_type = 'client_message' AND entity_id = ? ORDER BY at, id`,
      siteA.id, message.id);
      const parsed = events.map(row => ({
        action: row.action,
        entityType: row.entity_type,
        actor: row.actor,
        changes: typeof row.changes === 'string' ? JSON.parse(row.changes) : row.changes,
      }));
      const uploadEvent = parsed.find(event => event.action === 'create' && event.changes.filename === 'synthetic-report.pdf');
      assert.ok(uploadEvent, 'the upload is audited');
      assert.equal(uploadEvent.changes.id, uploaded.body.id);
      assert.equal(uploadEvent.changes.entity_type, 'client_message');
      assert.equal(uploadEvent.changes.entity_id, message.id);
      assert.equal(uploadEvent.actor, auth.users.editor.id);

      const readEvent = parsed.find(event => event.action === 'read');
      assert.ok(readEvent, 'the download is audited');
      assert.equal(readEvent.changes.attachment.id, uploaded.body.id);
      assert.equal(readEvent.actor, auth.users.verifier.id);
      assert.ok(parsed.every(event => event.entityType === 'client_message'));
    });

    await t.test('a second attachment row for the same message is refused by the database', async () => {
      const message = await newMessage();
      const created = await upload(siteA, message.id);
      assert.equal(created.status, 201);
      await assert.rejects(() => db.run(`INSERT INTO attachments
        (id, site_id, entity_type, entity_id, filename, mime, size, content_sha256, storage_locator, manifest_version, created_at)
        VALUES (?, ?, 'client_message', ?, 'duplicate.pdf', 'application/pdf', 1, ?, 'synthetic/duplicate/v1', 'v1', ?)`,
      randomUUID(), siteA.id, message.id, '0'.repeat(64), new Date().toISOString()));
    });

    // Keep the message-delete helper exercised with a storage seam as the route
    // uses it, and prove the metadata and the blob disappear together.
    await t.test('the module delete helper removes the document too', async () => {
      const message = await newMessage();
      const created = await upload(siteA, message.id);
      assert.equal(created.status, 201);
      await deleteClientMessage(db, message.id, auth.users.owner, storage);
      assert.equal(storage.objects.has(locator(created.body.id)), false);
      assert.equal(await db.get('SELECT id FROM attachments WHERE entity_id = ?', message.id), undefined);
    });

    // A published handover revision freezes the document it references. The
    // message routes must not become a way around that freeze: neither a
    // replacement upload nor a message delete may destroy published evidence.
    const freeze = async (attachmentId) => {
      const dossier = await createDossier(db, { siteId: siteA.id, title: 'Issued dossier' }, auth.users.owner);
      const revision = await createRevision(db, {
        dossierId: dossier.id, title: 'Issued revision', intendedUse: 'Delivery documentation', excludedPlaceIds: [],
      }, auth.users.owner);
      await addRevisionRef(db, revision.id, { refKind: 'document', refId: attachmentId }, auth.users.owner);
      await publishRevision(db, revision.id, auth.users.owner);
    };

    await t.test('a frozen document cannot be replaced by a second upload', async () => {
      const message = await newMessage();
      const created = await upload(siteA, message.id);
      assert.equal(created.status, 201);
      await freeze(created.body.id);
      const replaced = await upload(siteA, message.id);
      assert.equal(replaced.status, 409);
      assert.equal(replaced.body.code, 'HANDOVER_REVISION_IN_USE');
      // The frozen document is still there and still readable.
      assert.equal(storage.objects.has(locator(created.body.id)), true);
      const downloadResponse = await download(siteA, message.id);
      assert.equal(downloadResponse.status, 200);
      assert.deepEqual(downloadResponse.raw, pdf);
    });

    await t.test('a frozen document blocks deleting the draft message', async () => {
      const message = await newMessage();
      const created = await upload(siteA, message.id);
      assert.equal(created.status, 201);
      await freeze(created.body.id);
      await assert.rejects(() => deleteClientMessage(db, message.id, auth.users.owner, storage), {
        status: 409, code: 'HANDOVER_REVISION_IN_USE',
      });
      assert.equal(storage.objects.has(locator(created.body.id)), true);
      assert.ok(await db.get('SELECT id FROM attachments WHERE entity_id = ?', message.id));
    });

    // A PUT whose response is lost leaves the bytes in the store. Without the
    // cleanup this document would have no row and no deletion path behind it.
    await t.test('an ambiguous storage failure does not leave an orphan document', async () => {
      const message = await newMessage();
      const before = storage.objects.size;
      const originalPut = storage.put.bind(storage);
      storage.put = async (key, bytes, options) => {
        await originalPut(key, bytes, options);
        throw new ObjectStorageError('STORAGE_UNAVAILABLE');
      };
      try {
        await assert.rejects(() => createAttachment(db, {
          entity_type: 'client_message', entity_id: message.id, site_id: siteA.id, ...pdfInput,
        }, auth.users.editor, storage), { code: 'STORAGE_UNAVAILABLE' });
      } finally {
        storage.put = originalPut;
      }
      // The staged bytes were removed: no object survives the failed PUT.
      assert.equal(storage.objects.size, before);
      assert.equal(await db.get("SELECT id FROM attachments WHERE entity_type = 'client_message' AND entity_id = ?", message.id), undefined);
    });

    // The document is part of what a reviewer approves, so changing it advances
    // the message version: a submit that read the old version must conflict
    // instead of freezing a document the author never saw.
    await t.test('uploading, replacing and removing the document advance the message version', async () => {
      const message = await newMessage();
      assert.equal(Number(message.version), 0);
      const first = await upload(siteA, message.id);
      assert.equal(first.status, 201);
      assert.equal(first.body.message_version, 1);
      const second = await upload(siteA, message.id, { ...pdfInput, filename: 'second-report.pdf' });
      assert.equal(second.body.message_version, 2);
      const loaded = await api('GET', `${collection(siteA)}/${message.id}`, { cookie: auth.cookies.owner });
      assert.equal(Number(loaded.body.version), 2);
      const removed = await api('DELETE', `/api/attachments/${second.body.id}`, { cookie: auth.cookies.owner });
      assert.ok([200, 204].includes(removed.status), String(removed.status));
      const after = await api('GET', `${collection(siteA)}/${message.id}`, { cookie: auth.cookies.owner });
      assert.equal(Number(after.body.version), 3);
    });

    await t.test('a submit with a version that predates the document is refused', async () => {
      const message = await newMessage();
      await upload(siteA, message.id);
      // The stale version is refused; the code is the transition one the module
      // already uses, and what matters here is that the submit did not proceed.
      await assert.rejects(
        () => transitionClientMessage(db, message.id, { to: 'in_review', version: 0 }, auth.users.owner),
        { status: 409 });
      const untouched = await api('GET', `${collection(siteA)}/${message.id}`, { cookie: auth.cookies.owner });
      assert.equal(untouched.body.state, 'draft');
      const ok = await transitionClientMessage(db, message.id, { to: 'in_review', version: 1 }, auth.users.owner);
      assert.equal(ok.state, 'in_review');
    });
  });
