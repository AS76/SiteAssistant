import test from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { PGlite } from '@electric-sql/pglite';
import { createServer } from '../server/http.mjs';
import { migrate } from '../server/migrations/index.mjs';
import { createSite, createTask, createAttachment } from '../server/repository.mjs';
import { createPlace } from '../server/places.mjs';
import {
  addRevisionRef, createDossier, createRevision, publishRevision, supersedeRevision,
} from '../server/handover-dossiers.mjs';
import { createAttestation, attestationHash } from '../server/handover-attestations.mjs';
import { createReleaseDecision, recordReleaseStateEvent } from '../server/handover-releases.mjs';
import { writeRegistry } from '../server/site-registry.mjs';
import { listAuditEvents } from '../server/audit.mjs';
import {
  prepareHandoverExport, exportZipChunks, buildExportManifest, canonicalJsonBytes,
  MAX_EXPORT_ATTACHMENT_BYTES, MAX_EXPORT_ATTACHMENTS, MAX_EXPORT_REFS,
} from '../server/handover-export.mjs';
import { zipStoreChunks } from '../server/zip-store.mjs';
import { ObjectStorageError } from '../server/s3.mjs';
import { translatePlaceholders } from '../server/storage/pg.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';
import { isPg, openSqliteTestDb, openTestDb } from './helpers/db.mjs';
import { MemoryObjectStorage, syntheticProvenance } from './helpers/object-storage.mjs';
import { readZipStore, sha256Hex } from './helpers/zip.mjs';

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
  t.assert.equal(response.status, status, Buffer.isBuffer(response.body)
    ? response.body.subarray(0, 200).toString('utf8') : JSON.stringify(response.body));
  if (code) t.assert.equal(response.body.code, code);
  return response;
}

const jsonEntry = (zip, name) => JSON.parse(zip.entries.find(entry => entry.name === name).data.toString('utf8'));

async function insertRefsBulk(db, revisionId, rows) {
  const at = new Date().toISOString();
  for (let start = 0; start < rows.length; start += 80) {
    const batch = rows.slice(start, start + 80);
    const placeholders = batch.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ');
    const values = [];
    for (const row of batch) {
      values.push(randomUUID(), revisionId, row.refKind, row.refId, row.label, row.status,
        row.path ?? null, row.position, at);
    }
    await db.run(`INSERT INTO handover_revision_refs
      (id, revision_id, ref_kind, ref_id, label, ref_status, recorded_path, position, created_at)
      VALUES ${placeholders}`, ...values);
  }
}

async function insertAttachmentsBulk(db, { siteId, count, userId }) {
  const at = new Date().toISOString();
  const ids = [];
  for (let index = 0; index < count; index++) ids.push(randomUUID());
  for (let start = 0; start < ids.length; start += 40) {
    const batch = ids.slice(start, start + 40);
    const placeholders = batch.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ');
    const values = [];
    for (const id of batch) {
      values.push(id, siteId, 'site', siteId, `Synthetic bulk ${id.slice(0, 8)}.pdf`, 'application/pdf',
        1, '0'.repeat(64), `attachments/${siteId}/${id}/v1`, userId, at);
    }
    await db.run(`INSERT INTO attachments
      (id, site_id, entity_type, entity_id, filename, mime, size, content_sha256, storage_locator, uploaded_by, created_at)
      VALUES ${placeholders}`, ...values);
  }
  return ids;
}

