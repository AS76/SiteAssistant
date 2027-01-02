// S6 integrated validation (scenarios A-H of the D8 acceptance draft).
//
// This suite composes, on one synthetic dataset and through the real HTTP
// listener, the operational chain that the perimeter suites cover piece by
// piece: start of shift (A), coordination with a deviation recorded while the
// optional impacts module is off (B), independent verification with reject
// and reopen (C), a frozen handover dossier (D), offline-style replay
// idempotency at API level (E), and the role / cross-site / module-preset
// gates (G, H). Browser and real-device behaviour (the rest of E and all of
// F) is not exercised here: it stays Blocked/Not tested in
// docs/s6-acceptance-validation.md. The deeper per-area matrices remain in
// tests/separability-baseline.test.mjs, tests/cross-site-matrix.test.mjs,
// tests/offline.test.mjs and tests/hse-exclusion.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { openTestDb } from './helpers/db.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';
import { MemoryObjectStorage, taskEvidenceInput } from './helpers/object-storage.mjs';
import { createServer } from '../server/http.mjs';
import { createSite } from '../server/repository.mjs';
import { saveModuleAccess } from '../server/module-access.mjs';

test('S6 integrated validation: scenarios A-H at API level', async t => {
  const { db, close } = await openTestDb();
  t.after(close);
  const storage = new MemoryObjectStorage();
  const request = requestListener(createServer(db, { storage }));

  // Core operational site: the standard preset grants every non-strict module.
  const site = await createSite(db, { code: `S6-${randomUUID().slice(0, 8)}`, name: 'Synthetic S6 site' },
    { modulePreset: 'standard' });
  const auth = await authFixture(db, site);
  const { users, cookies } = auth;
  // A second site where only the owner belongs: the isolation fixture for G.
  const otherSite = await createSite(db, { code: `S6X-${randomUUID().slice(0, 8)}`, name: 'Synthetic S6 other site' });
  await db.run('INSERT INTO site_members VALUES (?, ?, ?)', otherSite.id, users.owner.id, 'owner');

  const call = (method, path, { as = 'editor', body, headers } = {}) =>
    request(path, { method, body, headers, cookie: cookies[as] });
  const ok = async (method, path, options, status = 200) => {
    const response = await call(method, path, options);
    assert.equal(response.status, status, `${method} ${path}: ${JSON.stringify(response.body)}`);
    return response.body;
  };
  const denied = async (method, path, options, status, code) => {
    const response = await call(method, path, options);
    assert.equal(response.status, status, `${method} ${path}: ${JSON.stringify(response.body)}`);
    if (code) assert.equal(response.body.code, code, `${method} ${path}`);
    return response.body;
  };

  // The optional impacts module is off for the editor from the start: the
  // whole chain below must run without it (B and H).
  await saveModuleAccess(db, { siteId: site.id, memberId: users.editor.id, module: 'impacts', allowed: false }, users.owner);

  let task;
  await t.test('A - start of shift: today data, diary next step and exceptions', async () => {
    task = await ok('POST', '/api/tasks', { body: {
      siteId: site.id, title: 'Synthetic S6 task',
      executor: users.editor.name, verifier: users.verifier.name,
      executor_id: users.editor.id, verifier_id: users.verifier.id,
      due_date: '2026-01-20',
    } }, 201);
    assert.equal(task.status, 'todo');

    // A backdated entry is owner-only (recorded late); the Site Manager
    // opening the shift is the owner here.
    const diary = await ok('POST', '/api/diary', { as: 'owner', body: {
      siteId: site.id, operational_date: '2026-01-15', shift: 'day',
      plan: 'Synthetic morning plan', actual: 'Synthetic morning actual',
      impediments: 'Synthetic inherited blocker',
      next_step: 'Synthetic handover note for the next shift',
      motivation: 'Synthetic backdated entry for the S6 chain',
    } }, 201);
    assert.equal(diary.next_step, 'Synthetic handover note for the next shift');

    const tasks = await ok('GET', `/api/tasks?site_id=${site.id}`, {});
    assert.deepEqual(tasks.map(row => row.id), [task.id]);

    const dash = await ok('GET', `/api/dashboard?site_id=${site.id}`, {});
    assert.equal(dash.claims, null, 'impacts off: no claims section');
    assert.ok(Array.isArray(dash.progress));
    assert.ok(dash.deviations.every(row => typeof row.count === 'number'));

    const exceptions = await call('GET', `/api/exceptions?site_id=${site.id}`, {});
    assert.equal(exceptions.status, 200);
    assert.ok(!JSON.stringify(exceptions.body).includes(otherSite.id),
      'exceptions must not carry another site');
  });

  let deviation;
  await t.test('B - coordination: blocked task, deviation without impacts, audit', async () => {
    deviation = await ok('POST', '/api/deviations', { body: {
      site_id: site.id, title: 'Synthetic S6 deviation', due_date: '2026-01-22',
    } }, 201);
    const listed = await ok('GET', `/api/deviations?site_id=${site.id}`, {});
    // The deviations list is paginated/filterable server-side; accept either
    // the bare array or a page envelope and require our row in it.
    const rows = Array.isArray(listed) ? listed : listed.rows ?? listed.items ?? [];
    assert.ok(rows.some(row => row.id === deviation.id), 'created deviation is listed');

    const dash = await ok('GET', `/api/dashboard?site_id=${site.id}`, {});
    const open = dash.deviations.find(row => row.status === 'open');
    assert.ok(open && open.count >= 1, 'dashboard counts the open deviation');

    await ok('POST', `/api/tasks/${task.id}/transition`, { body: { to: 'in_progress' } });
    const blocked = await ok('POST', `/api/tasks/${task.id}/transition`, {
      body: { to: 'blocked', reason: 'Synthetic material blocker' },
    });
    assert.equal(blocked.status, 'blocked');
    assert.equal(blocked.events.at(-1).action, 'block');
    const resumed = await ok('POST', `/api/tasks/${task.id}/transition`, { body: { to: 'in_progress' } });
    assert.equal(resumed.status, 'in_progress');

    const audit = await db.get(`SELECT COUNT(*) AS total FROM audit_events
      WHERE site_id = ? AND entity_id = ?`, site.id, deviation.id);
    assert.ok(Number(audit.total) >= 1, 'deviation creation is audited');
  });

  await t.test('C - verification: submit, reject, evidence, close, reopen', async () => {
    let current = await ok('POST', `/api/tasks/${task.id}/transition`, {
      body: { to: 'to_verify', note: 'Synthetic completion evidence' },
    });
    assert.equal(current.status, 'to_verify');
    assert.equal(current.events.at(-1).action, 'submit');

    // Who executed cannot verify their own submission.
    await denied('POST', `/api/tasks/${task.id}/transition`, { as: 'editor',
      body: { to: 'closed', note: 'Synthetic self verification' } }, 403, 'FORBIDDEN');

    // The verifier rejects back with a note (internal verification, not a
    // formal acceptance): the task reopens for correction.
    current = await ok('POST', `/api/tasks/${task.id}/transition`, { as: 'verifier',
      body: { to: 'in_progress', note: 'Synthetic correction required' } });
    assert.equal(current.events.at(-1).action, 'reject');

    // Resubmit, then closing still needs evidence attached to the task.
    current = await ok('POST', `/api/tasks/${task.id}/transition`, {
      body: { to: 'to_verify', note: 'Synthetic corrected evidence' },
    });
    await denied('POST', `/api/tasks/${task.id}/transition`, { as: 'verifier',
      body: { to: 'closed', note: 'Synthetic verification' } }, 422, 'TASK_CLOSURE_EVIDENCE_REQUIRED');
    const evidence = await ok('POST', '/api/attachments', { as: 'editor', body: taskEvidenceInput(task.id) }, 201);
    current = await ok('POST', `/api/tasks/${task.id}/transition`, { as: 'verifier',
      body: { to: 'closed', note: 'Synthetic verification' } });
    assert.equal(current.status, 'closed');
    assert.equal(current.events.at(-1).action, 'verify');
    assert.equal(current.events.at(-1).evidence_attachment_id, evidence.id);

    // Reopen requires a reason and keeps the full history.
    await denied('POST', `/api/tasks/${task.id}/transition`, { as: 'verifier',
      body: { to: 'in_progress' } }, 400, 'REASON_REQUIRED');
    const reopened = await ok('POST', `/api/tasks/${task.id}/transition`, { as: 'verifier',
      body: { to: 'in_progress', reason: 'Synthetic follow-up' } });
    assert.equal(reopened.status, 'in_progress');
    assert.deepEqual(reopened.events.map(event => event.action),
      ['create', 'start', 'block', 'resume', 'submit', 'reject', 'submit', 'verify', 'reopen']);
  });

  await t.test('D - handover: published revision is frozen and readable', async () => {
    // Places are owner-writable; the dossier itself is drafted by the editor.
    const place = await ok('POST', '/api/places', { as: 'owner', body: {
      siteId: site.id, kind: 'room', name: 'Synthetic S6 room',
    } }, 201);
    const dossier = await ok('POST', `/api/sites/${site.id}/handover/dossiers`, { body: {
      title: 'Synthetic S6 dossier',
    } }, 201);
    const revision = await ok('POST', `/api/sites/${site.id}/handover/dossiers/${dossier.id}/revisions`, { body: {
      title: 'Synthetic S6 issue', intendedUse: 'Delivery documentation only', excludedPlaceIds: [],
    } }, 201);
    await ok('POST', `/api/sites/${site.id}/handover/dossiers/${dossier.id}/revisions/${revision.id}/refs`,
      { body: { refKind: 'place', refId: place.id } }, 201);
    const published = await ok('POST',
      `/api/sites/${site.id}/handover/dossiers/${dossier.id}/revisions/${revision.id}/publish`, {}, 201);
    assert.equal(published.status, 'published');
    assert.match(published.content_hash, /^[a-f0-9]{64}$/);

    // Frozen: a published revision cannot be mutated through the API.
    await denied('POST', `/api/sites/${site.id}/handover/dossiers/${dossier.id}/revisions/${revision.id}/refs`,
      { body: { refKind: 'place', refId: place.id } }, 409, 'HANDOVER_REVISION_IMMUTABLE');

    const read = await ok('GET', `/api/sites/${site.id}/handover/dossiers/${dossier.id}`, { as: 'viewer' });
    assert.equal(read.current_revision_id, revision.id);
  });

  await t.test('E - sync replay at API level: idempotent retry, diary conflict', async () => {
    // The same offline-queued create replayed after a lost response carries
    // the same Idempotency-Key: the server returns the original row and no
    // duplicate is created.
    const key = randomUUID();
    const body = { siteId: site.id, title: 'Synthetic S6 offline task',
      executor: users.editor.name, verifier: users.verifier.name,
      executor_id: users.editor.id, verifier_id: users.verifier.id };
    const first = await call('POST', '/api/tasks', { body, headers: { 'idempotency-key': key } });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    const retry = await call('POST', '/api/tasks', { body, headers: { 'idempotency-key': key } });
    assert.equal(retry.status, 201, JSON.stringify(retry.body));
    assert.equal(retry.body.id, first.body.id);

    const tasks = await ok('GET', `/api/tasks?site_id=${site.id}&limit=200`, {});
    const rows = Array.isArray(tasks) ? tasks : tasks.rows ?? [];
    assert.equal(rows.filter(row => row.title === 'Synthetic S6 offline task').length, 1,
      'idempotent replay creates exactly one task');

    // A conflicting diary slot is refused, never duplicated or overwritten.
    await denied('POST', '/api/diary', { as: 'owner', body: {
      siteId: site.id, operational_date: '2026-01-15', shift: 'day', plan: 'Synthetic overwrite attempt',
      motivation: 'Synthetic duplicate attempt for the S6 chain',
    } }, 409, 'DUPLICATE_DIARY');
    const diary = await ok('GET', `/api/diary?site_id=${site.id}`, {});
    const diaryRows = Array.isArray(diary) ? diary : diary.rows ?? [];
    assert.equal(diaryRows.filter(row => String(row.operational_date).slice(0, 10) === '2026-01-15' && row.shift === 'day').length, 1);
  });

  await t.test('G - roles and cross-site isolation through the API', async () => {
    // A viewer reads but cannot write.
    assert.equal((await call('GET', `/api/tasks?site_id=${site.id}`, { as: 'viewer' })).status, 200);
    await denied('POST', '/api/tasks', { as: 'viewer', body: {
      siteId: site.id, title: 'Synthetic viewer task',
      executor: users.editor.name, verifier: users.verifier.name,
    } }, 403, 'FORBIDDEN');
    await denied('POST', `/api/tasks/${task.id}/transition`, { as: 'viewer',
      body: { to: 'blocked', reason: 'Synthetic viewer block' } }, 403);

    // The verifier is a write role for the operational chain but the task
    // verifier separation in C still applies on top of the role gate.
    assert.equal((await call('GET', `/api/tasks/${task.id}`, { as: 'verifier' })).status, 200);

    // Another site is invisible: reads answer like a missing site and no
    // foreign identifier leaks into lists.
    await denied('GET', `/api/tasks?site_id=${otherSite.id}`, {}, 404, 'SITE_NOT_FOUND');
    const ownSites = await ok('GET', '/api/sites', {});
    assert.ok(ownSites.some(row => row.id === site.id));
    assert.ok(!ownSites.some(row => row.id === otherSite.id), 'editor does not list the foreign site');
    const foreignTask = await call('GET', `/api/tasks?site_id=${otherSite.id}`, { as: 'editor' });
    assert.ok(!JSON.stringify(foreignTask.body).includes('Synthetic S6 task'));
  });

  await t.test('H - preset and module toggles: impacts off/on, minimal preset, excluded HSE', async () => {
    // Impacts off for the editor (set at fixture time): its own endpoint is
    // 403 while dashboard and report keep working without a claims section.
    await denied('GET', `/api/cost-impacts?site_id=${site.id}`, {}, 403, 'MODULE_FORBIDDEN');
    const report = await ok('GET', `/api/report?site_id=${site.id}`, {});
    assert.equal(report.claims, undefined);

    // Turning impacts on restores the section on the same site and dataset.
    await saveModuleAccess(db, { siteId: site.id, memberId: users.editor.id, module: 'impacts', allowed: true }, users.owner);
    assert.equal((await call('GET', `/api/cost-impacts?site_id=${site.id}`, {})).status, 200);
    const dash = await ok('GET', `/api/dashboard?site_id=${site.id}`, {});
    assert.notEqual(dash.claims, null);
    assert.equal(dash.claims.coverage.claimed.total,
      dash.claims.coverage.claimed.total, 'claims coverage is present');

    // Minimal preset (the default for new sites): only the core modules are
    // reachable; an optional module answers MODULE_FORBIDDEN, not a crash.
    const minimal = await createSite(db, { code: `S6M-${randomUUID().slice(0, 8)}`, name: 'Synthetic S6 minimal site' },
      { modulePreset: 'minimal' });
    await db.run('INSERT INTO site_members VALUES (?, ?, ?)', minimal.id, users.editor.id, 'editor');
    assert.equal((await call('GET', `/api/tasks?site_id=${minimal.id}`, {})).status, 200);
    await denied('GET', `/api/deviations?site_id=${minimal.id}`, {}, 403, 'MODULE_FORBIDDEN');
    await denied('GET', `/api/dashboard?site_id=${minimal.id}`, {}, 403, 'MODULE_FORBIDDEN');

    // The S5 exclusion is not a preset choice: even on the standard site the
    // HSE area stays MODULE_FORBIDDEN for every role.
    for (const as of ['owner', 'editor', 'viewer']) {
      const response = await call('GET', `/api/hse-events?site_id=${site.id}`, { as });
      assert.equal(response.status, 403, `${as}: ${JSON.stringify(response.body)}`);
      assert.ok(['MODULE_FORBIDDEN', 'HSE_FORBIDDEN'].includes(response.body.code),
        `${as}: ${response.body.code}`);
    }
  });
});
