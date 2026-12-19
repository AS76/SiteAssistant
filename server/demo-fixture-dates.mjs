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

// Public working calendars for the two Northline jurisdictions. A fixture day
// index names a working day, never a raw calendar day: a Saturday start or a
// holiday falling inside a story must not move work onto a non-working day.
// Weekends and the national public holidays of Italy and England & Wales are
// excluded. Dates are computed instead of listed so a reference day in another
// year still follows the country's calendar.
const publicHolidayCache = new Map();
const jurisdictions = new Set(['IT', 'UK']);
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

function isoDay(date) {
  return date.toISOString().slice(0, 10);
}

function validIsoDay(day) {
  if (typeof day !== 'string' || !ISO_DAY.test(day)) return false;
  const date = new Date(`${day}T12:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && isoDay(date) === day;
}

function fromIsoDay(day, offset = 0) {
  const date = new Date(`${day}T12:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return isoDay(date);
}

function weekdayOf(day) {
  return new Date(`${day}T12:00:00.000Z`).getUTCDay();
}

// Anonymous Gregorian algorithm for Easter Sunday.
function easterSunday(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function firstWeekdayOfMonth(year, month, weekday) {
  const first = `${year}-${String(month).padStart(2, '0')}-01`;
  const delta = (weekday - weekdayOf(first) + 7) % 7;
  return fromIsoDay(first, delta);
}

function lastWeekdayOfMonth(year, month, weekday) {
  const lastDate = new Date(Date.UTC(year, month, 0, 12));
  const last = isoDay(lastDate);
  const delta = (weekdayOf(last) - weekday + 7) % 7;
  return fromIsoDay(last, -delta);
}

function nextAvailableWeekday(day, holidays) {
  let current = fromIsoDay(day, 1);
  for (;;) {
    const weekday = weekdayOf(current);
    if (weekday !== 0 && weekday !== 6 && !holidays.has(current)) return current;
    current = fromIsoDay(current, 1);
  }
}

function publicHolidays(jurisdiction, year) {
  if (!jurisdictions.has(jurisdiction)) {
    throw new RangeError(`Unsupported working calendar jurisdiction: ${jurisdiction}.`);
  }
  const key = `${jurisdiction}:${year}`;
  if (publicHolidayCache.has(key)) return publicHolidayCache.get(key);
  const holidays = new Set();
  const easter = easterSunday(year);
  if (jurisdiction === 'IT') {
    for (const day of [
      `${year}-01-01`, `${year}-01-06`, fromIsoDay(easter, 1),
      `${year}-04-25`, `${year}-05-01`, `${year}-06-02`, `${year}-08-15`,
      `${year}-11-01`, `${year}-12-08`, `${year}-12-25`, `${year}-12-26`,
    ]) holidays.add(day);
  } else if (jurisdiction === 'UK') {
    // England & Wales bank holidays. A fixed-date holiday on a weekend moves to
    // the next available weekday; Christmas and Boxing Day never collide.
    const newYear = `${year}-01-01`;
    holidays.add(weekdayOf(newYear) % 6 === 0 ? nextAvailableWeekday(newYear, holidays) : newYear);
    holidays.add(fromIsoDay(easter, -2)); // Good Friday
    holidays.add(fromIsoDay(easter, 1)); // Easter Monday
    holidays.add(firstWeekdayOfMonth(year, 5, 1));
    holidays.add(lastWeekdayOfMonth(year, 5, 1));
    holidays.add(lastWeekdayOfMonth(year, 8, 1));
    const fixed = [];
    for (const day of [`${year}-12-25`, `${year}-12-26`]) {
      const weekday = weekdayOf(day);
      if (weekday === 0 || weekday === 6) fixed.push(day);
      else holidays.add(day);
    }
    for (const day of fixed) holidays.add(nextAvailableWeekday(day, holidays));
  }
  publicHolidayCache.set(key, holidays);
  return holidays;
}

export function isWorkingDay(day, jurisdiction) {
  if (!jurisdictions.has(jurisdiction)) {
    throw new RangeError(`Unsupported working calendar jurisdiction: ${jurisdiction}.`);
  }
  if (!validIsoDay(day)) return false;
  const weekday = weekdayOf(day);
  if (weekday === 0 || weekday === 6) return false;
  return !publicHolidays(jurisdiction, Number(day.slice(0, 4))).has(day);
}

export function nextWorkingDay(day, jurisdiction) {
  if (!validIsoDay(day)) throw new RangeError('Reference day must be an ISO calendar day.');
  let candidate = fromIsoDay(day, 1);
  while (!isWorkingDay(candidate, jurisdiction)) candidate = fromIsoDay(candidate, 1);
  return candidate;
}

// Offset zero is the first working day on or after the reference day, so a
// diary start shifted onto a Saturday opens on the following Monday. Larger
// offsets count working days, skipping weekends and public holidays. Every
// offset, including the registers that go beyond the diary's forty days, uses
// the same calendar instead of a separate approximation.
export function workingDayAt(referenceDay, index, jurisdiction) {
  if (!Number.isInteger(index) || index < 0) throw new RangeError('Working-day index must be a non-negative integer.');
  if (!validIsoDay(referenceDay)) throw new RangeError('Reference day must be an ISO calendar day.');
  if (!jurisdictions.has(jurisdiction)) {
    throw new RangeError(`Unsupported working calendar jurisdiction: ${jurisdiction}.`);
  }
  let day = referenceDay;
  while (!isWorkingDay(day, jurisdiction)) day = fromIsoDay(day, 1);
  for (let step = 0; step < index; step++) day = nextWorkingDay(day, jurisdiction);
  return day;
}
