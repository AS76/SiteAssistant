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
