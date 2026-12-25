import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { openSqliteTestDb, openTestDb, isPg } from './helpers/db.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';
import { MemoryObjectStorage } from './helpers/object-storage.mjs';
import { createSite } from '../server/repository.mjs';
import { evidenceExport } from '../server/evidence-export.mjs';
import { createServer } from '../server/http.mjs';
import { createLoginLimiter, hashPassword, login } from '../server/auth.mjs';

const pgSkip = isPg ? false : 'PostgreSQL not available locally';
const at = '2026-01-01T00:00:00.000Z';
const pdf = {
  filename: 'synthetic-matrix.pdf', content_type: 'application/pdf',
  data_base64: Buffer.from('%PDF synthetic cross-site matrix').toString('base64'),
};

// Every case asserts the exact code the endpoint returns. Since F-22 the role
// gate answers a caller who is not a member exactly like a site that does not
// exist (`404 SITE_NOT_FOUND`), so routes that resolve the site before the
// record no longer disclose that the site exists; reads that join the caller's
// membership answer `404` so the record's existence is not disclosed. A member
// without the required role still gets `403 FORBIDDEN`.
for (const driver of ['sqlite', 'pg']) test(`cross-site matrix ${driver}`,
  { skip: driver === 'pg' ? pgSkip : false }, async t => {
    const database = await (driver === 'sqlite' ? openSqliteTestDb() : openTestDb());
    const db = database.db;
    t.after(database.close);

    const auth = await authFixture(db);
    const siteA = await createSite(db, { code: `XSA-${randomUUID()}`, name: 'Synthetic Alpha Site' });
    const siteB = await createSite(db, { code: `XSB-${randomUUID()}`, name: 'Synthetic Bravo Site' });
    const member = (site, user, role) =>
      db.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)', site.id, user.id, role);
    const grant = (site, user, module) => db.run(`INSERT INTO member_module_access
      (id, site_id, user_id, module, allowed, created_at, updated_at)
      VALUES (?, ?, ?, ?, TRUE, ?, ?)`, randomUUID(), site.id, user.id, module, at, at);

    // Owner belongs to both sites and builds the B fixtures. Editor, verifier
    // and viewer belong to A only, so their probes are foreign by construction.
    for (const role of ['owner', 'editor', 'verifier', 'viewer']) await member(siteA, auth.users[role], role);
    await member(siteB, auth.users.owner, 'owner');
    for (const role of ['editor', 'verifier', 'viewer']) {
      for (const module of ['documents', 'quality']) await grant(siteA, auth.users[role], module);
    }

    const outsider = { id: randomUUID(), email: `outsider-${randomUUID()}@example.invalid`, name: 'Synthetic outsider' };
    await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
      VALUES (?, ?, ?, ?, 'scrypt', ?)`, outsider.id, outsider.email, outsider.name,
    await hashPassword('Synthetic-test-password!'), at);
    const outsiderLogin = await login(db, { email: outsider.email, password: 'Synthetic-test-password!' },
      { limiter: createLoginLimiter() });

    const owner = auth.cookies.owner, editor = auth.cookies.editor, verifier = auth.cookies.verifier;
    const outsiderCookie = `sa_session=${outsiderLogin.token}`;
    const call = requestListener(createServer(db, { storage: new MemoryObjectStorage() }));
    const read = (cookie, path) => call(path, { cookie });
    const write = (cookie, method, path, body) => call(path, { method, cookie, body });
    const create = async (cookie, path, body) => {
      const response = await call(path, { method: 'POST', cookie, body });
      assert.equal(response.status, 201, `POST ${path}: ${response.status} ${JSON.stringify(response.body)}`);
      return response.body;
    };
    const expectError = (response, status, code, label) => {
      assert.equal(response.status, status, `${label}: ${response.status} ${JSON.stringify(response.body)}`);
      assert.equal(response.body?.code, code, label);
    };
    const rowsOf = async (sql, ...values) => Number((await db.get(sql, ...values)).total);

    const placeA = await create(owner, '/api/places', { siteId: siteA.id, kind: 'zone', name: 'Synthetic Alpha zone' });
    const placeB = await create(owner, '/api/places', { siteId: siteB.id, kind: 'zone', name: 'Synthetic Bravo zone' });
    const assetB = await create(owner, '/api/assets', {
      siteId: siteB.id, tag: 'SYN-BRAVO', name: 'Synthetic Bravo asset', category: 'pump',
    });
    const docA = await create(owner, '/api/documents', {
      site_id: siteA.id, number: 'SYN-ALPHA-1', title: 'Synthetic Alpha document', category: 'report', issuer: 'Synthetic issuer',
    });
    const docB = await create(owner, '/api/documents', {
      site_id: siteB.id, number: 'SYN-BRAVO-1', title: 'Synthetic Bravo document', category: 'report', issuer: 'Synthetic issuer',
    });
    const revB = await create(owner, `/api/documents/${docB.id}/revisions`, { label: 'A' });
    const attB = await create(owner, `/api/documents/revisions/${revB.id}/attachment`, pdf);

    const wirA = await create(editor, '/api/quality/wirs', {
      site_id: siteA.id, title: 'Synthetic Alpha WIR', description: 'Synthetic work inspection', place_id: placeA.id,
    });
    const wirB = await create(owner, '/api/quality/wirs', {
      site_id: siteB.id, title: 'Synthetic Bravo WIR', description: 'Synthetic work inspection', place_id: placeB.id,
    });
    const ncrB = await create(owner, '/api/quality/ncrs', {
      site_id: siteB.id, title: 'Synthetic Bravo NCR', description: 'Synthetic nonconformance',
      severity: 'medium', source: 'internal', responsible_company_name: 'Synthetic contractor',
    });

    const taskA = await create(owner, '/api/tasks', {
      siteId: siteA.id, title: 'Synthetic Alpha task', executor: 'Synthetic Executor', verifier: 'Synthetic Verifier',
    });
    const taskB = await create(owner, '/api/tasks', {
      siteId: siteB.id, title: 'Synthetic Bravo task', executor: 'Synthetic Executor', verifier: 'Synthetic Verifier',
    });
    const diaryA = await create(owner, '/api/diary', {
      siteId: siteA.id, operational_date: '2026-01-10', shift: 'day', plan: 'Synthetic Alpha diary',
      motivation: 'Synthetic backdated entry for the cross-site matrix',
    });
    const diaryB = await create(owner, '/api/diary', {
      siteId: siteB.id, operational_date: '2026-01-10', shift: 'day', plan: 'Synthetic Bravo diary',
      motivation: 'Synthetic backdated entry for the cross-site matrix',
    });

    const dossierB = await create(owner, `/api/sites/${siteB.id}/handover/dossiers`, {
      title: 'Synthetic Bravo dossier',
    });
    const hrevB = await create(owner, `/api/sites/${siteB.id}/handover/dossiers/${dossierB.id}/revisions`, {
      title: 'Synthetic Bravo revision', intendedUse: 'Synthetic handover use', excludedPlaceIds: [],
    });
    const hrefB = await create(owner,
      `/api/sites/${siteB.id}/handover/dossiers/${dossierB.id}/revisions/${hrevB.id}/refs`,
      { refKind: 'place', refId: placeB.id });
    const refB = hrefB.refs[0].id;

    await t.test('sites and members: own list only, foreign detail and members are 404', async () => {
      const list = await read(editor, '/api/sites');
      assert.equal(list.status, 200);
      assert.deepEqual(list.body.map(site => site.id), [siteA.id]);
      assert.ok(!JSON.stringify(list.body).includes(siteB.id));
      assert.ok(!JSON.stringify(list.body).includes(siteB.name));

      expectError(await read(editor, `/api/sites/${siteB.id}`), 404, 'SITE_NOT_FOUND', 'foreign site detail');
      expectError(await read(editor, `/api/sites/${siteB.id}/members`), 404, 'SITE_NOT_FOUND', 'foreign members list');
      expectError(await write(editor, 'PATCH', `/api/sites/${siteB.id}`, { time_zone: 'UTC' }),
        404, 'SITE_NOT_FOUND', 'foreign site write');
      assert.equal((await db.get('SELECT time_zone FROM sites WHERE id = ?', siteB.id)).time_zone, 'Europe/Rome');

      const outsiderSites = await read(outsiderCookie, '/api/sites');
      assert.equal(outsiderSites.status, 200);
      assert.deepEqual(outsiderSites.body, []);
      expectError(await read(outsiderCookie, `/api/places/${placeA.id}`), 404, 'PLACE_NOT_FOUND', 'outsider place');
    });

    await t.test('places and assets: foreign details are 404 and cross-site parents fail closed', async () => {
      expectError(await read(editor, `/api/places/${placeB.id}`), 404, 'PLACE_NOT_FOUND', 'foreign place detail');
      expectError(await read(editor, `/api/assets/${assetB.id}`), 404, 'ASSET_NOT_FOUND', 'foreign asset detail');
      assert.equal((await read(editor, `/api/places/${placeA.id}`)).status, 200);

      const placesBefore = await rowsOf('SELECT COUNT(*) AS total FROM places WHERE site_id = ?', siteA.id);
      expectError(await write(editor, 'POST', '/api/places', {
        siteId: siteA.id, kind: 'zone', name: 'Synthetic Alpha child', parentId: placeB.id,
      }), 403, 'FORBIDDEN', 'cross-site parent for an A-only user');
      // A member of both sites reaches the explicit reference check instead.
      expectError(await write(owner, 'POST', '/api/places', {
        siteId: siteA.id, kind: 'zone', name: 'Synthetic Alpha child', parentId: placeB.id,
      }), 422, 'CROSS_SITE_REFERENCE', 'cross-site parent for a dual member');
      assert.equal(await rowsOf('SELECT COUNT(*) AS total FROM places WHERE site_id = ?', siteA.id), placesBefore);

      expectError(await write(editor, 'PATCH', `/api/places/${placeB.id}`, { name: 'Synthetic changed' }),
        404, 'SITE_NOT_FOUND', 'foreign place update');
      expectError(await write(editor, 'PATCH', `/api/assets/${assetB.id}`, { name: 'Synthetic changed' }),
        404, 'SITE_NOT_FOUND', 'foreign asset update');
      assert.equal((await db.get('SELECT name FROM places WHERE id = ?', placeB.id)).name, 'Synthetic Bravo zone');
      assert.equal((await db.get('SELECT name FROM assets WHERE id = ?', assetB.id)).name, 'Synthetic Bravo asset');
    });

    await t.test('documents and revisions: foreign reads and writes are 404', async () => {
      expectError(await read(editor, `/api/documents/${docB.id}`), 404, 'DOCUMENT_NOT_FOUND', 'foreign document detail');
      expectError(await write(editor, 'POST', `/api/documents/revisions/${revB.id}/issue`, {}),
        404, 'DOCUMENT_REVISION_NOT_FOUND', 'foreign revision detail');
      expectError(await write(editor, 'POST', `/api/documents/${docB.id}/revisions`, { label: 'B' }),
        404, 'DOCUMENT_NOT_FOUND', 'foreign revision write');
      assert.equal((await read(editor, `/api/documents/${docA.id}`)).status, 200);
      assert.equal(await rowsOf('SELECT COUNT(*) AS total FROM document_revisions WHERE document_id = ?', docB.id), 1);
    });

    await t.test('WIR and NCR: foreign details 404, foreign lists 403, foreign links fail closed', async () => {
      expectError(await read(editor, `/api/quality/wirs/${wirB.id}`), 404, 'QUALITY_WIR_NOT_FOUND', 'foreign WIR detail');
      expectError(await read(editor, `/api/quality/ncrs/${ncrB.id}`), 404, 'QUALITY_NCR_NOT_FOUND', 'foreign NCR detail');
      expectError(await write(editor, 'POST', `/api/quality/wirs/${wirB.id}/events`, {
        event: 'inspected', outcome: 'passed', note: 'Synthetic note', version: wirB.version,
      }), 404, 'QUALITY_WIR_NOT_FOUND', 'foreign WIR write');
      expectError(await write(editor, 'PATCH', `/api/quality/ncrs/${ncrB.id}`, {
        title: 'Synthetic changed', version: ncrB.version,
      }), 404, 'QUALITY_NCR_NOT_FOUND', 'foreign NCR write');

      const wirAfter = await db.get('SELECT status, version FROM quality_wirs WHERE id = ?', wirB.id);
      assert.equal(wirAfter.status, 'requested');
      assert.equal(Number(wirAfter.version), wirB.version);
      const ncrAfter = await db.get('SELECT title, version FROM quality_ncrs WHERE id = ?', ncrB.id);
      assert.equal(ncrAfter.title, 'Synthetic Bravo NCR');
      assert.equal(Number(ncrAfter.version), ncrB.version);

      expectError(await read(editor, `/api/quality/wirs?site_id=${siteB.id}`), 403, 'MODULE_FORBIDDEN', 'foreign WIR list');
      expectError(await read(editor, `/api/quality/ncrs?site_id=${siteB.id}`), 403, 'MODULE_FORBIDDEN', 'foreign NCR list');
      const wirList = await read(editor, `/api/quality/wirs?site_id=${siteA.id}`);
      assert.equal(wirList.status, 200);
      assert.deepEqual(wirList.body.map(row => row.id), [wirA.id]);
      assert.ok(wirList.body.every(row => row.siteId === siteA.id));
      const ncrList = await read(editor, `/api/quality/ncrs?site_id=${siteA.id}`);
      assert.equal(ncrList.status, 200);
      assert.ok(ncrList.body.every(row => row.siteId === siteA.id));

      expectError(await write(editor, 'POST', '/api/quality/wirs', {
        site_id: siteA.id, title: 'Synthetic Alpha cross WIR', description: 'Synthetic', place_id: placeA.id,
        document_revision_id: revB.id,
      }), 404, 'QUALITY_WIR_REVISION_NOT_FOUND', 'foreign revision in WIR');
      expectError(await write(editor, 'POST', '/api/quality/ncrs', {
        site_id: siteA.id, title: 'Synthetic Alpha cross NCR', description: 'Synthetic', severity: 'medium',
        source: 'internal', responsible_company_name: 'Synthetic contractor', document_revision_id: revB.id,
      }), 404, 'QUALITY_NCR_REVISION_NOT_FOUND', 'foreign revision in NCR');
      expectError(await write(owner, 'POST', `/api/quality/wirs/${wirA.id}/events`, {
        event: 'inspected', outcome: 'failed', note: 'Synthetic failure reason', version: wirA.version,
        quality_ncr_id: ncrB.id,
      }), 409, 'QUALITY_WIR_NCR_INVALID', 'foreign NCR in WIR');

      const untouched = await db.get('SELECT status, version FROM quality_wirs WHERE id = ?', wirA.id);
      assert.equal(untouched.status, 'requested');
      assert.equal(Number(untouched.version), wirA.version);
      assert.equal(await rowsOf('SELECT COUNT(*) AS total FROM quality_wirs WHERE site_id = ?', siteA.id), 1);
      assert.equal(await rowsOf('SELECT COUNT(*) AS total FROM quality_ncrs WHERE site_id = ?', siteA.id), 0);
    });

    await t.test('tasks and diary: foreign details and writes are 404 and lists stay site-filtered', async () => {
      expectError(await read(editor, `/api/tasks/${taskB.id}`), 404, 'SITE_NOT_FOUND', 'foreign task detail');
      expectError(await write(editor, 'PATCH', `/api/tasks/${taskB.id}`, { wbsId: null }),
        404, 'SITE_NOT_FOUND', 'foreign task write');
      expectError(await read(editor, `/api/diary/${diaryB.id}/versions`), 404, 'SITE_NOT_FOUND', 'foreign diary detail');
      expectError(await write(editor, 'PATCH', `/api/diary/${diaryB.id}`, { plan: 'Synthetic changed' }),
        404, 'SITE_NOT_FOUND', 'foreign diary write');

      const taskAfter = await db.get('SELECT title, status, wbs_id FROM tasks WHERE id = ?', taskB.id);
      assert.deepEqual({ ...taskAfter }, { title: 'Synthetic Bravo task', status: 'todo', wbs_id: null });
      assert.equal((await db.get('SELECT plan FROM diary WHERE id = ?', diaryB.id)).plan, 'Synthetic Bravo diary');

      const tasks = await read(editor, `/api/tasks?site_id=${siteA.id}`);
      assert.equal(tasks.status, 200);
      assert.deepEqual(tasks.body.map(row => row.id), [taskA.id]);
      assert.ok(tasks.body.every(row => row.site_id === siteA.id));
      const diary = await read(editor, `/api/diary?site_id=${siteA.id}`);
      assert.equal(diary.status, 200);
      assert.deepEqual(diary.body.map(row => row.id), [diaryA.id]);
      assert.ok(diary.body.every(row => row.site_id === siteA.id));
      expectError(await read(editor, `/api/tasks?site_id=${siteB.id}`), 404, 'SITE_NOT_FOUND', 'foreign task list');
      expectError(await read(editor, `/api/diary?site_id=${siteB.id}`), 404, 'SITE_NOT_FOUND', 'foreign diary list');
    });

    await t.test('attachments: foreign id and foreign parent are 404', async () => {
      expectError(await read(editor, `/api/attachments/${attB.id}`), 404, 'ATTACHMENT_NOT_FOUND', 'foreign attachment');
      expectError(await write(editor, 'DELETE', `/api/attachments/${attB.id}`),
        404, 'ATTACHMENT_NOT_FOUND', 'foreign attachment delete');
      assert.equal(await rowsOf('SELECT COUNT(*) AS total FROM attachments WHERE id = ?', attB.id), 1);

      expectError(await write(editor, 'POST', '/api/attachments', {
        site_id: siteA.id, entity_type: 'document_revision', entity_id: revB.id, ...pdf,
      }), 404, 'DOCUMENT_REVISION_NOT_FOUND', 'foreign attachment parent');
      expectError(await read(editor, `/api/attachments?site_id=${siteB.id}`), 404, 'SITE_NOT_FOUND', 'foreign attachment list');
      assert.equal(await rowsOf('SELECT COUNT(*) AS total FROM attachments WHERE site_id = ?', siteA.id), 0);
    });

    await t.test('audit and export: foreign site queries are 404 and A never carries B data', async () => {
      expectError(await read(verifier, `/api/audit?site_id=${siteB.id}`), 404, 'SITE_NOT_FOUND', 'foreign audit');
      const audit = await read(verifier, `/api/audit?site_id=${siteA.id}`);
      assert.equal(audit.status, 200);
      assert.ok(audit.body.every(row => row.site_id === siteA.id));
      const auditText = JSON.stringify(audit.body);
      for (const foreign of [siteB.id, siteB.name, docB.id, wirB.id, ncrB.id]) {
        assert.ok(!auditText.includes(foreign), `audit leaked ${foreign}`);
      }

      expectError(await read(verifier, `/api/sites/${siteB.id}/evidence-export`),
        404, 'SITE_NOT_FOUND', 'foreign evidence export');
      const { csv } = await evidenceExport(db, siteA.id, auth.users.verifier);
      assert.ok(csv.includes(siteA.code));
      for (const foreign of [siteB.code, siteB.name, 'Synthetic Bravo task']) {
        assert.ok(!csv.includes(foreign), `export leaked ${foreign}`);
      }
    });

    await t.test('handover: dossier, revision and ref through another site are 404', async () => {
      expectError(await read(editor, `/api/sites/${siteA.id}/handover/dossiers/${dossierB.id}`),
        404, 'HANDOVER_DOSSIER_NOT_FOUND', 'foreign dossier');
      expectError(await read(editor,
        `/api/sites/${siteA.id}/handover/dossiers/${dossierB.id}/revisions/${hrevB.id}`),
      404, 'HANDOVER_REVISION_NOT_FOUND', 'foreign revision');
      expectError(await write(editor, 'DELETE',
        `/api/sites/${siteA.id}/handover/dossiers/${dossierB.id}/revisions/${hrevB.id}/refs/${refB}`),
      404, 'HANDOVER_REVISION_NOT_FOUND', 'foreign ref');

      // Addressed through its own site, the same records meet the membership
      // gate, which answers a non-member like a site that does not exist.
      expectError(await read(editor, `/api/sites/${siteB.id}/handover/dossiers/${dossierB.id}`),
        404, 'SITE_NOT_FOUND', 'foreign dossier on its own path');
      expectError(await read(editor, `/api/sites/${siteB.id}/handover/dossiers`),
        404, 'SITE_NOT_FOUND', 'foreign dossier list');
      expectError(await write(editor, 'PATCH', `/api/sites/${siteB.id}/handover/dossiers/${dossierB.id}`,
        { title: 'Synthetic changed' }), 404, 'SITE_NOT_FOUND', 'foreign dossier write');

      assert.equal((await db.get('SELECT title FROM handover_dossiers WHERE id = ?', dossierB.id)).title,
        'Synthetic Bravo dossier');
      assert.equal(await rowsOf('SELECT COUNT(*) AS total FROM handover_revision_refs WHERE revision_id = ?', hrevB.id), 1);
    });
  });
