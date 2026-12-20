import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { createServer } from '../server/http.mjs';
import { createSite } from '../server/repository.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';
import { MemoryObjectStorage } from './helpers/object-storage.mjs';
import { wbsDatabase } from './helpers/wbs.mjs';

const AT = '2026-12-07T12:00:00.000Z';
const PDF = Buffer.from('%PDF-1.7\nSynthetic quality E2E evidence\n%%EOF\n');
const PDF_INPUT = {
  filename: 'synthetic-quality-evidence.pdf',
  content_type: 'application/pdf',
  data_base64: PDF.toString('base64'),
};

// The shared helper defaults to PGlite even under DB_DRIVER=pg unless the
// explicit real-PG opt-in is set. Scope that opt-in to this suite so its races
// really exercise PostgreSQL in CI without changing other suites' fixture choice.
async function scenarioDatabase(t, driver) {
  const realPg = driver === 'pg' && process.env.DB_DRIVER === 'pg' && process.env.DATABASE_URL_TEST;
  if (!realPg) return wbsDatabase(t, driver);
  const previous = process.env.WBS_REAL_PG;
  process.env.WBS_REAL_PG = '1';
  try {
    return await wbsDatabase(t, driver);
  } finally {
    if (previous === undefined) delete process.env.WBS_REAL_PG;
    else process.env.WBS_REAL_PG = previous;
  }
}

