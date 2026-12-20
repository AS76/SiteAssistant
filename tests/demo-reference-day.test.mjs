import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { demoReferenceDay } from '../server/demo-reference-day.mjs';
import { isWorkingDay, workingDayAt } from '../server/demo-fixture-dates.mjs';
import { operationalDate } from '../server/operational-day.mjs';

const DEMO_FALLBACK = '2026-11-15';
const NORTHLINE_FALLBACK = '2026-11-19';
const ENV = 'DEMO_REFERENCE_DAY';

function withEnv(value) {
  const previous = process.env[ENV];
  if (value === undefined) delete process.env[ENV];
  else process.env[ENV] = value;
  return () => {
    if (previous === undefined) delete process.env[ENV];
    else process.env[ENV] = previous;
  };
}

test('without DEMO_REFERENCE_DAY each seed keeps its literal fallback', () => {
  const restore = withEnv(undefined);
  try {
    assert.equal(demoReferenceDay(DEMO_FALLBACK), DEMO_FALLBACK);
    assert.equal(demoReferenceDay(NORTHLINE_FALLBACK), NORTHLINE_FALLBACK);
  } finally {
    restore();
  }
});

test('a valid DEMO_REFERENCE_DAY is returned verbatim', () => {
  const restore = withEnv('2026-12-08');
  try {
    assert.equal(demoReferenceDay(DEMO_FALLBACK), '2026-12-08');
    assert.equal(demoReferenceDay(NORTHLINE_FALLBACK), '2026-12-08');
  } finally {
    restore();
  }
});

test('a leap day is accepted because it is a real calendar date', () => {
  const restore = withEnv('2028-02-29');
  try {
    assert.equal(demoReferenceDay(DEMO_FALLBACK), '2028-02-29');
  } finally {
    restore();
  }
});

test('a well-formed day that differs from the fallback still wins', () => {
  const restore = withEnv(DEMO_FALLBACK);
  try {
    assert.equal(demoReferenceDay(NORTHLINE_FALLBACK), DEMO_FALLBACK);
  } finally {
    restore();
  }
});

test('invalid or impossible DEMO_REFERENCE_DAY values fall back unchanged', () => {
  const invalid = [
    '2026-2-3',
    '20261115',
    '',
    '2026-13-01',
    '2026-02-30',
    ' 2026-11-15',
    '2026-11-15 ',
    '2026-11-15T00:00:00.000Z',
  ];
  for (const value of invalid) {
    const restore = withEnv(value);
    try {
      assert.equal(demoReferenceDay(DEMO_FALLBACK), DEMO_FALLBACK, `expected fallback for ${JSON.stringify(value)}`);
      assert.equal(demoReferenceDay(NORTHLINE_FALLBACK), NORTHLINE_FALLBACK, `expected fallback for ${JSON.stringify(value)}`);
    } finally {
      restore();
    }
  }
});

test('Northline plan().referenceDay follows DEMO_REFERENCE_DAY', async () => {
  const restore = withEnv('2026-12-08');
  try {
    const { plan } = await import('../server/seed-northline.mjs?demo-reference-day=set');
    assert.equal(plan().referenceDay, '2026-12-08');
  } finally {
    restore();
  }
});

test('Northline plan().referenceDay keeps its literal fallback when the env is unset', async () => {
  const restore = withEnv(undefined);
  try {
    const { plan } = await import('../server/seed-northline.mjs?demo-reference-day=unset');
    assert.equal(plan().referenceDay, NORTHLINE_FALLBACK);
  } finally {
    restore();
  }
});

// seed-demo plan() exposes no referenceDay field (its dry-run output is printed as
// JSON, so adding one would change the default output). The wiring is checked at
// the source boundary: the constant must call the helper with the original literal.
test('seed-demo wires the helper with its original literal fallback', async () => {
  const source = await readFile(new URL('../server/seed-demo.mjs', import.meta.url), 'utf8');
  assert.match(source, /const REFERENCE_DAY = demoReferenceDay\('2026-11-15'\);/);
});

// The site windows are shifted by the delta between each seed's own anchor day and
// REFERENCE_DAY. These cases read the planned rows only: neither module needs a
// database to be imported, so no reset or seed is exercised here.
test('without DEMO_REFERENCE_DAY every planned window keeps its literal day', async () => {
  const restore = withEnv(undefined);
  try {
    const demo = await import('../server/seed-demo.mjs?demo-anchor=unset');
    const north = await import('../server/seed-northline.mjs?demo-anchor=unset');
    assert.equal(demo.plan().SITE_META['FITT-01'].start, '2026-09-21');
    assert.equal(demo.plan().SITE_META['FITT-05'].start, '2026-11-02');
    const sites = north.buildDataset().get('sites');
    assert.equal(sites[0].start_date, '2026-09-07');
    assert.equal(sites[0].end_date, '2027-02-27');
    assert.equal(north.buildDataset().get('diary')[0].operational_date, '2026-10-12');
  } finally {
    restore();
  }
});

test('a 23-day delta shifts 2026-09-21 to 2026-10-14', async () => {
  const restore = withEnv('2026-12-08');
  try {
    const demo = await import('../server/seed-demo.mjs?demo-anchor=plus-23');
    const meta = demo.plan().SITE_META['FITT-01'];
    assert.equal(meta.start, '2026-10-14');
    assert.equal(meta.end, '2027-01-10');
  } finally {
    restore();
  }
});

test('a cross-month delta keeps the day count on both ends', async () => {
  const restore = withEnv('2026-12-01');
  try {
    const demo = await import('../server/seed-demo.mjs?demo-anchor=cross-month');
    // Anchor 2026-11-15 to 2026-12-01 is 16 days.
    assert.equal(demo.plan().SITE_META['FITT-04'].start, '2026-09-30');
    assert.equal(demo.plan().SITE_META['FITT-04'].end, '2026-11-22');
  } finally {
    restore();
  }
});

test('a cross-year delta keeps the day count over 31 December', async () => {
  const restore = withEnv('2027-01-10');
  try {
    const demo = await import('../server/seed-demo.mjs?demo-anchor=cross-year');
    const north = await import('../server/seed-northline.mjs?demo-anchor=cross-year');
    // 56 days for the demo anchor, 52 for the Northline one.
    assert.equal(demo.plan().SITE_META['FITT-05'].start, '2026-12-28');
    assert.equal(demo.plan().SITE_META['FITT-05'].end, '2027-01-22');
    assert.equal(north.buildDataset().get('sites')[0].start_date, '2026-10-29');
    assert.equal(north.buildDataset().get('diary')[0].operational_date, '2026-12-03');
  } finally {
    restore();
  }
});

test('each anchor day leaves its own seed untouched', async () => {
  let restore = withEnv(DEMO_FALLBACK);
  try {
    const demo = await import('../server/seed-demo.mjs?demo-anchor=own-anchor');
    assert.equal(demo.plan().SITE_META['FITT-01'].start, '2026-09-21');
  } finally {
    restore();
  }
  restore = withEnv(NORTHLINE_FALLBACK);
  try {
    const north = await import('../server/seed-northline.mjs?demo-anchor=own-anchor');
    const sites = north.buildDataset().get('sites');
    assert.equal(sites[0].start_date, '2026-09-07');
    assert.equal(north.buildDataset().get('diary')[0].operational_date, '2026-10-12');
  } finally {
    restore();
  }
});

