import { effectiveReleaseState, RELEASED_RELEASE_STATES, releaseDecisionCoverage } from './handover-releases.mjs';
import { requireUser, uuid } from './place-asset-scope.mjs';
import { punchAreaCounts, readPunchAreaCounts } from './punch-list.mjs';
import { attachmentRecord, DEMO_ROLE, RepositoryError, requireRole, ROLES } from './repository.mjs';

// C-11 answers, for every area a handover dossier records, the only question
// that matters on site: may this area be used now, and under which conditions.
// There is no second resolver: the state is the C-09 effective state of the
// dossier that records the area, recomputed at every call, and the coverage of
// one area is the shared `releaseDecisionCoverage` C-10 already reads.
export const AREA_KINDS = ['place', 'asset', 'document', 'evidence'];
// The four states of the field view. They group the closed C-09 vocabulary for
// display only; `reason` names what the server actually computed, so an expiry
// is never confused with a decision, and a revocation is never shown as a
// release. `suspended_or_expired` is one state because the card asks for one:
// in both cases the area is not usable today.
export const AREA_STATES = ['not_released', 'released_with_restrictions', 'suspended_or_expired', 'released_for_defined_use'];
// Conditions, measures, residual actions and the reasons of a suspension or a
// revocation are reserved. Who may read them is not a new permission: the roles
// that record a decision see them, and so does the audience the decision itself
// names (`users`, by site role or by account) — the people the release is
// addressed to must know the conditions they have to apply. The state itself,
// the expiry and the fact that a decision was revoked are never reserved:
// otherwise a field user would not know that the area must not be used.
export const AREA_RESTRICTION_ROLES = ['owner', 'editor', DEMO_ROLE];

function restrictionsVisible(role, user, decision) {
  if (AREA_RESTRICTION_ROLES.includes(role)) return true;
  const audience = Array.isArray(decision?.users) ? decision.users : [];
  return audience.some(entry => entry.role
    ? entry.role === role
    : String(entry.userId).toLowerCase() === String(user.id).toLowerCase());
}

// One display state and the explanation, derived from the C-09 state and the
// shared coverage. The order is deliberate: an act that removes the release
// (revocation, unverifiable basis, a decision that releases nothing) is reported
// before the perimeter, and the perimeter is checked before the lapse, because an
// area the decision never covered was not "expired" — it was never released.
function areaDisplay(state, coverage) {
  const decision = state.decision;
  if (!decision) return { state: 'not_released', reason: 'no_decision' };
  if (state.state === 'revoked') return { state: 'not_released', reason: 'revoked' };
  if (state.state === 'unverifiable') return { state: 'not_released', reason: 'unverifiable' };
  if (decision.outcome === 'not_released') return { state: 'not_released', reason: 'decision_not_released' };
  if (coverage === 'outside_perimeter') return { state: 'not_released', reason: 'outside_perimeter' };
  if (coverage === 'revision_without_area') return { state: 'not_released', reason: 'revision_without_area' };
  if (state.state === 'suspended') return { state: 'suspended_or_expired', reason: 'suspended' };
  if (state.expired) return { state: 'suspended_or_expired', reason: 'expired' };
  // Anything left that is not one of the two release states is refused rather
  // than presented as usable: the vocabulary is closed, and a new value must not
  // become a release by falling through.
  if (!RELEASED_RELEASE_STATES.includes(state.state)) return { state: 'not_released', reason: 'decision_not_released' };
  return {
    state: state.state === 'released_with_restrictions' ? 'released_with_restrictions' : 'released_for_defined_use',
    reason: coverage === 'perimeter' ? 'perimeter' : 'declared_use',
  };
}

// The frozen label of a place or an asset is read through the site role, as the
// ordinary routes read it: neither has a module of its own, and the gap is
// declared rather than papered over. A document or an evidence reference is an
// attachment, so the attachment authorization itself decides — the same
// `attachmentRecord` the dossier revision and the attachments endpoints use,
// HSE event and inspection evidence included. Module access alone is not enough:
// an HSE reference is also reserved to the HSE read roles. An attachment the
// caller cannot read is omitted instead of handing its name and its counts to a
// caller who may not see it.
async function areaReadable(db, siteId, user, ref) {
  if (ref.ref_kind === 'place' || ref.ref_kind === 'asset') return true;
  const attachment = await db.get('SELECT id FROM attachments WHERE id = ? AND site_id = ?',
    ref.ref_id, siteId);
  if (!attachment) return false;
  try {
    await attachmentRecord(db, attachment.id, user);
  } catch (error) {
    // The same two answers the dossier revision already treats as "not shown":
    // a role or module denial and an attachment whose entity is gone.
    if (error instanceof RepositoryError && [403, 404].includes(error.status)) return false;
    throw error;
  }
  return true;
}

