// KPI catalogue: a KPI is a definition with a grain, a numerator and a
// denominator — not a hardcoded column. Everything is computed from the progress
// model that already exists (site_progress_items, weighted steps, planned hours),
// over an explicit perimeter, and every result carries its coverage so a number
// can be judged instead of trusted.

import { randomUUID } from 'node:crypto';
import { RepositoryError, requireRole } from './repository.mjs';
import { requireModule } from './module-access.mjs';
import { effectiveProgressSql } from './site-progress.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GRAINS = ['site', 'section', 'wbs'];
const NUMERATORS = ['ev_hours', 'pv_hours', 'bac_hours', 'ac_hours', 'progress_weighted', 'items_without_hours'];
const DENOMINATORS = ['bac_hours', 'pv_hours', 'ac_hours', 'none'];
const WRITE_ROLES = ['owner', 'editor'];

const invalid = (message) => new RepositoryError(400, message, 'VALIDATION_ERROR');
const fail = (status, message, code) => { throw new RepositoryError(status, message, code); };

function validId(value, field) {
  if (typeof value !== 'string' || !uuid.test(value)) throw invalid(`Invalid ${field}.`);
  return value.toLowerCase();
}

function text(value, field, { max = 200 } = {}) {
  if (typeof value !== 'string' || !value.trim()) throw invalid(`${field} is required.`);
  const trimmed = value.trim();
  if (trimmed.length > max) throw invalid(`${field} is too long.`);
  return trimmed;
}

const round = (value) => value == null ? null : Number(Number(value).toFixed(2));

export async function createKpiDefinition(db, input = {}, user) {
  const site = validId(input.site_id, 'site_id');
  const code = text(input.code, 'code', { max: 40 }).toUpperCase();
  const name = text(input.name, 'name');
  const grain = text(input.grain, 'grain', { max: 20 });
  const numerator = text(input.numerator, 'numerator', { max: 40 });
  const denominator = text(input.denominator, 'denominator', { max: 40 });
  if (!GRAINS.includes(grain)) throw invalid('Unknown grain.');
  if (!NUMERATORS.includes(numerator)) throw invalid('Unknown numerator.');
  if (!DENOMINATORS.includes(denominator)) throw invalid('Unknown denominator.');
  if (numerator === denominator) throw invalid('A KPI cannot divide a value by itself.');
  return db.transaction(async tx => {
    await requireRole(tx, site, user, WRITE_ROLES);
    const clash = await tx.get('SELECT id FROM kpi_definitions WHERE site_id = ? AND code = ?', site, code);
    if (clash) fail(409, 'A KPI with this code already exists for the site.', 'KPI_EXISTS');
    const id = randomUUID();
    await tx.run(`INSERT INTO kpi_definitions
      (id, site_id, code, name, grain, numerator, denominator, description, active, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ${'TRUE'}, ?, ?)`,
    id, site, code, name, grain, numerator, denominator,
    input.description == null ? null : text(input.description, 'description', { max: 500 }),
    user.id, new Date().toISOString());
    return { id, site_id: site, code, name, grain, numerator, denominator, active: true };
  });
}

export async function listKpiDefinitions(db, { siteId } = {}, user) {
  const site = validId(siteId, 'site_id');
  await requireRole(db, site, user, ['owner', 'editor', 'verifier', 'viewer']);
  const rows = await db.all(
    `SELECT id, code, name, grain, numerator, denominator, description, active, created_at
       FROM kpi_definitions WHERE site_id = ? ORDER BY code`, site);
  return rows.map(row => ({ ...row, active: row.active === 1 || row.active === true }));
}

