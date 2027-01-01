import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createHseAsset } from '../server/hse-assets.mjs';
import { createInspection } from '../server/hse-inspections.mjs';
import { hseInspectionAttribution as batches } from '../server/hse-inspection-reconciliation.mjs';
import { resolveTemplateForInspection, seedTemplateCatalogue } from '../server/hse-templates.mjs';
import { findTemplate } from '../server/checklists.mjs';
import { saveModuleAccess } from '../server/module-access.mjs';
import { migrate } from '../server/migrations/index.mjs';
import { createSite } from '../server/repository.mjs';
import { writeRegistry } from '../server/site-registry.mjs';
import { translatePlaceholders } from '../server/storage/pg.mjs';
import { authFixture } from './helpers/auth.mjs';
// S5 keeps the hse domain logic in the codebase while denying it at the grant
// level; this suite lifts the exclusion for the process to keep covering that
// logic (see tests/helpers/exclusion.mjs).
import { liftExcludedCapabilities } from "./helpers/exclusion.mjs";
liftExcludedCapabilities();

const occurrence = (recordId, field = 'performer_person') => ({ recordId, field });
const decisionItem = ({ recordId, field, revision }, decision) => ({ recordId, field, revision, decision });
const request = (...decisions) => ({ batchId: randomUUID(), decisions });
const createDecision = name => ({ action: 'create', name, reason: 'Synthetic attribution evidence' });
const link = target => ({ action: 'link', id: target.id, revision: target.revision });

