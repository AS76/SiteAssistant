import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { createServer } from '../server/http.mjs';
import { createLoginLimiter, login } from '../server/auth.mjs';
import { releaseValidityExpiry } from '../server/handover-releases.mjs';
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

// C-09 keeps what a decision authorises separate from the decision itself: the
// effective state is recomputed at every read from the latest decision, its
// validity and the suspension/revocation events appended to it. H05 checks the
// temporal boundary of a validity, H06 that an expiry is never extended and a
// revocation is immediate, H07 that suspensions and a revocation coexist
// without widening anything, H10 that a missing decision and a cross-site access
// are answered as such.
for (const driver of ['sqlite', 'pg']) test(`handover effective release state ${driver === 'pg' && !isPg ? 'PGlite' : driver}`, async t => {
  const db = await database(t, driver);
  t.mock.timers.enable({ apis: ['Date'], now: new Date(start) });
  const site = await createSite(db, { code: `STATE-${randomUUID().slice(0, 8)}`, name: 'Synthetic state site' });
  const other = await createSite(db, { code: `OTHER-${randomUUID().slice(0, 8)}`, name: 'Other state site' });
  const { users, cookies } = await authFixture(db, site);
  await db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'owner')", other.id, users.owner.id);
  for (const role of ['editor', 'verifier', 'viewer']) {
    await db.run(`INSERT INTO member_module_access (id, site_id, user_id, module, allowed, created_at, updated_at)
      VALUES (?, ?, ?, 'registry', TRUE, ?, ?)`, randomUUID(), site.id, users[role].id, start, start);
  }
  const server = createServer(db);
  t.after(() => server.close());
  const request = requestListener(server);
  // Sessions expire: a test that moves the clock past their validity logs in
  // again instead of keeping a stale cookie, exactly like a real client.
  const relogin = async role => `sa_session=${(await login(db,
    { email: users[role].email, password: PASSWORD }, { limiter: createLoginLimiter() })).token}`;
  // Reauthentication rotates the session bearer: the replacement cookie is kept
  // in `sessions`, because the one used for the confirmation stops working.
  const reauth = async cookie => {
    const response = await request('/api/auth/reauthenticate', { method: 'POST', cookie, body: { password: PASSWORD } });
    const setCookie = response.headers['set-cookie'];
    return { status: response.status, body: response.body, cookie: setCookie ? setCookie.split(';')[0] : null };
  };
  let sessions = { ...cookies };
  const rotate = async role => {
    const result = await reauth(sessions[role]);
    checked(t, result, 200);
    sessions[role] = result.cookie;
    return result;
  };
  const send = (path, { method = 'GET', body, cookie = sessions.owner, key, siteId = site.id } = {}) =>
    request(`/api/sites/${siteId}/${path}`, { method, body, cookie, headers: key ? { 'idempotency-key': key } : {} });
  const reason = 'Synthetic state fixture';
  const create = async (path, body, options = {}) =>
    checked(t, await send(path, { method: 'POST', body: { reason, ...body }, ...options }), 201);
  const handover = async (path, body, options = {}) =>
    checked(t, await send(path, { method: 'POST', body, ...options }), 201);

  const place = checked(t, await request('/api/places', { method: 'POST', cookie: cookies.owner,
    body: { siteId: site.id, kind: 'room', name: 'Synthetic state room' } }), 201);
  const person = await create('people', { name: 'Example state maker' });
  await create('account-links', { personId: person.id, accountId: users.owner.id });
  const grant = await create('authority-roles', { personId: person.id, role: 'verifier', validFrom: start, validTo: end });

  const statePath = dossierId => `handover/dossiers/${dossierId}/release-state`;
  const eventsPath = dossierId => `${statePath(dossierId)}/events`;
  const decide = (dossierId, body, options = {}) =>
    send(`handover/dossiers/${dossierId}/releases`, { method: 'POST', body, ...options });
  const state = (dossierId, options = {}) => send(statePath(dossierId), options);
  const recordEvent = (dossierId, body, options = {}) =>
    send(eventsPath(dossierId), { method: 'POST', body, ...options });

  const prepare = async title => {
    const dossier = await handover('handover/dossiers', { title });
    const revision = await handover(`handover/dossiers/${dossier.id}/revisions`,
      { title: 'Synthetic issue', intendedUse: 'Delivery documentation', excludedPlaceIds: [] });
    await handover(`handover/dossiers/${dossier.id}/revisions/${revision.id}/refs`,
      { refKind: 'place', refId: place.id });
    const published = await handover(`handover/dossiers/${dossier.id}/revisions/${revision.id}/publish`, undefined);
    await rotate('owner');
    checked(t, await send(`handover/dossiers/${dossier.id}/revisions/${revision.id}/attestations`, {
      method: 'POST', key: randomUUID(), body: { authorityRoleId: grant.id, text: 'Synthetic delivery confirmed.',
        revisionContentHash: published.content_hash },
    }), 201);
    return { dossier, revision: published };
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

  await t.test('H05: a validity holds through its last calendar day and lapses at the next local midnight', async () => {
    const prepared = await prepare('Synthetic validity dossier');
    t.mock.timers.setTime(Date.parse(decidedAt));
    const decision = checked(t, await decide(prepared.dossier.id, restricted(prepared.revision)), 201);

    // 2030-12-31 is a winter day in Rome: the release covers the whole day and
    // expires at 23:00Z, the first instant of 2031-01-01 there.
    t.mock.timers.setTime(Date.parse('2030-12-31T12:00:00.000Z'));
    sessions.owner = await relogin('owner');
    const current = checked(t, await state(prepared.dossier.id), 200);
    t.assert.equal(current.expiresAt, '2030-12-31T23:00:00.000Z');
    t.assert.equal(current.state, 'released_with_restrictions');
    t.assert.equal(current.expired, false);
    t.assert.equal(current.basis, 'verified');
    t.assert.equal(current.decision.id, decision.id);

    t.mock.timers.setTime(Date.parse(current.expiresAt) - 1000);
    sessions.owner = await relogin('owner');
    const last = checked(t, await state(prepared.dossier.id), 200);
    t.assert.equal(last.state, 'released_with_restrictions');
    t.assert.equal(last.expired, false);

    // One second later the release has lapsed: it is not renewed and the
    // decision itself stays exactly as it was recorded.
    t.mock.timers.setTime(Date.parse(current.expiresAt));
    sessions.owner = await relogin('owner');
    const lapsed = checked(t, await state(prepared.dossier.id), 200);
    t.assert.equal(lapsed.state, 'not_released');
    t.assert.equal(lapsed.expired, true);
    t.assert.equal(lapsed.expiresAt, current.expiresAt);
    t.assert.equal(lapsed.decision.outcome, 'released_with_restrictions');

    t.mock.timers.setTime(Date.parse(current.expiresAt) + 1000);
    sessions.owner = await relogin('owner');
    t.assert.equal(checked(t, await state(prepared.dossier.id), 200).state, 'not_released');

    const stored = await db.get('SELECT * FROM release_decisions WHERE id = ?', decision.id);
    t.assert.equal(stored.outcome, 'released_with_restrictions');
    t.assert.equal(stored.validity, '2030-12-31');
    t.assert.equal(stored.decided_at instanceof Date ? stored.decided_at.toISOString() : stored.decided_at, decidedAt);

    // A validity that ends on a daylight-saving change keeps its declared day:
    // 2030-03-31 already runs on summer time, so 2030-04-01 starts at 22:00Z.
    const summer = await prepare('Synthetic summer validity dossier');
    t.mock.timers.setTime(Date.parse('2030-03-01T11:00:00.000Z'));
    sessions.owner = await relogin('owner');
    checked(t, await decide(summer.dossier.id, restricted(summer.revision, { validity: { until: '2030-03-31' } })), 201);
    const summerState = checked(t, await state(summer.dossier.id), 200);
    t.assert.equal(summerState.expiresAt, '2030-03-31T22:00:00.000Z');
    t.mock.timers.setTime(Date.parse(summerState.expiresAt) - 1000);
    sessions.owner = await relogin('owner');
    t.assert.equal(checked(t, await state(summer.dossier.id), 200).state, 'released_with_restrictions');
    t.mock.timers.setTime(Date.parse(summerState.expiresAt));
    sessions.owner = await relogin('owner');
    t.assert.equal(checked(t, await state(summer.dossier.id), 200).state, 'not_released');
  });

  await t.test('H06: an expired release is not extended and a revocation applies at the same instant', async () => {
    const prepared = await prepare('Synthetic expiry dossier');
    t.mock.timers.setTime(Date.parse(decidedAt));
    const decision = checked(t, await decide(prepared.dossier.id, {
      outcome: 'released_for_defined_use', revisionId: prepared.revision.id,
      scope: [{ kind: 'place', id: place.id }], users: [{ role: 'viewer' }], validity: { until: '2030-06-30' },
    }), 201);

    const before = checked(t, await state(prepared.dossier.id), 200);
    t.assert.equal(before.state, 'released_for_defined_use');
    t.assert.equal(before.expiresAt, '2030-06-30T22:00:00.000Z');

    t.mock.timers.setTime(Date.parse('2030-07-01T00:00:00.000Z'));
    sessions.owner = await relogin('owner');
    const expired = checked(t, await state(prepared.dossier.id), 200);
    t.assert.equal(expired.state, 'not_released');
    t.assert.equal(expired.expired, true);
    t.assert.equal(expired.events.length, 0);

    // Revoking an expired release is allowed and immediate: the decision stays
    // the last one, only the authority over it changes.
    await rotate('owner');
    const revoked = checked(t, await recordEvent(prepared.dossier.id, {
      kind: 'revocation', decisionId: decision.id, reason: 'Synthetic authority withdrawal.',
    }), 201);
    t.assert.equal(revoked.state, 'revoked');
    t.assert.equal(revoked.revoked_at, '2030-07-01T00:00:00.000Z');
    t.assert.equal(revoked.events.length, 1);
    t.assert.equal(revoked.events[0].kind, 'revocation');
    t.assert.equal(revoked.decision.id, decision.id);

    // A later decision governs the release, so the revoked one is history and
    // cannot receive further events.
    t.mock.timers.setTime(Date.parse('2030-07-01T00:10:00.000Z'));
    sessions.owner = await relogin('owner');
    const next = checked(t, await decide(prepared.dossier.id, {
      outcome: 'not_released', revisionId: prepared.revision.id, conditions: 'Outstanding findings.',
    }), 201);
    const nextState = checked(t, await state(prepared.dossier.id), 200);
    t.assert.equal(nextState.state, 'not_released');
    t.assert.equal(nextState.decision.id, next.id);
    t.assert.equal(nextState.events.length, 0);
    checked(t, await recordEvent(prepared.dossier.id, {
      kind: 'suspension', decisionId: decision.id, reason: 'Too late.',
    }), 409, 'RELEASE_DECISION_NOT_CURRENT');
    // A decision that releases nothing cannot be suspended or revoked.
    checked(t, await recordEvent(prepared.dossier.id, {
      kind: 'revocation', decisionId: next.id, reason: 'Nothing to revoke.',
    }), 409, 'RELEASE_NOT_RELEASED');
  });

  await t.test('H07: concurrent suspensions coexist and the revocation of the authority is terminal', async () => {
    const prepared = await prepare('Synthetic suspension dossier');
    t.mock.timers.setTime(Date.parse(decidedAt));
    const decision = checked(t, await decide(prepared.dossier.id, restricted(prepared.revision)), 201);

    const first = checked(t, await recordEvent(prepared.dossier.id, {
      kind: 'suspension', decisionId: decision.id, reason: 'Synthetic safety hold.',
      suspendedUntil: '2030-02-01T12:00:00.000Z',
    }), 201);
    t.assert.equal(first.state, 'suspended');
    t.assert.equal(first.suspended_until, '2030-02-01T12:00:00.000Z');
    t.assert.equal(first.decision.outcome, 'released_with_restrictions');

    t.mock.timers.setTime(Date.parse('2030-02-01T11:30:00.000Z'));
    sessions.owner = await relogin('owner');
    const second = checked(t, await recordEvent(prepared.dossier.id, {
      kind: 'suspension', decisionId: decision.id, reason: 'Synthetic extended hold.',
      suspendedUntil: '2030-02-01T13:00:00.000Z',
    }), 201);
    t.assert.equal(second.state, 'suspended');
    t.assert.equal(second.events.length, 2);
    t.assert.equal(second.suspended_until, '2030-02-01T13:00:00.000Z');

    // The first suspension lapses while the second still runs.
    t.mock.timers.setTime(Date.parse('2030-02-01T12:30:00.000Z'));
    sessions.owner = await relogin('owner');
    t.assert.equal(checked(t, await state(prepared.dossier.id), 200).state, 'suspended');
    // Both have lapsed: the recorded outcome resumes unchanged, without becoming
    // a wider release.
    t.mock.timers.setTime(Date.parse('2030-02-01T13:00:00.000Z'));
    sessions.owner = await relogin('owner');
    const resumed = checked(t, await state(prepared.dossier.id), 200);
    t.assert.equal(resumed.state, 'released_with_restrictions');
    t.assert.equal(resumed.expired, false);
    t.assert.equal(resumed.events.length, 2);

    // A reader without the handover writer role may not revoke.
    checked(t, await recordEvent(prepared.dossier.id, {
      kind: 'revocation', decisionId: decision.id, reason: 'Synthetic attempt.',
    }, { cookie: sessions.verifier }), 403, 'FORBIDDEN');

    // The revocation needs a recent confirmation of the account password.
    checked(t, await recordEvent(prepared.dossier.id, {
      kind: 'revocation', decisionId: decision.id, reason: 'Synthetic authority withdrawal.',
    }, { cookie: sessions.editor }), 401, 'REAUTHENTICATION_REQUIRED');

    await rotate('editor');
    const revoked = checked(t, await recordEvent(prepared.dossier.id, {
      kind: 'revocation', decisionId: decision.id, reason: 'Synthetic authority withdrawal.',
    }, { cookie: sessions.editor }), 201);
    t.assert.equal(revoked.state, 'revoked');
    t.assert.equal(revoked.revoked_at, '2030-02-01T13:00:00.000Z');
    t.assert.equal(revoked.events.length, 3);

    // Revocation is terminal: it is not repeated, a suspension cannot revive the
    // decision and the recorded decision never changes.
    checked(t, await recordEvent(prepared.dossier.id, {
      kind: 'revocation', decisionId: decision.id, reason: 'Synthetic duplicate.',
    }, { cookie: sessions.editor }), 409, 'RELEASE_ALREADY_REVOKED');
    checked(t, await recordEvent(prepared.dossier.id, {
      kind: 'suspension', decisionId: decision.id, reason: 'Synthetic late hold.',
    }, { cookie: sessions.editor }), 409, 'RELEASE_ALREADY_REVOKED');
    t.assert.equal(checked(t, await state(prepared.dossier.id), 200).state, 'revoked');
    const stored = await db.get('SELECT * FROM release_decisions WHERE id = ?', decision.id);
    t.assert.equal(stored.outcome, 'released_with_restrictions');
    t.assert.equal(stored.validity, '2030-12-31');

    // Invalid declarations change nothing.
    checked(t, await recordEvent(prepared.dossier.id, {
      kind: 'suspension', decisionId: decision.id, reason: 'Past end.', suspendedUntil: '2030-01-01T00:00:00.000Z',
    }), 400, 'VALIDATION_ERROR');
    checked(t, await recordEvent(prepared.dossier.id, {
      kind: 'revocation', decisionId: decision.id, reason: 'End on a revocation.', suspendedUntil: '2030-12-31T00:00:00.000Z',
    }), 400, 'VALIDATION_ERROR');
    checked(t, await recordEvent(prepared.dossier.id, {
      kind: 'promotion', decisionId: decision.id, reason: 'Synthetic promotion.',
    }), 400, 'VALIDATION_ERROR');
    checked(t, await recordEvent(prepared.dossier.id, {
      kind: 'suspension', decisionId: decision.id, reason: ' ', suspendedUntil: null,
    }), 400, 'VALIDATION_ERROR');
    t.assert.equal(Number((await db.get('SELECT COUNT(*) AS count FROM release_state_events '
      + 'WHERE dossier_id = ?', prepared.dossier.id)).count), 3);

    // State events are append-only.
    const event = await db.get('SELECT * FROM release_state_events WHERE decision_id = ? AND kind = ?',
      decision.id, 'revocation');
    await t.assert.rejects(db.run('UPDATE release_state_events SET reason = ? WHERE id = ?', 'Rewritten.', event.id),
      /append-only/i);
    await t.assert.rejects(db.run('DELETE FROM release_state_events WHERE id = ?', event.id), /append-only/i);
    t.assert.equal((await db.get('SELECT reason FROM release_state_events WHERE id = ?', event.id)).reason,
      'Synthetic authority withdrawal.');
    // The audit event repeats the recorded act and its actor.
    const audit = await db.all(`SELECT * FROM audit_events WHERE entity_type = 'handover_release_state'
      AND entity_id = ?`, event.id);
    t.assert.equal(audit.length, 1);
    t.assert.equal(audit[0].actor, users.editor.id);
    t.assert.equal(JSON.parse(audit[0].changes).kind, 'revocation');
  });

  await t.test('the validity is read in the time zone frozen with the decision', async () => {
    const frozen = await prepare('Synthetic frozen zone dossier');
    const later = await prepare('Synthetic later decision dossier');
    t.mock.timers.setTime(Date.parse(decidedAt));
    const decision = checked(t, await decide(frozen.dossier.id, restricted(frozen.revision)), 201);
    t.assert.equal(decision.validity_timezone, 'Europe/Rome');
    const rome = checked(t, await state(frozen.dossier.id), 200);
    t.assert.equal(rome.expiresAt, '2030-12-31T23:00:00.000Z');

    // The owner moves the site to another time zone: a past decision keeps the
    // zone that gave its calendar day meaning, so its expiry does not move.
    const moved = checked(t, await request(`/api/sites/${site.id}`, { method: 'PATCH', cookie: sessions.owner,
      body: { time_zone: 'America/New_York' } }), 200);
    t.assert.equal(moved.time_zone, 'America/New_York');
    const frozenState = checked(t, await state(frozen.dossier.id), 200);
    t.assert.equal(frozenState.expiresAt, '2030-12-31T23:00:00.000Z');
    t.assert.equal(frozenState.decision.validity_timezone, 'Europe/Rome');
    t.assert.equal((await db.get('SELECT validity_timezone FROM release_decisions WHERE id = ?', decision.id))
      .validity_timezone, 'Europe/Rome');

    // The boundary is the one of the frozen zone: still released one second
    // before it, not released at it.
    t.mock.timers.setTime(Date.parse(frozenState.expiresAt) - 1000);
    sessions.owner = await relogin('owner');
    t.assert.equal(checked(t, await state(frozen.dossier.id), 200).state, 'released_with_restrictions');
    t.mock.timers.setTime(Date.parse(frozenState.expiresAt));
    sessions.owner = await relogin('owner');
    t.assert.equal(checked(t, await state(frozen.dossier.id), 200).state, 'not_released');

    // A decision recorded after the change freezes the new zone, and its
    // calendar day ends at 2031-01-01T05:00Z in New York.
    const newYork = checked(t, await decide(later.dossier.id, restricted(later.revision)), 201);
    t.assert.equal(newYork.validity_timezone, 'America/New_York');
    const laterState = checked(t, await state(later.dossier.id), 200);
    t.assert.equal(laterState.expiresAt, '2031-01-01T05:00:00.000Z');

    // Restoring the site leaves the recorded decisions untouched.
    checked(t, await request(`/api/sites/${site.id}`, { method: 'PATCH', cookie: sessions.owner,
      body: { time_zone: 'Europe/Rome' } }), 200);
    t.assert.equal(checked(t, await state(frozen.dossier.id), 200).expiresAt, '2030-12-31T23:00:00.000Z');
    t.assert.equal(checked(t, await state(later.dossier.id), 200).expiresAt, '2031-01-01T05:00:00.000Z');
  });

  await t.test('H10: a missing decision is not a release and a cross-site access is refused', async () => {
    // This case only needs a reader and a writer session, so it sets its own
    // instant instead of inheriting the clock of the previous case.
    t.mock.timers.setTime(Date.parse(decidedAt));
    sessions.owner = await relogin('owner');
    sessions.viewer = await relogin('viewer');
    const prepared = await prepare('Synthetic undecided state dossier');
    const empty = checked(t, await state(prepared.dossier.id), 200);
    t.assert.equal(empty.state, 'not_released');
    t.assert.equal(empty.decision, null);
    t.assert.equal(empty.expiresAt, null);
    t.assert.deepEqual(empty.events, []);
    t.assert.equal(empty.basis, 'no_decision');
    // Only a reader role is needed to see the state, but not to change it.
    t.assert.equal(checked(t, await state(prepared.dossier.id, { cookie: sessions.viewer }), 200).state, 'not_released');
    checked(t, await recordEvent(prepared.dossier.id, {
      kind: 'suspension', decisionId: randomUUID(), reason: 'Synthetic unknown decision.',
    }, { cookie: sessions.viewer }), 403, 'FORBIDDEN');
    checked(t, await recordEvent(prepared.dossier.id, {
      kind: 'suspension', decisionId: randomUUID(), reason: 'Synthetic unknown decision.',
    }), 404, 'RELEASE_DECISION_NOT_FOUND');

    // Another dossier of the same site cannot be addressed through this one.
    const otherDossier = await prepare('Synthetic foreign decision dossier');
    t.mock.timers.setTime(Date.parse(decidedAt));
    sessions.owner = await relogin('owner');
    const foreign = checked(t, await decide(otherDossier.dossier.id, restricted(otherDossier.revision)), 201);
    checked(t, await recordEvent(prepared.dossier.id, {
      kind: 'revocation', decisionId: foreign.id, reason: 'Synthetic cross-dossier withdrawal.',
    }), 404, 'RELEASE_DECISION_NOT_FOUND');

    // A dossier of another site is a cross-site reference, for reads as well.
    const another = checked(t, await request(`/api/sites/${other.id}/handover/dossiers`,
      { method: 'POST', cookie: sessions.owner, body: { title: 'Other site state dossier' } }), 201);
    t.assert.equal(checked(t, await state(another.id, { siteId: other.id }), 200).state, 'not_released');
    checked(t, await recordEvent(another.id, {
      kind: 'revocation', decisionId: foreign.id, reason: 'Synthetic cross-site withdrawal.',
    }, { siteId: other.id }), 404, 'RELEASE_DECISION_NOT_FOUND');
    checked(t, await state(another.id), 422, 'CROSS_SITE_REFERENCE');
    checked(t, await state(randomUUID()), 404, 'HANDOVER_DOSSIER_NOT_FOUND');
  });

  await t.test('overlapping suspensions keep the latest end or stay open-ended', async () => {
    const prepared = await prepare('Synthetic overlapping suspensions dossier');
    t.mock.timers.setTime(Date.parse(decidedAt));
    const decision = checked(t, await decide(prepared.dossier.id, restricted(prepared.revision)), 201);
    // An open-ended suspension and a later bounded one: the state is indefinite,
    // because the open-ended hold does not end when the other one does.
    checked(t, await recordEvent(prepared.dossier.id, {
      kind: 'suspension', decisionId: decision.id, reason: 'Synthetic open-ended hold.',
    }), 201);
    t.mock.timers.setTime(Date.parse('2030-02-01T11:30:00.000Z'));
    sessions.owner = await relogin('owner');
    const combined = checked(t, await recordEvent(prepared.dossier.id, {
      kind: 'suspension', decisionId: decision.id, reason: 'Synthetic bounded hold.',
      suspendedUntil: '2030-02-01T14:00:00.000Z',
    }), 201);
    t.assert.equal(combined.state, 'suspended');
    t.assert.equal(combined.suspended_until, null);
    t.mock.timers.setTime(Date.parse('2030-02-01T15:00:00.000Z'));
    sessions.owner = await relogin('owner');
    t.assert.equal(checked(t, await state(prepared.dossier.id), 200).state, 'suspended');
    t.assert.equal(checked(t, await state(prepared.dossier.id), 200).suspended_until, null);

    // Two bounded suspensions recorded in the opposite order of their ends: the
    // later end governs, not the end of the newest event.
    const finite = await prepare('Synthetic bounded suspensions dossier');
    t.mock.timers.setTime(Date.parse('2030-02-01T16:00:00.000Z'));
    sessions.owner = await relogin('owner');
    const bounded = checked(t, await decide(finite.dossier.id, restricted(finite.revision)), 201);
    checked(t, await recordEvent(finite.dossier.id, {
      kind: 'suspension', decisionId: bounded.id, reason: 'Synthetic long hold.',
      suspendedUntil: '2030-02-01T19:00:00.000Z',
    }), 201);
    t.mock.timers.setTime(Date.parse('2030-02-01T16:10:00.000Z'));
    sessions.owner = await relogin('owner');
    const newest = checked(t, await recordEvent(finite.dossier.id, {
      kind: 'suspension', decisionId: bounded.id, reason: 'Synthetic short hold.',
      suspendedUntil: '2030-02-01T18:00:00.000Z',
    }), 201);
    t.assert.equal(newest.state, 'suspended');
    t.assert.equal(newest.suspended_until, '2030-02-01T19:00:00.000Z');
    // The short hold lapses first; the long one still applies.
    t.mock.timers.setTime(Date.parse('2030-02-01T18:30:00.000Z'));
    sessions.owner = await relogin('owner');
    const stillSuspended = checked(t, await state(finite.dossier.id), 200);
    t.assert.equal(stillSuspended.state, 'suspended');
    t.assert.equal(stillSuspended.suspended_until, '2030-02-01T19:00:00.000Z');
    // Both have lapsed: the recorded outcome resumes unchanged.
    t.mock.timers.setTime(Date.parse('2030-02-01T19:00:00.000Z'));
    sessions.owner = await relogin('owner');
    t.assert.equal(checked(t, await state(finite.dossier.id), 200).state, 'released_with_restrictions');
  });

  await t.test('the state is unverifiable when the released revision is no longer the current one', async () => {
    const prepared = await prepare('Synthetic superseded release dossier');
    t.mock.timers.setTime(Date.parse(decidedAt));
    checked(t, await decide(prepared.dossier.id, restricted(prepared.revision)), 201);
    t.assert.equal(checked(t, await state(prepared.dossier.id), 200).state, 'released_with_restrictions');

    await handover(`handover/dossiers/${prepared.dossier.id}/revisions/${prepared.revision.id}/supersede`, {});
    // The decision still names the frozen content it released, but the dossier
    // now carries a newer revision: no statement about the current dossier can
    // be made, so the state is explicitly not verifiable instead of released.
    const superseded = checked(t, await state(prepared.dossier.id), 200);
    t.assert.equal(superseded.state, 'unverifiable');
    t.assert.equal(superseded.basis, 'revision_not_current');
    t.assert.equal(superseded.decision.outcome, 'released_with_restrictions');
    t.assert.equal(superseded.expired, false);

    // A content change that does not match the decision basis is unverifiable too.
    const driftedDossier = await prepare('Synthetic drifted basis dossier');
    checked(t, await decide(driftedDossier.dossier.id, restricted(driftedDossier.revision)), 201);
    t.assert.equal(checked(t, await state(driftedDossier.dossier.id), 200).state, 'released_with_restrictions');
    // The decision row is append-only, so the drift can only appear on the
    // revision content the decision recorded.
    await db.run('UPDATE handover_dossier_revisions SET content_hash = ? WHERE id = ?',
      '0'.repeat(64), driftedDossier.revision.id);
    const mismatch = checked(t, await state(driftedDossier.dossier.id), 200);
    t.assert.equal(mismatch.state, 'unverifiable');
    t.assert.equal(mismatch.basis, 'content_changed');
  });
});

