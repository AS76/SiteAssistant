import { randomUUID } from 'node:crypto';
import { appendAuditEvent } from './audit.mjs';
import { requireModule } from './module-access.mjs';
import { EDIT_ROLES, RepositoryError, getSite, requireRole } from './repository.mjs';
import { calendarDateFormatter, calendarDayStart } from './operational-day.mjs';

const fail = (status, message, code) => { throw new RepositoryError(status, message, code); };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const calendarDay = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;
const MAX_REASON = 2000;

function object(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail(400, 'Expected a JSON object.', 'VALIDATION_ERROR');
  }
}

function validId(value, field) {
  if (typeof value !== 'string' || !uuid.test(value)) fail(400, `${field} must be a UUID.`, 'VALIDATION_ERROR');
  return value.toLowerCase();
}

function text(value, field, { required = false, max = 10000 } = {}) {
  if (value === undefined || value === null) value = '';
  if (typeof value !== 'string' || value.length > max) {
    fail(400, `${field} must be a string of at most ${max} characters.`, 'VALIDATION_ERROR');
  }
  const result = value.trim();
  if (required && !result) fail(400, `${field} is required.`, 'VALIDATION_ERROR');
  return result;
}

// Due dates are calendar dates, never instants: the same YYYY-MM-DD string is
// valid in every zone and cannot move when a daylight-saving change occurs.
export function dueDateDay(value, field = 'due_date', { required = false } = {}) {
  const result = text(value, field);
  if (!result) {
    if (required) fail(400, `${field} is required.`, 'VALIDATION_ERROR');
    return null;
  }
  // The round-trip rejects impossible days such as February 30. Check the
  // parsed value first: toISOString() throws a RangeError for invalid dates.
  const parsed = Date.parse(`${result}T00:00:00.000Z`);
  if (!calendarDay.test(result) || !Number.isFinite(parsed)
      || new Date(parsed).toISOString().slice(0, 10) !== result) {
    fail(400, `${field} must be a valid YYYY-MM-DD date.`, 'VALIDATION_ERROR');
  }
  return result;
}

