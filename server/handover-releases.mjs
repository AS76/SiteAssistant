import { randomUUID } from 'node:crypto';
import { appendAuditEvent } from './audit.mjs';
import { attestationHash, DEFAULT_REQUIRED_SIGNATORIES, REAUTHENTICATION_WINDOW_MS } from './handover-attestations.mjs';
import { fail, instant, invalid, lockSite, requireUser, text, uuid, validateInput } from './place-asset-scope.mjs';
import { assertNoBlockingPunchItems } from './punch-list.mjs';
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
// C-09: the only events that may change what a recorded decision authorises.
// They are appended, never merged into the decision row.
export const RELEASE_STATE_EVENT_KINDS = ['suspension', 'revocation'];
// The effective state is always one of these values. `unverifiable` is used
// when the recorded basis cannot be checked any more; it is never a release.
export const EFFECTIVE_RELEASE_STATES = [
  'not_released', 'released_with_restrictions', 'released_for_defined_use', 'suspended', 'revoked', 'unverifiable',
];
// The only states that authorise use. A suspension, a revocation, a lapse and
// an unverifiable basis are all reported by their own name and never as a
// release, so C-10 reuses this vocabulary instead of matching state strings.
export const RELEASED_RELEASE_STATES = ['released_with_restrictions', 'released_for_defined_use'];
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

