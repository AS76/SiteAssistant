// One pass that moves every literal date fixture with the demo reference day.
//
// The fixtures describe the same story whatever day the demo is shown on: only the
// calendar days move. A fixture group that keeps literal dates while
// the site windows move is therefore a defect — a shipment still expected in
// November looks weeks late when the demo runs in December. Rather than shift one
// group at a time (and miss the next one), each seed walks its whole fixture set
// here and every ISO day or ISO datetime string is translated by the same delta.
//
// Identifiers are deliberately not touched: workDayKey, diaryKey and every id()
// hash are computed from legacyWorkingDate on purpose, so that a re-apply updates
// the same rows instead of inserting new ones.
const ISO_DATE = /^(\d{4}-\d{2}-\d{2})([T ].*)?$/;

function shiftIsoDay(day, delta) {
  const parsed = new Date(`${day}T12:00:00.000Z`);
  // Reject impossible days (for example 2026-02-30, which Date rolls forward).
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day) return day;
  parsed.setUTCDate(parsed.getUTCDate() + delta);
  return parsed.toISOString().slice(0, 10);
}

function shiftValue(value, delta, seen) {
  if (typeof value === 'string') {
    const match = ISO_DATE.exec(value);
    if (!match) return value;
    return `${shiftIsoDay(match[1], delta)}${match[2] ?? ''}`;
  }
  if (!Array.isArray(value) && (value === null || typeof value !== 'object')) return value;
  // An aliased subtree would otherwise be shifted once per reference to it.
  if (seen.has(value)) return value;
  seen.add(value);
  for (const key of Object.keys(value)) value[key] = shiftValue(value[key], delta, seen);
  return value;
}

// Mutates the fixture constants in place and returns them. Zero delta is a
// guaranteed no-op, so the seeded dataset is byte-identical with the env unset.
export function shiftFixtureDates(datasets, delta) {
  if (!delta) return datasets;
  const seen = new WeakSet();
  for (const dataset of datasets) shiftValue(dataset, delta, seen);
  return datasets;
}