// A fixture that keeps literal dates while the site windows move is the defect this
// PR removes: a shipment still expected on 18 November looks weeks late when the
// demo runs in December. The demo fixture still translates every literal date by the
// anchor delta; Northline stores its story dates through each site's working
// calendar, so those dates must follow the same working-day index while the small
// set of records deliberately tied to the reference day or to calendar spans keeps
// the plain delta. Any fixture group left behind fails by name.
const DAY_MS = 86_400_000;
const DATE_STRING = /^\d{4}-\d{2}-\d{2}(?:[T ].*)?$/;
const WORKING_DAY_GRID = 200;

// FITT sites with an active presence window around the reference day follow
// their national working calendar; FITT-04 and FITT-05 are concluded before the
// reference day and keep their literal weekday grid.
const FITT_CALENDAR = { 'FITT-01': 'IT', 'FITT-02': 'IT', 'FITT-03': 'UK' };
const firstMondayOnOrAfter = value => {
  const day = new Date(`${value}T12:00:00.000Z`);
  day.setUTCDate(day.getUTCDate() + ((8 - day.getUTCDay()) % 7));
  return day.toISOString().slice(0, 10);
};
const demoMovedDate = (code, index, anchorMeta, referenceDelta) => {
  const movedStart = firstMondayOnOrAfter(shiftStamp(anchorMeta.start, referenceDelta));
  return workingDayAt(movedStart, index, FITT_CALENDAR[code]);
};

// Records Northline dates by calendar translation rather than by a working-day
// index: the reference day itself, site/user/place/WBS metadata dated on the site
// start day, project milestones counted in calendar days, and employee
// certifications issued or expiring relative to the reference day. They still
// move by the same anchor delta.
const CALENDAR_TRANSLATED = [
  /^north\.plan\.referenceDay$/,
  /^north\.dataset\.sites\[\d+\]\.(?:created_at|start_date|end_date)$/,
  /^north\.dataset\.users\[\d+\]\.created_at$/,
  /^north\.dataset\.places\[\d+\]\.(?:created_at|updated_at)$/,
  /^north\.dataset\.project_structure\[\d+\]\.(?:created_at|planned_start|planned_finish)$/,
  /^north\.dataset\.wbs_place_links\[\d+\]\.valid_from$/,
  /^north\.dataset\.employee_certifications\[\d+\]\.(?:issued_on|expires_on)$/,
];

// Dates that may sit outside the coarse two-year guard without being a defect. These
// still move with the reference day; only the window assertion skips them.
const WINDOW_EXEMPT = [
  // An asset warranty deliberately runs two years past installation, so its end can
  // fall just outside the two-year guard around the reference day.
  { path: /^north\.dataset\.assets\[\d+\]\.warranty_end$/, reason: 'two-year warranty from installation' },
];

const dayIndex = day => Math.round(Date.parse(`${day.slice(0, 10)}T12:00:00.000Z`) / DAY_MS);
const shiftStamp = (value, delta) => {
  const moved = new Date(`${value.slice(0, 10)}T12:00:00.000Z`);
  moved.setUTCDate(moved.getUTCDate() + delta);
  return `${moved.toISOString().slice(0, 10)}${value.slice(10)}`;
};

function dateLeaves(value, path = '$', leaves = []) {
  if (typeof value === 'string') {
    if (DATE_STRING.test(value)) leaves.push({ path, value });
    return leaves;
  }
  if (value instanceof Map) {
    for (const [key, child] of value) dateLeaves(child, `${path}.${key}`, leaves);
    return leaves;
  }
  if (Array.isArray(value)) {
    value.forEach((child, index) => dateLeaves(child, `${path}[${index}]`, leaves));
    return leaves;
  }
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) dateLeaves(child, `${path}.${key}`, leaves);
  }
  return leaves;
}

function assertWindow(leaves, reference, label) {
  const day = dayIndex(reference);
  const outside = leaves
    .filter(leaf => !WINDOW_EXEMPT.some(entry => entry.path.test(leaf.path)))
    .filter(leaf => Math.abs(dayIndex(leaf.value) - day) > 730);
  assert.deepEqual(outside.map(leaf => `${leaf.path}=${leaf.value}`), [],
    `${label}: dates more than two years from the reference day`);
  assert.ok(leaves.some(leaf => Math.abs(dayIndex(leaf.value) - day) <= 60),
    `${label}: no fixture date within sixty days of the reference day`);
}

// The parent links of the Northline rows that carry a date but not site_id: the
// row inherits its site calendar from the owning row.
const NORTHLINE_PARENT = {
  task_events: ['tasks', 'task_id'],
  site_progress_item_steps: ['site_progress_items', 'site_progress_item_id'],
  progress_type_steps: ['progress_types', 'progress_type_id'],
  package_items: ['packages', 'package_id'],
  shipment_receipts: ['shipments', 'shipment_id'],
  purchase_order_items: ['purchase_orders', 'purchase_order_id'],
};

function northlineSiteId(dataset, table, row, depth = 0) {
  if (!row || depth > 5) return null;
  if (row.site_id) return row.site_id;
  const parent = NORTHLINE_PARENT[table];
  if (!parent) return null;
  const [parentTable, column] = parent;
  const parentRow = (dataset.get(parentTable) ?? []).find(entry => entry.id === row[column]);
  return parentRow ? northlineSiteId(dataset, parentTable, parentRow, depth + 1) : null;
}

function northlineCalendars(anchor, moved, delta) {
  const movedById = new Map((moved.get('sites') ?? []).map(site => [site.id, site]));
  const calendars = new Map();
  for (const site of anchor.get('sites') ?? []) {
    const movedSite = movedById.get(site.id);
    assert.ok(movedSite, `${site.code}: site missing from the shifted build`);
    // The anchor fallback starts the diary on a Monday with no holiday around it,
    // so its first day entry is the raw diary start before the working calendar
    // rounds a weekend start forward.
    const diaryStart = anchor.get('diary')
      .filter(row => row.site_id === site.id && row.shift === 'day')
      .map(row => row.operational_date).sort()[0];
    assert.ok(diaryStart, `${site.code}: no diary day in the anchor build`);
    const movedDiaryStart = shiftStamp(diaryStart, delta);
    const anchorDays = [];
    const movedDays = [];
    const indexByDay = new Map();
    for (let index = 0; index < WORKING_DAY_GRID; index++) {
      const day = workingDayAt(diaryStart, index, site.jurisdiction);
      anchorDays.push(day);
      movedDays.push(workingDayAt(movedDiaryStart, index, site.jurisdiction));
      if (!indexByDay.has(day)) indexByDay.set(day, index);
    }
    calendars.set(site.id, { anchorDays, movedDays, indexByDay });
  }
  return calendars;
}

