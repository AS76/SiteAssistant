import process from 'node:process';

// Accept only real ISO calendar days: the shape is checked, then the round trip
// rejects values that roll over, such as 2026-02-30 or 2026-13-01.
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

export function demoReferenceDay(fallback) {
  const value = process.env.DEMO_REFERENCE_DAY;
  if (typeof value !== 'string' || !ISO_DAY.test(value)) return fallback;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) return fallback;
  if (parsed.toISOString().slice(0, 10) !== value) return fallback;
  return value;
}