test('HSE inspection attribution (PGlite)', async t => {
  const pg = new PGlite();
  t.after(() => pg.close());
  const adapt = connection => ({
    exec: sql => connection.exec(sql),
    all: async (sql, ...values) => (await connection.query(translatePlaceholders(sql), values)).rows,
    get: async (sql, ...values) => (await connection.query(translatePlaceholders(sql), values)).rows[0],
    run: async (sql, ...values) => ({ rowCount: (await connection.query(translatePlaceholders(sql), values)).affectedRows }),
    isUniqueViolation: error => error.code === '23505',
  });
  const db = { ...adapt(pg), transaction: fn => pg.transaction(tx => fn(adapt(tx))) };
  await migrate(db, { driver: 'pg' });
  await seedTemplateCatalogue(db);
  const auth = await authFixture(db);

  const fixture = async (performedBy = 'Example Inspector') => {
    const { jurisdiction } = findTemplate('it_lifting');
    const site = await createSite(db, { code: randomUUID(), name: 'Synthetic attribution site', jurisdiction });
    for (const role of ['owner', 'editor', 'verifier', 'viewer']) {
      await db.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)', site.id, auth.users[role].id, role);
    }
    const template = await resolveTemplateForInspection(db, 'it_lifting', site.id);
    const asset = await createHseAsset(db, { siteId: site.id, name: 'Synthetic asset', code: 'ASSET-1',
      templateCode: template.code }, auth.users.owner);
    const input = { siteId: site.id, assetId: asset.id, performedOn: '2026-01-31', performedBy,
      mode: 'internal', outcome: 'pass', items: template.items.map(({ code }) => ({ code, result: 'ok' })) };
    const create = (changes = {}, user = auth.users.owner) => createInspection(db, { ...input, ...changes }, user);
    const inspection = await create();
    return {
      site, inspection, create,
      person: name => writeRegistry(db, { siteId: site.id, collection: 'people', action: 'create' },
        { name, reason: 'Synthetic registry entry' }, auth.users.owner),
      company: name => writeRegistry(db, { siteId: site.id, collection: 'companies', action: 'create' },
        { name, reason: 'Synthetic registry entry' }, auth.users.owner),
    };
  };

  await t.test('Preview leaves an unlinked performer person unresolved and suggests only site registry people', async () => {
    const f = await fixture(), foreign = await fixture();
    const person = await f.person('Example Inspector');
    await f.company('Example Inspector');
    await foreign.person('Example Inspector');
    const result = await batches.preview(db, f.site.id, { occurrences: [occurrence(f.inspection.id)] }, auth.users.viewer);
    assert.equal(result.items.length, 1);
    assert.equal(result.items[0].status, 'unresolved');
    assert.equal(result.items[0].source.link, null);
    assert.equal(result.items[0].candidates.total, 1);
    assert.deepEqual(result.items[0].candidates.records.map(row => row.id), [person.id]);
    assert.ok(result.items[0].candidates.records.every(row => row.kind === 'person'));
  });

  await t.test('Preview suggests only registry companies for performer company', async () => {
    const f = await fixture('ACME Example Ltd'), foreign = await fixture('ACME Example Ltd');
    const company = await f.company('ACME Example Ltd');
    await f.person('ACME Example Ltd');
    await foreign.company('ACME Example Ltd');
    const result = await batches.preview(db, f.site.id, {
      occurrences: [occurrence(f.inspection.id, 'performer_company')],
    }, auth.users.viewer);
    assert.equal(result.items[0].status, 'unresolved');
    assert.equal(result.items[0].candidates.total, 1);
    assert.deepEqual(result.items[0].candidates.records.map(row => row.id), [company.id]);
    assert.ok(result.items[0].candidates.records.every(row => row.kind === 'company'));
  });

  await t.test('Create and apply writes the link and one attribution audit without changing performed_by', async () => {
    const f = await fixture();
    await batches.activate(db, f.site.id, auth.users.owner);
    const [item] = (await batches.preview(db, f.site.id, {
      occurrences: [occurrence(f.inspection.id)],
    }, auth.users.editor)).items;
    const input = request(decisionItem(item, createDecision('Example Inspector')));
    await batches.decide(db, f.site.id, input, auth.users.editor);
    const before = await db.get('SELECT performed_by FROM hse_inspections WHERE id = ?', f.inspection.id);
    const auditBefore = await db.all('SELECT id FROM audit_events WHERE site_id = ?', f.site.id);
    const applied = await batches.apply(db, f.site.id, input.batchId, auth.users.editor);
    assert.equal(applied.counts.applied, 1);
    const links = await db.all('SELECT * FROM hse_inspection_links WHERE inspection_id = ?', f.inspection.id);
    assert.equal(links.length, 1);
    assert.equal(links[0].person_id, applied.items[0].target.id);
    assert.equal(links[0].person_label, 'Example Inspector');
    assert.equal(links[0].person_batch_id, input.batchId);
    const after = await db.get('SELECT performed_by FROM hse_inspections WHERE id = ?', f.inspection.id);
    assert.deepEqual(Buffer.from(after.performed_by), Buffer.from(before.performed_by));
    const priorAudits = new Set(auditBefore.map(row => row.id));
    const appended = (await db.all(`SELECT id, entity_type, entity_id, action, changes FROM audit_events
      WHERE site_id = ?`, f.site.id)).filter(row => !priorAudits.has(row.id));
    assert.equal(appended.length, 1);
    assert.equal(appended[0].entity_type, 'hse_inspection');
    assert.equal(appended[0].entity_id, f.inspection.id);
    assert.equal(appended[0].action, 'update');
    assert.deepEqual(JSON.parse(appended[0].changes).note,
      { action: 'attribution_applied', batchId: input.batchId, slot: 'performer_person' });
  });

  await t.test('Decide is idempotent and rejects a different payload for the same batch', async () => {
    const f = await fixture();
    await batches.activate(db, f.site.id, auth.users.owner);
    const [item] = (await batches.preview(db, f.site.id, {
      occurrences: [occurrence(f.inspection.id)],
    }, auth.users.editor)).items;
    const input = request(decisionItem(item, createDecision('Example Inspector')));
    const decided = await batches.decide(db, f.site.id, input, auth.users.editor);
    assert.deepEqual(await batches.decide(db, f.site.id, input, auth.users.editor), decided);
    const conflicting = { ...input, decisions: [decisionItem(item,
      { ...createDecision('Example Inspector'), reason: 'Different synthetic evidence' })] };
    await assert.rejects(() => batches.decide(db, f.site.id, conflicting, auth.users.editor),
      { status: 409, code: 'RECONCILIATION_DECISION_CONFLICT' });
  });

  await t.test('Decide rejects a preview made stale by an inspection change', async () => {
    const f = await fixture();
    await batches.activate(db, f.site.id, auth.users.owner);
    const [item] = (await batches.preview(db, f.site.id, {
      occurrences: [occurrence(f.inspection.id)],
    }, auth.users.editor)).items;
    await db.run('UPDATE hse_inspections SET performed_by = ? WHERE id = ?', 'Changed Example Inspector', f.inspection.id);
    const input = request(decisionItem(item, createDecision('Example Inspector')));
    await assert.rejects(() => batches.decide(db, f.site.id, input, auth.users.editor),
      { status: 409, code: 'RECONCILIATION_STALE' });
  });

  await t.test('Create rejects an active registry homonym without writing a link', async () => {
    const f = await fixture();
    await f.person('example inspector');
    await batches.activate(db, f.site.id, auth.users.owner);
    const [item] = (await batches.preview(db, f.site.id, {
      occurrences: [occurrence(f.inspection.id)],
    }, auth.users.editor)).items;
    const input = request(decisionItem(item, createDecision('Example Inspector')));
    await assert.rejects(() => batches.decide(db, f.site.id, input, auth.users.editor),
      { status: 409, code: 'HSE_ATTRIBUTION_AMBIGUOUS' });
    assert.equal(await db.get('SELECT inspection_id FROM hse_inspection_links WHERE inspection_id = ?', f.inspection.id), undefined);
    assert.equal(Number((await db.get('SELECT count(*) AS total FROM registry_people WHERE site_id = ?', f.site.id)).total), 1);
  });

  await t.test('Rollback clears only its slots and deletes the link row after both slots are cleared', async () => {
    const f = await fixture(), bothInspection = await f.create();
    const person = await f.person('Example Inspector'), company = await f.company('ACME Example Ltd');
    await batches.activate(db, f.site.id, auth.users.owner);

    const [companyItem] = (await batches.preview(db, f.site.id, {
      occurrences: [occurrence(f.inspection.id, 'performer_company')],
    }, auth.users.editor)).items;
    const companyBatch = request(decisionItem(companyItem, link(company)));
    await batches.decide(db, f.site.id, companyBatch, auth.users.editor);
    await batches.apply(db, f.site.id, companyBatch.batchId, auth.users.editor);
    const [personItem] = (await batches.preview(db, f.site.id, {
      occurrences: [occurrence(f.inspection.id)],
    }, auth.users.editor)).items;
    const personBatch = request(decisionItem(personItem, link(person)));
    await batches.decide(db, f.site.id, personBatch, auth.users.editor);
    await batches.apply(db, f.site.id, personBatch.batchId, auth.users.editor);

    const bothPreview = await batches.preview(db, f.site.id, { occurrences: [
      occurrence(bothInspection.id), occurrence(bothInspection.id, 'performer_company'),
    ] }, auth.users.editor);
    const bothBatch = request(...bothPreview.items.map(item => decisionItem(item,
      item.field === 'performer_person' ? link(person) : link(company))));
    await batches.decide(db, f.site.id, bothBatch, auth.users.editor);
    await batches.apply(db, f.site.id, bothBatch.batchId, auth.users.editor);

    const partial = await batches.rollback(db, f.site.id, personBatch.batchId,
      { reason: 'Synthetic person compensation' }, auth.users.owner);
    assert.deepEqual(partial.items.map(item => [item.field, item.status]), [['performer_person', 'compensated']]);
    const remaining = await db.get('SELECT * FROM hse_inspection_links WHERE inspection_id = ?', f.inspection.id);
    assert.equal(remaining.person_id, null);
    assert.equal(remaining.person_label, null);
    assert.equal(remaining.company_id, company.id);
    assert.ok(await db.get('SELECT id FROM hse_inspections WHERE id = ?', f.inspection.id));
    assert.ok(await db.get('SELECT id FROM registry_people WHERE id = ?', person.id));
    assert.ok(await db.get('SELECT id FROM registry_companies WHERE id = ?', company.id));

    const complete = await batches.rollback(db, f.site.id, bothBatch.batchId,
      { reason: 'Synthetic complete compensation' }, auth.users.owner);
    assert.equal(complete.counts.compensated, 2);
    assert.equal(await db.get('SELECT inspection_id FROM hse_inspection_links WHERE inspection_id = ?', bothInspection.id), undefined);
    assert.ok(await db.get('SELECT id FROM hse_inspections WHERE id = ?', bothInspection.id));
    assert.ok(await db.get('SELECT id FROM registry_people WHERE id = ?', person.id));
    assert.ok(await db.get('SELECT id FROM registry_companies WHERE id = ?', company.id));
  });

  await t.test('Performer person and company batches apply independently', async () => {
    const f = await fixture();
    const person = await f.person('Example Inspector'), company = await f.company('ACME Example Ltd');
    await batches.activate(db, f.site.id, auth.users.owner);
    const [personItem] = (await batches.preview(db, f.site.id, {
      occurrences: [occurrence(f.inspection.id)],
    }, auth.users.editor)).items;
    const personBatch = request(decisionItem(personItem, link(person)));
    await batches.decide(db, f.site.id, personBatch, auth.users.editor);
    await batches.apply(db, f.site.id, personBatch.batchId, auth.users.editor);
    const personOnly = await db.get('SELECT * FROM hse_inspection_links WHERE inspection_id = ?', f.inspection.id);
    assert.equal(personOnly.person_id, person.id);
    assert.equal(personOnly.company_id, null);
    assert.equal(personOnly.company_label, null);

    const [companyItem] = (await batches.preview(db, f.site.id, {
      occurrences: [occurrence(f.inspection.id, 'performer_company')],
    }, auth.users.editor)).items;
    const companyBatch = request(decisionItem(companyItem, link(company)));
    await batches.decide(db, f.site.id, companyBatch, auth.users.editor);
    await batches.apply(db, f.site.id, companyBatch.batchId, auth.users.editor);
    const both = await db.get('SELECT * FROM hse_inspection_links WHERE inspection_id = ?', f.inspection.id);
    assert.equal(both.person_id, person.id);
    assert.equal(both.person_label, person.name);
    assert.equal(both.company_id, company.id);
    assert.equal(both.company_label, company.name);
  });

  await t.test('Attribution authorisation allows viewer previews but refuses viewer writes and missing registry grants', async () => {
    const f = await fixture();
    const preview = await batches.preview(db, f.site.id, {
      occurrences: [occurrence(f.inspection.id)],
    }, auth.users.viewer);
    assert.equal(preview.items.length, 1);
    const input = request(decisionItem(preview.items[0], createDecision('Example Inspector')));
    await assert.rejects(() => batches.decide(db, f.site.id, input, auth.users.viewer),
      { status: 403, code: 'HSE_INSPECTION_FORBIDDEN' });
    await batches.activate(db, f.site.id, auth.users.owner);
    await batches.decide(db, f.site.id, input, auth.users.editor);
    await assert.rejects(() => batches.apply(db, f.site.id, input.batchId, auth.users.viewer),
      { status: 403, code: 'HSE_INSPECTION_FORBIDDEN' });

    await saveModuleAccess(db, { siteId: f.site.id, memberId: auth.users.editor.id,
      module: 'registry', allowed: false }, auth.users.owner);
    const deniedBatch = request(decisionItem(preview.items[0], createDecision('Example Inspector')));
    await assert.rejects(() => batches.decide(db, f.site.id, deniedBatch, auth.users.editor),
      { status: 403, code: 'HSE_INSPECTION_FORBIDDEN' });
    await assert.rejects(() => batches.apply(db, f.site.id, input.batchId, auth.users.editor),
      { status: 403, code: 'HSE_INSPECTION_FORBIDDEN' });
  });

  await t.test('Decide requires adoption and succeeds after activation with the same decision', async () => {
    const f = await fixture();
    const [item] = (await batches.preview(db, f.site.id, {
      occurrences: [occurrence(f.inspection.id)],
    }, auth.users.editor)).items;
    const input = request(decisionItem(item, createDecision('Example Inspector')));
    await assert.rejects(() => batches.decide(db, f.site.id, input, auth.users.editor),
      { status: 409, code: 'RECONCILIATION_DISABLED' });
    await batches.activate(db, f.site.id, auth.users.owner);
    const decided = await batches.decide(db, f.site.id, input, auth.users.editor);
    assert.equal(decided.id, input.batchId);
    assert.equal(decided.status, 'decided');
  });

  await t.test('Rollback reports a superseded row written by a different batch', async () => {
    const f = await fixture();
    const firstPerson = await f.person('Example Inspector');
    const replacement = await f.person('Replacement Example Inspector');
    await batches.activate(db, f.site.id, auth.users.owner);
    const [firstItem] = (await batches.preview(db, f.site.id, {
      occurrences: [occurrence(f.inspection.id)],
    }, auth.users.editor)).items;
    const first = request(decisionItem(firstItem, link(firstPerson)));
    await batches.decide(db, f.site.id, first, auth.users.editor);
    await batches.apply(db, f.site.id, first.batchId, auth.users.editor);

    const [replacementItem] = (await batches.preview(db, f.site.id, {
      occurrences: [occurrence(f.inspection.id)],
    }, auth.users.editor)).items;
    const second = request(decisionItem(replacementItem, link(replacement)));
    await batches.decide(db, f.site.id, second, auth.users.editor);
    await batches.apply(db, f.site.id, second.batchId, auth.users.editor);

    const result = await batches.rollback(db, f.site.id, first.batchId,
      { reason: 'Synthetic superseded compensation' }, auth.users.owner);
    assert.deepEqual({ status: result.items[0].status, code: result.items[0].code },
      { status: 'conflicting', code: 'HSE_ATTRIBUTION_SUPERSEDED' });
    const current = await db.get('SELECT person_id, person_batch_id FROM hse_inspection_links WHERE inspection_id = ?', f.inspection.id);
    assert.equal(current.person_id, replacement.id);
    assert.equal(current.person_batch_id, second.batchId);
  });

  await t.test('Slot provenance survives a later batch on the other slot', async () => {
    const f = await fixture();
    const person = await f.person('Example Inspector');
    const company = await f.company('ACME Example Ltd');
    await batches.activate(db, f.site.id, auth.users.owner);

    const [personItem] = (await batches.preview(db, f.site.id, {
      occurrences: [occurrence(f.inspection.id)],
    }, auth.users.editor)).items;
    const batchA = request(decisionItem(personItem, link(person)));
    await batches.decide(db, f.site.id, batchA, auth.users.editor);
    await batches.apply(db, f.site.id, batchA.batchId, auth.users.editor);
    const afterPerson = await db.get('SELECT person_attributed_at FROM hse_inspection_links WHERE inspection_id = ?', f.inspection.id);
    const personAttributedAt = afterPerson.person_attributed_at;

    const [companyItem] = (await batches.preview(db, f.site.id, {
      occurrences: [occurrence(f.inspection.id, 'performer_company')],
    }, auth.users.editor)).items;
    const batchB = request(decisionItem(companyItem, link(company)));
    await batches.decide(db, f.site.id, batchB, auth.users.editor);
    await batches.apply(db, f.site.id, batchB.batchId, auth.users.editor);

    const afterCompany = await db.get('SELECT * FROM hse_inspection_links WHERE inspection_id = ?', f.inspection.id);
    assert.equal(afterCompany.person_id, person.id);
    assert.equal(afterCompany.person_label, person.name);
    assert.equal(afterCompany.person_batch_id, batchA.batchId);
    assert.deepEqual(afterCompany.person_attributed_at, personAttributedAt);
    assert.equal(afterCompany.company_batch_id, batchB.batchId);

    const rolledBack = await batches.rollback(db, f.site.id, batchA.batchId,
      { reason: 'Synthetic slot compensation' }, auth.users.owner);
    assert.equal(rolledBack.items[0].status, 'compensated');
    const remaining = await db.get('SELECT * FROM hse_inspection_links WHERE inspection_id = ?', f.inspection.id);
    assert.ok(remaining);
    assert.equal(remaining.person_id, null);
    assert.equal(remaining.person_label, null);
    assert.equal(remaining.person_attributed_at, null);
    assert.equal(remaining.person_batch_id, null);
    assert.equal(remaining.company_id, company.id);
  });
});