export async function scopedRevision(db, revisionId, siteId, dossierId, user) {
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

export async function scopedDossier(db, dossierId, siteId, user) {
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
    // Only a decision that authorises use is a takeover: a blocking punch item
    // on any area it would cover refuses the whole decision inside the same
    // site lock and transaction that serializes punch item creation.
    if (RELEASED_RELEASE_STATES.includes(outcome)) {
      const coveredAreas = scope.length
        ? scope.filter(entry => entry.kind === 'place' || entry.kind === 'asset')
        : refs.filter(ref => ref.ref_kind === 'place' || ref.ref_kind === 'asset')
          .map(ref => ({ kind: ref.ref_kind, id: String(ref.ref_id).toLowerCase() }));
      await assertNoBlockingPunchItems(tx, site, coveredAreas);
    }
    const users = await usersInput(input.users ?? [], tx, site);
    const residualActions = await residualActionsInput(input.residualActions ?? [], tx, site);
    // The validity is a calendar day: the zone in force now is the one that
    // gives it meaning, and it is frozen with the decision so a later change of
    // the site time zone cannot move the expiry of this release.
    const validityTimeZone = await siteTimeZone(tx, site);
    const now = new Date().toISOString();
    const row = await tx.get(`INSERT INTO release_decisions
      (id, site_id, dossier_id, revision_id, revision_number, revision_content_hash, outcome,
       conditions, measures, scope, users, validity, validity_timezone, residual_actions,
       decided_by_id, decided_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
    randomUUID(), site, dossier, revision.id, Number(revision.revision), revision.content_hash, outcome,
    conditions, measures, JSON.stringify(scope), JSON.stringify(users), validity, validityTimeZone,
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

// --- C-09: effective release state -----------------------------------------

// A validity is a calendar day, not an instant: the recorded date is the last
// day the release covers, and the expiry is the first instant of the next day
// in the time zone frozen with the decision. The inverse of a local calendar
// date is computed from the offsets in force around that moment, so a release
// ending on a daylight-saving change keeps its declared day.
function localWallClock(timeZone) {
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone, calendar: 'iso8601', numberingSystem: 'latn',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    });
  } catch {
    return null;
  }
}

const DAY_MS = 86_400_000;

// The wall clock of an instant, read back as if it were UTC: the difference
// with the instant is the zone offset in force at that moment.
function localWallInstant(instant, formatter) {
  const parts = Object.fromEntries(formatter.formatToParts(new Date(instant))
    .filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
  return Date.parse(`${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}.000Z`);
}

// The first instant whose local calendar day is `day` or later. On most days
// that is the local midnight itself; when a daylight-saving change removes the
// local midnight (the clock jumps from 23:59 to 01:00), the first existing
// instant of that day is used instead, so the declared day is never shortened
// and the boundary never oscillates between the two candidate offsets.
function dayStartInstant(day, timeZone) {
  const target = Date.parse(`${day}T00:00:00.000Z`);
  const formatter = localWallClock(timeZone);
  if (!formatter || !Number.isFinite(target)) return NaN;
  const offsetAt = instant => {
    const wall = localWallInstant(instant, formatter);
    return Number.isFinite(wall) ? wall - instant : null;
  };
  // A zone changes offset at most once in a day, so the offsets 24 hours before
  // and after the target bracket every candidate midnight.
  const before = offsetAt(target - DAY_MS);
  const after = offsetAt(target + DAY_MS);
  if (before == null || after == null) return NaN;
  const candidates = [...new Set([target - before, target - after])].sort((left, right) => left - right);
  for (const instant of candidates) {
    const wall = localWallInstant(instant, formatter);
    if (Number.isFinite(wall) && wall >= target) return instant;
  }
  // Unreachable for the zones the platform knows: no candidate reaches the
  // declared day, so the later one is the closest safe boundary.
  return candidates[candidates.length - 1];
}

// `null` means "no expiry": an indefinite validity, an absent validity, a
// validity that cannot be read as a calendar day and a time zone the platform
// does not know have none. The caller decides what that means; it is never
// silently treated as valid.
export function releaseValidityExpiry(validity, timeZone = 'UTC') {
  if (validity == null || validity === INDEFINITE_VALIDITY) return null;
  const parsed = new Date(`${validity}T00:00:00.000Z`);
  // The pattern alone accepts impossible months and days: the round-trip check
  // keeps an unreadable day from silently becoming a different date.
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== validity) return null;
  const next = new Date(parsed.getTime());
  next.setUTCDate(next.getUTCDate() + 1);
  const instant = dayStartInstant(next.toISOString().slice(0, 10), timeZone);
  return Number.isFinite(instant) ? new Date(instant).toISOString() : null;
}

function instantText(value) {
  if (value == null) return null;
  const parsed = value instanceof Date ? value : new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : String(value);
}

export function publicReleaseStateEvent(row) {
  return {
    id: row.id,
    site_id: row.site_id,
    dossier_id: row.dossier_id,
    decision_id: row.decision_id,
    kind: row.kind,
    reason: row.reason,
    suspended_until: instantText(row.suspended_until),
    actor_id: row.actor_id,
    created_at: instantText(row.created_at),
  };
}

// The decision is trustworthy only while the revision it names still carries
// the frozen content it recorded. A basis that cannot be checked is reported as
// such, never assumed to be a release.
function decisionBasis(revision, decision) {
  if (!revision) return 'revision_missing';
  if (revision.content_hash == null || revision.content_hash !== decision.revision_content_hash) return 'content_changed';
  if (revision.status !== 'published' || revision.current_revision_id !== revision.id) return 'revision_not_current';
  return 'verified';
}

const latestDecisionQuery = `SELECT * FROM release_decisions WHERE site_id = ? AND dossier_id = ?
  ORDER BY decided_at DESC, id LIMIT 1`;

async function siteTimeZone(db, siteId) {
  const row = await db.get('SELECT time_zone FROM sites WHERE id = ?', siteId);
  return row?.time_zone || 'UTC';
}

// Recomputed at every read: the latest decision, its validity and the state
// events appended to it. Nothing is cached, nothing is promoted and a lapsed
// validity is never extended. `unverifiable` means the server cannot state that
// the dossier is released, so the interface must not present it as valid.
export async function effectiveReleaseState(db, { siteId, dossierId } = {}, user) {
  requireUser(user);
  const site = uuid(siteId, 'siteId');
  const dossier = uuid(dossierId, 'dossierId');
  await scopedDossier(db, dossier, site, user);
  await requireRole(db, site, user, ROLES);
  const latest = await db.get(latestDecisionQuery, site, dossier);
  if (!latest) {
    return {
      site_id: site, dossier_id: dossier, state: 'not_released', decision: null,
      expiresAt: null, expired: false, basis: 'no_decision', revoked_at: null, suspended_until: null, events: [],
    };
  }
  const decision = publicReleaseDecision(latest);
  const events = (await db.all(`SELECT * FROM release_state_events
    WHERE site_id = ? AND dossier_id = ? AND decision_id = ? ORDER BY created_at DESC, id DESC`,
  site, dossier, decision.id)).map(publicReleaseStateEvent);
  const revision = await db.get(`SELECT revision.id, revision.status, revision.content_hash, dossier.current_revision_id
    FROM handover_dossier_revisions AS revision
    JOIN handover_dossiers AS dossier ON dossier.id = revision.dossier_id
    WHERE revision.id = ? AND revision.dossier_id = ?`, decision.revision_id, dossier);
  const expiresAt = releaseValidityExpiry(latest.validity, latest.validity_timezone || 'UTC');
  // The database only checks the shape of a validity, not that the day exists.
  // A day that cannot be interpreted makes the recorded interval unreadable, so
  // the state is reported as unverifiable instead of having no expiry.
  const validityReadable = latest.validity == null || latest.validity === INDEFINITE_VALIDITY || expiresAt != null;
  const basis = validityReadable ? decisionBasis(revision, decision) : 'validity_unreadable';
  const now = Date.now();
  const revocation = events.find(event => event.kind === 'revocation') ?? null;
  // Overlapping suspensions are one state: any active open-ended suspension
  // makes it indefinite, otherwise the state ends with the latest active end.
  const suspensions = events.filter(event => event.kind === 'suspension'
    && (event.suspended_until == null || Date.parse(event.suspended_until) > now));
  const suspensionUntil = !suspensions.length ? null
    : suspensions.some(event => event.suspended_until == null) ? null
      : suspensions.map(event => event.suspended_until).sort((left, right) => Date.parse(left) - Date.parse(right)).at(-1);
  const expired = basis === 'verified' && expiresAt != null && now >= Date.parse(expiresAt);
  // A revocation is an act of authority over the release as a whole, so it
  // stays terminal even when the revision basis later drifts. Everything else
  // is stated only when the basis can be checked.
  const state = revocation ? 'revoked'
    : basis !== 'verified' ? 'unverifiable'
      : suspensions.length ? 'suspended'
        : expired ? 'not_released'
          : decision.outcome;
  return {
    site_id: site, dossier_id: dossier, state, decision, expiresAt, expired, basis,
    revoked_at: revocation?.created_at ?? null,
    suspended_until: suspensionUntil,
    events,
  };
}

// Does the release decision cover one area? A recorded perimeter covers only the
// areas it names; a decision that records no perimeter covers the areas of *the
// revision the decision released*, never the areas an earlier revision recorded
// and a later one dropped. The answer is a reason, not a state: the caller keeps
// reading the effective state from `effectiveReleaseState` and never derives a
// release from this function alone.
export async function releaseDecisionCoverage(db, decision, { kind, id }) {
  if (!decision) return 'no_decision';
  const area = `${kind}:${String(id).toLowerCase()}`;
  const scope = decision.scope ?? [];
  if (scope.length) {
    return scope.some(entry => `${entry.kind}:${String(entry.id).toLowerCase()}` === area)
      ? 'perimeter' : 'outside_perimeter';
  }
  const recorded = await db.get(`SELECT 1 AS present FROM handover_revision_refs
    WHERE revision_id = ? AND ref_kind = ? AND ref_id = ?`, decision.revision_id, kind, id);
  return recorded ? 'declared_use' : 'revision_without_area';
}

async function requireRecentReauthentication(db, user, now) {
  const session = await db.get(`SELECT reauthenticated_at FROM sessions WHERE id = ? AND user_id = ?
    AND revoked_at IS NULL AND expires_at > ?`, user.session_id, user.id, now);
  const at = session?.reauthenticated_at ? new Date(session.reauthenticated_at).toISOString() : null;
  if (!at || Date.parse(now) - Date.parse(at) > REAUTHENTICATION_WINDOW_MS) {
    fail(401, 'REAUTHENTICATION_REQUIRED', 'Confirm the account password before revoking a release.');
  }
}

// A suspension or a revocation is appended to the decision that currently
// governs the release. A decision that released nothing cannot be suspended or
// revoked, a revocation is never repeated and no event revives a revoked
// decision. The audit event is the immutable record of the act.
export async function recordReleaseStateEvent(db, dossierId, input, user, { siteId } = {}) {
  requireUser(user);
  validateInput(input, ['kind', 'decisionId', 'reason', 'suspendedUntil']);
  if (!RELEASE_STATE_EVENT_KINDS.includes(input.kind)) {
    invalid(`kind must be one of ${RELEASE_STATE_EVENT_KINDS.join(', ')}.`);
  }
  const kind = input.kind;
  const site = uuid(siteId, 'siteId');
  const dossier = uuid(dossierId, 'dossierId');
  const decisionId = uuid(input.decisionId, 'decisionId');
  const reason = text(input.reason, 'reason', { max: MAX_ACTION_TEXT });
  let suspendedUntil = null;
  if (kind === 'suspension') {
    if (input.suspendedUntil != null) {
      suspendedUntil = instant(input.suspendedUntil, 'suspendedUntil');
      // A suspension that already ended would change nothing at the instant it
      // is recorded: the declaration must look forward.
      if (Date.parse(suspendedUntil) <= Date.now()) invalid('suspendedUntil must be in the future.');
    }
  } else if (input.suspendedUntil != null) {
    invalid('suspendedUntil is allowed only for a suspension.');
  }
  await scopedDossier(db, dossier, site, user);
  return await db.transaction(async tx => {
    await lockSite(tx, site, user);
    await scopedDossier(tx, dossier, site, user);
    const decisionRow = await tx.get('SELECT * FROM release_decisions WHERE id = ?', decisionId);
    if (!decisionRow || decisionRow.site_id !== site || decisionRow.dossier_id !== dossier) {
      fail(404, 'RELEASE_DECISION_NOT_FOUND', 'No release decision is recorded for this dossier.');
    }
    if (decisionRow.outcome === 'not_released') {
      fail(409, 'RELEASE_NOT_RELEASED',
        'A decision that releases nothing cannot be suspended or revoked.');
    }
    const latest = await tx.get(latestDecisionQuery, site, dossier);
    if (latest?.id !== decisionRow.id) {
      fail(409, 'RELEASE_DECISION_NOT_CURRENT',
        'Only the decision that currently governs the release can be suspended or revoked.');
    }
    const recorded = await tx.all('SELECT kind FROM release_state_events WHERE decision_id = ?', decisionId);
    if (recorded.some(event => event.kind === 'revocation')) {
      fail(409, 'RELEASE_ALREADY_REVOKED', 'The release decision is already revoked.');
    }
    const now = new Date().toISOString();
    if (kind === 'revocation') await requireRecentReauthentication(tx, user, now);
    const row = await tx.get(`INSERT INTO release_state_events
      (id, site_id, dossier_id, decision_id, kind, reason, suspended_until, actor_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
    randomUUID(), site, dossier, decisionId, kind, reason, suspendedUntil, user.id, now);
    await appendAuditEvent(tx, {
      entityType: 'handover_release_state', action: 'create', after: { ...row, site_id: site },
      actor: user.id, at: now, note: `Release state event recorded: ${kind}.`,
    });
    return await effectiveReleaseState(tx, { siteId: site, dossierId: dossier }, user);
  });
}
