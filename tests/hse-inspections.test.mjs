import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { createSite } from '../server/repository.mjs';
import { createServer } from '../server/http.mjs';
import { createHseAsset, listHseAssets, updateHseAsset, deleteHseAsset } from '../server/hse-assets.mjs';
import { createInspection, listInspections, getInspection } from '../server/hse-inspections.mjs';
import { createFindingResponse, transitionFinding } from '../server/inspection-findings.mjs';
import { approveTemplate, createTemplate, resolveTemplateForInspection, retireTemplate, seedTemplateCatalogue } from '../server/hse-templates.mjs';
import { hseSummary, listHseEvents } from '../server/hse.mjs';
import { findTemplate } from '../server/checklists.mjs';
import { listAuditEvents } from '../server/audit.mjs';
import { saveModuleAccess } from '../server/module-access.mjs';
import { translatePlaceholders } from '../server/storage/pg.mjs';
import { migrate } from '../server/migrations/index.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';
import { isPg, openTestDb, openSqliteTestDb } from './helpers/db.mjs';
import { assertUpgrade } from './helpers/migrations.mjs';
// S5 keeps the hse domain logic in the codebase while denying it at the grant
// level; this suite lifts the exclusion for the process to keep covering that
// logic (see tests/helpers/exclusion.mjs).
import { liftExcludedCapabilities } from "./helpers/exclusion.mjs";
liftExcludedCapabilities();

const legacyReviewFields = { status: 'submitted', revision: 1, supersedes_id: null, superseded_by_id: null,
  submitted_by_id: null, submitted_at: null, reviewed_by_id: null, reviewed_at: null, closed_at: null };

async function database(t, driver) {
  if (driver === 'sqlite' || isPg) {
    const open = driver === 'sqlite' ? openSqliteTestDb : openTestDb;
    const fixture = await open(':memory:', { migrate: false });
    t.after(fixture.close);
    return fixture.db;
  }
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
  return db;
}

