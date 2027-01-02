import { HSE_READ_ROLES, HSE_WRITE_ROLES } from '../app/hse-permissions.mjs';
import { DEFAULT_MODULE_PRESET, MODULE_PRESETS, moduleAllowed, requireModule } from './module-access.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { calendarDateFormatter, calendarDayAge, operationalDate, shiftOf } from './operational-day.mjs';
import { ObjectStorageError, S3Storage } from './s3.mjs';
import { appendAuditEvent } from './audit.mjs';
import { validAuthorizationFingerprint } from './assistant-governance.mjs';
import { withAuthMutation } from './auth-mutation-lock.mjs';

export class RepositoryError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const fail = (status, message, code) => {
  throw new RepositoryError(status, message, code);
};

export const STATUSES = ['todo', 'in_progress', 'to_verify', 'closed', 'blocked'];
export const TASK_KINDS = ['ordinary', 'corrective'];
const transitions = {
  todo: { in_progress: 'start', blocked: 'block' },
  in_progress: { to_verify: 'submit', blocked: 'block' },
  to_verify: { closed: 'verify', blocked: 'block', in_progress: 'reject' },
  closed: { in_progress: 'reopen' },
};

function transitionAction(task, to) {
  if (task.status === 'blocked') {
    return ['todo', 'in_progress', 'to_verify'].includes(task.blocked_from)
      && to === task.blocked_from ? 'resume' : undefined;
  }
  return transitions[task.status]?.[to];
}

// Invalid UUID lookup parameters used to be simple misses with TEXT columns.
async function idLookup(read, missing) {
  try { return await read(); }
  catch (error) {
    if (error.code === '22P02') return missing;
    throw error;
  }
}

function object(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    fail(400, 'Expected a JSON object.', 'VALIDATION_ERROR');
  }
}

function text(value, field, required = false) {
  if (value === undefined || value === null) value = '';
  if (typeof value !== 'string' || value.length > 10000) {
    fail(400, `${field} must be a string of at most 10000 characters.`, 'VALIDATION_ERROR');
  }
  const result = value.trim();
  if (required && !result) fail(400, `${field} is required.`, 'VALIDATION_ERROR');
  return result;
}

function date(value, field, required = false) {
  const result = text(value, field, required);
  if (!result) return null;
  const parsed = new Date(`${result}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(result) ||
      !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== result) {
    fail(400, `${field} must be a valid YYYY-MM-DD date.`, 'VALIDATION_ERROR');
  }
  return result;
}

async function uniqueWrite(db, write, message, code) {
  try {
    return await write();
  } catch (error) {
    if (db.isUniqueViolation(error)) fail(409, message, code);
    throw error;
  }
}

const publicSite = ({ demo_sandbox, jurisdiction_code, ...site }) => ({
  ...site,
  jurisdiction: jurisdiction_code ?? site.jurisdiction,
  jurisdiction_declared: jurisdiction_code != null,
  assistant_enabled: site.assistant_enabled === true || site.assistant_enabled === 1,
});

export async function listSites(db, user) {
  const sites = await db.all(`SELECT * FROM sites ${user ? 'WHERE id IN (SELECT site_id FROM accessible_site_members WHERE user_id = ?)' : ''}
    ORDER BY created_at, id`, ...(user ? [user.id] : []));
  return sites.map(publicSite);
}

export const DEMO_ROLE = 'demo_user';
export const SITE_ROLE_KEYS = [
  'owner', 'site_manager', 'supervisor', 'hse', 'quality', 'pm',
  'contractor_admin', 'worker', 'viewer', DEMO_ROLE, 'editor', 'verifier',
];
export const EDIT_ROLES = ['owner', 'editor', DEMO_ROLE];
// Deleting destroys evidence, so the demo role is excluded.
export const DELETE_ROLES = ['owner', 'editor'];
export const REVIEW_ROLES = ['owner', 'verifier', DEMO_ROLE];
export const WRITE_ROLES = [...EDIT_ROLES, 'verifier'];
export const ROLES = [...WRITE_ROLES, 'viewer'];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function shadowProjectionAvailable(db) {
  const sqlite = db.isUniqueViolation({ errcode: 2067 });
  const row = sqlite
    ? await db.get(`SELECT (SELECT count(*) FROM main.sqlite_schema WHERE type = 'table'
        AND name IN ('site_role_assignments', 'authorization_shadow_events')) AS present`)
    : await db.get(`SELECT (SELECT count(*) FROM information_schema.tables
        WHERE table_schema = current_schema()
          AND table_name IN ('site_role_assignments', 'authorization_shadow_events')) AS present`);
  return Number(row?.present) === 2;
}

// Observational role projection only. Operational authorization always uses legacy membership.
export async function effectiveSiteRoles(db, siteId, userId, asOf = new Date().toISOString()) {
  const assignments = await db.all(`SELECT a.role FROM site_role_assignments a
    WHERE a.site_id = ? AND a.user_id = ? AND a.revoked_at IS NULL
      AND a.valid_from <= ? AND (a.valid_to IS NULL OR a.valid_to > ?)
      AND NOT EXISTS (SELECT 1 FROM site_role_assignments newer WHERE newer.supersedes_id = a.id)`,
  siteId, userId, asOf, asOf);
  return assignments.map(({ role }) => role);
}

const shadowDivergences = new Map();
const SHADOW_WINDOW_MS = 60_000;

// Writes one sanitized row per site, module, action and decision every minute.
// The shadow path is strictly observational: its failure can never change the legacy outcome.
async function compareShadowDecision(db, siteId, userId, {
  module, action, legacyRoles, legacyAllowed, shadowAllowed,
}) {
  const observe = async () => {
    // Restricted read-through adapters and pre-089 schemas have no shadow projection.
    if (typeof db.isUniqueViolation !== 'function' || !await shadowProjectionAvailable(db)) return;
    const shadowRoles = await effectiveSiteRoles(db, siteId, userId);
    const shadowDecision = shadowAllowed(shadowRoles);
    if (legacyAllowed === shadowDecision) return;
    const now = Date.now();
    for (const [key, at] of shadowDivergences) {
      if (now - at >= SHADOW_WINDOW_MS) shadowDivergences.delete(key);
    }
    const key = `${siteId}:${module}:${action}:${legacyAllowed}:${shadowDecision}`;
    if (now - (shadowDivergences.get(key) ?? -SHADOW_WINDOW_MS) < SHADOW_WINDOW_MS) return;
    shadowDivergences.set(key, now);
    try {
      await db.run(`INSERT INTO authorization_shadow_events
        (id, site_id, module, action, legacy_allowed, shadow_allowed, legacy_roles_count,
         shadow_roles_count, reason_code, observed_at)
        VALUES (?, ?, ?, ?, ${legacyAllowed ? 'TRUE' : 'FALSE'}, ${shadowDecision ? 'TRUE' : 'FALSE'}, ?, ?, ?, ?)`,
      randomUUID(), siteId, module, action, legacyRoles.length, shadowRoles.length,
      legacyAllowed ? 'LEGACY_ALLOWED_SHADOW_DENIED' : 'LEGACY_DENIED_SHADOW_ALLOWED',
      new Date(now).toISOString());
    } catch (error) {
      shadowDivergences.delete(key);
      throw error;
    }
  };
  try {
    // Inside a transaction a failed statement aborts the whole transaction on
    // PostgreSQL, so the optional shadow work is isolated with a savepoint.
    if (typeof db.savepoint === 'function') await db.savepoint('authorization_shadow', observe);
    else await observe();
  } catch {
    // Shadow persistence is observational: never leak data or change the legacy decision.
    console.error('Authorization shadow comparison failed.');
  }
}

function roleDecisionAction(roles) {
  if (roles.length === 1 && roles[0] === 'owner') return 'manage';
  if (roles === EDIT_ROLES || roles === WRITE_ROLES) return 'write';
  if (roles === REVIEW_ROLES) return 'verify';
  if (roles === DELETE_ROLES) return 'delete';
  return 'read';
}

export async function compareModuleShadowDecision(db, siteId, user, module, legacyRole, legacyAllowed, shadowAllowed) {
  await compareShadowDecision(db, siteId, user.id, {
    module, action: 'read', legacyRoles: legacyRole ? [legacyRole] : [], legacyAllowed, shadowAllowed,
  });
}

// Serialize an access-granting or authority mutation with the actor's account
// lifecycle, behind the global auth-mutation boundary. `deactivateAccount`
// takes this user-row lock and only then its site row locks, so every mutation
// transaction must acquire the actor row lock before any site row lock: the
// two transactions then serialize instead of deadlocking, and the post-lock
// role rechecks see whichever one committed first. This is defense in depth:
// the boundary (server/auth-mutation-lock.mjs) already serialized the
// transaction, and these row locks guard the same invariants if the boundary
// is ever bypassed. Read-only `requireRole` checks must never take this lock —
// it would turn reads into write locks. Returns the locked row (undefined when
// the account does not exist) with its current `disabled_at`, `restricted_at`
// and `demo_sandbox` classification.
export async function lockActorLifecycle(tx, actorId) {
  return tx.get('UPDATE users SET id = id WHERE id = ? RETURNING id, disabled_at, restricted_at, demo_sandbox', actorId);
}

// A malformed identifier can never name a site. The role gate answers it with
// the same 404 as a site that does not exist, before any shadow observation.
const notAnId = Symbol('not-an-id');

export async function requireRole(db, siteId, user, roles = ROLES) {
  // The visible membership row is the only gate, and the site is never probed
  // first: a caller with no visible membership gets the same 404 as for a site
  // that does not exist, so a non-member cannot tell the two apart. A member
  // whose role is not allowed keeps the 403, because the site is already known
  // to them.
  const member = await idLookup(() => db.get('SELECT role FROM accessible_site_members WHERE site_id = ? AND user_id = ?', siteId, user.id), notAnId);
  const known = member !== notAnId;
  const legacyAllowed = Boolean(known && member && roles.includes(member.role));
  // Same lookups and same silent outcome for a missing site and for a
  // non-member; only a divergence (assignment without membership) is recorded.
  if (known) {
    await compareShadowDecision(db, siteId, user.id, {
      module: 'site', action: roleDecisionAction(roles), legacyRoles: member ? [member.role] : [],
      legacyAllowed, shadowAllowed: shadowRoles => shadowRoles.some(role => roles.includes(role)),
    });
  }
  if (!known || !member) fail(404, 'Site not found.', 'SITE_NOT_FOUND');
  if (!legacyAllowed) fail(403, 'Insufficient site role.', 'FORBIDDEN');
  return member.role;
}

export async function listMembers(db, siteId, user) {
  await requireRole(db, siteId, user, ['owner']);
  return await db.all(`SELECT u.id, u.email, u.name, m.role FROM accessible_site_members m
    JOIN users u ON u.id = m.user_id WHERE m.site_id = ? ORDER BY u.id`, siteId);
}

export async function listAssignable(db, siteId, user, { forDeviation = false, forConfirmer = false } = {}) {
  await requireRole(db, siteId, user, forDeviation ? EDIT_ROLES : WRITE_ROLES);
  if (forDeviation) await requireModule(db, siteId, user, 'deviations');
  const excludeViewers = !forDeviation && !forConfirmer;
  return await db.all(`SELECT u.id AS user_id, u.name, m.role FROM accessible_site_members m
    JOIN users u ON u.id = m.user_id
    WHERE m.site_id = ? AND u.disabled_at IS NULL AND u.restricted_at IS NULL ${excludeViewers ? "AND m.role <> 'viewer'" : ''}
    ORDER BY lower(u.name), u.name, u.id`, siteId);
}

export async function setMember(db, siteId, input, user) {
  object(input);
  return await withAuthMutation(db, async tx => {
    // The global auth-mutation boundary was acquired first (withAuthMutation);
    // the actor's lifecycle row lock below is defense in depth and comes
    // before any site lock, in the same user → site order `deactivateAccount`
    // follows: a concurrent deactivation of the actor either commits first
    // (the post-lock rechecks below refuse) or waits here and revokes the
    // grant this transaction committed.
    await lockActorLifecycle(tx, user.id);
    await requireRole(tx, siteId, user, ['owner']);
    await tx.run('UPDATE sites SET id = id WHERE id = ?', siteId);
    await requireRole(tx, siteId, user, ['owner']);
    if (typeof input.user_id !== 'string' || !uuid.test(input.user_id) || (input.role !== null && !ROLES.includes(input.role))) {
      fail(400, 'A user UUID and valid role (or null for removal) are required.', 'VALIDATION_ERROR');
    }
    const userId = input.user_id.toLowerCase();
    const member = await tx.get('SELECT demo_sandbox FROM users WHERE id = ?', userId);
    if (!member) fail(404, 'User not found.', 'USER_NOT_FOUND');
    if (input.role !== null && (member.demo_sandbox || input.role === DEMO_ROLE)) {
      const site = await tx.get('SELECT demo_sandbox FROM sites WHERE id = ?', siteId);
      if (!member.demo_sandbox || !site.demo_sandbox || input.role === 'owner') {
        fail(400, 'This role cannot be assigned to the account on this site.', 'DEMO_SCOPE_INVALID');
      }
    }
    // Prevent accidental self-removal by an administrator.
    if (userId === user.id && input.role !== 'owner') fail(400, 'An owner cannot downgrade themselves.', 'VALIDATION_ERROR');
    if (input.role === null) {
      // A live removal also clears the explicit module decisions, so a later
      // re-add starts from the site preset instead of reviving stale grants.
      // The role assignments stay untouched: they are the shadow history layer.
      await tx.run('DELETE FROM member_module_access WHERE site_id = ? AND user_id = ?', siteId, userId);
      await tx.run('DELETE FROM site_members WHERE site_id = ? AND user_id = ?', siteId, userId);
    } else await tx.run(`INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)
      ON CONFLICT (site_id, user_id) DO UPDATE SET role = excluded.role`, siteId, userId, input.role);
    return { site_id: siteId, user_id: userId, role: input.role };
  });
}

function userId(value, field = 'user_id') {
  if (typeof value !== 'string' || !uuid.test(value)) fail(400, `${field} must be a UUID.`, 'VALIDATION_ERROR');
  return value.toLowerCase();
}

function timestamp(value, field, required = false) {
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) fail(400, `${field} must be a valid timestamp.`, 'VALIDATION_ERROR');
    return value.toISOString();
  }
  const result = text(value, field, required);
  if (!result) return null;
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(result);
  const dateTime = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(result);
  if (!dateOnly && !dateTime) fail(400, `${field} must be a valid ISO timestamp.`, 'VALIDATION_ERROR');
  date(result.slice(0, 10), field, true);
  const normalized = dateOnly ? `${result}T00:00:00.000Z` : result;
  const parsed = new Date(normalized);
  if (!Number.isFinite(parsed.getTime())) fail(400, `${field} must be a valid ISO timestamp.`, 'VALIDATION_ERROR');
  return parsed.toISOString();
}

function validity(input, fallback = {}) {
  const now = new Date().toISOString();
  const validFrom = timestamp(input.valid_from == null ? (fallback.valid_from ?? now) : input.valid_from, 'valid_from', true);
  const validTo = timestamp(input.valid_to == null ? (fallback.valid_to ?? null) : input.valid_to, 'valid_to');
  if (validTo && validTo < validFrom) fail(400, 'valid_to must not precede valid_from.', 'VALIDATION_ERROR');
  return { validFrom, validTo };
}

async function roleMutationContext(tx, siteId, user) {
  // Same discipline as setMember, behind the global auth-mutation boundary:
  // the actor's lifecycle row lock precedes the site lock (user → site), and
  // the post-lock rechecks see a deactivation that committed while this
  // transaction waited on the boundary.
  await lockActorLifecycle(tx, user.id);
  await requireRole(tx, siteId, user, ['owner']);
  await tx.run('UPDATE sites SET id = id WHERE id = ?', siteId);
  await requireRole(tx, siteId, user, ['owner']);
}

function validateAssignmentRole(role) {
  if (!SITE_ROLE_KEYS.includes(role)) fail(400, 'A valid role is required.', 'VALIDATION_ERROR');
  if (!ROLES.includes(role)) fail(409, 'Specialist roles are not enabled.', 'ROLE_NOT_ENABLED');
}

async function validateRoleTarget(tx, siteId, targetUserId, role) {
  const target = await tx.get('SELECT demo_sandbox FROM users WHERE id = ?', targetUserId);
  if (!target) fail(404, 'User not found.', 'USER_NOT_FOUND');
  if (target.demo_sandbox || role === DEMO_ROLE) {
    const site = await tx.get('SELECT demo_sandbox FROM sites WHERE id = ?', siteId);
    if (!target.demo_sandbox || !site.demo_sandbox || role === 'owner') {
      fail(400, 'This role cannot be assigned to the account on this site.', 'DEMO_SCOPE_INVALID');
    }
  }
}

export async function assignRole(db, siteId, input, user) {
  object(input);
  return await withAuthMutation(db, async tx => {
    await roleMutationContext(tx, siteId, user);
    validateAssignmentRole(input.role);
    const assignedUserId = userId(input.user_id);
    await validateRoleTarget(tx, siteId, assignedUserId, input.role);
    const { validFrom, validTo } = validity(input);
    const id = randomUUID(), at = new Date().toISOString();
    const row = {
      id, site_id: siteId, user_id: assignedUserId, role: input.role, valid_from: validFrom, valid_to: validTo,
      revoked_at: null, revoked_by: null, supersedes_id: null, reason: text(input.reason, 'reason') || null,
      created_at: at, created_by: user.id, updated_at: at, updated_by: user.id,
    };
    await tx.run(`INSERT INTO site_role_assignments
      (id, site_id, user_id, role, valid_from, valid_to, revoked_at, revoked_by, supersedes_id, reason,
       created_at, created_by, updated_at, updated_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ...Object.values(row));
    return row;
  });
}

