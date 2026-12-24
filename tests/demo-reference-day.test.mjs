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
    // The site windows stay literal, while the diary window is the working
    // window that ends on the fallback reference day: with no env the build
    // is exactly the anchor build, whose diary opens DIARY_WORKING_DAYS - 1
    // working days before the fallback day.
    const windowEnd = north.buildDataset().get('diary').filter(row => row.shift === 'day')
      .map(row => row.operational_date).sort().at(-1);
    assert.equal(windowEnd, NORTHLINE_FALLBACK);
    assert.equal(north.buildDataset().get('diary')[0].operational_date,
      workingDayOffsetForTest(NORTHLINE_FALLBACK, -39, 'IT'));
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
    // The diary window ends on the reference day (or the last working day
    // before it) and opens 39 working days earlier on the same calendar.
    assert.equal(north.buildDataset().get('diary')[0].operational_date,
      workingDayOffsetForTest('2027-01-08', -39, 'IT'));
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
    assert.equal(north.buildDataset().get('diary')[0].operational_date,
      workingDayOffsetForTest(NORTHLINE_FALLBACK, -39, 'IT'));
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
  // F-11 registry rows anchor their validity window to the site start, the
  // same literal the site windows carry, so they move with the plain delta.
  /^north\.dataset\.registry_affiliations\[\d+\]\.valid_from$/,
  /^north\.dataset\.registry_team_memberships\[\d+\]\.valid_from$/,
  /^north\.dataset\.registry_account_links\[\d+\]\.valid_from$/,
  /^north\.dataset\.registry_authority_roles\[\d+\]\.(?:valid_from|valid_to)$/,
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
const addDaysForTest = (day, delta) => shiftStamp(day, delta);
const previousWorkingDayForTest = (day, jurisdiction) => {
  let current = addDaysForTest(day, -1);
  while (!isWorkingDay(current, jurisdiction)) current = addDaysForTest(current, -1);
  return current;
};
// The seed's reference beats resolve from the last working day on or before
// the build's reference day, matching the diary window end.
const windowEndForTest = (referenceDay, jurisdiction) =>
  isWorkingDay(referenceDay, jurisdiction) ? referenceDay : previousWorkingDayForTest(referenceDay, jurisdiction);