test('every fixture date is the anchor dataset translated by the reference delta', async () => {
  const reference = '2026-12-08';

  async function build(tag, value) {
    const restore = withEnv(value);
    try {
      const demo = await import(`../server/seed-demo.mjs?invariance=${tag}`);
      const north = await import(`../server/seed-northline.mjs?invariance=${tag}`);
      return {
        demo: { plan: demo.plan(), media: demo.mediaPlan() },
        north: { dataset: north.buildDataset(), plan: north.plan() },
      };
    } finally {
      restore();
    }
  }

  const anchor = await build('anchor', undefined);
  const moved = await build('reference', reference);
  const deltas = {
    demo: dayIndex(reference) - dayIndex(DEMO_FALLBACK),
    north: dayIndex(reference) - dayIndex(NORTHLINE_FALLBACK),
  };

  const problems = [];
  const beforeDemo = dateLeaves(anchor.demo, 'demo');
  const afterDemo = dateLeaves(moved.demo, 'demo');
  assert.equal(afterDemo.length, beforeDemo.length, 'demo: the shifted build has a different number of dates');
  beforeDemo.forEach((leaf, index) => {
    const shifted = afterDemo[index];
    assert.equal(shifted.path, leaf.path, 'demo: date paths differ between builds');
    const mediaDate = /^demo\.media\[(\d+)\]\.date$/.exec(leaf.path);
    const mediaEntry = mediaDate ? anchor.demo.media[Number(mediaDate[1])] : null;
    const expected = mediaEntry && FITT_CALENDAR[mediaEntry.site]
      ? `${demoMovedDate(mediaEntry.site, mediaEntry.index, anchor.demo.plan.SITE_META[mediaEntry.site], deltas.demo)}${leaf.value.slice(10)}`
      : shiftStamp(leaf.value, deltas.demo);
    if (shifted.value !== expected) problems.push(`${leaf.path}: ${leaf.value} -> ${shifted.value}, expected ${expected}`);
  });

  const beforeNorth = dateLeaves(anchor.north, 'north');
  const afterNorth = dateLeaves(moved.north, 'north');
  assert.equal(afterNorth.length, beforeNorth.length, 'north: the shifted build has a different number of dates');
  const calendars = northlineCalendars(anchor.north.dataset, moved.north.dataset, deltas.north);
  const expectFromBase = (calendar, baseAnchorDay, targetAnchorDay, suffix) => {
    const index = calendar.indexByDay.get(baseAnchorDay);
    if (index === undefined) return null;
    return `${shiftStamp(calendar.movedDays[index], dayIndex(targetAnchorDay) - dayIndex(baseAnchorDay))}${suffix}`;
  };
  beforeNorth.forEach((leaf, index) => {
    const shifted = afterNorth[index];
    assert.equal(shifted.path, leaf.path, 'north: date paths differ between builds');
    if (CALENDAR_TRANSLATED.some(pattern => pattern.test(leaf.path))) {
      const expected = shiftStamp(leaf.value, deltas.north);
      if (shifted.value !== expected) problems.push(`${leaf.path}: ${leaf.value} -> ${shifted.value}, expected ${expected}`);
      return;
    }
    const match = /^north\.dataset\.([a-z_]+)\[(\d+)\]\.([a-z_]+)$/.exec(leaf.path);
    if (!match) {
      problems.push(`${leaf.path}: no Northline calendar rule for ${leaf.value} -> ${shifted.value}`);
      return;
    }
    const [, table, rowText, column] = match;
    const rowIndex = Number(rowText);
    const anchorRow = (anchor.north.dataset.get(table) ?? [])[rowIndex];
    const movedRow = (moved.north.dataset.get(table) ?? [])[rowIndex];
    const siteId = northlineSiteId(anchor.north.dataset, table, anchorRow);
    const calendar = siteId ? calendars.get(siteId) : null;
    if (!calendar || !movedRow) {
      problems.push(`${leaf.path}: no site calendar for ${leaf.value} -> ${shifted.value}`);
      return;
    }
    const anchorDay = leaf.value.slice(0, 10);
    const suffix = leaf.value.slice(10);
    let expected = null;
    // Calendar-span records stay anchored to their story day: the warranty runs
    // 730 days from installation, the HSE follow-up two days after the inspection,
    // a correspondence due date the entry's due days after its creation, and a
    // night entry or booking is written on the morning of the following day.
    if (table === 'assets' && column === 'warranty_end') {
      expected = expectFromBase(calendar, anchorRow.installed_on, anchorDay, suffix);
    } else if (table === 'hse_inspections' && column === 'next_due_on') {
      expected = expectFromBase(calendar, anchorRow.performed_on, anchorDay, suffix);
    } else if (table === 'correspondence' && column === 'due_date') {
      expected = expectFromBase(calendar, anchorRow.created_at.slice(0, 10), anchorDay, suffix);
    } else {
      const gridIndex = calendar.indexByDay.get(anchorDay);
      if (gridIndex !== undefined) {
        expected = `${calendar.movedDays[gridIndex]}${suffix}`;
      } else if ((table === 'diary' || table === 'attachments' || table === 'time_bookings') && column === 'created_at') {
        expected = expectFromBase(calendar, shiftStamp(anchorDay, -1), anchorDay, suffix);
      }
    }
    if (expected === null) problems.push(`${leaf.path}: no calendar mapping for ${leaf.value} -> ${shifted.value}`);
    else if (shifted.value !== expected) problems.push(`${leaf.path}: ${leaf.value} -> ${shifted.value}, expected ${expected}`);
  });
  assert.deepEqual(problems, [], `fixture dates left behind by the reference day:\n${problems.join('\n')}`);

  // Coarse guard rails, one group per site: nothing may be years away from the demo
  // day, and each site must show at least one date within two months of it.
  const plan = moved.demo.plan;
  for (const code of plan.SITES) {
    const group = { site: plan.SITE_META[code] };
    for (const [key, bySite] of Object.entries(plan)) {
      if (bySite && typeof bySite === 'object' && !Array.isArray(bySite) && bySite[code]) group[key] = bySite[code];
    }
    group.media = moved.demo.media.filter(entry => entry.site === code);
    assertWindow(dateLeaves(group, `demo.${code}`), reference, `demo.${code}`);
  }

  const sites = moved.north.dataset.get('sites') ?? [];
  const codeById = new Map(sites.map(site => [site.id, site.code]));
  const global = [];
  for (const code of sites.map(site => site.code)) {
    const group = [];
    for (const [table, rows] of moved.north.dataset) {
      for (const [index, row] of rows.entries()) {
        if (row.site_id && codeById.get(row.site_id) === code) dateLeaves(row, `north.dataset.${table}[${index}]`, group);
      }
    }
    assertWindow(group, reference, `north.${code}`);
  }
  for (const [table, rows] of moved.north.dataset) {
    for (const [index, row] of rows.entries()) if (!row.site_id) dateLeaves(row, `north.dataset.${table}[${index}]`, global);
  }
  assertWindow(global, reference, 'north.unassigned');
});
// The translation test above reads the plan. The seed also writes rows through SQL
// with a fixed clock (created_at, updated_at, the waiver task and its events), which
// the plan never contains — that is exactly where a frozen November timestamp
// survived the first two fixes. Applying the seed once and comparing the stored
// timestamps closes that gap without a second apply or any new helper.
test('rows written by apply carry the translated clock, not the literal one', async t => {
  const { wbsDatabase } = await import('./helpers/wbs.mjs');
  const { provisionDemoFixture, withDemoEnvironment } = await import('./helpers/demo-seed.mjs');
  const db = await wbsDatabase(t, 'sqlite');
  const reference = '2026-12-08';
  const restore = withEnv(reference);
  try {
    const demo = await import(`../server/seed-demo.mjs?clock=${Date.now()}`);
    await provisionDemoFixture(db);
    await withDemoEnvironment(() => demo.resetAndApply(db));
    const sites = await db.all('SELECT MIN(created_at) AS first, MAX(created_at) AS last, COUNT(*) AS total FROM sites');
    // The seed clock is 1 November: fourteen days before the anchor day, so the
    // translated value keeps that offset instead of jumping onto the reference day.
    const expected = '2026-11-24T08:00:00.000Z';
    assert.ok(sites[0].total > 0, 'no sites were seeded');
    assert.deepEqual([sites[0].first, sites[0].last], [expected, expected],
      'site timestamps did not follow the reference day');
    const waiver = await db.all("SELECT MAX(at) AS last, COUNT(*) AS total FROM task_events WHERE waiver");
    assert.ok(waiver[0].total > 0, 'no waiver task event was seeded');
    assert.equal(waiver[0].last.slice(0, 10), '2026-12-04',
      'the waiver task event did not follow the reference day');
  } finally {
    restore();
  }
});

