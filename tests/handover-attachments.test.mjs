import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { createAttachment, createSite, deleteAttachment } from '../server/repository.mjs';
import { createHseEvent } from '../server/hse.mjs';
import {
  addRevisionRef, createDossier, createRevision, getRevision, publishRevision, supersedeRevision,
} from '../server/handover-dossiers.mjs';
import { authFixture } from './helpers/auth.mjs';
import { openTestDb } from './helpers/db.mjs';
import { MemoryObjectStorage, syntheticProvenance } from './helpers/object-storage.mjs';
// S5 keeps the hse domain logic in the codebase while denying it at the grant
// level; this suite lifts the exclusion for the process to keep covering that
// logic (see tests/helpers/exclusion.mjs).
import { liftExcludedCapabilities } from "./helpers/exclusion.mjs";
liftExcludedCapabilities();

const pdf = Buffer.from('%PDF-1.7\nSynthetic handover evidence\n%%EOF\n');

async function attachmentFixture(t) {
  const fixture = await openTestDb();
  t.after(fixture.close);
  const { db } = fixture;
  const site = await createSite(db, { code: `HANDOVER-${randomUUID().slice(0, 8)}`, name: 'Synthetic handover site' });
  const { users } = await authFixture(db, site);
  const storage = new MemoryObjectStorage();
  const upload = async (filename, overrides = {}) => await createAttachment(db, {
    entity_type: 'site', entity_id: site.id, filename, content_type: 'application/pdf',
    data_base64: pdf.toString('base64'), provenance: syntheticProvenance,
    ...overrides,
  }, users.editor, storage);
  return { db, site, users, storage, upload };
}

test('published and superseded handover revisions freeze attachment deletion while drafts do not', async t => {
  const { db, site, users, storage, upload } = await attachmentFixture(t);

  const publishedFile = await upload('published-handover.pdf');
  const publishedDossier = await createDossier(db, { siteId: site.id, title: 'Issued dossier' }, users.owner);
  const publishedRevision = await createRevision(db, {
    dossierId: publishedDossier.id, title: 'Issued revision', intendedUse: 'Delivery documentation', excludedPlaceIds: [],
  }, users.owner);
  await addRevisionRef(db, publishedRevision.id, { refKind: 'document', refId: publishedFile.id }, users.owner);
  await publishRevision(db, publishedRevision.id, users.owner);
  await t.assert.rejects(() => deleteAttachment(db, publishedFile.id, users.owner, storage), {
    status: 409, code: 'HANDOVER_REVISION_IN_USE',
  });
  t.assert.ok(storage.objects.has(`attachments/${site.id}/${publishedFile.id}/v1`));
  const successor = await supersedeRevision(db, publishedRevision.id, users.editor);
  await t.assert.rejects(() => deleteAttachment(db, publishedFile.id, users.owner, storage), {
    status: 409, code: 'HANDOVER_REVISION_IN_USE',
  });
  t.assert.equal(successor.supersedes_id, publishedRevision.id);

  const draftFile = await upload('draft-handover.pdf');
  const draftDossier = await createDossier(db, { siteId: site.id, title: 'Draft dossier' }, users.owner);
  const draftRevision = await createRevision(db, {
    dossierId: draftDossier.id, title: 'Draft revision', intendedUse: 'Delivery documentation', excludedPlaceIds: [],
  }, users.owner);
  await addRevisionRef(db, draftRevision.id, { refKind: 'document', refId: draftFile.id }, users.owner);
  await deleteAttachment(db, draftFile.id, users.owner, storage);
  t.assert.equal(storage.objects.has(`attachments/${site.id}/${draftFile.id}/v1`), false);
  const draftAfterDelete = await getRevision(db, draftRevision.id, users.owner);
  t.assert.equal(draftAfterDelete.refs.some(ref => ref.ref_id === draftFile.id), false);
  const publishedDraft = await publishRevision(db, draftRevision.id, users.owner);
  t.assert.equal(publishedDraft.status, 'published');
  t.assert.deepEqual(publishedDraft.refs, []);
});

test('revision reference reads apply attachment permissions while hashing the full reference set', async t => {
  const { db, site, users, upload } = await attachmentFixture(t);

  const accessible = await upload('accessible-handover.pdf');
  const event = await createHseEvent(db, {
    siteId: site.id, type: 'observation', severity: 'low', occurredOn: '2026-11-01',
  }, users.editor);
  const restricted = await upload('restricted-hse-evidence.pdf', {
    entity_type: 'hse_event', entity_id: event.id, provenance: undefined,
  });
  const dossier = await createDossier(db, { siteId: site.id, title: 'Restricted reference dossier' }, users.owner);
  const revision = await createRevision(db, {
    dossierId: dossier.id, title: 'Restricted reference revision', intendedUse: 'Delivery documentation', excludedPlaceIds: [],
  }, users.owner);
  await addRevisionRef(db, revision.id, { refKind: 'document', refId: accessible.id, position: 1 }, users.owner);
  await addRevisionRef(db, revision.id, { refKind: 'evidence', refId: restricted.id, position: 2 }, users.owner);
  await publishRevision(db, revision.id, users.owner);

  const viewerRevision = await getRevision(db, revision.id, users.viewer);
  t.assert.deepEqual(viewerRevision.refs.map(ref => [ref.ref_kind, ref.ref_id]), [['document', accessible.id]]);
  t.assert.equal(JSON.stringify(viewerRevision).includes(restricted.filename), false);

  const ownerRevision = await getRevision(db, revision.id, users.owner);
  t.assert.deepEqual(ownerRevision.refs.map(ref => [ref.ref_kind, ref.ref_id]), [
    ['document', accessible.id], ['evidence', restricted.id],
  ]);
  t.assert.equal(ownerRevision.hash_valid, true);
});
