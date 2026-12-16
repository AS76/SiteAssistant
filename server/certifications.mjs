import { appendAuditEvent } from './audit.mjs';
import { requireModule } from './module-access.mjs';
import { randomUUID } from 'node:crypto';
import { EDIT_ROLES, WRITE_ROLES, RepositoryError, requireRole, getSite } from './repository.mjs';

// Personnel fitness records: who is allowed on site, with which qualification, until when.
//
// H3-6d: the structured medical certification category is excluded from the
// initial release. The database still holds legacy 'medical' rows (migration
// 114 refuses new writes with that value, without touching existing rows), but
// the API never returns them: the lists and the reminders exclude them and a
// direct read or write on one answers an opaque CERT_NOT_FOUND.
export const CERT_CATEGORIES = ['qualification', 'training', 'other'];
export const CERT_STATUSES = ['expired', 'expiring', 'valid', 'no_expiry'];
// Categories that predate the H3-6d exclusion. Rows with these values stay in
// the database unchanged; they are hidden from every read path and never
// mutated through the API. Internal constants, so the filter is spelled as SQL
// literals shared verbatim by both drivers.
const HIDDEN_CATEGORY_SQL = ['medical'].map(category => `'${category}'`).join(', ');
// Reminders are read by the people who run fitness checks, not by every member.
export const CERT_REMINDER_ROLES = ['owner', 'editor', 'verifier'];
export const DEFAULT_REMINDER_DAYS = 5;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// DATE columns must reach JavaScript as plain calendar strings, never driver-decoded Dates.
const CERT_COLUMNS = `id, site_id, employee_id, category, name, issuer, CAST(issued_on AS TEXT) AS issued_on,
  CAST(expires_on AS TEXT) AS expires_on, outcome, notes, created_at, updated_at`;
const fail = (status, message, code) => { throw new RepositoryError(status, message, code); };
const invalid = message => fail(400, message, 'CERT_INVALID');

function requireUser(user) {
  if (!user?.id) fail(401, 'Authentication required.', 'UNAUTHENTICATED');
}

function object(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('Expected a JSON object.');
}

function validId(value, field) {
  if (typeof value !== 'string' || !uuid.test(value)) invalid(`${field} must be a UUID.`);
  return value.toLowerCase();
}

function validName(value) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 120) {
    invalid('name must contain between 1 and 120 characters.');
  }
  return value.trim();
}

function validCategory(value) {
  if (!CERT_CATEGORIES.includes(value)) invalid(`category must be one of ${CERT_CATEGORIES.join(', ')}.`);
  return value;
}

function optionalText(value, field, max) {
  if (value == null) return null;
  if (typeof value !== 'string' || value.length > max) invalid(`${field} must be a string of at most ${max} characters.`);
  return value.trim() || null;
}

function optionalDate(value, field) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value)
    || new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value) {
    invalid(`${field} must be a YYYY-MM-DD date.`);
  }
  return value;
}

function dayNumber(value) {
  return Math.floor(Date.parse(`${value}T00:00:00Z`) / 86400000);
}

// One window for the whole view: counters, Status column and the expiring panel
// all read the site setting. An explicit request value still wins, a missing
// setting falls back to 30 days, and 0 is a real value that switches the alerts off.
export function reminderWindow(setting, within) {
  if (within != null && within !== '') return Number(within);
  return setting == null || setting === '' ? 30 : Number(setting);
}

