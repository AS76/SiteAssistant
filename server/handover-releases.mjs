import { randomUUID } from 'node:crypto';
import { appendAuditEvent } from './audit.mjs';
import { attestationHash, DEFAULT_REQUIRED_SIGNATORIES } from './handover-attestations.mjs';
import { fail, invalid, lockSite, requireUser, text, uuid, validateInput } from './place-asset-scope.mjs';
import { ROLES, requireRole } from './repository.mjs';

// A release decision is an explicit act, never a promotion of the dossier: the
// three outcomes describe what may be used, the dossier status keeps describing
// the document. Revocation and suspension arrive in C-09 as further decisions.
export const RELEASE_OUTCOMES = ['not_released', 'released_with_restrictions', 'released_for_defined_use'];
// Only the real operational roles may be named as the audience of a release.
// The simulated demo role is deliberately excluded.
export const RELEASE_AUDIENCE_ROLES = ['owner', 'editor', 'verifier', 'viewer'];
export const RELEASE_SCOPE_KINDS = ['place', 'asset', 'document', 'evidence'];
export const INDEFINITE_VALIDITY = 'indefinite';
const MAX_TEXT = 10000;
const MAX_ACTION_TEXT = 2000;
const calendarDatePattern = /^\d{4}-\d{2}-\d{2}$/;

function object(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid('Expected a JSON object.');
}

function entryFields(entry, fields) {
  object(entry);
  for (const key of Object.keys(entry)) {
    if (!fields.includes(key)) invalid(`Unsupported field: ${key}.`);
  }
}

function optionalText(value, field, max = MAX_TEXT) {
  return text(value, field, { optional: true, max });
}

function calendarDate(value, field) {
  if (typeof value !== 'string' || !calendarDatePattern.test(value) || value.startsWith('0000')) {
    invalid(`${field} must be a valid YYYY-MM-DD date.`);
  }
  // The pattern alone accepts impossible months and days; parsing must be
  // finite before the round-trip check so the failure stays a validation error.
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    invalid(`${field} must be a valid YYYY-MM-DD date.`);
  }
  return value;
}

function objectArray(value, field) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > 500) invalid(`${field} must be an array.`);
  return value;
}

function validityInput(value) {
  if (value == null) return null;
  entryFields(value, ['indefinite', 'until']);
  if (value.indefinite === true) {
    if (value.until != null) invalid('validity names both an end date and an indefinite duration.');
    return INDEFINITE_VALIDITY;
  }
  if (value.indefinite != null && value.indefinite !== false) {
    invalid('validity.indefinite must be true when present.');
  }
  if (value.until == null) invalid('validity must name an end date or an indefinite duration.');
  return calendarDate(value.until, 'validity.until');
}

async function isSiteMember(db, siteId, userId) {
  return Boolean(await db.get('SELECT 1 FROM site_members WHERE site_id = ? AND user_id = ?', siteId, userId));
}

// The perimeter is expressed as areas of the dossier revision. An area that the
// revision does not contain makes the perimeter invalid: the decision cannot
// cover something the dossier never recorded.
function scopeInput(value, refs) {
  const available = new Set(refs.map(ref => `${ref.ref_kind}:${String(ref.ref_id).toLowerCase()}`));
  const seen = new Set();
  return objectArray(value, 'scope').map((entry, index) => {
    entryFields(entry, ['kind', 'id']);
    if (!RELEASE_SCOPE_KINDS.includes(entry.kind)) {
      fail(422, 'invalid_perimeter', `scope[${index}].kind must be one of ${RELEASE_SCOPE_KINDS.join(', ')}.`);
    }
    const id = uuid(entry.id, `scope[${index}].id`);
    const key = `${entry.kind}:${id}`;
    if (!available.has(key)) {
      fail(422, 'invalid_perimeter', 'The perimeter names an area that is not part of this dossier revision.');
    }
    if (seen.has(key)) fail(422, 'invalid_perimeter', `scope[${index}] repeats an area already in the perimeter.`);
    seen.add(key);
    return { kind: entry.kind, id };
  });
}

