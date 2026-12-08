import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { demoReferenceDay } from '../server/demo-reference-day.mjs';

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
// demo runs in December. The check below is a translation invariant, not a list of
// known-good groups: build the dataset once at each seed's anchor day and once with
// DEMO_REFERENCE_DAY set, then require every date-like value in the second build to
// equal its anchor value plus the same number of whole days. Any fixture group that
// is left behind fails by name, so a group added later cannot be forgotten.
const DAY_MS = 86_400_000;
const DATE_STRING = /^\d{4}-\d{2}-\d{2}(?:[T ].*)?$/;

// Records that must stay on their literal day regardless of the reference day. Each
// entry is a path in the scanned structures plus the reason it is exempt.
const FIXED_DATES = [
  // None of the plan, media-plan or Northline dataset fixtures is exempt: every date
  // in them is story content and must travel with the reference day. The fixed demo
  // clock (`at`, 2026-11-01T08:00:00.000Z) and the C03 night rows pinned by the C03
  // browser regression are apply-time SQL, outside the structures scanned here.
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
  for (const seed of ['demo', 'north']) {
    const before = dateLeaves(anchor[seed], seed);
    const after = dateLeaves(moved[seed], seed);
    assert.equal(after.length, before.length, `${seed}: the shifted build has a different number of dates`);
    before.forEach((leaf, index) => {
      const shifted = after[index];
      assert.equal(shifted.path, leaf.path, `${seed}: date paths differ between builds`);
      if (FIXED_DATES.some(entry => entry.path === leaf.path)) return;
      const expected = shiftStamp(leaf.value, deltas[seed]);
      if (shifted.value !== expected) problems.push(`${leaf.path}: ${leaf.value} -> ${shifted.value}, expected ${expected}`);
    });
  }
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
