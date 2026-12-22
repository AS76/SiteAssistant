import { randomUUID } from 'node:crypto';
import { appendAuditEvent } from './audit.mjs';
import {
  effectiveReleaseState, RELEASED_RELEASE_STATES, releaseDecisionCoverage, RELEASE_SCOPE_KINDS, scopedDossier, scopedRevision,
} from './handover-releases.mjs';
import { moduleAllowed, requireModule } from './module-access.mjs';
import { fail, invalid, lockSite, requireUser, scopedReference, text, uuid, validateInput } from './place-asset-scope.mjs';
import { blockingPunchItemForArea } from './punch-list.mjs';
import { ROLES, requireRole } from './repository.mjs';

// C-10 links the released scope of a dossier to the execution records. It is a
// prerequisite, never an authorisation: a link records that a transition needs a
// valid release, the effective state is read at every check (C-09), and progress
// neither records nor replaces a release.
export const EXECUTION_TARGET_KINDS = ['wbs', 'task', 'deviation'];
// `access` is the prerequisite of the explicit access check and the only one a
// WBS node or a deviation can carry. The others are the task transition actions.
export const EXECUTION_REQUIREMENTS = ['access', 'start', 'submit', 'verify', 'reopen'];
const TARGET_KIND_LABELS = { wbs: 'WBS node', task: 'Task', deviation: 'Deviation' };
// Resolving a target reads the module that owns it, exactly as the ordinary
// routes do: a member denied `wbs`, `tasks` or `deviations` must not reach the
// same records through a handover link.
const TARGET_KIND_MODULES = { wbs: 'wbs', task: 'tasks', deviation: 'deviations' };
const MAX_REASON = 2000;

function instantText(value) {
  if (value == null) return null;
  const parsed = value instanceof Date ? value : new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : String(value);
}

export function publicExecutionLink(row) {
  return {
    id: row.id,
    site_id: row.site_id,
    dossier_id: row.dossier_id,
    revision_id: row.revision_id,
    scope: {
      kind: row.scope_kind, ref_id: row.scope_ref_id,
      label: row.scope_label, status: row.scope_status,
    },
    target: {
      kind: row.target_kind, id: row.target_id,
      label: row.target_label, status: row.target_status,
    },
    requirement: row.requirement,
    created_by_id: row.created_by_id,
    created_at: instantText(row.created_at),
    revoked_at: instantText(row.revoked_at),
    revoked_by_id: row.revoked_by_id,
    revoke_reason: row.revoke_reason,
    active: row.revoked_at == null,
  };
}

// The target is resolved with the same site scoping as every other reference:
// a record of another site is a cross-site reference for a member of that site
// and simply not found otherwise. The resolution is followed by the module
// permission of the target, so the link never becomes a side door to a module
// the member has been denied.
async function resolveTarget(db, kind, id, siteId, user) {
  if (kind === 'wbs') {
    const record = await db.get(`SELECT id, site_id, wbs_code, description, archived_at, missing_from_source
      FROM project_structure WHERE id = ?`, id);
    const row = await scopedReference(db, record, siteId, user, TARGET_KIND_LABELS[kind]);
    return {
      id: row.id,
      label: `${row.wbs_code}${row.description ? ` · ${row.description}` : ''}`,
      status: row.archived_at ? 'archived' : row.missing_from_source ? 'missing_from_source' : 'active',
    };
  }
  if (kind === 'task') {
    const record = await db.get('SELECT id, site_id, title, status FROM tasks WHERE id = ?', id);
    const row = await scopedReference(db, record, siteId, user, TARGET_KIND_LABELS[kind]);
    return { id: row.id, label: row.title, status: row.status };
  }
  const record = await db.get(`SELECT id, site_id, deviation_no, title,
    COALESCE(workflow_status, status) AS status FROM deviations WHERE id = ?`, id);
  const row = await scopedReference(db, record, siteId, user, TARGET_KIND_LABELS[kind]);
  return { id: row.id, label: `${row.deviation_no ?? 'no number'} · ${row.title ?? 'untitled'}`, status: row.status ?? null };
}

async function targetSummary(db, kind, id, siteId, user) {
  const summary = await resolveTarget(db, kind, id, siteId, user);
  await requireModule(db, siteId, user, TARGET_KIND_MODULES[kind]);
  return summary;
}