// The audience is named by site role or by explicit account. A role outside the
// release vocabulary, or an account that is not a member of the site, is not
// authorised to use the released dossier.
async function usersInput(value, db, siteId) {
  const roles = new Set(), userIds = new Set();
  for (const [index, entry] of objectArray(value, 'users').entries()) {
    entryFields(entry, ['role', 'userId']);
    if (Object.hasOwn(entry, 'role') === Object.hasOwn(entry, 'userId')) {
      invalid(`users[${index}] must name exactly one of role or userId.`);
    }
    if (Object.hasOwn(entry, 'role')) {
      if (!RELEASE_AUDIENCE_ROLES.includes(entry.role)) {
        fail(403, 'unauthorized_role', `users[${index}].role is not authorised to use a released dossier.`);
      }
      roles.add(entry.role);
    } else {
      const id = uuid(entry.userId, `users[${index}].userId`);
      if (!await isSiteMember(db, siteId, id)) {
        fail(403, 'unauthorized_role', `users[${index}].userId is not a member of the site.`);
      }
      userIds.add(id);
    }
  }
  return [
    ...[...roles].sort().map(role => ({ role })),
    ...[...userIds].sort().map(id => ({ userId: id })),
  ];
}

// Every residual action has an accountable person; the release has at least one.
async function residualActionsInput(value, db, siteId) {
  return await objectArray(value, 'residualActions').reduce(async (promise, entry, index) => {
    const actions = await promise;
    entryFields(entry, ['action', 'responsibleUserId']);
    const action = text(entry.action, `residualActions[${index}].action`, { max: MAX_ACTION_TEXT });
    const responsibleUserId = uuid(entry.responsibleUserId, `residualActions[${index}].responsibleUserId`);
    if (!await isSiteMember(db, siteId, responsibleUserId)) {
      invalid(`residualActions[${index}].responsibleUserId must be a member of the site.`);
    }
    actions.push({ action, responsibleUserId });
    return actions;
  }, Promise.resolve([]));
}

async function dossierRecord(db, id) {
  return await db.get('SELECT * FROM handover_dossiers WHERE id = ?', id);
}

async function revisionRecord(db, id) {
  return await db.get(`SELECT revision.*, dossier.site_id AS site_id
    FROM handover_dossier_revisions AS revision
    JOIN handover_dossiers AS dossier ON dossier.id = revision.dossier_id
    WHERE revision.id = ?`, id);
}

async function scopedRevision(db, revisionId, siteId, dossierId, user) {
  const row = await revisionRecord(db, revisionId);
  if (!row) fail(404, 'HANDOVER_REVISION_NOT_FOUND', 'Handover revision not found.');
  if (row.site_id !== siteId) {
    if (await isSiteMember(db, row.site_id, user.id)) {
      fail(422, 'CROSS_SITE_REFERENCE', 'The handover revision belongs to a different site.');
    }
    fail(404, 'HANDOVER_REVISION_NOT_FOUND', 'Handover revision not found.');
  }
  if (row.dossier_id !== dossierId) fail(404, 'HANDOVER_REVISION_NOT_FOUND', 'Handover revision not found.');
  return row;
}

async function scopedDossier(db, dossierId, siteId, user) {
  const row = await dossierRecord(db, dossierId);
  if (!row) fail(404, 'HANDOVER_DOSSIER_NOT_FOUND', 'Handover dossier not found.');
  if (row.site_id !== siteId) {
    if (await isSiteMember(db, row.site_id, user.id)) {
      fail(422, 'CROSS_SITE_REFERENCE', 'The handover dossier belongs to a different site.');
    }
    fail(404, 'HANDOVER_DOSSIER_NOT_FOUND', 'Handover dossier not found.');
  }
  return row;
}

// A decision can only refer to the current published revision carrying its
// complete, unaltered C-07 attestations.
async function requireValidAttestations(db, dossier, revision) {
  if (revision.status !== 'published' || dossier.current_revision_id !== revision.id) {
    fail(409, 'invalid_attestations',
      'A release decision requires the current published revision of the dossier.');
  }
  const requirement = await db.get(
    'SELECT required_signatories FROM handover_attestation_requirements WHERE revision_id = ?', revision.id);
  const required = Number(requirement?.required_signatories ?? DEFAULT_REQUIRED_SIGNATORIES);
  const rows = await db.all('SELECT * FROM handover_attestations WHERE revision_id = ? ORDER BY position', revision.id);
  if (!rows.length || rows.length < required) {
    fail(409, 'invalid_attestations', 'The revision does not carry the required valid attestations.');
  }
  for (const row of rows) {
    if (row.revision_content_hash !== revision.content_hash || attestationHash(row) !== row.attestation_hash) {
      fail(409, 'invalid_attestations', 'A required attestation is no longer valid for this revision content.');
    }
  }
  return { required, count: rows.length, ids: rows.map(row => row.id) };
}

function parseJson(value, fallback) {
  if (value == null) return fallback;
  try { return JSON.parse(value); } catch { return fallback; }
}

export function publicReleaseDecision(row) {
  return {
    ...row,
    revision_number: Number(row.revision_number),
    scope: parseJson(row.scope, []),
    users: parseJson(row.users, []),
    residual_actions: parseJson(row.residual_actions, []),
    validity: row.validity == null ? null
      : row.validity === INDEFINITE_VALIDITY ? { indefinite: true } : { until: row.validity },
  };
}

