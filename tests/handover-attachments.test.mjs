import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { createAttachment, createSite, deleteAttachment } from '../server/repository.mjs';
import { addRevisionRef, createDossier, createRevision, publishRevision, supersedeRevision } from '../server/handover-dossiers.mjs';
import { authFixture } from './helpers/auth.mjs';
import { openTestDb } from './helpers/db.mjs';
import { MemoryObjectStorage, syntheticProvenance } from './helpers/object-storage.mjs';

const pdf = Buffer.from('%PDF-1.7\nSynthetic handover evidence\n%%EOF\n');

test('published and superseded handover revisions freeze attachment deletion while drafts do not', async t => {
  const fixture = await openTestDb();
  t.after(fixture.close);
  const { db } = fixture;
  const site = await createSite(db, { code: `FREEZE-${randomUUID().slice(0, 8)}`, name: 'Synthetic freeze site' });
  const { users } = await authFixture(db, site);
  const storage = new MemoryObjectStorage();
  const upload = async filename => await createAttachment(db, {
    entity_type: 'site', entity_id: site.id, filename, content_type: 'application/pdf',
    data_base64: pdf.toString('base64'), provenance: syntheticProvenance,
  }, users.editor, storage);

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
  await addRevisionRef(db, draftRevision.id, { refKind: 'evidence', refId: draftFile.id }, users.owner);
  await deleteAttachment(db, draftFile.id, users.owner, storage);
  t.assert.equal(storage.objects.has(`attachments/${site.id}/${draftFile.id}/v1`), false);
});