function effectiveAssignment(assignment, at) {
  return !assignment.revoked_at && assignment.valid_from <= at &&
    (!assignment.valid_to || assignment.valid_to > at);
}

async function requireAnotherEffectiveOwner(tx, siteId, excludedAssignmentId, at) {
  const owner = await tx.get(`SELECT a.id FROM site_role_assignments a
    WHERE a.site_id = ? AND a.id <> ? AND a.role = 'owner' AND a.revoked_at IS NULL
      AND a.valid_from <= ? AND (a.valid_to IS NULL OR a.valid_to > ?)
      AND NOT EXISTS (SELECT 1 FROM site_role_assignments newer WHERE newer.supersedes_id = a.id)
    LIMIT 1`, siteId, excludedAssignmentId, at, at);
  if (!owner) fail(409, 'At least one effective site owner is required.', 'LAST_OWNER_REQUIRED');
}

export async function revokeRole(db, siteId, assignmentId, input = {}, user) {
  object(input);
  return await withAuthMutation(db, async tx => {
    await roleMutationContext(tx, siteId, user);
    const id = userId(assignmentId, 'assignment_id');
    const before = await tx.get('SELECT * FROM site_role_assignments WHERE id = ? AND site_id = ?', id, siteId);
    if (!before) fail(404, 'Role assignment not found.', 'ROLE_ASSIGNMENT_NOT_FOUND');
    if (before.revoked_at) fail(409, 'Role assignment is already revoked.', 'ROLE_ASSIGNMENT_REVOKED');
    const at = new Date().toISOString();
    const superseded = before.role === 'owner' &&
      await tx.get('SELECT id FROM site_role_assignments WHERE supersedes_id = ?', id);
    if (before.role === 'owner' && !superseded && effectiveAssignment(before, at)) {
      await requireAnotherEffectiveOwner(tx, siteId, id, at);
    }
    await tx.run(`UPDATE site_role_assignments SET revoked_at = ?, revoked_by = ?,
      updated_at = ?, updated_by = ? WHERE id = ?`,
      at, user.id, at, user.id, id);
    const after = await tx.get('SELECT * FROM site_role_assignments WHERE id = ?', id);
    await appendAuditEvent(tx, { entityType: 'site_role_assignment', action: 'revoke', before, after,
      actor: user.id, at, note: text(input.reason, 'reason') });
    return after;
  });
}

export async function correctAssignment(db, siteId, assignmentId, input, user) {
  object(input);
  return await withAuthMutation(db, async tx => {
    await roleMutationContext(tx, siteId, user);
    const id = userId(assignmentId, 'assignment_id');
    const original = await tx.get('SELECT * FROM site_role_assignments WHERE id = ? AND site_id = ?', id, siteId);
    if (!original) fail(404, 'Role assignment not found.', 'ROLE_ASSIGNMENT_NOT_FOUND');
    if (original.supersedes_id || await tx.get('SELECT id FROM site_role_assignments WHERE supersedes_id = ?', id)) {
      fail(409, 'Only an original, unsuperseded role assignment can be corrected.', 'ROLE_ASSIGNMENT_CORRECTION_CONFLICT');
    }
    const role = input.role ?? original.role;
    validateAssignmentRole(role);
    await validateRoleTarget(tx, siteId, original.user_id, role);
    const { validFrom, validTo } = validity(input, original);
    const correctionId = randomUUID(), at = new Date().toISOString();
    const correctionIsEffectiveOwner = role === 'owner' && validFrom <= at && (!validTo || validTo > at);
    if (original.role === 'owner' && effectiveAssignment(original, at) && !correctionIsEffectiveOwner) {
      await requireAnotherEffectiveOwner(tx, siteId, id, at);
    }
    const row = {
      id: correctionId, site_id: siteId, user_id: original.user_id, role,
      valid_from: validFrom, valid_to: validTo, revoked_at: null, revoked_by: null, supersedes_id: id,
      reason: text(input.reason, 'reason') || null, created_at: at, created_by: user.id,
      updated_at: at, updated_by: user.id,
    };
    await tx.run(`INSERT INTO site_role_assignments
      (id, site_id, user_id, role, valid_from, valid_to, revoked_at, revoked_by, supersedes_id, reason,
       created_at, created_by, updated_at, updated_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ...Object.values(row));
    return row;
  });
}

export async function setOverride(db, siteId, input, user) {
  object(input);
  return await withAuthMutation(db, async tx => {
    await roleMutationContext(tx, siteId, user);
    const targetUserId = userId(input.user_id);
    if (!await tx.get('SELECT id FROM users WHERE id = ?', targetUserId)) fail(404, 'User not found.', 'USER_NOT_FOUND');
    const permission = text(input.permission, 'permission', true);
    if (!['allow', 'deny'].includes(input.effect)) fail(400, "effect must be 'allow' or 'deny'.", 'VALIDATION_ERROR');
    const { validFrom, validTo } = validity(input);
    const id = randomUUID(), at = new Date().toISOString();
    const row = {
      id, site_id: siteId, user_id: targetUserId, permission, effect: input.effect,
      valid_from: validFrom, valid_to: validTo, revoked_at: null, revoked_by: null, supersedes_id: null,
      reason: text(input.reason, 'reason') || null, created_at: at, created_by: user.id,
      updated_at: at, updated_by: user.id,
    };
    await tx.run(`INSERT INTO site_permission_overrides
      (id, site_id, user_id, permission, effect, valid_from, valid_to, revoked_at, revoked_by,
       supersedes_id, reason, created_at, created_by, updated_at, updated_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ...Object.values(row));
    return row;
  });
}

export async function effectivePermissions(db, siteId, user, asOf = new Date().toISOString()) {
  const targetUserId = userId(typeof user === 'string' ? user : user?.id);
  const at = timestamp(asOf, 'as_of', true);
  const templates = await db.all(`SELECT t.module, t.action FROM site_role_assignments a
    JOIN role_templates t ON t.role_key = a.role AND t.allowed
    WHERE a.site_id = ? AND a.user_id = ? AND a.revoked_at IS NULL
      AND a.valid_from <= ? AND (a.valid_to IS NULL OR a.valid_to > ?)
      AND NOT EXISTS (SELECT 1 FROM site_role_assignments newer WHERE newer.supersedes_id = a.id)`,
    siteId, targetUserId, at, at);
  const permissions = new Set(templates.map(({ module, action }) => module === '*' ? action : module));
  const overrides = await db.all(`SELECT o.permission, o.effect FROM site_permission_overrides o
    WHERE o.site_id = ? AND o.user_id = ? AND o.revoked_at IS NULL
      AND o.valid_from <= ? AND (o.valid_to IS NULL OR o.valid_to > ?)
      AND NOT EXISTS (SELECT 1 FROM site_permission_overrides newer WHERE newer.supersedes_id = o.id)
    ORDER BY o.effect`, siteId, targetUserId, at, at);
  for (const override of overrides) {
    if (override.effect === 'deny') permissions.delete(override.permission);
    else permissions.add(override.permission);
  }
  return [...permissions].sort();
}

export async function getSite(db, id) {
  const site = await idLookup(() => db.get('SELECT * FROM sites WHERE id = ?', id));
  if (!site) fail(404, 'Site not found.', 'SITE_NOT_FOUND');
  return publicSite(site);
}

export function listJurisdictions(db) {
  return db.all('SELECT code, country_code, territory_code, label_it, label_en FROM jurisdictions ORDER BY code');
}

export class UnsupportedJurisdictionError extends RepositoryError {
  constructor() {
    super(400, 'Unsupported jurisdiction code. See the jurisdiction catalogue for supported codes.', 'VALIDATION_ERROR');
  }
}

async function siteJurisdiction(db, value) {
  if (typeof value !== 'string' || !await db.get('SELECT code FROM jurisdictions WHERE code = ?', value)) {
    throw new UnsupportedJurisdictionError();
  }
  return value;
}

function siteContentLanguage(value) {
  if (value !== null && !['it', 'en'].includes(value)) {
    fail(400, 'content_language must be it, en or null.', 'VALIDATION_ERROR');
  }
  return value;
}

function siteTimeZone(value) {
  const zone = text(value, 'time_zone', true);
  try {
    if (/^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)*$/.test(zone)) {
      new Intl.DateTimeFormat('en', { timeZone: zone });
      return zone;
    }
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
  }
  fail(400, 'time_zone must be a valid IANA time zone.', 'VALIDATION_ERROR');
}

function siteDayCutoff(value) {
  if (typeof value !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) {
    fail(400, 'day_cutoff_time must be a valid HH:MM time.', 'VALIDATION_ERROR');
  }
  return value;
}

// Zero is a meaningful value here: it disables the certification reminders.
function siteReminderDays(value) {
  if (!Number.isInteger(value) || value < 0 || value > 365) {
    fail(400, 'certification_reminder_days must be an integer between 0 and 365.', 'VALIDATION_ERROR');
  }
  return value;
}

// The reference lead time for a new deviation when no explicit date is given.
// Zero is meaningful: the due date is the same calendar day.
function siteDeviationDueDays(value) {
  if (!Number.isInteger(value) || value < 0 || value > 365) {
    fail(400, 'deviation_due_days must be an integer between 0 and 365.', 'VALIDATION_ERROR');
  }
  return value;
}

