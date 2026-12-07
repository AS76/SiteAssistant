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
const pdf = Buffer.from('%PDF-1.7\nSynthetic WIR evidence\n%%EOF\n');
const png = Buffer.from('synthetic wir png bytes');
const base64 = value => value.toString('base64');
const pdfInput = { filename: 'synthetic-wir.pdf', content_type: 'application/pdf', data_base64: base64(pdf) };
const pngInput = { filename: 'synthetic-wir.png', content_type: 'image/png', data_base64: base64(png) };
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

for (const driver of ['sqlite', 'pg']) test(`quality WIR register ${driver}`,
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
      const site = await createSite(db, { code: randomUUID(), name: `Synthetic WIR ${label}` });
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

    const place = async (site, name = 'Synthetic zone') => {
      const created = await call('POST', '/api/places', {
        cookie: auth.cookies.owner, body: { siteId: site.id, kind: 'zone', name },
      });
      assert.equal(created.status, 201);
      return created.body;
    };

    // Assets are inserted directly: this slice is not about the asset register,
    // and the WIR only needs a same-site asset to point at.
    const asset = async (site, tag = 'SYN-WIR') => {
      const id = randomUUID();
      await db.run(`INSERT INTO assets (id, site_id, tag, name, category, status, serial_number, created_at, updated_at)
        VALUES (?, ?, ?, 'Synthetic asset', 'pump', 'planned', ?, ?, ?)`,
      id, site.id, `${tag}-${randomUUID().slice(0, 8)}`, `SERIAL-${randomUUID().slice(0, 8)}`, at, at);
      return id;
    };

    // The register needs an exact issued revision. The owner creates the
    // document through its own API, so the fixture uses the real revision path.
    const draftRevision = async (site, label = 'A') => {
      const document = await call('POST', '/api/documents', {
        cookie: auth.cookies.owner,
        body: {
          site_id: site.id, number: `DOC-${randomUUID().slice(0, 8).toUpperCase()}`,
          title: 'Synthetic WIR document', category: 'report', issuer: 'Synthetic issuer',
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

    const create = (site, overrides = {}, role = 'editor') => call('POST', '/api/quality/wirs', {
      cookie: auth.cookies[role],
      body: {
        site_id: site.id, title: 'Synthetic work inspection', description: 'Synthetic WIR description',
        ...overrides,
      },
    });
    const event = (id, body, role = 'editor') =>
      call('POST', `/api/quality/wirs/${id}/events`, { cookie: auth.cookies[role], body });
    const detail = (id, role = 'viewer') =>
      call('GET', `/api/quality/wirs/${id}`, { cookie: auth.cookies[role] });
    const list = (site, query = '', role = 'viewer') =>
      call('GET', `/api/quality/wirs?site_id=${site.id}${query}`, { cookie: auth.cookies[role] });
    const upload = (id, input = pdfInput, role = 'editor') =>
      call('POST', `/api/quality/wirs/${id}/attachment`, { cookie: auth.cookies[role], body: input });
    const download = (id, attachmentId, role = 'viewer') =>
      call('GET', `/api/quality/wirs/${id}/attachments/${attachmentId}`, { cookie: auth.cookies[role] });
    const remove = (id, attachmentId, role = 'editor') =>
      call('DELETE', `/api/quality/wirs/${id}/attachments/${attachmentId}`, { cookie: auth.cookies[role] });

    const requested = async (site, overrides = {}, role = 'editor') => {
      const placeRow = await place(site);
      const created = await create(site, { place_id: placeRow.id, ...overrides }, role);
      assert.equal(created.status, 201);
      return created.body;
    };
    const inspect = (wir, overrides = {}, role = 'owner') => event(wir.id, {
      event: 'inspected', outcome: 'passed', note: 'Synthetic inspection note', version: wir.version, ...overrides,
    }, role);
    const close = (wir, role = 'editor') =>
      event(wir.id, { event: 'closed', version: wir.version }, role);
    const cancel = (wir, note = 'Synthetic cancellation reason', role = 'editor') =>
      event(wir.id, { event: 'cancelled', version: wir.version, note }, role);
    const ncr = async (site, overrides = {}) => {
      const created = await call('POST', '/api/quality/ncrs', {
        cookie: auth.cookies.editor,
        body: {
          site_id: site.id, title: 'Synthetic nonconformance', description: 'Synthetic NCR description',
          severity: 'medium', source: 'internal', responsible_company_name: 'Synthetic contractor', ...overrides,
        },
      });
      assert.equal(created.status, 201);
      return created.body;
    };
    const auditRows = site => db.all(`SELECT * FROM audit_events
      WHERE site_id = ? AND entity_type = 'quality_wir' ORDER BY at, id`, site.id);

    await t.test('progressive numbering is per site, atomic, immutable and never reused', async () => {
      const site = await newSite('numbering');
      const other = await newSite('numbering other');
      const placeRow = await place(site);
      const otherPlace = await place(other);

      const first = await create(site, { place_id: placeRow.id });
      assert.equal(first.status, 201);
      assert.equal(first.body.number, 1);
      assert.equal(first.body.displayNumber, 'WIR-0001');
      assert.equal(first.body.status, 'requested');
      assert.equal(first.body.requestedById, auth.users.editor.id);
      assert.ok(first.body.requestedAt);
      assert.equal(first.body.inspectorId, null);
      assert.equal(first.body.inspectedAt, null);
      assert.deepEqual(first.body.events.map(row => row.event), ['requested']);
      assert.equal(first.body.events[0].version, 1);

      const second = await create(site, { place_id: placeRow.id });
      assert.equal(second.status, 201);
      assert.equal(second.body.displayNumber, 'WIR-0002');

      // Numbering is per site, not global.
      const otherFirst = await create(other, { place_id: otherPlace.id });
      assert.equal(otherFirst.status, 201);
      assert.equal(otherFirst.body.number, 1);

      // Concurrent creates all receive a distinct sequential number; the atomic
      // counter is the authority, not a read-then-max.
      const answers = await Promise.all(Array.from({ length: 4 },
        () => create(site, { place_id: placeRow.id })));
      assert.deepEqual(answers.map(answer => answer.status), [201, 201, 201, 201]);
      const concurrent = answers.map(answer => answer.body.number).sort((a, b) => a - b);
      assert.deepEqual(concurrent, [3, 4, 5, 6]);
      assert.equal(new Set(answers.map(answer => answer.body.displayNumber)).size, 4);

      // Cancellation does not release a number.
      const cancelled = await cancel(first.body);
      assert.equal(cancelled.status, 200);
      const next = await create(site, { place_id: placeRow.id });
      assert.equal(next.status, 201);
      assert.equal(next.body.number, 7);
      assert.equal(next.body.displayNumber, 'WIR-0007');
    });

    await t.test('the place is mandatory and the asset, revision and previous WIR stay in the same site', async () => {
      const site = await newSite('scope');
      const other = await newSite('scope other');
      const placeRow = await place(site, 'Synthetic local zone');
      const foreignPlace = await place(other, 'Synthetic foreign zone');
      const localAsset = await asset(site);
      const foreignAsset = await asset(other, 'FOREIGN');

      const missingPlace = await create(site);
      assert.equal(missingPlace.status, 400);

      const ownPlace = await create(site, { place_id: placeRow.id, asset_id: localAsset });
      assert.equal(ownPlace.status, 201);
      assert.equal(ownPlace.body.placeId, placeRow.id);
      assert.equal(ownPlace.body.assetId, localAsset);

      const crossPlace = await create(site, { place_id: foreignPlace.id });
      assert.equal(crossPlace.status, 404);
      assert.equal(crossPlace.body.code, 'QUALITY_WIR_PLACE_NOT_FOUND');

      const crossAsset = await create(site, { place_id: placeRow.id, asset_id: foreignAsset });
      assert.equal(crossAsset.status, 404);
      assert.equal(crossAsset.body.code, 'QUALITY_WIR_ASSET_NOT_FOUND');

      const foreignRevision = await issuedRevision(other, 'A');
      const crossRevision = await create(site, { place_id: placeRow.id, document_revision_id: foreignRevision.id });
      assert.equal(crossRevision.status, 404);
      assert.equal(crossRevision.body.code, 'QUALITY_WIR_REVISION_NOT_FOUND');

      const foreignWir = await create(other, { place_id: foreignPlace.id });
      assert.equal(foreignWir.status, 201);
      const crossSupersedes = await create(site, { place_id: placeRow.id, supersedes_wir_id: foreignWir.body.id });
      assert.equal(crossSupersedes.status, 404);
      assert.equal(crossSupersedes.body.code, 'QUALITY_WIR_SUPERSEDES_NOT_FOUND');

      // A re-inspection names the previous WIR of the same site and records the
      // ITP point exactly as written.
      const supersedes = await create(site, {
        place_id: placeRow.id, supersedes_wir_id: ownPlace.body.id, itp_point_code: 'ITP-STR-04 / b',
      });
      assert.equal(supersedes.status, 201);
      assert.equal(supersedes.body.supersedesWirId, ownPlace.body.id);
      assert.equal(supersedes.body.itpPointCode, 'ITP-STR-04 / b');
    });

    await t.test('the referenced revision must be an issued revision of the same site', async () => {
      const site = await newSite('revision');
      const placeRow = await place(site);

      const draft = await draftRevision(site, 'D');
      const notIssued = await create(site, { place_id: placeRow.id, document_revision_id: draft.id });
      assert.equal(notIssued.status, 409);
      assert.equal(notIssued.body.code, 'QUALITY_WIR_REVISION_NOT_ISSUED');

      const issued = await issuedRevision(site, 'A');
      const exact = await create(site, { place_id: placeRow.id, document_revision_id: issued.id });
      assert.equal(exact.status, 201);
      assert.equal(exact.body.documentRevisionId, issued.id);
    });

    await t.test('roles separate requesting from inspecting and the requester cannot inspect their own WIR', async () => {
      const site = await newSite('roles');
      const placeRow = await place(site);

      assert.equal((await create(site, { place_id: placeRow.id }, 'viewer')).status, 403);
      assert.equal((await create(site, { place_id: placeRow.id }, 'verifier')).status, 403);

      const own = await requested(site);
      assert.equal(own.requestedById, auth.users.editor.id);
      // The editor holds the legacy verification capability but authored the
      // request, so the same act cannot attest it.
      const self = await inspect(own, {}, 'editor');
      assert.equal(self.status, 409);
      assert.equal(self.body.code, 'QUALITY_WIR_SELF_INSPECT');

      // A verifier membership without the S1 capability is refused.
      assert.equal((await inspect(own, {}, 'verifier')).status, 403);
      // The owner holds the legacy capability and is not the requester.
      const inspected = await inspect(own, {}, 'owner');
      assert.equal(inspected.status, 200);
      assert.equal(inspected.body.status, 'passed');
      assert.equal(inspected.body.inspectorId, auth.users.owner.id);
      assert.ok(inspected.body.inspectedAt);

      // A Site Manager is the existing S1 role: the assignment grants 'verify'
      // to an otherwise read-only membership, which may then inspect.
      const second = await requested(site);
      await db.run(`INSERT INTO site_role_assignments
        (id, site_id, user_id, role, valid_from, created_at, updated_at)
        VALUES (?, ?, ?, 'site_manager', '2020-01-01', ?, ?)`,
      randomUUID(), site.id, auth.users.viewer.id, at, at);
      const byManager = await inspect(second, {}, 'viewer');
      assert.equal(byManager.status, 200);
      assert.equal(byManager.body.inspectorId, auth.users.viewer.id);
    });

    await t.test('every transition is admitted only from its predecessor and refusals carry the code', async () => {
      const site = await newSite('transitions');
      const wir = await requested(site);

      for (const body of [
        { event: 'requested' },
        { event: 'closed' },
      ]) {
        const answer = await event(wir.id, { version: wir.version, ...body });
        assert.equal(answer.status, 409, `${body.event} from requested`);
        assert.equal(answer.body.code, 'QUALITY_WIR_TRANSITION');
      }
      const unknown = await event(wir.id, { event: 'approved', version: wir.version });
      assert.equal(unknown.status, 400);

      const inspected = await inspect(wir);
      assert.equal(inspected.status, 200);
      assert.equal(inspected.body.version, wir.version + 1);
      assert.equal(inspected.body.events.at(-1).event, 'inspected');
      assert.equal(inspected.body.events.at(-1).version, inspected.body.version);

      // The inspection is the only act admitted from requested, and a second
      // inspection of the same record is refused.
      const again = await inspect(inspected.body);
      assert.equal(again.status, 409);
      assert.equal(again.body.code, 'QUALITY_WIR_TRANSITION');
      const cancelInspected = await cancel(inspected.body);
      assert.equal(cancelInspected.status, 409);
      assert.equal(cancelInspected.body.code, 'QUALITY_WIR_TRANSITION');

      const closed = await close(inspected.body);
      assert.equal(closed.status, 200);
      assert.equal(closed.body.status, 'closed');
      const secondClose = await close(closed.body);
      assert.equal(secondClose.status, 409);
      assert.equal(secondClose.body.code, 'QUALITY_WIR_TRANSITION');
      assert.equal((await cancel(closed.body)).status, 409);
    });

    await t.test('closing is admitted only from a passed inspection and a failed WIR is terminal', async () => {
      const site = await newSite('terminal');

      const fromRequested = await requested(site);
      const premature = await close(fromRequested);
      assert.equal(premature.status, 409);
      assert.equal(premature.body.code, 'QUALITY_WIR_TRANSITION');

      const failed = await requested(site);
      const failure = await inspect(failed, { outcome: 'failed', note: 'Synthetic failure reason' });
      assert.equal(failure.status, 200);
      assert.equal(failure.body.status, 'failed');
      assert.equal((await close(failure.body)).status, 409);
      // The failed record stays as evidence: it cannot be cancelled or reopened.
      assert.equal((await cancel(failure.body)).status, 409);

      // A re-inspection is a new WIR that names the failed one.
      const reinspection = await create(site, {
        place_id: failed.placeId, supersedes_wir_id: failed.id,
      });
      assert.equal(reinspection.status, 201);
      assert.equal(reinspection.body.status, 'requested');
      assert.equal(reinspection.body.supersedesWirId, failed.id);
      const previous = (await detail(failed.id)).body;
      assert.equal(previous.status, 'failed', 'the previous WIR stays failed');
      assert.deepEqual(previous.events.map(row => row.event), ['requested', 'inspected']);
    });

    await t.test('a failure needs a reason and the note is required for every inspection', async () => {
      const site = await newSite('reason');
      const wir = await requested(site);

      const noNote = await event(wir.id, {
        event: 'inspected', outcome: 'failed', version: wir.version,
      });
      assert.equal(noNote.status, 400);
      const shortReason = await event(wir.id, {
        event: 'inspected', outcome: 'failed', note: 'no', version: wir.version,
      });
      assert.equal(shortReason.status, 400);
      const noOutcome = await event(wir.id, {
        event: 'inspected', note: 'Synthetic inspection note', version: wir.version,
      });
      assert.equal(noOutcome.status, 400);
      const badOutcome = await event(wir.id, {
        event: 'inspected', outcome: 'conditional', note: 'Synthetic inspection note', version: wir.version,
      });
      assert.equal(badOutcome.status, 400);

      // Nothing was written by a refused act.
      const unchanged = (await detail(wir.id)).body;
      assert.equal(unchanged.status, 'requested');
      assert.equal(unchanged.version, wir.version);
      assert.equal(unchanged.events.length, 1);

      const failed = await inspect(wir, { outcome: 'failed', note: 'Synthetic failure reason' });
      assert.equal(failed.status, 200);
      assert.equal(failed.body.outcomeNote, 'Synthetic failure reason');
    });

    await t.test('cancellation is admitted only from requested and needs a note', async () => {
      const site = await newSite('cancellation');
      const wir = await requested(site);

      const missing = await event(wir.id, { event: 'cancelled', version: wir.version });
      assert.equal(missing.status, 400);
      const cancelled = await cancel(wir);
      assert.equal(cancelled.status, 200);
      assert.equal(cancelled.body.status, 'cancelled');
      assert.equal(cancelled.body.events.at(-1).note, 'Synthetic cancellation reason');
      const again = await cancel(cancelled.body);
      assert.equal(again.status, 409);
      assert.equal(again.body.code, 'QUALITY_WIR_TRANSITION');
    });

    await t.test('the linked NCR is of the same site and still live', async () => {
      const site = await newSite('ncr link');
      const other = await newSite('ncr link other');
      const wir = await requested(site);

      const local = await ncr(site);
      const linked = await inspect(wir, { outcome: 'failed', note: 'Synthetic failure reason',
        quality_ncr_id: local.id });
      assert.equal(linked.status, 200);
      assert.equal(linked.body.qualityNcrId, local.id);

      // The NCR is raised by its own register, never copied from the WIR.
      const raised = (await call('GET', `/api/quality/ncrs/${local.id}`, { cookie: auth.cookies.editor })).body;
      assert.equal(raised.title, 'Synthetic nonconformance');
      assert.notEqual(raised.description, linked.body.outcomeNote);

      const foreign = await ncr(other);
      const crossSite = await requested(site);
      const refused = await inspect(crossSite, { outcome: 'failed', note: 'Synthetic failure reason',
        quality_ncr_id: foreign.id });
      assert.equal(refused.status, 409);
      assert.equal(refused.body.code, 'QUALITY_WIR_NCR_INVALID');

      const cancelledNcr = await ncr(site);
      const cancelled = await call('POST', `/api/quality/ncrs/${cancelledNcr.id}/events`, {
        cookie: auth.cookies.editor,
        body: { event: 'cancelled', version: cancelledNcr.version, note: 'Synthetic NCR cancellation' },
      });
      assert.equal(cancelled.status, 200);
      const dead = await inspect(await requested(site), {
        outcome: 'failed', note: 'Synthetic failure reason', quality_ncr_id: cancelledNcr.id,
      });
      assert.equal(dead.status, 409);
      assert.equal(dead.body.code, 'QUALITY_WIR_NCR_INVALID');

      // A passing inspection has no nonconformance to link.
      const passedWithNcr = await inspect(await requested(site), { quality_ncr_id: local.id });
      assert.equal(passedWithNcr.status, 400);
    });

    await t.test('attachments allow multiple files, advance the version and freeze at inspection', async () => {
      const site = await newSite('attachments');
      const wir = await requested(site);
      const before = (await detail(wir.id)).body;

      const first = await upload(wir.id, pdfInput);
      assert.equal(first.status, 201);
      assert.equal(first.body.filename, pdfInput.filename);
      assert.equal(first.body.content_sha256, textSha(pdf));
      assert.equal(Number(first.body.size), pdf.length);
      const afterFirst = (await detail(wir.id)).body;
      assert.equal(afterFirst.version, before.version + 1, 'uploading a file advances the WIR version');
      assert.equal(afterFirst.attachments.length, 1);

      const second = await upload(wir.id, pngInput);
      assert.equal(second.status, 201);
      assert.equal((await detail(wir.id)).body.attachments.length, 2, 'multiple files are allowed');

      const file = await download(wir.id, first.body.id);
      assert.equal(file.status, 200);
      assert.equal(file.headers['content-type'], 'application/pdf');
      assert.deepEqual(file.raw, pdf);

      const removed = await remove(wir.id, second.body.id);
      assert.equal(removed.status, 204);
      const afterRemove = (await detail(wir.id)).body;
      assert.equal(afterRemove.attachments.length, 1);
      assert.ok(afterRemove.version > afterFirst.version);

      // A file whose extension contradicts the declared type is refused.
      const badType = await upload(wir.id, {
        filename: 'synthetic.exe', content_type: 'application/pdf', data_base64: base64(pdf),
      });
      assert.equal(badType.status, 415);

      // The inspection attests the files that are there: from that act the set
      // is frozen, not only at closure.
      const inspected = await inspect(afterRemove);
      assert.equal(inspected.status, 200);
      assert.equal(inspected.body.attachments.length, 1);
      const frozenUpload = await upload(wir.id, pdfInput);
      assert.equal(frozenUpload.status, 409);
      assert.equal(frozenUpload.body.code, 'QUALITY_WIR_EVIDENCE_FROZEN');
      const frozenDelete = await remove(wir.id, first.body.id);
      assert.equal(frozenDelete.status, 409);
      assert.equal(frozenDelete.body.code, 'QUALITY_WIR_EVIDENCE_FROZEN');
      // Reading the evidence stays possible after the freeze.
      assert.deepEqual((await download(wir.id, first.body.id)).raw, pdf);
      // The generic attachment route applies the same rule.
      const generic = await call('POST', '/api/attachments', {
        cookie: auth.cookies.editor,
        body: { site_id: site.id, entity_type: 'quality_wir', entity_id: wir.id, ...pdfInput },
      });
      assert.equal(generic.status, 409);
      assert.equal(generic.body.code, 'QUALITY_WIR_EVIDENCE_FROZEN');
    });

    await t.test('a stale version is a conflict, never a silent overwrite', async () => {
      const site = await newSite('version');
      const wir = await requested(site);
      const stale = wir.version;

      const concurrent = await Promise.all([
        close(wir),
        close(wir),
      ]);
      // Closing a requested WIR is refused, so use the admitted act for the race.
      assert.deepEqual(concurrent.map(answer => answer.status), [409, 409]);

      const race = await Promise.all([
        inspect(wir, {}, 'owner'),
        inspect(wir, {}, 'owner'),
      ]);
      assert.deepEqual(race.map(answer => answer.status).sort(), [200, 409]);
      assert.equal(race.find(answer => answer.status === 409).body.code, 'QUALITY_WIR_CONFLICT');
      const passed = race.find(answer => answer.status === 200).body;

      const cancels = await Promise.all([
        cancel(passed),
        cancel(passed),
      ]);
      assert.deepEqual(cancels.map(answer => answer.status), [409, 409]);

      // A stale version is also refused on an otherwise invalid transition.
      const staleEvent = await event(wir.id, { event: 'closed', version: stale });
      assert.equal(staleEvent.status, 409);
      assert.equal(staleEvent.body.code, 'QUALITY_WIR_CONFLICT');
    });

    await t.test('every id route is a 404 for a member of another site', async () => {
      const site = await newSite('cross site');
      const other = await newSite('cross site other');
      const stranger = await outsider('wir outsider');
      await db.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)',
        other.id, stranger.user.id, 'owner');

      const wir = await requested(site);
      const uploaded = await upload(wir.id, pdfInput);
      assert.equal(uploaded.status, 201);

      const answers = await Promise.all([
        call('GET', `/api/quality/wirs/${wir.id}`, { cookie: stranger.cookie }),
        call('POST', `/api/quality/wirs/${wir.id}/events`, {
          cookie: stranger.cookie,
          body: { event: 'inspected', outcome: 'passed', note: 'Synthetic outsider', version: wir.version },
        }),
        call('GET', `/api/quality/wirs/${wir.id}/attachments/${uploaded.body.id}`, { cookie: stranger.cookie }),
        call('DELETE', `/api/quality/wirs/${wir.id}/attachments/${uploaded.body.id}`, { cookie: stranger.cookie }),
        call('POST', `/api/quality/wirs/${wir.id}/attachment`, { cookie: stranger.cookie, body: pdfInput }),
      ]);
      for (const answer of answers) {
        assert.equal(answer.status, 404);
        assert.equal(answer.body.code, 'QUALITY_WIR_NOT_FOUND');
      }
      const unchanged = (await detail(wir.id)).body;
      assert.equal(unchanged.status, 'requested');
      assert.equal(unchanged.attachments.length, 1);
    });

    await t.test('the strict module gate applies to every read and write', async () => {
      const closed = await newSite('module off', { qualityGrant: false });
      const placeRow = await place(closed);
      const deniedCreate = await create(closed, { place_id: placeRow.id });
      assert.equal(deniedCreate.status, 403);
      assert.equal(deniedCreate.body.code, 'MODULE_FORBIDDEN');
      assert.equal((await list(closed, '', 'editor')).status, 403);

      const site = await newSite('module toggled');
      const wir = await requested(site);
      await db.run(`DELETE FROM member_module_access
        WHERE site_id = ? AND user_id = ? AND module = 'quality'`, site.id, auth.users.editor.id);
      const deniedRead = await detail(wir.id, 'editor');
      assert.equal(deniedRead.status, 403);
      assert.equal(deniedRead.body.code, 'MODULE_FORBIDDEN');
      const deniedWrite = await inspect(wir, {}, 'editor');
      assert.equal(deniedWrite.status, 403);
      assert.equal(deniedWrite.body.code, 'MODULE_FORBIDDEN');

      // The owner keeps the module through the role, not through a row.
      assert.equal((await detail(wir.id, 'owner')).status, 200);
    });

    await t.test('list filters by status and place and reads write nothing', async () => {
      const site = await newSite('listing');
      const placeRow = await place(site, 'Synthetic listed zone');
      const otherPlace = await place(site, 'Synthetic other zone');
      const wir = await create(site, { place_id: placeRow.id });
      assert.equal(wir.status, 201);
      const elsewhere = await create(site, { place_id: otherPlace.id });
      assert.equal(elsewhere.status, 201);

      const byPlace = await list(site, `&place_id=${placeRow.id}`);
      assert.equal(byPlace.status, 200);
      assert.deepEqual(byPlace.body.map(row => row.id), [wir.body.id]);

      const invalidStatus = await list(site, '&status=approved');
      assert.equal(invalidStatus.status, 400);
      const byStatus = await list(site, '&status=requested');
      assert.equal(byStatus.status, 200);
      assert.equal(byStatus.body.length, 2);
      const unknownParam = await list(site, '&severity=high');
      assert.equal(unknownParam.status, 400);

      // Reading the head, the list and the evidence writes no audit row.
      const before = (await auditRows(site)).length;
      await detail(wir.body.id);
      await list(site);
      const day = await newSite('read only');
      await requested(day);
      assert.equal((await auditRows(day)).length, 1, 'a create is the only audit row of a read-only visit');
      assert.equal((await auditRows(site)).length, before);
    });

    await t.test('events are append-only, each act is audited once and no WIR row is deleted', async () => {
      const site = await newSite('audit');
      const wir = await requested(site);
      assert.equal((await auditRows(site)).length, 1);

      assert.equal((await upload(wir.id, pdfInput)).status, 201);
      assert.equal((await auditRows(site)).length, 1, 'a file write is not a separate audited act');
      const afterUpload = (await detail(wir.id)).body;
      const inspected = await inspect(afterUpload);
      assert.equal(inspected.status, 200);
      assert.equal((await auditRows(site)).length, 2);

      const closed = await close(inspected.body);
      assert.equal(closed.status, 200);
      const rows = await auditRows(site);
      assert.equal(rows.length, 3);
      assert.deepEqual(rows.map(row => row.action), ['create', 'update', 'update']);
      assert.equal(rows[0].entity_id, wir.id);

      // The history refuses a rewrite in both engines, and the WIR rows stay.
      await assert.rejects(() => db.run(`UPDATE quality_wir_events
        SET note = 'Synthetic rewrite' WHERE wir_id = ?`, wir.id), /append-only/i);
      await assert.rejects(() => db.run('DELETE FROM quality_wir_events WHERE wir_id = ?',
        wir.id), /append-only/i);
      if (driver === 'pg') {
        // PostgreSQL may refuse the TRUNCATE first because another table
        // references it; either refusal protects the history.
        await assert.rejects(() => db.run('TRUNCATE quality_wir_events'),
          /append-only|foreign key|cannot truncate/i);
      }

      // The audit listing hides WIR snapshots from a reviewer without the strict
      // module, and the owner keeps them.
      const hidden = await newSite('audit hidden', { qualityGrant: false });
      const hiddenPlace = await place(hidden);
      const hiddenWir = await create(hidden, { place_id: hiddenPlace.id }, 'owner');
      assert.equal(hiddenWir.status, 201);
      const denied = await call('GET',
        `/api/audit?site_id=${hidden.id}&entity_type=quality_wir`, { cookie: auth.cookies.verifier });
      assert.equal(denied.status, 403);
      assert.equal(denied.body.code, 'MODULE_FORBIDDEN');
      const allowed = await call('GET',
        `/api/audit?site_id=${hidden.id}&entity_type=quality_wir`, { cookie: auth.cookies.owner });
      assert.equal(allowed.status, 200);
      assert.equal(allowed.body.length, 1);
    });
  });