for (const driver of ['sqlite', 'pg']) test(`handover export ${driver === 'pg' && !isPg ? 'PGlite' : driver}`, async t => {
  const db = await database(t, driver);
  const site = await createSite(db, { code: `EXPORT-${randomUUID().slice(0, 8)}`, name: 'Synthetic export site' });
  const other = await createSite(db, { code: `OTHER-${randomUUID().slice(0, 8)}`, name: 'Other synthetic export site' });
  const { users, cookies } = await authFixture(db, site);
  await db.run("INSERT INTO site_members VALUES (?, ?, 'owner')", other.id, users.owner.id);
  const storage = new MemoryObjectStorage();
  const place = await createPlace(db, { siteId: site.id, kind: 'room', name: 'Synthetic room' }, users.owner);
  const server = createServer(db, { storage });
  t.after(() => server.close());
  const request = requestListener(server);
  const exportPath = (dossierId, query = '', siteId = site.id) =>
    `/api/sites/${siteId}/handover/dossiers/${dossierId}/export${query}`;

  const upload = async (name, options = {}) => {
    const bytes = options.bytes ?? Buffer.from(`%PDF-1.4\nSynthetic export evidence ${name}\n%%EOF\n`);
    const entityType = options.entityType ?? 'site';
    const entityId = options.entityId ?? site.id;
    const siteId = options.siteId ?? site.id;
    const file = await createAttachment(db, {
      entity_type: entityType, entity_id: entityId, filename: name,
      content_type: options.contentType ?? 'application/pdf',
      data_base64: bytes.toString('base64'), provenance: syntheticProvenance,
    }, users.owner, options.storage ?? storage);
    return { file, bytes, locator: `attachments/${siteId}/${file.id}/v1` };
  };

  const publishDossier = async ({
    title = 'Synthetic export dossier', revisionTitle = 'Issue 1',
    intendedUse = 'Handover delivery documentation', refs = [],
  } = {}) => {
    const dossier = await createDossier(db, { siteId: site.id, title }, users.owner);
    const draft = await createRevision(db, {
      dossierId: dossier.id, title: revisionTitle, intendedUse, excludedPlaceIds: [],
    }, users.owner);
    for (const ref of refs) await addRevisionRef(db, draft.id, ref, users.owner);
    const revision = await publishRevision(db, draft.id, users.owner);
    return { dossier, revision };
  };

  const registryWrite = async (collection, input) =>
    writeRegistry(db, { siteId: site.id, collection, action: 'create' },
      { reason: 'Synthetic export fixture', ...input }, users.owner);

  const attestRevision = async (dossier, revision, authorityRoleId, text) => {
    const session = await db.get('SELECT id FROM sessions WHERE user_id = ? ORDER BY created_at DESC LIMIT 1',
      users.owner.id);
    users.owner.session_id = session.id;
    await db.run('UPDATE sessions SET reauthenticated_at = ? WHERE id = ?', new Date().toISOString(), session.id);
    return await createAttestation(db, revision.id, {
      authorityRoleId, text, revisionContentHash: revision.content_hash,
    }, users.owner, { siteId: site.id, dossierId: dossier.id });
  };

  const person = await registryWrite('people', { name: 'Synthetic attestor' });
  const company = await registryWrite('companies', { name: 'Synthetic Company' });
  await registryWrite('affiliations', {
    personId: person.id, companyId: company.id, relationship: 'contracted', source: 'manual',
    validFrom: '2020-01-01T00:00:00.000Z',
  });
  await registryWrite('account-links', { personId: person.id, accountId: users.owner.id });
  const authorityRole = await registryWrite('authority-roles', {
    personId: person.id, role: 'verifier',
    validFrom: '2020-01-01T00:00:00.000Z', validTo: '2035-01-01T00:00:00.000Z',
  });

  const baseAttachment = await upload('Synthetic evidence.pdf');
  const base = await publishDossier({
    title: 'Synthetic handover dossier',
    refs: [
      { refKind: 'place', refId: place.id, position: 1 },
      { refKind: 'document', refId: baseAttachment.file.id, position: 2 },
    ],
  });
  const baseAttestation = await attestRevision(base.dossier, base.revision, authorityRole.id,
    'Synthetic handover delivery attested.');
  const baseDecision = await createReleaseDecision(db, base.dossier.id, {
    outcome: 'released_for_defined_use', revisionId: base.revision.id,
    scope: [{ kind: 'place', id: place.id }], users: [{ role: 'viewer' }],
    validity: { indefinite: true },
  }, users.owner, { siteId: site.id });
  await recordReleaseStateEvent(db, base.dossier.id, {
    kind: 'suspension', decisionId: baseDecision.id, reason: 'Synthetic suspension',
  }, users.owner, { siteId: site.id });

  await t.test('exports a verifiable ZIP with manifest, snapshot, PDF, attestation and attachment', async t => {
    const response = checked(t, await request(exportPath(base.dossier.id), { cookie: cookies.viewer }), 200);
    t.assert.equal(response.headers['content-type'], 'application/zip');
    t.assert.equal(response.headers['content-disposition'],
      'attachment; filename="handover-dossier-1-it.zip"');
    t.assert.match(response.headers['x-export-sha256'], /^[a-f0-9]{64}$/);
    t.assert.ok(Number.isFinite(Date.parse(response.headers['x-export-generated-at'])));
    t.assert.equal(response.headers['cache-control'], 'no-store');
    t.assert.equal(response.headers['x-content-type-options'], 'nosniff');

    const zip = readZipStore(response.body);
    const entries = new Map(zip.entries.map(entry => [entry.name, entry]));
    const manifestEntry = entries.get('manifest.json');
    t.assert.ok(manifestEntry);
    t.assert.equal(response.headers['x-export-sha256'], sha256Hex(manifestEntry.data));
    t.assert.match(zip.commentJson.export_id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    t.assert.equal(zip.commentJson.generated_at, response.headers['x-export-generated-at']);

    const manifest = JSON.parse(manifestEntry.data.toString('utf8'));
    t.assert.equal(manifest.format, 'siteassistant-handover-dossier-export');
    t.assert.equal(manifest.format_version, 1);
    t.assert.equal(manifest.zip_profile, 'store-no-zip64');
    t.assert.equal(manifest.text_encoding, 'WinAnsi');
    t.assert.equal(manifest.site_id, site.id);
    t.assert.equal(manifest.dossier_id, base.dossier.id);
    t.assert.equal(manifest.dossier_title, 'Synthetic handover dossier');
    t.assert.equal(manifest.revision_id, base.revision.id);
    t.assert.equal(manifest.revision_number, 1);
    t.assert.equal(manifest.revision_status, 'published');
    t.assert.equal(manifest.supersedes_id, null);
    t.assert.equal(manifest.revision_content_hash, base.revision.content_hash);
    t.assert.equal(manifest.hash_valid, true);
    t.assert.equal(manifest.hash_status, 'verified');
    t.assert.equal(manifest.restricted_refs_excluded, 0);
    t.assert.deepEqual(manifest.attestation, { required_signatories: 1, attested_count: 1, complete: true });
    t.assert.deepEqual(manifest.limits, {
      max_attachment_bytes: MAX_EXPORT_ATTACHMENT_BYTES, max_attachments: MAX_EXPORT_ATTACHMENTS,
      max_refs: MAX_EXPORT_REFS,
    });
    t.assert.ok(manifest.declarations.some(text => /not a digital signature/i.test(text)));
    t.assert.equal(Object.hasOwn(manifest, 'generated_at'), false);
    t.assert.equal(Object.hasOwn(manifest, 'export_id'), false);
    t.assert.ok(!manifestEntry.data.toString('utf8').includes(zip.commentJson.export_id));
    t.assert.ok(!manifestEntry.data.toString('utf8').includes(response.headers['x-export-generated-at']));

    const expectedAttestationPath = `attestations/001-${baseAttestation.attestations[0].id}.json`;
    const expectedAttachmentPath = `attachments/${baseAttachment.file.id}/${baseAttachment.file.filename}`;
    t.assert.deepEqual([...entries.keys()].sort(), [
      expectedAttachmentPath, expectedAttestationPath, 'dossier.json', 'manifest.json', 'summary.pdf',
    ].sort());
    t.assert.equal(manifest.files.length, 4);
    t.assert.equal(manifest.unavailable.length, 0);
    for (const file of manifest.files) {
      t.assert.notEqual(file.path, 'manifest.json');
      const entry = entries.get(file.path);
      t.assert.ok(entry, `missing ZIP entry ${file.path}`);
      t.assert.equal(entry.data.length, file.size);
      t.assert.equal(entry.sha256, file.sha256);
      t.assert.equal(file.integrity, 'verified');
      t.assert.equal(entry.flags, 0x0800);
      t.assert.equal(entry.method, 0);
      t.assert.equal(entry.modTime, 0);
      t.assert.equal(entry.modDate, 33);
    }
    const attachmentFile = manifest.files.find(file => file.kind === 'attachment');
    t.assert.equal(attachmentFile.path, expectedAttachmentPath);
    t.assert.equal(attachmentFile.attachment_id, baseAttachment.file.id);
    t.assert.equal(attachmentFile.filename, baseAttachment.file.filename);
    t.assert.equal(attachmentFile.sha256, sha256Hex(baseAttachment.bytes));
    t.assert.equal(attachmentFile.size, baseAttachment.bytes.length);

    const dossier = jsonEntry(zip, 'dossier.json');
    t.assert.equal(dossier.site.id, site.id);
    t.assert.equal(dossier.dossier.id, base.dossier.id);
    t.assert.equal(dossier.revision.id, base.revision.id);
    t.assert.equal(dossier.revision.content_hash, base.revision.content_hash);
    t.assert.equal(dossier.refs.find(ref => ref.ref_kind === 'place').ref_id, place.id);
    const documentRef = dossier.refs.find(ref => ref.ref_kind === 'document');
    t.assert.equal(documentRef.ref_id, baseAttachment.file.id);
    t.assert.equal(documentRef.package_path, expectedAttachmentPath);
    t.assert.equal(documentRef.availability, 'included');
    t.assert.equal(dossier.attestations.length, 1);
    t.assert.equal(dossier.attestations[0].revision_content_hash, base.revision.content_hash);
    t.assert.equal(dossier.release_decisions.length, 1);
    t.assert.equal(dossier.release_decisions[0].outcome, 'released_for_defined_use');
    t.assert.equal(dossier.release_state_events.length, 1);
    t.assert.equal(dossier.release_state_events[0].kind, 'suspension');
    t.assert.equal(Object.hasOwn(dossier.release_decisions[0], 'effective_state'), false);
    t.assert.ok(!entries.get('dossier.json').data.toString('utf8').includes(response.headers['x-export-generated-at']));

    const attestationFile = jsonEntry(zip, expectedAttestationPath);
    t.assert.equal(attestationFile.id, baseAttestation.attestations[0].id);
    t.assert.equal(attestationFile.attestation_hash, baseAttestation.attestations[0].attestation_hash);
    t.assert.equal(attestationFile.hash_valid, true);
    t.assert.equal(attestationHash(attestationFile), attestationFile.attestation_hash);
    t.assert.equal(attestationFile.evidence.person.label, 'Synthetic attestor');

    const pdfBytes = entries.get('summary.pdf').data;
    const pdfText = pdfBytes.toString('latin1');
    t.assert.ok(pdfText.startsWith('%PDF-1.4'));
    t.assert.ok(pdfText.includes('/WinAnsiEncoding'));
    t.assert.ok(pdfText.includes(base.dossier.id));
    t.assert.ok(pdfText.includes(base.revision.id));
    t.assert.ok(pdfText.includes(base.revision.content_hash));
    t.assert.ok(pdfText.includes(baseAttestation.attestations[0].attestation_hash));
    t.assert.ok(pdfText.includes(attachmentFile.sha256));
    t.assert.ok(pdfText.includes('Dossier probatorio di handover'));
    t.assert.ok(pdfText.includes('non è una firma digitale'));
    t.assert.ok(!pdfText.includes('/CreationDate'));
    t.assert.ok(!pdfText.includes('/ModDate'));
    t.assert.ok(!pdfText.includes(response.headers['x-export-generated-at']));

    const auditEvents = await listAuditEvents(db, {
      siteId: site.id, entityType: 'handover_dossier', entityId: base.dossier.id,
    }, users.owner);
    const read = auditEvents.filter(event => event.action === 'read');
    t.assert.equal(read.length, 1);
    t.assert.equal(read[0].actor, users.viewer.id);
    const changes = JSON.parse(read[0].changes);
    t.assert.equal(changes.revision_id, base.revision.id);
    t.assert.equal(changes.revision_number, 1);
    t.assert.equal(changes.revision_content_hash, base.revision.content_hash);
    t.assert.equal(changes.manifest_sha256, response.headers['x-export-sha256']);
    t.assert.equal(changes.lang, 'it');
    t.assert.equal(changes.included_files, 4);
    t.assert.equal(changes.missing_attachments, 0);
    t.assert.equal(changes.restricted_refs_excluded, 0);
    t.assert.equal(changes.format_version, 1);
    t.assert.equal(changes.export_id, zip.commentJson.export_id);
  });

  await t.test('declares missing attachments and fails 503 on transient storage errors', async t => {
    const missing = await upload('Synthetic missing evidence.pdf');
    const missingDossier = await publishDossier({
      title: 'Synthetic missing dossier',
      refs: [{ refKind: 'document', refId: missing.file.id, position: 1 }],
    });
    const stored = storage.objects.get(missing.locator);
    storage.objects.delete(missing.locator);
    const originalGet = storage.get;
    storage.get = async function get(key) {
      if (key === missing.locator) throw new ObjectStorageError('STORAGE_NOT_FOUND', 404);
      return originalGet.call(storage, key);
    };
    let response;
    try {
      response = await request(exportPath(missingDossier.dossier.id), { cookie: cookies.viewer });
    } finally {
      storage.get = originalGet;
      storage.objects.set(missing.locator, stored);
    }
    checked(t, response, 200);
    const zip = readZipStore(response.body);
    const manifest = jsonEntry(zip, 'manifest.json');
    t.assert.equal(manifest.files.length, 2);
    t.assert.equal(manifest.unavailable.length, 1);
    const unavailable = manifest.unavailable[0];
    t.assert.equal(unavailable.attachment_id, missing.file.id);
    t.assert.equal(unavailable.ref_kind, 'document');
    t.assert.equal(unavailable.ref_id, missing.file.id);
    t.assert.equal(unavailable.filename, missing.file.filename);
    t.assert.equal(unavailable.availability, 'missing');
    t.assert.equal(unavailable.recorded_size, missing.file.size);
    t.assert.equal(unavailable.recorded_content_sha256, missing.file.content_sha256);
    t.assert.equal(unavailable.reason, 'storage_object_not_found');
    t.assert.equal(zip.entries.some(entry => entry.name.includes(missing.file.id)), false);
    const dossier = jsonEntry(zip, 'dossier.json');
    t.assert.equal(dossier.refs[0].package_path, null);
    t.assert.equal(dossier.refs[0].availability, 'missing');
    const pdfText = zip.entries.find(entry => entry.name === 'summary.pdf').data.toString('latin1');
    t.assert.ok(pdfText.includes(missing.file.filename));
    t.assert.ok(pdfText.includes('availability=missing'));
    const audit = (await listAuditEvents(db, {
      siteId: site.id, entityType: 'handover_dossier', entityId: missingDossier.dossier.id,
    }, users.owner)).find(event => event.action === 'read');
    t.assert.equal(JSON.parse(audit.changes).missing_attachments, 1);

    const transientAttachment = await upload('Synthetic transient evidence.pdf');
    const transientDossier = await publishDossier({
      title: 'Synthetic transient dossier',
      refs: [{ refKind: 'document', refId: transientAttachment.file.id, position: 1 }],
    });
    storage.get = async function get(key) {
      if (key === transientAttachment.locator) throw new ObjectStorageError();
      return originalGet.call(storage, key);
    };
    try {
      const failed = checked(t, await request(exportPath(transientDossier.dossier.id), { cookie: cookies.viewer }),
        503, 'STORAGE_UNAVAILABLE');
      t.assert.equal(failed.headers['content-type'], 'application/json; charset=utf-8');
    } finally {
      storage.get = originalGet;
    }
    const transientAudit = await listAuditEvents(db, {
      siteId: site.id, entityType: 'handover_dossier', entityId: transientDossier.dossier.id,
    }, users.owner);
    t.assert.equal(transientAudit.filter(event => event.action === 'read').length, 0);
  });

  await t.test('declares a digest mismatch, includes the stored bytes and keeps the revision hash explicit', async t => {
    const attachment = await upload('Synthetic altered evidence.pdf');
    const dossier = await publishDossier({
      title: 'Synthetic mismatch dossier',
      refs: [{ refKind: 'document', refId: attachment.file.id, position: 1 }],
    });
    const altered = Buffer.from('Synthetic altered bytes for the digest mismatch fixture.');
    storage.objects.get(attachment.locator).data = Buffer.from(altered);
    const response = checked(t, await request(exportPath(dossier.dossier.id), { cookie: cookies.viewer }), 200);
    const zip = readZipStore(response.body);
    const manifest = jsonEntry(zip, 'manifest.json');
    t.assert.equal(manifest.hash_valid, true);
    t.assert.equal(manifest.hash_status, 'verified');
    const entry = manifest.files.find(file => file.kind === 'attachment');
    t.assert.equal(entry.integrity, 'digest_mismatch');
    t.assert.equal(entry.sha256, sha256Hex(altered));
    t.assert.equal(entry.size, altered.length);
    t.assert.equal(entry.recorded_content_sha256, attachment.file.content_sha256);
    t.assert.equal(entry.recorded_size, attachment.file.size);
    const zipped = zip.entries.find(item => item.name === entry.path);
    t.assert.deepEqual(zipped.data, altered);
    t.assert.equal(zipped.sha256, sha256Hex(altered));
    const pdfText = zip.entries.find(item => item.name === 'summary.pdf').data.toString('latin1');
    t.assert.ok(pdfText.includes('integrità=digest_mismatch'));
    t.assert.ok(pdfText.includes('digest_mismatch'));
  });

  await t.test('enforces authentication, site role, cross-site isolation and restricted references', async t => {
    checked(t, await request(exportPath(base.dossier.id)), 401, 'AUTH_REQUIRED');
    checked(t, await request(exportPath(base.dossier.id), { cookie: cookies.viewer }), 200);

    const otherDossier = await createDossier(db, { siteId: other.id, title: 'Other site dossier' }, users.owner);
    const otherRevision = await createRevision(db, {
      dossierId: otherDossier.id, title: 'Other draft', intendedUse: 'Other site', excludedPlaceIds: [],
    }, users.owner);
    checked(t, await request(exportPath(otherDossier.id), { cookie: cookies.owner }),
      404, 'HANDOVER_DOSSIER_NOT_FOUND');
    checked(t, await request(exportPath(base.dossier.id, '', other.id), { cookie: cookies.owner }),
      404, 'HANDOVER_DOSSIER_NOT_FOUND');
    // The viewer has no membership on the other site (F-22): the answer is the one for a site that does not exist.
    checked(t, await request(exportPath(otherDossier.id, '', other.id), { cookie: cookies.viewer }),
      404, 'SITE_NOT_FOUND');
    checked(t, await request(exportPath(base.dossier.id, `?revisionId=${otherRevision.id}`), { cookie: cookies.viewer }),
      404, 'HANDOVER_REVISION_NOT_FOUND');

    const task = await createTask(db, {
      siteId: site.id, title: 'Synthetic restricted task', executor: 'Synthetic executor', verifier: 'Synthetic reviewer',
    });
    const restrictedAttachment = await upload('Synthetic restricted evidence.pdf', {
      entityType: 'task', entityId: task.id,
    });
    const now = new Date().toISOString();
    await db.run(`INSERT INTO member_module_access
      (id, site_id, user_id, module, allowed, created_at, updated_at)
      VALUES (?, ?, ?, 'tasks', FALSE, ?, ?)`,
    randomUUID(), site.id, users.viewer.id, now, now);
    const restrictedDossier = await publishDossier({
      title: 'Synthetic restricted dossier',
      refs: [{ refKind: 'document', refId: restrictedAttachment.file.id, position: 1 }],
    });
    const asViewer = checked(t, await request(exportPath(restrictedDossier.dossier.id), { cookie: cookies.viewer }), 200);
    const viewerZip = readZipStore(asViewer.body);
    const viewerManifest = jsonEntry(viewerZip, 'manifest.json');
    t.assert.equal(viewerManifest.restricted_refs_excluded, 1);
    t.assert.equal(viewerManifest.hash_valid, null);
    t.assert.equal(viewerManifest.hash_status, 'not_verifiable_in_selection');
    t.assert.equal(viewerManifest.files.some(file => file.kind === 'attachment'), false);
    t.assert.deepEqual(viewerManifest.unavailable, []);
    t.assert.deepEqual(jsonEntry(viewerZip, 'dossier.json').refs, []);
    const visibleStrings = [
      viewerZip.entries.find(entry => entry.name === 'manifest.json').data.toString('utf8'),
      viewerZip.entries.find(entry => entry.name === 'dossier.json').data.toString('utf8'),
      viewerZip.entries.find(entry => entry.name === 'summary.pdf').data.toString('latin1'),
    ].join('\n');
    t.assert.ok(!visibleStrings.includes(restrictedAttachment.file.id));
    t.assert.ok(!visibleStrings.includes(restrictedAttachment.file.filename));
    const viewerAudit = (await listAuditEvents(db, {
      siteId: site.id, entityType: 'handover_dossier', entityId: restrictedDossier.dossier.id,
    }, users.owner)).find(event => event.action === 'read');
    const viewerChanges = JSON.parse(viewerAudit.changes);
    t.assert.equal(viewerChanges.restricted_refs_excluded, 1);
    t.assert.equal(viewerChanges.included_files, 2);

    const asOwner = checked(t, await request(exportPath(restrictedDossier.dossier.id), { cookie: cookies.owner }), 200);
    const ownerZip = readZipStore(asOwner.body);
    const ownerManifest = jsonEntry(ownerZip, 'manifest.json');
    t.assert.equal(ownerManifest.restricted_refs_excluded, 0);
    t.assert.equal(ownerManifest.hash_valid, true);
    t.assert.equal(ownerManifest.files.some(file => file.attachment_id === restrictedAttachment.file.id), true);

    const otherAttachment = await upload('Synthetic foreign attachment.pdf', {
      siteId: other.id, entityId: other.id,
    });
    const mixedDossier = await publishDossier({ title: 'Synthetic mixed site dossier' });
    await db.run(`INSERT INTO handover_revision_refs
      (id, revision_id, ref_kind, ref_id, label, ref_status, recorded_path, position, created_at)
      VALUES (?, ?, 'document', ?, 'Foreign reference', 'available', NULL, 99, ?)`,
    randomUUID(), mixedDossier.revision.id, otherAttachment.file.id, new Date().toISOString());
    const mixed = checked(t, await request(exportPath(mixedDossier.dossier.id), { cookie: cookies.owner }), 200);
    const mixedZip = readZipStore(mixed.body);
    const mixedManifest = jsonEntry(mixedZip, 'manifest.json');
    t.assert.equal(mixedManifest.restricted_refs_excluded, 1);
    t.assert.equal(mixedManifest.hash_valid, null);
    t.assert.equal(mixedManifest.hash_status, 'not_verifiable_in_selection');
    const mixedText = mixedZip.entries.map(entry => entry.name + '\n'
      + entry.data.toString('latin1')).join('\n');
    t.assert.ok(!mixedText.includes(otherAttachment.file.id));
    t.assert.ok(!mixedText.includes(otherAttachment.file.filename));
  });

  await t.test('rejects drafts, exports a published revision without attestations and exports superseded revisions', async t => {
    const draftDossier = await createDossier(db, { siteId: site.id, title: 'Synthetic draft dossier' }, users.owner);
    const draft = await createRevision(db, {
      dossierId: draftDossier.id, title: 'Draft issue', intendedUse: 'Delivery', excludedPlaceIds: [],
    }, users.owner);
    checked(t, await request(exportPath(draftDossier.id), { cookie: cookies.viewer }),
      409, 'HANDOVER_REVISION_NOT_PUBLISHED');
    checked(t, await request(exportPath(draftDossier.id, `?revisionId=${draft.id}`), { cookie: cookies.viewer }),
      409, 'HANDOVER_REVISION_NOT_PUBLISHED');
    const draftAudit = await listAuditEvents(db, {
      siteId: site.id, entityType: 'handover_dossier', entityId: draftDossier.id,
    }, users.owner);
    t.assert.equal(draftAudit.filter(event => event.action === 'read').length, 0);

    const unsigned = await publishDossier({ title: 'Synthetic unsigned dossier' });
    const unsignedResponse = checked(t, await request(exportPath(unsigned.dossier.id), { cookie: cookies.viewer }), 200);
    const unsignedZip = readZipStore(unsignedResponse.body);
    const unsignedManifest = jsonEntry(unsignedZip, 'manifest.json');
    t.assert.deepEqual(unsignedManifest.attestation, {
      required_signatories: 1, attested_count: 0, complete: false,
    });
    t.assert.equal(unsignedManifest.files.some(file => file.kind === 'attestation'), false);
    t.assert.deepEqual(jsonEntry(unsignedZip, 'dossier.json').attestations, []);
    const unsignedPdf = unsignedZip.entries.find(entry => entry.name === 'summary.pdf').data.toString('latin1');
    t.assert.ok(unsignedPdf.includes('Nessuna attestazione registrata'));

    const lineage = await publishDossier({ title: 'Synthetic superseded dossier' });
    const successor = await supersedeRevision(db, lineage.revision.id, users.owner);
    const supersededResponse = checked(t, await request(
      exportPath(lineage.dossier.id, `?revisionId=${lineage.revision.id}`), { cookie: cookies.viewer }), 200);
    const supersededManifest = jsonEntry(readZipStore(supersededResponse.body), 'manifest.json');
    t.assert.equal(supersededManifest.revision_status, 'superseded');
    t.assert.equal(supersededManifest.revision_number, 1);
    t.assert.equal(supersededManifest.supersedes_id, null);
    checked(t, await request(exportPath(lineage.dossier.id, `?revisionId=${successor.id}`), { cookie: cookies.viewer }),
      409, 'HANDOVER_REVISION_NOT_PUBLISHED');
    const defaultSuperseded = checked(t, await request(exportPath(lineage.dossier.id), { cookie: cookies.viewer }), 200);
    t.assert.equal(jsonEntry(readZipStore(defaultSuperseded.body), 'manifest.json').revision_status, 'superseded');
  });

  await t.test('produces byte-identical manifests for the same data and different clocks', async t => {
    const first = await prepareHandoverExport(db, {
      siteId: site.id, dossierId: base.dossier.id, lang: 'it',
    }, users.viewer, storage, { now: () => new Date('2026-03-01T00:00:00.000Z') });
    const second = await prepareHandoverExport(db, {
      siteId: site.id, dossierId: base.dossier.id, lang: 'it',
    }, users.viewer, storage, { now: () => new Date('2026-04-02T03:04:05.000Z') });
    t.assert.ok(first.manifestBytes.equals(second.manifestBytes));
    t.assert.ok(first.dossierBytes.equals(second.dossierBytes));
    t.assert.ok(first.pdfBytes.equals(second.pdfBytes));
    t.assert.equal(first.manifestSha256, second.manifestSha256);
    t.assert.equal(sha256Hex(first.manifestBytes), first.manifestSha256);
    t.assert.notEqual(first.generatedAt, second.generatedAt);
    t.assert.notEqual(first.exportId, second.exportId);
    t.assert.deepEqual(first.manifest.files.map(file => [file.path, file.sha256]),
      second.manifest.files.map(file => [file.path, file.sha256]));
    const firstText = first.manifestBytes.toString('utf8');
    t.assert.ok(!firstText.includes(first.generatedAt));
    t.assert.ok(!firstText.includes(first.exportId));

    const one = checked(t, await request(exportPath(base.dossier.id, '?lang=it'), { cookie: cookies.viewer }), 200);
    const two = checked(t, await request(exportPath(base.dossier.id, '?lang=it'), { cookie: cookies.viewer }), 200);
    t.assert.equal(one.headers['x-export-sha256'], two.headers['x-export-sha256']);
    const zipOne = readZipStore(one.body), zipTwo = readZipStore(two.body);
    t.assert.deepEqual(zipOne.entries.find(entry => entry.name === 'manifest.json').data,
      zipTwo.entries.find(entry => entry.name === 'manifest.json').data);
    t.assert.deepEqual(zipOne.entries.find(entry => entry.name === 'dossier.json').data,
      zipTwo.entries.find(entry => entry.name === 'dossier.json').data);
    t.assert.deepEqual(zipOne.entries.find(entry => entry.name === 'summary.pdf').data,
      zipTwo.entries.find(entry => entry.name === 'summary.pdf').data);
    t.assert.notEqual(zipOne.commentJson.export_id, zipTwo.commentJson.export_id);

    const reorderedA = canonicalJsonBytes({ z: 1, manifest: { b: 2, a: 1 }, files: [{ y: 2, x: 1 }] });
    const reorderedB = canonicalJsonBytes({ files: [{ x: 1, y: 2 }], manifest: { a: 1, b: 2 }, z: 1 });
    t.assert.ok(reorderedA.equals(reorderedB));
    const fixtureManifest = buildExportManifest({
      siteId: site.id, dossierId: base.dossier.id, dossierTitle: 'Fixture', revisionId: base.revision.id,
      revisionNumber: 1, revisionStatus: 'published', supersedesId: null,
      revisionContentHash: base.revision.content_hash, hashValid: true, hashStatus: 'verified',
      files: [], unavailable: [], restrictedRefsExcluded: 0,
      attestation: { required_signatories: 1, attested_count: 0, complete: false },
      releaseDecisions: [], releaseStateEvents: [],
    });
    t.assert.equal(Object.hasOwn(fixtureManifest, 'generated_at'), false);
    t.assert.equal(Object.hasOwn(fixtureManifest, 'export_id'), false);
    t.assert.ok(canonicalJsonBytes(fixtureManifest).equals(canonicalJsonBytes({ ...fixtureManifest })));

    const zipEntries = [{ name: 'b.txt', data: 'beta' }, { name: 'a.txt', data: 'alpha' }];
    const collect = async (entries, comment) => {
      const chunks = [];
      for await (const chunk of zipStoreChunks(entries, { comment })) chunks.push(chunk);
      return Buffer.concat(chunks);
    };
    const comment = '{"export_id":"fixture","generated_at":"2026-03-01T00:00:00.000Z"}';
    const archiveOne = await collect(zipEntries, comment);
    const archiveTwo = await collect(zipEntries, comment);
    t.assert.ok(archiveOne.equals(archiveTwo));
    const parsedZip = readZipStore(archiveOne);
    t.assert.deepEqual(parsedZip.entries.map(entry => entry.name), ['b.txt', 'a.txt']);
    t.assert.deepEqual(parsedZip.entries[0].data, Buffer.from('beta'));
    t.assert.equal(parsedZip.entries[0].modDate, 33);
    t.assert.equal(parsedZip.entries[0].modTime, 0);
    t.assert.equal(parsedZip.entries[0].flags, 0x0800);
    t.assert.equal(parsedZip.commentJson.generated_at, '2026-03-01T00:00:00.000Z');
  });

  await t.test('recomputes attachment digests in the second pass and aborts on change', async t => {
    const bytes = Buffer.from('Synthetic first pass attachment bytes.');
    const altered = Buffer.from('Synthetic second pass altered bytes.');
    const attachment = await upload('Synthetic race evidence.pdf', { bytes });
    const dossier = await publishDossier({
      title: 'Synthetic second pass dossier',
      refs: [{ refKind: 'document', refId: attachment.file.id, position: 1 }],
    });
    let gets = 0;
    const flipStorage = {
      async get(key) {
        if (key !== attachment.locator) throw new ObjectStorageError('STORAGE_NOT_FOUND', 404);
        gets += 1;
        return Readable.from([gets === 1 ? Buffer.from(bytes) : Buffer.from(altered)]);
      },
      async put() {}, async head() { return { size: bytes.length, sha256: sha256Hex(bytes) }; }, async delete() {},
    };
    const prepared = await prepareHandoverExport(db, {
      siteId: site.id, dossierId: dossier.dossier.id, lang: 'it',
    }, users.viewer, flipStorage);
    const chunks = [];
    await t.assert.rejects(async () => {
      for await (const chunk of exportZipChunks(prepared)) chunks.push(chunk);
    }, /Attachment bytes changed between export passes/);
    t.assert.equal(gets, 2);
    t.assert.throws(() => readZipStore(Buffer.concat(chunks)));
  });

  await t.test('fails closed with 503 when the export audit cannot be written', async t => {
    const before = await db.get(`SELECT COUNT(*) AS total FROM audit_events
      WHERE site_id = ? AND entity_type = 'handover_dossier' AND entity_id = ? AND action = 'read'`,
    site.id, base.dossier.id);
    const failingDb = new Proxy(db, {
      get(target, property) {
        if (property === 'run') {
          return async (sql, ...values) => {
            if (/^\s*INSERT INTO audit_events/i.test(sql)) throw new Error('Synthetic audit failure');
            return target.run(sql, ...values);
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const failingServer = createServer(failingDb, { storage });
    t.after(() => failingServer.close());
    const failingRequest = requestListener(failingServer);
    const response = await failingRequest(exportPath(base.dossier.id), { cookie: cookies.viewer });
    checked(t, response, 503, 'AUDIT_UNAVAILABLE');
    t.assert.equal(response.headers['content-type'], 'application/json; charset=utf-8');
    t.assert.equal(Buffer.isBuffer(response.body), false);
    const after = await db.get(`SELECT COUNT(*) AS total FROM audit_events
      WHERE site_id = ? AND entity_type = 'handover_dossier' AND entity_id = ? AND action = 'read'`,
    site.id, base.dossier.id);
    t.assert.equal(Number(after.total), Number(before.total));
  });

  await t.test('enforces refs, attachments and byte limits with 413 before streaming or auditing', async t => {
    const refsDossier = await publishDossier({ title: 'Synthetic refs limit dossier' });
    await insertRefsBulk(db, refsDossier.revision.id,
      Array.from({ length: MAX_EXPORT_REFS + 1 }, (_, index) => ({
        refKind: 'place', refId: randomUUID(), label: `Synthetic ref ${index}`, status: 'active', position: index,
      })));
    const refsResponse = checked(t, await request(exportPath(refsDossier.dossier.id), { cookie: cookies.viewer }),
      413, 'HANDOVER_EXPORT_TOO_LARGE');
    t.assert.equal(refsResponse.body.limit, MAX_EXPORT_REFS);
    t.assert.equal(refsResponse.body.resource, 'refs');
    t.assert.equal(refsResponse.headers['content-type'], 'application/json; charset=utf-8');

    const attachmentsDossier = await publishDossier({ title: 'Synthetic attachments limit dossier' });
    const attachmentIds = await insertAttachmentsBulk(db, {
      siteId: site.id, count: MAX_EXPORT_ATTACHMENTS + 1, userId: users.owner.id,
    });
    await insertRefsBulk(db, attachmentsDossier.revision.id, attachmentIds.map((id, index) => ({
      refKind: 'document', refId: id, label: `Synthetic bulk ${index}`, status: 'available', position: index,
    })));
    const attachmentsResponse = checked(t, await request(exportPath(attachmentsDossier.dossier.id), { cookie: cookies.owner }),
      413, 'HANDOVER_EXPORT_TOO_LARGE');
    t.assert.equal(attachmentsResponse.body.limit, MAX_EXPORT_ATTACHMENTS);
    t.assert.equal(attachmentsResponse.body.resource, 'attachments');

    const bigId = randomUUID();
    const bigLocator = `attachments/${site.id}/${bigId}/v1`;
    const at = new Date().toISOString();
    await db.run(`INSERT INTO attachments
      (id, site_id, entity_type, entity_id, filename, mime, size, content_sha256, storage_locator, uploaded_by, created_at)
      VALUES (?, ?, 'site', ?, 'Synthetic large evidence.bin', 'application/pdf', 1, ?, ?, ?, ?)`,
    bigId, site.id, site.id, '0'.repeat(64), bigLocator, users.owner.id, at);
    const bigDossier = await publishDossier({ title: 'Synthetic bytes limit dossier' });
    await insertRefsBulk(db, bigDossier.revision.id, [{
      refKind: 'document', refId: bigId, label: 'Synthetic large evidence.bin', status: 'available', position: 1,
    }]);
    const bigChunk = Buffer.alloc(4 * 1024 * 1024, 7);
    const bigStorage = {
      async get(key) {
        if (key !== bigLocator) throw new ObjectStorageError('STORAGE_NOT_FOUND', 404);
        return Readable.from((async function* generate() {
          for (let index = 0; index < 65; index++) yield bigChunk;
        })());
      },
      async head() { return { size: bigChunk.length * 65, sha256: null }; },
      async put() {}, async delete() {},
    };
    const bigServer = createServer(db, { storage: bigStorage });
    t.after(() => bigServer.close());
    const bigResponse = checked(t, await requestListener(bigServer)(exportPath(bigDossier.dossier.id),
      { cookie: cookies.owner }), 413, 'HANDOVER_EXPORT_TOO_LARGE');
    t.assert.equal(bigResponse.body.limit, MAX_EXPORT_ATTACHMENT_BYTES);
    t.assert.equal(bigResponse.body.resource, 'attachment_bytes');

    for (const dossier of [refsDossier, attachmentsDossier, bigDossier]) {
      const audit = await listAuditEvents(db, {
        siteId: site.id, entityType: 'handover_dossier', entityId: dossier.dossier.id,
      }, users.owner);
      t.assert.equal(audit.filter(event => event.action === 'read').length, 0);
    }
  });

  await t.test('validates query parameters, localizes IT/EN and declares WinAnsi replacement', async t => {
    checked(t, await request(exportPath(base.dossier.id, '?lang=fr'), { cookie: cookies.viewer }),
      400, 'VALIDATION_ERROR');
    checked(t, await request(exportPath(base.dossier.id, '?lang=it&unknown=1'), { cookie: cookies.viewer }),
      400, 'VALIDATION_ERROR');
    checked(t, await request(exportPath(base.dossier.id, '?revisionId=not-a-uuid'), { cookie: cookies.viewer }),
      400, 'VALIDATION_ERROR');
    checked(t, await request(exportPath(base.dossier.id, `?lang=it&lang=en`), { cookie: cookies.viewer }),
      400, 'VALIDATION_ERROR');
    checked(t, await request(exportPath(base.dossier.id, `?revisionId=${randomUUID()}`), { cookie: cookies.viewer }),
      404, 'HANDOVER_REVISION_NOT_FOUND');

    const italian = checked(t, await request(exportPath(base.dossier.id, '?lang=it'), { cookie: cookies.viewer }), 200);
    const english = checked(t, await request(exportPath(base.dossier.id, '?lang=en'), { cookie: cookies.viewer }), 200);
    const itZip = readZipStore(italian.body);
    const enZip = readZipStore(english.body);
    const itPdf = itZip.entries.find(entry => entry.name === 'summary.pdf').data;
    const enPdf = enZip.entries.find(entry => entry.name === 'summary.pdf').data;
    t.assert.ok(!itPdf.equals(enPdf));
    const itText = itPdf.toString('latin1');
    const enText = enPdf.toString('latin1');
    t.assert.ok(itText.includes('Dossier probatorio di handover'));
    t.assert.ok(enText.includes('Handover evidence dossier'));
    for (const text of [itText, enText]) {
      t.assert.ok(text.includes(base.revision.id));
      t.assert.ok(text.includes(base.revision.content_hash));
      t.assert.ok(text.includes(baseAttachment.file.content_sha256));
      t.assert.ok(text.includes('/WinAnsiEncoding'));
    }
    t.assert.ok(itZip.entries.find(entry => entry.name === 'dossier.json').data
      .equals(enZip.entries.find(entry => entry.name === 'dossier.json').data));
    t.assert.equal(jsonEntry(itZip, 'manifest.json').text_encoding, 'WinAnsi');
    t.assert.equal(jsonEntry(enZip, 'manifest.json').text_encoding, 'WinAnsi');

    const unicodeTitle = 'Synthetic Δ東京 😀 dossier';
    const unicode = await publishDossier({
      title: unicodeTitle, revisionTitle: 'Issue Ω', intendedUse: 'Delivery — note 東京',
    });
    const unicodeResponse = checked(t, await request(exportPath(unicode.dossier.id, '?lang=it'),
      { cookie: cookies.viewer }), 200);
    const unicodeZip = readZipStore(unicodeResponse.body);
    const unicodeDossier = jsonEntry(unicodeZip, 'dossier.json');
    t.assert.equal(unicodeDossier.dossier.title, unicodeTitle);
    t.assert.equal(unicodeDossier.revision.title, 'Issue Ω');
    t.assert.equal(unicodeDossier.revision.intended_use, 'Delivery — note 東京');
    t.assert.ok(unicodeZip.entries.find(entry => entry.name === 'dossier.json').data
      .includes(Buffer.from(unicodeTitle, 'utf8')));
    const unicodeManifest = jsonEntry(unicodeZip, 'manifest.json');
    t.assert.equal(unicodeManifest.text_encoding, 'WinAnsi');
    t.assert.ok(unicodeManifest.declarations.some(text => /WinAnsi/.test(text)));
    const unicodePdf = unicodeZip.entries.find(entry => entry.name === 'summary.pdf').data;
    t.assert.equal(unicodePdf.includes(Buffer.from('東京', 'utf8')), false);
    t.assert.ok(unicodePdf.toString('latin1').includes('?'));
  });
});