// H05 without a database: the declared day is read in the site's time zone and
// the boundary is the first instant of the following day there.
test('a validity is read as a calendar day in the time zone of the site', t => {
  t.assert.equal(releaseValidityExpiry('2030-12-31', 'Europe/Rome'), '2030-12-31T23:00:00.000Z');
  t.assert.equal(releaseValidityExpiry('2030-03-31', 'Europe/Rome'), '2030-03-31T22:00:00.000Z');
  t.assert.equal(releaseValidityExpiry('2030-12-31', 'UTC'), '2031-01-01T00:00:00.000Z');
  t.assert.equal(releaseValidityExpiry('2030-12-31', 'Pacific/Kiritimati'), '2030-12-31T10:00:00.000Z');
  // Beirut removes the local midnight of 2026-03-29: the day starts at 01:00
  // local, 22:00Z, not at the previous 23:00 nor an hour later.
  t.assert.equal(releaseValidityExpiry('2026-03-28', 'Asia/Beirut'), '2026-03-28T22:00:00.000Z');
  t.assert.equal(releaseValidityExpiry('2026-03-29', 'Asia/Beirut'), '2026-03-29T21:00:00.000Z');
  t.assert.equal(releaseValidityExpiry('2026-03-30', 'Asia/Beirut'), '2026-03-30T21:00:00.000Z');
  t.assert.equal(releaseValidityExpiry('indefinite', 'Europe/Rome'), null);
  t.assert.equal(releaseValidityExpiry(null, 'Europe/Rome'), null);
  // The database checks only the shape: an impossible day is not a valid end.
  t.assert.equal(releaseValidityExpiry('2030-13-01', 'Europe/Rome'), null);
  t.assert.equal(releaseValidityExpiry('2030-02-30', 'Europe/Rome'), null);
  // An unknown time zone makes the interval unreadable, not indefinite.
  t.assert.equal(releaseValidityExpiry('2030-12-31', 'Not/AZone'), null);
});