test('active FITT presence follows each national calendar around the reference day', async t => {
  const { wbsDatabase } = await import('./helpers/wbs.mjs');
  const { provisionDemoFixture, withDemoEnvironment } = await import('./helpers/demo-seed.mjs');
  const db = await wbsDatabase(t, 'sqlite');
  const reference = '2026-12-08';
  const restore = withEnv(reference);
  let demo;
  try {
    demo = await import(`../server/seed-demo.mjs?fitt-calendar=${Date.now()}`);
  } finally {
    restore();
  }
  await provisionDemoFixture(db);
  await withDemoEnvironment(() => demo.resetAndApply(db));

  const sites = await db.all("SELECT * FROM sites WHERE code LIKE 'FITT-%' ORDER BY code");
  const siteByCode = new Map(sites.map(site => [site.code, site]));
  assert.deepEqual(sites.map(site => [site.code, site.jurisdiction, site.time_zone]), [
    ['FITT-01', 'IT', 'Europe/Rome'],
    ['FITT-02', 'IT', 'Europe/Rome'],
    ['FITT-03', 'UK', 'Europe/London'],
    ['FITT-04', 'UK', 'Europe/London'],
    ['FITT-05', 'IT', 'Europe/Rome'],
  ]);

  const assets = await db.all(`SELECT s.code AS site_code, s.jurisdiction, a.code, a.template_code
    FROM hse_assets a JOIN sites s ON s.id = a.site_id WHERE s.code LIKE 'FITT-%'`);
  assert.deepEqual(assets.map(row => [row.site_code, row.code, row.template_code, row.jurisdiction]).sort(), [
    ['FITT-01', 'GRU-01', 'it_lifting', 'IT'],
    ['FITT-01', null, 'it_scaffolding', 'IT'],
    ['FITT-01', null, 'it_ppe', 'IT'],
    ['FITT-02', 'ESC-12', 'it_lifting', 'IT'],
    ['FITT-02', 'PON-SUD', 'it_scaffolding', 'IT'],
    ['FITT-03', 'GRU-T04', 'uk_lifting', 'UK'],
    ['FITT-04', 'PON-EST', 'uk_scaffolding', 'UK'],
    ['FITT-04', null, 'uk_ppe', 'UK'],
  ].sort());
  const inspectionEvents = await db.all(`SELECT e.notes FROM hse_events e
    JOIN sites s ON s.id = e.site_id WHERE s.code IN ('FITT-03', 'FITT-04') AND e.type IN ('inspection', 'external_visit')`);
  assert.deepEqual(inspectionEvents.map(row => row.notes).sort(), [
    'Tower crane T-04 — Lifting equipment',
    'East access scaffold — Scaffolding',
    'Final handover PPE kit — Personal protective equipment',
  ].sort());
  const scaffoldChecks = await db.all(`SELECT i.item_code, i.label, i.result, i.note FROM hse_inspection_items i
    JOIN hse_inspections h ON h.id = i.inspection_id JOIN hse_assets a ON a.id = h.asset_id
    JOIN sites s ON s.id = h.site_id WHERE s.code = 'FITT-04' AND a.code = 'PON-EST' ORDER BY i.position`);
  assert.ok(scaffoldChecks.every(row => row.label && row.label !== 'undefined'), 'UK checklist labels must be seeded');
  assert.deepEqual(scaffoldChecks.filter(row => row.result === 'not_ok').map(row => [row.item_code, row.label, row.note]), [
    ['uprights', 'Standards free of bends or visible damage', 'Two bent standards.'],
    ['ties', 'Ties intact and secured', 'Loose ties on two bays.'],
  ]);

  const active = [
    { code: 'FITT-01', jurisdiction: 'IT', anchorInCalendar: false },
    { code: 'FITT-02', jurisdiction: 'IT', anchorInCalendar: false },
    { code: 'FITT-03', jurisdiction: 'UK', anchorInCalendar: true },
  ];
  for (const expected of active) {
    const site = siteByCode.get(expected.code);
    assert.equal(site.jurisdiction, expected.jurisdiction);
    const diary = await db.all('SELECT * FROM diary WHERE site_id = ? ORDER BY operational_date, id', site.id);
    const dayEntries = diary.filter(row => row.shift === 'day');
    assert.equal(dayEntries.length, 40, `${expected.code}: day diary rows`);
    const dates = dayEntries.map(row => row.operational_date).sort();
    const expectedDates = Array.from({ length: 40 },
      (_, index) => workingDayAt(firstMondayOnOrAfter(site.start_date), index, expected.jurisdiction));
    assert.deepEqual(dates, expectedDates, `${expected.code}: working-day calendar`);
    assert.equal(new Set(dates).size, 40);
    assert.ok(dates[0] < reference && dates.at(-1) > reference, `${expected.code}: window must span the reference day`);
    assert.equal(dates.includes(reference), expected.anchorInCalendar, `${expected.code}: anchor day`);
    assert.ok(dates.includes('2026-12-04'), `${expected.code}: Friday before the anchor`);
    assert.ok(dates.includes('2026-12-09'), `${expected.code}: Wednesday after the anchor`);
    assert.ok(dates.every(day => isWorkingDay(day, expected.jurisdiction)), `${expected.code}: non-working diary day`);

    for (const row of diary) {
      assert.equal(row.time_zone, site.time_zone);
      assert.equal(row.day_cutoff_time, '06:00');
      assert.equal(operationalDate(new Date(row.created_at), {
        timeZone: row.time_zone, cutoff: row.day_cutoff_time,
      }), row.operational_date, `${expected.code}: diary clock and operational day`);
      if (row.shift === 'day') assert.equal(row.created_at, `${row.operational_date}T16:00:00.000Z`);
      else assert.equal(row.created_at, `${shiftStamp(row.operational_date, 1)}T03:00:00.000Z`);
    }

    const attendance = await db.all('SELECT * FROM work_days WHERE site_id = ?', site.id);
    const scheduledDates = [...new Set(attendance.map(row => row.operational_date))].sort();
    assert.deepEqual(scheduledDates, expectedDates, `${expected.code}: attendance calendar`);
    const bookings = await db.all(`SELECT b.*, w.operational_date, w.shift, w.work_time, w.booked_hours
      FROM time_bookings b JOIN work_days w ON w.id = b.work_day_id WHERE b.site_id = ?`, site.id);
    const owner = await db.get(`SELECT u.id FROM users u JOIN site_members m ON m.user_id = u.id
      WHERE m.site_id = ? AND m.role = 'owner'`, site.id);
    assert.ok(owner, `${expected.code}: owner member`);
    assert.ok(bookings.length > 0, `${expected.code}: bookings`);
    const bookingsByDay = Map.groupBy(bookings, row => row.work_day_id);
    for (const row of attendance) {
      assert.ok(isWorkingDay(row.operational_date, expected.jurisdiction), `${expected.code}: attendance on a non-working day`);
      assert.equal(Number(row.open_hours), Number(row.work_time) - Number(row.booked_hours));
      assert.ok(Number(row.booked_hours) >= 0 && Number(row.booked_hours) <= Number(row.work_time));
      if (row.shift === 'night') {
        assert.deepEqual([row.start_time, row.finish_time, Number(row.work_time)], ['21:00:00', '05:00:00', 8]);
      } else {
        assert.equal(row.start_time, '06:00:00');
        assert.deepEqual([row.finish_time, Number(row.work_time)],
          row.finish_time === '15:00:00' ? ['15:00:00', 9] : ['14:00:00', 8]);
      }
      const own = bookingsByDay.get(row.id) ?? [];
      assert.ok(own.length <= 1, `${expected.code}: at most one booking per work day`);
      if (Number(row.booked_hours) > 0) {
        assert.equal(own.length, 1);
        assert.equal(Number(own[0].hours), Number(row.booked_hours));
      } else {
        assert.equal(own.length, 0);
      }
    }
    assert.ok(attendance.some(row => row.shift === 'day' && row.finish_time === '15:00:00' && Number(row.work_time) === 9));
    for (const booking of bookings) {
      assert.ok(booking.hours <= booking.work_time);
      assert.ok(isWorkingDay(booking.operational_date, expected.jurisdiction));
      assert.equal(booking.created_by, owner.id);
      assert.equal(booking.created_at, booking.shift === 'night'
        ? `${shiftStamp(booking.operational_date, 1)}T06:00:00.000Z`
        : `${booking.operational_date}T16:00:00.000Z`);
    }

    // Fixture tasks carry a due date; the shared waiver/bridge task has none.
    const tasks = await db.all('SELECT * FROM tasks WHERE site_id = ? AND due_date IS NOT NULL', site.id);
    const reviewDay = expected.jurisdiction === 'IT' ? '2026-12-07' : '2026-12-08';
    if (expected.jurisdiction === 'IT') assert.ok(tasks.some(task => task.declared_at));
    for (const task of tasks) {
      const reviewed = ['closed', 'to_verify'].includes(task.status);
      assert.equal(task.declared_at, reviewed ? `${reviewDay}T08:00:00.000Z` : null,
        `${expected.code}: declared clock for ${task.status}`);
      assert.equal(task.verified_at, task.status === 'closed' ? `${reviewDay}T16:00:00.000Z` : null,
        `${expected.code}: verified clock for ${task.status}`);
    }
    const events = await db.all(`SELECT e.* FROM task_events e JOIN tasks t ON t.id = e.task_id
      WHERE t.site_id = ? AND t.due_date IS NOT NULL`, site.id);
    assert.ok(events.length > 0);
    assert.ok(events.every(event => isWorkingDay(event.at.slice(0, 10), expected.jurisdiction)),
      `${expected.code}: task event on a non-working day`);
  }

  for (const [code, expectedEnd] of [['FITT-04', '2026-11-29'], ['FITT-05', '2026-12-20']]) {
    const site = siteByCode.get(code);
    assert.equal(site.end_date, expectedEnd, `${code}: shifted site end`);
    const diary = await db.all('SELECT * FROM diary WHERE site_id = ?', site.id);
    const attendance = await db.all('SELECT * FROM work_days WHERE site_id = ?', site.id);
    assert.equal(diary.filter(row => row.operational_date > site.end_date).length, 0, `${code}: diary after site end`);
    assert.equal(attendance.filter(row => row.operational_date > site.end_date).length, 0, `${code}: work after site end`);
    assert.equal(diary.filter(row => row.operational_date >= reference).length, 0, `${code}: diary at or after reference`);
    assert.equal(attendance.filter(row => row.operational_date >= reference).length, 0, `${code}: work at or after reference`);
    if (code === 'FITT-05') assert.equal(diary.length + attendance.length, 0, 'FITT-05 is unscheduled');
    else assert.ok(diary.length > 0 && attendance.length > 0, 'FITT-04 keeps its concluded fixture');
  }
});

