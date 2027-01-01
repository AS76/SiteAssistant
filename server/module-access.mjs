import { randomUUID } from 'node:crypto';
import { DEMO_ROLE, RepositoryError, compareModuleShadowDecision, lockActorLifecycle, requireRole } from './repository.mjs';
import { withAuthMutation } from './auth-mutation-lock.mjs';

export const MODULES = Object.freeze([
  'overview', 'tasks', 'deviations', 'diary', 'progress', 'bookings', 'wbs', 'impacts',
  'tools', 'certifications', 'hse', 'sites', 'logistics', 'reporting', 'workforce_names', 'workforce_presence', 'registry', 'assets_write',
  'documents', 'quality',
]);
const alwaysAllowed = new Set(['sites', 'overview']);
const strictModules = new Set(['logistics', 'workforce_names', 'workforce_presence', 'documents', 'quality']);
// S5 (G1): capabilities outside the initial scope. The exclusion is enforced at
// the effective-grant level, after presets and stored explicit rows, so no
// preset, no per-member decision and no owner or demo role can activate an
// excluded module. Stored member_module_access rows and the underlying data
// stay in the database but remain inert, and the owner can no longer write new
// rows for the module. The mechanism is reversible by construction: removing
// the module from this set restores the previous behavior with no migration.
export const excludedModules = new Set(['hse']);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const invalid = () => { throw new RepositoryError(400, 'Invalid member module access.', 'ACCESS_INVALID'); };
const isAllowed = value => value !== false && value !== 0;
const allModules = role => role === 'owner' || role === DEMO_ROLE;
const moduleGranted = (module, value) => strictModules.has(module) ? value === true || value === 1 : isAllowed(value);

// Presets supply the defaults of members that have no explicit decision, so
// applying a preset never rewrites a member_module_access row. New sites start
// with the minimal preset (Overview, Sites, Tasks and Diary) and activate other
// modules progressively; standard remains selectable and is every module except
// the strict ones, the pre-preset default kept for existing sites by migration
// 113 when it backfills NULL rows.
const presetModules = Object.freeze({
  minimal: Object.freeze(['overview', 'sites', 'tasks', 'diary']),
  standard: Object.freeze(MODULES.filter(module => !strictModules.has(module))),
  full: MODULES,
});
export const MODULE_PRESETS = Object.freeze(Object.keys(presetModules));
export const DEFAULT_MODULE_PRESET = 'minimal';

export function presetAllows(preset, module) {
  return (presetModules[preset] ?? presetModules[DEFAULT_MODULE_PRESET]).includes(module);
}

// Effective grant of a stored row; a missing row falls back to the site preset.
const rowGranted = (row, module) => row?.allowed === null || row?.allowed === undefined
  ? presetAllows(row?.module_preset, module)
  : moduleGranted(module, row.allowed);

export async function moduleAllowed(db, siteId, user, module) {
  if (!user?.id || !MODULES.includes(module)) return false;
  // The exclusion precedes every lookup: an excluded module is denied before
  // the membership row is even read, and the shadow comparison observes
  // nothing for it.
  if (excludedModules.has(module)) return false;
  // s.* keeps a schema that predates 086 readable while the migration rolls out.
  const row = await db.get(`SELECT m.role, a.allowed, s.* FROM accessible_site_members m
    JOIN sites s ON s.id = m.site_id
    LEFT JOIN member_module_access a ON a.site_id = m.site_id AND a.user_id = m.user_id AND a.module = ?
    WHERE m.site_id = ? AND m.user_id = ?`, module, siteId.toLowerCase(), user.id);
  const legacyAllowed = Boolean(row && (allModules(row.role) || alwaysAllowed.has(module) || rowGranted(row, module)));
  // Shadow comparison only: the legacy decision above stays authoritative.
  await compareModuleShadowDecision(db, siteId.toLowerCase(), user, module, row?.role, legacyAllowed,
    shadowRoles => shadowRoles.length > 0 && (shadowRoles.some(allModules) || alwaysAllowed.has(module) || rowGranted(row, module)));
  return legacyAllowed;
}

export async function requireModule(db, siteId, user, module) {
  if (!await moduleAllowed(db, siteId, user, module)) {
    throw new RepositoryError(403, 'Module is not available.', 'MODULE_FORBIDDEN');
  }
}

