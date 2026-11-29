import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { createServer } from '../server/http.mjs';
import { migrate } from '../server/migrations/index.mjs';
import { createSite } from '../server/repository.mjs';
import { createPlace } from '../server/places.mjs';
import {
  addRevisionRef, createDossier, createRevision, getDossier, getRevision, handoverContentHash,
  listDossiers, publishRevision, removeRevisionRef, renameDossier, supersedeRevision, updateDraftRevision,
} from '../server/handover-dossiers.mjs';
import { translatePlaceholders } from '../server/storage/pg.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';
import { isPg, openSqliteTestDb, openTestDb } from './helpers/db.mjs';

async function pgliteDatabase(t) {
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
    : await pgliteDatabase(t);
  t.after(fixture.close);
  return fixture.db;
}

async function insertAsset(db, siteId, placeId, userId, at) {
  const assetId = randomUUID();
  await db.run(`INSERT INTO assets (id, site_id, tag, name, category, status, installed_on, created_at, updated_at)
    VALUES (?, ?, ?, 'Synthetic pump', 'mechanical', 'installed', '2026-01-01', ?, ?)`,
  assetId, siteId, `PUMP-${assetId.slice(0, 8)}`, at, at);
  await db.run(`INSERT INTO asset_positions (asset_id, place_id, site_id, valid_from, created_by, recorded_path)
    VALUES (?, ?, ?, ?, ?, ?)`, assetId, placeId, siteId, at, userId,
  JSON.stringify([{ id: placeId, kind: 'room', name: 'Synthetic room' }]));
  return assetId;
}

async function insertAttachment(db, siteId, name, userId, at) {
  const id = randomUUID();
  await db.run(`INSERT INTO attachments
    (id, site_id, entity_type, entity_id, filename, mime, size, content_sha256, storage_locator,
     uploaded_by, created_at) VALUES (?, ?, 'site', ?, ?, 'application/pdf', 12, ?, ?, ?, ?)`,
  id, siteId, siteId, name, '0'.repeat(64), `synthetic/${id}/v1`, userId, at);
  await db.run(`INSERT INTO attachment_locations
    (id, site_id, attachment_id, version, source, place_id, recorded_path, linked_at, linked_by)
    SELECT ?, ?, ?, 1, 'attachment', id, ?, ?, ? FROM places WHERE site_id = ? ORDER BY id LIMIT 1`,
  randomUUID(), siteId, id, JSON.stringify([{ id: 'room', kind: 'room', name: 'Evidence room' }]), at, userId, siteId);
  return id;
}

