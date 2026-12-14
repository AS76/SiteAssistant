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
const now = '2030-02-01T10:00:00.000Z';
const start = '2030-02-01T09:00:00.000Z';
const midday = '2030-02-01T11:00:00.000Z';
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

// H03 verifies that authority is re-evaluated on every attempt and that an
// issued attestation and its audit trail never change when authority is later
// revoked. H04 verifies the exact-revision binding, cross-site isolation and
// the immutability of the recorded text, instant and hash.
for (const driver of ['sqlite', 'pg']) test(`handover attestations ${driver === 'pg' && !isPg ? 'PGlite' : driver}`, async t => {
  const db = await database(t, driver);
  t.mock.timers.enable({ apis: ['Date'], now: new Date(start) });
  const site = await createSite(db, { code: `ATTEST-${randomUUID().slice(0, 8)}`, name: 'Synthetic attestation site' });
  const other = await createSite(db, { code: `OTHER-${randomUUID().slice(0, 8)}`, name: 'Other attestation site' });
  const { users, cookies } = await authFixture(db, site);
  await db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'owner')", other.id, users.owner.id);
  for (const role of ['editor', 'verifier', 'viewer']) {
    await db.run(`INSERT INTO member_module_access (id, site_id, user_id, module, allowed, created_at, updated_at)
      VALUES (?, ?, ?, 'registry', TRUE, ?, ?)`, randomUUID(), site.id, users[role].id, now, now);
  }
  const server = createServer(db);
  t.after(() => server.close());
  const request = requestListener(server);
  const send = (path, { method = 'GET', body, cookie = cookies.owner, key, siteId = site.id } = {}) =>
    request(`/api/sites/${siteId}/${path}`, { method, body, cookie, headers: key ? { 'idempotency-key': key } : {} });
  const reason = 'Synthetic attestation fixture';
  const create = async (path, body, options = {}) =>
    checked(t, await send(path, { method: 'POST', body: { reason, ...body }, ...options }), 201);
  // Reauthentication rotates the session bearer: the response carries the
  // replacement cookie and the one that confirmed the password stops working.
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

  const person = await create('people', { name: 'Example holder' });
  const recipient = await create('people', { name: 'Example recipient' });
  const viewerPerson = await create('people', { name: 'Example viewer' });
  const company = await create('companies', { name: 'Example Company' });
  await create('affiliations', { personId: person.id, companyId: company.id, relationship: 'contracted',
    source: 'manual', validFrom: start });
  const ownerLink = await create('account-links', { personId: person.id, accountId: users.owner.id });
  await create('account-links', { personId: recipient.id, accountId: users.verifier.id });
  await create('account-links', { personId: viewerPerson.id, accountId: users.viewer.id });
  const holderGrant = await create('authority-roles', { personId: person.id, role: 'verifier',
    validFrom: start, validTo: end }, { cookie: cookies.editor });
  const executorGrant = await create('authority-roles', { personId: person.id, role: 'executor',
    validFrom: start, validTo: end });
  const viewerGrant = await create('authority-roles', { personId: viewerPerson.id, role: 'verifier',
    validFrom: start, validTo: end });
  const expired = await create('authority-delegations', { authorityRoleId: holderGrant.id,
    recipientPersonId: recipient.id, validFrom: '2030-02-01T09:30:00.000Z',
    validTo: '2030-02-01T10:30:00.000Z' });
  const delegated = await create('authority-delegations', { authorityRoleId: holderGrant.id,
    recipientPersonId: recipient.id, validFrom: '2030-02-01T10:30:00.000Z', validTo: end });

  const dossierBody = title => send('handover/dossiers', { method: 'POST', body: { title } });
  const publish = async dossierId => {
    const revision = await send(`handover/dossiers/${dossierId}/revisions`, { method: 'POST',
      body: { title: 'Synthetic issue', intendedUse: 'Delivery documentation', excludedPlaceIds: [] } });
    const published = await send(`handover/dossiers/${dossierId}/revisions/${revision.body.id}/publish`, { method: 'POST' });
    return checked(t, published, 201);
  };
  const attestationsPath = (dossierId, revisionId) =>
    `handover/dossiers/${dossierId}/revisions/${revisionId}/attestations`;
  const requirementPath = (dossierId, revisionId) =>
    `handover/dossiers/${dossierId}/revisions/${revisionId}/attestation-requirement`;
  const attest = (dossierId, revision, body, options = {}) =>
    send(attestationsPath(dossierId, revision.id), { method: 'POST', key: randomUUID(), body, ...options });

  t.mock.timers.setTime(Date.parse(now));
  const dossier = checked(t, await dossierBody('Synthetic delivery dossier'), 201);
  const revision = await publish(dossier.id);
  const hash = revision.content_hash;

  await t.test('requires role, a published revision and a fresh re-authentication', async () => {
    checked(t, await send(requirementPath(dossier.id, revision.id), { method: 'PUT', cookie: cookies.viewer,
      body: { requiredSignatories: 2 } }), 403, 'FORBIDDEN');
    for (const requiredSignatories of [0, 21, '2', 2.5]) {
      checked(t, await send(requirementPath(dossier.id, revision.id), { method: 'PUT',
        body: { requiredSignatories } }), 400, 'VALIDATION_ERROR');
    }
    const configured = checked(t, await send(requirementPath(dossier.id, revision.id), { method: 'PUT', cookie: cookies.editor,
      body: { requiredSignatories: 2 } }), 200);
    t.assert.deepEqual([configured.required_signatories, configured.attested_count, configured.complete], [2, 0, false]);

    checked(t, await attest(dossier.id, revision, { authorityRoleId: holderGrant.id, text: 'Delivery confirmed.',
      revisionContentHash: hash }), 401, 'REAUTHENTICATION_REQUIRED');
    checked(t, await request('/api/auth/reauthenticate', { method: 'POST', cookie: cookies.owner,
      body: { password: 'Wrong-password!' } }), 401, 'REAUTHENTICATION_FAILED');
    const confirmed = await rotate('owner');
    t.assert.equal(confirmed.body.reauthenticated_at, now);

    const draftDossier = checked(t, await dossierBody('Synthetic draft dossier'), 201);
    const draft = checked(t, await send(`handover/dossiers/${draftDossier.id}/revisions`, { method: 'POST',
      body: { title: 'Draft issue', intendedUse: 'Delivery', excludedPlaceIds: [] } }), 201);
    checked(t, await attest(draftDossier.id, draft, { authorityRoleId: holderGrant.id, text: 'Too early.',
      revisionContentHash: 'a'.repeat(64) }), 409, 'ATTESTATION_REVISION_NOT_PUBLISHED');
  });

  let first;
  await t.test('binds the attestation to the person, organisation, authority and exact revision', async () => {
    const body = { authorityRoleId: holderGrant.id, text: 'Handover delivery attested.',
      revisionContentHash: hash };
    const key = randomUUID();
    first = checked(t, await attest(dossier.id, revision, body, { key }), 201);
    t.assert.deepEqual([first.attested_count, first.complete, first.required_signatories], [1, false, 2]);
    const [attestation] = first.attestations;
    t.assert.equal(attestation.position, 1);
    t.assert.equal(attestation.person.label, 'Example holder');
    t.assert.equal(attestation.person.company.label, 'Example Company');
    t.assert.equal(attestation.authority_role, 'verifier');
    t.assert.equal(attestation.application_role, 'owner');
    t.assert.equal(attestation.attested_at, now);
    t.assert.equal(attestation.hash_valid, true);
    t.assert.match(attestation.attestation_hash, /^[a-f0-9]{64}$/);
    t.assert.deepEqual(first.authorities.map(item => item.role), []);

    const replay = checked(t, await attest(dossier.id, revision, body, { key }), 201);
    t.assert.deepEqual(replay, first);
    checked(t, await attest(dossier.id, revision, { ...body, text: 'Different text.' }, { key }),
      409, 'IDEMPOTENCY_KEY_REUSED');
    checked(t, await attest(dossier.id, revision, { ...body, revisionContentHash: 'b'.repeat(64) }),
      409, 'ATTESTATION_REVISION_CHANGED');
    checked(t, await attest(dossier.id, revision, body), 409, 'ATTESTATION_DUPLICATE');
    checked(t, await send(requirementPath(dossier.id, revision.id), { method: 'PUT',
      body: { requiredSignatories: 3 } }), 409, 'ATTESTATION_REQUIREMENT_LOCKED');
    t.assert.equal(Number((await db.get('SELECT COUNT(*) AS count FROM handover_attestations WHERE revision_id = ?',
      revision.id)).count), 1);
    const audit = await db.get(`SELECT * FROM audit_events WHERE site_id = ? AND entity_type = 'handover_attestation'
      AND entity_id = ?`, site.id, attestation.id);
    t.assert.equal(audit.action, 'create');
    t.assert.equal(JSON.parse(audit.changes).text, 'Handover delivery attested.');
  });

  await t.test('rejects insufficient roles, unverified identities and cross-site references', async () => {
    const body = { authorityRoleId: holderGrant.id, text: 'Rejected.', revisionContentHash: hash };
    checked(t, await attest(dossier.id, revision, { ...body, authorityRoleId: viewerGrant.id },
      { cookie: cookies.viewer }), 403, 'REGISTRY_AUTHORITY_REQUIRED');
    checked(t, await attest(dossier.id, revision, body, { cookie: cookies.editor }), 403, 'REGISTRY_AUTHORITY_REQUIRED');
    checked(t, await attest(dossier.id, revision, { ...body, authorityRoleId: randomUUID() }),
      404, 'REGISTRY_NOT_FOUND');

    const foreignPerson = checked(t, await send(`people`, { method: 'POST', body: { reason, name: 'Foreign holder.' },
      siteId: other.id }), 201);
    const foreignGrant = checked(t, await send('authority-roles', { method: 'POST', siteId: other.id,
      body: { reason, personId: foreignPerson.id, role: 'verifier', validFrom: start, validTo: end } }), 201);
    checked(t, await attest(dossier.id, revision, { ...body, authorityRoleId: foreignGrant.id }),
      404, 'REGISTRY_NOT_FOUND');

    const otherDossier = checked(t, await request(`/api/sites/${other.id}/handover/dossiers`, { method: 'POST',
      cookie: cookies.owner, body: { title: 'Other site dossier' } }), 201);
    const otherRevision = checked(t, await request(`/api/sites/${other.id}/handover/dossiers/${otherDossier.id}/revisions`,
      { method: 'POST', cookie: cookies.owner,
        body: { title: 'Other issue', intendedUse: 'Delivery', excludedPlaceIds: [] } }), 201);
    const publishedOther = checked(t, await request(
      `/api/sites/${other.id}/handover/dossiers/${otherDossier.id}/revisions/${otherRevision.id}/publish`,
      { method: 'POST', cookie: cookies.owner }), 201);
    checked(t, await attest(dossier.id, publishedOther, { ...body, revisionContentHash: publishedOther.content_hash }),
      422, 'CROSS_SITE_REFERENCE');
  });

  await t.test('re-authentication is not reused beyond its short window', async () => {
    const later = checked(t, await dossierBody('Synthetic freshness dossier'), 201);
    const published = await publish(later.id);
    t.mock.timers.setTime(Date.parse(now) + 6 * 60 * 1000);
    checked(t, await attest(later.id, published, { authorityRoleId: holderGrant.id, text: 'Too late.',
      revisionContentHash: published.content_hash }), 401, 'REAUTHENTICATION_REQUIRED');
    t.mock.timers.setTime(Date.parse(now));
  });

  await t.test('H03: an expired or revoked delegation is re-evaluated on every attempt', async () => {
    t.mock.timers.setTime(Date.parse(midday));
    await rotate('verifier');
    const body = { authorityRoleId: holderGrant.id, text: 'Recipient confirmation.', revisionContentHash: hash };
    // A delegation received from another person is offered to its recipient,
    // even though the authority role belongs to the grantor.
    const offered = checked(t, await send(attestationsPath(dossier.id, revision.id), { cookie: cookies.verifier }), 200);
    t.assert.deepEqual(offered.authorities.map(item => [item.role, item.delegationId, item.holder.label]),
      [['verifier', delegated.id, 'Example holder']]);
    checked(t, await attest(dossier.id, revision, { ...body, delegationId: expired.id },
      { cookie: cookies.verifier }), 403, 'REGISTRY_AUTHORITY_REQUIRED');
    const recorded = checked(t, await attest(dossier.id, revision, { ...body, delegationId: delegated.id },
      { cookie: cookies.verifier }), 201);
    t.assert.deepEqual([recorded.attested_count, recorded.complete], [2, true]);
    const attestation = recorded.attestations[1];
    t.assert.equal(attestation.person.label, 'Example recipient');
    t.assert.equal(attestation.holder.label, 'Example holder');
    t.assert.equal(attestation.delegation.id, delegated.id);
    await rotate('owner');
    checked(t, await attest(dossier.id, revision, body), 409, 'ATTESTATION_SET_COMPLETE');

    const before = checked(t, await send(attestationsPath(dossier.id, revision.id)), 200).attestations;
    const revoked = checked(t, await send(`authority-delegations/${delegated.id}/revoke`, { method: 'POST',
      body: { reason, revision: delegated.revision } }), 200);
    t.assert.equal(revoked.revoked_at, midday);
    checked(t, await attest(dossier.id, revision, { ...body, delegationId: delegated.id },
      { cookie: cookies.verifier }), 403, 'REGISTRY_AUTHORITY_REQUIRED');
    const after = checked(t, await send(attestationsPath(dossier.id, revision.id)), 200).attestations;
    t.assert.deepEqual(after, before);
    t.assert.ok(after.every(row => row.hash_valid));
    t.assert.deepEqual(checked(t, await send(attestationsPath(dossier.id, revision.id),
      { cookie: cookies.verifier }), 200).authorities, []);
  });

  await t.test('H03: the issued attestation and its audit event stay unchanged after authority changes', async () => {
    await rotate('owner');
    const history = checked(t, await dossierBody('Synthetic revocation dossier'), 201);
    const issued = await publish(history.id);
    const body = { authorityRoleId: executorGrant.id, text: 'Execution attested.', revisionContentHash: issued.content_hash };
    const key = randomUUID();
    const recorded = checked(t, await attest(history.id, issued, body, { key }), 201);
    const [attestation] = recorded.attestations;
    const auditBefore = await db.get(`SELECT * FROM audit_events WHERE site_id = ?
      AND entity_type = 'handover_attestation' AND entity_id = ?`, site.id, attestation.id);
    const attestationsBefore = checked(t, await send(attestationsPath(history.id, issued.id)), 200).attestations;

    checked(t, await send(`authority-roles/${executorGrant.id}/revoke`, { method: 'POST',
      body: { reason, revision: executorGrant.revision } }), 200);
    checked(t, await attest(history.id, issued, body, { key }), 403, 'REGISTRY_AUTHORITY_REQUIRED');

    const attestationsAfter = checked(t, await send(attestationsPath(history.id, issued.id)), 200).attestations;
    t.assert.deepEqual(attestationsAfter, attestationsBefore);
    t.assert.equal(attestationsAfter[0].hash_valid, true);
    const auditAfter = await db.all(`SELECT * FROM audit_events WHERE site_id = ?
      AND entity_type = 'handover_attestation' AND entity_id = ?`, site.id, attestation.id);
    t.assert.deepEqual(auditAfter.map(row => ({ ...row })), [{ ...auditBefore }]);
    t.assert.equal(attestationsAfter[0].text, 'Execution attested.');

    // A rename after the fact never rewrites the recorded identity snapshot.
    await send(`people/${person.id}`, { method: 'PATCH', cookie: cookies.editor,
      body: { reason, revision: person.revision, name: 'Example holder renamed' } });
    const renamed = checked(t, await send(attestationsPath(history.id, issued.id)), 200).attestations;
    t.assert.deepEqual(renamed, attestationsBefore);
  });

  await t.test('H04: supersession keeps the historical attestations and blocks the replaced revision', async () => {
    const before = checked(t, await send(attestationsPath(dossier.id, revision.id)), 200);
    checked(t, await send(`handover/dossiers/${dossier.id}/revisions/${revision.id}/supersede`,
      { method: 'POST', body: {} }), 201);
    const after = checked(t, await send(attestationsPath(dossier.id, revision.id)), 200);
    t.assert.deepEqual(after.attestations, before.attestations);
    t.assert.equal(after.revision_status, 'superseded');
    t.assert.ok(after.attestations.every(row => row.hash_valid));
    checked(t, await attest(dossier.id, revision, { authorityRoleId: holderGrant.id, text: 'Stale revision.',
      revisionContentHash: hash }), 409, 'ATTESTATION_REVISION_SUPERSEDED');
    const detail = checked(t, await send(`handover/dossiers/${dossier.id}`), 200);
    const draft = detail.revisions.find(row => row.status === 'draft');
    checked(t, await attest(dossier.id, draft, { authorityRoleId: holderGrant.id, text: 'Draft revision.',
      revisionContentHash: draft.content_hash ?? 'c'.repeat(64) }), 409, 'ATTESTATION_REVISION_NOT_PUBLISHED');
  });

  await t.test('a revoked and recreated account link cannot attest the same person twice', async () => {
    const relinkDossier = checked(t, await dossierBody('Synthetic relink dossier'), 201);
    const relinkRevision = await publish(relinkDossier.id);
    checked(t, await send(requirementPath(relinkDossier.id, relinkRevision.id), { method: 'PUT',
      body: { requiredSignatories: 2 } }), 200);
    await rotate('owner');
    const body = { authorityRoleId: holderGrant.id, text: 'First identity.',
      revisionContentHash: relinkRevision.content_hash };
    checked(t, await attest(relinkDossier.id, relinkRevision, body), 201);
    t.assert.deepEqual(checked(t, await send(attestationsPath(relinkDossier.id, relinkRevision.id)), 200).authorities, []);

    checked(t, await send(`account-links/${ownerLink.id}/revoke`, { method: 'POST',
      body: { reason, revision: ownerLink.revision } }), 200);
    const replacement = await create('account-links', { personId: person.id, accountId: users.owner.id });
    t.assert.notEqual(replacement.id, ownerLink.id);
    t.assert.deepEqual(checked(t, await send(attestationsPath(relinkDossier.id, relinkRevision.id)), 200).authorities, []);
    await rotate('owner');
    checked(t, await attest(relinkDossier.id, relinkRevision, body), 409, 'ATTESTATION_DUPLICATE');
    t.assert.equal(Number((await db.get('SELECT COUNT(*) AS count FROM handover_attestations WHERE revision_id = ?',
      relinkRevision.id)).count), 1);
  });

  await t.test('the attestation table is append-only at the database level', async () => {
    const row = await db.get('SELECT * FROM handover_attestations WHERE site_id = ? LIMIT 1', site.id);
    await t.assert.rejects(db.run('UPDATE handover_attestations SET text = ? WHERE id = ?', 'Tampered.', row.id),
      /append-only/i);
    await t.assert.rejects(db.run('DELETE FROM handover_attestations WHERE id = ?', row.id), /append-only/i);
  });
});