export async function listModuleAccess(db, { siteId }, user) {
  if (typeof siteId !== 'string' || !uuid.test(siteId)) invalid();
  const site = siteId.toLowerCase();
  // The matrix lists every member's email and module settings, so it stays
  // owner-only: an ordinary member does not need it.
  await requireRole(db, site, user, ['owner']);
  const siteRow = await db.get('SELECT * FROM sites WHERE id = ?', site);
  const preset = siteRow?.module_preset ?? DEFAULT_MODULE_PRESET;
  const members = await db.all(`SELECT u.id AS user_id, u.email, u.name, m.role FROM accessible_site_members m
    JOIN users u ON u.id = m.user_id JOIN users requester ON requester.id = ?
    WHERE m.site_id = ? AND (NOT requester.demo_sandbox OR u.id = requester.id) ORDER BY u.id`, user.id, site);
  const rows = await db.all(`SELECT a.user_id, a.module, a.allowed FROM member_module_access a
    JOIN users requester ON requester.id = ?
    WHERE a.site_id = ? AND (NOT requester.demo_sandbox OR a.user_id = requester.id)`, user.id, site);
  return { members: members.map(member => ({ ...member, modules: Object.fromEntries(MODULES.map(module => {
    const row = rows.find(row => row.user_id === member.user_id && row.module === module);
    // Excluded modules always read false: an owner or demo bypass never
    // re-activates them, and stored rows stay inert in the display too.
    return [module, !excludedModules.has(module) && (allModules(member.role) || alwaysAllowed.has(module) ||
      (row ? moduleGranted(module, row.allowed) : presetAllows(preset, module)))];
  })) })) };
}

// A session carries only the requester's own effective modules, so the
// interface can hide the modules that member may not use without asking for the
// owner-only matrix. Nothing about another member is returned.
export async function ownModuleAccess(db, user) {
  if (!user?.id) return {};
  const rows = await db.all(`SELECT m.site_id, m.role, s.module_preset, a.module, a.allowed
    FROM accessible_site_members m
    JOIN sites s ON s.id = m.site_id
    LEFT JOIN member_module_access a ON a.site_id = m.site_id AND a.user_id = m.user_id
    WHERE m.user_id = ? ORDER BY m.site_id`, user.id);
  const bySite = new Map();
  for (const row of rows) {
    // The join returns one row per explicit decision: the preset map is built
    // once per site, then each decision is applied on top of it.
    let modules = bySite.get(row.site_id);
    if (!modules) {
      modules = Object.fromEntries(MODULES.map(module => [module,
        !excludedModules.has(module) && (allModules(row.role) || alwaysAllowed.has(module) || presetAllows(row.module_preset, module))]));
      bySite.set(row.site_id, modules);
    }
    if (row.module && !excludedModules.has(row.module)) modules[row.module] = moduleGranted(row.module, row.allowed);
  }
  return Object.fromEntries(bySite);
}

export async function saveModuleAccess(db, { siteId, memberId, module, allowed }, user) {
  if (typeof siteId !== 'string' || !uuid.test(siteId)) invalid();
  const site = siteId.toLowerCase();
  return withAuthMutation(db, async tx => {
    // The global auth-mutation boundary was acquired first (withAuthMutation);
    // the actor lifecycle lock below is defense in depth (user → site), like
    // setMember and roleMutationContext: a concurrent deactivation of the actor
    // either commits first and the post-lock role rechecks refuse, or waits
    // here and removes the grant this transaction committed.
    await lockActorLifecycle(tx, user.id);
    await requireRole(tx, site, user, ['owner']);
    // Share the site lock with role changes, so membership is stable during the upsert.
    await tx.run('UPDATE sites SET id = id WHERE id = ?', site);
    await requireRole(tx, site, user, ['owner']);
    if (typeof memberId !== 'string' || !uuid.test(memberId) || !MODULES.includes(module)
      || excludedModules.has(module) || typeof allowed !== 'boolean') invalid();
    const member = memberId.toLowerCase();
    const membership = await tx.get('SELECT role FROM accessible_site_members WHERE site_id = ? AND user_id = ?', site, member);
    if (!membership || (!allowed && (alwaysAllowed.has(module) || allModules(membership.role)))) invalid();
    const now = new Date().toISOString();
    await tx.run(`INSERT INTO member_module_access (id, site_id, user_id, module, allowed, created_at, updated_at)
      VALUES (?, ?, ?, ?, ${allowed ? 'TRUE' : 'FALSE'}, ?, ?) ON CONFLICT (site_id, user_id, module)
      DO UPDATE SET allowed = excluded.allowed, updated_at = excluded.updated_at`,
    randomUUID(), site, member, module, now, now);
    return { site_id: site, user_id: member, module, allowed };
  });
}
