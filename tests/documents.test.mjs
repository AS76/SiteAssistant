import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Readable, Writable } from 'node:stream';

import { openSqliteTestDb, openTestDb, isPg } from './helpers/db.mjs';
import { authFixture } from './helpers/auth.mjs';
import { MemoryObjectStorage } from './helpers/object-storage.mjs';
import { createSite } from '../server/repository.mjs';
import { createServer } from '../server/http.mjs';
import { createDossier, createRevision } from '../server/handover-dossiers.mjs';

const pgSkip = isPg ? false : 'PostgreSQL not available locally';
const pdf = Buffer.from('%PDF-1.7\nSynthetic register document\n%%EOF\n');
const png = Buffer.from('synthetic png bytes');
const base64 = value => value.toString('base64');
const pdfInput = { filename: 'synthetic-drawing.pdf', content_type: 'application/pdf', data_base64: base64(pdf) };
const pngInput = { filename: 'synthetic-photo.png', content_type: 'image/png', data_base64: base64(png) };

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

for (const driver of ['sqlite', 'pg']) test(`document register ${driver}`,
  { skip: driver === 'pg' ? pgSkip : false }, async t => {
    const database = await (driver === 'sqlite' ? openSqliteTestDb() : openTestDb());
    const db = database.db;
    t.after(database.close);
    const auth = await authFixture(db);
    const storage = new MemoryObjectStorage();
    const server = createServer(db, { storage });
    const call = (method, path, options = {}) => invoke(server, path, { method, ...options });
    const at = '2026-02-01T08:00:00.000Z';

    // The register is a strict module: every test site grants it explicitly to
    // the editor and viewer unless the test is about the gate itself.
    const grant = (site, userId) => db.run(`INSERT INTO member_module_access
      (id, site_id, user_id, module, allowed, created_at, updated_at)
      VALUES (?, ?, ?, 'documents', TRUE, ?, ?)`, randomUUID(), site.id, userId, at, at);

    const newSite = async (label, { documentsGrant = true } = {}) => {
      const site = await createSite(db, { code: randomUUID(), name: `Synthetic register ${label}` });
      for (const role of ['owner', 'editor', 'verifier', 'viewer']) {
        await db.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)',
          site.id, auth.users[role].id, role);
      }
      if (documentsGrant) {
        for (const role of ['editor', 'verifier', 'viewer']) await grant(site, auth.users[role].id);
      }
      return site;
    };

    const createDocument = async (site, overrides = {}, role = 'editor') => call('POST', '/api/documents', {
      cookie: auth.cookies[role],
      body: {
        site_id: site.id, number: `REG-${randomUUID().slice(0, 8)}`, title: 'Synthetic register document',
        category: 'drawing', issuer: 'Synthetic issuer', ...overrides,
      },
    });
    const addRevision = (id, body = {}, role = 'editor') =>
      call('POST', `/api/documents/${id}/revisions`, { cookie: auth.cookies[role], body });
    const issue = (revisionId, body = {}, role = 'owner') =>
      call('POST', `/api/documents/revisions/${revisionId}/issue`, { cookie: auth.cookies[role], body });
    const upload = (revisionId, input = pdfInput, role = 'editor') =>
      call('POST', `/api/documents/revisions/${revisionId}/attachment`, { cookie: auth.cookies[role], body: input });
    const download = (revisionId, role = 'viewer') =>
      call('GET', `/api/documents/revisions/${revisionId}/attachment`, { cookie: auth.cookies[role] });
    const auditRows = site => db.all(`SELECT * FROM audit_events
      WHERE site_id = ? AND entity_type IN ('document', 'document_revision') ORDER BY at, id`, site.id);
    const revisionEvents = site => db.all(`SELECT * FROM document_revision_events
      WHERE site_id = ? ORDER BY at, id`, site.id);

    await t.test('create normalizes the number, keeps the spelling and reads without audit', async () => {
      const site = await newSite('create');
      const created = await createDocument(site, { number: '  d-1005  ' });
      assert.equal(created.status, 201);
      assert.equal(created.body.number, 'D-1005');
      assert.equal(created.body.displayNumber, 'd-1005');
      assert.equal(created.body.status, 'active');
      assert.equal(created.body.currentRevisionId, null);
      assert.deepEqual(created.body.revisions, []);
      assert.equal(created.body.createdBy, auth.users.editor.id);

      assert.equal((await auditRows(site)).length, 1);
      const list = await call('GET', `/api/documents?site_id=${site.id}`, { cookie: auth.cookies.viewer });
      assert.equal(list.status, 200);
      assert.equal(list.body.length, 1);
      assert.equal(list.body[0].id, created.body.id);
      const detail = await call('GET', `/api/documents/${created.body.id}`, { cookie: auth.cookies.viewer });
      assert.equal(detail.status, 200);
      assert.equal(detail.body.number, 'D-1005');
      // A read is not an act: the register and its audit trail are unchanged.
      assert.equal((await auditRows(site)).length, 1);

      const duplicate = await createDocument(site, { number: 'D-1005' }, 'owner');
      assert.equal(duplicate.status, 409);
      assert.equal(duplicate.body.code, 'DOCUMENT_NUMBER_EXISTS');
      assert.equal((await auditRows(site)).length, 1);
    });

    // S4-I2: without the strict module a member consults only emitted
    // documentation (current issued revision of active documents, consultation
    // metadata only); every Document Control act stays gated 403. The owner
    // bypasses the module, so the owner prepares the register here.
    await t.test('Core consultation without the module, control gated', async () => {
      const site = await newSite('core', { documentsGrant: false });
      const created = await createDocument(site, { number: 'REG-CORE' }, 'owner');
      assert.equal(created.status, 201);
      const documentId = created.body.id;
      const first = await addRevision(documentId, { label: 'A', note: 'Synthetic control note' }, 'owner');
      assert.equal(first.status, 201);
      const uploaded = await upload(first.body.id, pdfInput, 'owner');
      assert.equal(uploaded.status, 201);
      assert.equal((await issue(first.body.id, {}, 'owner')).status, 200);

      // A second document with only a draft revision is not emitted yet.
      const draftDoc = await createDocument(site, { number: 'REG-DRAFT' }, 'owner');
      const draft = await addRevision(draftDoc.body.id, { label: 'A' }, 'owner');
      assert.equal((await upload(draft.body.id, pdfInput, 'owner')).status, 201);

      for (const role of ['editor', 'viewer']) {
        const list = await call('GET', `/api/documents?site_id=${site.id}`, { cookie: auth.cookies[role] });
        assert.equal(list.status, 200, role);
        assert.deepEqual(list.body.map(row => row.number), ['REG-CORE'], role);
        const [row] = list.body;
        assert.equal(row.status, 'active');
        assert.equal(row.currentRevisionId, first.body.id);
        assert.equal(row.currentRevision.state, 'issued');
        assert.equal(row.currentRevision.file.filename, 'synthetic-drawing.pdf');
        assert.equal(row.revisions.length, 1);
        // No Document Control metadata leaks without the module.
        for (const field of ['withdrawnReason', 'withdrawnAt', 'withdrawnBy', 'createdBy']) {
          assert.equal(field in row, false, `${role} document.${field}`);
        }
        for (const field of ['note', 'createdBy', 'createdAt', 'issuedBy', 'issuedByName',
          'supersedesRevisionId', 'supersededAt', 'supersededBy']) {
          assert.equal(field in row.currentRevision, false, `${role} revision.${field}`);
        }
        const detail = await call('GET', `/api/documents/${documentId}`, { cookie: auth.cookies[role] });
        assert.equal(detail.status, 200, role);
        assert.equal(detail.body.currentRevision.id, first.body.id);
        // Draft-only document and draft file: indistinguishable from missing.
        const draftDetail = await call('GET', `/api/documents/${draftDoc.body.id}`, { cookie: auth.cookies[role] });
        assert.equal(draftDetail.status, 404, role);
        assert.equal(draftDetail.body.code, 'DOCUMENT_NOT_FOUND');
        assert.equal((await download(draft.body.id, role)).status, 404, role);
      }

      // Download of the emitted current revision, specific and generic routes.
      const coreDownload = await download(first.body.id, 'editor');
      assert.equal(coreDownload.status, 200);
      assert.deepEqual(coreDownload.raw, pdf);
      const generic = await call('GET', `/api/attachments/${uploaded.body.id}`, { cookie: auth.cookies.editor });
      assert.equal(generic.status, 200);
      assert.deepEqual(generic.raw, pdf);

      // Every Document Control act is 403 without the module.
      for (const [name, response] of [
        ['create', await createDocument(site, { number: 'REG-NEW' }, 'editor')],
        ['revision', await addRevision(documentId, { label: 'C' })],
        ['upload', await upload(draft.body.id)],
        ['issue', await issue(first.body.id, {}, 'editor')],
        ['withdraw', await call('POST', `/api/documents/${documentId}/withdraw`, {
          cookie: auth.cookies.editor, body: { reason: 'Synthetic withdrawal' },
        })],
      ]) {
        assert.equal(response.status, 403, name);
        assert.equal(response.body.code, 'MODULE_FORBIDDEN', name);
      }

      // Once withdrawn by the owner, the document leaves Core consultation.
      assert.equal((await call('POST', `/api/documents/${documentId}/withdraw`, {
        cookie: auth.cookies.owner, body: { reason: 'Synthetic withdrawal' },
      })).status, 200);
      const afterWithdraw = await call('GET', `/api/documents?site_id=${site.id}`, { cookie: auth.cookies.editor });
      assert.equal(afterWithdraw.status, 200);
      assert.deepEqual(afterWithdraw.body, []);
      assert.equal((await call('GET', `/api/documents/${documentId}`, { cookie: auth.cookies.editor })).status, 404);
      assert.equal((await download(first.body.id, 'editor')).status, 404);
      assert.equal((await call('GET', `/api/attachments/${uploaded.body.id}`, { cookie: auth.cookies.editor })).status, 403);

      // With an explicit grant the editor controls again and sees everything;
      // the viewer (still ungranted) keeps the Core consultation only.
      await grant(site, auth.users.editor.id);
      const full = await call('GET', `/api/documents?site_id=${site.id}`, { cookie: auth.cookies.editor });
      assert.equal(full.status, 200);
      assert.equal(full.body.length, 2);
      assert.equal(full.body.find(row => row.id === documentId).withdrawnReason, 'Synthetic withdrawal');
      assert.equal(full.body.find(row => row.id === draftDoc.body.id).revisions[0].state, 'draft');

      const viewerWrite = await createDocument(site, {}, 'viewer');
      assert.equal(viewerWrite.status, 403);
      assert.equal(viewerWrite.body.code, 'FORBIDDEN');
      const verifierWrite = await createDocument(site, {}, 'verifier');
      assert.equal(verifierWrite.status, 403);
      assert.equal(verifierWrite.body.code, 'FORBIDDEN');
    });

    // S4-I2 regression: handover dossier revisions are the documented
    // exception outside the documents gate and stay role-gated only.
    await t.test('handover dossier revisions need no documents module (unchanged)', async () => {
      const site = await newSite('handover-core', { documentsGrant: false });
      const dossier = await createDossier(db, { siteId: site.id, title: 'Synthetic dossier' }, auth.users.editor);
      const revision = await createRevision(db, {
        dossierId: dossier.id, title: 'Issue 1', intendedUse: 'Delivery documentation only', excludedPlaceIds: [],
      }, auth.users.editor);
      assert.equal(revision.status, 'draft');
    });

    await t.test('issue requires a file, freezes it and supersedes the previous revision', async () => {
      const site = await newSite('issue');
      const created = await createDocument(site, { number: 'REG-ISSUE' });
      assert.equal(created.status, 201);
      const documentId = created.body.id;

      const first = await addRevision(documentId, { label: 'A', note: 'Synthetic first issue' });
      assert.equal(first.status, 201);
      assert.equal(first.body.seq, 1);
      assert.equal(first.body.state, 'draft');
      assert.equal(first.body.label, 'A');
      assert.equal(first.body.title, 'Synthetic register document');
      assert.equal(first.body.file, null);

      const missingFile = await issue(first.body.id);
      assert.equal(missingFile.status, 409);
      assert.equal(missingFile.body.code, 'DOCUMENT_REVISION_FILE_REQUIRED');

      const uploaded = await upload(first.body.id);
      assert.equal(uploaded.status, 201);
      assert.equal(uploaded.body.entity_type, 'document_revision');
      assert.equal(uploaded.body.entity_id, first.body.id);
      assert.equal(uploaded.body.filename, 'synthetic-drawing.pdf');
      assert.equal(uploaded.body.mime, 'application/pdf');
      assert.equal(uploaded.body.size, pdf.length);
      assert.equal('storage_locator' in uploaded.body, false);

      const viewerIssue = await issue(first.body.id, {}, 'viewer');
      assert.equal(viewerIssue.status, 403);
      assert.equal(viewerIssue.body.code, 'FORBIDDEN');

      const issued = await issue(first.body.id);
      assert.equal(issued.status, 200);
      assert.equal(issued.body.state, 'issued');
      assert.equal(issued.body.issuedBy, auth.users.owner.id);
      assert.ok(issued.body.issuedAt);
      assert.equal(issued.body.file.id, uploaded.body.id);

      const frozen = await upload(first.body.id);
      assert.equal(frozen.status, 409);
      assert.equal(frozen.body.code, 'DOCUMENT_REVISION_FROZEN');

      const second = await addRevision(documentId, { label: 'B', supersedes_revision_id: first.body.id });
      assert.equal(second.status, 201);
      assert.equal(second.body.seq, 2);
      assert.equal(second.body.supersedesRevisionId, first.body.id);
      assert.equal((await upload(second.body.id, pngInput)).status, 201);

      // Issuing the second revision is exactly two events (issued + superseded)
      // and one audit row; nothing is written for the file already in place.
      const eventsBefore = (await revisionEvents(site)).length;
      const auditBefore = (await auditRows(site)).length;
      const secondIssue = await issue(second.body.id);
      assert.equal(secondIssue.status, 200);
      assert.equal(secondIssue.body.state, 'issued');
      assert.equal((await revisionEvents(site)).length, eventsBefore + 2);
      assert.equal((await auditRows(site)).length, auditBefore + 1);

      const repeated = await issue(second.body.id);
      assert.equal(repeated.status, 409);
      assert.equal(repeated.body.code, 'DOCUMENT_REVISION_ALREADY_ISSUED');

      // The previous revision keeps its state, its row and its original file.
      const detail = await call('GET', `/api/documents/${documentId}`, { cookie: auth.cookies.viewer });
      assert.equal(detail.status, 200);
      assert.equal(detail.body.currentRevisionId, second.body.id);
      assert.equal(detail.body.currentRevision.id, second.body.id);
      assert.deepEqual(detail.body.revisions.map(revision => [revision.seq, revision.state]), [
        [1, 'superseded'], [2, 'issued'],
      ]);
      const firstRevision = detail.body.revisions[0];
      assert.equal(firstRevision.file.id, uploaded.body.id);
      assert.equal(firstRevision.file.filename, 'synthetic-drawing.pdf');
      assert.equal(firstRevision.file.size, pdf.length);

      const oldFile = await download(first.body.id, 'viewer');
      assert.equal(oldFile.status, 200);
      assert.equal(oldFile.complete, true);
      assert.deepEqual(oldFile.raw, pdf);
      assert.equal(oldFile.headers['content-type'], 'application/pdf');

      const revoked = await download(second.body.id, 'viewer');
      assert.equal(revoked.status, 200);
      assert.deepEqual(revoked.raw, png);
      assert.equal(revoked.headers['content-type'], 'image/png');
    });

    await t.test('the revision names its creator and a missing user stays null', async () => {
      const site = await newSite('issuer');
      const created = await createDocument(site, { number: 'REG-ISSUER' });
      const revision = await addRevision(created.body.id, { label: 'A' });
      assert.equal(revision.status, 201);
      // The editor drafts, the owner issues: the name shown is the issuer, not
      // the creator, and a draft has no issuer at all.
      assert.equal(revision.body.createdBy, auth.users.editor.id);
      assert.equal(revision.body.issuedByName, null);
      assert.equal((await upload(revision.body.id)).status, 201);
      const issued = await issue(revision.body.id);
      assert.equal(issued.status, 200);
      assert.equal(issued.body.issuedBy, auth.users.owner.id);
      assert.equal(issued.body.issuedByName, auth.users.owner.name);

      const detail = await call('GET', `/api/documents/${created.body.id}`, { cookie: auth.cookies.viewer });
      assert.equal(detail.status, 200);
      assert.equal(detail.body.revisions[0].issuedByName, auth.users.owner.name);
      assert.equal(detail.body.currentRevision.issuedByName, auth.users.owner.name);
      const list = await call('GET', `/api/documents?site_id=${site.id}`, { cookie: auth.cookies.viewer });
      assert.equal(list.status, 200);
      const listed = list.body.find(document => document.id === created.body.id);
      assert.equal(listed.revisions[0].issuedByName, auth.users.owner.name);

      // The revision's created_by foreign key makes an orphan row unreachable
      // through the schema, so the join miss is produced at the read boundary:
      // the row comes back exactly as a LEFT JOIN returns it with no user name.
      const joinMiss = new Proxy(db, {
        get(target, property) {
          const value = target[property];
          if (property === 'all' || property === 'get') {
            return async (...args) => {
              const result = await value.apply(target, args);
              const blank = row => row && Object.hasOwn(row, 'issued_by_name')
                ? { ...row, issued_by_name: null } : row;
              return Array.isArray(result) ? result.map(blank) : blank(result);
            };
          }
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      const serverWithoutNames = createServer(joinMiss, { storage });
      const missing = await invoke(serverWithoutNames, `/api/documents/${created.body.id}`,
        { cookie: auth.cookies.viewer });
      assert.equal(missing.status, 200);
      assert.equal(missing.body.revisions[0].issuedByName, null);
      assert.equal(Object.hasOwn(missing.body.revisions[0], 'issuedByName'), true);
      const missingList = await invoke(serverWithoutNames, `/api/documents?site_id=${site.id}`,
        { cookie: auth.cookies.viewer });
      assert.equal(missingList.status, 200);
      assert.equal(missingList.body[0].revisions[0].issuedByName, null);
    });

    await t.test('supersedes, labels and sequence numbers are guarded', async () => {
      const site = await newSite('guards');
      const created = await createDocument(site, { number: 'REG-GUARDS' });
      const first = await addRevision(created.body.id, { label: 'A' });
      assert.equal(first.status, 201);

      // There is no current revision before the first issue.
      const early = await addRevision(created.body.id, { label: 'B', supersedes_revision_id: first.body.id });
      assert.equal(early.status, 409);
      assert.equal(early.body.code, 'DOCUMENT_REVISION_SUPERSEDES_INVALID');

      const other = await createDocument(site, { number: 'REG-OTHER' });
      const otherRevision = await addRevision(other.body.id, { label: 'A' });
      assert.equal(otherRevision.status, 201);
      const foreignSupersedes = await addRevision(created.body.id, {
        label: 'B', supersedes_revision_id: otherRevision.body.id,
      });
      assert.equal(foreignSupersedes.status, 409);
      assert.equal(foreignSupersedes.body.code, 'DOCUMENT_REVISION_SUPERSEDES_INVALID');

      const duplicateLabel = await addRevision(created.body.id, { label: 'A' });
      assert.equal(duplicateLabel.status, 409);
      assert.equal(duplicateLabel.body.code, 'DOCUMENT_REVISION_LABEL_EXISTS');

      // Issuing an older draft would move the register backwards.
      const oldDoc = await createDocument(site, { number: 'REG-ORDER' });
      const oldFirst = await addRevision(oldDoc.body.id, { label: 'A' });
      const oldSecond = await addRevision(oldDoc.body.id, { label: 'B' });
      assert.equal((await upload(oldFirst.body.id)).status, 201);
      assert.equal((await upload(oldSecond.body.id)).status, 201);
      assert.equal((await issue(oldSecond.body.id)).status, 200);
      const backwards = await issue(oldFirst.body.id);
      assert.equal(backwards.status, 409);
      assert.equal(backwards.body.code, 'DOCUMENT_REVISION_OUT_OF_ORDER');
      const unchanged = await call('GET', `/api/documents/${oldDoc.body.id}`, { cookie: auth.cookies.viewer });
      assert.equal(unchanged.body.currentRevisionId, oldSecond.body.id);
      assert.deepEqual(unchanged.body.revisions.map(revision => [revision.seq, revision.state]), [
        [1, 'draft'], [2, 'issued'],
      ]);

      // The database is the last line of defence for the per-document sequence.
      await assert.rejects(() => db.run(`INSERT INTO document_revisions
        (id, document_id, site_id, seq, label, title, note, supersedes_revision_id, created_at, created_by)
        VALUES (?, ?, ?, 1, NULL, 'Synthetic duplicate', NULL, NULL, ?, ?)`,
      randomUUID(), created.body.id, site.id, at, auth.users.owner.id), /unique|duplicate/i);
    });

    await t.test('withdrawal is a recorded act and refuses later revisions and issues', async () => {
      const site = await newSite('withdraw');
      const created = await createDocument(site, { number: 'REG-WITHDRAW' });
      const preWithdrawDraft = await addRevision(created.body.id, { label: 'A' });
      assert.equal(preWithdrawDraft.status, 201);

      const short = await call('POST', `/api/documents/${created.body.id}/withdraw`, {
        cookie: auth.cookies.editor, body: { reason: 'ab' },
      });
      assert.equal(short.status, 400);
      assert.equal(short.body.code, 'VALIDATION_ERROR');
      const forbidden = await call('POST', `/api/documents/${created.body.id}/withdraw`, {
        cookie: auth.cookies.viewer, body: { reason: 'Synthetic withdrawal' },
      });
      assert.equal(forbidden.status, 403);
      assert.equal(forbidden.body.code, 'FORBIDDEN');

      const auditBefore = (await auditRows(site)).length;
      const withdrawn = await call('POST', `/api/documents/${created.body.id}/withdraw`, {
        cookie: auth.cookies.editor, body: { reason: 'Synthetic withdrawal' },
      });
      assert.equal(withdrawn.status, 200);
      assert.equal(withdrawn.body.status, 'withdrawn');
      assert.equal(withdrawn.body.withdrawnReason, 'Synthetic withdrawal');
      assert.equal(withdrawn.body.withdrawnBy, auth.users.editor.id);
      assert.ok(withdrawn.body.withdrawnAt);
      assert.equal((await auditRows(site)).length, auditBefore + 1);

      const events = await db.all('SELECT * FROM document_events WHERE document_id = ?', created.body.id);
      assert.equal(events.length, 1);
      assert.equal(events[0].event, 'withdrawn');
      assert.equal(events[0].note, 'Synthetic withdrawal');

      const again = await call('POST', `/api/documents/${created.body.id}/withdraw`, {
        cookie: auth.cookies.editor, body: { reason: 'Synthetic second withdrawal' },
      });
      assert.equal(again.status, 409);
      assert.equal(again.body.code, 'DOCUMENT_WITHDRAWN');

      const newRevision = await addRevision(created.body.id, { label: 'B' });
      assert.equal(newRevision.status, 409);
      assert.equal(newRevision.body.code, 'DOCUMENT_WITHDRAWN');
      const issueDraft = await issue(preWithdrawDraft.body.id, {}, 'editor');
      assert.equal(issueDraft.status, 409);
      assert.equal(issueDraft.body.code, 'DOCUMENT_WITHDRAWN');
      assert.equal((await revisionEvents(site)).length, 0);
    });

    await t.test('another site ids are 404 on read, revision, issue, attachment and withdraw', async () => {
      const siteA = await newSite('cross A');
      const siteB = await newSite('cross B');
      // The editor is not a member of B: only the owner is.
      await db.run('DELETE FROM site_members WHERE site_id = ? AND user_id = ?', siteB.id, auth.users.editor.id);
      await db.run('DELETE FROM member_module_access WHERE site_id = ? AND user_id = ?', siteB.id, auth.users.editor.id);

      const foreign = await createDocument(siteB, { number: 'REG-CROSS' }, 'owner');
      assert.equal(foreign.status, 201);
      const foreignRevision = await addRevision(foreign.body.id, { label: 'A' }, 'owner');
      assert.equal(foreignRevision.status, 201);

      for (const [path, method] of [
        [`/api/documents/${foreign.body.id}`, 'GET'],
        [`/api/documents/${foreign.body.id}/revisions`, 'POST'],
        [`/api/documents/${foreign.body.id}/withdraw`, 'POST'],
      ]) {
        const response = await call(method, path, {
          cookie: auth.cookies.editor,
          body: method === 'GET' ? undefined : { reason: 'Synthetic withdrawal' },
        });
        assert.equal(response.status, 404, path);
        assert.equal(response.body.code, 'DOCUMENT_NOT_FOUND', path);
      }
      const issueForeign = await issue(foreignRevision.body.id, {}, 'editor');
      assert.equal(issueForeign.status, 404);
      assert.equal(issueForeign.body.code, 'DOCUMENT_REVISION_NOT_FOUND');
      const uploadForeign = await upload(foreignRevision.body.id, pdfInput, 'editor');
      assert.equal(uploadForeign.status, 404);
      assert.equal(uploadForeign.body.code, 'DOCUMENT_REVISION_NOT_FOUND');
      const downloadForeign = await download(foreignRevision.body.id, 'editor');
      assert.equal(downloadForeign.status, 404);
      assert.equal(downloadForeign.body.code, 'DOCUMENT_REVISION_NOT_FOUND');
      // The owner still reads the foreign site.
      assert.equal((await call('GET', `/api/documents/${foreign.body.id}`, { cookie: auth.cookies.owner })).status, 200);
      assert.equal((await call('GET', `/api/documents?site_id=${siteA.id}`, { cookie: auth.cookies.editor })).status, 200);
    });

    await t.test('attachment validation and malformed input are refused', async () => {
      const site = await newSite('validation');
      const created = await createDocument(site, { number: 'REG-VALIDATION' });
      const revision = await addRevision(created.body.id, { label: 'A' });
      assert.equal(revision.status, 201);

      const mismatch = await upload(revision.body.id, {
        filename: 'synthetic-drawing.pdf', content_type: 'image/png', data_base64: base64(pdf),
      });
      assert.equal(mismatch.status, 415);
      assert.equal(mismatch.body.code, 'UNSUPPORTED_MEDIA_TYPE');
      const executable = await upload(revision.body.id, {
        filename: 'synthetic-tool.exe', content_type: 'application/pdf', data_base64: base64(pdf),
      });
      assert.equal(executable.status, 415);
      assert.equal(executable.body.code, 'UNSUPPORTED_MEDIA_TYPE');

      for (const body of [
        { site_id: site.id, number: '', title: 'Synthetic', category: 'drawing', issuer: 'Synthetic' },
        { site_id: site.id, number: 'REG-X', title: 'Synthetic', category: 'unknown', issuer: 'Synthetic' },
        { site_id: site.id, number: 'REG-X', title: 'Synthetic', category: 'drawing', issuer: '' },
      ]) {
        assert.equal((await call('POST', '/api/documents', { cookie: auth.cookies.editor, body })).status, 400);
      }
      assert.equal((await call('GET', '/api/documents', { cookie: auth.cookies.editor })).status, 400);
      assert.equal((await call('GET', `/api/documents?site_id=${site.id}&limit=0`, {
        cookie: auth.cookies.editor,
      })).status, 400);
      assert.equal((await call('GET', `/api/documents?site_id=${site.id}&unexpected=1`, {
        cookie: auth.cookies.editor,
      })).status, 400);
      assert.equal((await call('GET', '/api/documents/not-a-uuid', { cookie: auth.cookies.editor })).status, 400);
      assert.equal((await call('GET', `/api/documents/${randomUUID()}`, { cookie: auth.cookies.editor })).status, 404);
    });

    await t.test('revision rows and event history refuse rewrites in the database', async () => {
      const site = await newSite('immutable');
      const created = await createDocument(site, { number: 'REG-IMMUTABLE' });
      const revision = await addRevision(created.body.id, { label: 'A' });
      await db.run(`INSERT INTO document_events (id, document_id, site_id, event, actor_id, at, note)
        VALUES (?, ?, ?, 'withdrawn', ?, ?, 'Synthetic event')`,
      randomUUID(), created.body.id, site.id, auth.users.owner.id, at);
      await db.run(`INSERT INTO document_revision_events (id, revision_id, site_id, event, actor_id, at, note)
        VALUES (?, ?, ?, 'issued', ?, ?, 'Synthetic event')`,
      randomUUID(), revision.body.id, site.id, auth.users.owner.id, at);

      await assert.rejects(() => db.run('UPDATE document_revisions SET title = ? WHERE id = ?',
        'Synthetic rewrite', revision.body.id), /immutable/i);
      await assert.rejects(() => db.run('DELETE FROM document_revisions WHERE id = ?', revision.body.id),
        /immutable/i);
      await assert.rejects(() => db.run("UPDATE document_events SET note = 'rewrite' WHERE document_id = ?",
        created.body.id), /append-only/i);
      await assert.rejects(() => db.run("UPDATE document_revision_events SET note = 'rewrite' WHERE revision_id = ?",
        revision.body.id), /append-only/i);
    });
  });
