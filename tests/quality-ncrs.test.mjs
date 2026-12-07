import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { Readable, Writable } from 'node:stream';

import { openSqliteTestDb, openTestDb, isPg } from './helpers/db.mjs';
import { authFixture } from './helpers/auth.mjs';
import { MemoryObjectStorage } from './helpers/object-storage.mjs';
import { createSite } from '../server/repository.mjs';
import { createServer } from '../server/http.mjs';
import { createLoginLimiter, hashPassword, login } from '../server/auth.mjs';

const pgSkip = isPg ? false : 'PostgreSQL not available locally';
const pdf = Buffer.from('%PDF-1.7\nSynthetic NCR evidence\n%%EOF\n');
const png = Buffer.from('synthetic ncr png bytes');
const base64 = value => value.toString('base64');
const pdfInput = { filename: 'synthetic-ncr.pdf', content_type: 'application/pdf', data_base64: base64(pdf) };
const pngInput = { filename: 'synthetic-ncr.png', content_type: 'image/png', data_base64: base64(png) };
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

for (const driver of ['sqlite', 'pg']) test(`quality NCR register ${driver}`,
  { skip: driver === 'pg' ? pgSkip : false }, async t => {
    const database = await (driver === 'sqlite' ? openSqliteTestDb() : openTestDb());
    const db = database.db;
    t.after(database.close);
    const auth = await authFixture(db);
    const storage = new MemoryObjectStorage();
    const server = createServer(db, { storage });
    const call = (method, path, options = {}) => invoke(server, path, { method, ...options });
    const at = '2026-01-01T00:00:00.000Z';

    // The quality module is strict: every test site grants it explicitly to
    // editor, verifier and viewer unless the test is about the gate.
    const grant = (site, userId, module = 'quality') => db.run(`INSERT INTO member_module_access
      (id, site_id, user_id, module, allowed, created_at, updated_at)
      VALUES (?, ?, ?, ?, TRUE, ?, ?)`,
    randomUUID(), site.id, userId, module, at, at);

    const newSite = async (label, { qualityGrant = true } = {}) => {
      const site = await createSite(db, { code: randomUUID(), name: `Synthetic NCR ${label}` });
      for (const role of ['owner', 'editor', 'verifier', 'viewer']) {
        await db.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)',
          site.id, auth.users[role].id, role);
      }
      if (qualityGrant) {
        for (const role of ['editor', 'verifier', 'viewer']) await grant(site, auth.users[role].id);
      }
      return site;
    };

    // A user of another site only: the membership join must turn every id route
    // into a 404 before the state or the module is judged.
    const outsider = async (label) => {
      const user = { id: randomUUID(), email: `${label}-${randomUUID()}@example.invalid`, name: `Synthetic ${label}` };
      await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
        VALUES (?, ?, ?, ?, 'scrypt', ?)`, user.id, user.email, user.name,
      await hashPassword('Synthetic-test-password!'), at);
      const result = await login(db, { email: user.email, password: 'Synthetic-test-password!' },
        { limiter: createLoginLimiter() });
      return { user, cookie: `sa_session=${result.token}` };
    };

    const registryCompany = async (site, name = 'Synthetic contractor') => {
      const id = randomUUID();
      await db.run(`INSERT INTO registry_companies (id, site_id, name, search_name, created_at, created_by)
        VALUES (?, ?, ?, ?, ?, ?)`, id, site.id, name, name.toLowerCase(), at, auth.users.owner.id);
      return id;
    };

    // The register needs an exact issued revision. The owner creates the
    // document through its own API, so the fixture uses the real revision path.
    const draftRevision = async (site, label = 'A') => {
      const document = await call('POST', '/api/documents', {
        cookie: auth.cookies.owner,
        body: {
          site_id: site.id, number: `DOC-${randomUUID().slice(0, 8).toUpperCase()}`,
          title: 'Synthetic NCR document', category: 'report', issuer: 'Synthetic issuer',
        },
      });
      assert.equal(document.status, 201);
      const revision = await call('POST', `/api/documents/${document.body.id}/revisions`, {
        cookie: auth.cookies.owner, body: { label },
      });
      assert.equal(revision.status, 201);
      const file = await call('POST', `/api/documents/revisions/${revision.body.id}/attachment`, {
        cookie: auth.cookies.owner, body: pdfInput,
      });
      assert.equal(file.status, 201);
      return revision.body;
    };
    const issuedRevision = async (site, label = 'A') => {
      const revision = await draftRevision(site, label);
      const issued = await call('POST', `/api/documents/revisions/${revision.id}/issue`, {
        cookie: auth.cookies.owner, body: {},
      });
      assert.equal(issued.status, 200);
      return issued.body;
    };

    const create = (site, overrides = {}, role = 'editor') => call('POST', '/api/quality/ncrs', {
      cookie: auth.cookies[role],
      body: {
        site_id: site.id, title: 'Synthetic nonconformance', description: 'Synthetic NCR description',
        severity: 'medium', source: 'internal', responsible_company_name: 'Synthetic contractor', ...overrides,
      },
    });
    const patch = (id, body, role = 'editor') =>
      call('PATCH', `/api/quality/ncrs/${id}`, { cookie: auth.cookies[role], body });
    const event = (id, body, role = 'editor') =>
      call('POST', `/api/quality/ncrs/${id}/events`, { cookie: auth.cookies[role], body });
    const detail = (id, role = 'viewer') =>
      call('GET', `/api/quality/ncrs/${id}`, { cookie: auth.cookies[role] });
    const list = (site, query = '', role = 'viewer') =>
      call('GET', `/api/quality/ncrs?site_id=${site.id}${query}`, { cookie: auth.cookies[role] });
    const responses = (id, role = 'viewer') =>
      call('GET', `/api/quality/ncrs/${id}/responses`, { cookie: auth.cookies[role] });
    const upload = (id, input = pdfInput, role = 'editor') =>
      call('POST', `/api/quality/ncrs/${id}/attachment`, { cookie: auth.cookies[role], body: input });
    const download = (id, attachmentId, role = 'viewer') =>
      call('GET', `/api/quality/ncrs/${id}/attachments/${attachmentId}`, { cookie: auth.cookies[role] });
    const remove = (id, attachmentId, role = 'editor') =>
      call('DELETE', `/api/quality/ncrs/${id}/attachments/${attachmentId}`, { cookie: auth.cookies[role] });
    const genericUpload = (body, role = 'editor') =>
      call('POST', '/api/attachments', { cookie: auth.cookies[role], body });

    const issue = async (site, overrides = {}) => {
      const created = await create(site, overrides);
      assert.equal(created.status, 201);
      const issued = await event(created.body.id, { event: 'issued', version: created.body.version });
      assert.equal(issued.status, 200);
      return issued.body;
    };
    const record = (ncr, overrides = {}, role = 'editor') => event(ncr.id, {
      event: 'response_recorded', version: ncr.version, disposition: 'rework',
      note: 'Synthetic response note', ...overrides,
    }, role);
    const accept = (ncr, role = 'owner') =>
      event(ncr.id, { event: 'response_accepted', version: ncr.version }, role);
    const verify = (ncr, overrides = {}, role = 'owner') => event(ncr.id, {
      event: 'resolution_verified', version: ncr.version,
      resolution_evidence_note: 'Synthetic resolution evidence', ...overrides,
    }, role);
    const close = (ncr, role = 'editor') =>
      event(ncr.id, { event: 'closed', version: ncr.version }, role);
    const auditRows = site => db.all(`SELECT * FROM audit_events
      WHERE site_id = ? AND entity_type IN ('quality_ncr', 'quality_ncr_response')
      ORDER BY at, id`, site.id);

    await t.test('progressive numbering is per site, atomic, immutable and never reused', async () => {
      const site = await newSite('numbering');
      const other = await newSite('numbering other');

      const first = await create(site);
      assert.equal(first.status, 201);
      assert.equal(first.body.number, 1);
      assert.equal(first.body.displayNumber, 'NCR-0001');
      assert.equal(first.body.status, 'draft');
      assert.ok(first.body.createdAt);

      const second = await create(site);
      assert.equal(second.status, 201);
      assert.equal(second.body.number, 2);
      assert.equal(second.body.displayNumber, 'NCR-0002');

      // Numbering is per site, not global.
      const otherFirst = await create(other);
      assert.equal(otherFirst.status, 201);
      assert.equal(otherFirst.body.number, 1);

      // Concurrent creates all receive a distinct number; the atomic counter is
      // the authority, not a read-then-max.
      const answers = await Promise.all(Array.from({ length: 4 }, () => create(site)));
      assert.deepEqual(answers.map(answer => answer.status), [201, 201, 201, 201]);
      const concurrent = answers.map(answer => answer.body.number).sort((a, b) => a - b);
      assert.deepEqual(concurrent, [3, 4, 5, 6]);
      assert.equal(new Set(concurrent).size, concurrent.length);

      // Cancellation does not release a number.
      const cancelled = await event(first.body.id, {
        event: 'cancelled', version: first.body.version, note: 'Synthetic cancellation',
      });
      assert.equal(cancelled.status, 200);
      const next = await create(site);
      assert.equal(next.status, 201);
      assert.equal(next.body.number, 7);

      // The number never changes, not even through a draft edit.
      const before = next.body;
      const edited = await patch(before.id, { version: before.version, title: 'Synthetic renamed NCR' });
      assert.equal(edited.status, 200);
      assert.equal(edited.body.number, before.number);
      assert.equal(edited.body.displayNumber, before.displayNumber);
      assert.equal(edited.body.title, 'Synthetic renamed NCR');
    });

    await t.test('every transition is admitted only from its predecessor and refusals carry the code', async () => {
      const site = await newSite('transitions');
      const created = await create(site);
      assert.equal(created.status, 201);
      const draft = created.body;

      const fromDraft = async body => {
        const answer = await event(draft.id, { version: draft.version, ...body });
        assert.equal(answer.status, 409);
        assert.equal(answer.body.code, 'QUALITY_NCR_TRANSITION');
      };
      await fromDraft({ event: 'response_recorded', disposition: 'rework', note: 'Synthetic' });
      await fromDraft({ event: 'response_accepted' });
      await fromDraft({ event: 'response_rejected', note: 'Synthetic rejection' });
      await fromDraft({ event: 'resolution_verified', resolution_evidence_note: 'Synthetic' });
      await fromDraft({ event: 'closed' });

      const issued = await event(draft.id, { event: 'issued', version: draft.version });
      assert.equal(issued.status, 200);
      assert.equal(issued.body.status, 'issued');
      assert.equal(issued.body.version, draft.version + 1);

      for (const body of [
        { event: 'issued' }, { event: 'response_accepted' }, { event: 'response_rejected', note: 'Synthetic rejection' },
        { event: 'resolution_verified', resolution_evidence_note: 'Synthetic' }, { event: 'closed' },
      ]) {
        const answer = await event(draft.id, { version: issued.body.version, ...body });
        assert.equal(answer.status, 409);
        assert.equal(answer.body.code, 'QUALITY_NCR_TRANSITION');
      }

      const recorded = await record(issued.body);
      assert.equal(recorded.status, 200);
      assert.equal(recorded.body.status, 'response_recorded');
      assert.equal(recorded.body.currentResponseId, recorded.body.responses[0].id);
      assert.equal(recorded.body.responses[0].seq, 1);

      for (const body of [
        { event: 'issued' }, { event: 'response_recorded', disposition: 'rework', note: 'Second' },
        { event: 'closed' },
      ]) {
        const answer = await event(draft.id, { version: recorded.body.version, ...body });
        assert.equal(answer.status, 409);
        assert.equal(answer.body.code, 'QUALITY_NCR_TRANSITION');
      }

      const accepted = await accept(recorded.body);
      assert.equal(accepted.status, 200);
      assert.equal(accepted.body.status, 'response_accepted');
      assert.equal(accepted.body.acceptedResponseId, recorded.body.responses[0].id);
      assert.ok(accepted.body.acceptedAt);
      assert.equal(accepted.body.resolutionVerifiedAt, null);
      assert.equal(accepted.body.closedAt, null);

      // Closure is not acceptance: it cannot happen before resolution verification.
      const premature = await close(accepted.body);
      assert.equal(premature.status, 409);
      assert.equal(premature.body.code, 'QUALITY_NCR_TRANSITION');

      const verified = await verify(accepted.body);
      assert.equal(verified.status, 409);
      assert.equal(verified.body.code, 'QUALITY_NCR_EVIDENCE_REQUIRED');
    });

    await t.test('acceptance, resolution verification and closure are distinct facts', async () => {
      const site = await newSite('acceptance');
      const issued = await issue(site);
      const recorded = await record(issued);
      assert.equal(recorded.status, 200);

      const accepted = await accept(recorded.body);
      assert.equal(accepted.status, 200);
      const acceptedAt = accepted.body.acceptedAt;
      assert.ok(acceptedAt);
      assert.equal(accepted.body.resolutionVerifiedAt, null);
      assert.equal(accepted.body.closedAt, null);

      // Verification needs documented resolution evidence, not only acceptance.
      const missing = await verify(accepted.body);
      assert.equal(missing.status, 409);
      assert.equal(missing.body.code, 'QUALITY_NCR_EVIDENCE_REQUIRED');

      assert.equal((await upload(issued.id, pdfInput)).status, 201);
      const afterUpload = (await detail(issued.id)).body;
      assert.ok(afterUpload.version > accepted.body.version);

      const verified = await verify(afterUpload);
      assert.equal(verified.status, 200);
      assert.equal(verified.body.status, 'resolution_verified');
      assert.equal(verified.body.acceptedAt, acceptedAt, 'verification does not touch acceptance');
      assert.ok(verified.body.resolutionVerifiedAt);
      assert.equal(verified.body.resolutionEvidenceNote, 'Synthetic resolution evidence');
      assert.equal(verified.body.closedAt, null);

      const closed = await close(verified.body);
      assert.equal(closed.status, 200);
      assert.equal(closed.body.status, 'closed');
      assert.equal(closed.body.acceptedAt, acceptedAt, 'closure is not a second acceptance');
      assert.equal(closed.body.resolutionVerifiedAt, verified.body.resolutionVerifiedAt);
      assert.ok(closed.body.closedAt);

      const again = await event(closed.body.id, { event: 'closed', version: closed.body.version });
      assert.equal(again.status, 409);
      assert.equal(again.body.code, 'QUALITY_NCR_TRANSITION');
      const cancelClosed = await event(closed.body.id, {
        event: 'cancelled', version: closed.body.version, note: 'Synthetic cancellation',
      });
      assert.equal(cancelClosed.status, 409);
      assert.equal(cancelClosed.body.code, 'QUALITY_NCR_TRANSITION');
    });

    await t.test('the response author cannot accept or verify their own response', async () => {
      const site = await newSite('segregation');
      const issued = await issue(site);
      const recorded = await record(issued, {}, 'editor');
      assert.equal(recorded.status, 200);

      // Editor has the legacy acceptance capability, but authored this response.
      const selfAccept = await accept(recorded.body, 'editor');
      assert.equal(selfAccept.status, 409);
      assert.equal(selfAccept.body.code, 'QUALITY_NCR_SELF_ACCEPT');

      // Owner records the response; editor accepts it; owner cannot then verify
      // the resolution of their own response.
      const ownerResponse = await issue(site);
      const byOwner = await record(ownerResponse, {}, 'owner');
      assert.equal(byOwner.status, 200);
      const acceptedByEditor = await accept(byOwner.body, 'editor');
      assert.equal(acceptedByEditor.status, 200);
      assert.equal((await upload(ownerResponse.id, pdfInput, 'editor')).status, 201);
      const afterUpload = (await detail(ownerResponse.id)).body;
      const selfVerify = await verify(afterUpload, {}, 'owner');
      assert.equal(selfVerify.status, 409);
      assert.equal(selfVerify.body.code, 'QUALITY_NCR_SELF_VERIFY');
      const verifiedByEditor = await verify(afterUpload, {}, 'editor');
      assert.equal(verifiedByEditor.status, 200);
    });

    await t.test('a rejection keeps the response in history and a corrected response gets the next sequence', async () => {
      const site = await newSite('rejection');
      const issued = await issue(site);
      const first = await record(issued, { note: 'First synthetic response' });
      assert.equal(first.status, 200);
      assert.equal(first.body.responses.length, 1);

      const rejected = await event(issued.id, {
        event: 'response_rejected', version: first.body.version, note: 'Synthetic rejection reason',
      });
      assert.equal(rejected.status, 200);
      assert.equal(rejected.body.status, 'issued');
      assert.equal(rejected.body.currentResponseId, null);
      assert.equal(rejected.body.responses.length, 1, 'the refused response remains in history');
      assert.equal(rejected.body.responses[0].note, 'First synthetic response');
      assert.ok(rejected.body.events.some(row => row.event === 'response_rejected'));

      const missingNote = await event(issued.id, {
        event: 'response_rejected', version: rejected.body.version,
      });
      assert.equal(missingNote.status, 400);

      const second = await record(rejected.body, { note: 'Corrected synthetic response', disposition: 'repair' });
      assert.equal(second.status, 200);
      assert.equal(second.body.responses.length, 2);
      assert.deepEqual(second.body.responses.map(row => row.seq), [1, 2]);
      assert.equal(second.body.responses[1].disposition, 'repair');

      const accepted = await accept(second.body);
      assert.equal(accepted.status, 200);
      assert.equal(accepted.body.acceptedResponseId, second.body.responses[1].id);
      assert.equal(accepted.body.responses.length, 2, 'acceptance rewrites no history');
    });

    await t.test('use_as_is requires a technical authorization reference and a motivation', async () => {
      const site = await newSite('use as is');
      const issued = await issue(site);

      const noReference = await record(issued, {
        disposition: 'use_as_is', note: 'Synthetic use-as-is motivation',
      });
      assert.equal(noReference.status, 400);

      const noMotivation = await record(issued, {
        disposition: 'use_as_is', technical_authorization_ref: 'TA-2026-001', note: '',
      });
      assert.equal(noMotivation.status, 400);

      const recorded = await record(issued, {
        disposition: 'use_as_is', technical_authorization_ref: 'TA-2026-001',
        note: 'Synthetic use-as-is motivation',
      });
      assert.equal(recorded.status, 200);
      assert.equal(recorded.body.responses[0].disposition, 'use_as_is');
      assert.equal(recorded.body.responses[0].technicalAuthorizationRef, 'TA-2026-001');
    });

    await t.test('the company is a registry reference with a historical name snapshot', async () => {
      const site = await newSite('company snapshot');
      const other = await newSite('company other');
      const companyId = await registryCompany(site, 'Synthetic Original Company');

      const created = await create(site, { responsible_company_id: companyId });
      assert.equal(created.status, 201);
      assert.equal(created.body.responsibleCompanyId, companyId);
      assert.equal(created.body.responsibleCompanyName, 'Synthetic Original Company');

      await db.run('UPDATE registry_companies SET name = ? WHERE id = ?',
        'Synthetic Renamed Company', companyId);
      const afterRename = (await detail(created.body.id)).body;
      assert.equal(afterRename.responsibleCompanyName, 'Synthetic Original Company',
        'the snapshot is not rewritten by a later registry rename');
      assert.equal(afterRename.responsibleCompanyId, companyId);

      const freeText = await create(site, { responsible_company_name: 'Synthetic free text company' });
      assert.equal(freeText.status, 201);
      assert.equal(freeText.body.responsibleCompanyId, null);
      assert.equal(freeText.body.responsibleCompanyName, 'Synthetic free text company');

      const foreignCompany = await registryCompany(other, 'Synthetic foreign company');
      const crossSite = await create(site, { responsible_company_id: foreignCompany });
      assert.equal(crossSite.status, 404);
      assert.equal(crossSite.body.code, 'QUALITY_NCR_COMPANY_NOT_FOUND');
    });

    await t.test('the referenced revision is exactly the issued revision of the same site', async () => {
      const site = await newSite('revision');
      const other = await newSite('revision other');

      const draft = await draftRevision(site, 'D');
      const notIssued = await create(site, { document_revision_id: draft.id });
      assert.equal(notIssued.status, 409);
      assert.equal(notIssued.body.code, 'QUALITY_NCR_REVISION_NOT_ISSUED');

      const issued = await issuedRevision(site, 'A');
      const exact = await create(site, { document_revision_id: issued.id });
      assert.equal(exact.status, 201);
      assert.equal(exact.body.documentRevisionId, issued.id);

      const foreign = await issuedRevision(other, 'A');
      const crossSite = await create(site, { document_revision_id: foreign.id });
      assert.equal(crossSite.status, 404);
      assert.equal(crossSite.body.code, 'QUALITY_NCR_REVISION_NOT_FOUND');
    });

    await t.test('every id route is a 404 for a member of another site', async () => {
      const site = await newSite('cross site');
      const other = await newSite('cross site other');
      const stranger = await outsider('ncr outsider');
      await db.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)',
        other.id, stranger.user.id, 'owner');

      const issued = await issue(site);
      const uploaded = await upload(issued.id, pdfInput);
      assert.equal(uploaded.status, 201);

      const answers = await Promise.all([
        call('GET', `/api/quality/ncrs/${issued.id}`, { cookie: stranger.cookie }),
        call('PATCH', `/api/quality/ncrs/${issued.id}`, {
          cookie: stranger.cookie, body: { version: issued.version, title: 'Synthetic outsider' },
        }),
        call('POST', `/api/quality/ncrs/${issued.id}/events`, {
          cookie: stranger.cookie, body: { event: 'cancelled', version: issued.version, note: 'Synthetic outsider' },
        }),
        call('GET', `/api/quality/ncrs/${issued.id}/responses`, { cookie: stranger.cookie }),
        call('GET', `/api/quality/ncrs/${issued.id}/attachments/${uploaded.body.id}`, { cookie: stranger.cookie }),
        call('DELETE', `/api/quality/ncrs/${issued.id}/attachments/${uploaded.body.id}`, { cookie: stranger.cookie }),
        call('POST', `/api/quality/ncrs/${issued.id}/attachment`, { cookie: stranger.cookie, body: pdfInput }),
      ]);
      for (const answer of answers) {
        assert.equal(answer.status, 404);
        assert.equal(answer.body.code, 'QUALITY_NCR_NOT_FOUND');
      }
      // The record did not change.
      const unchanged = (await detail(issued.id)).body;
      assert.equal(unchanged.status, 'issued');
      assert.equal(unchanged.attachments.length, 1);
    });

    await t.test('the strict module gate applies to every read and write', async () => {
      const closed = await newSite('module off', { qualityGrant: false });
      const deniedCreate = await create(closed);
      assert.equal(deniedCreate.status, 403);
      assert.equal(deniedCreate.body.code, 'MODULE_FORBIDDEN');
      assert.equal((await list(closed, '', 'editor')).status, 403);

      const site = await newSite('module toggled');
      const created = await create(site);
      assert.equal(created.status, 201);
      await db.run(`DELETE FROM member_module_access
        WHERE site_id = ? AND user_id = ? AND module = 'quality'`, site.id, auth.users.editor.id);
      const deniedRead = await detail(created.body.id, 'editor');
      assert.equal(deniedRead.status, 403);
      assert.equal(deniedRead.body.code, 'MODULE_FORBIDDEN');
      const deniedWrite = await event(created.body.id, {
        event: 'issued', version: created.body.version,
      }, 'editor');
      assert.equal(deniedWrite.status, 403);
      assert.equal(deniedWrite.body.code, 'MODULE_FORBIDDEN');

      // The owner keeps the module through the role, not through a row.
      assert.equal((await detail(created.body.id, 'owner')).status, 200);
    });

    await t.test('roles and the S1 verify capability separate authoring from acceptance', async () => {
      const site = await newSite('roles');
      const issued = await issue(site);

      assert.equal((await create(site, {}, 'viewer')).status, 403);
      assert.equal((await event(issued.id, { event: 'cancelled', version: issued.version, note: 'viewer' },
        'viewer')).status, 403);
      assert.equal((await detail(issued.id, 'viewer')).status, 200);

      const recorded = await record(issued);
      assert.equal(recorded.status, 200);
      assert.equal((await accept(recorded.body, 'viewer')).status, 403);

      // A Site Manager is the existing S1 role, not a parallel permission
      // table: the assignment grants the template's 'verify' capability.
      await db.run(`INSERT INTO site_role_assignments
        (id, site_id, user_id, role, valid_from, created_at, updated_at)
        VALUES (?, ?, ?, 'site_manager', '2020-01-01', ?, ?)`,
      randomUUID(), site.id, auth.users.viewer.id, at, at);
      const accepted = await accept(recorded.body, 'viewer');
      assert.equal(accepted.status, 200);
      assert.equal(accepted.body.acceptedById, auth.users.viewer.id);

      assert.equal((await upload(issued.id, pdfInput, 'editor')).status, 201);
      const afterUpload = (await detail(issued.id)).body;
      const verified = await verify(afterUpload, {}, 'viewer');
      assert.equal(verified.status, 200);
      assert.equal(verified.body.resolutionVerifiedById, auth.users.viewer.id);
    });

    await t.test('a stale version is a conflict, never a silent overwrite', async () => {
      const site = await newSite('version');
      const created = await create(site);
      assert.equal(created.status, 201);
      const stale = created.body.version;

      const concurrent = await Promise.all([
        patch(created.body.id, { version: stale, title: 'Synthetic first writer' }),
        patch(created.body.id, { version: stale, title: 'Synthetic second writer' }),
      ]);
      assert.deepEqual(concurrent.map(answer => answer.status).sort(), [200, 409]);
      assert.equal(concurrent.find(answer => answer.status === 409).body.code, 'QUALITY_NCR_CONFLICT');
      const afterPatch = (await detail(created.body.id)).body;

      const events = await Promise.all([
        event(created.body.id, { event: 'cancelled', version: afterPatch.version, note: 'Synthetic first cancel' }),
        event(created.body.id, { event: 'cancelled', version: afterPatch.version, note: 'Synthetic second cancel' }),
      ]);
      assert.deepEqual(events.map(answer => answer.status).sort(), [200, 409]);
      assert.equal(events.find(answer => answer.status === 409).body.code, 'QUALITY_NCR_CONFLICT');
      assert.equal((await detail(created.body.id)).body.status, 'cancelled');

      // A stale version is also refused on an otherwise invalid transition.
      const staleEvent = await event(created.body.id, { event: 'closed', version: 1 });
      assert.equal(staleEvent.status, 409);
      assert.equal(staleEvent.body.code, 'QUALITY_NCR_CONFLICT');
    });

    await t.test('attachments advance the version, freeze with the NCR and keep integrity', async () => {
      const site = await newSite('attachments');
      const issued = await issue(site);
      const before = (await detail(issued.id)).body;

      const first = await upload(issued.id, pdfInput);
      assert.equal(first.status, 201);
      assert.equal(first.body.filename, pdfInput.filename);
      assert.equal(first.body.content_sha256, textSha(pdf));
      assert.equal(Number(first.body.size), pdf.length);
      const afterFirst = (await detail(issued.id)).body;
      assert.equal(afterFirst.version, before.version + 1, 'uploading a file advances the NCR version');
      assert.equal(afterFirst.attachments.length, 1);

      const second = await upload(issued.id, pngInput);
      assert.equal(second.status, 201);
      assert.equal((await detail(issued.id)).body.attachments.length, 2, 'multiple files are allowed');

      const file = await download(issued.id, first.body.id);
      assert.equal(file.status, 200);
      assert.equal(file.headers['content-type'], 'application/pdf');
      assert.deepEqual(file.raw, pdf);

      const removed = await remove(issued.id, second.body.id);
      assert.equal(removed.status, 204);
      const afterRemove = (await detail(issued.id)).body;
      assert.equal(afterRemove.attachments.length, 1);
      assert.ok(afterRemove.version > afterFirst.version);

      // A file whose extension contradicts the declared type is refused.
      const badType = await upload(issued.id, {
        filename: 'synthetic.exe', content_type: 'application/pdf', data_base64: base64(pdf),
      });
      assert.equal(badType.status, 415);

      const recorded = await record(afterRemove);
      assert.equal(recorded.status, 200);
      const accepted = await accept(recorded.body);
      assert.equal(accepted.status, 200);
      const beforeVerify = (await detail(issued.id)).body;
      const verified = await verify(beforeVerify);
      assert.equal(verified.status, 200);
      // Verification attests the files that are there: from that point the set
      // is frozen, so deleting the evidence cannot precede a silent closure.
      const deleteAfterVerify = await remove(issued.id, first.body.id);
      assert.equal(deleteAfterVerify.status, 409);
      assert.equal(deleteAfterVerify.body.code, 'QUALITY_NCR_EVIDENCE_FROZEN');
      assert.equal((await upload(issued.id, pngInput)).status, 409);
      const closed = await close(verified.body);
      assert.equal(closed.status, 200);

      const frozenUpload = await upload(issued.id, pdfInput);
      assert.equal(frozenUpload.status, 409);
      assert.equal(frozenUpload.body.code, 'QUALITY_NCR_EVIDENCE_FROZEN');
      const frozenDelete = await remove(issued.id, first.body.id);
      assert.equal(frozenDelete.status, 409);
      assert.equal(frozenDelete.body.code, 'QUALITY_NCR_EVIDENCE_FROZEN');
      // Reading the evidence stays possible after the freeze.
      assert.deepEqual((await download(issued.id, first.body.id)).raw, pdf);

      // A recorded response or event is evidence too: no file write is admitted.
      const responseId = closed.body.responses[0].id;
      const eventId = closed.body.events[0].id;
      for (const [entityType, entityId] of [['quality_ncr_response', responseId],
        ['quality_ncr_event', eventId]]) {
        const answer = await genericUpload({
          site_id: site.id, entity_type: entityType, entity_id: entityId, ...pdfInput,
        });
        assert.equal(answer.status, 409);
        assert.equal(answer.body.code, 'QUALITY_NCR_EVIDENCE_FROZEN');
      }
    });

    await t.test('cancellation is a traced act that preserves responses and evidence', async () => {
      const site = await newSite('cancellation');
      const issued = await issue(site);
      const recorded = await record(issued);
      assert.equal(recorded.status, 200);
      assert.equal((await upload(issued.id, pdfInput)).status, 201);
      const beforeCancel = (await detail(issued.id)).body;

      const missing = await event(issued.id, { event: 'cancelled', version: beforeCancel.version });
      assert.equal(missing.status, 400);
      const cancelled = await event(issued.id, {
        event: 'cancelled', version: beforeCancel.version, note: 'Synthetic cancellation reason',
      });
      assert.equal(cancelled.status, 200);
      assert.equal(cancelled.body.status, 'cancelled');
      assert.equal(cancelled.body.responses.length, 1);
      assert.equal(cancelled.body.responses[0].id, recorded.body.responses[0].id);
      assert.equal(cancelled.body.attachments.length, 1);
      assert.equal(cancelled.body.attachments[0].id, beforeCancel.attachments[0].id);
      assert.ok(cancelled.body.events.some(row => row.event === 'cancelled'
        && row.note === 'Synthetic cancellation reason'));

      const again = await event(issued.id, {
        event: 'cancelled', version: cancelled.body.version, note: 'Second cancellation',
      });
      assert.equal(again.status, 409);
      assert.equal(again.body.code, 'QUALITY_NCR_TRANSITION');
      const closed = await close(cancelled.body);
      assert.equal(closed.status, 409);
      assert.equal(closed.body.code, 'QUALITY_NCR_TRANSITION');
    });

    await t.test('events and responses are append-only, and each act is audited once', async () => {
      const site = await newSite('audit');
      const created = await create(site);
      assert.equal(created.status, 201);
      assert.equal((await auditRows(site)).length, 1);
      const ncrId = created.body.id;

      const issued = await event(ncrId, { event: 'issued', version: created.body.version });
      assert.equal(issued.status, 200);
      assert.equal((await auditRows(site)).length, 2);

      const recorded = await record(issued.body);
      assert.equal(recorded.status, 200);
      assert.equal((await auditRows(site)).length, 3);

      const accepted = await accept(recorded.body);
      assert.equal(accepted.status, 200);
      assert.equal((await auditRows(site)).length, 4);

      assert.equal((await upload(ncrId, pdfInput)).status, 201);
      assert.equal((await auditRows(site)).length, 4, 'a file write is not a separate audited act');

      const afterUpload = (await detail(ncrId)).body;
      const verified = await verify(afterUpload);
      assert.equal(verified.status, 200);
      assert.equal((await auditRows(site)).length, 5);
      const closed = await close(verified.body);
      assert.equal(closed.status, 200);
      const rows = await auditRows(site);
      assert.equal(rows.length, 6);
      assert.deepEqual(rows.map(row => `${row.entity_type}:${row.action}`).sort(), [
        'quality_ncr:create', 'quality_ncr:update', 'quality_ncr:update',
        'quality_ncr:update', 'quality_ncr:update', 'quality_ncr_response:create',
      ]);

      // Reads write nothing.
      await detail(created.body.id);
      await list(site);
      await responses(created.body.id);
      await download(created.body.id, closed.body.attachments[0].id);
      assert.equal((await auditRows(site)).length, 6);

      // Responses and events refuse a rewrite in both engines.
      await assert.rejects(() => db.run(`UPDATE quality_ncr_responses
        SET note = 'Synthetic rewrite' WHERE ncr_id = ?`, created.body.id), /append-only/i);
      await assert.rejects(() => db.run('DELETE FROM quality_ncr_responses WHERE ncr_id = ?',
        created.body.id), /append-only/i);
      await assert.rejects(() => db.run(`UPDATE quality_ncr_events
        SET note = 'Synthetic rewrite' WHERE ncr_id = ?`, created.body.id), /append-only/i);
      await assert.rejects(() => db.run('DELETE FROM quality_ncr_events WHERE ncr_id = ?',
        created.body.id), /append-only/i);
      if (driver === 'pg') {
        // PostgreSQL may refuse the TRUNCATE first because another table
        // references it; either refusal protects the history.
        const truncateRefused = /append-only|foreign key|cannot truncate/i;
        await assert.rejects(() => db.run('TRUNCATE quality_ncr_responses'), truncateRefused);
        await assert.rejects(() => db.run('TRUNCATE quality_ncr_events'), truncateRefused);
      }

      // The audit listing hides quality snapshots from a reviewer without the
      // strict module, and the owner keeps them.
      const hidden = await newSite('audit hidden', { qualityGrant: false });
      const hiddenNcr = await create(hidden, {}, 'owner');
      assert.equal(hiddenNcr.status, 201);
      const denied = await call('GET',
        `/api/audit?site_id=${hidden.id}&entity_type=quality_ncr`, { cookie: auth.cookies.verifier });
      assert.equal(denied.status, 403);
      assert.equal(denied.body.code, 'MODULE_FORBIDDEN');
      const allowed = await call('GET',
        `/api/audit?site_id=${hidden.id}&entity_type=quality_ncr`, { cookie: auth.cookies.owner });
      assert.equal(allowed.status, 200);
      assert.equal(allowed.body.length, 1);
      const unfiltered = await call('GET', `/api/audit?site_id=${hidden.id}`,
        { cookie: auth.cookies.verifier });
      assert.equal(unfiltered.status, 200);
      assert.equal(unfiltered.body.length, 0);
    });
  });