function addDays(day, days) {
  // Noon UTC keeps calendar arithmetic independent of the host zone; the
  // result is the declared day, not an instant that a DST change can shorten.
  const date = new Date(`${day}T12:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

// A date-only SQL value may arrive as text (SQLite, PGlite) or as a local
// midnight Date (node-postgres). Keep the declared day in both cases.
function storedDay(value) {
  if (value == null) return null;
  if (value instanceof Date) {
    const pad = number => String(number).padStart(2, '0');
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
  }
  const result = String(value);
  return calendarDay.test(result) ? result : result.slice(0, 10);
}

// The current `due_date` may be an imported instant. Its calendar day is the
// day observed in the site time zone; a value already reduced to a date is
// returned unchanged so it never acquires a zone-dependent interpretation.
export function currentDueDay(value, timeZone) {
  if (value == null) return null;
  if (typeof value === 'string' && calendarDay.test(value.trim())) return value.trim();
  const instant = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(instant.getTime())) return null;
  return calendarDateFormatter(timeZone)(instant);
}

// Store a calendar day as an instant at local noon in the site time zone. Local
// noon exists on every day, including the days a clock change removes midnight,
// and formatting the instant back in the same zone returns the same calendar day.
export function dueDateInstant(day, timeZone) {
  const start = calendarDayStart(day, timeZone);
  if (!Number.isFinite(start)) fail(400, 'due_date must be a valid calendar date.', 'VALIDATION_ERROR');
  return new Date(start + DAY_MS / 2).toISOString();
}

function dueDays(site) {
  const raw = site.deviation_due_days;
  const value = Number(raw);
  // The site setting is the only source of the reference lead time. A missing
  // or corrupt value is a configuration fault, never a silent +7 hardcode.
  if (raw == null || !Number.isInteger(value) || value < 0 || value > 365) {
    fail(500, 'The site deviation_due_days setting is invalid.', 'SITE_CONFIGURATION_INVALID');
  }
  return value;
}

// The explicit date always wins. The site setting is only the reference used
// when the operator leaves the field empty.
export async function resolveDeviationDueDate(db, siteId, explicit, { now = new Date() } = {}) {
  const site = await getSite(db, siteId);
  const day = dueDateDay(explicit);
  if (day) return day;
  return addDays(calendarDateFormatter(site.time_zone)(now), dueDays(site));
}

export async function createDeviation(db, input, user) {
  if (!user?.id) fail(401, 'Authentication required.', 'UNAUTHENTICATED');
  object(input);
  const siteId = validId(input.site_id ?? input.siteId, 'site_id');
  const title = text(input.title, 'title', { required: true, max: 2000 });
  const description = text(input.problem_description ?? input.problemDescription, 'problem_description', { max: 10000 });
  const priority = text(input.priority, 'priority', { max: 100 });
  const assignedTo = text(input.assigned_to ?? input.assignedTo, 'assigned_to', { max: 200 });
  const explicit = input.due_date ?? input.dueDate;
  return db.transaction(async tx => {
    await requireRole(tx, siteId, user, EDIT_ROLES);
    await requireModule(tx, siteId, user, 'deviations');
    const site = await getSite(tx, siteId);
    const due = dueDateDay(explicit) ?? addDays(calendarDateFormatter(site.time_zone)(new Date()), dueDays(site));
    const at = new Date().toISOString(), id = randomUUID();
    await tx.run(`INSERT INTO deviations
      (id, site_id, title, problem_description, status, priority, author, assigned_to, creation_date,
       due_date, due_date_day, created_at, workflow_status)
      VALUES (?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, 'open')`,
    id, siteId, title, description || null, priority || null, user.name ?? null, assignedTo || null,
    at, dueDateInstant(due, site.time_zone), due, at);
    const row = await tx.get('SELECT * FROM deviations WHERE id = ?', id);
    await appendAuditEvent(tx, { entityType: 'deviation', action: 'create', after: row, actor: user.id, at });
    return { ...row, due_day: due };
  });
}

function historyView(row) {
  return {
    ...row,
    id: String(row.id),
    from_date: storedDay(row.from_date),
    to_date: storedDay(row.to_date),
    authorised: row.authorised === true || row.authorised === 1,
  };
}

export async function listDeviationDueHistory(db, id, user) {
  const deviation = validId(id, 'id');
  const row = await db.get('SELECT * FROM deviations WHERE id = ?', deviation);
  if (!row) fail(404, 'Deviation not found.', 'DEVIATION_NOT_FOUND');
  await requireRole(db, row.site_id, user);
  await requireModule(db, row.site_id, user, 'deviations');
  const site = await getSite(db, row.site_id);
  const history = (await db.all(`SELECT entry.*, author.name AS author_name
    FROM deviation_due_history entry LEFT JOIN users author ON author.id = entry.author_id
    WHERE entry.deviation_id = ? ORDER BY entry.at, entry.id`, deviation)).map(historyView);
  const current = currentDueDay(row.due_date, site.time_zone);
  return {
    site_id: row.site_id,
    deviation_id: deviation,
    original_due_date: history.length ? history[0].from_date : (storedDay(row.due_date_day) ?? current),
    current_due_date: storedDay(row.due_date_day) ?? current,
    declared_completed_date: storedDay(row.declared_completed_date),
    closed_date: storedDay(row.internal_closed_date),
    source_closed_date: row.closed_date,
    history,
  };
}

export async function extendDeviationDueDate(db, id, input, user) {
  if (!user?.id) fail(401, 'Authentication required.', 'UNAUTHENTICATED');
  object(input);
  const deviation = validId(id, 'id');
  const toDate = dueDateDay(input.due_date ?? input.dueDate, 'due_date', { required: true });
  // An extension without a reason is not an extension at all: refuse, do not
  // record a phantom promise and do not move the deadline.
  const reason = text(input.reason, 'reason', { required: true, max: MAX_REASON });
  return db.transaction(async tx => {
    const found = await tx.get('SELECT * FROM deviations WHERE id = ?', deviation);
    if (!found) fail(404, 'Deviation not found.', 'DEVIATION_NOT_FOUND');
    await tx.run('UPDATE sites SET id = id WHERE id = ?', found.site_id);
    await tx.run('UPDATE deviations SET id = id WHERE id = ?', deviation);
    const before = await tx.get('SELECT * FROM deviations WHERE id = ?', deviation);
    const role = await requireRole(tx, before.site_id, user);
    await requireModule(tx, before.site_id, user, 'deviations');
    const site = await getSite(tx, before.site_id);
    const fromDate = storedDay(before.due_date_day) ?? currentDueDay(before.due_date, site.time_zone);
    // Only an owner or editor may move a deadline. Anyone else can record an
    // informal promise, which never becomes the current due date.
    const authorised = EDIT_ROLES.includes(role);
    const at = new Date().toISOString(), entryId = randomUUID();
    await tx.run(`INSERT INTO deviation_due_history
      (id, site_id, deviation_id, from_date, to_date, reason, author_id, at, authorised)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, CASE WHEN ? = 1 THEN TRUE ELSE FALSE END)`,
    entryId, before.site_id, deviation, fromDate, toDate, reason, user.id, at, authorised ? 1 : 0);
    if (authorised) {
      await tx.run('UPDATE deviations SET due_date = ?, due_date_day = ? WHERE id = ?',
        dueDateInstant(toDate, site.time_zone), toDate, deviation);
      const after = await tx.get('SELECT * FROM deviations WHERE id = ?', deviation);
      await appendAuditEvent(tx, {
        entityType: 'deviation', action: 'update', before, after, actor: user.id, at,
        note: { dueDate: { from: fromDate, to: toDate, reason } },
      });
    }
    return {
      id: entryId,
      deviation_id: deviation,
      from_date: fromDate,
      to_date: toDate,
      reason,
      author_id: user.id,
      author_name: user.name ?? null,
      at,
      authorised,
      current_due_date: authorised ? toDate : fromDate,
    };
  });
}

// Overdue days are derived on every call from the current due date and today in
// the site time zone. Both values are calendar dates, so the difference is not
// affected by the 23 or 25 hours a daylight-saving change gives a day.
export async function deviationAging(db, { siteId, id, now = new Date() } = {}, user) {
  const deviation = validId(id, 'id');
  const row = await db.get('SELECT * FROM deviations WHERE id = ?', deviation);
  if (!row) fail(404, 'Deviation not found.', 'DEVIATION_NOT_FOUND');
  if (siteId != null && validId(siteId, 'site_id') !== row.site_id) {
    fail(404, 'Deviation not found.', 'DEVIATION_NOT_FOUND');
  }
  if (user) {
    await requireRole(db, row.site_id, user);
    await requireModule(db, row.site_id, user, 'deviations');
  }
  const site = await getSite(db, row.site_id);
  const due = storedDay(row.due_date_day) ?? currentDueDay(row.due_date, site.time_zone);
  if (!due) return 0;
  const today = calendarDateFormatter(site.time_zone)(now);
  const difference = Math.round((Date.parse(today) - Date.parse(due)) / DAY_MS);
  return difference > 0 ? difference : 0;
}