function decisionRestrictions(state) {
  const decision = state.decision;
  return {
    conditions: decision.conditions ?? null,
    measures: decision.measures ?? null,
    users: decision.users ?? [],
    validity: decision.validity ?? null,
    validity_timezone: decision.validity_timezone ?? null,
    residual_actions: decision.residual_actions ?? [],
    // The reasons of the recorded events are reserved with the conditions: a
    // suspension or a revocation is a statement about why the area is not
    // usable, not an identifier of it.
    events: (state.events ?? []).map(event => ({
      kind: event.kind, reason: event.reason, suspended_until: event.suspended_until,
      actor_id: event.actor_id, created_at: event.created_at,
    })),
  };
}

function publicArea({ dossier, ref, state, coverage, display, restrictionsVisible, punch }) {
  // The conditions of a decision describe its perimeter: attaching them to an
  // area the decision does not cover would suggest conditions that do not apply.
  const covered = coverage === 'perimeter' || coverage === 'declared_use';
  return {
    kind: ref.ref_kind,
    ref_id: ref.ref_id,
    label: ref.label,
    ref_status: ref.ref_status,
    dossier_id: dossier.dossier_id,
    dossier_title: dossier.dossier_title,
    revision_id: dossier.revision_id,
    revision_number: Number(dossier.revision_number),
    // The four-state grouping and the explanation of that state.
    state: display.state,
    reason: display.reason,
    // The C-09 state the grouping was read from, kept exactly as computed: the
    // interface never has to infer a revocation, a lapse or an unverifiable
    // basis from the display state alone.
    effective_state: state.state,
    basis: state.basis,
    expired: state.expired,
    expires_at: state.expiresAt ?? null,
    revoked_at: state.revoked_at ?? null,
    suspended_until: state.suspended_until ?? null,
    restrictions_visible: restrictionsVisible,
    restrictions: restrictionsVisible && covered ? decisionRestrictions(state) : null,
    // Punch items are operational leftovers, not a release state: the closed
    // AREA_STATES vocabulary is unchanged and this is the only added signal.
    punch: punch ? {
      open: punch.open,
      blocking_open: punch.blocking_open,
      by_severity: { ...punch.by_severity },
    } : { open: 0, blocking_open: 0, by_severity: { blocking: 0, major: 0, minor: 0 } },
    blocked_by_punch: Boolean(punch?.blocking_open),
  };
}

// One row per area of the latest issued revision of each dossier of the site. A
// draft in progress is not a perimeter and is never listed; the last issued
// revision is, and C-09 reports its release as unverifiable when a newer
// revision superseded the released one. Nothing is cached: every call recomputes
// the state, so a revocation or a lapse shows at the next read.
export async function listHandoverAreas(db, { siteId } = {}, user) {
  requireUser(user);
  const site = uuid(siteId, 'siteId');
  const role = await requireRole(db, site, user, ROLES);
  const punchByArea = await readPunchAreaCounts(db, site);
  const dossiers = await db.all(`SELECT dossier.id AS dossier_id, dossier.title AS dossier_title,
      revision.id AS revision_id, revision.revision AS revision_number
    FROM handover_dossiers AS dossier
    JOIN handover_dossier_revisions AS revision
      ON revision.dossier_id = dossier.id AND revision.status IN ('published', 'superseded')
    WHERE dossier.site_id = ?
      AND NOT EXISTS (SELECT 1 FROM handover_dossier_revisions AS newer
        WHERE newer.dossier_id = dossier.id AND newer.status IN ('published', 'superseded')
          AND newer.revision > revision.revision)
    ORDER BY dossier.title, dossier.id`, site);
  const areas = [];
  for (const dossier of dossiers) {
    // The effective state is read per dossier: two dossiers that record the same
    // area state two different decisions and are never averaged into one row.
    const state = await effectiveReleaseState(db, { siteId: site, dossierId: dossier.dossier_id }, user);
    // The visibility is decided per dossier: it depends on the audience that
    // decision recorded, not on a global role once and for all.
    const visible = restrictionsVisible(role, user, state.decision);
    const refs = await db.all(`SELECT ref_kind, ref_id, label, ref_status FROM handover_revision_refs
      WHERE revision_id = ? ORDER BY position, id`, dossier.revision_id);
    for (const ref of refs) {
      if (!AREA_KINDS.includes(ref.ref_kind)) continue;
      if (!await areaReadable(db, site, user, ref)) continue;
      const coverage = await releaseDecisionCoverage(db, state.decision, { kind: ref.ref_kind, id: ref.ref_id });
      areas.push(publicArea({ dossier, ref, state, coverage, display: areaDisplay(state, coverage),
        restrictionsVisible: visible, punch: punchAreaCounts(punchByArea, ref.ref_kind, ref.ref_id) }));
    }
  }
  // The counts are computed over the rows the caller receives: an area the
  // caller may not read is not counted, so a total never reveals a denied area
  // or a denied condition.
  const counts = Object.fromEntries(AREA_STATES.map(areaState => [areaState,
    areas.filter(area => area.state === areaState).length]));
  return { site_id: site, computed_at: new Date().toISOString(), areas, counts: { total: areas.length, ...counts } };
}
