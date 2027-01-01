// Per-account conformance suite for the seeded Northline demo dataset
// (card d21c3be8, slice c). On a freshly seeded database, at the current
// seed fingerprint:
//   1. every seeded account of both sites logs in with the seeded password
//      (or NORTHLINE_SEED_PASSWORD);
//   2. every account reads every populated module on the sites it belongs to,
//      and the API returns exactly the rows the fixture attributes to the
//      site — never a cross-site or empty register;
//   3. the role-permitted transitions (the editor records an NCR response,
//      the owner inspects the WIR the editor requested, the owner rejects a
//      recorded response, the owner issues a new document revision) survive
//      a same-fingerprint reapply of the seed: the PR #372 gate admits the
//      reapply and its insert-if-missing semantics leave the user state in
//      place — a rejected NCR response stays rejected (#227), a user-issued
//      document revision stays current (#226) and the full site preset keeps
//      the seeded members inside the strict modules (#227);
//   4. every failure message names the account, the module and the site it
//      concerns, never a bare count.
// The reapply refusal on a changed fingerprint is out of scope here: the
// gate tests (demo-seed-fingerprint) own that contract.
import { provisionDemoFixture, withDemoEnvironment } from './helpers/demo-seed.mjs';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Readable, Writable } from 'node:stream';
import { test } from 'node:test';
import { HSE_READ_ROLES } from '../app/hse-permissions.mjs';
import { apply, plan } from '../server/seed-northline.mjs';
import { createServer } from '../server/http.mjs';
import { MemoryObjectStorage } from './helpers/object-storage.mjs';
import { wbsDatabase } from './helpers/wbs.mjs';
// S5 keeps the hse domain logic in the codebase while denying it at the grant
// level; this suite lifts the exclusion for the process to keep covering that
// logic (see tests/helpers/exclusion.mjs).
import { liftExcludedCapabilities } from "./helpers/exclusion.mjs";
liftExcludedCapabilities();

const SITE_CODES = ['NL-IT-01', 'NL-UK-01'];

// The populated registers each seeded account must be able to read, with the
// route the API exposes for the site and the table the fixture fills for it.
const MODULES = [
  ['places', site => `/api/places?siteId=${site}`, 'places'],
  ['assets', site => `/api/assets?siteId=${site}`, 'assets'],
  ['documents', site => `/api/documents?site_id=${site}`, 'documents'],
  ['correspondence', site => `/api/correspondence?site_id=${site}`, 'correspondence'],
  ['ncrs', site => `/api/quality/ncrs?site_id=${site}`, 'quality_ncrs'],
  ['wirs', site => `/api/quality/wirs?site_id=${site}`, 'quality_wirs'],
  ['tasks', site => `/api/tasks?site_id=${site}`, 'tasks'],
  ['diary', site => `/api/diary?site_id=${site}`, 'diary'],
  ['deviations', site => `/api/deviations?site_id=${site}`, 'deviations'],
  ['hse', site => `/api/hse-events?site_id=${site}`, 'hse_events'],
];

// In-process invoke, the same pattern the other register tests use: emit a
// request on the created server instead of opening a socket.
function invoke(server, path, { method = 'GET', body, cookie, headers = {} } = {}) {
  const bytes = body === undefined ? null : Buffer.from(JSON.stringify(body));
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
        status: response.status, headers: responseHeaders, raw,
        body: responseHeaders['content-type']?.startsWith('application/json') && raw.length
          ? JSON.parse(raw.toString()) : null,
      });
    });
    server.emit('request', request, response);
  });
}

// Freshly seeded database through the compact path: migrate, provisioning
// marker, one Northline apply. No FITT demo, no rebuild script.
async function seededDb(t) {
  const db = await wbsDatabase(t, 'sqlite');
  await provisionDemoFixture(db);
  // The seeded password: NORTHLINE_SEED_PASSWORD when the environment carries
  // it, like the seed command itself; otherwise a test-only credential.
  const password = process.env.NORTHLINE_SEED_PASSWORD ?? randomBytes(24).toString('base64url');
  assert.deepEqual(await apply(db, { password }), plan().counts,
    'the first apply inserts the whole fixture on the fresh database');
  return { db, password };
}

