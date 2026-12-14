import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { createServer } from '../server/http.mjs';
import { migrate } from '../server/migrations/index.mjs';
import { createSite } from '../server/repository.mjs';
import { translatePlaceholders } from '../server/storage/pg.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';
import { isPg, openSqliteTestDb, openTestDb } from './helpers/db.mjs';

const PASSWORD = 'Synthetic-test-password!';
const start = '2030-02-01T09:00:00.000Z';
const attestedAt = '2030-02-01T10:00:00.000Z';
const decidedAt = '2030-02-01T11:00:00.000Z';
const end = '2030-02-02T12:00:00.000Z';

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

// C-08 keeps the release decision distinct from the dossier status. H01 checks
// that a restricted release is refused as a whole, H02 that it depends on the
// current published revision with its C-07 attestations, H08 that the perimeter
// and the audience are verified against the dossier and the site membership.
for (const driver of ['sqlite', 'pg']) test(`handover release decisions ${driver === 'pg' && !isPg ? 'PGlite' : driver}`, async t => {
  const db = await database(t, driver);
  t.mock.timers.enable({ apis: ['Date'], now: new Date(start) });
  const site = await createSite(db, { code: `RELEASE-${randomUUID().slice(0, 8)}`, name: 'Synthetic release site' });
  const other = await createSite(db, { code: `OTHER-${randomUUID().slice(0, 8)}`, name: 'Other release site' });
  const { users, cookies } = await authFixture(db, site);
  await db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'owner')", other.id, users.owner.id);
  for (const role of ['editor', 'verifier', 'viewer']) {
    await db.run(`INSERT INTO member_module_access (id, site_id, user_id, module, allowed, created_at, updated_at)
      VALUES (?, ?, ?, 'registry', TRUE, ?, ?)`, randomUUID(), site.id, users[role].id, start, start);
  }
  const server = createServer(db);
  t.after(() => server.close());
  const request = requestListener(server);
  const send = (path, { method = 'GET', body, cookie = cookies.owner, key, siteId = site.id } = {}) =>
    request(`/api/sites/${siteId}/${path}`, { method, body, cookie, headers: key ? { 'idempotency-key': key } : {} });
  const reason = 'Synthetic release fixture';
  const create = async (path, body, options = {}) =>
    checked(t, await send(path, { method: 'POST', body: { reason, ...body }, ...options }), 201);
  const handover = async (path, body, options = {}) =>
    checked(t, await send(path, { method: 'POST', body, ...options }), 201);
  // Reauthentication rotates the session bearer: keep the replacement cookie,
  // because the one that confirmed the password stops working immediately.
  const reauth = async cookie => {
    const response = await request('/api/auth/reauthenticate', {
      method: 'POST', cookie, body: { password: PASSWORD },
    });
    const setCookie = response.headers['set-cookie'];
    return { status: response.status, body: response.body, cookie: setCookie ? setCookie.split(';')[0] : null };
  };
  const rotate = async role => {
    const result = await reauth(cookies[role]);
    checked(t, result, 200);
    cookies[role] = result.cookie;
    return result;
  };

  const place = checked(t, await request('/api/places', { method: 'POST', cookie: cookies.owner,
    body: { siteId: site.id, kind: 'room', name: 'Synthetic release room' } }), 201);
  const person = await create('people', { name: 'Example decision maker' });
  await create('account-links', { personId: person.id, accountId: users.owner.id });
  const grant = await create('authority-roles', { personId: person.id, role: 'verifier', validFrom: start, validTo: end });

  const releasesPath = dossierId => `handover/dossiers/${dossierId}/releases`;
  const decide = (dossierId, body, options = {}) => send(releasesPath(dossierId), { method: 'POST', body, ...options });
  const prepare = async (title, { requiredSignatories } = {}) => {
    const dossier = await handover('handover/dossiers', { title });
    const revision = await handover(`handover/dossiers/${dossier.id}/revisions`,
      { title: 'Synthetic issue', intendedUse: 'Delivery documentation', excludedPlaceIds: [] });
    await handover(`handover/dossiers/${dossier.id}/revisions/${revision.id}/refs`, { refKind: 'place', refId: place.id });
    const published = await handover(`handover/dossiers/${dossier.id}/revisions/${revision.id}/publish`, undefined);
    if (requiredSignatories) {
      checked(t, await send(`handover/dossiers/${dossier.id}/revisions/${revision.id}/attestation-requirement`,
        { method: 'PUT', body: { requiredSignatories } }), 200);
    }
    await rotate('owner');
    const attestations = checked(t, await send(`handover/dossiers/${dossier.id}/revisions/${revision.id}/attestations`, {
      method: 'POST', key: randomUUID(), body: { authorityRoleId: grant.id, text: 'Synthetic delivery confirmed.',
        revisionContentHash: published.content_hash },
    }), 201);
    return { dossier, revision: published, attestations };
  };
  const restricted = (revision, overrides = {}) => ({
    outcome: 'released_with_restrictions', revisionId: revision.id,
    conditions: 'Delivery allowed only with supervision.',
    measures: 'Supervision by the site manager and a daily punch-list check.',
    scope: [{ kind: 'place', id: place.id }],
    users: [{ role: 'verifier' }],
    validity: { until: '2030-12-31' },
    residualActions: [{ action: 'Close the outstanding punch list', responsibleUserId: users.owner.id }],
    ...overrides,
  });

  t.mock.timers.setTime(Date.parse(attestedAt));

  await t.test('H01: an incomplete restricted release is refused and stores nothing', async () => {
    const prepared = await prepare('Synthetic restricted dossier');
    t.mock.timers.setTime(Date.parse(decidedAt));
    const base = restricted(prepared.revision);
    for (const [label, body] of [
      ['conditions', { ...base, conditions: null }],
      ['measures', { ...base, measures: '   ' }],
      ['scope', { ...base, scope: [] }],
      ['users', { ...base, users: [] }],
      ['validity', { ...base, validity: null }],
      ['residualActions', { ...base, residualActions: [] }],
    ]) {
      const refused = checked(t, await decide(prepared.dossier.id, body), 400, 'incomplete_restrictions');
      t.assert.match(refused.error, new RegExp(label));
    }
    checked(t, await decide(prepared.dossier.id, { ...base, residualActions: [{ action: 'Unassigned action' }] }),
      400, 'VALIDATION_ERROR');
    // A perimeter with an empty array is incomplete, not a valid empty scope.
    checked(t, await decide(prepared.dossier.id, { ...base, scope: [], validity: { indefinite: true } }),
      400, 'incomplete_restrictions');
    t.assert.equal(Number((await db.get('SELECT COUNT(*) AS count FROM release_decisions WHERE dossier_id = ?',
      prepared.dossier.id)).count), 0);
    t.assert.equal(Number((await db.get(`SELECT COUNT(*) AS count FROM audit_events
      WHERE entity_type = 'handover_release'`)).count), 0);
  });

  await t.test('F3: an impossible calendar date is refused as a validation error', async () => {
    const prepared = await prepare('Synthetic invalid date dossier');
    t.mock.timers.setTime(Date.parse(decidedAt));
    for (const until of ['2030-13-01', '2030-00-10', '2030-02-30', '2030-12-32']) {
      const response = await decide(prepared.dossier.id,
        restricted(prepared.revision, { validity: { until } }));
      t.assert.equal(response.status, 400, `${until}: ${JSON.stringify(response.body)}`);
      t.assert.equal(response.body.code, 'VALIDATION_ERROR');
      t.assert.match(response.body.error, /valid YYYY-MM-DD date/);
    }
    t.assert.equal(Number((await db.get('SELECT COUNT(*) AS count FROM release_decisions WHERE dossier_id = ?',
      prepared.dossier.id)).count), 0);
  });

  await t.test('H02: the decision requires the current published revision with valid attestations', async () => {
    const unattested = await handover('handover/dossiers', { title: 'Synthetic unattested dossier' });
    const revision = await handover(`handover/dossiers/${unattested.id}/revisions`,
      { title: 'Unattested issue', intendedUse: 'Delivery', excludedPlaceIds: [] });
    const published = await handover(`handover/dossiers/${unattested.id}/revisions/${revision.id}/publish`, undefined);
    t.mock.timers.setTime(Date.parse(decidedAt));
    checked(t, await decide(unattested.id, { outcome: 'not_released', revisionId: published.id }),
      409, 'invalid_attestations');
    const draft = await handover(`handover/dossiers/${unattested.id}/revisions`,
      { title: 'Draft issue', intendedUse: 'Delivery', excludedPlaceIds: [], supersedesId: published.id });
    checked(t, await decide(unattested.id, { outcome: 'released_for_defined_use', revisionId: draft.id }),
      409, 'invalid_attestations');

    // Two required signatories and one recorded attestation leave the set incomplete.
    const partial = await prepare('Synthetic partial attestation dossier', { requiredSignatories: 2 });
    checked(t, await decide(partial.dossier.id, { outcome: 'not_released', revisionId: partial.revision.id }),
      409, 'invalid_attestations');

    // A superseded revision keeps historical attestations but cannot be released.
    const superseded = await prepare('Synthetic superseded dossier');
    await handover(`handover/dossiers/${superseded.dossier.id}/revisions/${superseded.revision.id}/supersede`, {});
    checked(t, await decide(superseded.dossier.id, { outcome: 'not_released', revisionId: superseded.revision.id }),
      409, 'invalid_attestations');
    t.assert.equal(Number((await db.get('SELECT COUNT(*) AS count FROM release_decisions WHERE dossier_id = ?',
      superseded.dossier.id)).count), 0);
  });

  await t.test('H08: a wrong perimeter and an unauthorised role or user are refused', async () => {
    const prepared = await prepare('Synthetic perimeter dossier');
    t.mock.timers.setTime(Date.parse(decidedAt));
    const base = restricted(prepared.revision);
    checked(t, await decide(prepared.dossier.id, { ...base, scope: [{ kind: 'place', id: randomUUID() }] }),
      422, 'invalid_perimeter');
    // A second place exists on the site but is not part of this revision.
    const secondPlace = checked(t, await request('/api/places', { method: 'POST', cookie: cookies.owner,
      body: { siteId: site.id, kind: 'room', name: 'Synthetic second room' } }), 201);
    checked(t, await decide(prepared.dossier.id, { ...base, scope: [{ kind: 'place', id: secondPlace.id }] }),
      422, 'invalid_perimeter');
    checked(t, await decide(prepared.dossier.id, { ...base, scope: [{ kind: 'unknown', id: place.id }] }),
      422, 'invalid_perimeter');
    checked(t, await decide(prepared.dossier.id, { ...base, users: [{ role: 'guest' }] }), 403, 'unauthorized_role');
    checked(t, await decide(prepared.dossier.id, { ...base, users: [{ role: 'demo_user' }] }), 403, 'unauthorized_role');
    checked(t, await decide(prepared.dossier.id, { ...base, users: [{ userId: randomUUID() }] }), 403, 'unauthorized_role');
    // One member is authorised, the unknown account is not.
    checked(t, await decide(prepared.dossier.id, { ...base, users: [{ userId: users.editor.id }, { userId: randomUUID() }] }),
      403, 'unauthorized_role');

    // A revision of another site is reported as a cross-site reference.
    const foreignDossier = checked(t, await request(`/api/sites/${other.id}/handover/dossiers`, { method: 'POST',
      cookie: cookies.owner, body: { title: 'Other site dossier' } }), 201);
    const foreignRevision = checked(t, await request(`/api/sites/${other.id}/handover/dossiers/${foreignDossier.id}/revisions`,
      { method: 'POST', cookie: cookies.owner, body: { title: 'Other issue', intendedUse: 'Delivery', excludedPlaceIds: [] } }), 201);
    checked(t, await decide(prepared.dossier.id, { ...base, revisionId: foreignRevision.id }), 422, 'CROSS_SITE_REFERENCE');
    t.assert.equal(Number((await db.get('SELECT COUNT(*) AS count FROM release_decisions WHERE dossier_id = ?',
      prepared.dossier.id)).count), 0);
  });

  await t.test('records all three outcomes explicitly with the decision basis in the audit trail', async () => {
    const prepared = await prepare('Synthetic outcome dossier');
    const before = await send(`handover/dossiers/${prepared.dossier.id}`);
    const dossierBefore = checked(t, before, 200);
    t.mock.timers.setTime(Date.parse(decidedAt));
    const notReleased = checked(t, await decide(prepared.dossier.id,
      { outcome: 'not_released', revisionId: prepared.revision.id, conditions: 'Outstanding safety findings.' }), 201);
    t.assert.equal(notReleased.outcome, 'not_released');
    t.assert.equal(notReleased.validity, null);
    t.assert.equal(notReleased.decided_by_id, users.owner.id);
    t.assert.equal(notReleased.revision_number, 1);
    t.assert.equal(notReleased.revision_content_hash, prepared.revision.content_hash);

    t.mock.timers.setTime(Date.parse(decidedAt) + 60 * 1000);
    const definedUse = checked(t, await decide(prepared.dossier.id,
      { outcome: 'released_for_defined_use', revisionId: prepared.revision.id,
        scope: [{ kind: 'place', id: place.id }], users: [{ role: 'viewer' }] }), 201);
    t.assert.equal(definedUse.outcome, 'released_for_defined_use');
    t.assert.deepEqual(definedUse.scope, [{ kind: 'place', id: place.id }]);

    t.mock.timers.setTime(Date.parse(decidedAt) + 2 * 60 * 1000);
    const restrictedDecision = checked(t, await decide(prepared.dossier.id, restricted(prepared.revision)), 201);
    t.assert.deepEqual(restrictedDecision.validity, { until: '2030-12-31' });
    t.assert.deepEqual(restrictedDecision.users, [{ role: 'verifier' }]);
    t.assert.equal(restrictedDecision.residual_actions[0].responsibleUserId, users.owner.id);

    t.mock.timers.setTime(Date.parse(decidedAt) + 3 * 60 * 1000);
    const indefinite = checked(t, await decide(prepared.dossier.id,
      restricted(prepared.revision, { validity: { indefinite: true } })), 201);
    t.assert.deepEqual(indefinite.validity, { indefinite: true });

    const list = checked(t, await send(releasesPath(prepared.dossier.id)), 200);
    t.assert.deepEqual(list.decisions.map(row => row.outcome),
      ['released_with_restrictions', 'released_with_restrictions', 'released_for_defined_use', 'not_released']);
    t.assert.equal(list.latest.id, indefinite.id);
    const latest = checked(t, await send(`${releasesPath(prepared.dossier.id)}/latest`), 200);
    t.assert.equal(latest.id, indefinite.id);

    for (const decision of [notReleased, definedUse, restrictedDecision, indefinite]) {
      const audit = await db.get(`SELECT * FROM audit_events WHERE site_id = ? AND entity_type = 'handover_release'
        AND entity_id = ?`, site.id, decision.id);
      t.assert.equal(audit.action, 'create');
      const changes = JSON.parse(audit.changes);
      t.assert.equal(changes.outcome, decision.outcome);
      t.assert.equal(changes.attestations.count, 1);
      t.assert.deepEqual(changes.attestations.ids, prepared.attestations.attestations.map(row => row.id));
    }
    t.assert.equal((await db.all('SELECT * FROM release_decisions WHERE site_id = ?', site.id)).length, 4);

    // No automatic promotion: the dossier and its revision keep their own status.
    const dossierAfter = checked(t, await send(`handover/dossiers/${prepared.dossier.id}`), 200);
    t.assert.equal(dossierAfter.current_revision_id, dossierBefore.current_revision_id);
    t.assert.equal(dossierAfter.revisions.find(row => row.id === prepared.revision.id).status, 'published');
    t.assert.equal(Number((await db.get('SELECT COUNT(*) AS count FROM handover_attestations WHERE revision_id = ?',
      prepared.revision.id)).count), 1);
  });

  await t.test('reads follow the handover reader roles and writes the handover writer roles', async () => {
    const prepared = await prepare('Synthetic permission dossier');
    t.mock.timers.setTime(Date.parse(decidedAt));
    checked(t, await decide(prepared.dossier.id, restricted(prepared.revision), { cookie: cookies.viewer }),
      403, 'FORBIDDEN');
    checked(t, await decide(prepared.dossier.id, { outcome: 'not_released', revisionId: prepared.revision.id },
      { cookie: cookies.editor }), 201);
    checked(t, await send(releasesPath(prepared.dossier.id), { cookie: cookies.viewer }), 200);
    checked(t, await send(`${releasesPath(prepared.dossier.id)}/latest`, { cookie: cookies.viewer }), 200);
    const empty = await prepare('Synthetic undecided dossier');
    checked(t, await send(`${releasesPath(empty.dossier.id)}/latest`), 404, 'RELEASE_DECISION_NOT_FOUND');
    // A dossier addressed through another site is a cross-site reference.
    checked(t, await decide(prepared.dossier.id, { outcome: 'not_released', revisionId: prepared.revision.id },
      { siteId: other.id }), 422, 'CROSS_SITE_REFERENCE');
    checked(t, await send(releasesPath(empty.dossier.id), { cookie: cookies.owner, siteId: other.id }),
      422, 'CROSS_SITE_REFERENCE');
    // Unknown outcomes and unsupported fields are validation errors, not silent defaults.
    checked(t, await decide(prepared.dossier.id, { outcome: 'promoted', revisionId: prepared.revision.id }),
      400, 'VALIDATION_ERROR');
    checked(t, await decide(prepared.dossier.id, { outcome: 'not_released', revisionId: prepared.revision.id,
      promotion: true }), 400, 'VALIDATION_ERROR');
  });

  await t.test('release decisions and their audit events are append-only', async () => {
    const row = await db.get('SELECT * FROM release_decisions WHERE site_id = ? LIMIT 1', site.id);
    await t.assert.rejects(db.run(`UPDATE release_decisions SET outcome = 'not_released' WHERE id = ?`, row.id),
      /append-only/i);
    await t.assert.rejects(db.run('DELETE FROM release_decisions WHERE id = ?', row.id), /append-only/i);
    const audit = await db.all(`SELECT * FROM audit_events WHERE entity_type = 'handover_release' AND entity_id = ?`,
      row.id);
    t.assert.equal(audit.length, 1);
    t.assert.equal((await db.get('SELECT outcome FROM release_decisions WHERE id = ?', row.id)).outcome, row.outcome);
  });
});