// Status is derived, never stored: there is nothing to re-align every night.
export function certificationStatus(expiresOn, today, within = 30) {
  if (!expiresOn) return { status: 'no_expiry', days_left: null };
  const daysLeft = dayNumber(expiresOn) - dayNumber(today);
  return { status: daysLeft < 0 ? 'expired' : daysLeft <= within ? 'expiring' : 'valid', days_left: daysLeft };
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

function withStatus(row, within, reference = today()) {
  return { ...row, ...certificationStatus(row.expires_on, reference, within) };
}

// A zero window disables the alerts altogether: a certificate expiring today is
// still "valid", not "expiring", because "expiring" means "inside the alert window".
function withWindowStatus(row, within) {
  const result = withStatus(row, within);
  return within === 0 && result.status === 'expiring' ? { ...result, status: 'valid' } : result;
}

async function certRole(db, siteId, user, roles) {
  try {
    await requireRole(db, siteId, user, roles);
  } catch (error) {
    if (error instanceof RepositoryError && error.status === 403) {
      fail(403, 'Insufficient site role for certifications.', 'CERT_FORBIDDEN');
    }
    if (error instanceof RepositoryError && error.status === 404) {
      fail(404, 'Certification site not found.', 'CERT_NOT_FOUND');
    }
    throw error;
  }
  await requireModule(db, siteId, user, 'certifications');
}

export async function listCertifications(db, { siteId, employeeId, status, category, within } = {}, user) {
  requireUser(user);
  const site = validId(siteId, 'site_id');
  if (status != null && status !== '' && !CERT_STATUSES.includes(status)) {
    invalid(`status must be one of ${CERT_STATUSES.join(', ')}.`);
  }
  if (category != null && category !== '' && !CERT_CATEGORIES.includes(category)) {
    invalid(`category must be one of ${CERT_CATEGORIES.join(', ')}.`);
  }
  const settings = await getSite(db, site);
  const window = reminderWindow(settings.certification_reminder_days, within);
  if (!Number.isInteger(window) || window < 0 || window > 365) invalid('within must be an integer between 0 and 365.');
  await certRole(db, site, user, WRITE_ROLES);
  const clauses = ['site_id = ?', 'deleted_at IS NULL', `category NOT IN (${HIDDEN_CATEGORY_SQL})`];
  const values = [site];
  if (employeeId) { clauses.push('employee_id = ?'); values.push(validId(employeeId, 'employee_id')); }
  if (category) { clauses.push('category = ?'); values.push(category); }
  const rows = await db.all(`SELECT ${CERT_COLUMNS} FROM employee_certifications WHERE ${clauses.join(' AND ')}
    ORDER BY expires_on IS NULL, expires_on, name, id`, ...values);
  return rows.map(row => withWindowStatus(row, window)).filter(row => !status || row.status === status);
}

// The same site setting drives the panel and the list. Without a configured value
// the reminders fall back to the operational default; 0 means no alerts at all.
// The lead day itself is included; expired rows are not.
export async function expiringCertifications(db, { siteId } = {}, user) {
  requireUser(user);
  const site = validId(siteId, 'site_id');
  const settings = await getSite(db, site);
  await certRole(db, site, user, CERT_REMINDER_ROLES);
  const leadDays = Number(settings.certification_reminder_days ?? DEFAULT_REMINDER_DAYS);
  if (leadDays === 0) return [];
  const rows = await db.all(`SELECT ${CERT_COLUMNS} FROM employee_certifications
    WHERE site_id = ? AND deleted_at IS NULL AND category NOT IN (${HIDDEN_CATEGORY_SQL})
      AND expires_on IS NOT NULL
    ORDER BY expires_on, name, id`, site);
  return rows.map(row => withStatus(row, leadDays)).filter(row => row.status === 'expiring');
}

export async function createCertification(db, input, user) {
  return await db.transaction(async tx => {
    requireUser(user);
    object(input);
    if ((input.siteId ?? input.site_id) == null) invalid('siteId is required.');
    if ((input.employeeId ?? input.employee_id) == null) invalid('employeeId is required.');
    const siteId = validId(input.siteId ?? input.site_id, 'site_id');
    const employeeId = validId(input.employeeId ?? input.employee_id, 'employee_id');
    const name = validName(input.name);
    const category = validCategory(input.category ?? 'other');
    const issuer = optionalText(input.issuer, 'issuer', 200);
    const issuedOn = optionalDate(input.issuedOn ?? input.issued_on, 'issued_on');
    const expiresOn = optionalDate(input.expiresOn ?? input.expires_on, 'expires_on');
    const outcome = optionalText(input.outcome, 'outcome', 500);
    const notes = optionalText(input.notes, 'notes', 2000);
    if (issuedOn && expiresOn && expiresOn < issuedOn) invalid('expires_on must not precede issued_on.');
    await certRole(tx, siteId, user, EDIT_ROLES);
    const employee = await tx.get('SELECT id FROM employees WHERE id = ? AND site_id = ?', employeeId, siteId);
    if (!employee) invalid('employee_id must belong to the site.');
    const id = randomUUID();
    const at = new Date().toISOString();
    await tx.run(`INSERT INTO employee_certifications
      (id, site_id, employee_id, category, name, issuer, issued_on, expires_on, outcome, notes, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, siteId, employeeId, category, name, issuer, issuedOn, expiresOn, outcome, notes, at, at);
    const row = await tx.get(`SELECT ${CERT_COLUMNS} FROM employee_certifications WHERE id = ? AND deleted_at IS NULL`, id);
    await appendAuditEvent(tx, { entityType: 'certification', action: 'create', after: row, actor: user.id, at });
    // The write response carries the same derived status the list will show, so
    // the client never has to re-read the row to correct it.
    const settings = await getSite(tx, siteId);
    return withWindowStatus(row, reminderWindow(settings.certification_reminder_days));
  });
}

export async function updateCertification(db, id, input, user) {
  return await db.transaction(async tx => {
    requireUser(user);
    object(input);
    // A no-op write locks the live row before reading its audit snapshot on both drivers.
    await tx.run('UPDATE employee_certifications SET id = id WHERE id = ? AND deleted_at IS NULL', validId(id, 'id'));
    const cert = await tx.get(`SELECT ${CERT_COLUMNS} FROM employee_certifications WHERE id = ? AND deleted_at IS NULL`, validId(id, 'id'));
    // A legacy row outside the active categories (the excluded structured
    // medical ones) is preserved but not exposed: reads and writes on it answer
    // the same opaque not-found as a missing row, and its data stays untouched.
    if (!cert || !CERT_CATEGORIES.includes(cert.category)) fail(404, 'Certification not found.', 'CERT_NOT_FOUND');
    await certRole(tx, cert.site_id, user, EDIT_ROLES);
    const next = { ...cert };
    if (input.name !== undefined) next.name = validName(input.name);
    if (input.category !== undefined) next.category = validCategory(input.category);
    if (input.issuer !== undefined) next.issuer = optionalText(input.issuer, 'issuer', 200);
    if (input.issuedOn !== undefined || input.issued_on !== undefined) next.issued_on = optionalDate(input.issuedOn ?? input.issued_on, 'issued_on');
    if (input.expiresOn !== undefined || input.expires_on !== undefined) next.expires_on = optionalDate(input.expiresOn ?? input.expires_on, 'expires_on');
    if (input.outcome !== undefined) next.outcome = optionalText(input.outcome, 'outcome', 500);
    if (input.notes !== undefined) next.notes = optionalText(input.notes, 'notes', 2000);
    if (next.issued_on && next.expires_on && next.expires_on < next.issued_on) invalid('expires_on must not precede issued_on.');
    await tx.run(`UPDATE employee_certifications SET category = ?, name = ?, issuer = ?, issued_on = ?,
      expires_on = ?, outcome = ?, notes = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL`,
    next.category, next.name, next.issuer, next.issued_on, next.expires_on, next.outcome, next.notes,
    new Date().toISOString(), next.id);
    const row = await tx.get(`SELECT ${CERT_COLUMNS} FROM employee_certifications WHERE id = ? AND deleted_at IS NULL`, next.id);
    await appendAuditEvent(tx, { entityType: 'certification', action: 'update', before: cert, after: row, actor: user.id });
    // The UPDATE never moves the row between sites, so the existing row's site is final.
    const settings = await getSite(tx, cert.site_id);
    return withWindowStatus(row, reminderWindow(settings.certification_reminder_days));
  });
}

export async function deleteCertification(db, id, user) {
  return await db.transaction(async tx => {
    requireUser(user);
    // A no-op write locks the live row before reading its audit snapshot on both drivers.
    await tx.run('UPDATE employee_certifications SET id = id WHERE id = ? AND deleted_at IS NULL', validId(id, 'id'));
    const cert = await tx.get(`SELECT ${CERT_COLUMNS} FROM employee_certifications WHERE id = ? AND deleted_at IS NULL`, validId(id, 'id'));
    // Same opaque boundary as updateCertification: legacy rows stay preserved
    // and untouched; only rows in the active categories can be deleted.
    if (!cert || !CERT_CATEGORIES.includes(cert.category)) fail(404, 'Certification not found.', 'CERT_NOT_FOUND');
    await certRole(tx, cert.site_id, user, EDIT_ROLES);
    const at = new Date().toISOString();
    await tx.run('UPDATE employee_certifications SET deleted_at = ? WHERE id = ?', at, cert.id);
    await appendAuditEvent(tx, { entityType: 'certification', action: 'delete', before: cert, actor: user.id, at });
    return { id: cert.id };
  });
}

// Counts for the view header: no per-employee fan-out in the client.
export async function certificationSummary(db, { siteId, within } = {}, user) {
  const rows = await listCertifications(db, { siteId, within }, user);
  const counts = { expired: 0, expiring: 0, valid: 0, no_expiry: 0 };
  for (const row of rows) counts[row.status] += 1;
  return { counts, total: rows.length };
}