const sessionCookie = headers => {
  const match = /(?:^|;\s*)sa_session=([^;]*)/.exec(headers['set-cookie'] ?? '');
  return match ? `sa_session=${match[1]}` : null;
};

async function login(call, email, password) {
  const result = await call('POST', '/api/auth/login', { body: { email, password } });
  return { result, cookie: sessionCookie(result.headers) };
}

test('every seeded Northline account logs in and reads every populated module on both sites',
  t => withDemoEnvironment(async () => {
    const { db, password } = await seededDb(t);
    const server = createServer(db, { storage: new MemoryObjectStorage() });
    const call = (method, path, options = {}) => invoke(server, path, { method, ...options });

    const sites = await db.all(`SELECT * FROM sites WHERE code IN (${SITE_CODES.map(() => '?').join(', ')}) ORDER BY code`,
      ...SITE_CODES);
    assert.deepEqual(sites.map(site => site.code), SITE_CODES, 'the seed installed both Northline sites');
    const siteById = new Map(sites.map(site => [site.id, site]));

    const memberships = await db.all(`SELECT m.site_id, m.role, u.email FROM site_members m
      JOIN users u ON u.id = m.user_id ORDER BY u.email, m.site_id`);
    const accounts = new Map();
    for (const row of memberships) {
      if (!accounts.has(row.email)) accounts.set(row.email, []);
      accounts.get(row.email).push({ siteId: row.site_id, role: row.role });
    }
    assert.equal(accounts.size, 11, 'the fixture seeds eleven distinct accounts for the two sites');

    const sessions = new Map();
    for (const email of accounts.keys()) {
      const { result, cookie } = await login(call, email, password);
      assert.equal(result.status, 200,
        `${email} login: expected 200 with the seeded password, got ${result.status} ${result.body?.code ?? ''}`);
      assert.ok(cookie, `${email} login: the session cookie was not set`);
      sessions.set(email, cookie);
      const me = await call('GET', '/api/auth/me', { cookie });
      assert.equal(me.status, 200, `${email} session: /api/auth/me expected 200, got ${me.status}`);
      assert.equal(me.body.user?.email, email,
        `${email} session: /api/auth/me reports ${me.body.user?.email ?? 'no user'}`);
      for (const membership of accounts.get(email)) {
        const site = siteById.get(membership.siteId);
        const modules = me.body.modules?.[membership.siteId];
        for (const module of ['documents', 'quality']) {
          // The strict modules the fixtures populate: the seeded full preset
          // must keep every member, including the editors, inside them.
          assert.equal(modules?.[module], true,
            `${email} (${membership.role} on ${site.code}): the full site preset must keep the strict module ${module} open`);
        }
      }
    }

    for (const email of accounts.keys()) {
      const cookie = sessions.get(email);
      for (const membership of accounts.get(email)) {
        const site = siteById.get(membership.siteId);
        for (const [module, route, table] of MODULES) {
          const who = `${email} (${membership.role}) reading ${module} on ${site.code}`;
          const result = await call('GET', route(site.id), { cookie });
          if (module === 'hse' && !HSE_READ_ROLES.includes(membership.role)) {
            assert.equal(result.status, 403, `${who}: expected 403 for the ${membership.role} role, got ${result.status}`);
            continue;
          }
          assert.equal(result.status, 200, `${who}: expected 200, got ${result.status} ${result.body?.code ?? ''}`);
          assert.ok(Array.isArray(result.body), `${who}: expected an array of rows, got ${typeof result.body}`);
          // Compare identities, never counts alone: the two sites share fixture
          // arrays and several registers have equal sizes, so a cross-site leak
          // would satisfy a length-only assertion.
          const expectedIds = (await db.all(`SELECT id FROM ${table} WHERE site_id = ? ORDER BY id`, site.id)).map(row => row.id);
          assert.ok(expectedIds.length > 0, `${who}: the fixture attributes no ${table} rows to ${site.code}`);
          const returnedIds = result.body.map(row => row?.id).sort();
          assert.deepEqual(returnedIds, expectedIds,
            `${who}: the API returned ids ${JSON.stringify(returnedIds.slice(0, 4))} but the fixture attributes ${expectedIds.length} ${table} rows to ${site.code}`);
        }
      }
    }

    // The gate still rejects the wrong credential, naming the account in the
    // test's own message rather than a bare status.
    const bad = await call('POST', '/api/auth/login',
      { body: { email: 'viewer@northline.invalid', password: `${password}-wrong` } });
    assert.equal(bad.status, 401,
      `viewer@northline.invalid with a wrong password: expected 401, got ${bad.status} ${bad.body?.code ?? ''}`);
    assert.equal(bad.body.code, 'INVALID_CREDENTIALS',
      `viewer@northline.invalid with a wrong password: expected INVALID_CREDENTIALS, got ${bad.body?.code ?? 'no code'}`);
  }));