for (const driver of ['sqlite', 'pg']) {
  test(`S4 quality concurrency and idempotency (${driver})`, { timeout: 60000 }, async t => {
    t.mock.timers.enable({ apis: ['Date'], now: new Date(AT) });
    const db = await scenarioDatabase(t, driver);
    const auth = await authFixture(db);
    const request = requestListener(createServer(db, { storage: new MemoryObjectStorage() }));
    const call = (path, { method = 'GET', body, role = 'owner', key } = {}) => request(path, {
      method, body, cookie: auth.cookies[role],
      headers: key === undefined ? {} : { 'idempotency-key': key },
    });
    const site = await createSite(db, { code: randomUUID(), name: 'Synthetic S4 quality race site' });
    for (const role of ['owner', 'editor', 'verifier', 'viewer']) {
      await db.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)',
        site.id, auth.users[role].id, role);
    }
    for (const role of ['editor', 'verifier', 'viewer']) {
      await db.run(`INSERT INTO member_module_access
        (id, site_id, user_id, module, allowed, created_at, updated_at)
        VALUES (?, ?, ?, 'quality', TRUE, ?, ?)`,
      randomUUID(), site.id, auth.users[role].id, AT, AT);
    }
    const placeAnswer = await call('/api/places', {
      method: 'POST', body: { siteId: site.id, kind: 'zone', name: 'Synthetic S4 inspection zone' },
    });
    assert.equal(placeAnswer.status, 201);
    const placeId = placeAnswer.body.id;
    const createWir = (key, role = 'editor') => call('/api/quality/wirs', {
      method: 'POST', role, key,
      body: {
        site_id: site.id, place_id: placeId, title: 'Synthetic S4 WIR',
        description: 'Synthetic deterministic WIR race',
      },
    });
    const createNcr = (key, role = 'editor') => call('/api/quality/ncrs', {
      method: 'POST', role, key,
      body: {
        site_id: site.id, title: 'Synthetic S4 NCR', description: 'Synthetic deterministic NCR race',
        severity: 'medium', source: 'internal', responsible_company_name: 'Synthetic contractor',
      },
    });
    const wirEvent = (wir, body, role = 'owner', key) => call(`/api/quality/wirs/${wir.id}/events`, {
      method: 'POST', role, key, body: { version: wir.version, ...body },
    });
    const ncrEvent = (ncr, body, role = 'editor', key) => call(`/api/quality/ncrs/${ncr.id}/events`, {
      method: 'POST', role, key, body: { version: ncr.version, ...body },
    });
    const detail = async (kind, id) => {
      const answer = await call(`/api/quality/${kind}/${id}`, { role: 'viewer' });
      assert.equal(answer.status, 200);
      return answer.body;
    };
    const audit = (entityType, entityId) => db.all(`SELECT * FROM audit_events
      WHERE entity_type = ? AND entity_id = ? ORDER BY at, id`, entityType, entityId);

    await t.test('two inspections of one WIR version commit one event, one version and one audit update', async () => {
      const created = await createWir();
      assert.equal(created.status, 201);
      const inspection = {
        event: 'inspected', outcome: 'passed', note: 'Synthetic concurrent inspection',
      };
      const answers = await Promise.all([
        wirEvent(created.body, inspection),
        wirEvent(created.body, inspection),
      ]);
      assert.deepEqual(answers.map(answer => answer.status).sort(), [200, 409]);
      const refused = answers.find(answer => answer.status === 409);
      assert.equal(refused.body.code, 'QUALITY_WIR_CONFLICT');

      const saved = await detail('wirs', created.body.id);
      assert.equal(saved.status, 'passed');
      assert.equal(saved.version, 2);
      assert.deepEqual(saved.events.sort((a, b) => a.version - b.version).map(event => event.event), ['requested', 'inspected']);
      assert.deepEqual((await audit('quality_wir', saved.id)).map(row => row.action).sort(), ['create', 'update']);

      // A transport retry of a transition is safe through optimistic versioning:
      // it gets a conflict, not a second effect. These endpoints do not currently
      // promise replay of the original response through Idempotency-Key.
      const retry = await wirEvent(created.body, inspection, 'owner', randomUUID());
      assert.equal(retry.status, 409);
      assert.equal(retry.body.code, 'QUALITY_WIR_CONFLICT');
      assert.equal((await detail('wirs', saved.id)).events.length, 2);
      assert.equal((await audit('quality_wir', saved.id)).length, 2);
    });

    await t.test('two responses and two transitions on one NCR version each have one winner', async () => {
      const created = await createNcr();
      assert.equal(created.status, 201);
      const issued = await ncrEvent(created.body, { event: 'issued' });
      assert.equal(issued.status, 200);
      const responses = await Promise.all([
        ncrEvent(issued.body, { event: 'response_recorded', disposition: 'rework', note: 'Synthetic response A' }),
        ncrEvent(issued.body, { event: 'response_recorded', disposition: 'repair', note: 'Synthetic response B' }),
      ]);
      assert.deepEqual(responses.map(answer => answer.status).sort(), [200, 409]);
      assert.equal(responses.find(answer => answer.status === 409).body.code, 'QUALITY_NCR_CONFLICT');
      const saved = await detail('ncrs', created.body.id);
      assert.equal(saved.status, 'response_recorded');
      assert.equal(saved.version, 3);
      assert.equal(saved.responses.length, 1);
      assert.equal(saved.responses[0].seq, 1);
      assert.equal(saved.currentResponseId, saved.responses[0].id);
      assert.deepEqual(saved.events.sort((a, b) => a.version - b.version).map(event => event.event), ['issued', 'response_recorded']);
      assert.equal((await db.all('SELECT * FROM quality_ncr_responses WHERE ncr_id = ?', saved.id)).length, 1);
      const responseAudit = await db.all(`SELECT * FROM audit_events
        WHERE site_id = ? AND entity_type IN ('quality_ncr', 'quality_ncr_response') ORDER BY at, id`, site.id);
      assert.deepEqual(responseAudit.map(row => `${row.entity_type}:${row.action}`).sort(), [
        'quality_ncr:create', 'quality_ncr:update', 'quality_ncr_response:create',
      ]);

      const second = await createNcr();
      assert.equal(second.status, 201);
      const transitions = await Promise.all([
        ncrEvent(second.body, { event: 'issued' }),
        ncrEvent(second.body, { event: 'issued' }),
      ]);
      assert.deepEqual(transitions.map(answer => answer.status).sort(), [200, 409]);
      assert.equal(transitions.find(answer => answer.status === 409).body.code, 'QUALITY_NCR_CONFLICT');
      const after = await detail('ncrs', second.body.id);
      assert.equal(after.status, 'issued');
      assert.equal(after.version, 2);
      assert.deepEqual(after.events.map(event => event.event), ['issued']);
      assert.deepEqual((await audit('quality_ncr', second.body.id)).map(row => row.action).sort(), ['create', 'update']);
    });

    await t.test('concurrent creates allocate unique atomic WIR and NCR numbers in one site', async () => {
      const numberingSite = await createSite(db, { code: randomUUID(), name: 'Synthetic S4 numbering site' });
      for (const role of ['owner', 'editor']) {
        await db.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)',
          numberingSite.id, auth.users[role].id, role);
      }
      await db.run(`INSERT INTO member_module_access
        (id, site_id, user_id, module, allowed, created_at, updated_at)
        VALUES (?, ?, ?, 'quality', TRUE, ?, ?)`,
      randomUUID(), numberingSite.id, auth.users.editor.id, AT, AT);
      const placed = await call('/api/places', {
        method: 'POST', body: { siteId: numberingSite.id, kind: 'zone', name: 'Synthetic numbering zone' },
      });
      assert.equal(placed.status, 201);
      const wir = title => call('/api/quality/wirs', {
        method: 'POST', role: 'editor', body: {
          site_id: numberingSite.id, place_id: placed.body.id, title,
          description: 'Synthetic atomic WIR numbering',
        },
      });
      const ncr = title => call('/api/quality/ncrs', {
        method: 'POST', role: 'editor', body: {
          site_id: numberingSite.id, title, description: 'Synthetic atomic NCR numbering',
          severity: 'low', responsible_company_name: 'Synthetic contractor',
        },
      });
      const [wirs, ncrs] = await Promise.all([
        Promise.all([wir('Synthetic WIR A'), wir('Synthetic WIR B')]),
        Promise.all([ncr('Synthetic NCR A'), ncr('Synthetic NCR B')]),
      ]);
      for (const answers of [wirs, ncrs]) {
        assert.deepEqual(answers.map(answer => answer.status), [201, 201]);
        assert.deepEqual(answers.map(answer => answer.body.number).sort(), [1, 2]);
        assert.equal(new Set(answers.map(answer => answer.body.displayNumber)).size, 2);
      }
      assert.deepEqual(wirs.map(answer => answer.body.displayNumber).sort(), ['WIR-0001', 'WIR-0002']);
      assert.deepEqual(ncrs.map(answer => answer.body.displayNumber).sort(), ['NCR-0001', 'NCR-0002']);
      assert.equal(Number((await db.get('SELECT last_number FROM quality_wir_counters WHERE site_id = ?', numberingSite.id)).last_number), 2);
      assert.equal(Number((await db.get('SELECT last_number FROM quality_ncr_counters WHERE site_id = ?', numberingSite.id)).last_number), 2);
      assert.equal((await db.all('SELECT display_number FROM quality_wirs WHERE site_id = ?', numberingSite.id)).length, 2);
      assert.equal((await db.all('SELECT display_number FROM quality_ncrs WHERE site_id = ?', numberingSite.id)).length, 2);
    });

    await t.test('two declarations on one item leave one open declaration and refuse the other', async () => {
      const progressSite = await createSite(db, { code: randomUUID(), name: 'Synthetic S4 declaration race site' });
      await db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'owner')",
        progressSite.id, auth.users.owner.id);
      const wbsId = randomUUID(), itemId = randomUUID();
      await db.run(`INSERT INTO project_structure (id, site_id, wbs_code, level, created_at)
        VALUES (?, ?, 'S4', 0, ?)`, wbsId, progressSite.id, AT);
      await db.run(`INSERT INTO site_progress_items (id, site_id, wbs_id, description, source_row, created_at)
        VALUES (?, ?, ?, 'Synthetic S4 progress item', 1, ?)`, itemId, progressSite.id, wbsId, AT);
      const declare = percent => call(`/api/site-progress/${itemId}/declarations`, {
        method: 'POST', body: { percent, note: `Synthetic ${percent} percent declaration` },
      });
      const answers = await Promise.all([declare(40), declare(70)]);
      assert.deepEqual(answers.map(answer => answer.status).sort(), [201, 409]);
      assert.equal(answers.find(answer => answer.status === 409).body.code, 'PROGRESS_DECLARATION_CONFLICT');
      const winner = answers.find(answer => answer.status === 201).body;
      const listed = await call(`/api/site-progress/${itemId}/declarations`);
      assert.equal(listed.status, 200);
      assert.equal(listed.body.length, 1);
      assert.equal(listed.body[0].id, winner.id);
      assert.equal(listed.body[0].state, 'declared');
      assert.equal(listed.body[0].version, 1);
      assert.equal((await db.all('SELECT * FROM progress_declaration_events WHERE declaration_id = ?', winner.id)).length, 1);
      assert.deepEqual((await audit('progress_declaration', winner.id)).map(row => row.action), ['create']);
    });

    await t.test('a supported idempotent create replay has no second effect and writes its history once', async () => {
      // Quality create/transition routes currently ignore Idempotency-Key. Use
      // the real task create replay surface to pin the supported replay contract;
      // WIR transition retry above pins the quality no-double-effect behavior.
      const key = randomUUID();
      const body = {
        siteId: site.id, title: 'Synthetic S4 idempotent create',
        executor: 'Synthetic executor', verifier: 'Synthetic verifier', due_date: '2026-12-20',
      };
      const create = () => call('/api/tasks', { method: 'POST', role: 'owner', body, key });
      const [first, concurrentReplay] = await Promise.all([create(), create()]);
      assert.equal(first.status, 201);
      assert.equal(concurrentReplay.status, 201);
      assert.deepEqual(concurrentReplay.body, first.body);
      const sequentialReplay = await create();
      assert.equal(sequentialReplay.status, 201);
      assert.deepEqual(sequentialReplay.body, first.body);
      const tasks = await db.all('SELECT * FROM tasks WHERE site_id = ? AND title = ?', site.id, body.title);
      assert.equal(tasks.length, 1);
      assert.equal(tasks[0].id, first.body.id);
      assert.deepEqual((await db.all('SELECT action FROM task_events WHERE task_id = ?', first.body.id)).map(row => row.action), ['create']);
      assert.equal((await db.all('SELECT * FROM idempotency_keys WHERE key = ?', key)).length, 1);
    });
  });

  test(`S3 quality authorization on the exposed role model (${driver})`, { timeout: 60000 }, async t => {
    t.mock.timers.enable({ apis: ['Date'], now: new Date(AT) });
    const db = await scenarioDatabase(t, driver);
    const auth = await authFixture(db);
    const request = requestListener(createServer(db, { storage: new MemoryObjectStorage() }));
    const call = (path, { method = 'GET', body, role = 'owner' } = {}) => request(path, {
      method, body, cookie: auth.cookies[role],
    });
    const newSite = async (label, { quality = true, members = ['owner', 'editor', 'verifier', 'viewer'] } = {}) => {
      const site = await createSite(db, { code: randomUUID(), name: `Synthetic S3 ${label}` });
      for (const role of members) {
        await db.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)',
          site.id, auth.users[role].id, role);
        if (quality && role !== 'owner') {
          await db.run(`INSERT INTO member_module_access
            (id, site_id, user_id, module, allowed, created_at, updated_at)
            VALUES (?, ?, ?, 'quality', TRUE, ?, ?)`,
          randomUUID(), site.id, auth.users[role].id, AT, AT);
        }
      }
      return site;
    };
    const place = async site => {
      const answer = await call('/api/places', {
        method: 'POST', body: { siteId: site.id, kind: 'zone', name: `Synthetic S3 ${site.name}` },
      });
      assert.equal(answer.status, 201);
      return answer.body;
    };
    const createWir = (site, placeId, role = 'editor') => call('/api/quality/wirs', {
      method: 'POST', role, body: {
        site_id: site.id, place_id: placeId, title: 'Synthetic S3 WIR', description: 'Synthetic S3 WIR request',
      },
    });
    const createNcr = (site, role = 'editor') => call('/api/quality/ncrs', {
      method: 'POST', role, body: {
        site_id: site.id, title: 'Synthetic S3 NCR', description: 'Synthetic S3 nonconformance',
        severity: 'medium', responsible_company_name: 'Synthetic contractor',
      },
    });
    const wirEvent = (wir, body, role) => call(`/api/quality/wirs/${wir.id}/events`, {
      method: 'POST', role, body: { version: wir.version, ...body },
    });
    const ncrEvent = (ncr, body, role) => call(`/api/quality/ncrs/${ncr.id}/events`, {
      method: 'POST', role, body: { version: ncr.version, ...body },
    });
    const inspection = { event: 'inspected', outcome: 'passed', note: 'Synthetic S3 independent inspection' };
    const response = { event: 'response_recorded', disposition: 'rework', note: 'Synthetic S3 contractor response' };
    const assertError = (answer, status, code) => {
      assert.equal(answer.status, status);
      assert.equal(answer.body.code, code);
    };

    await t.test('the quality module gate refuses reads and writes everywhere in the scenario', async () => {
      const site = await newSite('module off', { quality: false });
      const placeId = (await place(site)).id;
      const wir = await createWir(site, placeId, 'owner');
      const ncr = await createNcr(site, 'owner');
      assert.equal(wir.status, 201);
      assert.equal(ncr.status, 201);
      for (const kind of ['wirs', 'ncrs']) {
        assertError(await call(`/api/quality/${kind}?site_id=${site.id}`, { role: 'editor' }), 403, 'MODULE_FORBIDDEN');
      }
      assertError(await call(`/api/quality/wirs/${wir.body.id}`, { role: 'editor' }), 403, 'MODULE_FORBIDDEN');
      assertError(await call(`/api/quality/ncrs/${ncr.body.id}`, { role: 'editor' }), 403, 'MODULE_FORBIDDEN');
      assertError(await createWir(site, placeId, 'editor'), 403, 'MODULE_FORBIDDEN');
      assertError(await createNcr(site), 403, 'MODULE_FORBIDDEN');
      assertError(await wirEvent(wir.body, inspection, 'editor'), 403, 'MODULE_FORBIDDEN');
      assertError(await ncrEvent(ncr.body, { event: 'issued' }, 'editor'), 403, 'MODULE_FORBIDDEN');
      assert.equal((await call(`/api/quality/wirs/${wir.body.id}`)).body.status, 'requested');
      assert.equal((await call(`/api/quality/ncrs/${ncr.body.id}`)).body.status, 'draft');
    });

    await t.test('viewer can read both registers but cannot create, transition or inspect', async () => {
      const site = await newSite('viewer');
      const placeId = (await place(site)).id;
      const wir = await createWir(site, placeId, 'owner');
      const ncr = await createNcr(site);
      assert.equal(wir.status, 201);
      assert.equal(ncr.status, 201);
      const issued = await ncrEvent(ncr.body, { event: 'issued' }, 'editor');
      assert.equal(issued.status, 200);
      const recorded = await ncrEvent(issued.body, response, 'editor');
      assert.equal(recorded.status, 200);
      for (const kind of ['wirs', 'ncrs']) {
        const path = `/api/quality/${kind}`;
        assert.equal((await call(`${path}?site_id=${site.id}`, { role: 'viewer' })).status, 200);
        assert.equal((await call(`${path}/${kind === 'wirs' ? wir.body.id : ncr.body.id}`, { role: 'viewer' })).status, 200);
      }
      assertError(await createWir(site, placeId, 'viewer'), 403, 'FORBIDDEN');
      assertError(await createNcr(site, 'viewer'), 403, 'FORBIDDEN');
      assertError(await wirEvent(wir.body, inspection, 'viewer'), 403, 'FORBIDDEN');
      assertError(await ncrEvent(recorded.body, { event: 'response_accepted' }, 'viewer'), 403, 'FORBIDDEN');
      assertError(await ncrEvent(recorded.body, { event: 'cancelled', note: 'Synthetic viewer attempt' }, 'viewer'), 403, 'FORBIDDEN');
      assert.equal((await call(`/api/quality/wirs/${wir.body.id}`)).body.status, 'requested');
      assert.equal((await call(`/api/quality/ncrs/${ncr.body.id}`)).body.status, 'response_recorded');
    });

    await t.test('only the actual legacy capabilities authorize writing, independent verification and self-review refusal', async () => {
      const site = await newSite('legacy capabilities');
      const placeId = (await place(site)).id;
      const ownWir = await createWir(site, placeId, 'editor');
      assert.equal(ownWir.status, 201);
      assertError(await wirEvent(ownWir.body, inspection, 'editor'), 409, 'QUALITY_WIR_SELF_INSPECT');
      assertError(await wirEvent(ownWir.body, inspection, 'verifier'), 403, 'FORBIDDEN');
      const inspected = await wirEvent(ownWir.body, inspection, 'owner');
      assert.equal(inspected.status, 200);
      assert.equal((await wirEvent(inspected.body, { event: 'closed' }, 'editor')).status, 200);

      // Deliberately no shadow-only site_manager assignment: the application
      // cannot assign that role. In the exposed legacy model, owner/editor hold
      // verify; a membership named verifier does not itself grant the capability.
      const independent = await createWir(site, placeId, 'owner');
      assert.equal(independent.status, 201);
      const byEditor = await wirEvent(independent.body, inspection, 'editor');
      assert.equal(byEditor.status, 200);
      assert.equal(byEditor.body.inspectorId, auth.users.editor.id);

      const ncr = await createNcr(site);
      assert.equal(ncr.status, 201);
      const issued = await ncrEvent(ncr.body, { event: 'issued' }, 'editor');
      assert.equal(issued.status, 200);
      const recorded = await ncrEvent(issued.body, response, 'editor');
      assert.equal(recorded.status, 200);
      assertError(await ncrEvent(recorded.body, { event: 'response_accepted' }, 'verifier'), 403, 'FORBIDDEN');
      assertError(await ncrEvent(recorded.body, { event: 'response_accepted' }, 'editor'), 409, 'QUALITY_NCR_SELF_ACCEPT');
      const accepted = await ncrEvent(recorded.body, { event: 'response_accepted' }, 'owner');
      assert.equal(accepted.status, 200);
      const uploaded = await call(`/api/quality/ncrs/${ncr.body.id}/attachment`, {
        method: 'POST', role: 'editor', body: PDF_INPUT,
      });
      assert.equal(uploaded.status, 201);
      const afterUpload = (await call(`/api/quality/ncrs/${ncr.body.id}`)).body;
      const verification = { event: 'resolution_verified', resolution_evidence_note: 'Synthetic S3 resolution evidence' };
      assertError(await ncrEvent(afterUpload, verification, 'verifier'), 403, 'FORBIDDEN');
      assertError(await ncrEvent(afterUpload, verification, 'editor'), 409, 'QUALITY_NCR_SELF_VERIFY');
      const verified = await ncrEvent(afterUpload, verification, 'owner');
      assert.equal(verified.status, 200);
      assert.equal((await ncrEvent(verified.body, { event: 'closed' }, 'editor')).status, 200);
    });

    await t.test('foreign ids are absent and every list is scoped to its own site', async () => {
      const siteA = await newSite('foreign A', { members: ['owner', 'editor'] });
      const siteB = await newSite('foreign B', { members: ['owner', 'editor', 'viewer'] });
      const placeA = await place(siteA);
      const placeB = await place(siteB);
      const wirA = await createWir(siteA, placeA.id);
      const ncrA = await createNcr(siteA);
      const wirB = await createWir(siteB, placeB.id);
      const ncrB = await createNcr(siteB);
      for (const answer of [wirA, ncrA, wirB, ncrB]) assert.equal(answer.status, 201);

      // The viewer is a member of B only: detail ids in A cannot be discovered.
      assertError(await call(`/api/quality/wirs/${wirA.body.id}`, { role: 'viewer' }), 404, 'QUALITY_WIR_NOT_FOUND');
      assertError(await call(`/api/quality/ncrs/${ncrA.body.id}`, { role: 'viewer' }), 404, 'QUALITY_NCR_NOT_FOUND');
      // Lists do not turn an inaccessible site into an enumerable empty resource:
      // the live API denies it. An accessible list is empty before its own rows
      // exist and, once populated, never contains foreign rows.
      for (const kind of ['wirs', 'ncrs']) {
        assertError(await call(`/api/quality/${kind}?site_id=${siteA.id}`, { role: 'viewer' }), 403, 'MODULE_FORBIDDEN');
        const inB = await call(`/api/quality/${kind}?site_id=${siteB.id}`, { role: 'viewer' });
        assert.equal(inB.status, 200);
        const ownId = kind === 'wirs' ? wirB.body.id : ncrB.body.id;
        const foreignId = kind === 'wirs' ? wirA.body.id : ncrA.body.id;
        assert.deepEqual(inB.body.map(row => row.id), [ownId]);
        assert.equal(inB.body.some(row => row.id === foreignId), false);
      }
      const emptySite = await newSite('foreign empty', { members: ['owner', 'viewer'] });
      for (const kind of ['wirs', 'ncrs']) {
        const empty = await call(`/api/quality/${kind}?site_id=${emptySite.id}`, { role: 'viewer' });
        assert.equal(empty.status, 200);
        assert.deepEqual(empty.body, []);
      }
    });
  });
}
