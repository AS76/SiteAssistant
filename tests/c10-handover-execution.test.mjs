import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { createServer } from '../server/http.mjs';
import { createLoginLimiter, login } from '../server/auth.mjs';
import { migrate } from '../server/migrations/index.mjs';
import { createSite } from '../server/repository.mjs';
import { translatePlaceholders } from '../server/storage/pg.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';
import { isPg, openSqliteTestDb, openTestDb } from './helpers/db.mjs';

const PASSWORD = 'Synthetic-test-password!';
const start = '2030-02-01T09:00:00.000Z';
const attestedAt = '2030-02-01T10:00:00.000Z';
const decidedAt = '2030-02-01T11:00:00.000Z';
const end = '2031-12-31T12:00:00.000Z';

async function pgliteDatabase() {
  const pg = new PGlite();
  const adapt = connection => ({
    exec: sql => connection.exec(sql),
    all: async (sql, ...values) => (await connection.query(translatePlaceholders(sql), values)).rows,
    get: async (sql, ...values) => (await connection.query(translatePlaceholders(sql), values)).rows[0],
    run: async (sql, ...values) => ({ rowCount: (await connection.query(translatePlaceholders(sql), values)).affectedRows }),
    isUniqueViolation: error => error.code === '23505',
  });
  const db = { ...adapt(pg), transaction: fn => pg.transaction(tx => fn(adapt(tx))) };
  await migrate(db, { driver: 'pg' });
  return { db, close: () => pg.close() };
}

async function database(t, driver) {
  const fixture = driver === 'sqlite' || isPg
    ? await (driver === 'sqlite' ? openSqliteTestDb : openTestDb)(':memory:')
    : await pgliteDatabase();
  t.after(fixture.close);
  return fixture.db;
}

function checked(t, response, status, code) {
  t.assert.equal(response.status, status, JSON.stringify(response.body));
  if (code) t.assert.equal(response.body.code, code);
  return response.body;
}