// The area of the revision the link refers to. It must already be a recorded
// reference of the revision: a free-text area could not be verified.
async function scopeSummary(db, revisionId, kind, refId) {
  const ref = await db.get(`SELECT ref_kind, ref_id, label, ref_status FROM handover_revision_refs
    WHERE revision_id = ? AND ref_kind = ? AND ref_id = ?`, revisionId, kind, refId);
  if (!ref) {
    fail(422, 'invalid_scope', 'The link names an area that is not part of this dossier revision.');
  }
  return { kind: ref.ref_kind, refId: ref.ref_id, label: ref.label, status: ref.ref_status };
}

function requirementInput(kind, requirement) {
  if (!EXECUTION_REQUIREMENTS.includes(requirement)) {
    invalid(`requirement must be one of ${EXECUTION_REQUIREMENTS.join(', ')}.`);
  }
  // A WBS node and a deviation have no state transition of their own: declaring
  // one would be a prerequisite nothing could ever honour.
  if (kind !== 'task' && requirement !== 'access') {
    invalid('Only a task link can require a specific transition; other targets can only require access.');
  }
  return requirement;
}

// A reader sees the snapshots of the links whose target module it may read. The
// frozen label and status of a task, a WBS node or a deviation are that module's
// data: the link must not hand them over to an account the module is denied.
async function readableTargetKinds(db, siteId, user) {
  const kinds = new Set();
  for (const kind of EXECUTION_TARGET_KINDS) {
    if (await moduleAllowed(db, siteId, user, TARGET_KIND_MODULES[kind])) kinds.add(kind);
  }
  return kinds;
}

export async function listExecutionLinks(db, { siteId, dossierId, targetKind, targetId, requirement } = {}, user) {
  requireUser(user);
  const site = uuid(siteId, 'siteId');
  const dossier = uuid(dossierId, 'dossierId');
  await scopedDossier(db, dossier, site, user);
  await requireRole(db, site, user, ROLES);
  const clauses = ['site_id = ?', 'dossier_id = ?'], values = [site, dossier];
  if (targetKind != null) {
    if (!EXECUTION_TARGET_KINDS.includes(targetKind)) {
      invalid(`target_kind must be one of ${EXECUTION_TARGET_KINDS.join(', ')}.`);
    }
    // An explicit filter is a request for that module's records: it is refused,
    // not silently emptied, when the module is not available.
    await requireModule(db, site, user, TARGET_KIND_MODULES[targetKind]);
    clauses.push('target_kind = ?');
    values.push(targetKind);
  }
  if (targetId != null) {
    clauses.push('target_id = ?');
    values.push(uuid(targetId, 'target_id'));
  }
  if (requirement != null) {
    if (!EXECUTION_REQUIREMENTS.includes(requirement)) {
      invalid(`requirement must be one of ${EXECUTION_REQUIREMENTS.join(', ')}.`);
    }
    clauses.push('requirement = ?');
    values.push(requirement);
  }
  const readable = await readableTargetKinds(db, site, user);
  const links = (await db.all(`SELECT * FROM handover_execution_links WHERE ${clauses.join(' AND ')}
    ORDER BY created_at DESC, id`, ...values))
    .filter(row => readable.has(row.target_kind))
    .map(publicExecutionLink);
  return { dossier_id: dossier, links };
}

