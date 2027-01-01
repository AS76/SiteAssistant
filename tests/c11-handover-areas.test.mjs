import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { createServer } from '../server/http.mjs';
import { createLoginLimiter, login } from '../server/auth.mjs';
import { createHseEvent } from '../server/hse.mjs';
import { migrate } from '../server/migrations/index.mjs';
import { createAttachment, createSite } from '../server/repository.mjs';
import { translatePlaceholders } from '../server/storage/pg.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';
import { isPg, openSqliteTestDb, openTestDb } from './helpers/db.mjs';
import { attachTaskEvidence, MemoryObjectStorage } from './helpers/object-storage.mjs';
// S5 keeps the hse domain logic in the codebase while denying it at the grant
// level; this suite lifts the exclusion for the process to keep covering that
// logic (see tests/helpers/exclusion.mjs).
import { liftExcludedCapabilities } from "./helpers/exclusion.mjs";
liftExcludedCapabilities();

const PASSWORD = 'Synthetic-test-password!';
const start = '2030-02-01T09:00:00.000Z';
const attestedAt = '2030-02-01T10:00:00.000Z';
const decidedAt = '2030-02-01T11:00:00.000Z';
const end = '2031-12-31T12:00:00.000Z';
const conditions = 'Synthetic use under supervision of the area manager.';
const measures = 'Synthetic daily check of the residual punch list.';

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

const fourStates = ['not_released', 'released_with_restrictions', 'suspended_or_expired', 'released_for_defined_use'];