export async function getKpiDefinition(db, { siteId, code } = {}, user) {
  const site = validId(siteId, 'site_id');
  await requireRole(db, site, user, ['owner', 'editor', 'verifier', 'viewer']);
  const key = text(code, 'code', { max: 40 }).toUpperCase();
  const row = await db.get(
    `SELECT id, code, name, grain, numerator, denominator, description, active, created_at
       FROM kpi_definitions WHERE site_id = ? AND code = ?`, site, key);
  if (!row) fail(404, 'Unknown KPI definition.', 'KPI_NOT_FOUND');
  return { ...row, active: row.active === 1 || row.active === true };
}

// The numeric building blocks, computed on one explicit perimeter of progress
// items. Every branch is a NULL when it cannot be computed, never a zero that
// looks like a real answer.
async function buildingBlocks(db, { siteId, itemIds }) {
  if (!Array.isArray(itemIds) || !itemIds.length) {
    throw invalid('A perimeter of progress items is required: it is never implicit.');
  }
  const ids = itemIds.map(id => validId(id, 'progress_item_id'));
  if (new Set(ids).size !== ids.length) fail(400, 'The perimeter contains a duplicated item.', 'DUPLICATE_PERIMETER');
  const placeholders = ids.map(() => '?').join(', ');
  // A perimeter that names an item which does not exist, or belongs to another
  // site, must fail instead of being quietly narrowed: a coverage computed on a
  // subset of what the caller asked for is a different statement.
  const known = await db.all(
    `SELECT id FROM site_progress_items WHERE site_id = ? AND id IN (${placeholders})`, siteId, ...ids);
  if (known.length !== ids.length) {
    const found = new Set(known.map(row => String(row.id).toLowerCase()));
    const missing = ids.filter(id => !found.has(id));
    fail(400, `The perimeter names ${missing.length} item(s) that do not belong to this site.`, 'PERIMETER_INVALID');
  }
  const row = await db.get(`WITH items AS (
      SELECT s.id, COALESCE(s.planned_hours, w.planned_hours) AS hours,
        ${effectiveProgressSql} AS actual, s.planned_progress_pct AS planned
      FROM site_progress_items s
      LEFT JOIN project_structure w ON w.id = s.wbs_id AND w.site_id = s.site_id
      WHERE s.site_id = ? AND s.id IN (${placeholders})
    ) SELECT COUNT(*) AS items_total,
      SUM(CASE WHEN hours IS NULL OR hours <= 0 THEN 1 ELSE 0 END) AS items_without_hours,
      SUM(CASE WHEN hours IS NULL OR hours <= 0 THEN NULL ELSE hours END) AS bac_hours,
      SUM(CASE WHEN hours IS NULL OR hours <= 0 OR actual IS NULL THEN NULL ELSE hours * actual / 100.0 END) AS ev_hours,
      SUM(CASE WHEN hours IS NULL OR hours <= 0 OR planned IS NULL THEN NULL ELSE hours * planned / 100.0 END) AS pv_hours,
      SUM(CASE WHEN actual IS NULL THEN 1 ELSE 0 END) AS items_without_progress,
      SUM(CASE WHEN hours IS NULL OR hours <= 0 OR actual IS NULL THEN 0 ELSE 1 END) AS items_usable,
      SUM(CASE WHEN hours IS NULL THEN 1 ELSE 0 END) AS items_hours_missing,
      SUM(CASE WHEN hours IS NOT NULL AND hours <= 0 THEN 1 ELSE 0 END) AS items_hours_zero
    FROM items`, siteId, ...ids);
  const bookings = await db.get(`SELECT COALESCE(SUM(b.hours), 0) AS hours FROM time_bookings b
    WHERE b.site_id = ? AND b.site_progress_item_id IN (${placeholders})`, siteId, ...ids);
  // A perimeter whose items exist but carry no positive hours has a real BAC of
  // zero, not an unknown one; EV and PV stay null because no observation is usable.
  const itemsTotal = Number(row?.items_total ?? 0);
  const hoursZero = Number(row?.items_hours_zero ?? 0);
  // A perimeter where every item lacks planned hours is unknown, not zero. Only an
  // explicit zero on an existing item makes BAC a real zero.
  const bac = row?.bac_hours != null ? Number(row.bac_hours)
    : (hoursZero > 0 ? 0 : null);
  const ev = row?.ev_hours == null ? null : Number(row.ev_hours);
  const pv = row?.pv_hours == null ? null : Number(row.pv_hours);
  const ac = Number(bookings?.hours ?? 0);
  return {
    ev_hours: ev, pv_hours: pv, bac_hours: bac, ac_hours: ac,
    // Hour-weighted progress of the perimeter: the same number the schedule uses.
    progress_weighted: bac && bac > 0 && ev != null ? (ev / bac) * 100 : null,
    items_without_hours: Number(row?.items_without_hours ?? 0),
    items_total: Number(row?.items_total ?? 0),
    items_without_progress: Number(row?.items_without_progress ?? 0),
    items_usable: Number(row?.items_usable ?? 0),
    items_hours_missing: Number(row?.items_hours_missing ?? 0),
    items_hours_zero: hoursZero,
  };
}