export async function createExecutionLink(db, dossierId, input, user, { siteId } = {}) {
  requireUser(user);
  validateInput(input, ['revisionId', 'scopeKind', 'scopeRefId', 'targetKind', 'targetId', 'requirement']);
  const site = uuid(siteId, 'siteId');
  const dossier = uuid(dossierId, 'dossierId');
  const revisionId = uuid(input.revisionId, 'revisionId');
  if (!RELEASE_SCOPE_KINDS.includes(input.scopeKind)) {
    invalid(`scopeKind must be one of ${RELEASE_SCOPE_KINDS.join(', ')}.`);
  }
  const scopeKind = input.scopeKind;
  const scopeRefId = uuid(input.scopeRefId, 'scopeRefId');
  if (!EXECUTION_TARGET_KINDS.includes(input.targetKind)) {
    invalid(`targetKind must be one of ${EXECUTION_TARGET_KINDS.join(', ')}.`);
  }
  const targetKind = input.targetKind;
  const targetId = uuid(input.targetId, 'targetId');
  const requirement = requirementInput(targetKind, input.requirement);
  // The dossier is resolved outside the transaction so a cross-site address is
  // refused before any write lock is taken.
  await scopedDossier(db, dossier, site, user);
  return await db.transaction(async tx => {
    await lockSite(tx, site, user);
    const dossierRow = await scopedDossier(tx, dossier, site, user);
    const revision = await scopedRevision(tx, revisionId, site, dossier, user);
    // The link names the perimeter of one exact revision, as a release decision
    // does: a superseded revision keeps its history but cannot receive links.
    if (revision.status !== 'published' || dossierRow.current_revision_id !== revision.id) {
      fail(409, 'revision_not_current', 'An execution link must name the current published revision of the dossier.');
    }
    const scope = await scopeSummary(tx, revision.id, scopeKind, scopeRefId);
    const target = await targetSummary(tx, targetKind, targetId, site, user);
    const now = new Date().toISOString();
    let row;
    try {
      row = await tx.get(`INSERT INTO handover_execution_links
        (id, site_id, dossier_id, revision_id, scope_kind, scope_ref_id, scope_label, scope_status,
         target_kind, target_id, target_label, target_status, requirement,
         created_by_id, created_at, revoked_at, revoked_by_id, revoke_reason)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL) RETURNING *`,
      randomUUID(), site, dossier, revision.id, scopeKind, scopeRefId, scope.label, scope.status,
      targetKind, targetId, target.label, target.status, requirement, user.id, now);
    } catch (error) {
      if (tx.isUniqueViolation(error)) {
        fail(409, 'EXECUTION_LINK_EXISTS', 'An active link already declares this prerequisite.');
      }
      throw error;
    }
    await appendAuditEvent(tx, {
      entityType: 'handover_execution_link', action: 'create', after: row, actor: user.id, at: now,
      note: `Execution prerequisite declared: ${requirement}.`,
    });
    return publicExecutionLink(row);
  });
}

export async function revokeExecutionLink(db, dossierId, linkId, input, user, { siteId } = {}) {
  requireUser(user);
  validateInput(input, ['reason']);
  const site = uuid(siteId, 'siteId');
  const dossier = uuid(dossierId, 'dossierId');
  const link = uuid(linkId, 'linkId');
  const reason = text(input.reason, 'reason', { max: MAX_REASON });
  await scopedDossier(db, dossier, site, user);
  return await db.transaction(async tx => {
    await lockSite(tx, site, user);
    const current = await tx.get('SELECT * FROM handover_execution_links WHERE site_id = ? AND dossier_id = ? AND id = ?',
      site, dossier, link);
    if (!current) fail(404, 'EXECUTION_LINK_NOT_FOUND', 'Execution link not found.');
    if (current.revoked_at != null) fail(409, 'EXECUTION_LINK_NOT_ACTIVE', 'The execution link is already revoked.');
    // The revocation returns the revoked snapshot, so it reads the target module
    // like the listing does.
    await requireModule(tx, site, user, TARGET_KIND_MODULES[current.target_kind]);
    const now = new Date().toISOString();
    const revoked = await tx.get(`UPDATE handover_execution_links SET revoked_at = ?, revoked_by_id = ?, revoke_reason = ?
      WHERE id = ? AND site_id = ? AND revoked_at IS NULL RETURNING *`, now, user.id, reason, link, site);
    if (!revoked) fail(409, 'EXECUTION_LINK_NOT_ACTIVE', 'The execution link is already revoked.');
    await appendAuditEvent(tx, {
      entityType: 'handover_execution_link', action: 'delete', before: revoked, actor: user.id, at: now, note: reason,
    });
    return publicExecutionLink(revoked);
  });
}

async function activeLinks(db, siteId, targetKind, targetId, requirement) {
  return await db.all(`SELECT * FROM handover_execution_links
    WHERE site_id = ? AND target_kind = ? AND target_id = ? AND requirement = ? AND revoked_at IS NULL
    ORDER BY created_at, id`, siteId, targetKind, targetId, requirement);
}

function refusalDetail(entry) {
  if (entry.coverage === 'outside_perimeter') {
    return `state: ${entry.state}, the released perimeter does not cover the linked area`;
  }
  if (entry.coverage === 'revision_without_area') {
    return `state: ${entry.state}, the released revision does not record the linked area`;
  }
  return `state: ${entry.state}, basis: ${entry.basis}`;
}

