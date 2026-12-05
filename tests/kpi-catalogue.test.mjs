import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { openSqliteTestDb, openTestDb, isPg } from './helpers/db.mjs';
import { authFixture } from './helpers/auth.mjs';
import { createSite } from '../server/repository.mjs';
import { createServer } from '../server/http.mjs';
import { requestListener } from './helpers/auth.mjs';
import { createKpiDefinition, listKpiDefinitions, computeKpi } from '../server/kpi-catalogue.mjs';
import { saveModuleAccess } from '../server/module-access.mjs';

const pgSkip = isPg ? false : 'PostgreSQL not available locally';

for (const driver of ['sqlite', 'pg']) test(`KPI catalogue ${driver}`, { skip: driver === 'pg' ? pgSkip : false }, async t => {
  const database = await (driver === 'sqlite' ? openSqliteTestDb() : openTestDb());
  const db = database.db;
  t.after(database.close);
  const auth = await authFixture(db);

  const site = await createSite(db, { code: randomUUID(), name: 'Synthetic KPI site' });
  for (const role of ['owner', 'editor', 'viewer']) {
    await db.run('INSERT INTO site_members VALUES (?, ?, ?)', site.id, auth.users[role].id, role);
  }

  let row = 0;
  const item = async ({ hours, progress, planned = null }) => {
    const id = randomUUID();
    await db.run(`INSERT INTO site_progress_items
      (id, site_id, source_row, description, planned_hours, progress_pct, planned_progress_pct, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    id, site.id, ++row, `Row ${row}`, hours, progress, planned, '2026-01-01T00:00:00.000Z');
    return id;
  };

  const define = (fields) => createKpiDefinition(db, {
    site_id: site.id, name: 'Synthetic KPI', grain: 'site', denominator: 'none', ...fields,
  }, auth.users.owner);

  await t.test('a definition refuses an unknown building block or a self-division', async () => {
    await assert.rejects(() => define({ code: 'X1', numerator: 'made_up' }), error => error.code === 'VALIDATION_ERROR');
    await assert.rejects(() => define({ code: 'X2', numerator: 'bac_hours', denominator: 'bac_hours' }), error => error.code === 'VALIDATION_ERROR');
    await assert.rejects(() => define({ code: 'X3', numerator: 'ev_hours', grain: 'planet' }), error => error.code === 'VALIDATION_ERROR');
  });

  await t.test('a duplicated code is refused, case-insensitively', async () => {
    await define({ code: 'kpi-one', numerator: 'ev_hours' });
    await assert.rejects(() => define({ code: 'kpi-one', numerator: 'ev_hours' }),
      error => error.code === 'KPI_EXISTS');
    const listed = await listKpiDefinitions(db, { siteId: site.id }, auth.users.viewer);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].code, 'KPI-ONE');
  });

  await t.test('hours-based KPIs compute on the perimeter and report coverage', async () => {
    const a = await item({ hours: 100, progress: 50, planned: 40 });
    const b = await item({ hours: 300, progress: 100, planned: 100 });
    await define({ code: 'EVPC', numerator: 'ev_hours', denominator: 'bac_hours' });
    const result = await computeKpi(db, { siteId: site.id, code: 'evpc', itemIds: [a, b] }, auth.users.viewer);
    // EV = 100*50% + 300*100% = 50 + 300 = 350 h; BAC = 400 h → 87.5%
    assert.equal(result.blocks.ev_hours, 350);
    assert.equal(result.blocks.bac_hours, 400);
    assert.equal(result.value, 87.5);
    assert.equal(result.reason, null);
    assert.equal(result.coverage, 1);
    assert.equal(result.perimeter.items, 2);
  });

  await t.test('an item without hours is excluded from hours KPIs and lowers coverage', async () => {
    const c = await item({ hours: null, progress: 100 });
    const a = await item({ hours: 100, progress: 50 });
    const result = await computeKpi(db, { siteId: site.id, code: 'EVPC', itemIds: [a, c] }, auth.users.viewer);
    assert.equal(result.blocks.bac_hours, 100);
    assert.equal(result.perimeter.without_hours, 1);
    assert.equal(result.coverage, 0.5);
  });

  await t.test('a zero denominator returns null with a reason, never Infinity', async () => {
    const zero = await item({ hours: 0, progress: 100 });
    const result = await computeKpi(db, { siteId: site.id, code: 'EVPC', itemIds: [zero] }, auth.users.viewer);
    assert.equal(result.value, null);
    assert.ok(result.reasons.includes('DENOMINATOR_ZERO'), JSON.stringify(result.reasons));
    assert.equal(result.coverage, 0);
  });

  await t.test('a numerator without data returns null and names the block', async () => {
    const noProgress = await item({ hours: 10, progress: null });
    await define({ code: 'WEIGHTED', numerator: 'progress_weighted' });
    const result = await computeKpi(db, { siteId: site.id, code: 'WEIGHTED', itemIds: [noProgress] }, auth.users.viewer);
    assert.equal(result.value, null);
    assert.ok(String(result.reason).startsWith('NUMERATOR_UNAVAILABLE'), result.reason);
  });

  await t.test('the perimeter is explicit and never double-counted', async () => {
    await assert.rejects(() => computeKpi(db, { siteId: site.id, code: 'EVPC' }, auth.users.viewer),
      error => error.code === 'VALIDATION_ERROR');
    const one = await item({ hours: 10, progress: 10 });
    await assert.rejects(() => computeKpi(db, { siteId: site.id, code: 'EVPC', itemIds: [one, one] }, auth.users.viewer),
      error => error.code === 'DUPLICATE_PERIMETER');
  });

  await t.test('the same perimeter twice gives the same number', async () => {
    const a = await item({ hours: 55, progress: 33, planned: 20 });
    const first = await computeKpi(db, { siteId: site.id, code: 'EVPC', itemIds: [a] }, auth.users.viewer);
    const second = await computeKpi(db, { siteId: site.id, code: 'EVPC', itemIds: [a] }, auth.users.viewer);
    assert.deepEqual(first, second);
  });

  await t.test('an unknown or inactive KPI is refused', async () => {
    await assert.rejects(() => computeKpi(db, { siteId: site.id, code: 'NOPE', itemIds: [randomUUID()] }, auth.users.viewer),
      error => error.code === 'KPI_NOT_FOUND');
  });

  await t.test('a mixed perimeter with no usable observation keeps the aggregate null', async () => {
    // hours but no progress, and progress but no hours: nothing usable, so EV must
    // stay null instead of collapsing to 0 through the non-usable rows.
    const withHoursNoProgress = await item({ hours: 100, progress: null });
    const noHoursWithProgress = await item({ hours: null, progress: 50 });
    const result = await computeKpi(db, {
      siteId: site.id, code: 'EVPC', itemIds: [withHoursNoProgress, noHoursWithProgress],
    }, auth.users.viewer);
    assert.equal(result.blocks.ev_hours, null, 'EV must be null when nothing is usable');
    assert.equal(result.value, null);
    assert.equal(result.reason, 'NUMERATOR_UNAVAILABLE:ev_hours');
    assert.equal(result.coverage, 0);
  });

  await t.test('planned progress missing keeps PV null without poisoning EV', async () => {
    const somePlanned = await item({ hours: 100, progress: 50, planned: null });
    const planned = await item({ hours: 100, progress: 50, planned: 80 });
    await define({ code: 'PVR', numerator: 'pv_hours', denominator: 'bac_hours' });
    const result = await computeKpi(db, { siteId: site.id, code: 'PVR', itemIds: [somePlanned, planned] }, auth.users.viewer);
    assert.equal(result.blocks.pv_hours, 80);
    assert.equal(result.blocks.ev_hours, 100);
    assert.equal(result.value, 40);
  });

  await t.test('a perimeter naming an item of another site is refused, not narrowed', async () => {
    const other = await createSite(db, { code: randomUUID(), name: 'Other site' });
    await db.run('INSERT INTO site_members VALUES (?, ?, ?)', other.id, auth.users.owner.id, 'owner');
    const foreign = randomUUID();
    await db.run(`INSERT INTO site_progress_items (id, site_id, source_row, description, planned_hours, progress_pct, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`, foreign, other.id, 1, 'Foreign', 10, 10, '2026-01-01T00:00:00.000Z');
    const own = await item({ hours: 10, progress: 10 });
    await assert.rejects(
      () => computeKpi(db, { siteId: site.id, code: 'EVPC', itemIds: [own, foreign] }, auth.users.viewer),
      error => error.code === 'PERIMETER_INVALID');
    await assert.rejects(
      () => computeKpi(db, { siteId: site.id, code: 'EVPC', itemIds: [randomUUID()] }, auth.users.viewer),
      error => error.code === 'PERIMETER_INVALID');
  });

  await t.test('the HTTP API exposes definitions and the computation', async () => {
    const api = requestListener(createServer(db));
    const call = (method, path, { body, as = 'owner' } = {}) => api(path, { method, body, cookie: auth.cookies[as] });

    const created = await call('POST', `/api/sites/${site.id}/kpis`, {
      body: { code: 'HTTP1', name: 'Over HTTP', grain: 'site', numerator: 'ev_hours', denominator: 'bac_hours' },
    });
    assert.equal(created.status, 201);

    const listed = await call('GET', `/api/sites/${site.id}/kpis`);
    assert.equal(listed.status, 200);
    assert.ok(listed.body.some(row => row.code === 'HTTP1'));

    const one = await call('GET', `/api/sites/${site.id}/kpis/http1`);
    assert.equal(one.status, 200);
    assert.equal(one.body.code, 'HTTP1');

    const a = await item({ hours: 100, progress: 50 });
    const computed = await call('POST', `/api/sites/${site.id}/kpis/HTTP1/compute`, { body: { itemIds: [a] } });
    assert.equal(computed.status, 200);
    assert.equal(computed.body.value, 50);

    const denied = await call('POST', `/api/sites/${site.id}/kpis`, {
      as: 'viewer', body: { code: 'HTTP2', name: 'Nope', grain: 'site', numerator: 'ev_hours', denominator: 'none' },
    });
    assert.equal(denied.status, 403, 'a viewer cannot create a definition');
  });

  await t.test('a perimeter of items that all lack planned hours is unknown, not zero', async () => {
    const missing = await item({ hours: null, progress: 50 });
    const bacKpi = await define({ code: 'BAC1', numerator: 'bac_hours' });
    assert.equal(bacKpi.code, 'BAC1');
    const result = await computeKpi(db, { siteId: site.id, code: 'BAC1', itemIds: [missing] }, auth.users.viewer);
    assert.equal(result.blocks.bac_hours, null, 'no planned hours anywhere means unknown BAC');
    assert.equal(result.value, null);
    assert.equal(result.reason, 'NUMERATOR_UNAVAILABLE:bac_hours');
  });

  await t.test('an explicit zero hour item keeps BAC a real zero', async () => {
    const zero = await item({ hours: 0, progress: 50 });
    const result = await computeKpi(db, { siteId: site.id, code: 'EVPC', itemIds: [zero] }, auth.users.viewer);
    assert.equal(result.blocks.bac_hours, 0);
    assert.ok(result.reasons.includes('DENOMINATOR_ZERO'), JSON.stringify(result.reasons));
  });

  await t.test('a missing BAC denominator is unavailable, not zero', async () => {
    const missing = await item({ hours: null, progress: 50 });
    const result = await computeKpi(db, { siteId: site.id, code: 'EVPC', itemIds: [missing] }, auth.users.viewer);
    assert.ok(result.reasons.includes('DENOMINATOR_UNAVAILABLE:bac_hours'), JSON.stringify(result.reasons));
    assert.ok(!result.reasons.includes('DENOMINATOR_ZERO'));
  });

  await t.test('module rights apply: no progress module means no KPI', async () => {
    const scoped = await createSite(db, { code: randomUUID(), name: 'Scoped site' });
    for (const role of ['owner', 'verifier']) {
      await db.run('INSERT INTO site_members VALUES (?, ?, ?)', scoped.id, auth.users[role].id, role);
    }
    await createKpiDefinition(db, {
      site_id: scoped.id, code: 'MOD1', name: 'Progress KPI', grain: 'site',
      numerator: 'ev_hours', denominator: 'bac_hours',
    }, auth.users.owner);
    const foreignItem = randomUUID();
    await db.run(`INSERT INTO site_progress_items (id, site_id, source_row, description, planned_hours, progress_pct, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`, foreignItem, scoped.id, 1, 'Scoped', 10, 50, '2026-01-01T00:00:00.000Z');
    await saveModuleAccess(db, { siteId: scoped.id, memberId: auth.users.verifier.id, module: 'progress', allowed: false }, auth.users.owner);
    await assert.rejects(
      () => computeKpi(db, { siteId: scoped.id, code: 'MOD1', itemIds: [foreignItem] }, auth.users.verifier),
      error => error.code === 'MODULE_FORBIDDEN');
  });

  await t.test('module rights apply: booked hours need bookings and workforce names', async () => {
    const scoped = await createSite(db, { code: randomUUID(), name: 'Booked site' });
    for (const role of ['owner', 'verifier']) {
      await db.run('INSERT INTO site_members VALUES (?, ?, ?)', scoped.id, auth.users[role].id, role);
    }
    await createKpiDefinition(db, {
      site_id: scoped.id, code: 'AC1', name: 'Booked KPI', grain: 'site',
      numerator: 'ac_hours', denominator: 'none',
    }, auth.users.owner);
    const scopedItem = randomUUID();
    await db.run(`INSERT INTO site_progress_items (id, site_id, source_row, description, planned_hours, progress_pct, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`, scopedItem, scoped.id, 1, 'Booked', 10, 50, '2026-01-01T00:00:00.000Z');
    await saveModuleAccess(db, { siteId: scoped.id, memberId: auth.users.verifier.id, module: 'bookings', allowed: false }, auth.users.owner);
    await assert.rejects(
      () => computeKpi(db, { siteId: scoped.id, code: 'AC1', itemIds: [scopedItem] }, auth.users.verifier),
      error => error.code === 'MODULE_FORBIDDEN');
  });
});