const ACTIVE_FITT_SITES = ['FITT-01', 'FITT-02', 'FITT-03'];
const OLD_FITT_CLOCK = '2026-11-24T08:00:00.000Z';

const addCalendarDays = (day, days) => {
  const value = new Date(`${day}T12:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};

// The pre-calendar revision used the naive weekday grid anchored at SITE_META.start.
const naiveGridDate = (start, index) =>
  addCalendarDays(start, Math.floor(index / 5) * 7 + index % 5);

// Every table from a fresh SQLite test database, with the per-apply random
// password salt removed so two independently applied databases compare equal.
async function seedSnapshot(db) {
  const tables = (await db.all(`SELECT name FROM main.sqlite_schema
    WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'schema_migrations'
    ORDER BY name`)).map(row => row.name);
  const result = {};
  for (const table of tables) {
    result[table] = (await db.all(`SELECT * FROM "${table}"`)).map(row => {
      const copy = { ...row };
      if (table === 'users') delete copy.password_hash;
      return JSON.stringify(copy);
    }).sort();
  }
  return result;
}

async function simulateOldFittCalendar(db, demo, { skipFitt01Index17 = false } = {}) {
  const meta = demo.plan().SITE_META;
  const media = demo.mediaPlan().filter(entry => entry.kind === 'diary' && ACTIVE_FITT_SITES.includes(entry.site));
  for (const code of ACTIVE_FITT_SITES) {
    const site = await db.get('SELECT id FROM sites WHERE code = ?', code);
    const entries = media.filter(entry => entry.site === code);
    const oldDateById = new Map(entries.map(entry => [entry.entity_id, naiveGridDate(meta[code].start, entry.index)]));
    if (skipFitt01Index17 && code === 'FITT-01') {
      const skipped = entries.find(entry => entry.index === 17);
      oldDateById.delete(skipped.entity_id);
      await db.run('DELETE FROM diary WHERE id = ?', skipped.entity_id);
      await db.run("DELETE FROM demo_seed_records WHERE table_name = 'diary' AND record_id = ?", skipped.entity_id);
    }
    const dayRows = await db.all("SELECT id FROM diary WHERE site_id = ? AND shift = 'day'", site.id);
    let park = 0;
    for (const row of dayRows) {
      await db.run('UPDATE diary SET operational_date = ? WHERE id = ?',
        addCalendarDays('2098-01-01', park++), row.id);
    }
    for (const [recordId, oldDate] of oldDateById) {
      await db.run("UPDATE diary SET operational_date = ?, created_at = ?, time_zone = 'Europe/Rome' WHERE id = ?",
        oldDate, OLD_FITT_CLOCK, recordId);
    }
    await db.run("UPDATE attachments SET created_at = ? WHERE site_id = ? AND entity_type = 'diary'",
      OLD_FITT_CLOCK, site.id);

    const workRows = await db.all(`SELECT w.id, w.operational_date FROM work_days w
      JOIN employees e ON e.id = w.employee_id
      WHERE w.site_id = ? AND e.employee_no <> 'DEMO-C03'`, site.id);
    const workingDates = [...new Set(workRows.map(row => row.operational_date))].sort();
    const indexByDate = new Map(workingDates.map((day, index) => [day, index]));
    for (const row of workRows) {
      const index = indexByDate.get(row.operational_date);
      assert.notEqual(index, undefined, `${code}: unexpected work day ${row.operational_date}`);
      await db.run('UPDATE work_days SET operational_date = ?, created_at = ? WHERE id = ?',
        naiveGridDate(meta[code].start, index), OLD_FITT_CLOCK, row.id);
    }
    await db.run(`UPDATE time_bookings SET created_at = ? WHERE site_id = ?
      AND work_day_id IN (SELECT w.id FROM work_days w JOIN employees e ON e.id = w.employee_id
        WHERE w.site_id = ? AND e.employee_no <> 'DEMO-C03')`, OLD_FITT_CLOCK, site.id, site.id);
  }
}

test('apply reconciles old calendar diary slots with a fresh rebuild', async t => {
  const { wbsDatabase } = await import('./helpers/wbs.mjs');
  const { provisionDemoFixture, withDemoEnvironment } = await import('./helpers/demo-seed.mjs');
  const reference = '2026-12-08';
  const restore = withEnv(reference);
  let demo;
  try {
    demo = await import(`../server/seed-demo.mjs?upgrade-diary=${Date.now()}`);
  } finally {
    restore();
  }
  const fresh = await wbsDatabase(t, 'sqlite');
  const upgrade = await wbsDatabase(t, 'sqlite');
  await provisionDemoFixture(fresh);
  await provisionDemoFixture(upgrade);
  await withDemoEnvironment(() => demo.apply(fresh));
  await withDemoEnvironment(() => demo.apply(upgrade));
  // Simulate representative rows from a previous revision rather than checking
  // out that revision (CI checkouts are shallow): the old naive calendar grid,
  // old clock on diary/attendance/bookings/attachments. The old shape is written
  // through public dataset identities and the demo ledger only.
  await simulateOldFittCalendar(upgrade, demo);

  for (const code of ACTIVE_FITT_SITES) {
    const oldDates = await upgrade.all(`SELECT operational_date FROM diary d JOIN sites s ON s.id = d.site_id
      WHERE s.code = ? AND d.shift = 'day' ORDER BY operational_date`, code);
    assert.ok(oldDates.some(row => !isWorkingDay(row.operational_date, FITT_CALENDAR[code])),
      `${code}: simulated old rows must include non-working days`);
  }

  await withDemoEnvironment(() => demo.apply(upgrade));

  const meta = demo.plan().SITE_META;
  for (const code of ACTIVE_FITT_SITES) {
    const rows = await upgrade.all(`SELECT d.id, d.operational_date, d.created_at FROM diary d
      JOIN sites s ON s.id = d.site_id
      WHERE s.code = ? AND d.shift = 'day' ORDER BY d.operational_date`, code);
    assert.equal(rows.length, 40, `${code}: day diary rows`);
    const expectedDates = Array.from({ length: 40 },
      (_, index) => workingDayAt(firstMondayOnOrAfter(meta[code].start), index, FITT_CALENDAR[code]));
    assert.deepEqual(rows.map(row => row.operational_date), expectedDates, `${code}: reconciled calendar`);
    assert.equal(new Set(rows.map(row => row.operational_date)).size, 40, `${code}: no duplicate day slot`);
    for (const row of rows) {
      assert.ok(isWorkingDay(row.operational_date, FITT_CALENDAR[code]), `${code}: weekend/holiday left behind`);
      assert.equal(row.created_at, `${row.operational_date}T16:00:00.000Z`,
        `${code}: ${row.id} on ${row.operational_date}`);
    }
  }
  assert.deepEqual(await seedSnapshot(upgrade), await seedSnapshot(fresh),
    'upgraded database differs from a fresh rebuild');
  const settled = await seedSnapshot(upgrade);
  await withDemoEnvironment(() => demo.apply(upgrade));
  assert.deepEqual(await seedSnapshot(upgrade), settled, 'second apply changed the reconciled fixture');
});

test('apply reconciles old calendar while protecting an unregistered diary occupant', async t => {
  const { wbsDatabase } = await import('./helpers/wbs.mjs');
  const { provisionDemoFixture, withDemoEnvironment } = await import('./helpers/demo-seed.mjs');
  const reference = '2026-12-08';
  const restore = withEnv(reference);
  let demo;
  try {
    demo = await import(`../server/seed-demo.mjs?upgrade-protected=${Date.now()}`);
  } finally {
    restore();
  }
  const fresh = await wbsDatabase(t, 'sqlite');
  const upgrade = await wbsDatabase(t, 'sqlite');
  await provisionDemoFixture(fresh);
  await provisionDemoFixture(upgrade);
  await withDemoEnvironment(() => demo.apply(fresh));
  await withDemoEnvironment(() => demo.apply(upgrade));
  const occupantId = 'base-seed-fitt01-2026-11-06';
  const occupantClock = '2026-11-06T09:15:00.000Z';
  const insertOccupant = async db => {
    const site = await db.get("SELECT id FROM sites WHERE code = 'FITT-01'");
    await db.run(`INSERT INTO diary (id, site_id, operational_date, shift, plan, actual, impediments, next_step, created_at)
      VALUES (?, ?, '2026-11-06', 'day', ?, ?, ?, ?, ?)`, occupantId, site.id,
    'Preparare il percorso di prova.', 'Percorso dimostrativo predisposto.',
    'Nessun impedimento nella simulazione.', 'Controllare il supporto campione.', occupantClock);
  };
  const demoMedia = demo.mediaPlan().filter(entry => entry.kind === 'diary' && entry.site === 'FITT-01');
  const protectedEntry = demoMedia.find(entry => entry.index === 14);
  const skippedEntry = demoMedia.find(entry => entry.index === 17);

  // Comparison target: a clean current fixture with the same non-fixture
  // occupant already owning 2026-11-06 (the base seed's protected day row).
  await fresh.run('DELETE FROM diary WHERE id = ?', protectedEntry.entity_id);
  await fresh.run("DELETE FROM demo_seed_records WHERE table_name = 'diary' AND record_id = ?", protectedEntry.entity_id);
  await insertOccupant(fresh);

  // Old revision with that occupant present: the old apply skipped the colliding
  // old naive row (index 17 on 2026-11-06), while the remaining rows stayed on
  // the naive grid and the media of the skipped entry followed the occupant.
  await simulateOldFittCalendar(upgrade, demo, { skipFitt01Index17: true });
  const occupantSite = await upgrade.get("SELECT id FROM sites WHERE code = 'FITT-01'");
  await insertOccupant(upgrade);
  const skippedAttachment = await upgrade.get(`SELECT a.id, a.entity_id, a.created_at FROM attachments a
    JOIN sites s ON s.id = a.site_id WHERE s.code = 'FITT-01' AND a.entity_type = 'diary' AND a.entity_id = ?`,
  skippedEntry.entity_id);
  await upgrade.run('UPDATE attachments SET entity_id = ?, created_at = ? WHERE id = ?',
    occupantId, OLD_FITT_CLOCK, skippedAttachment.id);

  await withDemoEnvironment(() => demo.apply(fresh));
  await withDemoEnvironment(() => demo.apply(upgrade));

  const occupant = await upgrade.get('SELECT * FROM diary WHERE id = ?', occupantId);
  assert.equal(occupant.operational_date, '2026-11-06');
  assert.equal(occupant.created_at, occupantClock);
  assert.equal(occupant.plan, 'Preparare il percorso di prova.');
  assert.equal(Number((await upgrade.get(`SELECT COUNT(*) AS count FROM demo_seed_records
    WHERE table_name = 'diary' AND record_id = ?`, occupantId)).count), 0,
  'the protected occupant must stay outside the fixture ledger');
  const protectedRow = await upgrade.get('SELECT id FROM diary WHERE id = ?', protectedEntry.entity_id);
  assert.equal(protectedRow, undefined, 'the blocked planned identity must not replace the occupant');
  const fixtureAtProtectedSlot = await upgrade.get(`SELECT id FROM diary
    WHERE site_id = ? AND operational_date = '2026-11-06' AND shift = 'day' AND id <> ?`,
  occupantSite.id, occupantId);
  assert.equal(fixtureAtProtectedSlot, undefined, 'no second row on the protected slot');
  const movedBack = await upgrade.get('SELECT operational_date FROM diary WHERE id = ?', skippedEntry.entity_id);
  assert.ok(movedBack, 'the previously skipped fixture row must now be written on its working day');
  const protectedAttachment = await upgrade.get(`SELECT entity_id, created_at FROM attachments
    WHERE entity_type = 'diary' AND entity_id = ?`, occupantId);
  assert.ok(protectedAttachment, 'media of the blocked entry follows the occupant');
  assert.deepEqual(await seedSnapshot(upgrade), await seedSnapshot(fresh),
    'upgraded database with a protected occupant differs from the matching fresh rebuild');
  const settled = await seedSnapshot(upgrade);
  await withDemoEnvironment(() => demo.apply(upgrade));
  assert.deepEqual(await seedSnapshot(upgrade), settled, 'reapply changed the protected occupant');
});

const OLD_CHECKLIST_LABELS = {
  lifting: {
    identification: 'Identification plate present and legible',
    rated_load: 'Rated load marked and legible',
    wire_ropes: 'Wire ropes free of broken wires, corrosion or crushing',
    chains: 'Chains free of cracks, distortion or wear',
    hooks: 'Hooks undamaged with safety latches intact',
    sheaves: 'Sheaves intact with ropes seated in grooves',
    structure: 'Frame free of visible cracks or deformation',
    fasteners: 'Bolts and pins present and secure',
    leaks: 'Hoses and fittings free of visible leaks',
    controls: 'Controls identified and emergency stop intact',
  },
  scaffolding: {
    base_supports: 'Base plates seated on sound and stable supports',
    uprights: 'Standards free of bends or visible damage',
    bracing: 'Bracing present and secured',
    anchors: 'Ties intact and secured',
    couplers: 'Couplers complete and secure',
    platforms: 'Platforms complete and secured with no broken boards',
    guardrails: 'Guardrails and intermediate rails present',
    toe_boards: 'Toe boards present and secured',
    access: 'Access ladders secured and trapdoors intact',
    clear_walkways: 'Walkways clear of materials and debris',
  },
  ppe: {
    markings: 'Markings and labels legible',
    helmet_shell: 'Helmet shell free of cracks or deformation',
    helmet_harness: 'Helmet suspension intact and secure',
    eye_protection: 'Lenses clear and free of cracks',
    hearing_protection: 'Ear defenders with clean intact cushions',
    gloves: 'Gloves free of cuts, holes or open seams',
    footwear: 'Footwear soles intact with no separation',
    high_visibility: 'Reflective strips visible and secure',
    harness_webbing: 'Fall arrest webbing and stitching intact',
    connectors: 'Buckles and connectors free of cracks or deformation',
  },
};

test('apply removes stale seed-owned inspection items after a checklist template change', async t => {
  const { wbsDatabase } = await import('./helpers/wbs.mjs');
  const { provisionDemoFixture, withDemoEnvironment } = await import('./helpers/demo-seed.mjs');
  const { findTemplate } = await import('../server/checklists.mjs');
  const reference = '2026-12-08';
  const restore = withEnv(reference);
  let demo;
  try {
    demo = await import(`../server/seed-demo.mjs?upgrade-checklist=${Date.now()}`);
  } finally {
    restore();
  }
  const fresh = await wbsDatabase(t, 'sqlite');
  const upgrade = await wbsDatabase(t, 'sqlite');
  await provisionDemoFixture(fresh);
  await provisionDemoFixture(upgrade);
  await withDemoEnvironment(() => demo.apply(fresh));
  await withDemoEnvironment(() => demo.apply(upgrade));

  const scaffoldOld = Object.keys(OLD_CHECKLIST_LABELS.scaffolding);
  const scaffoldCurrent = findTemplate('uk_scaffolding');
  const insertLedger = (db, recordId) => db.run(`INSERT INTO demo_seed_records (table_name, record_id)
    VALUES ('hse_inspection_items', ?) ON CONFLICT DO NOTHING`, recordId);

  // Simulate the previous revision's Italian templates and English labels on the
  // two English FITT sites. Shared codes keep their ids; the UK-only checks are
  // removed and the old Italian scaffolding checks are inserted as seed rows.
  for (const [siteCode, assetQuery, oldTemplate, stage] of [
    ['FITT-03', { code: 'GRU-T04' }, 'it_lifting', 'lifting'],
    ['FITT-04', { code: 'PON-EST' }, 'it_scaffolding', 'scaffolding'],
    ['FITT-04', { name: 'Final handover PPE kit' }, 'it_ppe', 'ppe'],
  ]) {
    const site = await upgrade.get('SELECT id FROM sites WHERE code = ?', siteCode);
    const asset = assetQuery.code
      ? await upgrade.get('SELECT * FROM hse_assets WHERE site_id = ? AND code = ?', site.id, assetQuery.code)
      : await upgrade.get('SELECT * FROM hse_assets WHERE site_id = ? AND name = ?', site.id, assetQuery.name);
    assert.ok(asset, `${siteCode}: asset fixture`);
    await upgrade.run('UPDATE hse_assets SET template_code = ? WHERE id = ?', oldTemplate, asset.id);
    const inspection = await upgrade.get('SELECT * FROM hse_inspections WHERE asset_id = ?', asset.id);
    assert.ok(inspection, `${siteCode}: inspection fixture`);
    const currentRows = await upgrade.all('SELECT * FROM hse_inspection_items WHERE inspection_id = ? ORDER BY position', inspection.id);
    const byCode = new Map(currentRows.map(row => [row.item_code, row]));
    if (stage === 'scaffolding') {
      for (const code of scaffoldCurrent.items.map(item => item.code).filter(code => !scaffoldOld.includes(code))) {
        const row = byCode.get(code);
        assert.ok(row, `current-only scaffolding item ${code}`);
        await upgrade.run('DELETE FROM hse_inspection_items WHERE id = ?', row.id);
        await upgrade.run("DELETE FROM demo_seed_records WHERE table_name = 'hse_inspection_items' AND record_id = ?", row.id);
      }
      for (const [position, code] of scaffoldOld.entries()) {
        const existing = byCode.get(code);
        const result = code === 'uprights' ? ['not_ok', 'Two bent standards.']
          : code === 'anchors' ? ['not_ok', 'Loose ties on two bays.'] : ['ok', null];
        if (existing) {
          await upgrade.run(`UPDATE hse_inspection_items SET label = ?, result = ?, note = ?, position = ? WHERE id = ?`,
            OLD_CHECKLIST_LABELS.scaffolding[code], result[0], result[1], position, existing.id);
        } else {
          const recordId = `old-${siteCode}-scaffolding-${code}`;
          await upgrade.run(`INSERT INTO hse_inspection_items (id, inspection_id, item_code, label, result, note, position)
            VALUES (?, ?, ?, ?, ?, ?, ?)`, recordId, inspection.id, code,
          OLD_CHECKLIST_LABELS.scaffolding[code], result[0], result[1], position);
          await insertLedger(upgrade, recordId);
        }
      }
    } else {
      for (const [position, row] of currentRows.entries()) {
        await upgrade.run('UPDATE hse_inspection_items SET label = ?, position = ? WHERE id = ?',
          OLD_CHECKLIST_LABELS[stage][row.item_code], position, row.id);
      }
    }
  }

  // A person's own row on the inspection is not seed-owned and must survive.
  const scaffoldSite = await upgrade.get("SELECT id FROM sites WHERE code = 'FITT-04'");
  const scaffoldAsset = await upgrade.get("SELECT * FROM hse_assets WHERE site_id = ? AND code = 'PON-EST'", scaffoldSite.id);
  const scaffoldInspection = await upgrade.get('SELECT * FROM hse_inspections WHERE asset_id = ?', scaffoldAsset.id);
  const userItem = {
    id: 'user-added-inspection-check',
    item_code: 'site_extra_check',
    label: 'User added site check',
    result: 'not_ok',
    note: 'Added on site, outside the seed.',
    position: 10,
  };
  const insertUserItem = db => db.run(`INSERT INTO hse_inspection_items (id, inspection_id, item_code, label, result, note, position)
    VALUES (?, ?, ?, ?, ?, ?, ?)`, userItem.id, scaffoldInspection.id, userItem.item_code,
  userItem.label, userItem.result, userItem.note, userItem.position);
  await insertUserItem(upgrade);
  await insertUserItem(fresh);

  await withDemoEnvironment(() => demo.apply(upgrade));

  const currentScaffold = await upgrade.all(`SELECT * FROM hse_inspection_items
    WHERE inspection_id = ? AND id <> ? ORDER BY position`, scaffoldInspection.id, userItem.id);
  assert.deepEqual(currentScaffold.map(row => row.item_code), scaffoldCurrent.items.map(item => item.code),
    'only current UK scaffolding checks remain');
  assert.deepEqual(currentScaffold.map(row => row.position), scaffoldCurrent.items.map((_, index) => index));
  assert.deepEqual(currentScaffold.map(row => row.label), scaffoldCurrent.items.map(item => item.label));
  assert.deepEqual(currentScaffold.filter(row => row.result === 'not_ok').map(row => [row.item_code, row.note]), [
    ['uprights', 'Two bent standards.'],
    ['ties', 'Loose ties on two bays.'],
  ]);
  for (const stale of ['anchors', 'guardrails', 'toe_boards']) {
    assert.equal(Number((await upgrade.get(`SELECT COUNT(*) AS count FROM hse_inspection_items
      WHERE inspection_id = ? AND item_code = ?`, scaffoldInspection.id, stale)).count), 0, `${stale} must be gone`);
  }
  assert.equal(Number((await upgrade.get(`SELECT COUNT(*) AS count FROM demo_seed_records
    WHERE table_name = 'hse_inspection_items' AND record_id = ?`, userItem.id)).count), 0,
  'the user row stays outside the seed ledger');
  const preserved = await upgrade.get('SELECT * FROM hse_inspection_items WHERE id = ?', userItem.id);
  assert.deepEqual([preserved.item_code, preserved.label, preserved.result, preserved.note, preserved.position],
    [userItem.item_code, userItem.label, userItem.result, userItem.note, userItem.position]);

  for (const [templateCode, assetQuery] of [
    ['uk_lifting', "code = 'GRU-T04' AND site_id = (SELECT id FROM sites WHERE code = 'FITT-03')"],
    ['uk_ppe', "name = 'Final handover PPE kit' AND site_id = (SELECT id FROM sites WHERE code = 'FITT-04')"],
  ]) {
    const asset = await upgrade.get(`SELECT id, template_code FROM hse_assets WHERE ${assetQuery}`);
    assert.equal(asset.template_code, templateCode);
    const inspection = await upgrade.get('SELECT id FROM hse_inspections WHERE asset_id = ?', asset.id);
    const rows = await upgrade.all('SELECT item_code, label, position FROM hse_inspection_items WHERE inspection_id = ? ORDER BY position', inspection.id);
    const template = findTemplate(templateCode);
    assert.deepEqual(rows.map(row => [row.item_code, row.label, row.position]),
      template.items.map((item, position) => [item.code, item.label, position]));
  }
  assert.deepEqual(await seedSnapshot(upgrade), await seedSnapshot(fresh),
    'upgraded checklist fixture differs from a fresh rebuild');
  const settled = await seedSnapshot(upgrade);
  await withDemoEnvironment(() => demo.apply(upgrade));
  assert.deepEqual(await seedSnapshot(upgrade), settled, 'reapply changed the cleaned inspection items');
});
