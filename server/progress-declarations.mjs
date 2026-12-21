// Supervisor progress declarations on Site Progress items.
//
// A declaration is the supervisor's own statement about an item. It is kept
// distinct from the imported progress value: nothing here rewrites
// progress_pct, planned progress or any derived measurement. A verification is
// recorded on the declaration, so "declared 60%" and "verified 55%" stay two
// facts with two authors and two instants.
//
// One open declaration exists per item. Every later write names the version it
// read; a stale or missing version is a conflict, never a silent overwrite.
// Each write appends one history row and one cross-entity audit event in the
// same transaction as the change they describe.

import { randomUUID } from 'node:crypto';
import { appendAuditEvent } from './audit.mjs';
import { assertItpProgressReleased, lockItpProgressItem } from './itp.mjs';
import { requireModule } from './module-access.mjs';
import { memberProgressPerimeter, progressPerimeterClause } from './progress-perimeter.mjs';
import { DEMO_ROLE, RepositoryError, requireRole } from './repository.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_NOTE = 2000;
const NOTE_MIN = 3;
const RECONCILE_ROLES = ['owner', 'editor', DEMO_ROLE, 'site_manager'];
// The site roles that may write a declaration. The supervisor and the field
// verifier are held to the derived "own activities" perimeter (the 088 template
// gives the supervisor write scope 'assigned'; the verifier's verify scope is
// likewise per assignment in practice). Owner, editor, demo and site manager
// keep the site-wide write scope their template already grants. A viewer never
// writes progress, which matches the existing progress write path (EDIT_ROLES).
// The supervisor role is not assignable yet (site_members CHECK predates 088);
// the perimeter rule is therefore exercised through the verifier role.
const DECLARE_ROLES = ['owner', 'editor', DEMO_ROLE, 'site_manager', 'supervisor', 'verifier'];
const OMNISCOPE_ROLES = new Set(['owner', 'editor', DEMO_ROLE, 'site_manager']);

const fail = (status, message, code) => { throw new RepositoryError(status, message, code); };
const unauthenticated = () => new RepositoryError(401, 'Authentication required.', 'UNAUTHENTICATED');
const itemMissing = () => new RepositoryError(404, 'Site progress item not found.', 'SITE_PROGRESS_ITEM_NOT_FOUND');
const declarationMissing = () => new RepositoryError(404, 'Progress declaration not found.', 'PROGRESS_DECLARATION_NOT_FOUND');
const conflict = () => new RepositoryError(409,
  'The declaration changed while you were writing it.', 'PROGRESS_DECLARATION_CONFLICT');
const selfVerify = () => new RepositoryError(403,
  'A declaration cannot be reconciled by its author.', 'PROGRESS_DECLARATION_SELF_VERIFY');
const outsidePerimeter = () => new RepositoryError(403,
  'The item is outside your own activities.', 'PROGRESS_DECLARATION_OUTSIDE_PERIMETER');
const roleForbidden = () => new RepositoryError(403, 'Insufficient site role.', 'ROLE_FORBIDDEN');

function validId(value, field) {
  if (typeof value !== 'string' || !uuid.test(value)) fail(400, `Invalid ${field}.`, 'VALIDATION_ERROR');
  return value.toLowerCase();
}

function inputObject(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    fail(400, 'Expected a JSON object.', 'VALIDATION_ERROR');
  }
  return input;
}

function percentValue(value, field = 'percent') {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) {
    fail(400, `${field} must be a number between 0 and 100.`, 'VALIDATION_ERROR');
  }
  return value;
}

function noteValue(value, { required = false, min = 1 } = {}) {
  if (value === undefined || value === null) {
    if (required) fail(400, 'A note is required.', 'VALIDATION_ERROR');
    return null;
  }
  if (typeof value !== 'string') fail(400, 'Invalid note.', 'VALIDATION_ERROR');
  const note = value.trim();
  if (!note) {
    if (required) fail(400, 'A note is required.', 'VALIDATION_ERROR');
    return null;
  }
  if (note.length < min) fail(400, `A note of at least ${min} characters is required.`, 'VALIDATION_ERROR');
  if (note.length > MAX_NOTE) fail(400, 'The note is too long.', 'VALIDATION_ERROR');
  return note;
}