export async function listReleaseDecisions(db, { siteId, dossierId }, user) {
  requireUser(user);
  const site = uuid(siteId, 'siteId');
  const dossier = uuid(dossierId, 'dossierId');
  await scopedDossier(db, dossier, site, user);
  await requireRole(db, site, user, ROLES);
  const decisions = (await db.all(`SELECT * FROM release_decisions
    WHERE site_id = ? AND dossier_id = ? ORDER BY decided_at DESC, id`, site, dossier))
    .map(publicReleaseDecision);
  return { dossier_id: dossier, decisions, latest: decisions[0] ?? null };
}

export async function getLatestReleaseDecision(db, { siteId, dossierId }, user) {
  const result = await listReleaseDecisions(db, { siteId, dossierId }, user);
  if (!result.latest) fail(404, 'RELEASE_DECISION_NOT_FOUND', 'No release decision is recorded for this dossier.');
  return result.latest;
}

export async function createReleaseDecision(db, dossierId, input, user, { siteId } = {}) {
  requireUser(user);
  validateInput(input, ['outcome', 'revisionId', 'conditions', 'measures', 'scope', 'users', 'validity', 'residualActions']);
  const site = uuid(siteId, 'siteId');
  const dossier = uuid(dossierId, 'dossierId');
  if (!RELEASE_OUTCOMES.includes(input.outcome)) {
    invalid(`outcome must be one of ${RELEASE_OUTCOMES.join(', ')}.`);
  }
  const outcome = input.outcome;
  const revisionId = uuid(input.revisionId, 'revisionId');
  const restricted = outcome === 'released_with_restrictions';
  // A restricted release treats blank text as a missing obligation, not as an
  // acceptable empty value, so the refusal names the missing element.
  const requiredText = (value, field) => restricted && (typeof value !== 'string' || !value.trim())
    ? null : optionalText(value, field);
  const conditions = requiredText(input.conditions, 'conditions');
  const measures = requiredText(input.measures, 'measures');
  const validity = validityInput(input.validity);
  const scopePreview = objectArray(input.scope, 'scope');
  const usersPreview = objectArray(input.users, 'users');
  const residualPreview = objectArray(input.residualActions, 'residualActions');
  // Restrictions are a package: the decision is refused as a whole, never
  // stored partially and never completed by a later automatic step.
  if (restricted) {
    const missing = [];
    if (!conditions) missing.push('conditions');
    if (!measures) missing.push('measures');
    if (!scopePreview.length) missing.push('scope');
    if (!usersPreview.length) missing.push('users');
    if (!validity) missing.push('validity');
    if (!residualPreview.length) missing.push('residualActions');
    if (missing.length) {
      fail(400, 'incomplete_restrictions', `A restricted release requires: ${missing.join(', ')}.`);
    }
  }
  await scopedDossier(db, dossier, site, user);
  await scopedRevision(db, revisionId, site, dossier, user);
  return await db.transaction(async tx => {
    // The dossier is loaded before locking so the actor only needs the write
    // role on the site that owns it.
    await lockSite(tx, site, user);
    const dossierRow = await scopedDossier(tx, dossier, site, user);
    const revision = await scopedRevision(tx, revisionId, site, dossier, user);
    const attestations = await requireValidAttestations(tx, dossierRow, revision);
    const refs = await tx.all(`SELECT ref_kind, ref_id FROM handover_revision_refs WHERE revision_id = ?`, revision.id);
    const scope = scopeInput(input.scope ?? [], refs);
    const users = await usersInput(input.users ?? [], tx, site);
    const residualActions = await residualActionsInput(input.residualActions ?? [], tx, site);
    const now = new Date().toISOString();
    const row = await tx.get(`INSERT INTO release_decisions
      (id, site_id, dossier_id, revision_id, revision_number, revision_content_hash, outcome,
       conditions, measures, scope, users, validity, residual_actions, decided_by_id, decided_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
    randomUUID(), site, dossier, revision.id, Number(revision.revision), revision.content_hash, outcome,
    conditions, measures, JSON.stringify(scope), JSON.stringify(users), validity,
    JSON.stringify(residualActions), user.id, now, now);
    // The audit event is the immutable record of the act; it repeats the
    // attestations it relied on so the basis of the decision stays readable.
    await appendAuditEvent(tx, {
      entityType: 'handover_release', action: 'create',
      after: { ...row, attestations },
      actor: user.id, at: now, note: `Release decision recorded: ${outcome}.`,
    });
    return publicReleaseDecision(row);
  });
}
