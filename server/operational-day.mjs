function time(value) {
  if (typeof value !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) {
    throw Object.assign(new RangeError('Time must be a valid HH:MM value.'), { code: 'VALIDATION_ERROR' });
  }
  return value;
}

function localFormatter(timeZone) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone, calendar: 'iso8601', numberingSystem: 'latn',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
}

function localParts(instant, formatter) {
  const date = new Date(instant);
  if (!Number.isFinite(date.getTime())) {
    throw Object.assign(new RangeError('Invalid instant.'), { code: 'VALIDATION_ERROR' });
  }
  const parts = Object.fromEntries(formatter.formatToParts(date).map(part => [part.type, part.value]));
  return { date: `${parts.year.padStart(4, '0')}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

export function calendarDateFormatter(timeZone) {
  const formatter = localFormatter(timeZone);
  return instant => localParts(instant, formatter).date;
}

const DAY_MS = 86_400_000;

// The UTC instant at which a local calendar day begins in a time zone. Most days begin
// at local midnight; when a daylight-saving change removes midnight (the clock jumps
// from 23:59 to 01:00), the first instant that exists on that day is returned, so the
// declared day is never shortened and the boundary never oscillates.
export function calendarDayStart(day, timeZone = 'UTC') {
  const target = Date.parse(`${day}T00:00:00.000Z`);
  // The pattern alone accepts impossible days: the round-trip check keeps February 30 from
  // silently becoming March 2.
  if (!Number.isFinite(target) || new Date(target).toISOString().slice(0, 10) !== day) return NaN;
  let formatter;
  try { formatter = localFormatter(timeZone); } catch { return NaN; }
  const wallAt = instant => {
    const parts = localParts(instant, formatter);
    return Date.parse(`${parts.date}T${parts.time}:00.000Z`);
  };
  const offsetAt = instant => wallAt(instant) - instant;
  // A zone changes offset at most once in a day, so the offsets 24 hours before and
  // after the target bracket every candidate midnight.
  const before = offsetAt(target - DAY_MS);
  const after = offsetAt(target + DAY_MS);
  if (!Number.isFinite(before) || !Number.isFinite(after)) return NaN;
  const candidates = [...new Set([target - before, target - after])].sort((left, right) => left - right);
  for (const instant of candidates) {
    const wall = wallAt(instant);
    if (Number.isFinite(wall) && wall >= target) return instant;
  }
  // Unreachable for the zones the platform knows: no candidate reaches the declared day,
  // so the later one is the closest safe boundary.
  return candidates[candidates.length - 1];
}

// Weeks start on Monday, the convention the dashboard already uses.
export function weekStart(day) {
  const date = new Date(`${day}T00:00:00Z`);
  const offset = (date.getUTCDay() + 6) % 7;
  date.setUTCDate(date.getUTCDate() - offset);
  return date.toISOString().slice(0, 10);
}

export function calendarDayAge(eventDay, today) {
  return (Date.parse(today) - Date.parse(eventDay)) / 86_400_000;
}

export function operationalDate(instant, { timeZone = 'Europe/Rome', cutoff = '06:00', dayStart = cutoff } = {}) {
  time(dayStart);
  const local = localParts(instant, localFormatter(timeZone));
  if (local.time >= dayStart) return local.date;
  // Subtract a calendar day, not 24 hours from the instant: DST days vary in length.
  const previous = new Date(`${local.date}T12:00:00.000Z`);
  previous.setUTCDate(previous.getUTCDate() - 1);
  return previous.toISOString().slice(0, 10);
}

export function shiftOf(instant, { timeZone = 'Europe/Rome', dayStart = '06:00', nightStart = '18:00' } = {}) {
  return shiftForLocalTime(localParts(instant, localFormatter(timeZone)).time, { dayStart, nightStart });
}

export function shiftForLocalTime(clock, { dayStart = '06:00', nightStart = '18:00' } = {}) {
  time(clock);
  time(dayStart);
  time(nightStart);
  const day = dayStart <= nightStart
    ? clock >= dayStart && clock < nightStart
    : clock >= dayStart || clock < nightStart;
  return day ? 'day' : 'night';
}

export function crossesMidnight(startHHMM, endHHMM) {
  return time(endHHMM) <= time(startHHMM);
}