export async function computeKpi(db, { siteId, code, itemIds } = {}, user) {
  const site = validId(siteId, 'site_id');
  await requireRole(db, site, user, ['owner', 'editor', 'verifier', 'viewer']);
  // The same module rights as the handlers that own this data: progress holds the
  // percentages and planned hours, bookings and workforce names hold the hours worked.
  await requireModule(db, site, user, 'progress');
  const key = text(code, 'code', { max: 40 }).toUpperCase();
  const definition = await db.get(
    'SELECT id, code, name, grain, numerator, denominator, active FROM kpi_definitions WHERE site_id = ? AND code = ?',
    site, key);
  if (!definition) fail(404, 'Unknown KPI definition.', 'KPI_NOT_FOUND');
  if (!(definition.active === 1 || definition.active === true)) {
    fail(409, 'The KPI definition is inactive.', 'KPI_INACTIVE');
  }

  if (definition.numerator === 'ac_hours' || definition.denominator === 'ac_hours') {
    await requireModule(db, site, user, 'bookings');
    await requireModule(db, site, user, 'workforce_names');
  }

  const blocks = await buildingBlocks(db, { siteId: site, itemIds });
  const numerator = blocks[definition.numerator];
  const denominator = definition.denominator === 'none' ? null : blocks[definition.denominator];

  let value = null;
  // Report every blocking condition, not only the first one found: a perimeter can
  // be uncomputable for two reasons at once, and naming one hides the other.
  const reasons = [];
  if (numerator == null) reasons.push(`NUMERATOR_UNAVAILABLE:${definition.numerator}`);
  if (definition.denominator !== 'none') {
    if (denominator == null) reasons.push(`DENOMINATOR_UNAVAILABLE:${definition.denominator}`);
    else if (Number(denominator) === 0) reasons.push('DENOMINATOR_ZERO');
  }
  if (!reasons.length) {
    value = definition.denominator === 'none'
      ? numerator
      : (Number(numerator) / Number(denominator)) * 100;
  }
  const reason = reasons.length ? reasons[0] : null;

  // Coverage: how much of the perimeter actually has usable hours and progress.
  const coverage = blocks.items_total > 0 ? blocks.items_usable / blocks.items_total : 0;

  return {
    code: definition.code, name: definition.name, grain: definition.grain,
    numerator: definition.numerator, denominator: definition.denominator,
    value: round(value), reason, reasons,
    coverage: Number(Math.max(0, Math.min(1, coverage)).toFixed(4)),
    perimeter: { items: blocks.items_total, usable: blocks.items_usable, without_hours: blocks.items_without_hours, without_progress: blocks.items_without_progress },
    blocks: { ev_hours: round(blocks.ev_hours), pv_hours: round(blocks.pv_hours), bac_hours: round(blocks.bac_hours), ac_hours: round(blocks.ac_hours), progress_weighted: round(blocks.progress_weighted) },
  };
}