// A missing version is handled by the caller after it has read the declaration:
// it is a concurrency conflict there, not a malformed request. A supplied
// version that is not a positive integer is malformed.
function versionValue(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    fail(400, 'version must be a positive integer.', 'VALIDATION_ERROR');
  }
  return value;
}

const percentLabel = value => `${Number(value)}%`;

async function membershipOf(db, siteId, userId) {
  return db.get('SELECT role FROM accessible_site_members WHERE site_id = ? AND user_id = ?', siteId, userId);
}

// The declaration row plus the item it belongs to, when that item still
// exists. A LEFT JOIN keeps a declaration detached by a later import readable
// by id; the site check still refuses a row whose item belongs to another site.
async function findDeclaration(db, id) {
  return db.get(`SELECT d.* FROM progress_declarations d
    LEFT JOIN site_progress_items i ON i.id = d.site_progress_item_id AND i.site_id = d.site_id
    WHERE d.id = ? AND (d.site_progress_item_id IS NULL OR i.id IS NOT NULL)`, id);
}

async function findItem(db, id) {
  return db.get('SELECT id, site_id FROM site_progress_items WHERE id = ?', id);
}

async function perimeterAllows(db, item, user) {
  const perimeter = await memberProgressPerimeter(db, item.site_id, user.id);
  const fragment = progressPerimeterClause(perimeter.teamId);
  return Boolean(await db.get(`SELECT 1 FROM site_progress_items s
    WHERE s.id = ? AND s.site_id = ? AND ${fragment.sql}`, item.id, item.site_id, ...fragment.values));
}

// Reads hide an out-of-perimeter item as not found: a member must not learn that
// an item outside their own activities exists. Writes answer 403, because the
// caller already named the item and the refusal has to be explicit.
async function requirePerimeter(db, item, user, status) {
  if (await perimeterAllows(db, item, user)) return;
  if (status === 404) throw itemMissing();
  throw outsidePerimeter();
}

async function requireReconcileRole(db, siteId, user) {
  try {
    await requireRole(db, siteId, user, RECONCILE_ROLES);
  } catch (error) {
    // The role gate already reports 404 for an unknown site; only the
    // insufficient-role answer is renamed to the contract of this module.
    if (error instanceof RepositoryError && error.status === 403) throw roleForbidden();
    throw error;
  }
}

function publicDeclaration(row) {
  if (!row) return null;
  return {
    ...row,
    declared_percent: Number(row.declared_percent),
    verified_percent: row.verified_percent == null ? null : Number(row.verified_percent),
    version: Number(row.version),
  };
}

function publicEvent(row) {
  return {
    ...row,
    from_percent: row.from_percent == null ? null : Number(row.from_percent),
    to_percent: row.to_percent == null ? null : Number(row.to_percent),
    version: Number(row.version),
  };
}