const workingDayOffsetForTest = (day, offset, jurisdiction) => {
  if (offset >= 0) return workingDayAt(day, offset, jurisdiction);
  let current = workingDayAt(day, 0, jurisdiction);
  for (let step = 0; step < -offset; step++) current = previousWorkingDayForTest(current, jurisdiction);
  return current;
};
const workingOffsetFromTest = (referenceDay, targetDay, jurisdiction) => {
  if (targetDay === referenceDay) return 0;
  for (let offset = 1; offset <= 400; offset++) {
    const candidate = workingDayOffsetForTest(referenceDay, offset, jurisdiction);
    if (candidate === targetDay) return offset;
    if (candidate > targetDay) break;
  }
  for (let offset = 1; offset <= 400; offset++) {
    const candidate = workingDayOffsetForTest(referenceDay, -offset, jurisdiction);
    if (candidate === targetDay) return -offset;
    if (candidate < targetDay) break;
  }
  return null;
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
  handover_dossier_revisions: ['handover_dossiers', 'dossier_id'],
  handover_revision_refs: ['handover_dossier_revisions', 'revision_id'],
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

function northlineCalendars(anchor, moved, movedReference) {
  const movedById = new Map((moved.get('sites') ?? []).map(site => [site.id, site]));
  const calendars = new Map();
  for (const site of anchor.get('sites') ?? []) {
    const movedSite = movedById.get(site.id);
    assert.ok(movedSite, `${site.code}: site missing from the shifted build`);
    // The diary window is the working window that ends on the build's own
    // reference day: the anchor build ends on the fallback day, the moved one
    // on the requested reference. Both grids share the same working-day
    // indices, so a leaf at anchor index i must land on movedDays[i].
    const buildGrid = endDay => {
      // The seed's window ends on the last working day on or before the
      // reference day, so the grid end is resolved the same way here.
      let resolved = endDay;
      if (!isWorkingDay(resolved, site.jurisdiction)) {
        resolved = previousWorkingDayForTest(resolved, site.jurisdiction);
      }
      const days = [];
      for (let index = 0; index < WORKING_DAY_GRID; index++) days.push(workingDayOffsetForTest(resolved, index - (40 - 1), site.jurisdiction));
      return days;
    };
    const anchorDays = buildGrid(NORTHLINE_FALLBACK);
    const movedDays = buildGrid(movedReference);
    const indexByDay = new Map();
    for (let index = 0; index < WORKING_DAY_GRID; index++) {
      if (!indexByDay.has(anchorDays[index])) indexByDay.set(anchorDays[index], index);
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
  const calendars = northlineCalendars(anchor.north.dataset, moved.north.dataset, reference);
  // Weekly fixture dates that belong to the published Monday-to-Monday week
  // follow that week's Monday, including when the shifted working-day beat no
  // longer falls on a Monday. Reference-day promises stay on the working grid.
  const snapshotWeeks = dataset => new Map((dataset.get('weekly_commitment_snapshots') ?? [])
    .map(row => [row.site_id, row.week_start]));
  const anchorWeeks = snapshotWeeks(anchor.north.dataset);
  const movedWeeks = snapshotWeeks(moved.north.dataset);
  const frozenStatuses = new Set(['mantenuto', 'mancato', 'annullato']);
  const anchorCommitments = new Map((anchor.north.dataset.get('weekly_commitments') ?? [])
    .map(row => [row.id, row]));
  const weekAnchoredRow = (table, row) => {
    if (table === 'weekly_commitment_snapshots' || table === 'weekly_commitment_snapshot_items') return true;
    if (table === 'weekly_commitments') return frozenStatuses.has(row.status);
    if (table === 'weekly_commitment_events') {
      if (row.snapshot_id) return true;
      const commitment = anchorCommitments.get(row.commitment_id);
      return Boolean(commitment && frozenStatuses.has(commitment.status));
    }
    return false;
  };
  const referenceAnchoredRow = (table, row) => {
    if (table === 'weekly_commitments') return !frozenStatuses.has(row.status);
    if (table === 'weekly_commitment_events') {
      if (row.snapshot_id) return false;
      const commitment = anchorCommitments.get(row.commitment_id);
      return Boolean(commitment && !frozenStatuses.has(commitment.status));
    }
    return table === 'handover_dossiers' || table === 'handover_dossier_revisions'
      || table === 'handover_revision_refs';
  };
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
    if (siteId && weekAnchoredRow(table, anchorRow)) {
      const anchorWeek = anchorWeeks.get(siteId);
      const movedWeek = movedWeeks.get(siteId);
      if (anchorWeek && movedWeek) {
        expected = `${addDaysForTest(movedWeek, dayIndex(anchorDay) - dayIndex(anchorWeek))}${suffix}`;
      }
    } else if (siteId && referenceAnchoredRow(table, anchorRow)) {
      const jurisdiction = anchor.north.dataset.get('sites')
        .find(site => site.id === siteId).jurisdiction;
      // Reference-anchored rows resolve their beat from the seed's window end
      // (the last working day on or before the build's reference day), so the
      // expected value maps the anchor offset onto the moved window end.
      const offset = workingOffsetFromTest(windowEndForTest(NORTHLINE_FALLBACK, jurisdiction), anchorDay, jurisdiction);
      if (offset !== null) {
        expected = `${workingDayOffsetForTest(windowEndForTest(reference, jurisdiction), offset, jurisdiction)}${suffix}`;
      }
    } else if (table === 'assets' && column === 'warranty_end') {
      expected = expectFromBase(calendar, anchorRow.installed_on, anchorDay, suffix);
    } else if (table === 'hse_inspections' && column === 'next_due_on') {
      expected = expectFromBase(calendar, anchorRow.performed_on, anchorDay, suffix);
    } else if (table === 'correspondence' && column === 'due_date') {
      expected = expectFromBase(calendar, anchorRow.created_at.slice(0, 10), anchorDay, suffix);
    } else {
      const gridIndex = calendar.indexByDay.get(anchorDay);
      if (gridIndex !== undefined) {
        expected = `${calendar.movedDays[gridIndex]}${suffix}`;
      } else if ((table === 'diary' || table === 'attachments' || table === 'time_bookings') && column === 'created_at'
        && calendar.indexByDay.get(shiftStamp(anchorDay, -1)) !== undefined) {
        // A night-entry or booking timestamp is written the following morning:
        // its calendar day is the previous working day of the stored date.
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
      if (row.shift === 'day') assert.equal(row.created_at, `${row.operational_date}T07:00:00.000Z`);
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
        : `${booking.operational_date}T14:30:00.000Z`);
    }

    // Fixture tasks carry a due date; the shared waiver/bridge task has none.
    const tasks = await db.all('SELECT * FROM tasks WHERE site_id = ? AND due_date IS NOT NULL', site.id);
    const reviewDay = expected.jurisdiction === 'IT' ? '2026-12-07' : '2026-12-08';
    if (expected.jurisdiction === 'IT') assert.ok(tasks.some(task => task.declared_at));
    for (const task of tasks) {
      const reviewed = ['closed', 'to_verify'].includes(task.status);
      assert.equal(task.declared_at, reviewed ? `${reviewDay}T08:00:00.000Z` : null,
        `${expected.code}: declared clock for ${task.status}`);
      assert.equal(task.verified_at, task.status === 'closed' ? `${reviewDay}T15:30:00.000Z` : null,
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
