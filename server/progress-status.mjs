// Derived reading of the progress declaration evidence.
//
// A declaration is the executing side's own statement (self check). A
// verification is a decision by another person on the same declaration. This
// module does not add a third fact: it reads the declaration and its append-only
// history and says what the item's state is now, which percentage is
// consolidated, and whether the item stopped moving.
//
// Nothing here writes. There is no status column, no snapshot table and no
// "consolidated" row: the state is derived on every read from the evidence the
// declaration slice already records. The imported progress column is never
// read, used or rewritten.

import { requireModule } from './module-access.mjs';
import { memberProgressPerimeter, progressPerimeterClause } from './progress-perimeter.mjs';
import { DEMO_ROLE, RepositoryError, getSite } from './repository.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_STAGNATION_DAYS = 14;
// The roles that see the whole site. Every other role is filtered through the
// derived "own activities" perimeter, exactly as the declaration reads are.
const OMNISCOPE_ROLES = new Set(['owner', 'editor', DEMO_ROLE, 'site_manager']);

const fail = (status, message, code) => { throw new RepositoryError(status, message, code); };
const unauthenticated = () => new RepositoryError(401, 'Authentication required.', 'UNAUTHENTICATED');
const itemMissing = () => new RepositoryError(404, 'Site progress item not found.', 'SITE_PROGRESS_ITEM_NOT_FOUND');
const siteMissing = () => new RepositoryError(404, 'Site not found.', 'SITE_NOT_FOUND');

function validId(value, field) {
  if (typeof value !== 'string' || !uuid.test(value)) fail(400, `Invalid ${field}.`, 'VALIDATION_ERROR');
  return value.toLowerCase();
}

function stagnationDaysValue(value) {
  if (value === undefined) return DEFAULT_STAGNATION_DAYS;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    fail(400, 'stagnation_days must be a non-negative number.', 'VALIDATION_ERROR');
  }
  return value;
}

// The reference instant is a parameter so a caller (and a test) can evaluate the
// same evidence at a fixed clock without the answer depending on the host time.
function referenceInstant(value) {
  if (value === undefined) return new Date();
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    fail(400, 'now must be a valid instant.', 'VALIDATION_ERROR');
  }
  return date;
}

async function membershipOf(db, siteId, userId) {
  return db.get('SELECT role FROM accessible_site_members WHERE site_id = ? AND user_id = ?', siteId, userId);
}

async function requireReadAccess(db, siteId, user) {
  if (!user?.id) throw unauthenticated();
  const site = validId(siteId, 'site_id');
  await getSite(db, site);
  const membership = await membershipOf(db, site, user.id);
  // A login that is not a member of the site learns nothing about it.
  if (!membership) throw siteMissing();
  await requireModule(db, site, user, 'progress');
  return { site, membership };
}

async function perimeterAllows(db, item, user) {
  const perimeter = await memberProgressPerimeter(db, item.site_id, user.id);
  const fragment = progressPerimeterClause(perimeter.teamId);
  return Boolean(await db.get(`SELECT 1 FROM site_progress_items s
    WHERE s.id = ? AND s.site_id = ? AND ${fragment.sql}`, item.id, item.site_id, ...fragment.values));
}

// The declaration and the latest act of its history. The latest act is chosen
// by version, then instant, then event id: a redeclaration that reset the state
// to declared therefore cannot inherit an older verification, and a later
// decision on the same version is never hidden by an earlier one.
const STATUS_COLUMNS = `s.id AS site_progress_item_id,
  d.id AS declaration_id, d.site_progress_item_id AS declaration_item_id,
  d.declared_percent, d.declared_by, d.declared_at,
  d.state AS declaration_state, d.verified_percent, d.verified_by, d.verified_at,
  d.version AS declaration_version,
  e.event AS latest_event, e.at AS latest_event_at,
  e.to_percent AS latest_event_to_percent, e.actor_id AS latest_event_actor`;
const STATUS_FROM = `FROM site_progress_items s
  LEFT JOIN progress_declarations d
    ON d.site_id = s.site_id AND d.site_progress_item_id = s.id
  LEFT JOIN progress_declaration_events e ON e.id = (
    SELECT e2.id FROM progress_declaration_events e2
    WHERE e2.declaration_id = d.id
    ORDER BY e2.version DESC, e2.at DESC, e2.id DESC
    LIMIT 1
  )`;

function stateOf(row) {
  if (!row.declaration_id) return 'undeclared';
  // A retired item detaches its declaration; it is never part of an item list,
  // but the derivation stays correct if it is ever read from history.
  if (row.declaration_item_id == null) return 'detached';
  // A verification is independent only when another person signed it. The
  // reconcile path already refuses self-verification, so this guard only
  // covers a row written outside that path: such an act stays a self check.
  const independent = row.latest_event_actor != null && row.latest_event_actor !== row.declared_by;
  if (row.latest_event === 'verified' && independent) return 'verified';
  if (row.latest_event === 'rejected') return 'rejected';
  // A declaration created outside this module could miss its history: honour
  // the stored decision rather than pretending it was never taken.
  if (!row.latest_event) {
    if (row.declaration_state === 'verified') return 'verified';
    if (row.declaration_state === 'rejected') return 'rejected';
  }
  return 'declared';
}