async function insertEvent(tx, { declarationId, siteId, event, from, to, actor, at, note, version }) {
  await tx.run(`INSERT INTO progress_declaration_events
    (id, declaration_id, site_id, event, from_percent, to_percent, actor_id, at, note, version)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  randomUUID(), declarationId, siteId, event, from, to, actor, at, note, version);
}

// Declare, or supersede the open declaration. A redeclaration returns the row to
// 'declared' and clears the previous verification: the new statement has not
// been verified yet, and keeping the old verification on new numbers would be a
// silent claim nobody made.
export async function declareProgress(db, itemId, input, user) {
  if (!user?.id) throw unauthenticated();
  const id = validId(itemId, 'item id');
  const payload = inputObject(input);
  const percent = percentValue(payload.percent);
  const note = noteValue(payload.note);
  const requestedVersion = versionValue(payload.version);

  try {
    return await db.transaction(async tx => {
      const item = await findItem(tx, id);
      if (!item) throw itemMissing();
      const membership = await membershipOf(tx, item.site_id, user.id);
      // A login that is not a member of the item's site learns nothing about it.
      if (!membership) throw itemMissing();
      await requireModule(tx, item.site_id, user, 'progress');
      await requireRole(tx, item.site_id, user, DECLARE_ROLES);
      if (!OMNISCOPE_ROLES.has(membership.role)) await requirePerimeter(tx, item, user, 403);

      // Serialize with ITP creation/release before reading either the holds or
      // the declaration. The gate and the write commit in this same transaction.
      await lockItpProgressItem(tx, item.id, item.site_id);
      await assertItpProgressReleased(tx, item.id, item.site_id);
      const existing = await tx.get(`SELECT * FROM progress_declarations
        WHERE site_id = ? AND site_progress_item_id = ?`, item.site_id, item.id);
      const at = new Date().toISOString();

      if (!existing) {
        // The first declaration is version 1. A caller that names another
        // revision thinks something already exists, so it is a conflict.
        if (requestedVersion != null && requestedVersion !== 1) throw conflict();
        const declarationId = randomUUID();
        await tx.run(`INSERT INTO progress_declarations
          (id, site_id, site_progress_item_id, declared_percent, declared_by, declared_at, note,
           state, verified_percent, verified_by, verified_at, version, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'declared', NULL, NULL, NULL, 1, ?, ?)`,
        declarationId, item.site_id, item.id, percent, user.id, at, note, at, at);
        await insertEvent(tx, {
          declarationId, siteId: item.site_id, event: 'declared', from: null, to: percent,
          actor: user.id, at, note, version: 1,
        });
        const after = await tx.get('SELECT * FROM progress_declarations WHERE id = ?', declarationId);
        await appendAuditEvent(tx, {
          entityType: 'progress_declaration', action: 'create', after, actor: user.id, at,
          note: `Declared ${percentLabel(percent)}`,
        });
        return publicDeclaration(after);
      }

      if (requestedVersion == null || Number(existing.version) !== requestedVersion) throw conflict();
      const nextVersion = Number(existing.version) + 1;
      const updated = await tx.run(`UPDATE progress_declarations
        SET declared_percent = ?, declared_by = ?, declared_at = ?, note = ?, state = 'declared',
            verified_percent = NULL, verified_by = NULL, verified_at = NULL,
            version = version + 1, updated_at = ?
        WHERE id = ? AND site_id = ? AND version = ?`,
      percent, user.id, at, note, at, existing.id, item.site_id, Number(existing.version));
      // Zero rows means another writer advanced the version between the read and
      // this statement: a conflict, never a silent restore of older values.
      if (Number(updated?.rowCount ?? 1) === 0) throw conflict();
      await insertEvent(tx, {
        declarationId: existing.id, siteId: item.site_id, event: 'redeclared',
        from: Number(existing.declared_percent), to: percent,
        actor: user.id, at, note, version: nextVersion,
      });
      const after = await tx.get('SELECT * FROM progress_declarations WHERE id = ?', existing.id);
      await appendAuditEvent(tx, {
        entityType: 'progress_declaration', action: 'update', before: existing, after, actor: user.id, at,
        note: `Redeclared ${percentLabel(percent)}`,
      });
      return publicDeclaration(after);
    });
  } catch (error) {
    // Two first declarations can race past the read; the unique key is the
    // authority, and the loser answers the same conflict as a stale version.
    if (db.isUniqueViolation(error)) throw conflict();
    throw error;
  }
}

// Verify or reject an open declaration. The author can never reconcile their own
// statement, owners included: the point of the verification is a second person.
export async function reconcileProgressDeclaration(db, declarationId, input, user) {
  if (!user?.id) throw unauthenticated();
  const id = validId(declarationId, 'declaration id');
  const payload = inputObject(input);
  const decision = typeof payload.decision === 'string' ? payload.decision.trim() : '';
  if (!['verified', 'rejected'].includes(decision)) {
    fail(400, 'decision must be verified or rejected.', 'VALIDATION_ERROR');
  }
  const verifiedPercent = decision === 'verified'
    ? percentValue(payload.verified_percent, 'verified_percent')
    : null;
  if (decision === 'rejected' && payload.verified_percent !== undefined && payload.verified_percent !== null) {
    fail(400, 'verified_percent is not accepted when rejecting.', 'VALIDATION_ERROR');
  }
  const note = noteValue(payload.note, { required: decision === 'rejected', min: NOTE_MIN });
  const requestedVersion = versionValue(payload.version);

  return db.transaction(async tx => {
    const declaration = await findDeclaration(tx, id);
    if (!declaration) throw declarationMissing();
    const membership = await membershipOf(tx, declaration.site_id, user.id);
    if (!membership) throw declarationMissing();
    await requireModule(tx, declaration.site_id, user, 'progress');
    await requireReconcileRole(tx, declaration.site_id, user);
    // A retired projection row cannot be verified: the item it described is gone.
    if (declaration.site_progress_item_id == null) {
      fail(409, 'The Site Progress item of this declaration no longer exists.', 'PROGRESS_DECLARATION_ITEM_RETIRED');
    }
    if (declaration.declared_by === user.id) throw selfVerify();
    if (requestedVersion == null || Number(declaration.version) !== requestedVersion) throw conflict();

    const at = new Date().toISOString();
    const nextVersion = Number(declaration.version) + 1;
    const verified = decision === 'verified';
    const updated = await tx.run(`UPDATE progress_declarations
      SET state = ?, verified_percent = ?, verified_by = ?, verified_at = ?,
          version = version + 1, updated_at = ?
      WHERE id = ? AND site_id = ? AND version = ?`,
    decision, verified ? verifiedPercent : null, verified ? user.id : null, verified ? at : null,
    at, declaration.id, declaration.site_id, Number(declaration.version));
    if (Number(updated?.rowCount ?? 1) === 0) throw conflict();

    await insertEvent(tx, {
      declarationId: declaration.id, siteId: declaration.site_id, event: decision,
      from: Number(declaration.declared_percent), to: verified ? verifiedPercent : null,
      actor: user.id, at, note, version: nextVersion,
    });
    const after = await tx.get('SELECT * FROM progress_declarations WHERE id = ?', declaration.id);
    await appendAuditEvent(tx, {
      entityType: 'progress_declaration', action: 'update', before: declaration, after,
      actor: user.id, at,
      note: verified ? `Verified ${percentLabel(verifiedPercent)}` : `Rejected: ${note}`,
    });
    return publicDeclaration(after);
  });
}

// The open declaration of an item, if any, as one row list. Reading follows the
// same perimeter as declaring, but an item outside the perimeter is answered as
// not found so its existence is not disclosed.
export async function listProgressDeclarations(db, itemId, user) {
  if (!user?.id) throw new RepositoryError(401, 'Authentication required.', 'UNAUTHENTICATED');
  const id = validId(itemId, 'item id');
  const item = await findItem(db, id);
  if (!item) throw itemMissing();
  const membership = await membershipOf(db, item.site_id, user.id);
  if (!membership) throw itemMissing();
  await requireModule(db, item.site_id, user, 'progress');
  if (!OMNISCOPE_ROLES.has(membership.role)) await requirePerimeter(db, item, user, 404);
  const rows = await db.all(`SELECT d.*, u.name AS declared_by_name, v.name AS verified_by_name
    FROM progress_declarations d
    LEFT JOIN users u ON u.id = d.declared_by
    LEFT JOIN users v ON v.id = d.verified_by
    WHERE d.site_id = ? AND d.site_progress_item_id = ?
    ORDER BY d.declared_at, d.id`, item.site_id, item.id);
  return rows.map(publicDeclaration);
}

// The declaration's own history, oldest first. Whoever may read the declaration
// may read how it got where it is.
export async function listProgressDeclarationEvents(db, declarationId, user) {
  if (!user?.id) throw new RepositoryError(401, 'Authentication required.', 'UNAUTHENTICATED');
  const id = validId(declarationId, 'declaration id');
  const declaration = await findDeclaration(db, id);
  if (!declaration) throw declarationMissing();
  const membership = await membershipOf(db, declaration.site_id, user.id);
  if (!membership) throw declarationMissing();
  await requireModule(db, declaration.site_id, user, 'progress');
  if (!OMNISCOPE_ROLES.has(membership.role)) {
    // A detached declaration has no item to derive a perimeter from: only the
    // site-wide roles that see every declaration may read its history.
    const item = declaration.site_progress_item_id == null ? null : await findItem(db, declaration.site_progress_item_id);
    if (!item || !await perimeterAllows(db, item, user)) throw declarationMissing();
  }
  const rows = await db.all(`SELECT e.id, e.declaration_id, e.site_id, e.event, e.from_percent,
      e.to_percent, e.actor_id, u.name AS actor_name, e.at, e.note, e.version
    FROM progress_declaration_events e
    LEFT JOIN users u ON u.id = e.actor_id
    WHERE e.declaration_id = ?
    ORDER BY e.version, e.at, e.id`, declaration.id);
  return rows.map(publicEvent);
}