// Low-level site creation. Product entrypoints (the HTTP POST /api/sites path
// through createSiteForUser) must pass DEFAULT_MODULE_PRESET explicitly so new
// product sites start minimal; this function keeps 'standard' as the
// compatibility default for legacy internal and test fixtures that call it
// directly. The option is validated here and never read from `input`.
export async function createSite(db, input, { demoSandbox = false, modulePreset = 'standard' } = {}) {
  if (!MODULE_PRESETS.includes(modulePreset)) {
    fail(400, 'modulePreset must be minimal, standard or full.', 'VALIDATION_ERROR');
  }
  object(input);
  const jurisdiction = input.jurisdiction === undefined ? null : await siteJurisdiction(db, input.jurisdiction);
  const timeZone = input.time_zone === undefined ? 'Europe/Rome' : siteTimeZone(input.time_zone);
  const cutoff = input.day_cutoff_time === undefined ? '06:00' : siteDayCutoff(input.day_cutoff_time);
  const contentLanguage = input.content_language === undefined ? null : siteContentLanguage(input.content_language);
  const code = text(input.code, 'code', true);
  const name = text(input.name, 'name', true);
  const location = text(input.location, 'location');
  const start = date(input.start_date, 'start_date');
  const end = date(input.end_date, 'end_date');
  if (start && end && end < start) {
    fail(400, 'end_date must not precede start_date.', 'VALIDATION_ERROR');
  }
  const deviationDueDays = input.deviation_due_days === undefined
    ? null : siteDeviationDueDays(input.deviation_due_days);
  const id = randomUUID();
  // Omit deviation_due_days when the caller does not choose one: the migration
  // default stays the single reference value for new sites. The module preset
  // is stored explicitly instead (no NULL surprises), with the validated option
  // value: product callers pass minimal, legacy fixtures keep standard.
  // module_preset exists only from migration 086 onward: historical schemas
  // omit the column and rely on the legacy default. Detect it on the active
  // executor dialect rather than assuming the current schema.
  const hasModulePreset = db.kind === 'sqlite'
    ? Boolean(await db.get(`SELECT 1 AS present FROM pragma_table_info('sites') WHERE name = 'module_preset'`))
    : Boolean(await db.get(`SELECT 1 AS present FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'sites' AND column_name = 'module_preset'`));
  const columns = ['id', 'code', 'name', 'location', 'start_date', 'end_date', 'created_at', 'jurisdiction_code',
    'time_zone', 'day_cutoff_time', 'content_language'];
  const values = [id, code, name, location, start, end, new Date().toISOString(), jurisdiction, timeZone, cutoff,
    contentLanguage];
  if (hasModulePreset) { columns.push('module_preset'); values.push(modulePreset); }
  if (deviationDueDays !== null) { columns.push('deviation_due_days'); values.push(deviationDueDays); }
  await uniqueWrite(db, () => db.run(`
    INSERT INTO sites (${columns.join(', ')})
    VALUES (${columns.map(() => '?').join(', ')})
  `, ...values), 'Site code already exists.', 'DUPLICATE_SITE_CODE');
  if (demoSandbox) await db.run('UPDATE sites SET demo_sandbox = TRUE WHERE id = ?', id);
  return await getSite(db, id);
}

export async function createSiteForUser(db, input, user, { demoSandbox }) {
  return withAuthMutation(db, async tx => {
    // The global auth-mutation boundary was acquired first (withAuthMutation);
    // the actor's user row lock below is defense in depth: site creation and
    // account deactivation serialize, so `deactivateAccount` either commits
    // before this transaction and the post-lock recheck below refuses, or
    // waits here and its membership revocation sees the site and membership
    // this transaction creates. Without the lock, a deactivation committing
    // between the check and the membership insert missed the new rows, leaving
    // a deactivation-owned site behind that reactivation would expose again.
    const account = await lockActorLifecycle(tx, user.id);
    if (!account || account.disabled_at || account.restricted_at) fail(403, 'A site owner or demo account is required to create sites.', 'FORBIDDEN');
    const role = account.demo_sandbox ? DEMO_ROLE
      : (await tx.get("SELECT role FROM accessible_site_members WHERE user_id = ? AND role = 'owner' LIMIT 1", user.id))?.role;
    if (!role) fail(403, 'A site owner or demo account is required to create sites.', 'FORBIDDEN');
    const site = await createSite(tx, input, {
      demoSandbox: demoSandbox || role === DEMO_ROLE,
      modulePreset: DEFAULT_MODULE_PRESET,
    });
    await tx.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)', site.id, user.id, role);
    return site;
  });
}

export async function updateSite(db, id, input, user) {
  object(input);
  return await withAuthMutation(db, async tx => {
    await lockActorLifecycle(tx, user.id);
    await requireRole(tx, id, user, ['owner']);
    // Share the site lock with membership changes and serialize audit snapshots.
    await tx.run('UPDATE sites SET id = id WHERE id = ?', id);
    await requireRole(tx, id, user, ['owner']);
    const keys = Object.keys(input);
    if (!keys.length || keys.some(key => !['jurisdiction', 'time_zone', 'day_cutoff_time', 'content_language',
      'certification_reminder_days', 'deviation_due_days'].includes(key))) {
      fail(400, 'Only jurisdiction, time_zone, day_cutoff_time, content_language, certification_reminder_days and deviation_due_days may be updated.', 'VALIDATION_ERROR');
    }
    const before = await getSite(tx, id);
    const jurisdiction = Object.hasOwn(input, 'jurisdiction')
      ? await siteJurisdiction(tx, input.jurisdiction)
      : before.jurisdiction_declared ? before.jurisdiction : null;
    const timeZone = Object.hasOwn(input, 'time_zone') ? siteTimeZone(input.time_zone) : before.time_zone;
    const cutoff = Object.hasOwn(input, 'day_cutoff_time') ? siteDayCutoff(input.day_cutoff_time) : before.day_cutoff_time;
    const contentLanguage = Object.hasOwn(input, 'content_language') ? siteContentLanguage(input.content_language) : before.content_language;
    const reminderDays = Object.hasOwn(input, 'certification_reminder_days')
      ? siteReminderDays(input.certification_reminder_days)
      : before.certification_reminder_days;
    const deviationDueDays = Object.hasOwn(input, 'deviation_due_days')
      ? siteDeviationDueDays(input.deviation_due_days)
      : before.deviation_due_days;
    await tx.run(`UPDATE sites SET jurisdiction_code = ?, time_zone = ?, day_cutoff_time = ?, content_language = ?,
      certification_reminder_days = ?, deviation_due_days = ? WHERE id = ?`,
    jurisdiction, timeZone, cutoff, contentLanguage, reminderDays, deviationDueDays, id);
    const after = await getSite(tx, id);
    await appendAuditEvent(tx, {
      entityType: 'site', action: 'update', before, after, actor: user.id,
    });
    return after;
  });
}