for (const driver of ['sqlite', 'pg']) test(`handover dossier domain ${driver === 'pg' && !isPg ? 'PGlite' : driver}`, async t => {
  const db = await database(t, driver);
  const site = await createSite(db, { code: `HANDOVER-${randomUUID().slice(0, 8)}`, name: 'Synthetic handover site' });
  const other = await createSite(db, { code: `OTHER-${randomUUID().slice(0, 8)}`, name: 'Other handover site' });
  const { users, cookies } = await authFixture(db, site);
  await db.run('INSERT INTO site_members VALUES (?, ?, ?)', other.id, users.owner.id, 'owner');
  const place = await createPlace(db, { siteId: site.id, kind: 'room', name: 'Synthetic room' }, users.owner);
  const otherPlace = await createPlace(db, { siteId: other.id, kind: 'room', name: 'Other room' }, users.owner);
  const at = '2026-01-02T10:00:00.000Z';
  const assetId = await insertAsset(db, site.id, place.id, users.owner.id, at);
  const documentId = await insertAttachment(db, site.id, 'Synthetic manual.pdf', users.owner.id, at);

  await t.test('permission matrix keeps viewers read-only and lets editors mutate', async () => {
    await t.assert.rejects(() => createDossier(db, { siteId: site.id, title: 'Blocked dossier' }, users.viewer),
      { status: 403, code: 'FORBIDDEN' });
    const dossier = await createDossier(db, { siteId: site.id, title: 'Synthetic dossier' }, users.editor);
    t.assert.equal((await getDossier(db, dossier.id, users.viewer)).title, 'Synthetic dossier');
    t.assert.deepEqual((await listDossiers(db, { siteId: site.id }, users.viewer)).map(row => [row.id, row.revision_count, row.current_revision]),
      [[dossier.id, 0, null]]);
    t.assert.ok(await db.get(`SELECT id FROM audit_events WHERE site_id = ? AND entity_type = 'handover_dossier'
      AND entity_id = ? AND action = 'create'`, site.id, dossier.id));
    await t.assert.rejects(() => renameDossier(db, dossier.id, { title: 'Blocked rename' }, users.viewer),
      { status: 403, code: 'FORBIDDEN' });
    const renamed = await renameDossier(db, dossier.id, { title: 'Synthetic delivery dossier' }, users.owner);
    t.assert.equal(renamed.title, 'Synthetic delivery dossier');
    const revision = await createRevision(db, {
      dossierId: dossier.id, title: 'Issue 1', intendedUse: 'Delivery documentation only', excludedPlaceIds: [],
    }, users.editor);
    t.assert.equal(revision.status, 'draft');
    await t.assert.rejects(() => createRevision(db, {
      dossierId: dossier.id, title: 'Blocked issue', intendedUse: 'Blocked', excludedPlaceIds: [],
    }, users.viewer), { status: 403, code: 'FORBIDDEN' });
  });

  await t.test('validates explicit selections and reports cross-site references distinctly', async () => {
    const dossier = await createDossier(db, { siteId: site.id, title: 'Validation dossier' }, users.owner);
    await t.assert.rejects(() => createRevision(db, {
      dossierId: dossier.id, title: 'Cross-site', intendedUse: 'Delivery', excludedPlaceIds: [otherPlace.id],
    }, users.owner), { status: 422, code: 'CROSS_SITE_REFERENCE' });
    await t.assert.rejects(() => createRevision(db, {
      dossierId: dossier.id, title: 'Missing', intendedUse: 'Delivery', excludedPlaceIds: [randomUUID()],
    }, users.owner), { status: 404, code: 'REFERENCE_NOT_FOUND' });
    const revision = await createRevision(db, {
      dossierId: dossier.id, title: 'Valid selection', intendedUse: 'Delivery', excludedPlaceIds: [place.id],
    }, users.owner);
    t.assert.deepEqual(revision.excluded_place_ids, [place.id]);
    await t.assert.rejects(() => addRevisionRef(db, revision.id, { refKind: 'place', refId: otherPlace.id }, users.owner),
      { status: 422, code: 'CROSS_SITE_REFERENCE' });
    await t.assert.rejects(() => addRevisionRef(db, revision.id, { refKind: 'unknown', refId: place.id }, users.owner),
      { status: 400, code: 'VALIDATION_ERROR' });
  });

  await t.test('publishes a frozen snapshot with resolved labels, statuses, paths and deterministic hash', async () => {
    const dossier = await createDossier(db, { siteId: site.id, title: 'Published dossier' }, users.owner);
    const revision = await createRevision(db, {
      dossierId: dossier.id, title: 'Published issue', intendedUse: 'Handover delivery documentation', excludedPlaceIds: [],
    }, users.owner);
    const placeRef = await addRevisionRef(db, revision.id, { refKind: 'place', refId: place.id, position: 1 }, users.owner);
    await addRevisionRef(db, revision.id, { refKind: 'asset', refId: assetId, position: 2 }, users.owner);
    await addRevisionRef(db, revision.id, { refKind: 'document', refId: documentId, position: 3 }, users.owner);
    t.assert.match(placeRef.refs[0].recorded_path, /Synthetic room/);

    await db.run('UPDATE places SET name = ?, archived_at = ? WHERE id = ?',
      'Synthetic room renamed', '2026-02-01T10:00:00.000Z', place.id);
    await db.run(`UPDATE assets SET name = 'Synthetic pump replaced', status = 'decommissioned', updated_at = ? WHERE id = ?`,
      '2026-02-01T10:00:00.000Z', assetId);
    const published = await publishRevision(db, revision.id, users.editor);
    t.assert.equal(published.status, 'published');
    t.assert.match(published.content_hash, /^[a-f0-9]{64}$/);
    t.assert.equal(published.hash_valid, true);
    t.assert.equal(published.refs.find(ref => ref.ref_kind === 'place').label, 'Synthetic room renamed');
    t.assert.equal(published.refs.find(ref => ref.ref_kind === 'place').ref_status, 'archived');
    t.assert.equal(published.refs.find(ref => ref.ref_kind === 'asset').ref_status, 'decommissioned');
    t.assert.match(published.refs.find(ref => ref.ref_kind === 'place').recorded_path, /Synthetic room renamed/);
    t.assert.equal(handoverContentHash({ ...published, excluded_place_ids: JSON.stringify(published.excluded_place_ids) },
      published.refs), published.content_hash);
    t.assert.equal((await getDossier(db, dossier.id, users.viewer)).current_revision_id, revision.id);

    for (const operation of [
      () => updateDraftRevision(db, revision.id, { title: 'Tampered title' }, users.owner),
      () => addRevisionRef(db, revision.id, { refKind: 'evidence', refId: documentId }, users.owner),
      () => removeRevisionRef(db, revision.id, published.refs[0].id, users.owner),
      () => publishRevision(db, revision.id, users.owner),
    ]) await t.assert.rejects(operation, { status: 409, code: 'HANDOVER_REVISION_IMMUTABLE' });

    await db.run('UPDATE handover_revision_refs SET label = ? WHERE id = ?', 'Tampered label', published.refs[0].id);
    t.assert.equal((await getRevision(db, revision.id, users.viewer)).hash_valid, false);
  });

  await t.test('supersession preserves the issued revision and creates an empty explicit-selection draft', async () => {
    const dossier = await createDossier(db, { siteId: site.id, title: 'Lineage dossier' }, users.owner);
    const first = await createRevision(db, {
      dossierId: dossier.id, title: 'Issue A', intendedUse: 'Delivery A', excludedPlaceIds: [place.id],
      validUntil: '2028-01-01', completionDue: '2027-01-01',
    }, users.owner);
    await addRevisionRef(db, first.id, { refKind: 'place', refId: place.id }, users.owner);
    const published = await publishRevision(db, first.id, users.owner);
    const before = await getRevision(db, first.id, users.owner);
    const successor = await supersedeRevision(db, first.id, users.editor);
    const issued = await getRevision(db, first.id, users.viewer);
    t.assert.equal(issued.status, 'superseded');
    t.assert.equal(issued.hash_valid, true);
    t.assert.deepEqual(issued.refs.map(ref => [ref.id, ref.label, ref.ref_status, ref.recorded_path]),
      before.refs.map(ref => [ref.id, ref.label, ref.ref_status, ref.recorded_path]));
    t.assert.equal(issued.content_hash, published.content_hash);
    t.assert.equal(successor.status, 'draft');
    t.assert.equal(successor.supersedes_id, first.id);
    t.assert.equal(successor.revision, 2);
    t.assert.deepEqual(successor.refs, []);
    t.assert.equal(successor.title, first.title);
    t.assert.deepEqual(successor.excluded_place_ids, [place.id]);
    await t.assert.rejects(() => updateDraftRevision(db, first.id, { title: 'Blocked' }, users.owner),
      { status: 409, code: 'HANDOVER_REVISION_IMMUTABLE' });

    const directDossier = await createDossier(db, { siteId: site.id, title: 'Create revision lineage dossier' }, users.owner);
    const directFirst = await createRevision(db, {
      dossierId: directDossier.id, title: 'Direct issue 1', intendedUse: 'Delivery', excludedPlaceIds: [],
    }, users.owner);
    await publishRevision(db, directFirst.id, users.owner);
    const directSecond = await createRevision(db, {
      dossierId: directDossier.id, supersedesId: directFirst.id, title: 'Direct issue 2', intendedUse: 'Delivery two',
      excludedPlaceIds: [],
    }, users.editor);
    t.assert.equal((await getRevision(db, directFirst.id, users.owner)).status, 'superseded');
    t.assert.deepEqual([directSecond.revision, directSecond.supersedes_id, directSecond.refs],
      [2, directFirst.id, []]);
  });

  await t.test('publishing cannot skip the current published lineage', async () => {
    const lineage = await createDossier(db, { siteId: site.id, title: 'Publish lineage guard' }, users.owner);
    const firstDraft = await createRevision(db, {
      dossierId: lineage.id, title: 'First pre-publication draft', intendedUse: 'Delivery', excludedPlaceIds: [],
    }, users.owner);
    const secondDraft = await createRevision(db, {
      dossierId: lineage.id, title: 'Second pre-publication draft', intendedUse: 'Delivery', excludedPlaceIds: [],
    }, users.owner);

    await publishRevision(db, secondDraft.id, users.owner);
    await t.assert.rejects(() => publishRevision(db, firstDraft.id, users.owner), {
      status: 409, code: 'HANDOVER_SUPERSEDES_REQUIRED',
      message: 'a newer published revision exists; create a new draft that supersedes it',
    });

    const detail = await getDossier(db, lineage.id, users.viewer);
    t.assert.equal(detail.current_revision_id, secondDraft.id);
    t.assert.deepEqual(detail.revisions.filter(row => row.status === 'published').map(row => row.id), [secondDraft.id]);
  });

  await t.test('site-scoped HTTP routes cover the dossier and revision workflow', async () => {
    const server = createServer(db);
    t.after(() => server.close());
    const request = requestListener(server);
    const base = `/api/sites/${site.id}/handover/dossiers`;
    const created = await request(base, { method: 'POST', cookie: cookies.editor, body: { title: 'HTTP dossier' } });
    t.assert.equal(created.status, 201);
    t.assert.equal((await request(base, { cookie: cookies.viewer })).status, 200);
    const dossierPath = `${base}/${created.body.id}`;
    const revision = await request(`${dossierPath}/revisions`, {
      method: 'POST', cookie: cookies.editor,
      body: { title: 'HTTP issue', intendedUse: 'Delivery documentation', excludedPlaceIds: [] },
    });
    t.assert.equal(revision.status, 201);
    const revisionPath = `${dossierPath}/revisions/${revision.body.id}`;
    t.assert.equal((await request(`${revisionPath}/refs`, {
      method: 'POST', cookie: cookies.editor, body: { refKind: 'place', refId: place.id },
    })).status, 201);
    const removable = await request(`${revisionPath}/refs`, {
      method: 'POST', cookie: cookies.editor, body: { refKind: 'asset', refId: assetId },
    });
    t.assert.equal(removable.status, 201);
    const assetRef = removable.body.refs.find(ref => ref.ref_kind === 'asset');
    t.assert.equal((await request(`${revisionPath}/refs/${assetRef.id}`, {
      method: 'DELETE', cookie: cookies.editor,
    })).status, 200);
    const removalAudit = await db.get(`SELECT changes FROM audit_events WHERE site_id = ?
      AND entity_type = 'handover_revision' AND entity_id = ? AND changes LIKE ?
      ORDER BY at DESC LIMIT 1`, site.id, revision.body.id, '%"reference":{"from":%"to":null}%');
    const removalChanges = JSON.parse(removalAudit.changes);
    t.assert.equal(removalChanges.reference.from.id, assetRef.id);
    t.assert.equal(removalChanges.reference.to, null);
    t.assert.equal((await request(revisionPath, {
      method: 'PATCH', cookie: cookies.editor, body: { title: 'HTTP issue edited' },
    })).status, 200);
    t.assert.equal((await request(revisionPath, { cookie: cookies.viewer })).body.hash_valid, null);
    t.assert.equal((await request(`${revisionPath}/publish`, { method: 'POST', cookie: cookies.owner })).status, 201);
    const successor = await request(`${revisionPath}/supersede`, { method: 'POST', cookie: cookies.owner, body: {} });
    t.assert.equal(successor.status, 201);
    t.assert.equal(successor.body.supersedes_id, revision.body.id);
    t.assert.equal((await request(dossierPath, { method: 'PATCH', cookie: cookies.editor, body: { title: 'HTTP dossier renamed' } })).status, 200);
    const detail = await request(dossierPath, { cookie: cookies.viewer });
    t.assert.deepEqual(detail.body.revisions.map(row => row.status), ['draft', 'superseded']);
  });

  await t.test('concurrent HTTP publications produce exactly one 201 and one 409', async () => {
    const dossier = await createDossier(db, { siteId: site.id, title: 'Concurrency dossier' }, users.owner);
    const revision = await createRevision(db, {
      dossierId: dossier.id, title: 'Concurrent issue', intendedUse: 'Delivery', excludedPlaceIds: [],
    }, users.owner);
    const server = createServer(db);
    t.after(() => server.close());
    const request = requestListener(server);
    const path = `/api/sites/${site.id}/handover/dossiers/${dossier.id}/revisions/${revision.id}/publish`;
    const results = await Promise.all([
      request(path, { method: 'POST', cookie: cookies.editor }),
      request(path, { method: 'POST', cookie: cookies.owner }),
    ]);
    t.assert.deepEqual(results.map(result => result.status).sort(), [201, 409]);
    // The loser may see the publication in flight (CONFLICT) or already committed (IMMUTABLE).
    t.assert.ok(['HANDOVER_REVISION_CONFLICT', 'HANDOVER_REVISION_IMMUTABLE'].includes(results.find(result => result.status === 409).body.code));
    t.assert.equal((await getRevision(db, revision.id, users.viewer)).status, 'published');
  });
});