// The prerequisite is met only by a state the server recomputes now. The state
// is read from C-09, never cached and never inferred from a progress value.
// A link names one area of one exact revision, and the decision names the
// revision it released: the coverage is read from the shared resolver, the same
// one the field view of the areas uses.
async function prerequisite(db, link, user) {
  const state = await effectiveReleaseState(db, { siteId: link.site_id, dossierId: link.dossier_id }, user);
  const coverage = await releaseDecisionCoverage(db, state.decision,
    { kind: link.scope_kind, id: link.scope_ref_id });
  // Only a recorded perimeter entry, or an area the released revision itself
  // records, is covered: a stale link is over-restrictive, never permissive.
  const covered = coverage === 'perimeter' || coverage === 'declared_use';
  const blockedByPunch = Boolean(await blockingPunchItemForArea(
    db, link.site_id, link.scope_kind, link.scope_ref_id));
  return {
    link_id: link.id,
    dossier_id: link.dossier_id,
    revision_id: link.revision_id,
    state: state.state,
    basis: state.basis,
    expiresAt: state.expiresAt ?? null,
    expired: state.expired,
    covered,
    coverage,
    released: covered && RELEASED_RELEASE_STATES.includes(state.state),
    blocked_by_punch: blockedByPunch,
  };
}

// The explicit access check. A target without an active link is not dependent
// and is reported as such: the absence of a link never blocks anything.
export async function executionAccess(db, { siteId, targetKind, targetId, requirement = 'access' } = {}, user) {
  requireUser(user);
  const site = uuid(siteId, 'siteId');
  if (!EXECUTION_TARGET_KINDS.includes(targetKind)) {
    invalid(`target_kind must be one of ${EXECUTION_TARGET_KINDS.join(', ')}.`);
  }
  const id = uuid(targetId, 'target_id');
  requirementInput(targetKind, requirement);
  const target = await targetSummary(db, targetKind, id, site, user);
  await requireRole(db, site, user, ROLES);
  const links = await activeLinks(db, site, targetKind, id, requirement);
  if (!links.length) {
    return { site_id: site, target_kind: targetKind, target_id: id, requirement,
      dependent: false, allowed: true, prerequisites: [] };
  }
  const prerequisites = [];
  for (const link of links) prerequisites.push(await prerequisite(db, link, user));
  // Every declared prerequisite must hold: linking twice cannot average two
  // releases into a permission.
  const refused = prerequisites.find(entry => !entry.released);
  if (refused) {
    fail(409, 'release_prerequisite_not_met',
      `Access requires a valid release of the linked handover dossier (${refusalDetail(refused)}).`);
  }
  if (prerequisites.some(entry => entry.blocked_by_punch)) {
    fail(409, 'PUNCH_ITEM_BLOCKING', 'A blocking punch item is open for this area.');
  }
  return { site_id: site, target_kind: targetKind, target_id: id, requirement,
    dependent: true, allowed: true, prerequisites };
}

// Serialize a dependent write with punch item creation before the owner module
// takes its own row lock. The established order is site → target row, the same
// order deleteAttachment uses when it locks the site and then a task.
export async function lockExecutionSiteIfLinked(db, { siteId, targetKind, targetId, requirement } = {}) {
  const links = await activeLinks(db, siteId, targetKind, targetId, requirement);
  if (!links.length) return false;
  await db.run('UPDATE sites SET id = id WHERE id = ?', siteId);
  return true;
}

// Called by the module that owns the transition. A target without an active
// link is untouched, so the rest of the application behaves as before.
export async function requireExecutionRelease(db, { siteId, targetKind, targetId, requirement } = {}, user) {
  let links = await activeLinks(db, siteId, targetKind, targetId, requirement);
  if (!links.length) return null;
  // A transition that depends on a release shares the site row lock with
  // punch item creation, so a blocking item cannot be inserted between the
  // check and the write. A link without blocking punch items is unaffected.
  await db.run('UPDATE sites SET id = id WHERE id = ?', siteId);
  links = await activeLinks(db, siteId, targetKind, targetId, requirement);
  if (!links.length) return null;
  const prerequisites = [];
  for (const link of links) prerequisites.push(await prerequisite(db, link, user));
  const refused = prerequisites.find(entry => !entry.released);
  if (refused) {
    fail(409, 'release_prerequisite_not_met',
      `The ${requirement} transition requires a valid release of the linked handover dossier ` +
      `(${refusalDetail(refused)}).`);
  }
  if (prerequisites.some(entry => entry.blocked_by_punch)) {
    fail(409, 'PUNCH_ITEM_BLOCKING', 'A blocking punch item is open for this area.');
  }
  return { dependent: true, prerequisites };
}
