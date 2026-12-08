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