export async function updateSiteAssistant(db, id, input, user, governance) {
  return await withAuthMutation(db, async tx => {
    await lockActorLifecycle(tx, user.id);
    await requireRole(tx, id, user, ['owner']);
    // Serialize the update with site settings and membership changes.
    await tx.run('UPDATE sites SET id = id WHERE id = ?', id);
    await requireRole(tx, id, user, ['owner']);
    object(input);
    const { enabled, timeout_ms } = input;
    if (typeof enabled !== 'boolean' ||
      (timeout_ms !== undefined && (!Number.isInteger(timeout_ms) || timeout_ms < 5000 || timeout_ms > 60000))) {
      fail(400, 'Expected a boolean enabled and an optional integer timeout_ms between 5000 and 60000.', 'VALIDATION_ERROR');
    }
    const keys = Object.keys(input);
    const acknowledgment = Object.hasOwn(input, 'fingerprint') || Object.hasOwn(input, 'noticeVersion')
      || Object.hasOwn(input, 'acknowledge');
    if (enabled && keys.some(key => !['enabled', 'timeout_ms', 'fingerprint', 'noticeVersion', 'acknowledge'].includes(key))) {
      fail(400, 'Only enabled, timeout_ms, fingerprint, noticeVersion and acknowledge may be updated.', 'VALIDATION_ERROR');
    }
    if (!enabled && keys.some(key => key !== 'enabled' && key !== 'timeout_ms')) {
      fail(400, 'Disabling accepts only enabled and timeout_ms.', 'VALIDATION_ERROR');
    }
    const before = await getSite(tx, id);
    const timeout = timeout_ms ?? before.assistant_timeout_ms;
    const enabling = enabled && !before.assistant_enabled;
    // Enabling from off, or reauthorizing an enabled site, requires the explicit
    // acknowledgement of the current disclosure. A timeout-only change on an
    // already enabled site needs no new authorization.
    if (enabled && (enabling || acknowledgment)) {
      const { fingerprint, noticeVersion, acknowledge } = input;
      if (acknowledge !== true) {
        fail(409, "L'attivazione dell'assistente richiede la presa visione esplicita della dichiarazione di trattamento.",
          'ASSISTANT_AUTHORIZATION_REQUIRED');
      }
      if (!governance || !governance.eligible || !governance.disclosure || !governance.fingerprint) {
        fail(409, 'Attivazione non consentita: dichiarazione di trattamento o informativa privacy non valide.',
          'ASSISTANT_AUTHORIZATION_REQUIRED');
      }
      if (typeof fingerprint !== 'string' || typeof noticeVersion !== 'string') {
        fail(409, "L'attivazione dell'assistente richiede l'impronta della configurazione e la versione dell'informativa.",
          'ASSISTANT_AUTHORIZATION_REQUIRED');
      }
      if (!validAuthorizationFingerprint(fingerprint) || fingerprint !== governance.fingerprint ||
        noticeVersion !== governance.disclosure.noticeVersion) {
        fail(409, "L'autorizzazione non corrisponde alla configurazione corrente: ricarica i dati dell'attivazione e riprova.",
          'ASSISTANT_AUTHORIZATION_STALE');
      }
    }
    const previousAuthorization = await tx.get('SELECT fingerprint FROM site_assistant_authorizations WHERE site_id = ?', id);
    const siteChanged = enabled !== before.assistant_enabled || timeout !== before.assistant_timeout_ms;
    if (enabled) {
      if (siteChanged) await tx.run(`UPDATE sites SET assistant_enabled = TRUE, assistant_timeout_ms = ? WHERE id = ?`, timeout, id);
      if (enabling || acknowledgment) {
        const disclosure = governance.disclosure;
        const authorizationId = randomUUID(), authorizedAt = new Date().toISOString();
        // Every accepted authorization is an immutable snapshot in the history,
        // including the first one; the current row then moves to the same snapshot.
        await tx.run(`INSERT INTO site_assistant_authorization_history
          (id, site_id, fingerprint, provider, model, region, data_categories_json, retention, usage_terms,
            notice_version, authorized_by, authorized_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        authorizationId, id, governance.fingerprint, disclosure.provider, disclosure.model, disclosure.region,
        JSON.stringify(disclosure.dataCategories), disclosure.retention, disclosure.usage,
        disclosure.noticeVersion, user.id, authorizedAt);
        await tx.run(`INSERT INTO site_assistant_authorizations
          (site_id, fingerprint, provider, model, region, data_categories_json, retention, usage_terms,
            notice_version, authorized_by, authorized_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (site_id) DO UPDATE SET
            fingerprint = excluded.fingerprint, provider = excluded.provider, model = excluded.model,
            region = excluded.region, data_categories_json = excluded.data_categories_json,
            retention = excluded.retention, usage_terms = excluded.usage_terms,
            notice_version = excluded.notice_version, authorized_by = excluded.authorized_by,
            authorized_at = excluded.authorized_at`,
        id, governance.fingerprint, disclosure.provider, disclosure.model, disclosure.region,
        JSON.stringify(disclosure.dataCategories), disclosure.retention, disclosure.usage,
        disclosure.noticeVersion, user.id, authorizedAt);
      }
    } else if (siteChanged) {
      await tx.run(`UPDATE sites SET assistant_enabled = FALSE, assistant_timeout_ms = ? WHERE id = ?`, timeout, id);
    }
    const after = await getSite(tx, id);
    const authorizationChanged = enabled && (enabling || acknowledgment)
      && previousAuthorization?.fingerprint !== governance.fingerprint;
    if (siteChanged || authorizationChanged) {
      // Bounded detail only: the fingerprint and the acknowledged notice version,
      // never disclosure prose or credentials.
      await appendAuditEvent(tx, {
        entityType: 'site', action: 'update', before, after, actor: user.id,
        note: authorizationChanged ? { authorization: {
          fingerprint: governance.fingerprint, noticeVersion: governance.disclosure.noticeVersion,
        } } : undefined,
      });
    }
    return after;
  });
}

// Owner-only read of the activation gate: what the instance discloses, whether
// the approved notice covers it, the fingerprint the acknowledgement must carry,
// and the authorization state of the site. No secret and no actor identifier.
export async function getSiteAssistantAuthorization(db, id, user, governance) {
  await requireRole(db, id, user, ['owner']);
  const row = await db.get('SELECT fingerprint, notice_version, authorized_at FROM site_assistant_authorizations WHERE site_id = ?', id);
  const eligible = Boolean(governance?.eligible && governance.disclosure && governance.fingerprint);
  const current = eligible && row?.fingerprint === governance.fingerprint;
  return {
    eligible,
    reason: governance?.eligible ? null : governance?.reason ?? 'missing-disclosure',
    disclosure: eligible ? governance.disclosure : null,
    noticeVersion: eligible ? governance.disclosure.noticeVersion : '',
    fingerprint: eligible ? governance.fingerprint : null,
    authorization: row ? {
      noticeVersion: row.notice_version,
      authorizedAt: row.authorized_at,
      current,
      stale: !current,
    } : null,
  };
}

export async function getModulePreset(db, id, user) {
  await requireRole(db, id, user);
  const row = await db.get('SELECT * FROM sites WHERE id = ?', id);
  return { site_id: id, preset: row?.module_preset ?? DEFAULT_MODULE_PRESET };
}

export async function updateModulePreset(db, id, input, user) {
  object(input);
  return await withAuthMutation(db, async tx => {
    await lockActorLifecycle(tx, user.id);
    await requireRole(tx, id, user, ['owner']);
    // Serialize with site settings, assistant settings and membership changes.
    await tx.run('UPDATE sites SET id = id WHERE id = ?', id);
    await requireRole(tx, id, user, ['owner']);
    if (Object.keys(input).length !== 1 || !Object.hasOwn(input, 'preset') || !MODULE_PRESETS.includes(input.preset)) {
      fail(400, 'Expected one preset: minimal, standard or full.', 'VALIDATION_ERROR');
    }
    // The preset is only a default: existing member_module_access rows are left
    // untouched, so an explicit grant or denial still wins.
    const before = await getSite(tx, id);
    if (before.module_preset === input.preset) return { site_id: id, preset: input.preset };
    await tx.run('UPDATE sites SET module_preset = ? WHERE id = ?', input.preset, id);
    const after = await getSite(tx, id);
    await appendAuditEvent(tx, { entityType: 'site', action: 'update', before, after, actor: user.id });
    return { site_id: id, preset: input.preset };
  });
}

// Rows created before the classification existed read as ordinary work.
const publicTask = task => ({ ...task, kind: task.kind ?? 'ordinary' });
async function taskWithWbs(db, task) {
  if (!task.wbs_id) return publicTask(task);
  const node = await db.get(`SELECT w.wbs_code,
    CASE WHEN o.description_set THEN o.description ELSE w.description END AS description
    FROM project_structure w LEFT JOIN wbs_node_overrides o ON o.wbs_id = w.id
    WHERE w.id = ? AND w.site_id = ?`, task.wbs_id, task.site_id);
  return { ...publicTask(task), wbs_code: node?.wbs_code ?? null, wbs_description: node?.description ?? null };
}
async function validateTaskWbs(db, site, value) {
  if (value === null || value === '') return null;
  if (typeof value !== 'string' || !uuid.test(value)) fail(400, 'Invalid WBS reference.', 'VALIDATION_ERROR');
  const id = value.toLowerCase();
  if (!await db.get('SELECT id FROM project_structure WHERE id = ? AND site_id = ?', id, site)) fail(400, 'WBS must belong to this site.', 'WBS_WRONG_SITE');
  return id;
}
export async function updateTaskWbs(db, id, input, user) {
  object(input);
  if (Object.keys(input).length !== 1 || !Object.hasOwn(input, 'wbsId')) fail(400, 'Only wbsId may be updated.', 'VALIDATION_ERROR');
  return db.transaction(async tx => {
    const task = await getTask(tx, id);
    await requireRole(tx, task.site_id, user, EDIT_ROLES);
    await requireModule(tx, task.site_id, user, 'tasks');
    const wbsId = await validateTaskWbs(tx, task.site_id, input.wbsId);
    await tx.run('UPDATE tasks SET wbs_id = ? WHERE id = ?', wbsId, id);
    return getTask(tx, id);
  });
}

const currentWaiver = `COALESCE((SELECT waiver FROM task_events
  WHERE task_id = tasks.id AND to_status = 'closed' AND from_status <> 'closed'
  ORDER BY at DESC, id DESC LIMIT 1), FALSE)`;
const taskHistoryProjection = `(SELECT COUNT(*) FROM task_events
  WHERE task_id = tasks.id AND from_status = 'closed' AND to_status <> 'closed') AS reopen_count,
  CASE WHEN status = 'closed' THEN ${currentWaiver} ELSE FALSE END AS closed_with_waiver`;
const lastBlockNote = `(SELECT NULLIF(TRIM(COALESCE(NULLIF(TRIM(note), ''), '')
  || CASE WHEN NULLIF(TRIM(note), '') IS NOT NULL AND NULLIF(TRIM(reason), '') IS NOT NULL THEN ' · ' ELSE '' END
  || COALESCE(NULLIF(TRIM(reason), ''), '')), '')
  FROM task_events WHERE task_id = tasks.id AND action = 'block'
  ORDER BY at DESC, id DESC LIMIT 1) AS last_block_note`;

function taskFilters({ siteId, status, kind, closedWithWaiver }, user) {
  const site = text(siteId, 'siteId');
  const state = text(status, 'status');
  const type = text(kind, 'kind');
  if (state && !STATUSES.includes(state)) fail(400, 'Unknown task status.', 'VALIDATION_ERROR');
  if (type && !TASK_KINDS.includes(type)) fail(400, 'Unknown task kind.', 'VALIDATION_ERROR');
  const clauses = [];
  const values = [];
  if (site) { clauses.push('site_id = ?'); values.push(site); }
  if (state) { clauses.push('status = ?'); values.push(state); }
  if (type) { clauses.push("COALESCE(kind, 'ordinary') = ?"); values.push(type); }
  if (closedWithWaiver) clauses.push(`status = 'closed' AND ${currentWaiver} = TRUE`);
  if (user) {
    clauses.push(`site_id IN (SELECT m.site_id FROM accessible_site_members m WHERE m.user_id = ?
      AND (m.role IN ('owner', 'demo_user') OR NOT EXISTS (SELECT 1 FROM member_module_access a
        WHERE a.site_id = m.site_id AND a.user_id = m.user_id AND a.module = 'tasks' AND a.allowed = FALSE)))`);
    values.push(user.id);
  }
  return { where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', values };
}

export async function listTasks(db, { limit = 50, offset = 0, ...filters } = {}, user) {
  const { where, values } = taskFilters(filters, user);
  return Promise.all((await idLookup(() => db.all(`SELECT tasks.*, ${taskHistoryProjection}, ${lastBlockNote} FROM tasks ${where}
    ORDER BY created_at, id LIMIT ? OFFSET ?`, ...values, limit, offset), [])).map(task => taskWithWbs(db, { ...task, reopen_count: Number(task.reopen_count), closed_with_waiver: Boolean(task.closed_with_waiver) })));
}

export async function countTasks(db, filters = {}, user) {
  const { where, values } = taskFilters(filters, user);
  const row = await idLookup(() => db.get(`SELECT COUNT(*) AS total FROM tasks ${where}`, ...values), { total: 0 });
  return Number(row.total);
}

export async function getTask(db, id) {
  const task = await idLookup(() => db.get(`SELECT tasks.*, ${lastBlockNote} FROM tasks WHERE id = ?`, id));
  if (!task) fail(404, 'Task not found.', 'TASK_NOT_FOUND');
  const events = await db.all('SELECT * FROM task_events WHERE task_id = ? ORDER BY at, id', id);
  const history = events.map(event => Object.hasOwn(event, 'waiver') ? { ...event, waiver: Boolean(event.waiver) } : event);
  // Formal acceptance has its own audit history and does not transition task status.
  const acceptanceEvents = [];
  if (task.acceptance_state === 'accepted') {
    const updates = await db.all(`SELECT a.id, a.at, u.name AS actor, a.changes FROM audit_events a
      LEFT JOIN users u ON u.id = a.actor
      WHERE a.site_id = ? AND a.entity_type = 'task' AND a.entity_id = ? AND a.action = 'update'
      ORDER BY a.at, a.id`, task.site_id, task.id);
    for (const { changes, ...event } of updates) {
      const diff = JSON.parse(changes);
      if (diff.acceptance_state?.to !== 'accepted' && !diff.acceptance_document_id && !diff.acceptance_date) continue;
      const previous = acceptanceEvents.at(-1);
      acceptanceEvents.push({ ...event, document_id: diff.acceptance_document_id?.to ?? previous?.document_id ?? null,
        date: diff.acceptance_date?.to ?? previous?.date ?? null });
    }
  }
  return { ...await taskWithWbs(db, task), events: history, acceptance_events: acceptanceEvents,
    reopen_count: history.filter(event => event.from_status === 'closed' && event.to_status !== 'closed').length,
    closed_with_waiver: task.status === 'closed' && Boolean(history.findLast(event =>
      event.to_status === 'closed' && event.from_status !== 'closed')?.waiver) };
}

export async function createTask(db, input) {
  object(input);
  const siteId = text(input.siteId, 'siteId', true);
  const title = text(input.title, 'title', true);
  const executor = text(input.executor, 'executor', true);
  const verifier = text(input.verifier, 'verifier', true);
  if (executor === verifier) {
    fail(400, 'executor and verifier must differ.', 'SEPARATE_PEOPLE_REQUIRED');
  }
  const area = text(input.area, 'area');
  const company = text(input.company, 'company');
  const priority = text(input.priority, 'priority') || 'normal';
  const kind = text(input.kind, 'kind');
  if (kind && !TASK_KINDS.includes(kind)) fail(400, 'kind must be ordinary or corrective.', 'VALIDATION_ERROR');
  // Ordinary work keeps the column empty: only the exception is stored.
  const storedKind = kind === 'corrective' ? 'corrective' : null;
  const due = date(input.due_date, 'due_date');
  const actor = text(input.actor, 'actor') || executor;
  let executorId = input.executor_id ?? null;
  let verifierId = input.verifier_id ?? null;
  // IDs bind account assignments; names remain readable snapshots. Null IDs retain legacy
  // name checks for internal calls; session-based review still requires the designated ID or owner role.
  for (const value of [executorId, verifierId]) {
    if (value !== null && (typeof value !== 'string' || !uuid.test(value))) fail(400, 'Invalid user UUID.', 'VALIDATION_ERROR');
  }
  executorId = executorId?.toLowerCase() ?? null;
  verifierId = verifierId?.toLowerCase() ?? null;
  if (executorId && executorId === verifierId) fail(400, 'executor and verifier must differ.', 'SEPARATE_PEOPLE_REQUIRED');
  const id = randomUUID();
  const at = new Date().toISOString();
  const write = async tx => {
    await getSite(tx, siteId);
    for (const [userId, roles] of [[executorId, WRITE_ROLES], [verifierId, REVIEW_ROLES]]) {
      if (userId) {
        const member = await tx.get(`SELECT m.role FROM accessible_site_members m JOIN users u ON u.id = m.user_id
          WHERE m.site_id = ? AND m.user_id = ? AND u.disabled_at IS NULL AND u.restricted_at IS NULL`, siteId, userId);
        if (!member || !roles.includes(member.role)) fail(400, 'Invalid task assignment for this site.', 'VALIDATION_ERROR');
      }
    }
    const wbsId = Object.hasOwn(input, 'wbsId') ? await validateTaskWbs(tx, siteId, input.wbsId) : null;
    const row = [id, siteId, title, area, company, executor, verifier, priority];
    // The classification column is only written for corrective work, so ordinary inserts keep
    // working on a schema that predates it (upgrade tests and old snapshots).
    if (storedKind) {
      await tx.run(`INSERT INTO tasks (id, site_id, title, area, company, executor, verifier, priority, kind,
        due_date, status, created_at, executor_id, verifier_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'todo', ?, ?, ?)`,
        ...row, storedKind, due, at, executorId, verifierId);
    } else {
      await tx.run(`INSERT INTO tasks (id, site_id, title, area, company, executor, verifier, priority,
        due_date, status, created_at, executor_id, verifier_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'todo', ?, ?, ?)`,
        ...row, due, at, executorId, verifierId);
    }
    if (wbsId) await tx.run('UPDATE tasks SET wbs_id = ? WHERE id = ?', wbsId, id);
    await tx.run(`INSERT INTO task_events
      (task_id, at, actor, from_status, to_status, note, reason, action)
      VALUES (?, ?, ?, 'todo', 'todo', '', '', 'create')`, id, at, actor);
    return await getTask(tx, id);
  };
  // Idempotent POST and seed already supply a transaction executor.
  return await (db.transaction ? db.transaction(write) : write(db));
}

export async function transitionTask(db, id, input, user) {
  object(input);
  return await db.transaction(async tx => {
    const task = await getTask(tx, id);
    const to = text(input.to, 'to', true);
    const actor = user ? user.name : text(input.actor, 'actor', true);
    const role = user ? await requireRole(tx, task.site_id, user, WRITE_ROLES) : null;
    if (user) await requireModule(tx, task.site_id, user, 'tasks');
    const note = text(input.note, 'note');
    const reason = text(input.reason, 'reason');
    if (!STATUSES.includes(to)) fail(400, 'Unknown task status.', 'VALIDATION_ERROR');
    const action = transitionAction(task, to);
    if (!action) {
      fail(409, `Transition from ${task.status} to ${to} is not allowed.`, 'INVALID_TRANSITION');
    }
    // Session reviews use ID plus site role (owner override); null IDs permit only owners.
    // Legacy calls without a session use names below; submitter checks also fall back to names.
    if (user && ['verify', 'reject', 'reopen'].includes(action) && role !== 'owner' && user.id !== task.verifier_id) {
      fail(403, 'Only the designated verifier or a site owner can perform this transition.', 'FORBIDDEN');
    }
    if (['submit', 'reject'].includes(action) && !note) {
      fail(400, 'A non-empty note is required.', 'NOTE_REQUIRED');
    }
    if ((to === 'blocked' || task.status === 'closed') && !reason) {
      fail(400, 'A non-empty reason is required.', 'REASON_REQUIRED');
    }
    if (!user && to === 'closed' && actor !== task.verifier) {
      fail(409, 'Only the designated verifier can close this task.', 'VERIFIER_REQUIRED');
    }
    if (user && ['verify', 'reject'].includes(action) && !task.submitted_by_id && !task.submitted_by) {
      fail(400, 'The submission has no recorded submitter.', 'SUBMITTER_REQUIRED');
    }
    const selfReview = user && task.submitted_by_id ? user.id === task.submitted_by_id : actor === task.submitted_by;
    if ((action === 'reject' || (user && action === 'verify')) && selfReview) {
      fail(409, 'The submitter cannot review their own submission.', 'INVALID_TRANSITION');
    }
    // Preserve the legacy internal-call contract; HTTP always supplies a session user.
    if (!user && action === 'reopen' && actor !== task.verifier && actor !== 'owner') {
      fail(409, 'Only the designated verifier or owner can reopen this task.', 'INVALID_TRANSITION');
    }

    const at = new Date().toISOString();
    // A dependent transition takes the site lock before the task row lock, the
    // same order as deleteAttachment (site → task). The release gate later
    // rechecks state and punch blockers inside this transaction.
    if (user) {
      const { lockExecutionSiteIfLinked } = await import('./handover-execution.mjs');
      await lockExecutionSiteIfLinked(tx, {
        siteId: task.site_id, targetKind: 'task', targetId: task.id, requirement: action,
      });
    }
    let waiver = false, evidenceId = null;
    if (action === 'verify') {
      // Evidence deletion and formal acceptance take the same task lock.
      const lock = await tx.run('UPDATE tasks SET id = id WHERE id = ? AND status = ?', id, task.status);
      if (!lock.rowCount) fail(409, 'Task status changed.', 'INVALID_TRANSITION');
      const evidence = await tx.get(`SELECT id FROM attachments
        WHERE entity_type = 'task' AND entity_id = ? AND site_id = ? ORDER BY created_at, id LIMIT 1`, id, task.site_id);
      waiver = input.waiver === true;
      if (waiver ? reason.length < 15 : !evidence) {
        fail(422, 'Closure requires a task attachment or a waiver reason of at least 15 characters.', 'TASK_CLOSURE_EVIDENCE_REQUIRED');
      }
      if (!waiver) evidenceId = evidence.id;
      if (!waiver && !note) fail(400, 'A non-empty note is required.', 'NOTE_REQUIRED');
    }
    // A transition declared dependent on a handover release is checked against
    // the effective state recomputed now, never a cached one. The gate lives in
    // the handover module, which imports this one: the dynamic import keeps the
    // dependency one-way at load time. It runs after the authorisation and input
    // checks, so a refusal never hides a permission error. A task without an
    // active link is untouched, so every other transition keeps working as
    // before.
    if (user) {
      const { requireExecutionRelease } = await import('./handover-execution.mjs');
      await requireExecutionRelease(tx, {
        siteId: task.site_id, targetKind: 'task', targetId: task.id, requirement: action,
      }, user);
    }
    const eventAction = waiver ? 'close' : action;
    const { rowCount } = await tx.run(
      `UPDATE tasks SET status = ?, blocked_from = ?, submitted_by = ?, submitted_by_id = ?,
        declared_at = CASE WHEN ? IN ('reopen', 'reject') THEN NULL ELSE COALESCE(?, declared_at) END,
        verified_at = CASE WHEN ? = 'start' OR ? = 'reopen' OR ? = 'close' THEN NULL ELSE COALESCE(?, verified_at) END,
        acceptance_state = CASE WHEN ? = 'submit' AND acceptance_state = 'none' THEN 'declared' ELSE acceptance_state END
        WHERE id = ? AND status = ?`,
      to, action === 'block' ? task.status : null,
      action === 'submit' ? actor : task.submitted_by,
      action === 'submit' ? user?.id ?? null : task.submitted_by_id,
      action, action === 'submit' ? at : null, eventAction, eventAction, eventAction,
      eventAction === 'verify' ? at : null, action, id, task.status,
    );
    if (rowCount === 0) {
      const current = await getTask(tx, id);
      fail(409, `Transition from ${current.status} to ${to} is not allowed.`, 'INVALID_TRANSITION');
    }
    await tx.run(`
      INSERT INTO task_events (task_id, at, actor, from_status, to_status, note, reason, action, waiver, evidence_attachment_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, CASE ? WHEN 'true' THEN TRUE ELSE FALSE END, ?)
    `, id, at, actor, task.status, to, note, reason, eventAction, String(waiver), evidenceId);
    return await getTask(tx, id);
  });
}

export async function acceptTask(db, id, input, user) {
  if (!user?.id) fail(401, 'Authentication required.', 'UNAUTHENTICATED');
  return db.transaction(async tx => {
    const task = await getTask(tx, id);
    const role = await requireRole(tx, task.site_id, user, REVIEW_ROLES);
    await requireModule(tx, task.site_id, user, 'tasks');
    if (role !== 'owner' && task.verifier_id !== user.id) fail(403, 'Only the designated verifier or an owner may accept this task.', 'FORBIDDEN');
    const invalid = () => fail(422, 'Formal acceptance requires a task attachment and a valid date.', 'TASK_ACCEPTANCE_EVIDENCE_REQUIRED');
    const document = input?.documentId, day = input?.date;
    const parsed = typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) ? new Date(day + 'T00:00:00Z') : null;
    if (input?.acceptanceState !== 'accepted' || typeof document !== 'string' || !uuid.test(document)
        || !parsed || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day) invalid();
    const documentId = document.toLowerCase();
    await tx.run('UPDATE tasks SET id = id WHERE id = ?', id);
    const before = await tx.get('SELECT * FROM tasks WHERE id = ?', id);
    if (!await tx.get("SELECT id FROM attachments WHERE id = ? AND entity_type = 'task' AND entity_id = ? AND site_id = ?",
      documentId, id, task.site_id)) invalid();
    if (before.acceptance_state === 'accepted' && before.acceptance_document_id === documentId && before.acceptance_date === day) {
      return getTask(tx, id);
    }
    await tx.run("UPDATE tasks SET acceptance_state = 'accepted', acceptance_document_id = ?, acceptance_date = ? WHERE id = ?",
      documentId, day, id);
    const after = await tx.get('SELECT * FROM tasks WHERE id = ?', id);
    await appendAuditEvent(tx, { entityType: 'task', action: 'update', before, after, actor: user.id });
    return getTask(tx, id);
  });
}

function diaryFilters({ siteId }, user) {
  const site = text(siteId, 'siteId');
  const clauses = [], values = [];
  if (site) { clauses.push('site_id = ?'); values.push(site); }
  if (user) {
    clauses.push(`site_id IN (SELECT m.site_id FROM accessible_site_members m WHERE m.user_id = ?
      AND (m.role IN ('owner', 'demo_user') OR NOT EXISTS (SELECT 1 FROM member_module_access a
        WHERE a.site_id = m.site_id AND a.user_id = m.user_id AND a.module = 'diary' AND a.allowed = FALSE)))`);
    values.push(user.id);
  }
  return { where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', values };
}

const diaryFields = ['plan', 'actual', 'impediments', 'next_step'];
const diaryRow = ({ event_day, ...row }) => ({
  ...row, operational_date: event_day, recorded_late: Boolean(row.recorded_late),
});

function diaryMotivation(input, required) {
  const value = text(input.motivation, 'motivation');
  if (required && value.length < 10) {
    fail(400, 'Motivation must have at least 10 characters.', 'MOTIVATION_REQUIRED');
  }
  return value || null;
}

export async function listDiary(db, { limit = 50, offset = 0, ...filters } = {}, user) {
  const { where, values } = diaryFilters(filters, user);
  const rows = await idLookup(() => db.all(`SELECT diary.*, CAST(operational_date AS TEXT) AS event_day,
    (SELECT name FROM users WHERE id = diary.updated_by) AS updated_by_name FROM diary ${where}
    ORDER BY operational_date, shift, created_at, id LIMIT ? OFFSET ?`, ...values, limit, offset), []);
  return rows.map(diaryRow);
}

export async function countDiary(db, filters = {}, user) {
  const { where, values } = diaryFilters(filters, user);
  const row = await idLookup(() => db.get(`SELECT COUNT(*) AS total FROM diary ${where}`, ...values), { total: 0 });
  return Number(row.total);
}

export async function createDiary(db, input, user) {
  object(input);
  const siteId = text(input.siteId, 'siteId', true);
  const { time_zone: timeZone, day_cutoff_time: dayStart } = await getSite(db, siteId);
  const role = user ? await requireRole(db, siteId, user, WRITE_ROLES) : null;
  if (user) await requireModule(db, siteId, user, 'diary');
  if (input.time_zone !== undefined && input.time_zone !== timeZone) {
    fail(400, 'time_zone must match the site time zone.', 'VALIDATION_ERROR');
  }
  if (input.day_cutoff_time !== undefined && input.day_cutoff_time !== dayStart) {
    fail(400, 'day_cutoff_time must match the site cutoff.', 'VALIDATION_ERROR');
  }
  const createdAt = new Date().toISOString();
  const options = { timeZone, dayStart };
  const entryDate = input.operational_date === undefined
    ? operationalDate(createdAt, options) : date(input.operational_date, 'operational_date', true);
  const age = calendarDayAge(entryDate, calendarDateFormatter(timeZone)(createdAt));
  if (age < 0) fail(400, 'operational_date cannot be in the future.', 'VALIDATION_ERROR');
  const recordedLate = age > 7;
  if (user && recordedLate && !['owner', DEMO_ROLE].includes(role)) fail(403, 'Insufficient site role.', 'FORBIDDEN');
  const motivation = diaryMotivation(input, Boolean(user && recordedLate));
  const requestedShift = input.shift === undefined ? undefined : text(input.shift, 'shift', true);
  if (requestedShift !== undefined && !['day', 'night'].includes(requestedShift)) {
    fail(400, 'shift must be day or night.', 'VALIDATION_ERROR');
  }
  const shift = input.operational_date === undefined
    ? shiftOf(createdAt, options) : requestedShift ?? shiftOf(createdAt, options);
  const plan = text(input.plan, 'plan');
  const actual = text(input.actual, 'actual');
  const impediments = text(input.impediments, 'impediments');
  const nextStep = text(input.next_step, 'next_step');
  const id = randomUUID();
  await uniqueWrite(db, () => db.run(`
    INSERT INTO diary (id, site_id, operational_date, shift, plan, actual,
      impediments, next_step, created_at, time_zone, day_cutoff_time, author_id, recorded_late, recording_motivation)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, id, siteId, entryDate, shift, plan, actual, impediments, nextStep, createdAt, timeZone, dayStart,
    user?.id ?? null, recordedLate ? 1 : 0, motivation),
  'A diary entry already exists for this site, date and shift.', 'DUPLICATE_DIARY');
  return await getDiary(db, id);
}

async function getDiary(db, id) {
  const row = uuid.test(id) && await db.get(`SELECT diary.*, CAST(operational_date AS TEXT) AS event_day,
    (SELECT name FROM users WHERE id = diary.updated_by) AS updated_by_name FROM diary WHERE id = ?`, id);
  if (!row) fail(404, 'Diary entry not found.', 'NOT_FOUND');
  return diaryRow(row);
}

export async function updateDiary(db, id, input, user) {
  object(input);
  if (Object.keys(input).some(key => ![...diaryFields, 'operational_date', 'motivation'].includes(key))) {
    fail(400, 'Unsupported diary field.', 'VALIDATION_ERROR');
  }
  if (!uuid.test(id)) fail(404, 'Diary entry not found.', 'NOT_FOUND');
  const fields = diaryFields.filter(key => Object.hasOwn(input, key));
  return await db.transaction(async tx => {
    while (true) {
      // Read the version first. If a writer commits before we archive the
      // snapshot, the unique version key forces us to reread the current row.
      const { version } = await tx.get(
        'SELECT COALESCE(MAX(version), 0) + 1 AS version FROM diary_entry_versions WHERE diary_id = ?', id);
      const { updated_by_name, ...before } = await getDiary(tx, id);
      const role = await requireRole(tx, before.site_id, user);
      await requireModule(tx, before.site_id, user, 'diary');
      const updatedAt = new Date().toISOString();
      if (!['owner', DEMO_ROLE].includes(role)) {
        if (role !== 'editor') fail(403, 'Insufficient site role.', 'FORBIDDEN');
        const { time_zone: timeZone, day_cutoff_time: dayStart } = await getSite(tx, before.site_id);
        if (before.operational_date !== operationalDate(updatedAt, { timeZone, dayStart })) {
          fail(403, 'Insufficient site role.', 'FORBIDDEN');
        }
      }
      if (Object.hasOwn(input, 'operational_date') && input.operational_date !== before.operational_date) {
        fail(400, 'operational_date cannot be changed.', 'VALIDATION_ERROR');
      }
      if (!fields.length) fail(400, 'A diary content field is required.', 'VALIDATION_ERROR');
      const values = fields.map(key => {
        if (typeof input[key] !== 'string') fail(400, `${key} must be a string.`, 'VALIDATION_ERROR');
        return text(input[key], key);
      });
      const motivation = diaryMotivation(input, true);
      const archived = await tx.run(`INSERT INTO diary_entry_versions
        (id, diary_id, version, snapshot, author_id, created_at, motivation)
        VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (diary_id, version) DO NOTHING`,
      randomUUID(), id, version, JSON.stringify(before), user.id, updatedAt, motivation);
      if (!archived.rowCount) continue;
      await tx.run(`UPDATE diary SET ${fields.map(key => `${key} = ?`).join(', ')},
        updated_at = ?, updated_by = ? WHERE id = ?`, ...values, updatedAt, user.id, id);
      return getDiary(tx, id);
    }
  });
}

export async function listDiaryVersions(db, id, user) {
  const entry = await getDiary(db, id);
  await requireRole(db, entry.site_id, user);
  await requireModule(db, entry.site_id, user, 'diary');
  const versions = await db.all(`SELECT v.*, u.name AS author_name
    FROM diary_entry_versions v JOIN users u ON u.id = v.author_id
    WHERE v.diary_id = ? ORDER BY v.version DESC`, id);
  return versions.map(row => ({
    ...row, snapshot: typeof row.snapshot === 'string' ? JSON.parse(row.snapshot) : row.snapshot,
  }));
}

export const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;
// A client message is a document sent outside the organisation, so its limit is
// smaller than the internal attachment limit and its type list is explicit.
export const MAX_CLIENT_MESSAGE_ATTACHMENT_BYTES = 10 * 1024 * 1024;
// A document revision follows the same 10 MiB and type rules as a client
// message document: it is a file that leaves the site.
export const MAX_DOCUMENT_REVISION_ATTACHMENT_BYTES = MAX_CLIENT_MESSAGE_ATTACHMENT_BYTES;
// A correspondence carries the same kind of document: the transmission evidence
// or the incoming letter scan.
export const MAX_CORRESPONDENCE_ATTACHMENT_BYTES = MAX_CLIENT_MESSAGE_ATTACHMENT_BYTES;
// A quality record carries the same kind of document: a photograph, a test
// report or a signed disposition, never an archive or an executable.
export const MAX_QUALITY_NCR_ATTACHMENT_BYTES = MAX_CLIENT_MESSAGE_ATTACHMENT_BYTES;
// A work inspection request carries the same kind of evidence: a photograph, a
// test report or a signed inspection record.
export const MAX_QUALITY_WIR_ATTACHMENT_BYTES = MAX_CLIENT_MESSAGE_ATTACHMENT_BYTES;
const CLIENT_MESSAGE_ATTACHMENT_STATES = ['draft', 'rejected'];
const CLIENT_MESSAGE_ATTACHMENT_WRITE_ROLES = ['owner', 'editor'];
const DOCUMENT_REVISION_WRITE_ROLES = ['owner', 'editor'];
const CORRESPONDENCE_WRITE_ROLES = ['owner', 'editor'];
const QUALITY_NCR_WRITE_ROLES = ['owner', 'editor'];
const QUALITY_ATTACHMENT_TYPES = ['quality_ncr', 'quality_ncr_response', 'quality_ncr_event', 'quality_wir'];
// Verification attests the files that were there: freeze them at that point,
// not only at closure, or an owner could delete the evidence after verifying it.
const QUALITY_FROZEN_STATES = ['resolution_verified', 'closed', 'cancelled'];
// Declared MIME to the extensions that may carry it. An executable or a
// compressed archive has no entry here, and a name whose extension does not
// match the declared MIME is refused rather than guessed at.
const CLIENT_MESSAGE_ATTACHMENT_TYPES = new Map([
  ['application/pdf', ['pdf']],
  ['image/png', ['png']],
  ['image/jpeg', ['jpg', 'jpeg']],
  ['image/gif', ['gif']],
  ['image/webp', ['webp']],
  ['image/tiff', ['tif', 'tiff']],
  ['image/bmp', ['bmp']],
  ['text/plain', ['txt', 'log', 'md', 'text']],
  ['text/csv', ['csv']],
  ['text/tab-separated-values', ['tsv']],
  ['application/msword', ['doc']],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', ['docx']],
  ['application/vnd.ms-excel', ['xls']],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ['xlsx']],
  ['application/vnd.ms-powerpoint', ['ppt']],
  ['application/vnd.openxmlformats-officedocument.presentationml.presentation', ['pptx']],
  ['application/vnd.oasis.opendocument.text', ['odt']],
  ['application/vnd.oasis.opendocument.spreadsheet', ['ods']],
  ['application/vnd.oasis.opendocument.presentation', ['odp']],
  ['application/rtf', ['rtf']],
]);
const attachmentTables = { task: 'tasks', diary: 'diary', site: 'sites', hse_event: 'hse_events', hse_inspection: 'hse_inspections', deviation: 'deviations', client_message: 'client_messages', document_revision: 'document_revisions', correspondence: 'correspondence', quality_ncr: 'quality_ncrs', quality_ncr_response: 'quality_ncr_responses', quality_ncr_event: 'quality_ncr_events', quality_wir: 'quality_wirs' };
// Client messages are gated by the site role and have no module key of their
// own. The always-allowed 'sites' module keeps requireModule from adding a
// second restriction that the message routes themselves do not have.
export const attachmentModules = { task: 'tasks', diary: 'diary', site: 'sites', hse_event: 'hse', hse_inspection: 'hse', deviation: 'deviations', client_message: 'sites', document_revision: 'documents', correspondence: 'documents', quality_ncr: 'quality', quality_ncr_response: 'quality', quality_ncr_event: 'quality', quality_wir: 'quality' };
const hseAttachmentTypes = ['hse_event', 'hse_inspection'];

function attachmentUser(user) {
  if (!user?.id) fail(401, 'Authentication required.', 'UNAUTHENTICATED');
}

function attachmentId(value, field) {
  if (typeof value !== 'string' || !uuid.test(value)) fail(400, `${field} must be a UUID.`, 'VALIDATION_ERROR');
  return value.toLowerCase();
}

// Attachments are part of the transmission evidence, so they are written only
// while the correspondence is still open and has never been transmitted. A
// closed or cancelled row is frozen even if it never left the site.
async function correspondenceFrozen(db, entity) {
  if (['closed', 'cancelled'].includes(entity.status) ||
      await db.get("SELECT 1 FROM correspondence_events WHERE correspondence_id = ? AND event = 'transmitted' LIMIT 1",
        entity.id)) {
    fail(409, 'The correspondence is frozen after transmission or closure.', 'CORRESPONDENCE_LOCKED');
  }
}

// A quality attachment resolves through the caller's membership first: another
// site's record is a 404 before its state is judged. The NCR file set is mutable
// until the record is closed or cancelled; a recorded response or event is
// evidence and admits no file write at all. A WIR file set is mutable only until
// the inspection act, because the inspected state is the evidence.
async function qualityAttachmentEntity(db, entityType, entityId, userId) {
  if (entityType === 'quality_ncr') {
    return db.get(`SELECT n.* FROM quality_ncrs n
      JOIN accessible_site_members a ON a.site_id = n.site_id AND a.user_id = ?
      WHERE n.id = ?`, userId, entityId);
  }
  if (entityType === 'quality_wir') {
    return db.get(`SELECT w.* FROM quality_wirs w
      JOIN accessible_site_members a ON a.site_id = w.site_id AND a.user_id = ?
      WHERE w.id = ?`, userId, entityId);
  }
  if (entityType === 'quality_ncr_response') {
    return db.get(`SELECT r.* FROM quality_ncr_responses r
      JOIN accessible_site_members a ON a.site_id = r.site_id AND a.user_id = ?
      WHERE r.id = ?`, userId, entityId);
  }
  return db.get(`SELECT e.* FROM quality_ncr_events e
    JOIN accessible_site_members a ON a.site_id = e.site_id AND a.user_id = ?
    WHERE e.id = ?`, userId, entityId);
}

async function qualityAttachmentFrozen(entityType, entity) {
  if (entityType === 'quality_wir') {
    // The inspection act freezes the files: the inspected state is evidence, so
    // the set cannot change after it, not only at closure.
    if (entity.status !== 'requested') {
      fail(409, 'The evidence of this WIR is frozen.', 'QUALITY_WIR_EVIDENCE_FROZEN');
    }
    return;
  }
  if (entityType !== 'quality_ncr') {
    // A response or an event becomes evidence when it is recorded; the time to
    // attach files is before the act, on the NCR whose version the actor read.
    fail(409, 'Recorded quality evidence is frozen.', 'QUALITY_NCR_EVIDENCE_FROZEN');
  }
  if (QUALITY_FROZEN_STATES.includes(entity.status)) {
    fail(409, 'The evidence of this NCR is frozen.', 'QUALITY_NCR_EVIDENCE_FROZEN');
  }
}

export async function attachmentEntity(db, input, user, roles) {
  attachmentUser(user);
  if (typeof input.entity_type !== 'string' || !Object.hasOwn(attachmentTables, input.entity_type)) fail(400, 'Invalid entity_type.', 'VALIDATION_ERROR');
  const entityId = attachmentId(input.entity_id, 'entity_id');
  let entity;
  if (input.entity_type === 'client_message') {
    // The membership join turns another site's message into a 404 before the
    // state or the role is judged, exactly as the message routes do.
    entity = await db.get(`SELECT m.* FROM client_messages m
      JOIN accessible_site_members a ON a.site_id = m.site_id AND a.user_id = ?
      WHERE m.id = ?`, user.id, entityId);
    if (!entity) fail(404, 'Unknown client message.', 'MESSAGE_NOT_FOUND');
  } else if (input.entity_type === 'document_revision') {
    // A revision of another site is a 404 before the state or the role is
    // judged, exactly as the register routes do.
    entity = await db.get(`SELECT r.* FROM document_revisions r
      JOIN accessible_site_members a ON a.site_id = r.site_id AND a.user_id = ?
      WHERE r.id = ?`, user.id, entityId);
    if (!entity) fail(404, 'Unknown document revision.', 'DOCUMENT_REVISION_NOT_FOUND');
    // A write names the file of a revision that has not been issued yet. Once
    // issued the file is evidence and a change is a new revision.
    if (roles && await db.get("SELECT 1 FROM document_revision_events WHERE revision_id = ? AND event = 'issued' LIMIT 1", entityId)) {
      fail(409, 'A revision cannot be changed once it is issued.', 'DOCUMENT_REVISION_FROZEN');
    }
  } else if (input.entity_type === 'correspondence') {
    // Resolve the correspondence through the caller's membership first: another
    // site's id is a 404, not a 403 that confirms the record exists.
    entity = await db.get(`SELECT c.* FROM correspondence c
      JOIN accessible_site_members a ON a.site_id = c.site_id AND a.user_id = ?
      WHERE c.id = ?`, user.id, entityId);
    if (!entity) fail(404, 'Unknown correspondence.', 'CORRESPONDENCE_NOT_FOUND');
    // A write is refused once the item was transmitted or closed. A read is not:
    // the evidence stays downloadable after the freeze.
    if (roles) await correspondenceFrozen(db, entity);
  } else if (QUALITY_ATTACHMENT_TYPES.includes(input.entity_type)) {
    // Resolve through membership first: another site's record is a 404, not a
    // 403 that confirms it exists.
    entity = await qualityAttachmentEntity(db, input.entity_type, entityId, user.id);
    if (!entity) {
      fail(404, 'Unknown quality record.',
        input.entity_type === 'quality_wir' ? 'QUALITY_WIR_NOT_FOUND' : 'QUALITY_NCR_NOT_FOUND');
    }
    if (roles) await qualityAttachmentFrozen(input.entity_type, entity);
  } else {
    entity = await db.get(`SELECT * FROM ${attachmentTables[input.entity_type]} WHERE id = ?`, entityId);
    if (input.entity_type === 'hse_event' && (!entity || entity.deleted_at !== null)) {
      fail(404, 'HSE event not found.', 'HSE_NOT_FOUND');
    }
    if (!entity) fail(400, 'Attachment entity does not exist.', 'VALIDATION_ERROR');
  }
  // A write is refused once the message left the draft. A read is not: an
  // approved message keeps its document downloadable.
  if (input.entity_type === 'client_message' && roles && !CLIENT_MESSAGE_ATTACHMENT_STATES.includes(entity.state)) {
    fail(409, `The message cannot be changed while it is ${entity.state}.`, 'CLIENT_MESSAGE_LOCKED');
  }
  const siteId = input.entity_type === 'site' ? entity.id : entity.site_id;
  const hseRoles = roles ? HSE_WRITE_ROLES : HSE_READ_ROLES;
  const allowedRoles = hseAttachmentTypes.includes(input.entity_type) && roles !== DELETE_ROLES ? hseRoles : roles;
  await requireRole(db, siteId, user, allowedRoles);
  await requireModule(db, siteId, user, attachmentModules[input.entity_type]);
  // The POST contract derives site_id; an optional explicit scope must agree.
  if (input.site_id !== undefined && attachmentId(input.site_id, 'site_id') !== siteId) {
    fail(403, 'Attachment entity belongs to another site.', 'FORBIDDEN');
  }
  return { siteId, entityId };
}

// The declared MIME decides which extensions may carry it. An executable, a
// compressed archive or a name whose extension disagrees with the MIME has no
// entry and is refused instead of being guessed at.
function clientMessageAttachmentType(filename, mime) {
  const extensions = CLIENT_MESSAGE_ATTACHMENT_TYPES.get(mime);
  if (!extensions) fail(415, 'This file type is not allowed on a client message.', 'UNSUPPORTED_MEDIA_TYPE');
  const match = /\.([A-Za-z0-9]+)$/.exec(filename);
  if (!match || !extensions.includes(match[1].toLowerCase())) {
    fail(415, 'The file extension does not match the declared content type.', 'UNSUPPORTED_MEDIA_TYPE');
  }
}

function attachmentData(input, { clientMessage = false, documentRevision = false, correspondence = false, quality = false } = {}) {
  const external = clientMessage || documentRevision || correspondence || quality;
  const filename = text(input.filename, 'filename', true);
  if (!filename.isWellFormed() || Buffer.byteLength(filename) > 255 || /[\x00-\x1f\x7f/\\]/.test(filename) || ['.', '..'].includes(filename)) {
    fail(400, 'Invalid attachment filename.', 'VALIDATION_ERROR');
  }
  const mime = text(input.content_type, 'content_type', true).toLowerCase();
  if (external) clientMessageAttachmentType(filename, mime);
  else if (mime !== 'application/pdf' && !/^image\/[a-z0-9][a-z0-9.+-]*$/.test(mime)) {
    fail(415, 'Only images and PDF are supported.', 'UNSUPPORTED_MEDIA_TYPE');
  }
  const maxBytes = clientMessage ? MAX_CLIENT_MESSAGE_ATTACHMENT_BYTES
    : documentRevision || correspondence || quality ? MAX_DOCUMENT_REVISION_ATTACHMENT_BYTES : MAX_ATTACHMENT_BYTES;
  const limit = external ? '10 MiB' : '15 MiB';
  const encoded = input.data_base64;
  if (typeof encoded !== 'string' || !encoded.length) fail(400, 'data_base64 is required.', 'VALIDATION_ERROR');
  if (encoded.length > 4 * Math.ceil(maxBytes / 3)) fail(413, `Attachment exceeds ${limit}.`, 'ATTACHMENT_TOO_LARGE');
  // A flat character check avoids recursion on multi-megabyte base64 input.
  if (encoded.length % 4 || /[^A-Za-z0-9+/=]/.test(encoded)) fail(400, 'Invalid base64.', 'VALIDATION_ERROR');
  const data = Buffer.from(encoded, 'base64');
  if (data.toString('base64') !== encoded) fail(400, 'Invalid base64.', 'VALIDATION_ERROR');
  if (data.length > maxBytes) fail(413, `Attachment exceeds ${limit}.`, 'ATTACHMENT_TOO_LARGE');
  return { filename, mime, data };
}

export function publicAttachment(row) {
  const { storage_locator, provenance_source, provenance_reason, ...metadata } = row;
  if (hseAttachmentTypes.includes(row.entity_type)) return metadata;
  const createdAt = metadata.created_at instanceof Date ? metadata.created_at.toISOString() : metadata.created_at;
  return { ...metadata, created_at: createdAt,
    provenance: provenance_source == null ? null : { source: provenance_source, reason: provenance_reason } };
}

export async function attachmentRecord(db, id, user, roles) {
  attachmentUser(user);
  const row = await idLookup(() => db.get('SELECT * FROM attachments WHERE id = ?', id));
  if (!row) fail(404, 'Attachment not found.', 'ATTACHMENT_NOT_FOUND');
  if (row.entity_type === 'client_message') {
    // Resolve the message through the caller's membership first: another site's
    // attachment is a 404, not a 403 that confirms the record exists.
    const message = await db.get(`SELECT m.* FROM client_messages m
      JOIN accessible_site_members a ON a.site_id = m.site_id AND a.user_id = ?
      WHERE m.id = ?`, user.id, row.entity_id);
    if (!message || message.site_id !== row.site_id) fail(404, 'Attachment not found.', 'ATTACHMENT_NOT_FOUND');
    await requireRole(db, row.site_id, user, roles);
    await requireModule(db, row.site_id, user, attachmentModules.client_message);
    // Reading stays possible after approval; removing the document follows the
    // same draft rule as uploading it.
    if (roles === DELETE_ROLES && !CLIENT_MESSAGE_ATTACHMENT_STATES.includes(message.state)) {
      fail(409, `The attachment cannot be removed while the message is ${message.state}.`, 'CLIENT_MESSAGE_LOCKED');
    }
    return row;
  }
  if (row.entity_type === 'document_revision') {
    // Resolve the revision through the caller's membership first: another site's
    // attachment is a 404, not a 403 that confirms the record exists.
    const revision = await db.get(`SELECT r.* FROM document_revisions r
      JOIN accessible_site_members a ON a.site_id = r.site_id AND a.user_id = ?
      WHERE r.id = ?`, user.id, row.entity_id);
    if (!revision || revision.site_id !== row.site_id) fail(404, 'Attachment not found.', 'ATTACHMENT_NOT_FOUND');
    if (!await moduleAllowed(db, row.site_id, user, 'documents')) {
      // S4-I2 Core consultation: a plain read (no roles) of the current issued
      // revision file of an active document stays open without the module;
      // every other read, and every write or delete, keeps the module gate.
      const document = roles === undefined
        ? await db.get('SELECT status, current_revision_id FROM documents WHERE id = ?', revision.document_id) : null;
      const issued = document ? await db.get("SELECT 1 FROM document_revision_events WHERE revision_id = ? AND event = 'issued' LIMIT 1", row.entity_id) : null;
      if (!document || document.status !== 'active' || document.current_revision_id !== row.entity_id || !issued) {
        await requireModule(db, row.site_id, user, attachmentModules.document_revision);
      }
    }
    // Reading stays possible after issue; removing the file follows the frozen
    // rule and is written by owner and editor only.
    if (roles) {
      await requireRole(db, row.site_id, user, roles);
      if (roles === DELETE_ROLES &&
          await db.get("SELECT 1 FROM document_revision_events WHERE revision_id = ? AND event = 'issued' LIMIT 1", row.entity_id)) {
        fail(409, 'A revision cannot be changed once it is issued.', 'DOCUMENT_REVISION_FROZEN');
      }
    }
    return row;
  }
  if (row.entity_type === 'correspondence') {
    // Resolve the correspondence through the caller's membership first: another
    // site's attachment is a 404, not a 403 that confirms the record exists.
    const entity = await db.get(`SELECT c.* FROM correspondence c
      JOIN accessible_site_members a ON a.site_id = c.site_id AND a.user_id = ?
      WHERE c.id = ?`, user.id, row.entity_id);
    if (!entity || entity.site_id !== row.site_id) fail(404, 'Attachment not found.', 'ATTACHMENT_NOT_FOUND');
    await requireModule(db, row.site_id, user, attachmentModules.correspondence);
    // Reading stays possible after transmission; removing the file follows the
    // same frozen rule and is written by owner and editor only.
    if (roles) {
      await requireRole(db, row.site_id, user, roles);
      await correspondenceFrozen(db, entity);
    }
    return row;
  }
  if (QUALITY_ATTACHMENT_TYPES.includes(row.entity_type)) {
    // Resolve the quality record through the caller's membership first: another
    // site's attachment is a 404, not a 403 that confirms the record exists.
    const entity = await qualityAttachmentEntity(db, row.entity_type, row.entity_id, user.id);
    if (!entity || entity.site_id !== row.site_id) fail(404, 'Attachment not found.', 'ATTACHMENT_NOT_FOUND');
    await requireModule(db, row.site_id, user, attachmentModules[row.entity_type]);
    // Reading stays possible after the freeze; removing a file follows the same
    // rule as uploading it.
    if (roles) {
      await requireRole(db, row.site_id, user, roles);
      await qualityAttachmentFrozen(row.entity_type, entity);
    }
    return row;
  }
  if (['hse_event', 'hse_inspection', 'deviation'].includes(row.entity_type)) {
    await attachmentEntity(db, row, user, roles);
    return row;
  }
  await requireRole(db, row.site_id, user, roles);
  await requireModule(db, row.site_id, user, attachmentModules[row.entity_type]);
  return row;
}

export async function createAttachment(db, input, user, storage = new S3Storage(), key) {
  object(input);
  const clientMessage = input.entity_type === 'client_message';
  const documentRevision = input.entity_type === 'document_revision';
  const correspondence = input.entity_type === 'correspondence';
  const quality = QUALITY_ATTACHMENT_TYPES.includes(input.entity_type);
  const singleDocument = clientMessage || documentRevision;
  // A message is written by owner and editor only, without the demo role that
  // internal attachments admit. A revision file, a correspondence file and a
  // quality file follow the same register rule.
  const writeRoles = clientMessage ? CLIENT_MESSAGE_ATTACHMENT_WRITE_ROLES
    : documentRevision ? DOCUMENT_REVISION_WRITE_ROLES
      : correspondence ? CORRESPONDENCE_WRITE_ROLES
        : quality ? QUALITY_NCR_WRITE_ROLES : EDIT_ROLES;
  const { siteId, entityId } = await attachmentEntity(db, input, user, writeRoles);
  const { filename, mime, data } = attachmentData(input, { clientMessage, documentRevision, correspondence, quality });
  const hse = hseAttachmentTypes.includes(input.entity_type);
  // Evidence also uses repository authorization and the place registry. A
  // client message, register document, correspondence or quality file is not
  // evidence of an internal place.
  const evidence = hse || singleDocument || correspondence || quality ? null : await import('./attachment-evidence.mjs');
  const provenance = evidence?.uploadProvenance(input.provenance);
  const target = evidence && input.location !== undefined ? evidence.evidenceTarget(input.location) : null;
  const id = randomUUID();
  const sha256 = createHash('sha256').update(data).digest('hex');
  if (input.entity_type === 'hse_inspection') {
    const existing = await db.get(`SELECT * FROM attachments
      WHERE site_id = ? AND entity_type = 'hse_inspection' AND entity_id = ?
        AND uploaded_by = ? AND filename = ? AND content_sha256 = ?
      LIMIT 1`, siteId, entityId, user.id, filename, sha256);
    if (existing) return publicAttachment(existing);
  }
  const locator = `attachments/${siteId}/${id}/v1`;
  const authorizeReplay = async () => {
    await attachmentEntity(db, input, user, writeRoles);
    if (target) await evidence.authorizeEvidenceTarget(db, siteId, target, user);
  };
  const replayOptions = evidence?.evidenceReplay({ route: 'POST /api/attachments', key, user,
    payload: [siteId, input.entity_type, entityId, filename, mime, sha256, provenance, target], status: 201, authorizeReplay });
  const previous = evidence && await evidence.findUploadReplay(db, replayOptions);
  if (previous) return previous.body;
  if (target) await evidence.prepareEvidenceTarget(db, siteId, target, user);

  const cleanup = async () => {
    try { await storage.delete(locator); }
    catch { throw new ObjectStorageError('ATTACHMENT_CLEANUP_FAILED'); }
  };
  // Unique keys and conditional PUT prevent replacement of an existing object.
  try {
    await storage.put(locator, data, { mime, sha256 });
  } catch (error) {
    // A failed response can arrive after the store accepted the bytes, so the
    // object must be removed on every non-conflict failure. A client message has
    // no evidence module, and skipping cleanup for it would leave a stored
    // document that no row and no deletion path ever points at.
    if ((evidence || singleDocument || correspondence || quality) && error.code !== 'STORAGE_CONFLICT') await cleanup();
    throw error;
  }
  let result;
  try {
    const head = await storage.head(locator);
    if (head.sha256 !== sha256 || head.size !== data.length) {
      fail(502, 'Attachment readback checksum mismatch.', 'ATTACHMENT_CHECKSUM_MISMATCH');
    }
    // Metadata can echo a supplied checksum even if bytes are corrupted.
    // Verify actual stored bytes as well; never treat an ETag as SHA-256.
    const readback = await storage.get(locator);
    const digest = createHash('sha256');
    let size = 0;
    for await (const chunk of readback) {
      size += chunk.length;
      if (size > data.length) fail(502, 'Attachment readback size mismatch.', 'ATTACHMENT_CHECKSUM_MISMATCH');
      digest.update(chunk);
    }
    if (size !== data.length || digest.digest('hex') !== sha256) {
      fail(502, 'Attachment readback checksum mismatch.', 'ATTACHMENT_CHECKSUM_MISMATCH');
    }
    const save = async tx => {
      // Recheck scope and membership after the storage round trip. The site lock
      // comes first and in every path: deleteAttachment() takes the site and
      // then the message, so a message-then-site order here would deadlock two
      // concurrent replacements on PostgreSQL.
      if (evidence || singleDocument || correspondence || quality) await tx.run('UPDATE sites SET id = id WHERE id = ?', siteId);
      // Lock the message itself and advance its version: the document is part of
      // what the reviewer approves, so a concurrent transition must not accept a
      // version that predates this upload and freeze a document nobody saw.
      if (clientMessage) await tx.run('UPDATE client_messages SET version = version + 1 WHERE id = ?', entityId);
      // A correspondence freezes its recipient and file set on transmission:
      // changing a file advances the version so a stale reviewer cannot
      // snapshot a set they did not see.
      if (input.entity_type === 'correspondence') {
        await tx.run('UPDATE correspondence SET version = version + 1, updated_at = ? WHERE id = ?',
          new Date().toISOString(), entityId);
      }
      // A quality file is part of the set a response or a verification is about:
      // changing it advances the NCR version, so a stale reviewer cannot accept
      // a file set they never saw.
      if (input.entity_type === 'quality_ncr') {
        await tx.run('UPDATE quality_ncrs SET version = version + 1, updated_at = ? WHERE id = ?',
          new Date().toISOString(), entityId);
      }
      // A WIR file is part of the set the inspector attests: changing it advances
      // the WIR version, so a stale inspector cannot sign a set they never saw.
      if (input.entity_type === 'quality_wir') {
        await tx.run('UPDATE quality_wirs SET version = version + 1, updated_at = ? WHERE id = ?',
          new Date().toISOString(), entityId);
      }
      const current = await attachmentEntity(tx, input, user, writeRoles);
      if (current.siteId !== siteId) fail(403, 'Attachment entity changed site.', 'FORBIDDEN');
      // A message and a revision have one document, not a collection: the
      // previous one goes in the same transaction that writes the new one, and
      // only if no published handover revision froze it.
      let replaced = [];
      if (singleDocument) {
        const rows = await tx.all(`SELECT id, storage_locator FROM attachments
          WHERE site_id = ? AND entity_type = ? AND entity_id = ?`, siteId, input.entity_type, entityId);
        replaced = rows.map(row => row.storage_locator);
        if (rows.length) {
          await releaseAttachmentReferences(tx, rows.map(row => row.id));
          await tx.run(`DELETE FROM attachments
            WHERE site_id = ? AND entity_type = ? AND entity_id = ?`, siteId, input.entity_type, entityId);
        }
      }
      const file = await tx.get(`INSERT INTO attachments (id, site_id, entity_type, entity_id, filename, mime, size,
        content_sha256, storage_locator, manifest_version, uploaded_by, created_at, provenance_source, provenance_reason)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'v1', ?, ?, ?, ?) RETURNING *`,
      id, siteId, input.entity_type, entityId, filename, mime, data.length, sha256, locator, user.id,
      new Date().toISOString(), provenance?.source ?? null, provenance?.reason ?? null);
      if (evidence) await evidence.recordUploadLocation(tx, file, target, user);
      // The version the caller must use from now on: it advanced with the upload,
      // so the response carries it instead of leaving a stale value behind.
      const version = clientMessage
        ? (await tx.get('SELECT version FROM client_messages WHERE id = ?', entityId))?.version
        : undefined;
      // The upload is part of the message's trail: the entity is the message,
      // the attachment is the payload the event describes.
      if (clientMessage) {
        await appendAuditEvent(tx, { entityType: 'client_message', action: 'create', entityId, actor: user.id,
          at: new Date().toISOString(), after: {
            id: file.id, site_id: file.site_id, entity_type: file.entity_type, entity_id: file.entity_id,
            filename: file.filename, mime: file.mime, size: file.size,
            content_sha256: file.content_sha256, uploaded_by: file.uploaded_by,
          } });
      }
      return clientMessage ? { file: { ...publicAttachment(file), message_version: version }, replaced }
        : documentRevision ? { file: publicAttachment(file), replaced }
          : publicAttachment(file);
    };
    result = evidence ? (await evidence.commitUpload(db, replayOptions, save)).body : await db.transaction(save);
  } catch (error) {
    await cleanup();
    throw error;
  }
  if (singleDocument) {
    // The metadata already points at the new document. A failed cleanup leaves
    // an unreferenced object behind; it must not fail a committed upload.
    for (const old of result.replaced) {
      try { await storage.delete(old); }
      catch { console.error('Attachment replacement left an orphan object.'); }
    }
    return result.file;
  }
  // A concurrent request can win the reservation after both have staged bytes.
  if (result.id !== id) await cleanup();
  return result;
}

export async function listAttachments(db, input, user) {
  object(input);
  attachmentUser(user);
  const siteId = attachmentId(input.site_id, 'site_id');
  const role = await requireRole(db, siteId, user);
  const clauses = ['site_id = ?'], values = [siteId];
  if (input.entity_type !== undefined) {
    if (typeof input.entity_type !== 'string' || !Object.hasOwn(attachmentTables, input.entity_type)) fail(400, 'Invalid entity_type.', 'VALIDATION_ERROR');
    if (hseAttachmentTypes.includes(input.entity_type)) await requireRole(db, siteId, user, HSE_READ_ROLES);
    await requireModule(db, siteId, user, attachmentModules[input.entity_type]);
    clauses.push('entity_type = ?'); values.push(input.entity_type);
  }
  if (input.entity_id !== undefined) {
    try { await attachmentEntity(db, input, user); }
    catch (error) {
      if (error.code === 'HSE_NOT_FOUND') return [];
      throw error;
    }
    clauses.push('entity_id = ?'); values.push(attachmentId(input.entity_id, 'entity_id'));
  }
  clauses.push(`(entity_type <> 'hse_event' OR EXISTS (SELECT 1 FROM hse_events
    WHERE hse_events.id = attachments.entity_id AND hse_events.site_id = attachments.site_id AND hse_events.deleted_at IS NULL))`);
  clauses.push(`(entity_type <> 'hse_inspection' OR EXISTS (SELECT 1 FROM hse_inspections
    WHERE hse_inspections.id = attachments.entity_id AND hse_inspections.site_id = attachments.site_id))`);
  clauses.push(`(entity_type <> 'deviation' OR EXISTS (SELECT 1 FROM deviations
    WHERE deviations.id = attachments.entity_id AND deviations.site_id = attachments.site_id))`);
  clauses.push(`(entity_type <> 'client_message' OR EXISTS (SELECT 1 FROM client_messages
    WHERE client_messages.id = attachments.entity_id AND client_messages.site_id = attachments.site_id))`);
  clauses.push(`(entity_type <> 'document_revision' OR EXISTS (SELECT 1 FROM document_revisions
    WHERE document_revisions.id = attachments.entity_id AND document_revisions.site_id = attachments.site_id))`);
  clauses.push(`(entity_type <> 'correspondence' OR EXISTS (SELECT 1 FROM correspondence
    WHERE correspondence.id = attachments.entity_id AND correspondence.site_id = attachments.site_id))`);
  const rows = await db.all(`SELECT * FROM attachments WHERE ${clauses.join(' AND ')} ORDER BY created_at, id`, ...values);
  const visible = [];
  for (const row of rows) {
    if (hseAttachmentTypes.includes(row.entity_type) && !HSE_READ_ROLES.includes(role)) continue;
    if (await moduleAllowed(db, siteId, user, attachmentModules[row.entity_type])) visible.push(publicAttachment(row));
  }
  return visible;
}

export async function getAttachment(db, id, user, storage = new S3Storage()) {
  const row = await attachmentRecord(db, id, user);
  return { ...publicAttachment(row), stream: await storage.get(row.storage_locator) };
}

export async function deleteAttachment(db, id, user, storage = new S3Storage()) {
  await db.transaction(async tx => {
    let row = await attachmentRecord(tx, id, user, DELETE_ROLES);
    const inspectionEvidence = row.entity_type === 'hse_inspection';
    const evidence = hseAttachmentTypes.includes(row.entity_type) || row.entity_type === 'client_message'
      || row.entity_type === 'document_revision' || row.entity_type === 'correspondence'
      || QUALITY_ATTACHMENT_TYPES.includes(row.entity_type)
      ? null : await import('./attachment-evidence.mjs');
    // Serialize deletion with dossier publication, which re-resolves and freezes references.
    await tx.run('UPDATE sites SET id = id WHERE id = ?', row.site_id);
    // A message attachment also serializes with the message's own transitions,
    // and removing the document advances its version for the same reason an
    // upload does: the reviewer approves the document that was there.
    if (row.entity_type === 'client_message') {
      await tx.run('UPDATE client_messages SET version = version + 1 WHERE id = ?', row.entity_id);
    }
    if (row.entity_type === 'correspondence') {
      await tx.run('UPDATE correspondence SET version = version + 1, updated_at = ? WHERE id = ?',
        new Date().toISOString(), row.entity_id);
    }
    if (row.entity_type === 'quality_ncr') {
      await tx.run('UPDATE quality_ncrs SET version = version + 1, updated_at = ? WHERE id = ?',
        new Date().toISOString(), row.entity_id);
    }
    if (row.entity_type === 'quality_wir') {
      await tx.run('UPDATE quality_wirs SET version = version + 1, updated_at = ? WHERE id = ?',
        new Date().toISOString(), row.entity_id);
    }
    row = await attachmentRecord(tx, id, user, DELETE_ROLES);
    if (await tx.get(`SELECT 1 FROM handover_revision_refs AS handover_ref
      JOIN handover_dossier_revisions AS revision ON revision.id = handover_ref.revision_id
      WHERE handover_ref.ref_id = ? AND handover_ref.ref_kind IN ('document', 'evidence')
        AND revision.status IN ('published', 'superseded') LIMIT 1`, row.id)) {
      fail(409, 'This attachment is frozen in a handover revision.', 'HANDOVER_REVISION_IN_USE');
    }
    await tx.run(`DELETE FROM handover_revision_refs
      WHERE ref_id = ? AND ref_kind IN ('document', 'evidence')
        AND revision_id IN (SELECT id FROM handover_dossier_revisions WHERE status = 'draft')`, row.id);
    if (inspectionEvidence && await tx.get('SELECT id FROM hse_inspection_items WHERE evidence_attachment_id = ? LIMIT 1', row.id)) {
      fail(409, 'This attachment is linked to an inspection item.', 'ATTACHMENT_EVIDENCE_IN_USE');
    }
    if (row.entity_type === 'task') {
      await tx.run('UPDATE tasks SET id = id WHERE id = ?', row.entity_id);
      row = await attachmentRecord(tx, id, user, DELETE_ROLES);
      if (await tx.get('SELECT id FROM tasks WHERE acceptance_document_id = ?', row.id)) {
        fail(409, 'This attachment is referenced by a formal acceptance.', 'TASK_ACCEPTANCE_DOCUMENT_IN_USE');
      }
      if (await tx.get('SELECT id FROM task_events WHERE evidence_attachment_id = ? LIMIT 1', row.id)) {
        fail(409, 'This attachment is referenced by a task verification.', 'TASK_VERIFICATION_DOCUMENT_IN_USE');
      }
    }
    if (evidence && await evidence.attachmentHasHistory(tx, row)) {
      fail(409, 'This attachment is retained in the evidence history.', 'ATTACHMENT_EVIDENCE_IN_USE');
    }
    await tx.run('DELETE FROM attachments WHERE id = ?', row.id);
    // A storage failure rolls SQL back, preserving metadata for a retry.
    await storage.delete(row.storage_locator);
  });
}

async function clientMessageScope(db, siteId, messageId, user) {
  attachmentUser(user);
  const site = attachmentId(siteId, 'site_id');
  const message = attachmentId(messageId, 'message_id');
  // The membership join is the site scope: a message of another site is a 404
  // before any attachment row is read or written.
  const row = await db.get(`SELECT m.id FROM client_messages m
    JOIN accessible_site_members a ON a.site_id = m.site_id AND a.user_id = ?
    WHERE m.id = ? AND m.site_id = ?`, user.id, message, site);
  if (!row) fail(404, 'Unknown client message.', 'MESSAGE_NOT_FOUND');
  return { siteId: site, messageId: message };
}

export async function createClientMessageAttachment(db, input, user, storage = new S3Storage(), key) {
  object(input);
  const scope = await clientMessageScope(db, input.site_id, input.message_id, user);
  return createAttachment(db, {
    entity_type: 'client_message',
    entity_id: scope.messageId,
    site_id: scope.siteId,
    filename: input.filename,
    content_type: input.content_type,
    data_base64: input.data_base64,
  }, user, storage, key);
}

export async function getClientMessageAttachment(db, siteId, messageId, user, storage = new S3Storage()) {
  const scope = await clientMessageScope(db, siteId, messageId, user);
  const row = await db.get(`SELECT id FROM attachments
    WHERE site_id = ? AND entity_type = 'client_message' AND entity_id = ?`, scope.siteId, scope.messageId);
  if (!row) fail(404, 'Client message has no attachment.', 'ATTACHMENT_NOT_FOUND');
  return getAttachment(db, row.id, user, storage);
}

export async function deleteClientMessageAttachment(db, siteId, messageId, user, storage = new S3Storage()) {
  const scope = await clientMessageScope(db, siteId, messageId, user);
  const row = await db.get(`SELECT id FROM attachments
    WHERE site_id = ? AND entity_type = 'client_message' AND entity_id = ?`, scope.siteId, scope.messageId);
  if (!row) fail(404, 'Client message has no attachment.', 'ATTACHMENT_NOT_FOUND');
  await deleteAttachment(db, row.id, user, storage);
}

// Called inside the message's own delete transaction. The attachment rows go
// with the message; the returned locators are removed from storage after the
// commit, so a rollback never leaves a message whose document is gone.
// A published or superseded handover revision freezes the documents it
// references. Every path that removes an attachment row must respect that, not
// only DELETE /api/attachments: a message replacement and a message delete can
// otherwise destroy evidence that a dossier already published. Draft references
// are released with the row, as deleteAttachment does.
async function releaseAttachmentReferences(tx, ids) {
  if (!ids.length) return;
  const placeholders = ids.map(() => '?').join(', ');
  if (await tx.get(`SELECT 1 FROM handover_revision_refs AS handover_ref
    JOIN handover_dossier_revisions AS revision ON revision.id = handover_ref.revision_id
    WHERE handover_ref.ref_id IN (${placeholders}) AND handover_ref.ref_kind IN ('document', 'evidence')
      AND revision.status IN ('published', 'superseded') LIMIT 1`, ...ids)) {
    fail(409, 'This attachment is frozen in a handover revision.', 'HANDOVER_REVISION_IN_USE');
  }
  await tx.run(`DELETE FROM handover_revision_refs
    WHERE ref_id IN (${placeholders}) AND ref_kind IN ('document', 'evidence')
      AND revision_id IN (SELECT id FROM handover_dossier_revisions WHERE status = 'draft')`, ...ids);
}

export async function removeClientMessageAttachments(tx, messageId, siteId) {
  // Serialize with dossier publication, which re-resolves and freezes references.
  if (siteId) await tx.run('UPDATE sites SET id = id WHERE id = ?', siteId);
  const rows = await tx.all(`SELECT id, storage_locator FROM attachments
    WHERE entity_type = 'client_message' AND entity_id = ?`, messageId);
  if (rows.length) {
    await releaseAttachmentReferences(tx, rows.map(row => row.id));
    await tx.run(`DELETE FROM attachments WHERE entity_type = 'client_message' AND entity_id = ?`, messageId);
  }
  return rows.map(row => row.storage_locator);
}
