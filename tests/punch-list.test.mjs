import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { createServer } from '../server/http.mjs';
import { migrate } from '../server/migrations/index.mjs';
import { createSite, transitionTask } from '../server/repository.mjs';
import {
  createPunchItem, punchCountsByArea, punchExceptionCounts, recordPunchItemEvent, updatePunchItem,
} from '../server/punch-list.mjs';
import { translatePlaceholders } from '../server/storage/pg.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';
import { isPg, openSqliteTestDb, openTestDb } from './helpers/db.mjs';

const start = '2030-02-01T09:00:00.000Z';
const end = '2031-12-31T12:00:00.000Z';
const at = start;
const PASSWORD = 'Synthetic-test-password!';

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

for (const driver of ['sqlite', 'pg']) test(`punch list ${driver === 'pg' && !isPg ? 'PGlite' : driver}`, async t => {
  const db = await database(t, driver);
  t.mock.timers.enable({ apis: ['Date'], now: new Date(start) });
  const auth = await authFixture(db);
  const server = createServer(db);
  t.after(() => server.close());
  const request = requestListener(server);

  const call = (method, path, { as = 'owner', body, headers = {}, cookie } = {}) =>
    request(path, { method, body, headers, cookie: cookie ?? auth.cookies[as] });
  const siteCall = (site, method, path, { as = 'owner', body, headers = {}, cookie } = {}) =>
    request(`/api/sites/${site.id}/${path}`, { method, body, headers, cookie: cookie ?? auth.cookies[as] });

  const grant = (site, userId, module = 'quality', allowed = true) => db.run(`INSERT INTO member_module_access
    (id, site_id, user_id, module, allowed, created_at, updated_at)
    VALUES (?, ?, ?, ?, ${allowed ? 'TRUE' : 'FALSE'}, ?, ?)`,
  randomUUID(), site.id, userId, module, at, at);

  const newSite = async label => {
    const site = await createSite(db, { code: randomUUID(), name: `Synthetic punch ${label}` });
    for (const role of ['owner', 'editor', 'verifier', 'viewer']) {
      await db.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)',
        site.id, auth.users[role].id, role);
    }
    for (const role of ['editor', 'verifier', 'viewer']) await grant(site, auth.users[role].id);
    return site;
  };

  const place = async (site, name = 'Synthetic punch room') => {
    const id = randomUUID();
    await db.run(`INSERT INTO places (id, site_id, kind, name, created_at, updated_at, created_by)
      VALUES (?, ?, 'room', ?, ?, ?, ?)`, id, site.id, name, at, at, auth.users.owner.id);
    return id;
  };
  const asset = async (site, tag = 'PUNCH-ASSET') => {
    const id = randomUUID();
    await db.run(`INSERT INTO assets (id, site_id, tag, name, category, status, created_at, updated_at)
      VALUES (?, ?, ?, 'Synthetic punch asset', 'equipment', 'planned', ?, ?)`,
    id, site.id, `${tag}-${randomUUID().slice(0, 6)}`, at, at);
    return id;
  };
  const team = async (site, name = 'Synthetic punch team') => {
    const id = randomUUID();
    await db.run(`INSERT INTO registry_teams (id, site_id, name, search_name, created_at, created_by)
      VALUES (?, ?, ?, ?, ?, ?)`, id, site.id, name, name.toLowerCase(), at, auth.users.owner.id);
    return id;
  };
  const company = async (site, name = 'Synthetic punch company') => {
    const id = randomUUID();
    await db.run(`INSERT INTO registry_companies (id, site_id, name, search_name, created_at, created_by)
      VALUES (?, ?, ?, ?, ?, ?)`, id, site.id, name, name.toLowerCase(), at, auth.users.owner.id);
    return id;
  };

  const punchInput = (site, input = {}) => {
    const body = {
      site_id: site.id,
      title: 'Synthetic punch item',
      description: 'Synthetic localised leftover',
      severity: 'blocking',
      ...input,
    };
    return body;
  };
  const createPunch = (site, input, as = 'editor') =>
    call('POST', '/api/quality/punch-items', { as, body: punchInput(site, input) });
  const createOk = async (site, input, as = 'editor') =>
    checked(t, await createPunch(site, input, as), 201);
  const detail = (item, as = 'viewer') =>
    call('GET', `/api/quality/punch-items/${item.id}`, { as });
  const event = (item, name, overrides = {}, as = 'owner') =>
    call('POST', `/api/quality/punch-items/${item.id}/events`, {
      as, body: { event: name, version: item.version, ...overrides },
    });
  const resolveItem = async (item, as = 'editor') => checked(t, await event(item, 'resolved', {
    resolution_note: 'Synthetic resolution complete',
  }, as), 200);
  const verifyItem = async (item, as = 'owner') => checked(t, await event(item, 'verified', {}, as), 200);
  const closeItem = async (item, as = 'owner') => checked(t, await event(item, 'closed', {}, as), 200);
  const auditRows = site => db.all(`SELECT * FROM audit_events
    WHERE site_id = ? AND entity_type = 'punch_item' ORDER BY at, id`, site.id);
  const releaseAuditRows = site => db.all(`SELECT * FROM audit_events
    WHERE site_id = ? AND entity_type = 'handover_release' ORDER BY at, id`, site.id);
  const decisionCount = async (site, dossierId) => Number((await db.get(
    'SELECT COUNT(*) AS total FROM release_decisions WHERE site_id = ? AND dossier_id = ?', site.id, dossierId)).total);

  const rotatedOwner = async () => {
    const response = await request('/api/auth/reauthenticate', {
      method: 'POST', cookie: auth.cookies.owner, body: { password: PASSWORD },
    });
    checked(t, response, 200);
    auth.cookies.owner = response.headers['set-cookie'].split(';')[0];
  };

  const authorityBySite = new Map();
  const authority = async site => {
    if (authorityBySite.has(site.id)) return authorityBySite.get(site.id);
    const reason = 'Synthetic punch authority fixture';
    const person = checked(t, await siteCall(site, 'POST', 'people',
      { body: { name: 'Example punch authority', reason } }), 201);
    checked(t, await siteCall(site, 'POST', 'account-links',
      { body: { personId: person.id, accountId: auth.users.owner.id, reason } }), 201);
    const authority = checked(t, await siteCall(site, 'POST', 'authority-roles', {
      body: { personId: person.id, role: 'verifier', validFrom: start, validTo: end, reason },
    }), 201);
    authorityBySite.set(site.id, authority);
    return authority;
  };

  const prepareDossier = async (site, title, refs) => {
    const grantRow = await authority(site);
    const dossier = checked(t, await siteCall(site, 'POST', 'handover/dossiers', { body: { title } }), 201);
    const revision = checked(t, await siteCall(site, 'POST', `handover/dossiers/${dossier.id}/revisions`, {
      body: { title: 'Synthetic punch issue', intendedUse: 'Delivery documentation', excludedPlaceIds: [] },
    }), 201);
    for (const ref of refs) {
      checked(t, await siteCall(site, 'POST',
        `handover/dossiers/${dossier.id}/revisions/${revision.id}/refs`, { body: ref }), 201);
    }
    const published = checked(t, await siteCall(site, 'POST',
      `handover/dossiers/${dossier.id}/revisions/${revision.id}/publish`), 201);
    await rotatedOwner();
    checked(t, await siteCall(site, 'POST',
      `handover/dossiers/${dossier.id}/revisions/${revision.id}/attestations`, {
        headers: { 'idempotency-key': randomUUID() },
        body: {
          authorityRoleId: grantRow.id, text: 'Synthetic delivery confirmed.',
          revisionContentHash: published.content_hash,
        },
      }), 201);
    return { dossier, revision: published };
  };
  const decide = (site, dossierId, body) =>
    siteCall(site, 'POST', `handover/dossiers/${dossierId}/releases`, { body });
  const restrictedBody = (site, revisionId, placeId) => ({
    outcome: 'released_with_restrictions', revisionId,
    conditions: 'Delivery allowed only with supervision.',
    measures: 'Supervision by the site manager and a daily punch-list check.',
    scope: [{ kind: 'place', id: placeId }],
    users: [{ role: 'verifier' }],
    validity: { until: '2030-12-31' },
    residualActions: [{ action: 'Close the outstanding punch list', responsibleUserId: auth.users.owner.id }],
  });
  const definedBody = revisionId => ({ outcome: 'released_for_defined_use', revisionId });

  await t.test('independent verification and closure rules are enforced', async () => {
    const site = await newSite('lifecycle');
    const placeId = await place(site), teamId = await team(site);
    const created = await createOk(site, { place_id: placeId, responsible_team_id: teamId });
    t.assert.equal(created.status, 'open');
    t.assert.equal(created.version, 1);
    t.assert.equal(created.areaKey, `place:${placeId}`);
    t.assert.equal(created.requestedAt, at);
    t.assert.deepEqual(created.events.map(row => row.event), ['created']);
    t.assert.equal(created.events[0].actorId, auth.users.editor.id);

    const read = checked(t, await detail(created, 'viewer'), 200);
    t.assert.equal(read.id, created.id);
    const listed = checked(t, await call('GET', `/api/quality/punch-items?site_id=${site.id}`, { as: 'viewer' }), 200);
    t.assert.ok(listed.some(item => item.id === created.id));

    const resolved = await resolveItem(created, 'editor');
    t.assert.equal(resolved.status, 'resolved');
    t.assert.equal(resolved.version, 2);
    t.assert.equal(resolved.resolutionNote, 'Synthetic resolution complete');
    t.assert.equal(resolved.resolvedBy, auth.users.editor.id);
    t.assert.equal(resolved.resolvedAt, at);

    const premature = checked(t, await event(resolved, 'closed', {}, 'owner'), 409, 'PUNCH_ITEM_TRANSITION');
    t.assert.match(premature.error, /without verification/);
    const selfVerify = checked(t, await event(resolved, 'verified', {}, 'editor'), 409, 'PUNCH_ITEM_RESOLVER_EXCLUDED');
    t.assert.match(selfVerify.error, /resolver/);
    const noCapability = checked(t, await event(resolved, 'verified', {}, 'viewer'), 403, 'FORBIDDEN');
    t.assert.match(noCapability.error, /Verification permission/);

    const verified = await verifyItem(resolved, 'owner');
    t.assert.equal(verified.status, 'verified');
    t.assert.equal(verified.verifiedBy, auth.users.owner.id);
    const selfClose = checked(t, await event(verified, 'closed', {}, 'editor'), 409, 'PUNCH_ITEM_RESOLVER_EXCLUDED');
    t.assert.match(selfClose.error, /resolver/);
    const closed = await closeItem(verified, 'owner');
    t.assert.equal(closed.status, 'closed');
    t.assert.equal(closed.closedBy, auth.users.owner.id);
    t.assert.equal(closed.closedAt, at);
    t.assert.deepEqual(closed.events.map(row => row.event), ['created', 'resolved', 'verified', 'closed']);
    t.assert.deepEqual(closed.events.map(row => row.actorId), [
      auth.users.editor.id, auth.users.editor.id, auth.users.owner.id, auth.users.owner.id,
    ]);
    t.assert.deepEqual(closed.events.map(row => row.version), [1, 2, 3, 4]);
    const rows = await auditRows(site);
    t.assert.equal(rows.length, 4);
    t.assert.equal(rows.filter(row => row.action === 'create').length, 1);
    t.assert.equal(rows.filter(row => row.action === 'update').length, 3);
    t.assert.ok(rows.every(row => row.entity_id === created.id));

    // The creator is admitted as verifier when a different person resolved.
    const second = await createOk(site, { place_id: placeId, responsible_team_id: teamId });
    const resolvedByOwner = await resolveItem(second, 'owner');
    const creatorVerified = await verifyItem(resolvedByOwner, 'editor');
    t.assert.equal(creatorVerified.status, 'verified');
    t.assert.equal(creatorVerified.verifiedBy, auth.users.editor.id);
    const creatorClosed = await closeItem(creatorVerified, 'editor');
    t.assert.equal(creatorClosed.status, 'closed');
    t.assert.equal(creatorClosed.closedBy, auth.users.editor.id);
  });

  await t.test('verification failure returns to in_progress and rejected is terminal', async () => {
    const site = await newSite('failure');
    const placeId = await place(site), teamId = await team(site);

    const item = await createOk(site, { place_id: placeId, responsible_team_id: teamId });
    const resolved = await resolveItem(item, 'editor');
    checked(t, await event(resolved, 'verification_failed', {}, 'owner'), 400, 'VALIDATION_ERROR');
    checked(t, await event(resolved, 'verification_failed', { note: 'Synthetic failed verification' }, 'editor'),
      409, 'PUNCH_ITEM_RESOLVER_EXCLUDED');
    const failed = checked(t, await event(resolved, 'verification_failed', {
      note: 'Synthetic failed verification',
    }, 'owner'), 200);
    t.assert.equal(failed.status, 'in_progress');
    t.assert.equal(failed.resolvedBy, null);
    t.assert.equal(failed.resolvedAt, null);
    t.assert.equal(failed.resolutionNote, null);
    t.assert.equal(failed.verifiedBy, null);
    t.assert.equal(failed.events.at(-1).event, 'verification_failed');
    t.assert.equal(failed.events.at(-1).note, 'Synthetic failed verification');
    t.assert.equal(failed.events.at(-1).actorId, auth.users.owner.id);

    // The item remains open for a fresh resolution and verification.
    const reResolved = await resolveItem(failed, 'editor');
    t.assert.equal(reResolved.status, 'resolved');
    const reVerified = await verifyItem(reResolved, 'owner');
    t.assert.equal(reVerified.status, 'verified');
    t.assert.equal((await closeItem(reVerified, 'owner')).status, 'closed');

    const rejectedSource = await createOk(site, { place_id: placeId, responsible_team_id: teamId });
    checked(t, await event(rejectedSource, 'rejected', {}, 'owner'), 400, 'VALIDATION_ERROR');
    checked(t, await event(rejectedSource, 'rejected', { note: 'Synthetic rejected item' }, 'viewer'),
      403, 'FORBIDDEN');
    const rejected = checked(t, await event(rejectedSource, 'rejected', {
      note: 'Synthetic rejected item',
    }, 'owner'), 200);
    t.assert.equal(rejected.status, 'rejected');
    t.assert.equal(rejected.rejectedBy, auth.users.owner.id);
    t.assert.equal(rejected.rejectionNote, 'Synthetic rejected item');
    t.assert.equal(rejected.events.at(-1).event, 'rejected');
    for (const [name, overrides] of [
      ['started', {}],
      ['resolved', { resolution_note: 'Synthetic invalid resolution' }],
      ['verified', {}],
      ['closed', {}],
      ['rejected', { note: 'Synthetic repeat rejection' }],
      ['verification_failed', { note: 'Synthetic invalid failure' }],
    ]) {
      checked(t, await event(rejected, name, overrides, 'owner'), 409, 'PUNCH_ITEM_TRANSITION');
    }
    const unchanged = checked(t, await detail(rejected, 'viewer'), 200);
    t.assert.equal(unchanged.status, 'rejected');
    t.assert.equal(unchanged.version, rejected.version);
  });

  await t.test('field edits, downgrade capability and immutable area are enforced', async () => {
    const site = await newSite('edit');
    const placeId = await place(site), teamId = await team(site), companyId = await company(site);
    const created = await createOk(site, { place_id: placeId, responsible_team_id: teamId });

    const invalidBoth = await createPunch(site, {
      place_id: placeId, asset_id: await asset(site), responsible_team_id: teamId,
    });
    checked(t, invalidBoth, 400, 'VALIDATION_ERROR');
    const invalidNone = await createPunch(site, { responsible_team_id: teamId });
    checked(t, invalidNone, 400, 'VALIDATION_ERROR');
    const invalidResponsible = await createPunch(site, {
      place_id: placeId, responsible_team_id: teamId, responsible_company_id: companyId,
    });
    checked(t, invalidResponsible, 400, 'VALIDATION_ERROR');
    const invalidSeverity = await createPunch(site, {
      place_id: placeId, responsible_team_id: teamId, severity: 'critical',
    });
    checked(t, invalidSeverity, 400, 'VALIDATION_ERROR');
    const invalidResponsibleMissing = await createPunch(site, { place_id: placeId });
    checked(t, invalidResponsibleMissing, 400, 'VALIDATION_ERROR');

    const nonWriter = checked(t, await call('PATCH', `/api/quality/punch-items/${created.id}`, {
      as: 'viewer', body: { version: created.version, title: 'Synthetic viewer edit' },
    }), 403, 'FORBIDDEN');
    t.assert.match(nonWriter.error, /role/i);

    const edited = checked(t, await call('PATCH', `/api/quality/punch-items/${created.id}`, {
      as: 'editor',
      body: { version: created.version, title: 'Synthetic corrected punch title',
        description: 'Synthetic corrected description' },
    }), 200);
    t.assert.equal(edited.title, 'Synthetic corrected punch title');
    t.assert.equal(edited.version, 2);

    const stale = checked(t, await call('PATCH', `/api/quality/punch-items/${created.id}`, {
      as: 'editor', body: { version: 1, title: 'Synthetic stale edit' },
    }), 409, 'PUNCH_ITEM_CONFLICT');
    t.assert.match(stale.error, /concurrently/);

    const downgraded = checked(t, await call('PATCH', `/api/quality/punch-items/${created.id}`, {
      as: 'editor', body: { version: edited.version, severity: 'major' },
    }), 200);
    t.assert.equal(downgraded.severity, 'major');
    t.assert.equal(downgraded.version, 3);

    const switched = checked(t, await call('PATCH', `/api/quality/punch-items/${created.id}`, {
      as: 'editor',
      body: { version: downgraded.version, responsible_team_id: null, responsible_company_id: companyId },
    }), 200);
    t.assert.equal(switched.responsibleTeamId, null);
    t.assert.equal(switched.responsibleCompanyId, companyId);

    const areaImmutable = checked(t, await call('PATCH', `/api/quality/punch-items/${created.id}`, {
      as: 'editor', body: { version: switched.version, place_id: null, asset_id: await asset(site) },
    }), 409, 'PUNCH_ITEM_AREA_IMMUTABLE');
    t.assert.match(areaImmutable.error, /immutable/);
    const statusRejected = checked(t, await call('PATCH', `/api/quality/punch-items/${created.id}`, {
      as: 'editor', body: { version: switched.version, status: 'closed' },
    }), 400, 'VALIDATION_ERROR');
    t.assert.match(statusRejected.error, /immutable/);

    const started = checked(t, await event(switched, 'started', {}, 'editor'), 200);
    t.assert.equal(started.status, 'in_progress');
    const lockedEdit = checked(t, await call('PATCH', `/api/quality/punch-items/${created.id}`, {
      as: 'editor', body: { version: started.version, title: 'Synthetic edit in progress' },
    }), 409, 'PUNCH_ITEM_LOCKED');
    t.assert.match(lockedEdit.error, /open/);
    t.assert.ok((await auditRows(site)).length >= 5);
  });

  await t.test('release decision guard blocks non-terminal blocking items but not major/minor or terminal items', async () => {
    const site = await newSite('guard');
    const placeBlocked = await place(site, 'Synthetic blocked room');
    const placeFree = await place(site, 'Synthetic other room');
    const placeRejected = await place(site, 'Synthetic rejected room');
    const placeClosed = await place(site, 'Synthetic closed room');
    const placeGrades = await place(site, 'Synthetic graded room');
    const assetGraded = await asset(site);
    const teamId = await team(site);
    const prepared = await prepareDossier(site, 'Synthetic guarded dossier', [
      { refKind: 'place', refId: placeBlocked },
      { refKind: 'place', refId: placeFree },
    ]);
    const assertBlocked = async body => {
      const beforeDecisions = await decisionCount(site, prepared.dossier.id);
      const beforeAudit = (await releaseAuditRows(site)).length;
      checked(t, await decide(site, prepared.dossier.id, body), 409, 'PUNCH_ITEM_BLOCKING');
      t.assert.equal(await decisionCount(site, prepared.dossier.id), beforeDecisions);
      t.assert.equal((await releaseAuditRows(site)).length, beforeAudit);
    };

    let item = await createOk(site, { place_id: placeBlocked, responsible_team_id: teamId });
    await assertBlocked(restrictedBody(site, prepared.revision.id, placeBlocked));
    await assertBlocked(definedBody(prepared.revision.id));

    // A blocker on another area does not block an explicit perimeter elsewhere.
    const otherArea = checked(t, await decide(site, prepared.dossier.id,
      restrictedBody(site, prepared.revision.id, placeFree)), 201);
    t.assert.equal(otherArea.outcome, 'released_with_restrictions');
    t.assert.equal(otherArea.decision ?? otherArea.outcome, 'released_with_restrictions');

    for (const [name, transition, as] of [
      ['in_progress', () => event(item, 'started', {}, 'editor'), 'editor'],
      ['resolved', () => event(item, 'resolved', { resolution_note: 'Synthetic resolution' }, 'editor'), 'editor'],
      ['verified', () => event(item, 'verified', {}, 'owner'), 'owner'],
    ]) {
      const answer = checked(t, await transition(as), 200);
      t.assert.equal(answer.status, name);
      item = answer;
      await assertBlocked(restrictedBody(site, prepared.revision.id, placeBlocked));
      await assertBlocked(definedBody(prepared.revision.id));
    }

    // Rejected is terminal and stops blocking.
    const rejectedItem = await createOk(site, { place_id: placeRejected, responsible_team_id: teamId });
    const rejected = checked(t, await event(rejectedItem, 'rejected', {
      note: 'Synthetic rejected punch item',
    }, 'owner'), 200);
    t.assert.equal(rejected.status, 'rejected');
    t.assert.equal(rejected.rejectedBy, auth.users.owner.id);
    const rejectedDossier = await prepareDossier(site, 'Synthetic rejected dossier', [
      { refKind: 'place', refId: placeRejected },
    ]);
    checked(t, await decide(site, rejectedDossier.dossier.id, definedBody(rejectedDossier.revision.id)), 201);

    // Closed is terminal too; the restricted outcome also passes afterwards.
    let closedItem = await createOk(site, { place_id: placeClosed, responsible_team_id: teamId });
    closedItem = checked(t, await event(closedItem, 'started', {}, 'editor'), 200);
    closedItem = await resolveItem(closedItem, 'editor');
    closedItem = await verifyItem(closedItem, 'owner');
    closedItem = await closeItem(closedItem, 'owner');
    const closedDossier = await prepareDossier(site, 'Synthetic closed dossier', [
      { refKind: 'place', refId: placeClosed },
    ]);
    checked(t, await decide(site, closedDossier.dossier.id,
      restrictedBody(site, closedDossier.revision.id, placeClosed)), 201);

    // Major and minor never block, on a place or an asset.
    await createOk(site, { place_id: placeGrades, responsible_team_id: teamId, severity: 'major' });
    await createOk(site, { asset_id: assetGraded, responsible_team_id: teamId, severity: 'minor' });
    const gradedDossier = await prepareDossier(site, 'Synthetic graded dossier', [
      { refKind: 'place', refId: placeGrades },
      { refKind: 'asset', refId: assetGraded },
    ]);
    checked(t, await decide(site, gradedDossier.dossier.id, definedBody(gradedDossier.revision.id)), 201);
  });

  await t.test('execution gate blocks with an open blocking item without altering the decision', async () => {
    const site = await newSite('execution');
    const placeId = await place(site, 'Synthetic execution room');
    const placeUnreleased = await place(site, 'Synthetic unreleased room');
    const teamId = await team(site);
    const prepared = await prepareDossier(site, 'Synthetic execution dossier', [
      { refKind: 'place', refId: placeId },
    ]);
    const decision = checked(t, await decide(site, prepared.dossier.id,
      definedBody(prepared.revision.id)), 201);
    const task = checked(t, await call('POST', '/api/tasks', {
      as: 'owner',
      body: { siteId: site.id, title: 'Synthetic gated punch task',
        executor: 'Synthetic punch crew', verifier: 'Synthetic punch reviewer' },
    }), 201);
    const addLink = (dossierId, taskId, scopeRefId) => siteCall(site, 'POST',
      `handover/dossiers/${dossierId}/execution-links`, {
        body: { revisionId: prepared.revision.id, scopeKind: 'place', scopeRefId,
          targetKind: 'task', targetId: taskId, requirement: 'start' },
      });
    checked(t, await addLink(prepared.dossier.id, task.id, placeId), 201);
    const access = (taskId, suffix = '') => siteCall(site, 'GET',
      `handover/execution-access?target_kind=task&target_id=${taskId}&requirement=start${suffix}`);
    const transition = taskId => call('POST', `/api/tasks/${taskId}/transition`, {
      as: 'owner', body: { to: 'in_progress' },
    });

    const allowed = checked(t, await access(task.id), 200);
    t.assert.equal(allowed.allowed, true);
    t.assert.equal(allowed.prerequisites[0].blocked_by_punch, false);

    const decisionsBefore = await db.all(`SELECT * FROM release_decisions
      WHERE site_id = ? AND dossier_id = ? ORDER BY decided_at, id`, site.id, prepared.dossier.id);
    let blocker = await createOk(site, { place_id: placeId, responsible_team_id: teamId });
    const blockedAccess = checked(t, await access(task.id), 409, 'PUNCH_ITEM_BLOCKING');
    t.assert.match(blockedAccess.error, /blocking punch item/i);
    const blockedTransition = checked(t, await transition(task.id), 409, 'PUNCH_ITEM_BLOCKING');
    t.assert.match(blockedTransition.error, /blocking punch item/i);
    t.assert.equal((await db.get('SELECT status FROM tasks WHERE id = ?', task.id)).status, 'todo');
    t.assert.deepEqual(await db.all(`SELECT * FROM release_decisions
      WHERE site_id = ? AND dossier_id = ? ORDER BY decided_at, id`, site.id, prepared.dossier.id), decisionsBefore);
    t.assert.equal(decisionsBefore.length, 1);
    t.assert.equal(decisionsBefore[0].id, decision.id);

    // Closing the item removes the block at the next read; the decision is untouched.
    blocker = await resolveItem(blocker, 'editor');
    blocker = await verifyItem(blocker, 'owner');
    const closed = await closeItem(blocker, 'owner');
    t.assert.equal(closed.status, 'closed');
    const accessAfter = checked(t, await access(task.id), 200);
    t.assert.equal(accessAfter.allowed, true);
    t.assert.equal(accessAfter.prerequisites[0].blocked_by_punch, false);
    checked(t, await transition(task.id), 200);
    t.assert.equal((await db.get('SELECT status FROM tasks WHERE id = ?', task.id)).status, 'in_progress');
    t.assert.deepEqual(await db.all(`SELECT * FROM release_decisions
      WHERE site_id = ? AND dossier_id = ? ORDER BY decided_at, id`, site.id, prepared.dossier.id), decisionsBefore);

    // Refusal order: an area without a valid release reports the release first.
    const unreleased = await prepareDossier(site, 'Synthetic unreleased execution dossier', [
      { refKind: 'place', refId: placeUnreleased },
    ]);
    const secondTask = checked(t, await call('POST', '/api/tasks', {
      as: 'owner',
      body: { siteId: site.id, title: 'Synthetic unreleased punch task',
        executor: 'Synthetic punch crew', verifier: 'Synthetic punch reviewer' },
    }), 201);
    await createOk(site, { place_id: placeUnreleased, responsible_team_id: teamId });
    checked(t, await siteCall(site, 'POST', `handover/dossiers/${unreleased.dossier.id}/execution-links`, {
      body: { revisionId: unreleased.revision.id, scopeKind: 'place', scopeRefId: placeUnreleased,
        targetKind: 'task', targetId: secondTask.id, requirement: 'start' },
    }), 201);
    checked(t, await siteCall(site, 'GET',
      `handover/execution-access?target_kind=task&target_id=${secondTask.id}&requirement=start`),
    409, 'release_prerequisite_not_met');
    checked(t, await transition(secondTask.id), 409, 'release_prerequisite_not_met');
  });

  await t.test('a dependent task verify locks the site before the task row', async () => {
    const site = await newSite('lock order');
    const placeId = await place(site, 'Synthetic lock-order room');
    const prepared = await prepareDossier(site, 'Synthetic lock-order dossier', [
      { refKind: 'place', refId: placeId },
    ]);
    checked(t, await decide(site, prepared.dossier.id, definedBody(prepared.revision.id)), 201);
    const task = checked(t, await call('POST', '/api/tasks', {
      as: 'owner',
      body: { siteId: site.id, title: 'Synthetic lock-order task',
        executor: 'Synthetic punch crew', verifier: 'Synthetic punch reviewer' },
    }), 201);
    checked(t, await call('POST', `/api/tasks/${task.id}/transition`, {
      as: 'owner', body: { to: 'in_progress' },
    }), 200);
    checked(t, await call('POST', `/api/tasks/${task.id}/transition`, {
      as: 'editor', body: { to: 'to_verify', note: 'Synthetic evidence' },
    }), 200);
    checked(t, await siteCall(site, 'POST', `handover/dossiers/${prepared.dossier.id}/execution-links`, {
      body: { revisionId: prepared.revision.id, scopeKind: 'place', scopeRefId: placeId,
        targetKind: 'task', targetId: task.id, requirement: 'verify' },
    }), 201);

    const locks = [];
    const spy = {
      ...db,
      isUniqueViolation: error => db.isUniqueViolation(error),
      transaction: fn => db.transaction(tx => fn({
        ...tx,
        run: async (sql, ...args) => {
          const result = await tx.run(sql, ...args);
          if (/^UPDATE (sites|tasks) SET id = id/.test(sql)) locks.push(sql);
          return result;
        },
      })),
    };
    const closed = await transitionTask(spy, task.id, {
      to: 'closed', waiver: true, reason: 'Synthetic waiver justification', note: 'Synthetic review',
    }, auth.users.owner);
    t.assert.equal(closed.status, 'closed');
    const siteLock = locks.findIndex(sql => sql.startsWith('UPDATE sites SET id = id'));
    const taskLock = locks.findIndex(sql => sql.startsWith('UPDATE tasks SET id = id'));
    t.assert.ok(siteLock >= 0, JSON.stringify(locks));
    t.assert.ok(taskLock >= 0, JSON.stringify(locks));
    t.assert.ok(siteLock < taskLock, JSON.stringify(locks));
  });

  await t.test('role and quality module are rechecked after the site lock', async () => {
    const site = await newSite('recheck');
    const placeId = await place(site, 'Synthetic recheck room');
    const teamId = await team(site);
    const item = await createOk(site, { place_id: placeId, responsible_team_id: teamId });
    const afterLockMutation = (mutationSql, mutationArgs) => ({
      ...db,
      isUniqueViolation: error => db.isUniqueViolation(error),
      transaction: fn => db.transaction(async tx => {
        let mutated = false;
        return fn({
          ...tx,
          run: async (sql, ...args) => {
            const result = await tx.run(sql, ...args);
            if (!mutated && /^UPDATE sites SET id = id WHERE id = \?$/.test(sql)) {
              mutated = true;
              await tx.run(mutationSql, ...mutationArgs);
            }
            return result;
          },
        });
      }),
    });
    const downgrade = afterLockMutation(
      "UPDATE site_members SET role = 'viewer' WHERE site_id = ? AND user_id = ?",
      [site.id, auth.users.editor.id]);
    await assert.rejects(() => createPunchItem(downgrade, punchInput(site, {
      place_id: placeId, responsible_team_id: teamId, title: 'Synthetic revoked create',
    }), auth.users.editor), error => error.status === 403 && error.code === 'FORBIDDEN');
    t.assert.equal(await db.get(`SELECT id FROM punch_items
      WHERE site_id = ? AND title = 'Synthetic revoked create'`, site.id), undefined);

    const updateDowngrade = afterLockMutation(
      "UPDATE site_members SET role = 'viewer' WHERE site_id = ? AND user_id = ?",
      [site.id, auth.users.editor.id]);
    await assert.rejects(() => updatePunchItem(updateDowngrade, item.id, {
      version: item.version, title: 'Synthetic revoked update',
    }, auth.users.editor), error => error.status === 403 && error.code === 'FORBIDDEN');

    const updateModule = afterLockMutation(
      "UPDATE member_module_access SET allowed = FALSE WHERE site_id = ? AND user_id = ? AND module = 'quality'",
      [site.id, auth.users.editor.id]);
    await assert.rejects(() => updatePunchItem(updateModule, item.id, {
      version: item.version, title: 'Synthetic revoked quality update',
    }, auth.users.editor), error => error.status === 403 && error.code === 'MODULE_FORBIDDEN');

    const transitionModule = afterLockMutation(
      "UPDATE member_module_access SET allowed = FALSE WHERE site_id = ? AND user_id = ? AND module = 'quality'",
      [site.id, auth.users.editor.id]);
    await assert.rejects(() => recordPunchItemEvent(transitionModule, item.id, {
      event: 'started', version: item.version,
    }, auth.users.editor), error => error.status === 403 && error.code === 'MODULE_FORBIDDEN');

    const unchanged = checked(t, await detail(item, 'viewer'), 200);
    t.assert.equal(unchanged.title, item.title);
    t.assert.equal(unchanged.status, 'open');
    t.assert.equal(unchanged.version, item.version);
  });

  await t.test('isolation keeps items, readings, counts and decisions inside their site', async () => {
    const siteA = await newSite('isolation A');
    const siteB = await newSite('isolation B');
    const placeA = await place(siteA, 'Synthetic A room');
    const placeB = await place(siteB, 'Synthetic B room');
    const assetB = await asset(siteB);
    const teamA = await team(siteA), teamB = await team(siteB);
    const companyB = await company(siteB);

    const itemA = await createOk(siteA, {
      place_id: placeA, responsible_team_id: teamA, severity: 'major',
    });
    const itemB = await createOk(siteB, {
      place_id: placeB, responsible_team_id: teamB, severity: 'blocking',
    });

    checked(t, await createPunch(siteA, { place_id: placeB, responsible_team_id: teamA }),
      404, 'PUNCH_ITEM_PLACE_NOT_FOUND');
    checked(t, await createPunch(siteA, { asset_id: assetB, responsible_team_id: teamA }),
      404, 'PUNCH_ITEM_ASSET_NOT_FOUND');
    checked(t, await createPunch(siteA, { place_id: placeA, responsible_team_id: teamB }),
      404, 'PUNCH_ITEM_TEAM_NOT_FOUND');
    checked(t, await createPunch(siteA, { place_id: placeA, responsible_company_id: companyB }),
      404, 'PUNCH_ITEM_COMPANY_NOT_FOUND');

    const listA = checked(t, await call('GET', `/api/quality/punch-items?site_id=${siteA.id}`, { as: 'viewer' }), 200);
    t.assert.ok(listA.some(item => item.id === itemA.id));
    t.assert.ok(listA.every(item => item.id !== itemB.id));
    const listB = checked(t, await call('GET', `/api/quality/punch-items?site_id=${siteB.id}`, { as: 'viewer' }), 200);
    t.assert.ok(listB.some(item => item.id === itemB.id));
    t.assert.ok(listB.every(item => item.id !== itemA.id));

    // A decision on A is not blocked by a blocking item on B.
    const dossierA = await prepareDossier(siteA, 'Synthetic isolated dossier', [
      { refKind: 'place', refId: placeA },
    ]);
    checked(t, await decide(siteA, dossierA.dossier.id, definedBody(dossierA.revision.id)), 201);

    // A reader outside the site cannot read or mutate an item by id.
    await db.run('DELETE FROM site_members WHERE site_id = ? AND user_id = ?', siteA.id, auth.users.viewer.id);
    await db.run('DELETE FROM site_members WHERE site_id = ? AND user_id = ?', siteB.id, auth.users.viewer.id);
    checked(t, await detail(itemB), 404, 'PUNCH_ITEM_NOT_FOUND');
    checked(t, await detail(itemA), 404, 'PUNCH_ITEM_NOT_FOUND');
    checked(t, await call('GET', `/api/quality/punch-items/${itemA.id}/events`, { as: 'viewer' }), 404);
    checked(t, await call('PATCH', `/api/quality/punch-items/${itemA.id}`, {
      as: 'viewer', body: { version: itemA.version, title: 'Synthetic outsider' },
    }), 404, 'PUNCH_ITEM_NOT_FOUND');
    checked(t, await event(itemA, 'started', {}, 'viewer'), 404, 'PUNCH_ITEM_NOT_FOUND');
    checked(t, await call('GET', `/api/quality/punch-items?site_id=${siteA.id}`, { as: 'viewer' }),
      403, 'MODULE_FORBIDDEN');

    // The quality module is required for reads and counts even for a member.
    await db.run(`UPDATE member_module_access SET allowed = FALSE
      WHERE site_id = ? AND user_id = ? AND module = 'quality'`, siteB.id, auth.users.viewer.id);
    checked(t, await call('GET', `/api/quality/punch-items?site_id=${siteB.id}`, { as: 'viewer' }),
      403, 'MODULE_FORBIDDEN');
    await assert.rejects(() => punchCountsByArea(db, { siteId: siteB.id }, auth.users.viewer),
      error => error.code === 'MODULE_FORBIDDEN');
  });

  await t.test('counts exclude terminal items, follow the blocking predicate and feed handover areas', async () => {
    const site = await newSite('counts');
    const placeOne = await place(site, 'Synthetic counted room one');
    const placeTwo = await place(site, 'Synthetic counted room two');
    const assetOne = await asset(site);
    const teamId = await team(site);

    // placeOne: blocking open, blocking in_progress, major open, plus one
    // closed blocking and one rejected blocking that must stay out of "open".
    await createOk(site, { place_id: placeOne, responsible_team_id: teamId });
    let inProgress = await createOk(site, { place_id: placeOne, responsible_team_id: teamId });
    inProgress = checked(t, await event(inProgress, 'started', {}, 'editor'), 200);
    await createOk(site, { place_id: placeOne, responsible_team_id: teamId, severity: 'major' });
    const closedSource = await createOk(site, { place_id: placeOne, responsible_team_id: teamId });
    let closedItem = await resolveItem(closedSource, 'editor');
    closedItem = await verifyItem(closedItem, 'owner');
    closedItem = await closeItem(closedItem, 'owner');
    t.assert.equal(closedItem.status, 'closed');
    const rejectedSource = await createOk(site, { place_id: placeOne, responsible_team_id: teamId });
    const rejectedItem = checked(t, await event(rejectedSource, 'rejected', {
      note: 'Synthetic rejected count item',
    }, 'owner'), 200);
    t.assert.equal(rejectedItem.status, 'rejected');

    await createOk(site, { place_id: placeTwo, responsible_team_id: teamId, severity: 'minor' });
    await createOk(site, { asset_id: assetOne, responsible_team_id: teamId });

    const byArea = await punchCountsByArea(db, { siteId: site.id }, auth.users.viewer);
    t.assert.equal(byArea.areas[`place:${placeOne}`].open, 3);
    t.assert.equal(byArea.areas[`place:${placeOne}`].blocking_open, 2);
    t.assert.deepEqual(byArea.areas[`place:${placeOne}`].by_severity, { blocking: 2, major: 1, minor: 0 });
    t.assert.equal(byArea.areas[`place:${placeTwo}`].open, 1);
    t.assert.equal(byArea.areas[`place:${placeTwo}`].blocking_open, 0);
    t.assert.deepEqual(byArea.areas[`place:${placeTwo}`].by_severity, { blocking: 0, major: 0, minor: 1 });
    t.assert.equal(byArea.areas[`asset:${assetOne}`].open, 1);
    t.assert.equal(byArea.areas[`asset:${assetOne}`].blocking_open, 1);

    const exception = await punchExceptionCounts(db, { siteId: site.id }, auth.users.viewer);
    t.assert.equal(exception.total, 7);
    t.assert.equal(exception.open, 5);
    t.assert.equal(exception.terminal, 2);
    t.assert.equal(exception.blocking_open, 3);
    t.assert.deepEqual(exception.by_severity, { blocking: 3, major: 1, minor: 1 });
    t.assert.deepEqual(exception.by_status, {
      open: 4, in_progress: 1, resolved: 0, verified: 0, closed: 1, rejected: 1,
    });
    t.assert.equal(exception.areas[`place:${placeOne}`].open, 3);

    const dossier = await prepareDossier(site, 'Synthetic counted dossier', [
      { refKind: 'place', refId: placeOne },
      { refKind: 'place', refId: placeTwo },
      { refKind: 'asset', refId: assetOne },
    ]);
    t.assert.ok(dossier.dossier.id);
    const areas = checked(t, await siteCall(site, 'GET', 'handover/areas'), 200);
    const areaByRef = id => areas.areas.find(area => area.ref_id === id);
    t.assert.deepEqual(areaByRef(placeOne).punch, {
      open: 3, blocking_open: 2, by_severity: { blocking: 2, major: 1, minor: 0 },
    });
    t.assert.equal(areaByRef(placeOne).blocked_by_punch, true);
    t.assert.deepEqual(areaByRef(placeTwo).punch, {
      open: 1, blocking_open: 0, by_severity: { blocking: 0, major: 0, minor: 1 },
    });
    t.assert.equal(areaByRef(placeTwo).blocked_by_punch, false);
    t.assert.equal(areaByRef(assetOne).blocked_by_punch, true);
    t.assert.deepEqual(Object.keys(areas.counts).sort(), [
      'not_released', 'released_for_defined_use', 'released_with_restrictions',
      'suspended_or_expired', 'total',
    ]);
    t.assert.ok(areas.areas.every(area => !('status' in area) && typeof area.blocked_by_punch === 'boolean'));
    t.assert.ok(areas.areas.every(area => area.state in areas.counts));

    const filtered = checked(t, await call('GET',
      `/api/quality/punch-items?site_id=${site.id}&severity=blocking&status=open&place_id=${placeOne}`,
    { as: 'viewer' }), 200);
    t.assert.equal(filtered.length, 1);
    t.assert.equal(filtered[0].severity, 'blocking');
    checked(t, await call('GET', `/api/quality/punch-items?site_id=${site.id}&severity=invalid`, { as: 'viewer' }),
      400, 'VALIDATION_ERROR');
    checked(t, await call('GET', `/api/quality/punch-items?site_id=${site.id}&unexpected=1`, { as: 'viewer' }),
      400, 'VALIDATION_ERROR');
  });

  await t.test('version concurrency, append-only events, audit rollback and database checks hold', async () => {
    const site = await newSite('robustness');
    const placeId = await place(site), otherPlace = await place(site, 'Synthetic other room');
    const sameSiteAsset = await asset(site);
    const teamId = await team(site), otherTeam = await team(site, 'Synthetic other team');
    const item = await createOk(site, { place_id: placeId, responsible_team_id: teamId });
    const answers = await Promise.all([
      event(item, 'started', {}, 'editor'),
      event(item, 'started', {}, 'editor'),
    ]);
    t.assert.deepEqual(answers.map(answer => answer.status).sort(), [200, 409]);
    t.assert.equal(answers.find(answer => answer.status === 409).body.code, 'PUNCH_ITEM_CONFLICT');
    const current = answers.find(answer => answer.status === 200).body;
    t.assert.equal(current.version, 2);
    const stale = checked(t, await event(item, 'resolved', {
      resolution_note: 'Synthetic stale resolution',
    }, 'editor'), 409, 'PUNCH_ITEM_CONFLICT');
    t.assert.match(stale.error, /concurrently/);
    const history = checked(t, await call('GET', `/api/quality/punch-items/${item.id}/events`, { as: 'viewer' }), 200);
    t.assert.deepEqual(history.map(row => row.event), ['created', 'started']);
    t.assert.equal((await auditRows(site)).length, 2);

    await assert.rejects(() => db.run(
      "UPDATE punch_item_events SET note = 'Synthetic rewrite' WHERE item_id = ?", item.id), /append-only/i);
    await assert.rejects(() => db.run('DELETE FROM punch_item_events WHERE item_id = ?', item.id), /append-only/i);
    if (driver === 'pg') {
      await assert.rejects(() => db.run('TRUNCATE punch_item_events'), /append-only|foreign key|cannot truncate/i);
    }

    const failing = {
      ...db,
      isUniqueViolation: error => db.isUniqueViolation(error),
      transaction: fn => db.transaction(tx => fn({
        ...tx,
        run: async (sql, ...args) => {
          if (/^INSERT INTO audit_events/.test(sql)) throw new Error('Synthetic punch audit failure');
          return tx.run(sql, ...args);
        },
      })),
    };
    await assert.rejects(() => createPunchItem(failing, punchInput(site, {
      place_id: placeId, responsible_team_id: teamId, title: 'Synthetic rollback item',
    }), auth.users.editor), /Synthetic punch audit failure/);
    t.assert.equal(await db.get(`SELECT id FROM punch_items
      WHERE site_id = ? AND title = 'Synthetic rollback item'`, site.id), undefined);
    t.assert.deepEqual(await db.all(`SELECT e.* FROM punch_item_events e JOIN punch_items p ON p.id = e.item_id
      WHERE p.site_id = ? AND p.title = 'Synthetic rollback item'`, site.id), []);

    const insertRaw = (overrides = {}) => db.run(`INSERT INTO punch_items
      (id, site_id, place_id, asset_id, title, description, severity,
       responsible_team_id, responsible_company_id, requested_at, status, version,
       resolution_note, resolved_by, resolved_at, verified_by, verified_at,
       closed_by, closed_at, rejected_by, rejected_at, rejection_note,
       created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'Synthetic raw item', 'Synthetic raw description', ?, ?, ?, ?, ?, 1,
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, ...Object.values({
      ...{
        id: randomUUID(), site_id: site.id, place_id: placeId, asset_id: null, severity: 'blocking',
        responsible_team_id: teamId, responsible_company_id: null, requested_at: at, status: 'open',
        resolution_note: null, resolved_by: null, resolved_at: null, verified_by: null, verified_at: null,
        closed_by: null, closed_at: null, rejected_by: null, rejected_at: null, rejection_note: null,
        created_by: auth.users.editor.id, created_at: at, updated_at: at,
      },
      ...overrides,
    }));
    await assert.rejects(() => insertRaw({ asset_id: sameSiteAsset }), /check/i);
    await assert.rejects(() => insertRaw({ place_id: null }), /check/i);
    await assert.rejects(() => insertRaw({ severity: 'critical' }), /check/i);
    await assert.rejects(() => insertRaw({ status: 'pending' }), /check/i);
    await assert.rejects(() => insertRaw({
      responsible_team_id: teamId, responsible_company_id: randomUUID(),
    }), /check|foreign key/i);
    await assert.rejects(() => insertRaw({ responsible_team_id: null }), /check/i);
    await assert.rejects(() => insertRaw({
      status: 'verified', resolution_note: 'Synthetic resolved', resolved_by: auth.users.editor.id,
      resolved_at: at, verified_by: auth.users.editor.id, verified_at: at,
    }), /check/i);
    await assert.rejects(() => insertRaw({
      status: 'resolved', resolution_note: null, resolved_by: auth.users.editor.id, resolved_at: at,
    }), /check/i);
    await assert.rejects(() => insertRaw({
      status: 'rejected', rejected_by: auth.users.owner.id, rejected_at: at, rejection_note: null,
    }), /check/i);

    // The composite foreign key keeps a place/asset and responsible party on
    // the same site even in direct SQL.
    const otherSite = await newSite('robustness other');
    const foreignPlace = await place(otherSite);
    await assert.rejects(() => insertRaw({ place_id: foreignPlace, asset_id: null }), /foreign key/i);
    t.assert.ok(await db.get('SELECT id FROM punch_items WHERE id = ?', item.id));
    t.assert.ok(otherPlace && otherTeam);
  });
});