// C-10 links the released scope of a dossier to the execution records without
// turning progress into authority. H11 checks that a high progress value never
// records a release and that a task without a link keeps working unchanged; H12
// checks that a dependent access or transition is refused unless the effective
// state computed now is a valid release, that links are site-scoped, role-scoped
// and frozen, and that existing snapshots are untouched.
for (const driver of ['sqlite', 'pg']) test(`handover execution links ${driver === 'pg' && !isPg ? 'PGlite' : driver}`, async t => {
  const db = await database(t, driver);
  t.mock.timers.enable({ apis: ['Date'], now: new Date(start) });
  const site = await createSite(db, { code: `EXEC-${randomUUID().slice(0, 8)}`, name: 'Synthetic execution site' });
  const other = await createSite(db, { code: `OTHER-${randomUUID().slice(0, 8)}`, name: 'Other execution site' });
  const { users, cookies } = await authFixture(db, site);
  await db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'owner')", other.id, users.owner.id);
  for (const role of ['editor', 'verifier', 'viewer']) {
    await db.run(`INSERT INTO member_module_access (id, site_id, user_id, module, allowed, created_at, updated_at)
      VALUES (?, ?, ?, 'registry', TRUE, ?, ?)`, randomUUID(), site.id, users[role].id, start, start);
  }
  const server = createServer(db);
  t.after(() => server.close());
  const request = requestListener(server);
  const relogin = async role => `sa_session=${(await login(db,
    { email: users[role].email, password: PASSWORD }, { limiter: createLoginLimiter() })).token}`;
  // Reauthentication rotates the session bearer: callers keep the replacement
  // cookie returned here, because the one used for the proof stops working.
  const reauth = async cookie => {
    const response = await request('/api/auth/reauthenticate', { method: 'POST', cookie, body: { password: PASSWORD } });
    const setCookie = response.headers['set-cookie'];
    return { status: response.status, body: response.body, cookie: setCookie ? setCookie.split(';')[0] : null };
  };
  const send = (path, { method = 'GET', body, cookie = cookies.owner, key, siteId = site.id } = {}) =>
    request(`/api/sites/${siteId}/${path}`, { method, body, cookie, headers: key ? { 'idempotency-key': key } : {} });
  const create = async (path, body, options = {}) =>
    checked(t, await send(path, { method: 'POST', body: { reason: 'Synthetic execution fixture', ...body }, ...options }), 201);
  const handover = async (path, body, options = {}) =>
    checked(t, await send(path, { method: 'POST', body, ...options }), 201);

  const place = checked(t, await request('/api/places', { method: 'POST', cookie: cookies.owner,
    body: { siteId: site.id, kind: 'room', name: 'Synthetic execution room' } }), 201);
  const person = await create('people', { name: 'Example execution maker' });
  await create('account-links', { personId: person.id, accountId: users.owner.id });
  const grant = await create('authority-roles', { personId: person.id, role: 'verifier', validFrom: start, validTo: end });

  const linksPath = dossierId => `handover/dossiers/${dossierId}/execution-links`;
  const decide = (dossierId, body, options = {}) =>
    send(`handover/dossiers/${dossierId}/releases`, { method: 'POST', body, ...options });
  const addLink = (dossierId, body, options = {}) => send(linksPath(dossierId), { method: 'POST', body, ...options });
  const revokeLink = (dossierId, linkId, body, options = {}) =>
    send(`${linksPath(dossierId)}/${linkId}/revoke`, { method: 'POST', body, ...options });
  const access = (targetKind, targetId, requirement = 'access', options = {}) =>
    send(`handover/execution-access?target_kind=${targetKind}&target_id=${targetId}&requirement=${requirement}`, options);
  const transition = (taskId, body, options = {}) =>
    request(`/api/tasks/${taskId}/transition`, { method: 'POST', body, cookie: cookies.owner, ...options });

  const newTask = async (title, { siteId = site.id, cookie = cookies.owner } = {}) => checked(t,
    await request('/api/tasks', { method: 'POST', cookie, body: {
      siteId, title, executor: 'Synthetic execution crew', verifier: 'Synthetic execution reviewer',
    } }), 201);

  const prepare = async (title, { refs = [place], cookie = cookies.owner } = {}) => {
    const dossier = await handover('handover/dossiers', { title }, { cookie });
    const revision = await handover(`handover/dossiers/${dossier.id}/revisions`,
      { title: 'Synthetic issue', intendedUse: 'Delivery documentation', excludedPlaceIds: [] }, { cookie });
    for (const ref of refs) {
      await handover(`handover/dossiers/${dossier.id}/revisions/${revision.id}/refs`,
        { refKind: 'place', refId: ref.id }, { cookie });
    }
    const published = await handover(`handover/dossiers/${dossier.id}/revisions/${revision.id}/publish`, undefined, { cookie });
    const stepUp = await reauth(cookie);
    checked(t, stepUp, 200);
    // The attestation below must use the rotated bearer: the old cookie is dead.
    cookie = stepUp.cookie;
    checked(t, await send(`handover/dossiers/${dossier.id}/revisions/${revision.id}/attestations`, {
      method: 'POST', cookie, key: randomUUID(), body: { authorityRoleId: grant.id, text: 'Synthetic delivery confirmed.',
        revisionContentHash: published.content_hash },
    }), 201);
    return { dossier, revision: published, cookie };
  };

  // The WBS is its own perimeter: the release perimeter and the project
  // structure are linked, never unified into one concept.
  const wbs = checked(t, await request('/api/wbs', { method: 'POST', cookie: cookies.owner, body: {
    site_id: site.id, wbs_code: 'S10.1', description: 'Synthetic execution scope',
  } }), 201);
  const revokedWbs = checked(t, await request('/api/wbs', { method: 'POST', cookie: cookies.owner, body: {
    site_id: site.id, wbs_code: 'S10.2', description: 'Synthetic second scope',
  } }), 201);
  // Deviations are an imported, read-only projection: the fixture inserts the
  // imported state directly, exactly as the import projection stores it.
  const deviationId = randomUUID();
  await db.run(`INSERT INTO deviations (id, site_id, deviation_no, title, status, created_at)
    VALUES (?, ?, 'D-10', 'Synthetic execution deviation', 'open', ?)`, deviationId, site.id, start);
  // Progress is imported state, also not writable as a percentage through the API.
  const progressId = randomUUID();
  await db.run(`INSERT INTO site_progress_items (id, site_id, wbs_id, description, progress_pct, source_row, created_at)
    VALUES (?, ?, ?, 'Synthetic completed work', 100, 9010, ?)`, progressId, site.id, wbs.id, start);

  const prepared = await prepare('Synthetic execution dossier');
  cookies.owner = prepared.cookie;
  const releaseState = () => send(`handover/dossiers/${prepared.dossier.id}/release-state`);
  const decisionsFor = dossierId => db.get('SELECT COUNT(*) AS count FROM release_decisions WHERE dossier_id = ?', dossierId);
  const taskEvents = async taskId => (await db.all('SELECT action, from_status, to_status FROM task_events WHERE task_id = ? ORDER BY at, id', taskId))
    .map(row => row.action);

  t.mock.timers.setTime(Date.parse(attestedAt));

  await t.test('H11: a high progress value neither records nor satisfies a release', async () => {
    const progress = checked(t, await request(`/api/site-progress?site_id=${site.id}`, { cookie: cookies.owner }), 200);
    t.assert.equal(Number(progress.find(item => item.id === progressId).progress_pct), 100);
    // The progress projection is left exactly as imported.
    t.assert.equal(Number((await db.get('SELECT progress_pct FROM site_progress_items WHERE id = ?', progressId)).progress_pct), 100);

    const state = checked(t, await releaseState(), 200);
    t.assert.equal(state.state, 'not_released');
    t.assert.equal(state.decision, null);
    t.assert.equal(Number((await decisionsFor(prepared.dossier.id)).count), 0);
    t.assert.equal((await db.all("SELECT * FROM audit_events WHERE entity_type = 'handover_release'")).length, 0);

    // A linked task remains refused: progress is not an authorisation.
    const gated = await newTask('Synthetic gated task');
    checked(t, await addLink(prepared.dossier.id, {
      revisionId: prepared.revision.id, scopeKind: 'place', scopeRefId: place.id,
      targetKind: 'task', targetId: gated.id, requirement: 'start',
    }), 201);
    checked(t, await transition(gated.id, { to: 'in_progress' }), 409, 'release_prerequisite_not_met');
    checked(t, await access('task', gated.id, 'start'), 409, 'release_prerequisite_not_met');
    t.assert.equal((await db.get('SELECT status FROM tasks WHERE id = ?', gated.id)).status, 'todo');
    t.assert.deepEqual(await taskEvents(gated.id), ['create']);

    // A task without a link is not dependent and keeps working as before.
    const free = await newTask('Synthetic independent task');
    checked(t, await transition(free.id, { to: 'in_progress' }), 200);
    checked(t, await transition(free.id, { to: 'to_verify', note: 'Synthetic evidence' }, { cookie: cookies.editor }), 200);
    checked(t, await transition(free.id, { to: 'closed', waiver: true, reason: 'Synthetic waiver justification',
      note: 'Synthetic review' }, { cookie: cookies.owner }), 200);
    const closed = checked(t, await request(`/api/tasks/${free.id}`, { cookie: cookies.owner }), 200);
    t.assert.equal(closed.status, 'closed');
    t.assert.deepEqual(await taskEvents(free.id), ['create', 'start', 'submit', 'close']);
    // The undecided dossier did not interfere with the independent task.
    t.assert.equal(Number((await decisionsFor(prepared.dossier.id)).count), 0);
  });

  await t.test('H12: cross-site links and unauthorised roles are refused', async () => {
    const linkTarget = await newTask('Synthetic link target task');
    const body = { revisionId: prepared.revision.id, scopeKind: 'place', scopeRefId: place.id,
      targetKind: 'task', targetId: linkTarget.id, requirement: 'start' };

    // A task of another site is a cross-site reference for a member of both.
    const foreignTask = await newTask('Synthetic foreign task', { siteId: other.id });
    checked(t, await addLink(prepared.dossier.id, { ...body, targetId: foreignTask.id }), 422, 'CROSS_SITE_REFERENCE');
    // A revision of another site is refused the same way.
    const foreignDossier = await handover('handover/dossiers', { title: 'Synthetic other dossier' }, { siteId: other.id });
    const foreignRevision = await handover(`handover/dossiers/${foreignDossier.id}/revisions`,
      { title: 'Synthetic other issue', intendedUse: 'Delivery', excludedPlaceIds: [] }, { siteId: other.id });
    checked(t, await addLink(prepared.dossier.id, { ...body, revisionId: foreignRevision.id }), 422, 'CROSS_SITE_REFERENCE');
    // The dossier addressed through another site is a cross-site reference too.
    checked(t, await addLink(prepared.dossier.id, body, { siteId: other.id }), 422, 'CROSS_SITE_REFERENCE');

    // An area that the revision does not carry cannot be linked.
    const secondPlace = checked(t, await request('/api/places', { method: 'POST', cookie: cookies.owner,
      body: { siteId: site.id, kind: 'room', name: 'Synthetic unlinked room' } }), 201);
    checked(t, await addLink(prepared.dossier.id, { ...body, scopeRefId: secondPlace.id }), 422, 'invalid_scope');
    // Only a task can require a specific transition.
    checked(t, await addLink(prepared.dossier.id, { ...body, targetKind: 'wbs', targetId: wbs.id, requirement: 'start' }),
      400, 'VALIDATION_ERROR');
    checked(t, await addLink(prepared.dossier.id, { ...body, requirement: 'promoted' }), 400, 'VALIDATION_ERROR');

    // Links are created and revoked only by the handover writer roles.
    const existing = (await db.get('SELECT * FROM handover_execution_links WHERE dossier_id = ? LIMIT 1', prepared.dossier.id)).id;
    checked(t, await send(linksPath(prepared.dossier.id), { cookie: cookies.viewer }), 200);
    for (const role of ['viewer', 'verifier']) {
      checked(t, await addLink(prepared.dossier.id, body, { cookie: cookies[role] }), 403, 'FORBIDDEN');
      checked(t, await revokeLink(prepared.dossier.id, existing, { reason: 'Synthetic attempt' }, { cookie: cookies[role] }),
        403, 'FORBIDDEN');
    }
    // The same link cannot be declared twice while it is active.
    checked(t, await addLink(prepared.dossier.id, body), 201);
    checked(t, await addLink(prepared.dossier.id, body), 409, 'EXECUTION_LINK_EXISTS');
    // A target that does not exist is not found, never silently linked.
    checked(t, await addLink(prepared.dossier.id, { ...body, targetId: randomUUID() }), 404, 'REFERENCE_NOT_FOUND');
  });

  await t.test('H12: links freeze their snapshot and never rewrite existing records', async () => {
    const refsBefore = await db.all('SELECT * FROM handover_revision_refs WHERE revision_id = ? ORDER BY id', prepared.revision.id);
    const attestationsBefore = await db.all('SELECT * FROM handover_attestations WHERE revision_id = ? ORDER BY id', prepared.revision.id);
    const decisionsBefore = await decisionsFor(prepared.dossier.id);

    const link = checked(t, await addLink(prepared.dossier.id, {
      revisionId: prepared.revision.id, scopeKind: 'place', scopeRefId: place.id,
      targetKind: 'wbs', targetId: wbs.id, requirement: 'access',
    }), 201);
    t.assert.equal(link.scope.kind, 'place');
    t.assert.equal(link.scope.ref_id, place.id.toLowerCase());
    t.assert.equal(link.target.kind, 'wbs');
    t.assert.equal(link.target.label, 'S10.1 · Synthetic execution scope');
    t.assert.equal(link.active, true);

    // A later rename changes the WBS, not the link snapshot.
    checked(t, await request(`/api/wbs/${wbs.id}`, { method: 'PATCH', cookie: cookies.owner,
      body: { description: 'Renamed after linking' } }), 200);
    const list = checked(t, await send(linksPath(prepared.dossier.id)), 200);
    const stale = list.links.find(entry => entry.id === link.id);
    t.assert.equal(stale.target.label, 'S10.1 · Synthetic execution scope');
    const renamed = checked(t, await request(`/api/wbs/${wbs.id}`, { cookie: cookies.owner }), 200);
    t.assert.equal(renamed.description, 'Renamed after linking');
    t.assert.equal((await db.get('SELECT description FROM project_structure WHERE id = ?', wbs.id)).description,
      'Synthetic execution scope');

    // The revision references, the attestations and the decisions are untouched.
    t.assert.deepEqual(await db.all('SELECT * FROM handover_revision_refs WHERE revision_id = ? ORDER BY id', prepared.revision.id),
      refsBefore);
    t.assert.deepEqual(await db.all('SELECT * FROM handover_attestations WHERE revision_id = ? ORDER BY id', prepared.revision.id),
      attestationsBefore);
    t.assert.deepEqual(await decisionsFor(prepared.dossier.id), decisionsBefore);

    // The link is not append-only history but a revocable declaration: the
    // revocation keeps the row and records who ended it and why.
    const revoked = checked(t, await revokeLink(prepared.dossier.id, link.id,
      { reason: 'Synthetic prerequisite withdrawn' }), 200);
    t.assert.equal(revoked.active, false);
    t.assert.equal(revoked.revoked_by_id, users.owner.id);
    t.assert.equal(revoked.revoke_reason, 'Synthetic prerequisite withdrawn');
    const reloaded = (await db.get('SELECT * FROM handover_execution_links WHERE id = ?', link.id));
    t.assert.equal(reloaded.revoke_reason, 'Synthetic prerequisite withdrawn');
    checked(t, await revokeLink(prepared.dossier.id, link.id, { reason: 'Synthetic second attempt' }),
      409, 'EXECUTION_LINK_NOT_ACTIVE');
    // A revoked prerequisite no longer blocks anything, even without a release.
    const afterRevocation = checked(t, await access('wbs', wbs.id, 'access'), 200);
    t.assert.equal(afterRevocation.dependent, false);
    // The same prerequisite can be declared again as a new, distinct row.
    checked(t, await addLink(prepared.dossier.id, {
      revisionId: prepared.revision.id, scopeKind: 'place', scopeRefId: place.id,
      targetKind: 'wbs', targetId: wbs.id, requirement: 'access',
    }), 201);
    const audit = await db.all(`SELECT * FROM audit_events WHERE entity_id = ? ORDER BY at, id`, link.id);
    t.assert.deepEqual(audit.map(row => row.action).sort(), ['create', 'delete']);
    const revocation = audit.find(row => row.action === 'delete');
    t.assert.equal(JSON.parse(revocation.changes).revoke_reason, 'Synthetic prerequisite withdrawn');
  });

  await t.test('H12: an invalid effective state refuses access to WBS, tasks and deviations', async () => {
    const deviationLink = checked(t, await addLink(prepared.dossier.id, {
      revisionId: prepared.revision.id, scopeKind: 'place', scopeRefId: place.id,
      targetKind: 'deviation', targetId: deviationId, requirement: 'access',
    }), 201);
    t.assert.equal(deviationLink.target.status, 'open');
    const notReleased = checked(t, await decide(prepared.dossier.id,
      { outcome: 'not_released', revisionId: prepared.revision.id }), 201);
    t.assert.equal(notReleased.outcome, 'not_released');
    const defined = checked(t, await releaseState(), 200);
    t.assert.equal(defined.state, 'not_released');

    const wbsAccess = await access('wbs', wbs.id, 'access');
    checked(t, wbsAccess, 409, 'release_prerequisite_not_met');
    checked(t, await access('deviation', deviationId, 'access'), 409, 'release_prerequisite_not_met');
    const task = await newTask('Synthetic refused access task');
    checked(t, await addLink(prepared.dossier.id, {
      revisionId: prepared.revision.id, scopeKind: 'place', scopeRefId: place.id,
      targetKind: 'task', targetId: task.id, requirement: 'start',
    }), 201);
    const refused = await transition(task.id, { to: 'in_progress' });
    checked(t, refused, 409, 'release_prerequisite_not_met');
    t.assert.match(refused.body.error, /not_released/);
    t.assert.equal((await db.get('SELECT status FROM tasks WHERE id = ?', task.id)).status, 'todo');
    // The refusal is not recorded as a task event: nothing happened.
    t.assert.deepEqual(await taskEvents(task.id), ['create']);
  });

  await t.test('H12: a valid release lets the dependent transition and access through', async () => {
    t.mock.timers.setTime(Date.parse(decidedAt));
    const decision = checked(t, await decide(prepared.dossier.id,
      { outcome: 'released_for_defined_use', revisionId: prepared.revision.id }), 201);
    t.assert.equal(decision.outcome, 'released_for_defined_use');
    const state = checked(t, await releaseState(), 200);
    t.assert.equal(state.state, 'released_for_defined_use');
    t.assert.equal(state.basis, 'verified');
    t.assert.equal(state.expiresAt, null);

    const wbsAccess = checked(t, await access('wbs', wbs.id, 'access'), 200);
    t.assert.equal(wbsAccess.dependent, true);
    t.assert.equal(wbsAccess.allowed, true);
    t.assert.equal(wbsAccess.prerequisites[0].released, true);
    t.assert.equal(wbsAccess.prerequisites[0].dossier_id, prepared.dossier.id);
    checked(t, await access('deviation', deviationId, 'access'), 200);

    const validTask = await newTask('Synthetic released task');
    checked(t, await addLink(prepared.dossier.id, {
      revisionId: prepared.revision.id, scopeKind: 'place', scopeRefId: place.id,
      targetKind: 'task', targetId: validTask.id, requirement: 'start',
    }), 201);
    const started = checked(t, await transition(validTask.id, { to: 'in_progress' }, { cookie: cookies.editor }), 200);
    t.assert.equal(started.status, 'in_progress');
    t.assert.deepEqual(await taskEvents(validTask.id), ['create', 'start']);
  });

  await t.test('H12: suspension, revocation, expiry and an unverifiable basis refuse the same transition', async () => {
    const eventsPath = `handover/dossiers/${prepared.dossier.id}/release-state/events`;
    const current = checked(t, await releaseState(), 200);
    // A bounded suspension can lapse; while it is active nothing is released.
    checked(t, await send(eventsPath, { method: 'POST', body: {
      kind: 'suspension', decisionId: current.decision.id, reason: 'Synthetic safety finding',
      suspendedUntil: '2030-02-01T13:00:00.000Z',
    } }), 201);
    const suspendedTask = await newTask('Synthetic suspended task');
    await addLink(prepared.dossier.id, { revisionId: prepared.revision.id, scopeKind: 'place', scopeRefId: place.id,
      targetKind: 'task', targetId: suspendedTask.id, requirement: 'start' });
    checked(t, await transition(suspendedTask.id, { to: 'in_progress' }, { cookie: cookies.editor }),
      409, 'release_prerequisite_not_met');
    checked(t, await access('wbs', wbs.id, 'access'), 409, 'release_prerequisite_not_met');

    // The declared end of the suspension resumes the recorded outcome.
    t.mock.timers.setTime(Date.parse('2030-02-01T14:00:00.000Z'));
    t.assert.equal(checked(t, await releaseState(), 200).state, 'released_for_defined_use');
    const resumed = await newTask('Synthetic resumed task');
    await addLink(prepared.dossier.id, { revisionId: prepared.revision.id, scopeKind: 'place', scopeRefId: place.id,
      targetKind: 'task', targetId: resumed.id, requirement: 'start' });
    checked(t, await transition(resumed.id, { to: 'in_progress' }, { cookie: cookies.editor }), 200);

    // A revocation is immediate and terminal for the decision it names.
    let revokedCookie = await relogin('owner');
    const revokedStep = await reauth(revokedCookie);
    checked(t, revokedStep, 200);
    revokedCookie = revokedStep.cookie;
    checked(t, await send(eventsPath, { method: 'POST', cookie: revokedCookie, body: {
      kind: 'revocation', decisionId: current.decision.id, reason: 'Synthetic withdrawal of the release',
    } }), 201);
    t.assert.equal(checked(t, await releaseState(), 200).state, 'revoked');
    const revokedTask = await newTask('Synthetic revoked task');
    await addLink(prepared.dossier.id, { revisionId: prepared.revision.id, scopeKind: 'place', scopeRefId: place.id,
      targetKind: 'task', targetId: revokedTask.id, requirement: 'start' });
    checked(t, await transition(revokedTask.id, { to: 'in_progress' }, { cookie: cookies.editor }),
      409, 'release_prerequisite_not_met');

    // A new decision governs the state and can release again.
    t.mock.timers.setTime(Date.parse('2030-02-01T14:05:00.000Z'));
    checked(t, await decide(prepared.dossier.id, { outcome: 'released_with_restrictions', revisionId: prepared.revision.id,
      conditions: 'Synthetic conditions', measures: 'Synthetic measures',
      scope: [{ kind: 'place', id: place.id }], users: [{ role: 'editor' }],
      validity: { until: '2030-02-02' },
      residualActions: [{ action: 'Synthetic residual action', responsibleUserId: users.owner.id }] }, { cookie: revokedCookie }), 201);
    t.assert.equal(checked(t, await releaseState(), 200).state, 'released_with_restrictions');

    // The validity is a calendar day: the day after the declared end the same
    // transition is refused as not_released with expired set.
    t.mock.timers.setTime(Date.parse('2030-02-03T00:00:00.000Z'));
    cookies.owner = await relogin('owner');
    const lateCookie = await relogin('editor');
    const expired = checked(t, await releaseState(), 200);
    t.assert.equal(expired.state, 'not_released');
    t.assert.equal(expired.expired, true);
    const expiredTask = await newTask('Synthetic expired task');
    await addLink(prepared.dossier.id, { revisionId: prepared.revision.id, scopeKind: 'place', scopeRefId: place.id,
      targetKind: 'task', targetId: expiredTask.id, requirement: 'start' });
    checked(t, await transition(expiredTask.id, { to: 'in_progress' }, { cookie: lateCookie }),
      409, 'release_prerequisite_not_met');

    // A newer revision makes the recorded basis unverifiable, never a release.
    const ownerCookie = await relogin('owner');
    t.mock.timers.setTime(Date.parse('2030-02-03T00:05:00.000Z'));
    checked(t, await decide(prepared.dossier.id, { outcome: 'released_for_defined_use', revisionId: prepared.revision.id },
      { cookie: ownerCookie }), 201);
    t.assert.equal(checked(t, await releaseState(), 200).state, 'released_for_defined_use');
    // Declared while the revision is still current, so the link itself is valid;
    // the state is what changes afterwards.
    const submitTask = await newTask('Synthetic submit-gated task');
    await addLink(prepared.dossier.id, { revisionId: prepared.revision.id, scopeKind: 'place', scopeRefId: place.id,
      targetKind: 'task', targetId: submitTask.id, requirement: 'start' });
    checked(t, await transition(submitTask.id, { to: 'in_progress' }, { cookie: lateCookie }), 200);
    await addLink(prepared.dossier.id, { revisionId: prepared.revision.id, scopeKind: 'place', scopeRefId: place.id,
      targetKind: 'task', targetId: submitTask.id, requirement: 'submit' });
    t.mock.timers.setTime(Date.parse('2030-02-03T00:06:00.000Z'));
    await handover(`handover/dossiers/${prepared.dossier.id}/revisions/${prepared.revision.id}/supersede`, {},
      { cookie: ownerCookie });
    const unverifiable = checked(t, await releaseState(), 200);
    t.assert.equal(unverifiable.state, 'unverifiable');
    t.assert.equal(unverifiable.basis, 'revision_not_current');
    checked(t, await transition(submitTask.id, { to: 'to_verify', note: 'Synthetic evidence' }, { cookie: lateCookie }),
      409, 'release_prerequisite_not_met');
    checked(t, await access('wbs', wbs.id, 'access'), 409, 'release_prerequisite_not_met');
    // A later revision cannot receive a link either: the area must be recorded
    // in the current published revision.
    checked(t, await addLink(prepared.dossier.id, { revisionId: prepared.revision.id, scopeKind: 'place', scopeRefId: place.id,
      targetKind: 'task', targetId: submitTask.id, requirement: 'verify' }), 409, 'revision_not_current');
  });

  await t.test('H12: the release perimeter must cover the linked area, not only the dossier', async () => {
    // The revision records two areas, but the restricted release covers only the
    // first one. A link that names the second area is not released by a decision
    // that never covered it, even though the dossier is released.
    t.mock.timers.setTime(Date.parse('2030-02-03T01:00:00.000Z'));
    let ownerCookie = await relogin('owner');
    cookies.owner = ownerCookie;
    const areaB = checked(t, await request('/api/places', { method: 'POST', cookie: ownerCookie,
      body: { siteId: site.id, kind: 'room', name: 'Synthetic area outside the release' } }), 201);
    const twoAreas = await prepare('Synthetic two-area dossier', { refs: [place, areaB], cookie: ownerCookie });
    // The dossier attestation rotated the bearer: continue with the new cookie.
    ownerCookie = twoAreas.cookie;
    cookies.owner = ownerCookie;
    const wbsB = checked(t, await request('/api/wbs', { method: 'POST', cookie: ownerCookie, body: {
      site_id: site.id, wbs_code: 'S10.3', description: 'Synthetic area outside the release',
    } }), 201);
    const wbsA = checked(t, await request('/api/wbs', { method: 'POST', cookie: ownerCookie, body: {
      site_id: site.id, wbs_code: 'S10.5', description: 'Synthetic area inside the release',
    } }), 201);
    const taskB = await newTask('Synthetic area B task', { cookie: ownerCookie });
    const taskA = await newTask('Synthetic area A task', { cookie: ownerCookie });
    const linkArea = (scopeRefId, targetKind, targetId, requirement) => addLink(twoAreas.dossier.id, {
      revisionId: twoAreas.revision.id, scopeKind: 'place', scopeRefId, targetKind, targetId, requirement,
    }, { cookie: ownerCookie });
    // The prerequisite is declared before the decision: it states what the
    // transition will need, it does not record a release.
    checked(t, await linkArea(areaB.id, 'wbs', wbsB.id, 'access'), 201);
    checked(t, await linkArea(areaB.id, 'task', taskB.id, 'start'), 201);
    checked(t, await linkArea(place.id, 'wbs', wbsA.id, 'access'), 201);
    checked(t, await linkArea(place.id, 'task', taskA.id, 'start'), 201);
    checked(t, await decide(twoAreas.dossier.id, {
      outcome: 'released_with_restrictions', revisionId: twoAreas.revision.id,
      conditions: 'Synthetic conditions', measures: 'Synthetic measures',
      scope: [{ kind: 'place', id: place.id }], users: [{ role: 'editor' }],
      validity: { until: '2031-12-01' },
      residualActions: [{ action: 'Synthetic residual action', responsibleUserId: users.owner.id }],
    }, { cookie: ownerCookie }), 201);
    const restricted = checked(t, await send(`handover/dossiers/${twoAreas.dossier.id}/release-state`), 200);
    t.assert.equal(restricted.state, 'released_with_restrictions');
    t.assert.deepEqual(restricted.decision.scope, [{ kind: 'place', id: place.id.toLowerCase() }]);

    // Area B is outside the recorded perimeter: the release of the dossier does
    // not release that area, so the access check and the transition stay refused.
    const outside = await access('wbs', wbsB.id, 'access');
    checked(t, outside, 409, 'release_prerequisite_not_met');
    t.assert.match(outside.body.error, /perimeter does not cover the linked area/);
    t.assert.match(outside.body.error, /released_with_restrictions/);
    const refusedTransition = await transition(taskB.id, { to: 'in_progress' }, { cookie: ownerCookie });
    checked(t, refusedTransition, 409, 'release_prerequisite_not_met');
    t.assert.match(refusedTransition.body.error, /perimeter does not cover the linked area/);
    t.assert.equal((await db.get('SELECT status FROM tasks WHERE id = ?', taskB.id)).status, 'todo');
    t.assert.deepEqual(await taskEvents(taskB.id), ['create']);

    // Area A is inside the perimeter: the same decision releases it.
    const inside = checked(t, await access('wbs', wbsA.id, 'access'), 200);
    t.assert.equal(inside.prerequisites[0].covered, true);
    t.assert.equal(inside.prerequisites[0].released, true);
    checked(t, await transition(taskA.id, { to: 'in_progress' }, { cookie: ownerCookie }), 200);
    t.assert.deepEqual(await taskEvents(taskA.id), ['create', 'start']);
  });

  await t.test('H12: a decision covers the linked area only in the revision it released', async () => {
    // A link names an area of one exact revision; the decision names the revision
    // it released. A later revision has its own set of references, so an empty
    // perimeter releases the areas of that revision, not the areas the previous
    // one recorded and the new one dropped.
    t.mock.timers.setTime(Date.parse('2030-02-03T01:30:00.000Z'));
    let ownerCookie = await relogin('owner');
    cookies.owner = ownerCookie;
    const keptArea = checked(t, await request('/api/places', { method: 'POST', cookie: ownerCookie,
      body: { siteId: site.id, kind: 'room', name: 'Synthetic area retained by revision two' } }), 201);
    const laterRevision = async (dossierId, supersedesId, refs) => {
      const draft = await handover(`handover/dossiers/${dossierId}/revisions`, {
        supersedesId, title: 'Synthetic later issue', intendedUse: 'Delivery documentation', excludedPlaceIds: [],
      }, { cookie: ownerCookie });
      for (const ref of refs) {
        await handover(`handover/dossiers/${dossierId}/revisions/${draft.id}/refs`,
          { refKind: 'place', refId: ref.id }, { cookie: ownerCookie });
      }
      const published = await handover(`handover/dossiers/${dossierId}/revisions/${draft.id}/publish`,
        undefined, { cookie: ownerCookie });
      const stepUp = await reauth(ownerCookie);
      checked(t, stepUp, 200);
      ownerCookie = stepUp.cookie;
      cookies.owner = ownerCookie;
      checked(t, await send(`handover/dossiers/${dossierId}/revisions/${draft.id}/attestations`, {
        method: 'POST', cookie: ownerCookie, key: randomUUID(),
        body: { authorityRoleId: grant.id, text: 'Synthetic later delivery confirmed.',
          revisionContentHash: published.content_hash },
      }), 201);
      return published;
    };

    const dropped = await prepare('Synthetic dropped-area dossier', { cookie: ownerCookie });
    ownerCookie = dropped.cookie;
    cookies.owner = ownerCookie;
    const droppedWbs = checked(t, await request('/api/wbs', { method: 'POST', cookie: ownerCookie, body: {
      site_id: site.id, wbs_code: 'S11.1', description: 'Synthetic dropped area scope',
    } }), 201);
    const droppedTask = await newTask('Synthetic dropped area task', { cookie: ownerCookie });
    const controlTask = await newTask('Synthetic first-revision control task', { cookie: ownerCookie });
    const linkDropped = (targetKind, targetId, requirement) => addLink(dropped.dossier.id, {
      revisionId: dropped.revision.id, scopeKind: 'place', scopeRefId: place.id, targetKind, targetId, requirement,
    }, { cookie: ownerCookie });
    checked(t, await linkDropped('wbs', droppedWbs.id, 'access'), 201);
    checked(t, await linkDropped('task', droppedTask.id, 'start'), 201);
    checked(t, await linkDropped('task', controlTask.id, 'start'), 201);
    // Control: while the decision names the revision the links were created on,
    // the linked area is released and the transition passes.
    checked(t, await decide(dropped.dossier.id, { outcome: 'released_for_defined_use', revisionId: dropped.revision.id },
      { cookie: ownerCookie }), 201);
    checked(t, await access('wbs', droppedWbs.id, 'access'), 200);
    checked(t, await transition(controlTask.id, { to: 'in_progress' }, { cookie: ownerCookie }), 200);
    t.assert.deepEqual(await taskEvents(controlTask.id), ['create', 'start']);

    // Revision two records only another area: it no longer carries the area the
    // stale links name, and the new decision records no perimeter.
    const droppedNext = await laterRevision(dropped.dossier.id, dropped.revision.id, [keptArea]);
    t.mock.timers.setTime(Date.parse('2030-02-03T01:35:00.000Z'));
    checked(t, await decide(dropped.dossier.id, { outcome: 'released_for_defined_use', revisionId: droppedNext.id },
      { cookie: ownerCookie }), 201);
    const droppedState = checked(t, await send(`handover/dossiers/${dropped.dossier.id}/release-state`), 200);
    t.assert.equal(droppedState.state, 'released_for_defined_use');
    t.assert.equal(droppedState.basis, 'verified');
    t.assert.equal(droppedState.decision.revision_id, droppedNext.id.toLowerCase());
    // The dossier is released and the perimeter is empty, but the released
    // revision does not record the linked area: the stale link stays refused.
    const refusedAccess = await access('wbs', droppedWbs.id, 'access');
    checked(t, refusedAccess, 409, 'release_prerequisite_not_met');
    t.assert.match(refusedAccess.body.error, /released revision does not record the linked area/);
    t.assert.match(refusedAccess.body.error, /released_for_defined_use/);
    const refusedTransition = await transition(droppedTask.id, { to: 'in_progress' }, { cookie: ownerCookie });
    checked(t, refusedTransition, 409, 'release_prerequisite_not_met');
    t.assert.match(refusedTransition.body.error, /released revision does not record the linked area/);
    t.assert.equal((await db.get('SELECT status FROM tasks WHERE id = ?', droppedTask.id)).status, 'todo');
    t.assert.deepEqual(await taskEvents(droppedTask.id), ['create']);

    // Revision two that keeps the same area changes nothing: the stale link names
    // an area the released revision still records, so it is covered.
    t.mock.timers.setTime(Date.parse('2030-02-03T01:40:00.000Z'));
    const kept = await prepare('Synthetic retained-area dossier', { cookie: ownerCookie });
    ownerCookie = kept.cookie;
    cookies.owner = ownerCookie;
    const keptWbs = checked(t, await request('/api/wbs', { method: 'POST', cookie: ownerCookie, body: {
      site_id: site.id, wbs_code: 'S11.2', description: 'Synthetic retained area scope',
    } }), 201);
    const keptTask = await newTask('Synthetic retained area task', { cookie: ownerCookie });
    const keptLinks = (targetKind, targetId, requirement) => addLink(kept.dossier.id, {
      revisionId: kept.revision.id, scopeKind: 'place', scopeRefId: place.id, targetKind, targetId, requirement,
    }, { cookie: ownerCookie });
    checked(t, await keptLinks('wbs', keptWbs.id, 'access'), 201);
    checked(t, await keptLinks('task', keptTask.id, 'start'), 201);
    const keptNext = await laterRevision(kept.dossier.id, kept.revision.id, [place, keptArea]);
    checked(t, await decide(kept.dossier.id, { outcome: 'released_for_defined_use', revisionId: keptNext.id },
      { cookie: ownerCookie }), 201);
    const keptAccess = checked(t, await access('wbs', keptWbs.id, 'access'), 200);
    t.assert.equal(keptAccess.prerequisites[0].covered, true);
    t.assert.equal(keptAccess.prerequisites[0].coverage, 'declared_use');
    t.assert.equal(keptAccess.prerequisites[0].released, true);
    // The prerequisite still reports the revision the link names, not the one the
    // decision released.
    t.assert.equal(keptAccess.prerequisites[0].revision_id, kept.revision.id.toLowerCase());
    checked(t, await transition(keptTask.id, { to: 'in_progress' }, { cookie: ownerCookie }), 200);
    t.assert.deepEqual(await taskEvents(keptTask.id), ['create', 'start']);

    // Counter-proof on the valid path: a link created on the released revision is
    // covered the same way and keeps gating the transition.
    const currentTask = await newTask('Synthetic current revision task', { cookie: ownerCookie });
    checked(t, await addLink(kept.dossier.id, { revisionId: keptNext.id, scopeKind: 'place', scopeRefId: place.id,
      targetKind: 'task', targetId: currentTask.id, requirement: 'start' }, { cookie: ownerCookie }), 201);
    const currentAccess = checked(t, await access('task', currentTask.id, 'start'), 200);
    t.assert.equal(currentAccess.prerequisites[0].coverage, 'declared_use');
    t.assert.equal(currentAccess.prerequisites[0].released, true);
    checked(t, await transition(currentTask.id, { to: 'in_progress' }, { cookie: ownerCookie }), 200);
    t.assert.deepEqual(await taskEvents(currentTask.id), ['create', 'start']);
  });

  await t.test('H12: a denied target module is enforced on links and on their snapshots', async () => {
    // The module permission of the target is the one the ordinary routes use: the
    // viewer keeps the tasks module denied only, the editor loses the WBS and the
    // deviations modules and keeps tasks, and the verifier loses the WBS module.
    t.mock.timers.setTime(Date.parse('2030-02-03T02:00:00.000Z'));
    for (const role of ['owner', 'editor', 'verifier', 'viewer']) cookies[role] = await relogin(role);
    for (const [role, module] of [['viewer', 'tasks'], ['editor', 'wbs'], ['editor', 'deviations'],
      ['verifier', 'wbs']]) {
      await db.run(`INSERT INTO member_module_access (id, site_id, user_id, module, allowed, created_at, updated_at)
        VALUES (?, ?, ?, ?, FALSE, ?, ?)`, randomUUID(), site.id, users[role].id, module, start, start);
    }
    const twoAreas = await prepare('Synthetic module dossier', { cookie: cookies.owner });
    cookies.owner = twoAreas.cookie;
    const wbsModule = checked(t, await request('/api/wbs', { method: 'POST', cookie: cookies.owner, body: {
      site_id: site.id, wbs_code: 'S10.4', description: 'Synthetic module target',
    } }), 201);
    const taskModule = await newTask('Synthetic module task');
    const moduleLinks = {};
    for (const [targetKind, targetId] of [['wbs', wbsModule.id], ['task', taskModule.id], ['deviation', deviationId]]) {
      moduleLinks[targetKind] = checked(t, await addLink(twoAreas.dossier.id, { revisionId: twoAreas.revision.id,
        scopeKind: 'place', scopeRefId: place.id, targetKind, targetId, requirement: 'access' }), 201);
    }

    // The listing never hands over the snapshot of a module the reader is denied,
    // while the modules it may read stay visible.
    const viewerList = checked(t, await send(linksPath(twoAreas.dossier.id), { cookie: cookies.viewer }), 200);
    t.assert.deepEqual(viewerList.links.map(entry => entry.target.kind).sort(), ['deviation', 'wbs']);
    checked(t, await send(`${linksPath(twoAreas.dossier.id)}?target_id=${taskModule.id}`, { cookie: cookies.viewer }), 200)
      .links.forEach(entry => t.assert.notEqual(entry.target.kind, 'task'));
    // An explicit filter is a request for the denied module: it is refused.
    checked(t, await send(`${linksPath(twoAreas.dossier.id)}?target_kind=task`, { cookie: cookies.viewer }),
      403, 'MODULE_FORBIDDEN');
    const viewerWbs = checked(t, await send(`${linksPath(twoAreas.dossier.id)}?target_kind=wbs`, { cookie: cookies.viewer }), 200);
    t.assert.equal(viewerWbs.links.some(entry => entry.target.id === wbsModule.id), true);

    // The same permission is checked when the target is resolved: neither the
    // explicit access check nor the creation reaches a denied record.
    checked(t, await access('task', taskModule.id, 'access', { cookie: cookies.viewer }), 403, 'MODULE_FORBIDDEN');
    checked(t, await addLink(twoAreas.dossier.id, { revisionId: twoAreas.revision.id, scopeKind: 'place',
      scopeRefId: place.id, targetKind: 'wbs', targetId: wbsModule.id, requirement: 'access' }, { cookie: cookies.editor }),
    403, 'MODULE_FORBIDDEN');
    checked(t, await addLink(twoAreas.dossier.id, { revisionId: twoAreas.revision.id, scopeKind: 'place',
      scopeRefId: place.id, targetKind: 'deviation', targetId: deviationId, requirement: 'access' }, { cookie: cookies.editor }),
    403, 'MODULE_FORBIDDEN');
    // Control: the roles and the modules that are authorised keep working, and
    // the owner still reads the whole set of links.
    const editorTask = await newTask('Synthetic editor module task');
    checked(t, await addLink(twoAreas.dossier.id, { revisionId: twoAreas.revision.id, scopeKind: 'place',
      scopeRefId: place.id, targetKind: 'task', targetId: editorTask.id, requirement: 'access' }, { cookie: cookies.editor }), 201);
    // The viewer keeps the WBS module: the refusal is the missing release, never
    // the module permission.
    checked(t, await access('wbs', wbsModule.id, 'access', { cookie: cookies.viewer }), 409, 'release_prerequisite_not_met');
    const ownerList = checked(t, await send(linksPath(twoAreas.dossier.id)), 200);
    const snapshot = ownerList.links.find(entry => entry.target.id === taskModule.id);
    t.assert.equal(snapshot.target.label, 'Synthetic module task');
    t.assert.equal(snapshot.target.status, 'todo');
    // The revocation returns the revoked snapshot: the denied module is refused
    // there too, while the owner ends the same link.
    checked(t, await revokeLink(twoAreas.dossier.id, moduleLinks.wbs.id, { reason: 'Synthetic module attempt' },
      { cookie: cookies.editor }), 403, 'MODULE_FORBIDDEN');
    checked(t, await revokeLink(twoAreas.dossier.id, moduleLinks.wbs.id, { reason: 'Synthetic owner withdrawal' }), 200);

    // The audit listing applies the same permission on the snapshots of the
    // execution links: the creation and the revocation of a link freeze the
    // identifier, the label and the status of the target, so a reader denied the
    // target module receives neither of them here, with or without entity_type.
    const auditListing = async (cookie, query) =>
      checked(t, await request(`/api/audit-events?site_id=${site.id}${query}`, { cookie }), 200);
    const linkSnapshotOf = (events, linkId) => events.filter(event => event.entity_id === linkId);
    const countedInAudit = async linkId => Number((await db.get(`SELECT COUNT(*) AS total FROM audit_events
      WHERE entity_type = 'handover_execution_link' AND entity_id = ?`, linkId)).total);

    // The creation and the revocation of the WBS link stay in the audit log.
    t.assert.equal(await countedInAudit(moduleLinks.wbs.id), 2);
    // The listing of the denied target is empty, both with an explicit
    // entity_type and without one; the labels and the statuses never appear.
    const verifierFiltered = await auditListing(cookies.verifier, '&entity_type=handover_execution_link');
    const verifierById = await auditListing(cookies.verifier, `&entity_id=${moduleLinks.wbs.id}`);
    t.assert.deepEqual(linkSnapshotOf(verifierFiltered, moduleLinks.wbs.id), []);
    t.assert.deepEqual(verifierById, []);
    const verifierUnfiltered = await auditListing(cookies.verifier, '&limit=200');
    t.assert.deepEqual(linkSnapshotOf(verifierUnfiltered, moduleLinks.wbs.id), []);
    for (const event of [...verifierFiltered, ...verifierUnfiltered]) {
      t.assert.ok(!event.changes.includes(wbsModule.id));
      t.assert.ok(!event.changes.includes(moduleLinks.wbs.id));
      t.assert.ok(!event.changes.includes('S10.4 · Synthetic module target'));
    }
    // The links of the modules the verifier keeps stay readable: only the denied
    // target is withheld.
    t.assert.equal(linkSnapshotOf(verifierFiltered, moduleLinks.task.id).length, 1);
    t.assert.equal(linkSnapshotOf(verifierFiltered, moduleLinks.deviation.id).length, 1);

    // Control: the owner keeps the WBS module and reads the whole snapshot, so the
    // absence above is the permission and not the pagination window.
    const ownerWbs = linkSnapshotOf(await auditListing(cookies.owner, `&entity_id=${moduleLinks.wbs.id}`),
      moduleLinks.wbs.id);
    t.assert.deepEqual(ownerWbs.map(event => event.action).sort(), ['create', 'delete']);
    const ownerSnapshot = JSON.parse(ownerWbs.find(event => event.action === 'create').changes);
    t.assert.equal(ownerSnapshot.target_id, wbsModule.id.toLowerCase());
    t.assert.equal(ownerSnapshot.target_label, 'S10.4 · Synthetic module target');
    t.assert.equal(ownerSnapshot.target_status, 'active');
    t.assert.equal(linkSnapshotOf(await auditListing(cookies.owner, '&entity_type=handover_execution_link'),
      moduleLinks.wbs.id).length, 2);
    t.assert.equal(linkSnapshotOf(await auditListing(cookies.owner, '&limit=200'), moduleLinks.wbs.id).length, 2);

    // The event is never removed from the audit: granting the module is enough to
    // read the snapshot that had been withheld.
    await db.run(`UPDATE member_module_access SET allowed = TRUE
      WHERE site_id = ? AND user_id = ? AND module = 'wbs'`, site.id, users.verifier.id);
    t.assert.equal(linkSnapshotOf(await auditListing(cookies.verifier, `&entity_id=${moduleLinks.wbs.id}`),
      moduleLinks.wbs.id).length, 2);
  });
});