// C-11 exposes the effective state of the handover areas on the field. UX01
// checks that the view states the effective state, the restrictions and the
// conditions, and that a role without the reservation sees the state but not the
// conditions; R01 checks that a revocation and a lapse change the shown state at
// the next read, that a denied module exposes neither the area nor a count of it,
// and that no aggregate reveals an area or a condition the caller cannot read.
for (const driver of ['sqlite', 'pg']) test(`handover areas ${driver === 'pg' && !isPg ? 'PGlite' : driver}`, async t => {
  const db = await database(t, driver);
  t.mock.timers.enable({ apis: ['Date'], now: new Date(start) });
  const site = await createSite(db, { code: `AREAS-${randomUUID().slice(0, 8)}`, name: 'Synthetic areas site' });
  const other = await createSite(db, { code: `OTHER-${randomUUID().slice(0, 8)}`, name: 'Other areas site' });
  const third = await createSite(db, { code: `THIRD-${randomUUID().slice(0, 8)}`, name: 'Unrelated areas site' });
  const { users, cookies } = await authFixture(db, site);
  await db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'owner')", other.id, users.owner.id);
  // The viewer may not read the `tasks` module: the document area belongs to a
  // task attachment and must disappear from the view and from the counts.
  await db.run(`INSERT INTO member_module_access (id, site_id, user_id, module, allowed, created_at, updated_at)
    VALUES (?, ?, ?, 'tasks', FALSE, ?, ?)`, randomUUID(), site.id, users.viewer.id, start, start);
  const server = createServer(db);
  t.after(() => server.close());
  const request = requestListener(server);
  // Reauthentication rotates the session bearer: the replacement cookie replaces
  // the one used for the confirmation, which stops working immediately.
  const reauth = async cookie => {
    const response = await request('/api/auth/reauthenticate', { method: 'POST', cookie, body: { password: PASSWORD } });
    const setCookie = response.headers['set-cookie'];
    return { status: response.status, body: response.body, cookie: setCookie ? setCookie.split(';')[0] : null };
  };
  const rotate = async role => {
    const result = await reauth(cookies[role]);
    checked(t, result, 200);
    cookies[role] = result.cookie;
    return result;
  };
  // Sessions expire: time is mocked, so a jump into the future needs a fresh
  // login for every role before the next request.
  const relogin = async role => `sa_session=${(await login(db,
    { email: users[role].email, password: PASSWORD }, { limiter: createLoginLimiter() })).token}`;
  const refreshSessions = async () => {
    for (const role of ['owner', 'editor', 'verifier', 'viewer']) cookies[role] = await relogin(role);
  };
  const send = (path, { method = 'GET', body, cookie = cookies.owner, key, siteId = site.id } = {}) =>
    request(`/api/sites/${siteId}/${path}`, { method, body, cookie, headers: key ? { 'idempotency-key': key } : {} });
  const create = async (path, body, options = {}) =>
    checked(t, await send(path, { method: 'POST', body: { reason: 'Synthetic areas fixture', ...body }, ...options }), 201);
  const handover = async (path, body, options = {}) =>
    checked(t, await send(path, { method: 'POST', body, ...options }), 201);
  const areas = async (options = {}) => checked(t, await send('handover/areas', options), 200);
  const byRef = (payload, id) => payload.areas.filter(area => area.ref_id === id);

  const newPlace = async (name, siteId = site.id) => checked(t, await request('/api/places', { method: 'POST',
    cookie: cookies.owner, body: { siteId, kind: 'room', name } }), 201);
  const placeInside = await newPlace('Synthetic released room');
  const placeOutside = await newPlace('Synthetic room outside the perimeter');
  const placeDefined = await newPlace('Synthetic defined-use room');
  const placeUndecided = await newPlace('Synthetic undecided room');
  const placeLapsing = await newPlace('Synthetic lapsing room');
  const placeSuperseded = await newPlace('Synthetic superseded room');
  const placeDraft = await newPlace('Synthetic draft room');
  const asset = checked(t, await request('/api/assets', { method: 'POST', cookie: cookies.owner,
    headers: { 'idempotency-key': randomUUID() },
    body: { siteId: site.id, tag: 'AREAS-01', name: 'Synthetic area asset', category: 'equipment', status: 'planned' } }), 201);
  const task = checked(t, await request('/api/tasks', { method: 'POST', cookie: cookies.owner, body: {
    siteId: site.id, title: 'Synthetic area document carrier', executor: 'Synthetic crew', verifier: 'Synthetic reviewer',
  } }), 201);
  const document = await attachTaskEvidence(db, task.id, users.owner);

  // HSE event and inspection evidence: two references the attachment endpoints
  // reserve to the HSE read roles, whatever module access a viewer may have.
  const hseEvent = await createHseEvent(db, {
    siteId: site.id, type: 'observation', severity: 'low', occurredOn: '2026-11-01',
  }, users.owner);
  const eventEvidence = await createAttachment(db, {
    entity_type: 'hse_event', entity_id: hseEvent.id, filename: 'synthetic-hse-event-evidence.pdf',
    content_type: 'application/pdf', data_base64: Buffer.from('%PDF synthetic hse event evidence').toString('base64'),
  }, users.owner, new MemoryObjectStorage());
  const hseAssetId = randomUUID(), inspectionId = randomUUID();
  await db.run(`INSERT INTO hse_assets (id, site_id, kind, category, name, template_code, created_at, updated_at)
    VALUES (?, ?, 'tool', 'lifting', 'Synthetic inspection subject', 'it_lifting', ?, ?)`,
  hseAssetId, site.id, start, start);
  await db.run(`INSERT INTO hse_inspections (id, site_id, asset_id, performed_on, performed_by, mode, outcome,
    created_at, updated_at) VALUES (?, ?, ?, '2026-11-15', 'Synthetic inspector', 'internal', 'pass', ?, ?)`,
  inspectionId, site.id, hseAssetId, start, start);
  const inspectionEvidence = await createAttachment(db, {
    entity_type: 'hse_inspection', entity_id: inspectionId, filename: 'synthetic-hse-inspection-evidence.pdf',
    content_type: 'application/pdf', data_base64: Buffer.from('%PDF synthetic hse inspection evidence').toString('base64'),
  }, users.owner, new MemoryObjectStorage());

  const person = await create('people', { name: 'Example areas maker' });
  await create('account-links', { personId: person.id, accountId: users.owner.id });
  const grant = await create('authority-roles', { personId: person.id, role: 'verifier', validFrom: start, validTo: end });

  // A dossier and its published revision, attested and ready to receive a
  // release decision exactly as C-08 requires.
  const prepare = async (title, refs, options = {}) => {
    const dossier = await handover('handover/dossiers', { title }, options);
    const revision = await handover(`handover/dossiers/${dossier.id}/revisions`,
      { title: 'Synthetic issue', intendedUse: 'Delivery documentation', excludedPlaceIds: [] }, options);
    for (const ref of refs) {
      await handover(`handover/dossiers/${dossier.id}/revisions/${revision.id}/refs`,
        { refKind: ref.refKind, refId: ref.refId }, options);
    }
    const published = await handover(`handover/dossiers/${dossier.id}/revisions/${revision.id}/publish`, undefined, options);
    await rotate('owner');
    checked(t, await send(`handover/dossiers/${dossier.id}/revisions/${revision.id}/attestations`, {
      method: 'POST', cookie: cookies.owner, key: randomUUID(),
      body: { authorityRoleId: grant.id, text: 'Synthetic delivery confirmed.', revisionContentHash: published.content_hash },
    }), 201);
    return { dossier, revision: published };
  };
  const decide = (dossierId, body, options = {}) =>
    send(`handover/dossiers/${dossierId}/releases`, { method: 'POST', body, ...options });
  const stateEvent = (dossierId, body) =>
    send(`handover/dossiers/${dossierId}/release-state/events`, { method: 'POST', body });
  const restrictedBody = (revisionId, placeId, until = '2030-12-31') => ({
    outcome: 'released_with_restrictions', revisionId, conditions, measures,
    scope: [{ kind: 'place', id: placeId }], users: [{ role: 'verifier' }], validity: { until },
    residualActions: [{ action: 'Close the synthetic punch list', responsibleUserId: users.owner.id }],
  });

  // The restricted release covers one area of its revision and records every
  // restriction C-08 makes mandatory.
  const restricted = await prepare('Synthetic restricted dossier',
    [{ refKind: 'place', refId: placeInside.id }, { refKind: 'place', refId: placeOutside.id },
      { refKind: 'asset', refId: asset.id }, { refKind: 'document', refId: document.id }]);
  t.mock.timers.setTime(Date.parse(decidedAt));
  const restrictedDecision = checked(t, await decide(restricted.dossier.id,
    restrictedBody(restricted.revision.id, placeInside.id)), 201);
  // A decision that records no perimeter covers the areas of its own revision.
  const defined = await prepare('Synthetic defined-use dossier', [{ refKind: 'place', refId: placeDefined.id }]);
  checked(t, await decide(defined.dossier.id,
    { outcome: 'released_for_defined_use', revisionId: defined.revision.id }), 201);
  // A dossier that releases nothing, and one that lapses on 2030-03-01.
  await prepare('Synthetic undecided dossier', [{ refKind: 'place', refId: placeUndecided.id }]);
  const lapsing = await prepare('Synthetic lapsing dossier', [{ refKind: 'place', refId: placeLapsing.id }]);
  checked(t, await decide(lapsing.dossier.id, restrictedBody(lapsing.revision.id, placeLapsing.id, '2030-03-01')), 201);
  // A dossier whose released revision a later draft will supersede.
  const superseded = await prepare('Synthetic superseded dossier', [{ refKind: 'place', refId: placeSuperseded.id }]);
  checked(t, await decide(superseded.dossier.id,
    { outcome: 'released_for_defined_use', revisionId: superseded.revision.id }), 201);
  // A dossier that records HSE event and inspection evidence: the attachment
  // authorization, not module access alone, decides who may read those refs.
  await prepare('Synthetic HSE evidence dossier',
    [{ refKind: 'evidence', refId: eventEvidence.id }, { refKind: 'evidence', refId: inspectionEvidence.id }]);
  // A dossier that only carries a draft: a draft is not a perimeter.
  const draftDossier = await handover('handover/dossiers', { title: 'Synthetic draft dossier' });
  const draftRevision = await handover(`handover/dossiers/${draftDossier.id}/revisions`,
    { title: 'Synthetic draft issue', intendedUse: 'Delivery documentation', excludedPlaceIds: [] });
  await handover(`handover/dossiers/${draftDossier.id}/revisions/${draftRevision.id}/refs`,
    { refKind: 'place', refId: placeDraft.id });

  await t.test('UX01: the view shows the effective state, the restrictions and the conditions', async () => {
    const payload = await areas();
    t.assert.equal(payload.site_id, site.id);
    t.assert.equal(payload.counts.total, 10);
    t.assert.match(payload.computed_at, /^\d{4}-\d{2}-\d{2}T/);

    const [inside] = byRef(payload, placeInside.id);
    t.assert.equal(inside.state, 'released_with_restrictions');
    t.assert.equal(inside.reason, 'perimeter');
    t.assert.equal(inside.effective_state, 'released_with_restrictions');
    t.assert.equal(inside.basis, 'verified');
    t.assert.equal(inside.dossier_id, restricted.dossier.id);
    t.assert.equal(inside.revision_id, restricted.revision.id);
    t.assert.equal(inside.revision_number, 1);
    t.assert.equal(inside.restrictions_visible, true);
    t.assert.equal(inside.restrictions.conditions, conditions);
    t.assert.equal(inside.restrictions.measures, measures);
    t.assert.deepEqual(inside.restrictions.users, [{ role: 'verifier' }]);
    t.assert.deepEqual(inside.restrictions.validity, { until: '2030-12-31' });
    t.assert.equal(inside.restrictions.validity_timezone, 'Europe/Rome');
    t.assert.deepEqual(inside.restrictions.residual_actions,
      [{ action: 'Close the synthetic punch list', responsibleUserId: users.owner.id }]);
    t.assert.equal(inside.expires_at, '2030-12-31T23:00:00.000Z');
    t.assert.equal(inside.expired, false);

    // An area the recorded perimeter does not name is not released, and it
    // carries no condition that would not apply to it.
    const [outside] = byRef(payload, placeOutside.id);
    t.assert.equal(outside.state, 'not_released');
    t.assert.equal(outside.reason, 'outside_perimeter');
    t.assert.equal(outside.restrictions, null);
    const [releasedAsset] = byRef(payload, asset.id);
    t.assert.equal(releasedAsset.kind, 'asset');
    t.assert.equal(releasedAsset.reason, 'outside_perimeter');
    const [releasedDocument] = byRef(payload, document.id);
    t.assert.equal(releasedDocument.kind, 'document');
    t.assert.equal(releasedDocument.label, 'synthetic-evidence.pdf');

    const [forUse] = byRef(payload, placeDefined.id);
    t.assert.equal(forUse.state, 'released_for_defined_use');
    t.assert.equal(forUse.reason, 'declared_use');
    const [undecidedArea] = byRef(payload, placeUndecided.id);
    t.assert.equal(undecidedArea.state, 'not_released');
    t.assert.equal(undecidedArea.reason, 'no_decision');
    t.assert.equal(undecidedArea.effective_state, 'not_released');
    t.assert.equal(undecidedArea.restrictions, null);
    // A draft is never listed as a perimeter.
    t.assert.deepEqual(byRef(payload, placeDraft.id), []);

    t.assert.deepEqual(payload.counts, {
      total: 10, not_released: 6, released_with_restrictions: 2, suspended_or_expired: 0, released_for_defined_use: 2,
    });
  });

  await t.test('UX01: only the roles the decision authorises read the reserved conditions', async () => {
    // The decision names the verifier as its audience: whoever the release is
    // addressed to must read the conditions it has to apply.
    const verifierPayload = checked(t, await send('handover/areas', { cookie: cookies.verifier }), 200);
    const [verifierInside] = byRef(verifierPayload, placeInside.id);
    t.assert.equal(verifierInside.state, 'released_with_restrictions');
    t.assert.equal(verifierInside.reason, 'perimeter');
    t.assert.equal(verifierInside.restrictions_visible, true);
    t.assert.equal(verifierInside.restrictions.conditions, conditions);
    t.assert.equal(verifierInside.restrictions.measures, measures);

    // A viewer outside the recorded audience sees the state, never the reserved
    // text: it is absent from the payload, not merely hidden in the page.
    const viewerPayload = checked(t, await send('handover/areas', { cookie: cookies.viewer }), 200);
    const [viewerInside] = byRef(viewerPayload, placeInside.id);
    t.assert.equal(viewerInside.state, 'released_with_restrictions');
    t.assert.equal(viewerInside.reason, 'perimeter');
    t.assert.equal(viewerInside.restrictions_visible, false);
    t.assert.equal(viewerInside.restrictions, null);
    const wire = JSON.stringify(viewerPayload);
    t.assert.doesNotMatch(wire, /Synthetic use under supervision/);
    t.assert.doesNotMatch(wire, /Synthetic daily check/);
    t.assert.doesNotMatch(wire, /Close the synthetic punch list/);
    // The counts stay consistent with the rows the caller receives.
    t.assert.equal(viewerPayload.counts.total, viewerPayload.areas.length);
    t.assert.equal(fourStates.reduce((sum, state) => sum + viewerPayload.counts[state], 0), viewerPayload.counts.total);
    // The writer keeps reading the same conditions on the same area.
    t.assert.match(JSON.stringify(await areas()), /Synthetic use under supervision/);
  });

  await t.test('R01: a revocation changes the shown state at the next read', async () => {
    await rotate('owner');
    const revoked = checked(t, await stateEvent(restricted.dossier.id, {
      kind: 'revocation', decisionId: restrictedDecision.id, reason: 'Synthetic withdrawal of the release.',
    }), 201);
    t.assert.equal(revoked.state, 'revoked');

    for (const cookie of [cookies.owner, cookies.verifier]) {
      const payload = checked(t, await send('handover/areas', { cookie }), 200);
      const [inside] = byRef(payload, placeInside.id);
      t.assert.equal(inside.state, 'not_released');
      t.assert.equal(inside.reason, 'revoked');
      t.assert.equal(inside.effective_state, 'revoked');
      t.assert.equal(inside.revoked_at, revoked.revoked_at);
      t.assert.equal(payload.counts.released_with_restrictions, 1);
    }
    // The reason of a revocation is reserved with the conditions; the fact and
    // the instant of the revocation are not.
    t.assert.doesNotMatch(JSON.stringify(checked(t, await send('handover/areas', { cookie: cookies.viewer }), 200)),
      /Synthetic withdrawal of the release/);
    // The audience the decision names keeps reading the reason it must apply.
    const audience = byRef(checked(t, await send('handover/areas', { cookie: cookies.verifier }), 200), placeInside.id)[0];
    t.assert.equal(audience.restrictions.events[0].reason, 'Synthetic withdrawal of the release.');
    const writer = byRef(await areas(), placeInside.id)[0];
    t.assert.equal(writer.restrictions.events[0].kind, 'revocation');
    t.assert.equal(writer.restrictions.events[0].reason, 'Synthetic withdrawal of the release.');
  });

  await t.test('R01: a lapse changes the shown state and the expiry is named', async () => {
    t.mock.timers.setTime(Date.parse('2030-03-02T12:00:00.000Z'));
    await refreshSessions();
    const payload = await areas();
    const [lapsed] = byRef(payload, placeLapsing.id);
    t.assert.equal(lapsed.state, 'suspended_or_expired');
    t.assert.equal(lapsed.reason, 'expired');
    t.assert.equal(lapsed.expired, true);
    t.assert.equal(lapsed.effective_state, 'not_released');
    t.assert.equal(lapsed.expires_at, '2030-03-01T23:00:00.000Z');
    t.assert.equal(payload.counts.suspended_or_expired, 1);
    t.assert.equal(payload.counts.released_with_restrictions, 0);
    // The same request one second before the expiry still shows the release.
    const before = Date.parse(lapsed.expires_at) - 1000;
    t.mock.timers.setTime(before);
    t.assert.equal(byRef(await areas(), placeLapsing.id)[0].state, 'released_with_restrictions');
    t.mock.timers.setTime(Date.parse('2030-03-02T12:00:00.000Z'));
  });

  await t.test('R01: a suspension changes the shown state and its end restores it', async () => {
    const decisionId = (await db.get(`SELECT id FROM release_decisions WHERE dossier_id = ? ORDER BY decided_at DESC LIMIT 1`,
      defined.dossier.id)).id;
    checked(t, await stateEvent(defined.dossier.id, {
      kind: 'suspension', decisionId, reason: 'Synthetic safety hold.',
      suspendedUntil: '2030-03-05T12:00:00.000Z',
    }), 201);
    const suspended = byRef(await areas(), placeDefined.id)[0];
    t.assert.equal(suspended.state, 'suspended_or_expired');
    t.assert.equal(suspended.reason, 'suspended');
    t.assert.equal(suspended.effective_state, 'suspended');
    t.assert.equal(suspended.suspended_until, '2030-03-05T12:00:00.000Z');
    // A suspension is not a promotion and it is not a release either.
    t.assert.notEqual(suspended.state, 'released_for_defined_use');

    t.mock.timers.setTime(Date.parse('2030-03-06T12:00:00.000Z'));
    await refreshSessions();
    const resumed = byRef(await areas(), placeDefined.id)[0];
    t.assert.equal(resumed.state, 'released_for_defined_use');
    t.assert.equal(resumed.reason, 'declared_use');
    t.assert.equal(resumed.suspended_until, null);
  });

  await t.test('UX01: a released revision superseded by a draft is unverifiable, not released', async () => {
    const draft = await handover(`handover/dossiers/${superseded.dossier.id}/revisions`, {
      title: 'Synthetic successor issue', intendedUse: 'Delivery documentation', excludedPlaceIds: [],
      supersedesId: superseded.revision.id,
    });
    t.assert.equal(draft.status, 'draft');
    const payload = await areas();
    // The last issued perimeter is still listed: hiding it would be silence.
    const [area] = byRef(payload, placeSuperseded.id);
    t.assert.equal(area.state, 'not_released');
    t.assert.equal(area.reason, 'unverifiable');
    t.assert.equal(area.effective_state, 'unverifiable');
    t.assert.equal(area.basis, 'revision_not_current');
    t.assert.equal(area.revision_number, 1);
    t.assert.equal(payload.counts.released_for_defined_use, 1);
  });

  await t.test('R01: a denied module exposes neither the area nor a count of it', async () => {
    const denied = checked(t, await send('handover/areas', { cookie: cookies.viewer }), 200);
    t.assert.deepEqual(byRef(denied, document.id), []);
    t.assert.doesNotMatch(JSON.stringify(denied), /synthetic-evidence\.pdf/);
    // The viewer keeps the HSE module by default: the references it loses here
    // are the task document (denied module) and the two HSE evidence files
    // (reserved to the HSE read roles, checked in the next subtest).
    t.assert.equal(denied.counts.total, 7);
    t.assert.equal(fourStates.reduce((sum, state) => sum + denied.counts[state], 0), denied.counts.total);
    // The other areas are untouched for the same caller.
    t.assert.equal(denied.areas.filter(area => area.kind === 'place').length, 6);
    // A caller who may read the module keeps the row and the label.
    const allowed = checked(t, await send('handover/areas', { cookie: cookies.verifier }), 200);
    t.assert.equal(byRef(allowed, document.id)[0].label, 'synthetic-evidence.pdf');
    t.assert.equal(allowed.counts.total, 10);
  });

  // R01: module access alone does not authorise an HSE reference. The area is
  // omitted exactly as the dossier revision and the attachment endpoints omit it.
  await t.test('R01: HSE evidence is omitted for a viewer the attachments also exclude', async () => {
    const hseRow = async cookie => checked(t, await send('handover/areas', { cookie }), 200);
    const viewerPayload = await hseRow(cookies.viewer);
    for (const evidence of [eventEvidence, inspectionEvidence]) {
      t.assert.deepEqual(byRef(viewerPayload, evidence.id), []);
    }
    const wire = JSON.stringify(viewerPayload);
    t.assert.doesNotMatch(wire, /synthetic-hse-event-evidence\.pdf/);
    t.assert.doesNotMatch(wire, /synthetic-hse-inspection-evidence\.pdf/);
    // The viewer has the HSE module, so the omission is the attachment role and
    // not a module denial: the same area is listed for an HSE reader.
    for (const role of ['owner', 'verifier']) {
      const payload = await hseRow(cookies[role]);
      t.assert.equal(byRef(payload, eventEvidence.id)[0].label, 'synthetic-hse-event-evidence.pdf');
      t.assert.equal(byRef(payload, eventEvidence.id)[0].kind, 'evidence');
      t.assert.equal(byRef(payload, inspectionEvidence.id)[0].label, 'synthetic-hse-inspection-evidence.pdf');
      t.assert.equal(byRef(payload, inspectionEvidence.id)[0].kind, 'evidence');
      t.assert.equal(payload.counts.total, 10);
      t.assert.equal(fourStates.reduce((sum, state) => sum + payload.counts[state], 0), payload.counts.total);
    }
    // A denied module still hides an HSE reference an HSE reader would keep.
    await db.run(`INSERT INTO member_module_access (id, site_id, user_id, module, allowed, created_at, updated_at)
      VALUES (?, ?, ?, 'hse', FALSE, ?, ?)`, randomUUID(), site.id, users.verifier.id, start, start);
    await refreshSessions();
    const denied = checked(t, await send('handover/areas', { cookie: cookies.verifier }), 200);
    t.assert.deepEqual(byRef(denied, eventEvidence.id), []);
    t.assert.deepEqual(byRef(denied, inspectionEvidence.id), []);
    t.assert.doesNotMatch(JSON.stringify(denied), /synthetic-hse-(event|inspection)-evidence\.pdf/);
    // The verifier keeps the task document: only the two HSE refs are gone.
    t.assert.equal(denied.counts.total, 8);
    await db.run('DELETE FROM member_module_access WHERE site_id = ? AND user_id = ? AND module = ?',
      site.id, users.verifier.id, 'hse');
    await refreshSessions();
  });

  await t.test('UX01: areas and states stay inside the site', async () => {
    const otherPlace = await newPlace('Other site room', other.id);
    const otherDossier = await handover('handover/dossiers', { title: 'Other site dossier' }, { siteId: other.id });
    const otherRevision = await handover(`handover/dossiers/${otherDossier.id}/revisions`,
      { title: 'Other site issue', intendedUse: 'Delivery documentation', excludedPlaceIds: [] }, { siteId: other.id });
    await handover(`handover/dossiers/${otherDossier.id}/revisions/${otherRevision.id}/refs`,
      { refKind: 'place', refId: otherPlace.id }, { siteId: other.id });
    await handover(`handover/dossiers/${otherDossier.id}/revisions/${otherRevision.id}/publish`, undefined, { siteId: other.id });

    const own = await areas();
    t.assert.doesNotMatch(JSON.stringify(own), /Other site room/);
    t.assert.equal(own.counts.total, 10);
    const foreign = checked(t, await send('handover/areas', { siteId: other.id }), 200);
    t.assert.equal(foreign.site_id, other.id);
    t.assert.equal(foreign.counts.total, 1);
    t.assert.equal(foreign.areas[0].label, 'Other site room');
    // A site the caller is not a member of is answered like a site that does
    // not exist (F-22), not emptied.
    checked(t, await send('handover/areas', { siteId: third.id }), 404, 'SITE_NOT_FOUND');
    // An unknown identity cannot read the view at all.
    const anonymous = await request(`/api/sites/${site.id}/handover/areas`);
    t.assert.equal(anonymous.status, 401);
    t.assert.equal(anonymous.body.code, 'AUTH_REQUIRED');
    // A malformed site is a validation error, not a cross-site read.
    checked(t, await send('handover/areas', { siteId: 'not-a-uuid' }), 400, 'VALIDATION_ERROR');
  });
});