for (const driver of ['sqlite', 'pg']) test(`HSE inspections ${driver === 'pg' && !isPg ? 'PGlite' : driver}`, async t => {
  const db = await database(t, driver);
  const legacy = { siteId: randomUUID(), inspectionId: randomUUID() };
  await t.test('056 backfills the stored historical outcome without recalculating or changing linked records', async t => {
    const { siteId, inspectionId: id } = legacy;
    const [assetId, eventId, itemId] = Array.from({ length: 3 }, () => randomUUID());
    const day = '2026-01-31', at = '2026-01-31T12:00:00Z';
    const inspection = () => db.get('SELECT * FROM hse_inspections WHERE id = ?', id);
    const items = () => db.all('SELECT * FROM hse_inspection_items WHERE inspection_id = ?', id);
    const event = () => db.get('SELECT * FROM hse_events WHERE id = ?', eventId);
    let before;
    const registry = await assertUpgrade(db, { driver, async afterCommit(version) {
      if (version !== '055') return;
      await db.run('INSERT INTO sites (id, code, name, created_at) VALUES (?, ?, ?, ?)', siteId, 'SYNTHETIC', 'Synthetic site', at);
      await db.run(`INSERT INTO hse_assets (id, site_id, kind, category, name, template_code, created_at, updated_at)
        VALUES (?, ?, 'tool', 'lifting', 'Synthetic subject', 'it_lifting', ?, ?)`, assetId, siteId, at, at);
      await db.run(`INSERT INTO hse_events (id, site_id, type, severity, occurred_on, created_at, updated_at)
        VALUES (?, ?, 'inspection', 'low', ?, ?, ?)`, eventId, siteId, day, at, at);
      await db.run(`INSERT INTO hse_inspections (id, site_id, asset_id, performed_on, performed_by, mode, outcome,
        next_due_on, hse_event_id, created_at, updated_at) VALUES (?, ?, ?, ?, 'Synthetic inspector', 'internal', 'pass', ?, ?, ?, ?)`,
      id, siteId, assetId, day, '2028-01-31', eventId, at, at);
      await db.run(`INSERT INTO hse_inspection_items (id, inspection_id, item_code, label, result, position)
        VALUES (?, ?, 'structure', 'Synthetic structural check', 'not_ok', 0)`, itemId, id);
      before = { inspection: await inspection(), items: await items(), event: await event() };
    } });
    t.assert.ok(registry.some(row => row.version === '056'));
    t.assert.deepStrictEqual({ ...await inspection() }, { ...before.inspection, computed_outcome: 'pass',
      declared_outcome: null, outcome_source: 'backfilled', template_status: null, template_id: null, template_code: null,
      template_version: null, template_content_hash: null, frequency_verified: driver === 'sqlite' ? 0 : false,
      place_id: null, installed_asset_id: null, legacy_source: null, legacy_id: null, ...legacyReviewFields });
    t.assert.deepStrictEqual((await items()).map(row => ({ ...row })), before.items.map(row =>
      ({ ...row, critical: null, evidence_attachment_id: null })));
    t.assert.deepStrictEqual(await event(), before.event);
  });
  await seedTemplateCatalogue(db);

  const liftingItems = findTemplate('it_lifting').items;
  for (const { name, assetTemplateCode, snapshot, links } of [
    { name: 'links a legacy snapshot that matches the seeded template exactly',
      assetTemplateCode: 'it_lifting', snapshot: liftingItems, links: true },
    { name: 'leaves a lifting snapshot unlinked after the asset switches to PPE',
      assetTemplateCode: 'it_ppe', snapshot: liftingItems, links: false },
    { name: 'leaves a legacy snapshot with an extra item unlinked',
      assetTemplateCode: 'it_lifting', snapshot: [...liftingItems, { code: 'unmatched', label: 'Original unmatched check' }],
      links: false },
  ]) {
    await t.test(`071 ${name}`, async t => {
      const legacy = await database(t, driver);
      const [siteId, assetId, inspectionId, auditId, actor] = Array.from({ length: 5 }, () => randomUUID());
      const at = '2026-01-31T12:00:00Z';
      const inspection = () => legacy.get('SELECT * FROM hse_inspections WHERE id = ?', inspectionId);
      const items = () => legacy.all('SELECT * FROM hse_inspection_items WHERE inspection_id = ? ORDER BY position', inspectionId);
      const audit = () => legacy.get('SELECT * FROM audit_events WHERE id = ?', auditId);
      let before, linkedBefore072, seedResult;
      await assertUpgrade(legacy, { driver, async afterCommit(version) {
        if (version === '071') {
          seedResult = await seedTemplateCatalogue(legacy);
          linkedBefore072 = { inspection: await inspection(), items: await items(), audit: await audit() };
        }
        if (version !== '070') return;
        await legacy.run('INSERT INTO sites (id, code, name, created_at) VALUES (?, ?, ?, ?)',
          siteId, 'SYNTHETIC-071', 'Synthetic legacy site', at);
        await legacy.run(`INSERT INTO hse_assets (id, site_id, kind, category, name, template_code, created_at, updated_at)
          VALUES (?, ?, 'tool', 'lifting', 'Synthetic legacy asset', 'it_lifting', ?, ?)`, assetId, siteId, at, at);
        await legacy.run(`INSERT INTO hse_inspections (id, site_id, asset_id, performed_on, performed_by, mode, outcome,
          computed_outcome, declared_outcome, outcome_source, template_status, created_at, updated_at)
          VALUES (?, ?, ?, '2026-01-31', 'Synthetic inspector', 'internal', 'pass', 'pass', 'pass', 'computed', 'draft', ?, ?)`,
        inspectionId, siteId, assetId, at, at);
        for (const [position, { code, label }] of snapshot.entries()) {
          await legacy.run(`INSERT INTO hse_inspection_items (id, inspection_id, item_code, label, result, note, position)
            VALUES (?, ?, ?, ?, ?, ?, ?)`, randomUUID(), inspectionId, code, label,
          code === 'structure' ? 'not_ok' : 'ok', position === 0 ? 'Original note' : null, position);
        }
        await legacy.run(`INSERT INTO audit_events (id, site_id, entity_type, entity_id, action, at, actor, changes)
          VALUES (?, ?, 'hse_inspection', ?, 'create', ?, ?, '{}')`, auditId, siteId, inspectionId, at, actor);
        if (assetTemplateCode !== 'it_lifting') {
          await legacy.run('UPDATE hse_assets SET template_code = ? WHERE id = ?', assetTemplateCode, assetId);
        }
        before = { inspection: await inspection(), items: await items(), audit: await audit() };
      } });
      const anomalies = { unlinkedInspections: links ? 0 : 1, unmatchedItems: 0 };
      t.assert.deepStrictEqual(seedResult, {
        inspectionsLinked: links ? 1 : 0, itemsBackfilled: links ? snapshot.length : 0, anomalies,
      });
      t.assert.deepStrictEqual({ ...await inspection() }, { ...linkedBefore072.inspection, ...legacyReviewFields });
      t.assert.deepStrictEqual((await items()).map(row => ({ ...row })), linkedBefore072.items.map(row =>
        ({ ...row, evidence_attachment_id: null })));
      t.assert.deepStrictEqual(await audit(), linkedBefore072.audit);
      const template = await legacy.get('SELECT id, content_hash FROM form_templates WHERE id = ?', `tpl_${assetTemplateCode}_v1`);
      t.assert.ok(template);
      const expected = { ...before.inspection, template_id: links ? template.id : null,
        template_code: links ? assetTemplateCode : null, template_version: links ? 1 : null,
        template_content_hash: links ? template.content_hash : null, frequency_verified: driver === 'sqlite' ? 0 : false,
        place_id: null, installed_asset_id: null, legacy_source: null, legacy_id: null, ...legacyReviewFields };
      const expectedItems = before.items.map((row, index) => {
        const critical = snapshot[index].critical;
        return { ...row, critical: links ? (driver === 'sqlite' ? Number(critical) : critical) : null, evidence_attachment_id: null };
      });
      t.assert.deepStrictEqual({ ...await inspection() }, expected);
      t.assert.deepStrictEqual((await items()).map(row => ({ ...row })), expectedItems);
      t.assert.deepStrictEqual(await audit(), before.audit);
      t.assert.deepStrictEqual(await seedTemplateCatalogue(legacy), { inspectionsLinked: 0, itemsBackfilled: 0, anomalies });
      t.assert.deepStrictEqual({ ...await inspection() }, expected);
      t.assert.deepStrictEqual((await items()).map(row => ({ ...row })), expectedItems);
      t.assert.deepStrictEqual(await audit(), before.audit);
    });
  }

  const { users, cookies } = await authFixture(db);
  const error = (status, code) => ({ status, code });
  const fixture = async (templateCode = 'it_lifting', roles = ['owner', 'editor', 'verifier', 'viewer']) => {
    const { jurisdiction } = findTemplate(templateCode);
    const site = await createSite(db, { code: randomUUID(), name: 'Synthetic inspection site', jurisdiction });
    for (const role of roles) await db.run('INSERT INTO site_members VALUES (?, ?, ?)', site.id, users[role].id, role);
    const template = await resolveTemplateForInspection(db, templateCode, site.id);
    const asset = await createHseAsset(db, { siteId: site.id, name: 'Synthetic asset', code: 'ASSET-1', templateCode }, users.owner);
    const input = { siteId: site.id, assetId: asset.id, performedOn: '2026-01-31',
      performedBy: 'Example inspector', mode: 'internal', outcome: 'pass',
      items: template.items.map(({ code }) => ({ code, result: 'ok' })),
    };
    const itemsFor = outcome => {
      if (outcome === 'pass') return input.items;
      const { code: failingCode } = template.items.find(item => item.critical === (outcome === 'fail'));
      return input.items.map(item => item.code === failingCode ? { ...item, result: 'not_ok' } : item);
    };
    return { site, asset, template, input, itemsFor,
      create: (changes = {}, user = users.owner) => createInspection(db, { ...input, ...changes }, user),
      list: (changes = {}, user = users.verifier) => listInspections(db, { siteId: site.id, ...changes }, user),
    };
  };

  await t.test('stores complete snapshots in template order and trims performer text', async t => {
    const f = await fixture();
    const results = ['not_ok', 'na', ...f.template.items.slice(2).map(() => 'ok')];
    const items = f.input.items.map((item, position) => ({ ...item,
      result: results[position], note: position < 2 ? ' Example note ' : null,
      label: 'Untrusted label', position: 99,
    })).reverse();
    const untrustedEventId = randomUUID();
    const row = await f.create({ items, performedBy: ' Example inspector ', performerRole: ' Competent person ',
      mode: 'external', outcome: 'pass_with_notes', notes: ' Header note ', hseEventId: untrustedEventId });
    t.assert.strictEqual(row.performed_by, 'Example inspector');
    t.assert.strictEqual(row.performer_role, 'Competent person');
    t.assert.strictEqual(row.mode, 'external');
    t.assert.strictEqual(row.outcome, 'pass_with_notes');
    t.assert.strictEqual(row.notes, 'Header note');
    t.assert.strictEqual(row.hse_event_id, null);
    t.assert.deepStrictEqual([row.template_id, row.template_code, row.template_version, row.template_content_hash,
      row.template_status, row.frequency_verified], [f.template.id, f.template.code, 1, f.template.content_hash, 'draft', false]);
    t.assert.strictEqual(row.performed_on, '2026-01-31');
    t.assert.ok(Number.isFinite(Date.parse(row.created_at)));
    t.assert.strictEqual(new Date(row.updated_at).toISOString(), new Date(row.created_at).toISOString());
    const stored = await db.all('SELECT * FROM hse_inspection_items WHERE inspection_id = ? ORDER BY position', row.id);
    t.assert.strictEqual(stored.length, f.template.items.length);
    t.assert.deepStrictEqual(stored.map(item => [item.item_code, item.label, item.position, item.result]),
      f.template.items.map((item, position) => [item.code, item.label, position, results[position]]));
    t.assert.deepStrictEqual(row.items.map(item => item.critical), f.template.items.map(item => item.critical));
    t.assert.strictEqual(stored[0].note, 'Example note');
    t.assert.strictEqual(stored[1].note, 'Example note');
    t.assert.strictEqual(new Set(stored.map(item => item.id)).size, stored.length);
    t.assert.ok(await db.get('SELECT id FROM hse_inspections WHERE id = ?', row.id));
  });

  await t.test('A01 stores computed and declared outcomes without creating register rows or event audits', async t => {
    const f = await fixture();
    for (const [mode, outcome] of [
      ['internal', 'pass'], ['external', 'pass_with_notes'], ['internal', 'fail'],
    ]) {
      const row = await f.create({ mode, outcome, items: f.itemsFor(outcome) }, users.editor);
      for (const saved of [row, await getInspection(db, row.id, users.verifier), (await f.list()).find(item => item.id === row.id)]) {
        t.assert.deepStrictEqual([saved.outcome, saved.computed_outcome, saved.declared_outcome, saved.outcome_source,
          saved.template_status, saved.frequency_verified, saved.hse_event_id], [outcome, outcome, outcome, 'computed', 'draft', false, null]);
      }
    }
    t.assert.deepStrictEqual(await listHseEvents(db, { siteId: f.site.id }, users.owner), []);
    t.assert.deepStrictEqual(await listAuditEvents(db, { siteId: f.site.id, entityType: 'hse_event' }, users.owner), []);
    t.assert.deepStrictEqual(await hseSummary(db, { siteId: f.site.id }, users.verifier), {
      by_type: { near_miss: 0, accident: 0, observation: 0, inspection: 0, external_visit: 0 },
      by_severity: { low: 0, medium: 0, high: 0 }, total: 0,
    });
  });

  for (const approve of [false, true]) {
    await t.test(`A03 retains version 1 snapshots when version 2 is ${approve ? 'approved' : 'draft'}`, async t => {
      const f = await fixture();
      const code = approve ? 'synthetic_approved_snapshot' : 'synthetic_draft_snapshot';
      const input = { siteId: f.site.id, code, category: 'lifting', kind: 'tool', title: 'Synthetic versioned checklist',
        reference: 'Synthetic reference', source: 'Synthetic source', intervalMonths: 12 };
      const first = await createTemplate(db, { ...input, items: [
        { code: 'structure', label: 'Original structure check', critical: true, position: 4 },
        { code: 'label', label: 'Original label check', critical: false, position: 1 },
      ] }, users.owner);
      await updateHseAsset(db, f.asset.id, { templateCode: code }, users.owner);
      const historical = await f.create({ items: [{ code: 'structure', result: 'ok' }, { code: 'label', result: 'ok' }] });
      const storedSnapshot = await getInspection(db, historical.id, users.verifier);
      const revisionFields = { ...input, referenceStatus: 'VERIFICATO', frequencyVerified: approve, items: [
        { code: 'structure', label: 'Revised structure check', critical: false },
        { code: 'control', label: 'New control check', critical: true },
      ] };
      const second = await createTemplate(db, revisionFields, users.owner);
      if (approve) {
        await approveTemplate(db, second.id, f.site.id, users.owner);
        await createTemplate(db, { ...input, items: [{ code: 'draft_only', label: 'Draft check', critical: true }] }, users.owner);
      }
      const current = await f.create({ items: [{ code: 'control', result: 'ok' }, { code: 'structure', result: 'ok' }] });
      t.assert.notStrictEqual(second.content_hash, first.content_hash);
      t.assert.deepStrictEqual([current.template_id, current.template_version, current.template_content_hash,
        current.template_status, current.frequency_verified], [second.id, 2, second.content_hash, approve ? 'approved' : 'draft', approve]);
      const detail = await getInspection(db, historical.id, users.verifier);
      t.assert.deepStrictEqual(detail, storedSnapshot);
      t.assert.deepStrictEqual([detail.template_id, detail.template_code, detail.template_version, detail.template_content_hash,
        detail.template_status, detail.frequency_verified], [first.id, code, 1, first.content_hash, 'draft', false]);
      t.assert.deepStrictEqual(detail.items.map(item => [item.item_code, item.label, item.position, item.critical]), [
        ['label', 'Original label check', 1, false], ['structure', 'Original structure check', 4, true],
      ]);
      t.assert.deepStrictEqual((await f.list()).map(row => [row.template_id, row.template_version, row.frequency_verified]).sort(),
        [[first.id, 1, false], [second.id, 2, approve]].sort());
    });
  }

  await t.test('reports unknown and retired-only template codes explicitly', async t => {
    const f = await fixture(), code = 'synthetic_retired_snapshot';
    await t.assert.rejects(() => resolveTemplateForInspection(db, code, f.site.id), error(404, 'TEMPLATE_NOT_FOUND'));
    const { id } = await createTemplate(db, { siteId: f.site.id, code, kind: 'tool', category: 'lifting',
      title: 'Synthetic checklist', reference: 'Synthetic reference', source: 'Synthetic source', intervalMonths: 12,
      items: [{ code: 'structure', label: 'Synthetic structural check', critical: true }] }, users.owner);
    await updateHseAsset(db, f.asset.id, { templateCode: code }, users.owner);
    await retireTemplate(db, id, f.site.id, users.owner);
    await t.assert.rejects(() => f.create(), error(409, 'TEMPLATE_UNAVAILABLE'));
    t.assert.deepStrictEqual(await f.list(), []);
  });

  await t.test('stores optional same-site context and rejects invalid references without side effects', async t => {
    const f = await fixture(), foreign = await fixture();
    const at = '2026-01-01T00:00:00Z';
    const place = async (site, archivedAt = null) => {
      const id = randomUUID();
      await db.run(`INSERT INTO places (id, site_id, kind, name, created_by, archived_at, created_at, updated_at)
        VALUES (?, ?, 'room', 'Synthetic room', ?, ?, ?, ?)`, id, site.id, users.owner.id, archivedAt, at, at);
      return { id, name: 'Synthetic room', kind: 'room' };
    };
    const asset = async (site, archivedAt = null) => {
      const id = randomUUID(), tag = `SYN-${id}`;
      await db.run(`INSERT INTO assets (id, site_id, tag, name, category, status, installed_on, archived_at, created_at, updated_at)
        VALUES (?, ?, ?, 'Synthetic installed asset', 'pump', 'installed', '2026-01-01', ?, ?, ?)`, id, site.id, tag, archivedAt, at, at);
      return { id, name: 'Synthetic installed asset', status: 'installed', tag };
    };
    const localPlace = await place(f.site), localAsset = await asset(f.site);
    const linked = await f.create({ placeId: localPlace.id.toUpperCase(), installedAssetId: localAsset.id });
    const unlinked = await f.create({ placeId: null });
    for (const view of [linked, (await f.list()).find(row => row.id === linked.id), await getInspection(db, linked.id, users.verifier)]) {
      t.assert.deepStrictEqual([view.place_id, view.installed_asset_id, view.place, view.installed_asset],
        [localPlace.id, localAsset.id, localPlace, localAsset]);
    }
    t.assert.deepStrictEqual([unlinked.place_id, unlinked.installed_asset_id, unlinked.place, unlinked.installed_asset],
      [null, null, null, null]);
    const readState = async () => ({
      inspections: await db.all('SELECT * FROM hse_inspections ORDER BY id'),
      answers: await db.all('SELECT * FROM hse_inspection_items ORDER BY id'),
      audit: await db.all('SELECT * FROM audit_events ORDER BY id'),
    });
    const failures = [
      [{ placeId: 'malformed' }, 400, 'VALIDATION_ERROR'],
      [{ installedAssetId: 'malformed' }, 400, 'VALIDATION_ERROR'],
      [{ placeId: randomUUID() }, 404, 'REFERENCE_NOT_FOUND'],
      [{ installedAssetId: randomUUID() }, 404, 'REFERENCE_NOT_FOUND'],
      [{ placeId: (await place(foreign.site)).id }, 422, 'CROSS_SITE_REFERENCE'],
      [{ installedAssetId: (await asset(foreign.site)).id }, 422, 'CROSS_SITE_REFERENCE'],
      [{ placeId: (await place(f.site, at)).id }, 409, 'PLACE_ARCHIVED'],
      [{ installedAssetId: (await asset(f.site, at)).id }, 409, 'ASSET_ARCHIVED'],
    ];
    const before = await readState();
    for (const [input, status, code] of failures) {
      await t.assert.rejects(() => f.create(input), error(status, code));
      t.assert.deepStrictEqual(await readState(), before);
    }
  });

  await t.test('derives every status in order using local calendar dates and an inclusive 30-day window', async t => {
    const previousTimezone = process.env.TZ;
    process.env.TZ = 'America/Los_Angeles';
    t.after(() => {
      if (previousTimezone === undefined) delete process.env.TZ;
      else process.env.TZ = previousTimezone;
    });
    // UTC is already November 15, while the server calendar is November 14.
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-15T07:30:00Z') });
    const f = await fixture();
    const listedAsset = async () => (await listHseAssets(db, { siteId: f.site.id }, users.verifier))[0];
    const never = await listedAsset();
    t.assert.deepStrictEqual([never.lastInspectionOn, never.lastOutcome, never.nextDueOn, never.status], [null, null, null, 'never']);
    const cases = [
      ['fail', '2026-11-13', 'failed'],
      ['fail', '2027-01-01', 'failed'],
      ['pass', '2026-11-13', 'overdue'],
      ['pass', '2026-11-14', 'due_soon'],
      ['pass_with_notes', '2026-12-14', 'due_soon'],
      ['pass', '2026-12-15', 'ok'],
      ['pass', null, 'ok'],
    ];
    for (const [index, [outcome, nextDueOn, status]] of cases.entries()) {
      const performedOn = `2026-10-${String(index + 1).padStart(2, '0')}`;
      const inspection = await f.create({ performedOn, outcome, items: f.itemsFor(outcome), nextDueOn: nextDueOn ?? '2027-01-01' });
      // Null due dates are valid stored history even though create requires a date.
      if (nextDueOn === null) await db.run('UPDATE hse_inspections SET next_due_on = NULL WHERE id = ?', inspection.id);
      const row = await listedAsset();
      t.assert.deepStrictEqual([row.lastInspectionOn, row.lastOutcome, row.nextDueOn, row.status],
        [performedOn, outcome, nextDueOn, status]);
    }
  });

  await t.test('asset status uses performed date then creation date, independent of insertion order and other assets', async t => {
    const f = await fixture(), other = await fixture();
    const secondAsset = await createHseAsset(db, { siteId: f.site.id, name: 'Uninspected asset', templateCode: f.template.code }, users.owner);
    const latest = await f.create({ performedOn: '2026-10-02', outcome: 'fail', items: f.itemsFor('fail') });
    const sameDateOlder = await f.create({ performedOn: '2026-10-02', nextDueOn: '2099-01-01' });
    await f.create({ performedOn: '2026-10-01', nextDueOn: '2099-01-01' });
    await other.create({ performedOn: '2026-10-03' });
    await db.run('UPDATE hse_inspections SET created_at = ? WHERE id = ?', '2026-10-03T01:00:00.000Z', latest.id);
    await db.run('UPDATE hse_inspections SET created_at = ? WHERE id = ?', '2026-10-03T00:00:00.000Z', sameDateOlder.id);
    const rows = await listHseAssets(db, { siteId: f.site.id }, users.verifier);
    const row = rows.find(row => row.id === f.asset.id);
    t.assert.deepStrictEqual([row.lastInspectionOn, row.lastOutcome, row.nextDueOn, row.status],
      [latest.performed_on, latest.outcome, latest.next_due_on, 'failed']);
    t.assert.strictEqual(rows.find(row => row.id === secondAsset.id).status, 'never');
    t.assert.strictEqual(rows.length, 2);
  });

  await t.test('rejects missing, duplicate, unknown and invalid results without partial data', async t => {
    const f = await fixture();
    for (const [items, code] of [
      [undefined, 'INSPECTION_ITEMS_INCOMPLETE'], [[], 'INSPECTION_ITEMS_INCOMPLETE'],
      [f.input.items.slice(1), 'INSPECTION_ITEMS_INCOMPLETE'],
      [[{ code: f.input.items[0].code }, ...f.input.items.slice(1)], 'INSPECTION_ITEMS_INCOMPLETE'],
      [[...f.input.items, f.input.items[0]], 'INSPECTION_ITEMS_INCOMPLETE'],
      [[...f.input.items.slice(1), f.input.items[1]], 'INSPECTION_ITEMS_INCOMPLETE'],
      [[...f.input.items, { code: 'unknown', result: 'ok' }], 'INSPECTION_ITEMS_UNKNOWN'],
      [[{ code: 'unknown', result: 'ok' }, ...f.input.items.slice(1)], 'INSPECTION_ITEMS_UNKNOWN'],
      [[{ ...f.input.items[0], result: 'bad' }, ...f.input.items.slice(1)], 'VALIDATION_ERROR'],
      [[null, ...f.input.items.slice(1)], 'VALIDATION_ERROR'],
    ]) await t.assert.rejects(() => f.create({ items }), error(400, code));
    t.assert.deepStrictEqual(await db.all('SELECT * FROM hse_inspections WHERE site_id = ?', f.site.id), []);
    t.assert.deepStrictEqual(await db.all(`SELECT i.* FROM hse_inspection_items i
      JOIN hse_inspections h ON h.id = i.inspection_id WHERE h.site_id = ?`, f.site.id), []);
    t.assert.strictEqual((await listAuditEvents(db, { siteId: f.site.id, entityType: 'hse_inspection' }, users.owner)).length, 0);
  });

  await t.test('rejects contradictory declarations and unnoted NA items atomically', async t => {
    const f = await fixture();
    const critical = f.itemsFor('fail').map(item => ({ ...item, critical: false }));
    for (const [outcome, items] of [['pass', critical], ['pass_with_notes', critical], ['fail', f.input.items],
      ['pass', f.itemsFor('pass_with_notes')]]) {
      await t.assert.rejects(() => f.create({ outcome, items, computedOutcome: outcome, templateStatus: 'verified' }),
        error(400, 'OUTCOME_CONTRADICTS_ITEMS'));
    }
    for (const note of [undefined, null, '', ' \t ']) {
      const items = [{ ...f.input.items[0], result: 'na', note }, ...f.input.items.slice(1)];
      await t.assert.rejects(() => f.create({ items }), error(400, 'INSPECTION_NA_NOTE_REQUIRED'));
    }
    t.assert.deepStrictEqual(await f.list(), []);
    t.assert.deepStrictEqual(await listAuditEvents(db, { siteId: f.site.id, entityType: 'hse_inspection' }, users.owner), []);
    const items = [{ ...f.input.items[0], result: 'na', note: ' Synthetic explanation ' }, ...f.input.items.slice(1)];
    const saved = await f.create({ items });
    t.assert.strictEqual(saved.computed_outcome, 'pass');
    t.assert.strictEqual(saved.items[0].note, 'Synthetic explanation');
  });

  await t.test('enforces the selected template N/A rules before writing an inspection', async t => {
    const f = await fixture(), code = 'synthetic_na_rules';
    const template = await createTemplate(db, { siteId: f.site.id, code, kind: 'tool', category: 'lifting',
      title: 'Synthetic N/A checklist', reference: 'Synthetic reference', source: 'Synthetic source', intervalMonths: 12,
      items: [
        { code: 'required_check', label: 'Synthetic required check', critical: true, naAllowed: false },
        { code: 'optional_reason', label: 'Synthetic optional reason', critical: false, naRequiresReason: false },
        { code: 'required_reason', label: 'Synthetic required reason', critical: false, naRequiresReason: true },
      ] }, users.owner);
    await updateHseAsset(db, f.asset.id, { templateCode: code }, users.owner);
    const answers = change => template.items.map(({ code }) => code === change.code ? change : { code, result: 'ok' });
    for (const [answer, errorCode] of [
      [{ code: 'required_check', result: 'na', note: 'Synthetic explanation', na_allowed: true }, 'INSPECTION_NA_NOT_ALLOWED'],
      [{ code: 'required_reason', result: 'na', note: '  ', na_requires_reason: false }, 'INSPECTION_NA_NOTE_REQUIRED'],
    ]) {
      await t.assert.rejects(() => f.create({ items: answers(answer) }), error(400, errorCode));
      t.assert.deepStrictEqual(await f.list(), []);
      t.assert.deepStrictEqual(await db.all(`SELECT item.id FROM hse_inspection_items item
        JOIN hse_inspections inspection ON inspection.id = item.inspection_id WHERE inspection.site_id = ?`, f.site.id), []);
      t.assert.deepStrictEqual(await listAuditEvents(db, { siteId: f.site.id, entityType: 'hse_inspection' }, users.owner), []);
    }

    const saved = await f.create({ items: answers({ code: 'optional_reason', result: 'na' }) });
    t.assert.deepStrictEqual([saved.template_id, saved.computed_outcome], [template.id, 'pass']);
    const item = (await getInspection(db, saved.id, users.verifier)).items.find(item => item.item_code === 'optional_reason');
    t.assert.deepStrictEqual([item.result, item.note], ['na', null]);
  });

  await t.test('computes month intervals with end-of-month clamping and leap years', async t => {
    for (const [template, performedOn, expected] of [
      ['it_lifting', '2026-01-31', '2028-01-31'],
      ['uk_lifting_accessories', '2026-08-31', '2027-02-28'],
      ['it_scaffolding', '2026-11-30', '2027-02-28'],
      ['uk_lifting_accessories', '2027-08-31', '2028-02-29'],
      ['it_ppe', '2028-02-29', '2029-02-28'],
    ]) {
      const f = await fixture(template);
      t.assert.strictEqual((await f.create({ performedOn })).next_due_on, expected);
    }
  });

  await t.test('respects and validates supplied nextDueOn and nextOn dates', async t => {
    const f = await fixture();
    for (const field of ['nextDueOn', 'nextOn']) {
      const row = await f.create({ [field]: '2030-02-28' });
      t.assert.strictEqual(row.next_due_on, '2030-02-28');
      t.assert.strictEqual((await getInspection(db, row.id, users.verifier)).next_due_on, '2030-02-28');
      for (const value of [null, '', '2027-02-29', '2026-04-31', '2026-13-01', '0000-01-01', '2026-01-01T00:00:00Z', 20260101]) {
        await t.assert.rejects(() => f.create({ [field]: value }), error(400, 'VALIDATION_ERROR'));
      }
    }
    await t.assert.rejects(() => f.create({ nextOn: '2030-02-28', nextDueOn: '2030-03-01' }), error(400, 'VALIDATION_ERROR'));
    t.assert.strictEqual((await f.create({ nextOn: '2030-02-28', nextDueOn: '2030-02-28' })).next_due_on, '2030-02-28');
  });

  await t.test('validates required fields, calendar dates, enums, text types and identifiers', async t => {
    const f = await fixture();
    for (const changes of [
      { performedOn: null }, { performedOn: '2026-02-29' }, { performedOn: '2026-04-31' },
      { performedOn: '2026-1-01' }, { performedOn: '0000-01-01' }, { performedOn: 'invalid' },
      { performedBy: null }, { performedBy: '' }, { performedBy: '  ' }, { performedBy: 42 },
      { performedBy: 'x'.repeat(201) }, { mode: 'other' }, { mode: null }, { outcome: 'other' },
      { outcome: null }, { performerRole: [] }, { notes: 42 },
      { items: f.input.items.map(item => ({ ...item, note: 42 })) },
      { siteId: undefined }, { siteId: 'bad' }, { assetId: undefined }, { assetId: 'bad' },
    ]) await t.assert.rejects(() => f.create(changes), error(400, 'VALIDATION_ERROR'));
    for (const input of [null, [], 'invalid']) {
      await t.assert.rejects(() => createInspection(db, input, users.owner), error(400, 'VALIDATION_ERROR'));
    }
    t.assert.strictEqual((await f.create({ performedBy: ` ${'x'.repeat(200)} `, performedOn: '2028-02-29' })).performed_by.length, 200);
    await t.assert.rejects(() => f.list({ siteId: 'bad' }), error(400, 'VALIDATION_ERROR'));
    await t.assert.rejects(() => f.list({ assetId: '' }), error(400, 'VALIDATION_ERROR'));
    await t.assert.rejects(() => getInspection(db, 'bad', users.verifier), error(400, 'VALIDATION_ERROR'));
    await t.assert.rejects(() => getInspection(db, randomUUID(), users.verifier), error(404, 'INSPECTION_NOT_FOUND'));
  });

  await t.test('rejects foreign, missing and soft-deleted assets for create and filtering', async t => {
    const f = await fixture(), other = await fixture();
    const historical = await f.create();
    await deleteHseAsset(db, f.asset.id, users.owner);
    for (const assetId of [other.asset.id, randomUUID(), f.asset.id]) {
      await t.assert.rejects(() => f.create({ assetId }), error(404, 'ASSET_NOT_FOUND'));
      await t.assert.rejects(() => f.list({ assetId }), error(404, 'ASSET_NOT_FOUND'));
    }
    t.assert.strictEqual((await getInspection(db, historical.id, users.verifier)).id, historical.id);
    t.assert.strictEqual((await getInspection(db, historical.id, users.verifier)).hse_event_id, historical.hse_event_id);
    t.assert.deepStrictEqual((await f.list()).map(row => row.id), [historical.id]);
    const events = await listHseEvents(db, { siteId: f.site.id }, users.owner);
    t.assert.deepStrictEqual(events, []);
    t.assert.deepStrictEqual(await listHseAssets(db, { siteId: f.site.id }, users.verifier), []);
  });

  await t.test('enforces owner/editor writes and HSE reads, rejects non-members', async t => {
    const f = await fixture();
    const row = await f.create({}, users.editor);
    for (const role of ['viewer', 'verifier']) {
      await t.assert.rejects(() => f.create({}, users[role]), error(403, 'FORBIDDEN'));
    }
    for (const role of ['owner', 'editor', 'verifier']) {
      t.assert.deepStrictEqual((await f.list({}, users[role])).map(item => item.id), [row.id]);
      t.assert.strictEqual((await getInspection(db, row.id, users[role])).id, row.id);
    }
    await t.assert.rejects(() => f.list({}, users.viewer), error(403, 'FORBIDDEN'));
    await t.assert.rejects(() => getInspection(db, row.id, users.viewer), error(403, 'FORBIDDEN'));
    const restricted = await fixture('it_lifting', ['owner']);
    const other = await restricted.create();
    // No membership on the restricted site (F-22): the answer is the one for a site that does not exist.
    for (const call of [
      () => restricted.create({}, users.verifier), () => restricted.list({}, users.verifier),
      () => getInspection(db, other.id, users.verifier),
    ]) await t.assert.rejects(call, error(404, 'SITE_NOT_FOUND'));
    for (const call of [() => f.create({}, null), () => f.list({}, null), () => getInspection(db, row.id, null)]) {
      await t.assert.rejects(call, error(401, 'UNAUTHENTICATED'));
    }
  });

  await t.test('HSE module gate blocks all three operations', async t => {
    const f = await fixture(), row = await f.create();
    await saveModuleAccess(db, { siteId: f.site.id, memberId: users.editor.id, module: 'hse', allowed: false }, users.owner);
    for (const call of [
      () => f.create({}, users.editor), () => f.list({}, users.editor),
      () => getInspection(db, row.id, users.editor),
    ]) await t.assert.rejects(call, error(403, 'MODULE_FORBIDDEN'));
    t.assert.strictEqual((await f.list()).length, 1);
  });

  await t.test('lists only the requested site and asset, ordered by performed date then creation', async t => {
    const f = await fixture(), other = await fixture();
    const secondAsset = await createHseAsset(db, { siteId: f.site.id, name: 'Second asset', templateCode: f.template.code }, users.owner);
    const older = await f.create({ performedOn: '2026-01-01' });
    const sameDateOlder = await f.create({ performedOn: '2026-02-01' });
    const sameDateNewer = await f.create({ performedOn: '2026-02-01' });
    const differentAsset = await f.create({ assetId: secondAsset.id, performedOn: '2026-03-01' });
    await other.create({ performedOn: '2027-01-01' });
    await db.run('UPDATE hse_inspections SET created_at = ? WHERE id = ?', '2026-04-01T00:00:00.000Z', sameDateOlder.id);
    await db.run('UPDATE hse_inspections SET created_at = ? WHERE id = ?', '2026-04-02T00:00:00.000Z', sameDateNewer.id);
    t.assert.deepStrictEqual((await f.list()).map(row => row.id), [differentAsset.id, sameDateNewer.id, sameDateOlder.id, older.id]);
    t.assert.deepStrictEqual((await f.list({ assetId: f.asset.id.toUpperCase() })).map(row => row.id), [sameDateNewer.id, sameDateOlder.id, older.id]);
    t.assert.deepStrictEqual(await f.list({ assetId: (await createHseAsset(db, { siteId: f.site.id,
      name: 'Uninspected asset', templateCode: f.template.code }, users.owner)).id }), []);
  });

  await t.test('get returns ordered stored items and the asset summary after a template change', async t => {
    const f = await fixture(), row = await f.create({ items: [...f.input.items].reverse() });
    // Give the first item a later position to prove the query orders stored positions.
    await db.run('UPDATE hse_inspection_items SET position = ? WHERE id = ?', 99, row.items[0].id);
    await updateHseAsset(db, f.asset.id, { templateCode: 'it_ppe' }, users.owner);
    const detail = await getInspection(db, row.id, users.verifier);
    t.assert.deepStrictEqual({ ...detail.asset }, { id: f.asset.id, name: f.asset.name, code: f.asset.code, template_code: 'it_ppe' });
    t.assert.deepStrictEqual(detail.items.map(item => item.position), [...f.template.items.slice(1).map((_, index) => index + 1), 99]);
    t.assert.deepStrictEqual(detail.items.map(item => item.label), [...f.template.items.slice(1), f.template.items[0]].map(item => item.label));
  });

  await t.test('create appends an audit row with the actor and persisted header', async t => {
    const f = await fixture(), row = await f.create({}, users.editor);
    const events = await listAuditEvents(db, { siteId: f.site.id, entityType: 'hse_inspection', entityId: row.id }, users.owner);
    t.assert.strictEqual(events.length, 1);
    t.assert.strictEqual(events[0].actor, users.editor.id);
    t.assert.strictEqual(events[0].action, 'create');
    const changes = JSON.parse(events[0].changes);
    t.assert.strictEqual(changes.id, row.id);
    t.assert.strictEqual(changes.asset_id, f.asset.id);
    t.assert.strictEqual(changes.performed_on, row.performed_on);
    t.assert.strictEqual(changes.next_due_on, row.next_due_on);
    t.assert.strictEqual(changes.computed_outcome, row.computed_outcome);
    t.assert.strictEqual(changes.declared_outcome, row.declared_outcome);
    t.assert.strictEqual(changes.outcome_source, row.outcome_source);
    t.assert.strictEqual(changes.template_status, row.template_status);
    t.assert.ok(!Object.hasOwn(changes, 'hse_event_id'));
    t.assert.ok(!Object.hasOwn(changes, 'asset'));
  });

  await t.test('item and audit failures roll back the inspection and its snapshots', async t => {
    const f = await fixture();
    const counts = async () => Promise.all(['hse_events', 'hse_inspections', 'hse_inspection_items', 'audit_events']
      .map(async table => Number((await db.get(`SELECT COUNT(*) AS total FROM ${table}`)).total)));
    const before = await counts();
    for (const failure of ['item', 'audit']) {
      let inserted = 0;
      const failing = { transaction: fn => db.transaction(tx => fn({ ...tx,
        get: (sql, ...values) => {
          if (failure === 'item' && sql.startsWith('INSERT INTO hse_inspection_items') && ++inserted === 2) {
            throw new Error('Synthetic item failure');
          }
          return tx.get(sql, ...values);
        },
        run: (sql, ...values) => {
          if (failure === 'audit' && sql.startsWith('INSERT INTO audit_events')) throw new Error('Synthetic audit failure');
          return tx.run(sql, ...values);
        },
      })) };
      await t.assert.rejects(() => createInspection(failing, f.input, users.owner), /Synthetic (item|audit) failure/);
      t.assert.deepStrictEqual(await counts(), before);
    }
  });

  await t.test('migration enforces enums, foreign keys, unique codes and the lookup index', async t => {
    const f = await fixture(), row = await f.create();
    t.assert.strictEqual(await migrate(db, { driver }), 0);
    for (const [column, value] of [['mode', 'bad'], ['outcome', 'bad']]) {
      await t.assert.rejects(() => db.run(`UPDATE hse_inspections SET ${column} = ? WHERE id = ?`, value, row.id), /check/i);
    }
    for (const column of ['site_id', 'asset_id', 'template_id', 'place_id', 'installed_asset_id']) {
      await t.assert.rejects(() => db.run(`UPDATE hse_inspections SET ${column} = ? WHERE id = ?`, randomUUID(), row.id), /foreign key/i);
    }
    const item = row.items[0];
    await t.assert.rejects(() => db.run('UPDATE hse_inspection_items SET result = ? WHERE id = ?', 'bad', item.id), /check/i);
    await t.assert.rejects(() => db.run('UPDATE hse_inspection_items SET inspection_id = ? WHERE id = ?', randomUUID(), item.id), /foreign key/i);
    await t.assert.rejects(() => db.run('UPDATE hse_inspection_items SET evidence_attachment_id = ? WHERE id = ?', randomUUID(), item.id), /foreign key/i);
    await t.assert.rejects(() => db.run(`INSERT INTO hse_inspection_items
      (id, inspection_id, item_code, label, result, position) VALUES (?, ?, ?, ?, 'ok', 0)`,
    randomUUID(), row.id, item.item_code, item.label), /unique/i);
    if (driver === 'sqlite') {
      t.assert.deepStrictEqual((await db.all('PRAGMA index_info(hse_inspections_site_asset_performed)')).map(row => row.name), ['site_id', 'asset_id', 'performed_on']);
    } else {
      const index = await db.get("SELECT indexdef FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'hse_inspections_site_asset_performed'");
      t.assert.match(index.indexdef, /\(site_id, asset_id, performed_on\)/);
      const columns = await db.all("SELECT column_name, udt_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'hse_inspections'");
      for (const [name, type] of [['id', 'uuid'], ['site_id', 'uuid'], ['asset_id', 'uuid'], ['performed_on', 'date'],
        ['next_due_on', 'date'], ['hse_event_id', 'uuid'], ['created_at', 'timestamptz'], ['updated_at', 'timestamptz']]) {
        t.assert.strictEqual(columns.find(row => row.column_name === name).udt_name, type);
      }
    }
  });

  await t.test('C-05a inspection workflow over the HTTP request listener', async t => {
    const request = requestListener(createServer(db, { authBypassUser: '', demoSandbox: false }));
    const api = async (url, { method = 'GET', body, role = 'owner' } = {}) => {
      const response = await request(url, { method, body, cookie: cookies[role] });
      return { status: response.status, body: response.body };
    };
    const path = '/api/hse/inspections';
    const restricted = await fixture('it_lifting', ['owner']);
    const status = (id, to, role = 'verifier', note) => api(`${path}/${id}/status`, { method: 'PATCH', body: { to, note }, role });
    const history = (id, role = 'verifier') => api(`${path}/${id}/history`, { role });
    const outcome = response => [response.status, response.body.code];

    await t.test('R-01 and R-02 record submission and require an independent reviewer with a note', async t => {
      const site = await fixture();
      const created = await api(path, { method: 'POST', body: site.input });
      t.assert.strictEqual(created.status, 201);
      const submitted = created.body;
      const listed = await api(`${path}?siteId=${site.site.id}`, { role: 'verifier' });
      const detail = await api(`${path}/${submitted.id}`, { role: 'verifier' });
      t.assert.strictEqual(listed.status, 200);
      t.assert.strictEqual(detail.status, 200);
      for (const row of [submitted, listed.body[0], detail.body]) {
        t.assert.deepStrictEqual([row.status, row.revision, row.submitted_by_id, row.submitted_at],
          ['submitted', 1, users.owner.id, new Date(row.created_at).toISOString()]);
      }
      for (const [role, note, expected] of [
        ['editor', 'Reviewed checklist', [403, 'FORBIDDEN']],
        ['owner', 'Reviewed checklist', [409, 'SELF_REVIEW_FORBIDDEN']],
        ['verifier', undefined, [400, 'VALIDATION_ERROR']],
        ['verifier', '  ', [400, 'VALIDATION_ERROR']],
      ]) t.assert.deepStrictEqual(outcome(await status(submitted.id, 'reviewed', role, note)), expected);
      t.assert.strictEqual((await history(submitted.id)).body.history.length, 1);

      const reviewed = await status(submitted.id, 'reviewed', 'verifier', '  Reviewed checklist  ');
      t.assert.deepStrictEqual(outcome(reviewed), [200, undefined]);
      t.assert.strictEqual(reviewed.body.status, 'reviewed');
      t.assert.strictEqual(reviewed.body.reviewed_by_id, users.verifier.id);
      t.assert.strictEqual(reviewed.body.reviewed_at, new Date(reviewed.body.updated_at).toISOString());
      const [update] = (await history(submitted.id)).body.history.filter(event => event.action === 'update');
      t.assert.strictEqual(update.actor, users.verifier.id);
      t.assert.deepStrictEqual(JSON.parse(update.changes), {
        status: { from: 'submitted', to: 'reviewed' }, reviewed_by_id: { from: null, to: users.verifier.id },
        reviewed_at: { from: null, to: reviewed.body.reviewed_at }, note: 'Reviewed checklist',
      });

      const editorSubmission = await site.create({}, users.editor);
      t.assert.strictEqual((await status(editorSubmission.id, 'reviewed', 'owner', 'Owner review')).body.reviewed_by_id, users.owner.id);
      await db.run("INSERT INTO site_members VALUES (?, ?, 'owner')", legacy.siteId, users.owner.id);
      const legacyReviewed = await status(legacy.inspectionId, 'reviewed', 'owner', 'Review of historical record');
      t.assert.strictEqual(legacyReviewed.status, 200);
      t.assert.deepStrictEqual([legacyReviewed.body.submitted_by_id, legacyReviewed.body.submitted_at,
        legacyReviewed.body.status, legacyReviewed.body.reviewed_by_id], [null, null, 'reviewed', users.owner.id]);
    });

    await t.test('R-03 closure checks unresolved findings on the current inspection revision', async t => {
      const site = await fixture();
      const inspection = await site.create();
      const raise = async (inspectionId, description) => (await createFindingResponse(db, {
        siteId: site.site.id, inspectionId, itemCode: inspection.items[0].item_code,
        kind: 'observation', severity: 'low', description,
      }, users.editor)).body;
      const move = (id, to, role, note) => transitionFinding(db, id, { to, note }, users[role]);
      const close = () => status(inspection.id, 'closed');

      t.assert.deepStrictEqual(outcome(await close()), [409, 'INVALID_TRANSITION']);
      t.assert.strictEqual((await status(inspection.id, 'reviewed', 'verifier', 'Reviewed checklist')).status, 200);
      t.assert.deepStrictEqual(outcome(await status(inspection.id, 'closed', 'editor')), [403, 'FORBIDDEN']);

      const { id: findingId } = await raise(inspection.id, 'Synthetic finding to verify');
      t.assert.deepStrictEqual(outcome(await close()), [409, 'FINDINGS_OPEN']);
      for (const [state, note] of [['actioned', undefined], ['corrected', 'Synthetic correction']]) {
        t.assert.strictEqual((await move(findingId, state, 'editor', note)).status, state);
        t.assert.deepStrictEqual(outcome(await close()), [409, 'FINDINGS_OPEN']);
      }
      await move(findingId, 'verified', 'verifier', 'Synthetic verification');

      const { id: priorFinding } = await raise(inspection.id, 'Synthetic finding to reopen');
      const resolveFinding = async id => {
        await move(id, 'corrected', 'editor', 'Synthetic correction');
        await move(id, 'verified', 'verifier', 'Synthetic verification');
        await move(id, 'closed', 'verifier');
      };
      await resolveFinding(priorFinding);
      const reopenedFinding = await move(priorFinding, 'reopened', 'editor', 'Synthetic reason');
      t.assert.strictEqual(reopenedFinding.status, 'open');
      t.assert.deepStrictEqual(outcome(await close()), [409, 'FINDINGS_OPEN']);
      await resolveFinding(reopenedFinding.id);
      const closed = await close();
      t.assert.strictEqual(closed.status, 200);
      t.assert.strictEqual(closed.body.status, 'closed');
      t.assert.strictEqual(closed.body.closed_at, new Date(closed.body.updated_at).toISOString());
      const inspectionHistory = (await history(inspection.id)).body.history;
      t.assert.strictEqual(inspectionHistory.length, 3);
      const closure = inspectionHistory.map(event => JSON.parse(event.changes)).find(changes => changes.status?.to === 'closed');
      t.assert.deepStrictEqual(closure, {
        status: { from: 'reviewed', to: 'closed' }, closed_at: { from: null, to: closed.body.closed_at },
      });

      const successor = await status(inspection.id, 'reopened', 'editor', 'Inspect again');
      t.assert.strictEqual(successor.status, 200);
      await raise(inspection.id, 'Synthetic observation on predecessor');
      t.assert.strictEqual((await status(successor.body.id, 'reviewed', 'verifier', 'Reviewed successor')).status, 200);
      const successorClosed = await status(successor.body.id, 'closed', 'verifier', 'Closure confirmed');
      t.assert.strictEqual(successorClosed.status, 200);
      const successorHistory = (await history(successor.body.id)).body.history;
      t.assert.ok(successorHistory.some(event => JSON.parse(event.changes).note === 'Closure confirmed'));
    });

    await t.test('R-04 reopening copies the inspection snapshot and links while keeping attachments on the original', async t => {
      const site = await fixture();
      const [placeId, installedAssetId] = [randomUUID(), randomUUID()];
      const at = '2026-01-01T00:00:00Z';
      await db.run(`INSERT INTO places (id, site_id, kind, name, created_by, created_at, updated_at)
        VALUES (?, ?, 'room', 'Synthetic room', ?, ?, ?)`, placeId, site.site.id, users.owner.id, at, at);
      await db.run(`INSERT INTO assets (id, site_id, tag, name, category, status, installed_on, created_at, updated_at)
        VALUES (?, ?, 'SYN', 'Synthetic installed asset', 'pump', 'installed', '2026-01-01', ?, ?)`,
      installedAssetId, site.site.id, at, at);
      const input = { placeId, installedAssetId, outcome: 'fail', notes: 'Snapshot note', performerRole: 'Synthetic inspector',
        items: site.itemsFor('fail').map(item => ({ ...item, note: 'Item note' })) };
      const original = await site.create(input);
      const { id } = original;
      const links = [];
      for (const item of original.items.slice(0, 2)) {
        const attachmentId = randomUUID();
        await db.run(`INSERT INTO attachments (id, site_id, entity_type, entity_id, filename, mime, size,
          content_sha256, storage_locator, created_at)
          VALUES (?, ?, 'hse_inspection', ?, 'synthetic.png', 'image/png', 1, ?, 'synthetic-locator', ?)`,
        attachmentId, site.site.id, id, '0'.repeat(64), at);
        links.push({ code: item.item_code, attachmentId });
      }
      const evidence = await api(`${path}/${id}/evidence`, { method: 'PATCH', body: { items: links }, role: 'editor' });
      t.assert.strictEqual(evidence.status, 200);
      t.assert.deepStrictEqual([evidence.body.status, evidence.body.revision, evidence.body.submitted_by_id, evidence.body.submitted_at],
        ['submitted', 1, users.owner.id, original.submitted_at]);
      t.assert.deepStrictEqual(outcome(await status(id, 'reopened', 'editor', 'Inspect again')), [409, 'INVALID_TRANSITION']);
      t.assert.strictEqual((await status(id, 'reviewed', 'verifier', 'Reviewed checklist')).status, 200);
      const closed = await status(id, 'closed');
      t.assert.strictEqual(closed.status, 200);
      t.assert.deepStrictEqual(outcome(await status(id, 'reopened', 'verifier', 'Inspect again')), [403, 'FORBIDDEN']);
      t.assert.deepStrictEqual(outcome(await status(id, 'reopened', 'editor')), [400, 'VALIDATION_ERROR']);

      const response = await status(id, 'reopened', 'editor', 'Inspect again');
      t.assert.strictEqual(response.status, 200);
      const successor = response.body;
      t.assert.notStrictEqual(successor.id, id);
      t.assert.deepStrictEqual([successor.status, successor.revision, successor.supersedes_id, successor.superseded_by_id,
        successor.submitted_by_id, successor.submitted_at, successor.reviewed_by_id, successor.reviewed_at, successor.closed_at],
      ['submitted', 2, id, null, users.editor.id, new Date(successor.updated_at).toISOString(), null, null, null]);
      for (const field of ['site_id', 'asset_id', 'performed_on', 'performed_by', 'performer_role', 'mode', 'outcome', 'notes',
        'next_due_on', 'computed_outcome', 'declared_outcome', 'outcome_source', 'template_status', 'template_id',
        'template_code', 'template_version', 'template_content_hash', 'frequency_verified', 'place_id', 'installed_asset_id',
        'place', 'installed_asset']) t.assert.deepStrictEqual(successor[field], closed.body[field], field);
      t.assert.strictEqual(successor.items.length, original.items.length);
      const itemSnapshot = ({ id, inspection_id, ...item }) => item;
      t.assert.deepStrictEqual(successor.items.map(itemSnapshot), evidence.body.items.map(itemSnapshot));
      t.assert.deepStrictEqual(successor.items.filter(item => item.evidence_attachment_id).map(item =>
        ({ code: item.item_code, attachmentId: item.evidence_attachment_id })), links);
      const originalItemIds = new Set(original.items.map(item => item.id));
      t.assert.ok(successor.items.every(item => item.inspection_id === successor.id && !originalItemIds.has(item.id)));

      const old = (await history(id)).body;
      t.assert.deepStrictEqual(old.inspection, { ...closed.body, status: 'reopened', superseded_by_id: successor.id,
        updated_at: successor.updated_at });
      t.assert.strictEqual(old.history.length, 5);
      const audit = old.history.map(row => JSON.parse(row.changes)).find(changes => changes.status?.to === 'reopened');
      t.assert.deepStrictEqual(audit, { status: { from: 'closed', to: 'reopened' },
        superseded_by_id: { from: null, to: successor.id } });
      const next = (await history(successor.id)).body;
      t.assert.deepStrictEqual(next.inspection, successor);
      t.assert.deepStrictEqual(next.history.map(event => [event.action, event.actor, JSON.parse(event.changes).note]),
        [['create', users.editor.id, 'Inspect again']]);
      for (const [inspectionId, expected] of [[id, links.map(link => link.attachmentId).sort()], [successor.id, []]]) {
        const files = await api(`/api/attachments?site_id=${site.site.id}&entity_type=hse_inspection&entity_id=${inspectionId}`,
          { role: 'verifier' });
        t.assert.strictEqual(files.status, 200);
        t.assert.deepStrictEqual(files.body.map(file => file.id).sort(), expected);
      }
      t.assert.deepStrictEqual(await listHseEvents(db, { siteId: site.site.id }, users.owner), []);
      for (const inspectionId of [id, successor.id]) {
        t.assert.deepStrictEqual(outcome(await status(inspectionId, 'reopened', 'editor', 'Repeat')),
          [409, 'INVALID_TRANSITION']);
      }
    });

    await t.test('R-05 ordinary same-status requests are idempotent and concurrent reopens conflict', async t => {
      const site = await fixture();
      const { id } = await site.create();
      const submitted = await history(id);
      t.assert.deepStrictEqual((await status(id, 'submitted', 'editor')).body, submitted.body.inspection);
      t.assert.deepStrictEqual(await history(id), submitted);
      const reviewed = await status(id, 'reviewed', 'verifier', 'Reviewed checklist');
      t.assert.strictEqual(reviewed.status, 200);
      const reviewHistory = await history(id);
      t.assert.deepStrictEqual(await status(id, 'reviewed'), reviewed);
      t.assert.deepStrictEqual(outcome(await status(id, 'reviewed', 'editor')), [403, 'FORBIDDEN']);
      t.assert.deepStrictEqual(outcome(await status(id, 'submitted')), [409, 'INVALID_TRANSITION']);
      t.assert.deepStrictEqual(await history(id), reviewHistory);
      const closed = await status(id, 'closed');
      t.assert.strictEqual(closed.status, 200);
      const closedHistory = await history(id);
      t.assert.deepStrictEqual(await status(id, 'closed'), closed);
      t.assert.deepStrictEqual(await history(id), closedHistory);

      const competing = await Promise.all(['First reopen', 'Second reopen'].map(note => status(id, 'reopened', 'editor', note)));
      const [winner, rejected] = competing.sort((a, b) => a.status - b.status);
      t.assert.strictEqual(winner.status, 200);
      t.assert.deepStrictEqual(outcome(rejected), [409, 'INVALID_TRANSITION']);
      const revisions = await site.list();
      t.assert.deepStrictEqual(revisions.map(row => [row.id, row.status, row.revision]).sort(),
        [[id, 'reopened', 1], [winner.body.id, 'submitted', 2]].sort());
      t.assert.strictEqual((await history(id)).body.history.length, closedHistory.body.history.length + 1);
      t.assert.strictEqual((await history(winner.body.id)).body.history.length, 1);
    });

    await t.test('R-06 and R-07 order per-inspection history and enforce access and request validation', async t => {
      const site = await fixture();
      const { id } = await site.create();
      const unrelated = await site.create();
      const [first, second] = [randomUUID(), randomUUID()].sort();
      for (const auditId of [second, first]) {
        await db.run(`INSERT INTO audit_events (id, site_id, entity_type, entity_id, action, at, actor, changes)
          VALUES (?, ?, 'hse_inspection', ?, 'read', '2026-01-01T00:00:00Z', ?, '{}')`,
        auditId, site.site.id, id, users.editor.id);
      }
      const historyResponse = await history(id, 'editor');
      t.assert.strictEqual(historyResponse.status, 200);
      t.assert.deepStrictEqual(historyResponse.body.inspection, (await api(`${path}/${id}`)).body);
      t.assert.deepStrictEqual(historyResponse.body.history.map(event => event.action), ['read', 'read', 'create']);
      t.assert.deepStrictEqual(historyResponse.body.history.slice(0, 2).map(event => event.id), [first, second]);
      t.assert.ok(historyResponse.body.history.every(event => event.entity_type === 'hse_inspection' && event.entity_id === id));
      t.assert.strictEqual((await history(unrelated.id)).body.history.length, 1);

      const inaccessible = await restricted.create();
      const missingId = randomUUID();
      await saveModuleAccess(db, { siteId: site.site.id, memberId: users.verifier.id, module: 'hse', allowed: false }, users.owner);
      for (const [inspectionId, role, expected] of [
        [id, 'viewer', [403, 'FORBIDDEN']], [inaccessible.id, 'verifier', [404, 'SITE_NOT_FOUND']],
        [id, 'verifier', [403, 'MODULE_FORBIDDEN']], [id, null, [401, 'AUTH_REQUIRED']],
        ['invalid', 'owner', [400, 'VALIDATION_ERROR']], [missingId, 'owner', [404, 'INSPECTION_NOT_FOUND']],
      ]) {
        t.assert.deepStrictEqual(outcome(await history(inspectionId, role)), expected);
        t.assert.deepStrictEqual(outcome(await status(inspectionId, 'reviewed', role, 'Reviewed checklist')), expected);
      }
      for (const [body, expected] of [
        [{}, [400, 'VALIDATION_ERROR']], [{ to: 'unknown' }, [400, 'VALIDATION_ERROR']],
        [{ to: 'reviewed', note: null }, [400, 'VALIDATION_ERROR']],
        [{ to: 'reviewed', note: 'x'.repeat(2001) }, [400, 'VALIDATION_ERROR']],
        [{ to: 'reviewed', extra: true }, [400, 'VALIDATION_ERROR']], [[], [400, 'INVALID_JSON']],
      ]) t.assert.deepStrictEqual(outcome(await api(`${path}/${id}/status`, { method: 'PATCH', body })), expected);
      t.assert.deepStrictEqual(await history(id, 'editor'), historyResponse);
    });
  });

  await t.test('HTTP create, list, detail, validation, role matrix and module gates over a real socket', async t => {
    const server = createServer(db);
    t.after(async () => {
      if (server.listening) await new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
        server.closeAllConnections();
      });
    });
    // Socket admission errors must fail visibly without an in-process substitute.
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const base = `http://127.0.0.1:${server.address().port}`;
    const api = async (path, { method = 'GET', body, role = 'owner', key } = {}) => {
      const response = await fetch(`${base}${path}`, { method,
        headers: { ...(role ? { cookie: cookies[role] } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...(key === undefined ? {} : { 'idempotency-key': key }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: response.status, body: await response.json() };
    };
    const f = await fixture(), other = await fixture(), restricted = await fixture('it_lifting', ['owner']);
    const path = '/api/hse/inspections';
    const created = await api(path, { method: 'POST', body: f.input, role: 'editor' });
    t.assert.strictEqual(created.status, 201);
    const id = created.body.id;
    t.assert.strictEqual(created.body.items.length, f.template.items.length);
    t.assert.strictEqual(created.body.next_due_on, '2028-01-31');
    t.assert.deepStrictEqual([created.body.computed_outcome, created.body.declared_outcome, created.body.outcome_source,
      created.body.template_status, created.body.frequency_verified, created.body.hse_event_id], ['pass', 'pass', 'computed', 'draft', false, null]);
    const assets = await api(`/api/hse/assets?siteId=${f.site.id}`, { role: 'verifier' });
    t.assert.strictEqual(assets.status, 200);
    t.assert.deepStrictEqual([assets.body[0].lastInspectionOn, assets.body[0].lastOutcome, assets.body[0].nextDueOn],
      ['2026-01-31', 'pass', '2028-01-31']);
    t.assert.strictEqual(assets.body[0].frequencyVerified, false);
    t.assert.ok(['ok', 'due_soon', 'overdue'].includes(assets.body[0].status));
    const register = await api(`/api/hse-events?siteId=${f.site.id}&type=inspection`, { role: 'verifier' });
    t.assert.strictEqual(register.status, 200);
    t.assert.deepStrictEqual(register.body, []);
    const summary = await api(`/api/hse-events?siteId=${f.site.id}&summary=1`, { role: 'verifier' });
    t.assert.strictEqual(summary.status, 200);
    t.assert.deepStrictEqual(summary.body.by_type, { near_miss: 0, accident: 0, observation: 0, inspection: 0, external_visit: 0 });
    const listed = await api(`${path}?siteId=${f.site.id}&assetId=${f.asset.id}`, { role: 'verifier' });
    t.assert.strictEqual(listed.status, 200);
    t.assert.deepStrictEqual(listed.body.map(row => row.id), [id]);
    const detail = await api(`${path}/${id}`, { role: 'verifier' });
    t.assert.strictEqual(detail.status, 200);
    t.assert.deepStrictEqual(detail.body.items.map(item => item.position), f.template.items.map((_, index) => index));
    t.assert.deepStrictEqual(detail.body.items.map(item => item.critical), f.template.items.map(item => item.critical));
    for (const row of [created.body, listed.body[0], detail.body]) {
      t.assert.deepStrictEqual([row.template_id, row.template_code, row.template_version, row.template_content_hash,
        row.frequency_verified, row.place, row.installed_asset],
      [f.template.id, f.template.code, 1, f.template.content_hash, false, null, null]);
    }
    t.assert.deepStrictEqual(detail.body.asset, { id: f.asset.id, name: f.asset.name, code: f.asset.code, template_code: f.asset.template_code });
    const privateRow = await restricted.create();
    for (const [url, method, body, role, status, code] of [
      [path, 'POST', f.input, 'viewer', 403, 'FORBIDDEN'],
      [`${path}?siteId=${f.site.id}`, 'GET', undefined, 'viewer', 403, 'FORBIDDEN'],
      [`${path}/${id}`, 'GET', undefined, 'viewer', 403, 'FORBIDDEN'],
      [path, 'POST', f.input, 'verifier', 403, 'FORBIDDEN'],
      // No membership on the restricted site (F-22): the answer is the one for a site that does not exist.
      [path, 'POST', restricted.input, 'verifier', 404, 'SITE_NOT_FOUND'],
      [`${path}?siteId=${restricted.site.id}`, 'GET', undefined, 'verifier', 404, 'SITE_NOT_FOUND'],
      [`${path}/${privateRow.id}`, 'GET', undefined, 'verifier', 404, 'SITE_NOT_FOUND'],
      [path, 'POST', { ...f.input, siteId: undefined }, 'owner', 400, 'VALIDATION_ERROR'],
      [path, 'POST', { ...f.input, items: [] }, 'owner', 400, 'INSPECTION_ITEMS_INCOMPLETE'],
      [path, 'POST', { ...f.input, items: [...f.input.items, f.input.items[0]] },
        'owner', 400, 'INSPECTION_ITEMS_INCOMPLETE'],
      [path, 'POST', { ...f.input, items: [{ code: 'unknown', result: 'ok' }, ...f.input.items.slice(1)] },
        'owner', 400, 'INSPECTION_ITEMS_UNKNOWN'],
      [path, 'POST', { ...f.input, items: [{ code: f.input.items[0].code }, ...f.input.items.slice(1)] },
        'owner', 400, 'INSPECTION_ITEMS_INCOMPLETE'],
      [path, 'POST', { ...f.input, items: f.itemsFor('fail').map(item => ({ ...item, critical: false })),
        computedOutcome: 'pass' }, 'editor', 400, 'OUTCOME_CONTRADICTS_ITEMS'],
      [path, 'POST', { ...f.input, items: [{ code: f.input.items[0].code, result: 'na' }, ...f.input.items.slice(1)] },
        'editor', 400, 'INSPECTION_NA_NOTE_REQUIRED'],
      [path, 'POST', { ...f.input, assetId: other.asset.id }, 'owner', 404, 'ASSET_NOT_FOUND'],
      [path, 'POST', { ...f.input, nextOn: '2027-02-29' }, 'owner', 400, 'VALIDATION_ERROR'],
      [`${path}?siteId=${f.site.id}&assetId=${other.asset.id}`, 'GET', undefined, 'owner', 404, 'ASSET_NOT_FOUND'],
      [`${path}?siteId=${f.site.id}`, 'GET', undefined, null, 401, 'AUTH_REQUIRED'],
      [path, 'POST', f.input, null, 401, 'AUTH_REQUIRED'],
      [`${path}/${id}`, 'GET', undefined, null, 401, 'AUTH_REQUIRED'],
    ]) {
      const response = await api(url, { method, body, role });
      t.assert.strictEqual(response.status, status, `${method} ${url}`);
      t.assert.strictEqual(response.body.code, code);
    }
    t.assert.deepStrictEqual((await f.list()).map(row => row.id), [id]);
    t.assert.deepStrictEqual(await other.list(), []);

    await t.test('HTTP inspection detail rejects unknown and malformed IDs', async t => {
      const unknown = await api(`${path}/${randomUUID()}`, { role: 'verifier' });
      t.assert.strictEqual(unknown.status, 404);
      t.assert.strictEqual(unknown.body.code, 'INSPECTION_NOT_FOUND');
      const malformed = await api(`${path}/not-a-uuid`, { role: 'verifier' });
      t.assert.strictEqual(malformed.status, 400);
      t.assert.strictEqual(malformed.body.code, 'VALIDATION_ERROR');
    });

    await t.test('HTTP inspection list rejects malformed and unknown site IDs', async t => {
      const malformed = await api(`${path}?siteId=not-a-uuid`, { role: 'verifier' });
      t.assert.strictEqual(malformed.status, 400);
      t.assert.strictEqual(malformed.body.code, 'VALIDATION_ERROR');
      const unknown = await api(`${path}?siteId=${randomUUID()}`, { role: 'verifier' });
      t.assert.strictEqual(unknown.status, 404);
      t.assert.strictEqual(unknown.body.code, 'SITE_NOT_FOUND');
    });

    await t.test('HTTP inspection creates for inaccessible and unknown sites leave no rows', async t => {
      const unknownSiteId = randomUUID();
      for (const [siteId, status, code] of [
        [restricted.site.id, 404, 'SITE_NOT_FOUND'],
        [unknownSiteId, 404, 'SITE_NOT_FOUND'],
      ]) {
        const response = await api(path, { method: 'POST', body: { ...restricted.input, siteId }, role: 'editor' });
        t.assert.strictEqual(response.status, status);
        t.assert.strictEqual(response.body.code, code);
        const rows = await db.all('SELECT id FROM hse_inspections WHERE site_id IN (?, ?) ORDER BY id', restricted.site.id, unknownSiteId);
        t.assert.deepStrictEqual(rows.map(row => row.id), [privateRow.id]);
      }
    });

    await t.test('HTTP inspection create rejects malformed JSON and non-object bodies', async t => {
      const malformed = await fetch(`${base}${path}`, {
        method: 'POST',
        headers: { cookie: cookies.owner, 'content-type': 'application/json' },
        body: '{',
      });
      t.assert.strictEqual(malformed.status, 400);
      t.assert.strictEqual((await malformed.json()).code, 'INVALID_JSON');
      const array = await api(path, { method: 'POST', body: [] });
      t.assert.strictEqual(array.status, 400);
      t.assert.strictEqual(array.body.code, 'INVALID_JSON');
    });

    await t.test('HTTP inspection history survives asset deletion and rejects new use', async t => {
      const archived = await fixture();
      const historical = await archived.create();
      await deleteHseAsset(db, archived.asset.id, users.owner);
      const create = await api(path, { method: 'POST', body: archived.input });
      t.assert.strictEqual(create.status, 404);
      t.assert.strictEqual(create.body.code, 'ASSET_NOT_FOUND');
      const filtered = await api(`${path}?siteId=${archived.site.id}&assetId=${archived.asset.id}`, { role: 'verifier' });
      t.assert.strictEqual(filtered.status, 404);
      t.assert.strictEqual(filtered.body.code, 'ASSET_NOT_FOUND');
      const history = await api(`${path}?siteId=${archived.site.id}`, { role: 'verifier' });
      t.assert.strictEqual(history.status, 200);
      t.assert.deepStrictEqual(history.body.map(row => row.id), [historical.id]);
      const detail = await api(`${path}/${historical.id}`, { role: 'verifier' });
      t.assert.strictEqual(detail.status, 200);
      t.assert.strictEqual(detail.body.id, historical.id);
    });

    await t.test('HTTP inspection persists fail for a critical negative item', async t => {
      const response = await api(path, { method: 'POST', role: 'editor',
        body: { ...f.input, outcome: 'fail', items: f.itemsFor('fail') } });
      t.assert.strictEqual(response.status, 201);
      t.assert.strictEqual(response.body.computed_outcome, 'fail');
      const stored = await db.get('SELECT computed_outcome FROM hse_inspections WHERE id = ?', response.body.id);
      t.assert.strictEqual(stored.computed_outcome, 'fail');
    });

    await t.test('HTTP inspection accepts four results and rejects a contradictory declaration', async t => {
      const site = await fixture();
      for (const [result, critical, outcome] of [
        ['ok', false, 'pass'], ['na', false, 'pass'], ['not_ok', false, 'pass_with_notes'],
        ['not_verified', false, 'pass_with_notes'], ['not_verified', true, 'fail'],
      ]) {
        const { code } = site.template.items.find(item => item.critical === critical);
        const items = site.input.items.map(item => item.code === code
          ? { code, result, note: result === 'na' ? 'Synthetic reason' : undefined } : item);
        const body = { ...site.input, items, outcome };
        if (critical) {
          const contradiction = await api(path, { method: 'POST', body: { ...body, outcome: 'pass' } });
          t.assert.deepStrictEqual([contradiction.status, contradiction.body.code], [400, 'OUTCOME_CONTRADICTS_ITEMS']);
        }
        const response = await api(path, { method: 'POST', body });
        t.assert.strictEqual(response.status, 201);
        t.assert.strictEqual(response.body.computed_outcome, outcome);
        t.assert.strictEqual(response.body.items.find(item => item.item_code === code).result, result);
      }
      t.assert.strictEqual((await site.list()).length, 5);
    });

    await t.test('HTTP inspection pins an exact template version and rejects unavailable pins', async t => {
      const site = await fixture();
      const input = { siteId: site.site.id, code: 'synthetic_pin', kind: 'tool', category: 'lifting',
        title: 'Synthetic pinning checklist', reference: 'Synthetic reference', source: 'Synthetic source',
        items: [{ code: 'check', label: 'Original check', critical: true }] };
      const first = await createTemplate(db, { ...input, intervalMonths: 6 }, users.owner);
      const draft = await createTemplate(db, { ...input, intervalMonths: 12, frequencyVerified: true, referenceStatus: 'VERIFICATO',
        items: [{ code: 'check', label: 'Revised check', critical: false }] }, users.owner);
      const second = await approveTemplate(db, draft.id, site.site.id, users.owner);
      await updateHseAsset(db, site.asset.id, { templateCode: first.code }, users.owner);
      const submit = (pin, key) => api(path, { method: 'POST', role: 'editor', key,
        body: { ...site.input, items: [{ code: 'check', result: 'ok' }], ...pin } });
      const retryKey = randomUUID();
      let original;
      for (const [pin, template, due, key] of [
        [{ templateId: first.id }, first, '2026-07-31', retryKey],
        [{ templateVersion: 1 }, first, '2026-07-31'],
        [{ templateId: second.id, templateVersion: 2 }, second, '2027-01-31'],
        [{}, second, '2027-01-31'],
      ]) {
        const response = await submit(pin, key);
        t.assert.strictEqual(response.status, 201);
        if (key === retryKey) original = response;
        const stored = await db.get('SELECT * FROM hse_inspections WHERE id = ?', response.body.id);
        t.assert.deepStrictEqual([stored.template_id, stored.template_code, stored.template_version,
          stored.template_content_hash, stored.template_status, Boolean(stored.frequency_verified)],
        [template.id, template.code, template.version, template.content_hash, template.status, template.frequency_verified]);
        t.assert.strictEqual(response.body.next_due_on, due);
        t.assert.strictEqual(response.body.items[0].label, template.items[0].label);
      }
      await retireTemplate(db, first.id, site.site.id, users.owner);
      t.assert.deepStrictEqual(await submit({ templateId: first.id }, retryKey), original);
      for (const [pin, status, code] of [
        [{ templateId: first.id }, 409, 'TEMPLATE_VERSION_UNAVAILABLE'],
        [{ templateVersion: 1 }, 409, 'TEMPLATE_VERSION_UNAVAILABLE'],
        [{ templateVersion: 99 }, 409, 'TEMPLATE_VERSION_UNAVAILABLE'],
        [{ templateId: randomUUID() }, 409, 'TEMPLATE_VERSION_UNAVAILABLE'],
        [{ templateId: second.id, templateVersion: 1 }, 409, 'TEMPLATE_VERSION_UNAVAILABLE'],
        [{ templateId: 'tpl_uk_ppe_v1' }, 409, 'TEMPLATE_VERSION_UNAVAILABLE'],
        [{ templateId: 'tpl_it_ppe_v1' }, 400, 'TEMPLATE_CODE_MISMATCH'],
      ]) {
        const response = await submit(pin);
        t.assert.deepStrictEqual([response.status, response.body.code], [status, code]);
      }
      t.assert.strictEqual((await site.list()).length, 4);
    });

    await t.test('HTTP inspection creation replays its original response only within the authorized user scope', async t => {
      const site = await fixture(), key = randomUUID();
      const body = { ...site.input, templateVersion: 1 };
      const submit = (input, options = {}) => api(path, { method: 'POST', role: 'editor', body: input, key, ...options });
      const [first, retry] = await Promise.all([submit(body), submit({ ...body,
        performedBy: ` ${body.performedBy} `, items: [...body.items].reverse() })]);
      t.assert.strictEqual(first.status, 201);
      t.assert.deepStrictEqual(retry, first);
      t.assert.deepStrictEqual((await site.list()).map(row => row.id), [first.body.id]);
      const audit = await listAuditEvents(db, { siteId: site.site.id, entityType: 'hse_inspection' }, users.owner);
      t.assert.deepStrictEqual(audit.map(row => [row.entity_id, row.action]), [[first.body.id, 'create']]);
      for (const response of [
        await submit({ ...body, notes: 'Changed submission' }),
        await submit({ ...body, items: [{ ...body.items[0], result: 'na', note: 'Synthetic reason' }, ...body.items.slice(1)] }),
        await submit({ ...body, templateVersion: 2 }),
        await submit(body, { role: 'owner' }),
      ]) t.assert.deepStrictEqual([response.status, response.body.code], [409, 'IDEMPOTENCY_KEY_REUSED']);

      const withoutKey = await submit(body, { key: undefined });
      t.assert.strictEqual(withoutKey.status, 201);
      t.assert.notStrictEqual(withoutKey.body.id, first.body.id);
      await db.run('DELETE FROM site_members WHERE site_id = ? AND user_id = ?', site.site.id, users.editor.id);
      // The membership is gone (F-22): the answer is the one for a site that does not exist.
      const inaccessible = await submit(body);
      t.assert.deepStrictEqual([inaccessible.status, inaccessible.body.code], [404, 'SITE_NOT_FOUND']);
      await db.run("INSERT INTO site_members VALUES (?, ?, 'editor')", site.site.id, users.editor.id);
      await deleteHseAsset(db, site.asset.id, users.owner);
      const missing = await submit(body);
      t.assert.deepStrictEqual([missing.status, missing.body.code], [404, 'ASSET_NOT_FOUND']);
      t.assert.strictEqual((await site.list()).length, 2);
    });

    await t.test('HTTP inspection evidence validates scope, reports missing evidence and audits changed links once', async t => {
      const site = await fixture();
      const templateInput = { siteId: site.site.id, code: 'synthetic_evidence', kind: 'tool', category: 'lifting',
        title: 'Synthetic evidence checklist', reference: 'Synthetic reference', source: 'Synthetic source', intervalMonths: 12,
        items: [
          { code: 'structure', label: 'Structure check', critical: true, evidenceRequiredOn: 'not_ok, not_verified' },
          { code: 'label', label: 'Label check', critical: false, evidenceRequiredOn: 'not_ok' },
          { code: 'cover', label: 'Cover check', critical: false, evidenceRequiredOn: 'not_ok' },
        ] };
      const template = await createTemplate(db, templateInput, users.owner);
      await updateHseAsset(db, site.asset.id, { templateCode: template.code }, users.owner);
      const body = { ...site.input, templateId: template.id, outcome: 'fail',
        items: [{ code: 'structure', result: 'not_verified' }, { code: 'label', result: 'not_ok' }, { code: 'cover', result: 'ok' }] };
      const created = await api(path, { method: 'POST', body });
      t.assert.strictEqual(created.status, 201);
      const inspectionId = created.body.id;
      const foreign = await other.create();
      const attach = async (siteId, entityType, entityId) => {
        const attachmentId = randomUUID();
        await db.run(`INSERT INTO attachments
          (id, site_id, entity_type, entity_id, filename, mime, size, content_sha256, storage_locator, created_at)
          VALUES (?, ?, ?, ?, 'synthetic.png', 'image/png', 1, ?, 'synthetic-storage-locator', ?)`,
        attachmentId, siteId, entityType, entityId, '0'.repeat(64), '2026-01-31T12:00:00Z');
        return attachmentId;
      };
      const attachmentId = await attach(site.site.id, 'hse_inspection', inspectionId);
      const wrongSite = await attach(other.site.id, 'hse_inspection', foreign.id);
      const wrongType = await attach(site.site.id, 'site', site.site.id);
      const wrongInspection = await attach(site.site.id, 'hse_inspection', (await site.create(body)).id);
      const detail = `${path}/${inspectionId}`, evidence = `${detail}/evidence`;
      const link = { code: 'structure', attachmentId };
      const patch = (items, role = 'editor', url = evidence) => api(url, { method: 'PATCH', body: { items }, role });
      const evidenceFields = row => row.items.map(item =>
        [item.item_code, item.evidence_attachment_id, item.evidence_required, item.evidence_missing]);
      const missing = [['structure', null, true, true], ['label', null, true, true], ['cover', null, false, false]];
      const updates = async () => (await listAuditEvents(db, { siteId: site.site.id,
        entityType: 'hse_inspection', entityId: inspectionId }, users.owner)).filter(event => event.action === 'update');
      t.assert.deepStrictEqual(evidenceFields(created.body), missing);
      await createTemplate(db, { ...templateInput, items: templateInput.items.map(item => ({ ...item, evidenceRequiredOn: null })) }, users.owner);
      for (const response of [
        await api(detail, { role: 'verifier' }),
        await api(`${path}?siteId=${site.site.id}`, { role: 'verifier' }),
      ]) {
        t.assert.strictEqual(response.status, 200);
        const row = Array.isArray(response.body) ? response.body.find(row => row.id === inspectionId) : response.body;
        t.assert.deepStrictEqual(evidenceFields(row), missing);
      }
      for (const [items, role, status, code] of [
        [[link], null, 401, 'AUTH_REQUIRED'],
        [[link], 'viewer', 403, 'FORBIDDEN'],
        [[link], 'verifier', 403, 'FORBIDDEN'],
        [[], 'editor', 400, 'VALIDATION_ERROR'],
        [[link, link], 'editor', 400, 'VALIDATION_ERROR'],
        [[link, { code: 'unknown', attachmentId }], 'editor', 400, 'INSPECTION_ITEMS_UNKNOWN'],
        [[{ ...link, attachmentId: wrongSite }], 'editor', 403, 'ATTACHMENT_SITE_MISMATCH'],
        [[{ ...link, attachmentId: wrongType }], 'editor', 422, 'ATTACHMENT_ENTITY_MISMATCH'],
        [[{ ...link, attachmentId: wrongInspection }], 'editor', 422, 'ATTACHMENT_ENTITY_MISMATCH'],
        [[{ ...link, attachmentId: randomUUID() }], 'editor', 404, 'ATTACHMENT_NOT_FOUND'],
      ]) {
        const response = await patch(items, role);
        t.assert.deepStrictEqual([response.status, response.body.code], [status, code]);
      }
      // No membership on the site of that inspection (F-22): the answer is the one for a site that does not exist.
      const foreignScope = await patch([link], 'editor', `${path}/${privateRow.id}/evidence`);
      t.assert.deepStrictEqual([foreignScope.status, foreignScope.body.code], [404, 'SITE_NOT_FOUND']);
      const unknown = await patch([link], 'editor', `${path}/${randomUUID()}/evidence`);
      t.assert.deepStrictEqual([unknown.status, unknown.body.code], [404, 'INSPECTION_NOT_FOUND']);
      t.assert.deepStrictEqual(evidenceFields((await api(detail)).body), missing);
      t.assert.deepStrictEqual(await updates(), []);

      const labelAttachment = await attach(site.site.id, 'hse_inspection', inspectionId);
      const links = [link, { code: 'label', attachmentId: labelAttachment }];
      const updated = await patch(links);
      t.assert.strictEqual(updated.status, 200);
      t.assert.deepStrictEqual(await patch(links), updated);
      const persisted = await api(detail);
      t.assert.deepStrictEqual(persisted, updated);
      const listed = await api(`${path}?siteId=${site.site.id}`);
      t.assert.strictEqual(listed.status, 200);
      t.assert.deepStrictEqual(listed.body.find(row => row.id === inspectionId).items, updated.body.items);
      t.assert.deepStrictEqual(evidenceFields(updated.body), [
        ['structure', attachmentId, true, false], ['label', labelAttachment, true, false], missing[2],
      ]);
      t.assert.strictEqual(updated.body.outcome, 'fail');
      t.assert.deepStrictEqual(updated.body.items.map(({ result, label, critical }) => [result, label, critical]),
        created.body.items.map(({ result, label, critical }) => [result, label, critical]));
      t.assert.ok(!JSON.stringify(updated.body).includes('synthetic-storage-locator'));
      const audit = await updates();
      t.assert.strictEqual(audit.length, 1);
      t.assert.strictEqual(audit[0].actor, users.editor.id);
      t.assert.deepStrictEqual(JSON.parse(audit[0].changes), { item_evidence: {
        from: links.map(({ code }) => ({ code, evidence_attachment_id: null })),
        to: links.map(({ code, attachmentId }) => ({ code, evidence_attachment_id: attachmentId })),
      } });
      const deletion = await api(`/api/attachments/${attachmentId}`, { method: 'DELETE' });
      t.assert.deepStrictEqual([deletion.status, deletion.body.code], [409, 'ATTACHMENT_EVIDENCE_IN_USE']);
      await saveModuleAccess(db, { siteId: site.site.id, memberId: users.editor.id, module: 'hse', allowed: false }, users.owner);
      const denied = await patch(links);
      t.assert.deepStrictEqual([denied.status, denied.body.code], [403, 'MODULE_FORBIDDEN']);
    });

    await t.test('S5 evidence links are atomic and idempotent under failure and concurrency', async t => {
      const site = await fixture();
      const templateInput = { siteId: site.site.id, code: 'synthetic_evidence_atomicity', kind: 'tool', category: 'lifting',
        title: 'Synthetic evidence atomicity checklist', reference: 'Synthetic reference', source: 'Synthetic source', intervalMonths: 12,
        items: [
          { code: 'structure', label: 'Structure check', critical: true, evidenceRequiredOn: 'not_ok, not_verified' },
          { code: 'label', label: 'Label check', critical: false, evidenceRequiredOn: 'not_ok' },
          { code: 'cover', label: 'Cover check', critical: false, evidenceRequiredOn: 'not_ok' },
        ] };
      const template = await createTemplate(db, templateInput, users.owner);
      await updateHseAsset(db, site.asset.id, { templateCode: template.code }, users.owner);
      const body = { ...site.input, templateId: template.id, outcome: 'fail',
        items: [{ code: 'structure', result: 'not_verified' }, { code: 'label', result: 'not_ok' }, { code: 'cover', result: 'ok' }] };
      const created = await api(path, { method: 'POST', body });
      t.assert.strictEqual(created.status, 201);
      const inspectionId = created.body.id;
      const attach = async (siteId, entityType, entityId) => {
        const attachmentId = randomUUID();
        await db.run(`INSERT INTO attachments
          (id, site_id, entity_type, entity_id, filename, mime, size, content_sha256, storage_locator, created_at)
          VALUES (?, ?, ?, ?, 'synthetic.png', 'image/png', 1, ?, 'synthetic-storage-locator', ?)`,
        attachmentId, siteId, entityType, entityId, '0'.repeat(64), '2026-01-31T12:00:00Z');
        return attachmentId;
      };
      const attachmentA = await attach(site.site.id, 'hse_inspection', inspectionId);
      const attachmentB = await attach(site.site.id, 'hse_inspection', inspectionId);
      const foreign = await fixture();
      const foreignInspection = await foreign.create();
      const wrongSite = await attach(foreign.site.id, 'hse_inspection', foreignInspection.id);
      const detail = `${path}/${inspectionId}`, evidence = `${detail}/evidence`;
      const link = { code: 'structure', attachmentId: attachmentA };
      const patch = items => api(evidence, { method: 'PATCH', body: { items }, role: 'editor' });
      const evidenceFields = row => row.items.map(item => [item.item_code, item.evidence_attachment_id]);
      const empty = [['structure', null], ['label', null], ['cover', null]];
      const updates = async () => (await listAuditEvents(db, { siteId: site.site.id,
        entityType: 'hse_inspection', entityId: inspectionId }, users.owner)).filter(event => event.action === 'update');
      const storedEvidence = async () => (await db.all(`SELECT item_code, evidence_attachment_id FROM hse_inspection_items
        WHERE inspection_id = ? ORDER BY position`, inspectionId)).map(row => [row.item_code, row.evidence_attachment_id]);
      t.assert.deepStrictEqual(evidenceFields(created.body), empty);

      for (const [caseId, items, status, code] of [
        ['S5-1', [link, { code: 'bogus', attachmentId: attachmentB }], 400, 'INSPECTION_ITEMS_UNKNOWN'],
        ['S5-2', [link, { code: 'label', attachmentId: randomUUID() }], 404, 'ATTACHMENT_NOT_FOUND'],
        ['S5-3', [link, { code: 'label', attachmentId: wrongSite }], 403, 'ATTACHMENT_SITE_MISMATCH'],
      ]) {
        const response = await patch(items);
        t.assert.deepStrictEqual([response.status, response.body.code], [status, code], caseId);
        t.assert.deepStrictEqual(await storedEvidence(), empty, caseId);
        t.assert.deepStrictEqual(await updates(), [], caseId);
      }

      // S5-4: both requests commit the same effect and only one writes audit.
      const [r1, r2] = await Promise.all([patch([link]), patch([link])]);
      t.assert.strictEqual(r1.status, 200);
      t.assert.strictEqual(r2.status, 200);
      t.assert.deepStrictEqual(r1.body, r2.body);
      const linked = [['structure', attachmentA], ['label', null], ['cover', null]];
      t.assert.deepStrictEqual(await storedEvidence(), linked);
      t.assert.strictEqual((await storedEvidence()).filter(([, attachmentId]) => attachmentId === attachmentA).length, 1);
      const audit = await updates();
      t.assert.strictEqual(audit.length, 1);
      t.assert.deepStrictEqual(JSON.parse(audit[0].changes), { item_evidence: {
        from: [{ code: 'structure', evidence_attachment_id: null }],
        to: [{ code: 'structure', evidence_attachment_id: attachmentA }],
      } });

      // S5-5: a retry is harmless, and losing module access cannot mutate links or audit.
      const retry = await patch([link]);
      t.assert.strictEqual(retry.status, 200);
      t.assert.deepStrictEqual(retry.body, r1.body);
      t.assert.strictEqual((await updates()).length, 1);
      await saveModuleAccess(db, { siteId: site.site.id, memberId: users.editor.id, module: 'hse', allowed: false }, users.owner);
      const denied = await patch([{ code: 'label', attachmentId: attachmentB }]);
      t.assert.deepStrictEqual([denied.status, denied.body.code], [403, 'MODULE_FORBIDDEN']);
      t.assert.deepStrictEqual(await storedEvidence(), linked);
      t.assert.strictEqual((await updates()).length, 1);
    });

    await t.test('HTTP demo inspections require an accessible sandbox membership', async t => {
      const sandbox = await createSite(db, { code: randomUUID(), name: 'Synthetic sandbox', jurisdiction: f.site.jurisdiction },
        { demoSandbox: true });
      await db.run("INSERT INTO site_members VALUES (?, ?, 'owner')", sandbox.id, users.owner.id);
      const asset = await createHseAsset(db, { siteId: sandbox.id, name: 'Synthetic sandbox asset', templateCode: f.template.code }, users.owner);
      const demo = users.viewer;
      await db.run('UPDATE users SET demo_sandbox = TRUE WHERE id = ?', demo.id);
      await db.run("INSERT INTO site_members VALUES (?, ?, 'demo_user')", sandbox.id, demo.id);
      await db.run("UPDATE site_members SET role = 'demo_user' WHERE site_id = ? AND user_id = ?", f.site.id, demo.id);
      const sandboxInput = { ...f.input, siteId: sandbox.id, assetId: asset.id };
      const role = 'viewer'; // The existing viewer session now resolves to the demo membership.
      const create = await api(path, { method: 'POST', body: sandboxInput, role });
      t.assert.strictEqual(create.status, 201);
      t.assert.strictEqual(create.body.site_id, sandbox.id);
      const list = await api(`${path}?siteId=${sandbox.id}`, { role });
      t.assert.strictEqual(list.status, 200);
      t.assert.deepStrictEqual(list.body.map(row => row.id), [create.body.id]);
      const detail = await api(`${path}/${create.body.id}`, { role });
      t.assert.strictEqual(detail.status, 200);
      t.assert.strictEqual(detail.body.id, create.body.id);

      await db.run('DELETE FROM site_members WHERE site_id = ? AND user_id = ?', sandbox.id, demo.id);
      for (const [input, inspectionId] of [[f.input, id], [sandboxInput, create.body.id]]) {
        const before = await db.all('SELECT id FROM hse_inspections WHERE site_id = ? ORDER BY id', input.siteId);
        for (const [url, method, body] of [
          [path, 'POST', input],
          [`${path}?siteId=${input.siteId}`, 'GET'],
          [`${path}/${inspectionId}`, 'GET'],
        ]) {
          // No visible membership on either site (F-22): the answer is the one for a site that does not exist.
          const response = await api(url, { method, body, role });
          t.assert.strictEqual(response.status, 404, `${method} ${url}`);
          t.assert.strictEqual(response.body.code, 'SITE_NOT_FOUND');
        }
        t.assert.deepStrictEqual(await db.all('SELECT id FROM hse_inspections WHERE site_id = ? ORDER BY id', input.siteId), before);
      }
    });

    await saveModuleAccess(db, { siteId: f.site.id, memberId: users.editor.id, module: 'hse', allowed: false }, users.owner);
    for (const [url, method, body] of [[path, 'POST', f.input], [`${path}?siteId=${f.site.id}`, 'GET'], [`${path}/${id}`, 'GET']]) {
      const response = await api(url, { method, body, role: 'editor' });
      t.assert.strictEqual(response.status, 403);
      t.assert.strictEqual(response.body.code, 'MODULE_FORBIDDEN');
    }

    await saveModuleAccess(db, { siteId: f.site.id, memberId: users.verifier.id, module: 'hse', allowed: false }, users.owner);
    for (const url of [`${path}?siteId=${f.site.id}`, `${path}/${id}`]) {
      const response = await api(url, { role: 'verifier' });
      t.assert.strictEqual(response.status, 403, `GET ${url}`);
      t.assert.strictEqual(response.body.code, 'MODULE_FORBIDDEN');
    }
  });
});