function isStagnating(state, lastActivityAt, now, stagnationDays) {
  // No declaration means no current version to stagnate; a verification is a
  // decision that closed the item, so it never counts as stagnation.
  if (state === 'undeclared' || state === 'verified' || lastActivityAt == null) return false;
  const last = Date.parse(lastActivityAt);
  if (!Number.isFinite(last)) return false;
  return now.getTime() - last > stagnationDays * DAY_MS;
}

function publicStatus(row, { now, stagnationDays }) {
  const state = stateOf(row);
  const declaredPercent = row.declared_percent == null ? null : Number(row.declared_percent);
  // The declaration carries the verification, but its own history is the
  // evidence: if a verified decision is the latest act, read the percentage and
  // author from that event as well rather than inventing a null.
  const verifiedPercent = state !== 'verified'
    ? null
    : row.verified_percent != null
      ? Number(row.verified_percent)
      : row.latest_event_to_percent != null ? Number(row.latest_event_to_percent) : null;
  const verifiedBy = row.verified_by ?? (state === 'verified' ? row.latest_event_actor ?? null : null);
  const verifiedAt = row.verified_at ?? (state === 'verified' ? row.latest_event_at ?? null : null);
  // Consolidated percent is the verified value only when the current version is
  // verified; otherwise it is the declaration's own value. There is no value
  // without a declaration.
  const consolidatedPercent = state === 'undeclared'
    ? null
    : state === 'verified' ? verifiedPercent : declaredPercent;
  const lastActivityAt = state === 'undeclared' ? null : (row.latest_event_at ?? row.declared_at ?? null);
  return {
    site_progress_item_id: row.site_progress_item_id,
    state,
    consolidated_percent: consolidatedPercent,
    declared_percent: declaredPercent,
    verified_percent: verifiedPercent,
    declared_by: row.declared_by ?? null,
    declared_at: row.declared_at ?? null,
    verified_by: verifiedBy,
    verified_at: verifiedAt,
    version: row.declaration_version == null ? null : Number(row.declaration_version),
    last_activity_at: lastActivityAt,
    stagnating: isStagnating(state, lastActivityAt, now, stagnationDays),
    stagnation_days: stagnationDays,
  };
}

// The status of one Site Progress item. An item outside the caller's perimeter
// answers 404, not 403: its existence is not disclosed, as on the declaration
// read path.
export async function progressStatusForItem(db, itemId, user, { stagnationDays, now } = {}) {
  if (!user?.id) throw unauthenticated();
  const id = validId(itemId, 'item id');
  const days = stagnationDaysValue(stagnationDays);
  const at = referenceInstant(now);
  const item = await db.get('SELECT id, site_id FROM site_progress_items WHERE id = ?', id);
  if (!item) throw itemMissing();
  const membership = await membershipOf(db, item.site_id, user.id);
  if (!membership) throw itemMissing();
  await requireModule(db, item.site_id, user, 'progress');
  if (!OMNISCOPE_ROLES.has(membership.role) && !await perimeterAllows(db, item, user)) throw itemMissing();
  const row = await db.get(`SELECT ${STATUS_COLUMNS} ${STATUS_FROM}
    WHERE s.id = ? AND s.site_id = ?`, item.id, item.site_id);
  if (!row) throw itemMissing();
  return publicStatus(row, { now: at, stagnationDays: days });
}

// The status of every item of a site. A site-wide role reads the whole site; any
// other role reads only the items inside its derived perimeter. A non-member
// answers 404, never a site the caller cannot see.
export async function listProgressStatus(db, siteId, user, { stagnationDays, now } = {}) {
  const { site, membership } = await requireReadAccess(db, siteId, user);
  const days = stagnationDaysValue(stagnationDays);
  const at = referenceInstant(now);
  const clauses = ['s.site_id = ?'];
  const values = [site];
  if (!OMNISCOPE_ROLES.has(membership.role)) {
    const perimeter = await memberProgressPerimeter(db, site, user.id);
    const fragment = progressPerimeterClause(perimeter.teamId);
    clauses.push(fragment.sql);
    values.push(...fragment.values);
  }
  const rows = await db.all(`SELECT ${STATUS_COLUMNS} ${STATUS_FROM}
    WHERE ${clauses.join(' AND ')}
    ORDER BY s.section, s.plc_area, s.source_row, s.id`, ...values);
  return rows.map(row => publicStatus(row, { now: at, stagnationDays: days }));
}