test('role-permitted transitions on both Northline sites survive a same-fingerprint seed reapply',
  t => withDemoEnvironment(async () => {
    const { db, password } = await seededDb(t);
    const server = createServer(db, { storage: new MemoryObjectStorage() });
    const call = (method, path, options = {}) => invoke(server, path, { method, ...options });

    const sites = await db.all(`SELECT * FROM sites WHERE code IN (${SITE_CODES.map(() => '?').join(', ')}) ORDER BY code`,
      ...SITE_CODES);
    assert.deepEqual(sites.map(site => site.code), SITE_CODES, 'the seed installed both Northline sites');

    const states = [];
    for (const site of sites) {
      const country = site.jurisdiction.toLowerCase();
      const ownerEmail = `owner.${country}@northline.invalid`;
      const editorEmail = `editor.${country}@northline.invalid`;
      const owner = await login(call, ownerEmail, password);
      const editor = await login(call, editorEmail, password);
      assert.ok(owner.cookie && editor.cookie,
        `${site.code}: ${ownerEmail} and ${editorEmail} must log in for the transitions`);
      const ownerId = (await db.get('SELECT id FROM users WHERE email = ?', ownerEmail)).id;
      const editorId = (await db.get('SELECT id FROM users WHERE email = ?', editorEmail)).id;

      // WIR: the fixture leaves WIR-0005 requested by the editor; the
      // requester cannot inspect their own request, the owner can.
      const wirs = (await call('GET', `/api/quality/wirs?site_id=${site.id}`, { cookie: owner.cookie })).body;
      const wir = wirs.find(row => row.displayNumber === 'WIR-0005');
      assert.ok(wir?.status === 'requested',
        `${site.code}: WIR-0005 must be the fixture's open request (status ${wir?.status ?? 'missing'})`);
      assert.equal(wir.requestedById, editorId,
        `${site.code}: WIR-0005 must be requested by ${editorEmail}`);

      const selfInspect = await call('POST', `/api/quality/wirs/${wir.id}/events`, {
        cookie: editor.cookie,
        body: { event: 'inspected', outcome: 'passed', note: 'Self-inspection attempt.', version: wir.version },
      });
      assert.equal(selfInspect.status, 409,
        `${editorEmail} inspecting their own WIR-0005 on ${site.code}: expected 409, got ${selfInspect.status} ${selfInspect.body?.code ?? ''}`);
      assert.equal(selfInspect.body.code, 'QUALITY_WIR_SELF_INSPECT',
        `${editorEmail} inspecting their own WIR-0005 on ${site.code}: expected QUALITY_WIR_SELF_INSPECT, got ${selfInspect.body?.code ?? 'no code'}`);

      const inspected = await call('POST', `/api/quality/wirs/${wir.id}/events`, {
        cookie: owner.cookie,
        body: { event: 'inspected', outcome: 'passed', note: 'Conformance inspection of the seeded open request.', version: wir.version },
      });
      assert.equal(inspected.status, 200,
        `${ownerEmail} inspecting WIR-0005 on ${site.code}: expected 200, got ${inspected.status} ${inspected.body?.code ?? ''}`);
      assert.equal(inspected.body.status, 'passed',
        `${ownerEmail} inspecting WIR-0005 on ${site.code}: expected the passed outcome, got ${inspected.body.status}`);
      assert.notEqual(inspected.body.inspectorId, inspected.body.requestedById,
        `${site.code}: the WIR inspector must not be the requester`);
      assert.equal(inspected.body.inspectorId, ownerId,
        `${site.code}: WIR-0005 must record ${ownerEmail} as inspector`);

      // NCR: the editor records a response on the fixture's issued NCR-0002.
      const ncrs = (await call('GET', `/api/quality/ncrs?site_id=${site.id}`, { cookie: editor.cookie })).body;
      const issued = ncrs.find(row => row.displayNumber === 'NCR-0002');
      assert.ok(issued?.status === 'issued',
        `${site.code}: NCR-0002 must be the fixture's issued head (status ${issued?.status ?? 'missing'})`);
      const answered = await call('POST', `/api/quality/ncrs/${issued.id}/events`, {
        cookie: editor.cookie,
        body: { event: 'response_recorded', version: issued.version, disposition: 'repair',
          note: 'Conformance response recorded by the seeded editor.' },
      });
      assert.equal(answered.status, 200,
        `${editorEmail} recording the response on NCR-0002 of ${site.code}: expected 200, got ${answered.status} ${answered.body?.code ?? ''}`);
      assert.equal(answered.body.status, 'response_recorded',
        `${editorEmail} recording the response on NCR-0002 of ${site.code}: expected response_recorded, got ${answered.body.status}`);
      assert.ok(answered.body.currentResponseId,
        `${editorEmail} recording the response on NCR-0002 of ${site.code}: the response pointer is not set`);
      assert.equal(answered.body.responses.at(-1).responseById, editorId,
        `${editorEmail} recording the response on NCR-0002 of ${site.code}: the response must be attributed to the editor`);

      // NCR: the owner rejects the current response of the fixture's
      // NCR-0003 — the state a same-fingerprint reapply must leave in place.
      const pending = ncrs.find(row => row.displayNumber === 'NCR-0003');
      assert.ok(pending?.status === 'response_recorded' && pending.currentResponseId,
        `${site.code}: NCR-0003 must carry the fixture's recorded response (status ${pending?.status ?? 'missing'})`);
      const rejected = await call('POST', `/api/quality/ncrs/${pending.id}/events`, {
        cookie: owner.cookie,
        body: { event: 'response_rejected', version: pending.version,
          note: 'Conformance rejection: the response lacks the survey comparison.' },
      });
      assert.equal(rejected.status, 200,
        `${ownerEmail} rejecting the response on NCR-0003 of ${site.code}: expected 200, got ${rejected.status} ${rejected.body?.code ?? ''}`);
      assert.equal(rejected.body.status, 'issued',
        `${ownerEmail} rejecting the response on NCR-0003 of ${site.code}: the head must return to issued, got ${rejected.body.status}`);
      assert.equal(rejected.body.currentResponseId, null,
        `${ownerEmail} rejecting the response on NCR-0003 of ${site.code}: the rejected response must not stay current`);

      // Documents: the owner issues a new revision on NL-DRW-01 — the current
      // pointer a same-fingerprint reapply must not walk back to the fixture.
      const documents = (await call('GET', `/api/documents?site_id=${site.id}`, { cookie: owner.cookie })).body;
      const doc = documents.find(row => row.number === 'NL-DRW-01');
      assert.ok(doc?.status === 'active' && doc.currentRevisionId,
        `${site.code}: NL-DRW-01 must be active with a fixture current revision (status ${doc?.status ?? 'missing'})`);
      const fixtureRevision = doc.currentRevisionId;
      const revision = await call('POST', `/api/documents/${doc.id}/revisions`, {
        cookie: owner.cookie, body: { label: 'P.03', note: 'Conformance revision issued on top of the seeded register.' },
      });
      assert.equal(revision.status, 201,
        `${ownerEmail} adding P.03 to NL-DRW-01 on ${site.code}: expected 201, got ${revision.status} ${revision.body?.code ?? ''}`);
      const file = await call('POST', `/api/documents/revisions/${revision.body.id}/attachment`, {
        cookie: owner.cookie,
        body: {
          filename: `synthetic-conformance-${site.code}-NL-DRW-01-P.03.txt`, content_type: 'text/plain',
          data_base64: Buffer.from(`Conformance file for ${site.code} NL-DRW-01 P.03\n`).toString('base64'),
        },
      });
      assert.equal(file.status, 201,
        `${ownerEmail} attaching the file to P.03 on NL-DRW-01 (${site.code}): expected 201, got ${file.status} ${file.body?.code ?? ''}`);
      const issue = await call('POST', `/api/documents/revisions/${revision.body.id}/issue`, { cookie: owner.cookie, body: {} });
      assert.equal(issue.status, 200,
        `${ownerEmail} issuing P.03 on NL-DRW-01 (${site.code}): expected 200, got ${issue.status} ${issue.body?.code ?? ''}`);
      const document = (await call('GET', `/api/documents/${doc.id}`, { cookie: owner.cookie })).body;
      assert.equal(document.currentRevisionId, revision.body.id,
        `${site.code}: NL-DRW-01 must now point at the user-issued P.03, got ${document.currentRevisionId}`);

      states.push({
        site, ownerEmail, editorEmail, editorId,
        wir: { id: wir.id, displayNumber: wir.displayNumber, status: inspected.body.status,
          inspectorId: inspected.body.inspectorId, requestedById: inspected.body.requestedById, version: inspected.body.version },
        answered: { id: issued.id, displayNumber: issued.displayNumber, status: answered.body.status,
          currentResponseId: answered.body.currentResponseId, version: answered.body.version },
        rejected: { id: pending.id, displayNumber: pending.displayNumber, status: rejected.body.status,
          currentResponseId: null, acceptedResponseId: rejected.body.acceptedResponseId, version: rejected.body.version },
        document: { id: doc.id, number: doc.number, userRevision: revision.body.id, fixtureRevision },
      });
    }

    // The same-fingerprint reapply the PR #372 gate admits: a different
    // password proves the reapply must not rehash the seeded credentials, and
    // it must insert nothing into the already seeded database.
    assert.ok(Object.values(await apply(db, { password: randomBytes(24).toString('base64url') }))
      .every(count => count === 0),
      'the same-fingerprint reapply inserts nothing into the seeded database');

    // After the reapply every seeded account still logs in with the seeded
    // password: the credentials are user state too.
    const members = await db.all(`SELECT DISTINCT u.email FROM site_members m JOIN users u ON u.id = m.user_id ORDER BY u.email`);
    const cookies = new Map();
    for (const row of members) {
      const { result, cookie } = await login(call, row.email, password);
      assert.equal(result.status, 200,
        `${row.email} after the reapply: expected 200 with the seeded password, got ${result.status} ${result.body?.code ?? ''}`);
      assert.ok(cookie, `${row.email} after the reapply: the session cookie was not set`);
      cookies.set(row.email, cookie);
    }

    for (const state of states) {
      const { site } = state;
      const who = `${state.ownerEmail} on ${site.code}`;
      const cookie = cookies.get(state.ownerEmail);

      const wir = (await call('GET', `/api/quality/wirs/${state.wir.id}`, { cookie })).body;
      assert.equal(wir.status, state.wir.status,
        `${who}: ${state.wir.displayNumber} must keep the inspected state ${state.wir.status} after the reapply, got ${wir.status}`);
      assert.equal(wir.version, state.wir.version,
        `${who}: ${state.wir.displayNumber} must keep the post-inspection version after the reapply, got ${wir.version}`);
      assert.equal(wir.inspectorId, state.wir.inspectorId,
        `${who}: ${state.wir.displayNumber} must keep its inspector after the reapply`);
      assert.notEqual(wir.inspectorId, wir.requestedById,
        `${who}: the ${state.wir.displayNumber} inspector must stay different from the requester`);

      const answered = (await call('GET', `/api/quality/ncrs/${state.answered.id}`, { cookie })).body;
      assert.equal(answered.status, state.answered.status,
        `${who}: ${state.answered.displayNumber} must keep the user-recorded state after the reapply, got ${answered.status}`);
      assert.equal(answered.version, state.answered.version,
        `${who}: ${state.answered.displayNumber} must keep the post-response version after the reapply, got ${answered.version}`);
      assert.equal(answered.currentResponseId, state.answered.currentResponseId,
        `${who}: ${state.answered.displayNumber} must keep the user response as current after the reapply`);
      assert.equal(answered.responses.length, 1,
        `${who}: ${state.answered.displayNumber} must keep exactly the user-recorded response after the reapply, got ${answered.responses.length}`);
      assert.equal(answered.responses[0]?.responseById, state.editorId,
        `${who}: ${state.answered.displayNumber} must keep the editor's response after the reapply`);

      const rejected = (await call('GET', `/api/quality/ncrs/${state.rejected.id}`, { cookie })).body;
      assert.equal(rejected.status, state.rejected.status,
        `${who}: ${state.rejected.displayNumber} must stay issued after the reapply, got ${rejected.status}`);
      assert.equal(rejected.version, state.rejected.version,
        `${who}: ${state.rejected.displayNumber} must keep the post-rejection version after the reapply, got ${rejected.version}`);
      assert.equal(rejected.currentResponseId, null,
        `${who}: the rejected response of ${state.rejected.displayNumber} must not be restored as current by the reapply`);
      assert.equal(rejected.acceptedResponseId, state.rejected.acceptedResponseId,
        `${who}: ${state.rejected.displayNumber} must keep its accepted pointer after the reapply`);
      assert.equal(rejected.responses.length, 1,
        `${who}: the rejected response of ${state.rejected.displayNumber} must stay in history after the reapply, got ${rejected.responses.length}`);
      assert.ok(rejected.events.some(event => event.event === 'response_rejected'),
        `${who}: ${state.rejected.displayNumber} must keep the rejection event after the reapply`);

      const doc = (await call('GET', `/api/documents/${state.document.id}`, { cookie })).body;
      assert.equal(doc.currentRevisionId, state.document.userRevision,
        `${who}: ${state.document.number} must keep the user-issued revision current after the reapply`
        + ` (the fixture revision came back: ${doc.currentRevisionId === state.document.fixtureRevision})`);
      const fixture = doc.revisions.find(revision => revision.id === state.document.fixtureRevision);
      assert.equal(fixture?.state, 'superseded',
        `${who}: the fixture revision of ${state.document.number} must stay superseded after the reapply, got ${fixture?.state ?? 'missing'}`);
      const user = doc.revisions.find(revision => revision.id === state.document.userRevision);
      assert.equal(user?.state, 'issued',
        `${who}: the user revision of ${state.document.number} must stay issued after the reapply, got ${user?.state ?? 'missing'}`);
      assert.ok(user?.file, `${who}: the user revision of ${state.document.number} must keep its file after the reapply`);
    }
  }));
