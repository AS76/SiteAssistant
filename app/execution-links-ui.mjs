// C-13: the interface of the execution links. A link is a recorded prerequisite,
// never an authorisation: this view lists what the server stored, asks the server
// for the outcome of each active prerequisite at every read, and never derives a
// release from a decision, a percentage or a link. The outcome cells therefore
// display the server's answer; the only wording written here names a reason the
// server already returned, so the interface cannot decide coverage by itself.
const targetKindKeys = { wbs: 'executionTargetWbs', task: 'executionTargetTask', deviation: 'executionTargetDeviation' };
const requirementKeys = {
  access: 'executionRequirementAccess',
  start: 'executionRequirementStart',
  submit: 'executionRequirementSubmit',
  verify: 'executionRequirementVerify',
  reopen: 'executionRequirementReopen',
};
const scopeKindKeys = {
  place: 'handoverRefPlace', asset: 'handoverRefAsset', document: 'handoverRefDocument', evidence: 'handoverRefEvidence',
};
// The closed C-09 vocabulary, reused so a state is never re-worded here.
const stateKeys = {
  not_released: 'releaseOutcomeNotReleased',
  released_with_restrictions: 'releaseOutcomeRestricted',
  released_for_defined_use: 'releaseOutcomeDefinedUse',
  suspended: 'stateSuspended',
  revoked: 'stateRevoked',
  unverifiable: 'stateUnverifiable',
};
// The reasons the execution guard reports when a prerequisite is not met. Only
// the two coverage refusals need their own sentence: everything else is the
// generic refusal of an unreleased dossier.
const refusalKeys = {
  outside_perimeter: 'executionLinkOutsidePerimeter',
  revision_without_area: 'executionLinkRevisionWithoutArea',
  not_met: 'executionLinkNotMet',
};
// A target the caller cannot read is reported with the code the API returned,
// never with a guessed state.
const unavailableKeys = {
  MODULE_FORBIDDEN: 'moduleUnavailable',
  FORBIDDEN: 'forbidden',
  REFERENCE_NOT_FOUND: 'executionLinkTargetGone',
  CROSS_SITE_REFERENCE: 'executionLinkTargetGone',
  EXECUTION_LINK_NOT_FOUND: 'executionLinkGone',
};
export const EXECUTION_TARGET_KINDS = ['wbs', 'task', 'deviation'];
export const EXECUTION_REQUIREMENTS = ['access', 'start', 'submit', 'verify', 'reopen'];
// A WBS node and a deviation have no state transition of their own: the only
// prerequisite they can carry is the explicit access check, as the API enforces.
const requirementsFor = kind => kind === 'task' ? EXECUTION_REQUIREMENTS : ['access'];
// The wording of a requirement is shared with the mount, which rebuilds the
// choices when the selected target kind changes.
export const EXECUTION_REQUIREMENT_KEYS = requirementKeys;
export const executionRequirementsFor = kind => requirementsFor(kind);
const esc = value => String(value ?? '').replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character]);

const label = (keys, value, t) => esc(t(keys[value] || 'coreUnknown'));

// Instants are shown in UTC as recorded, like the rest of the handover pages.
function instantLabel(value) {
  if (!value) return '—';
  return `${esc(String(value).replace('T', ' ').slice(0, 19))} UTC`;
}

// Active links are asked for their outcome by target and requirement: two areas
// of the same target share one check, and every active prerequisite must hold.
export function executionOutcomeKey(targetKind, targetId, requirement) {
  return `${targetKind}:${targetId}:${requirement}`;
}

// A satisfied prerequisite: the server says which area the decision covers and
// from which state, and both facts are shown instead of a bare permission. The
// answer lists every active prerequisite of the target, ordered by creation and
// possibly declared by other dossiers: the aggregate keeps the first entry for
// the check itself, and `byLink` keeps the entry of each link, because the
// coverage and the state describe that link's own dossier and not its neighbour.
export function executionOutcomeFromAccess(payload) {
  if (payload?.dependent === false) return { outcome: 'independent' };
  const prerequisites = Array.isArray(payload?.prerequisites) ? payload.prerequisites : [];
  const aggregate = prerequisites[0] || {};
  const byLink = {};
  for (const entry of prerequisites) {
    if (!entry?.link_id) continue;
    byLink[entry.link_id] = { coverage: entry.coverage ?? null, state: entry.state ?? null };
  }
  return { outcome: 'allowed', coverage: aggregate.coverage ?? null, state: aggregate.state ?? null, byLink };
}

// A refusal is displayed, never reinterpreted. The execution guard names the two
// coverage refusals in the message of the 409 the C-10 test suite already
// asserts; the interface only picks the sentence matching that reason. Anything
// else is reported with the code the API returned.
export function executionOutcomeFromError(error) {
  if (error?.code === 'release_prerequisite_not_met') {
    const message = String(error.message || '');
    if (/perimeter does not cover/i.test(message)) return { outcome: 'refused', reason: 'outside_perimeter' };
    if (/revision does not record/i.test(message)) return { outcome: 'refused', reason: 'revision_without_area' };
    return { outcome: 'refused', reason: 'not_met' };
  }
  return { outcome: 'unavailable', code: error?.code || 'apiError' };
}

function outcomeCell(link, outcomes, t) {
  if (!link.active) {
    // A revoked link explains itself and claims no effect: it no longer binds a
    // transition, and its author and reason stay in the history.
    return `<span class="note" data-execution-outcome="inactive">${esc(t('executionLinkInactiveOutcome'))}</span>
      ${link.revoke_reason ? `<p class="note prewrap" data-execution-revoke-reason>${esc(link.revoke_reason)}</p>` : ''}
      <p class="note">${esc(t('executionLinkRevokedAt'))}: ${instantLabel(link.revoked_at)}</p>`;
  }
  const outcome = outcomes[executionOutcomeKey(link.target?.kind, link.target?.id, link.requirement)];
  if (!outcome) {
    return `<span class="badge" data-execution-outcome="loading">${esc(t('executionLinkOutcomeLoading'))}</span>`;
  }
  if (outcome.outcome === 'allowed') {
    // Each row reads the entry of its own link: a link covered by the declared
    // use of its dossier never borrows the narrow perimeter of a link declared
    // by another one. Without an entry for this link the aggregate is shown.
    const detail = outcome.byLink?.[link.id] || outcome;
    const coverageKey = detail.coverage === 'perimeter' ? 'executionLinkCoveredPerimeter'
      : detail.coverage === 'declared_use' ? 'executionLinkCoveredDeclaredUse' : 'executionLinkCoveredOther';
    return `<span class="badge" data-execution-outcome="allowed">${esc(t('executionLinkOutcomeAllowed'))}</span>
      <p class="note" data-execution-coverage="${esc(detail.coverage || '')}">${esc(t(coverageKey))}</p>
      ${detail.state ? `<p class="note">${esc(t(stateKeys[detail.state] || 'coreUnknown'))}</p>` : ''}`;
  }
  if (outcome.outcome === 'independent') {
    return `<span class="badge" data-execution-outcome="independent">${esc(t('executionLinkIndependent'))}</span>`;
  }
  if (outcome.outcome === 'refused') {
    const reason = refusalKeys[outcome.reason] ? outcome.reason : 'not_met';
    return `<span class="badge" data-execution-outcome="refused">${esc(t('executionLinkOutcomeRefused'))}</span>
      <p class="note" data-execution-refusal="${esc(reason)}">${esc(t(refusalKeys[reason]))}</p>`;
  }
  return `<span class="badge" data-execution-outcome="unavailable">${esc(t('executionLinkOutcomeUnknown'))}</span>
    <p class="note" data-execution-unavailable="${esc(outcome.code || '')}">
      ${esc(t(unavailableKeys[outcome.code] || 'executionLinkOutcomeUnavailable'))}</p>`;
}

function scopeOption(ref) {
  return { value: `${ref.ref_kind}:${ref.ref_id}`, label: `${ref.label ?? ref.ref_id}` };
}

// The form declares one link on the current published revision, because the API
// refuses a link on any other revision. The target choices are the records the
// server let this caller read: a denied module is named, never silently empty.
function creationForm({ targets, targetStates, currentRevision, inputTarget = null, t }) {
  if (!currentRevision) return `<p class="note" data-execution-links-no-revision>${esc(t('executionLinksNoPublishedRevision'))}</p>`;
  // Until the server has answered about the readable modules the form states that
  // it is still reading: it must not claim there is nothing to choose.
  if (EXECUTION_TARGET_KINDS.every(kind => targetStates[kind] === undefined)) {
    return `<p class="note" data-execution-links-targets-loading>${esc(t('executionLinksTargetsLoading'))}</p>`;
  }
  const availableKinds = EXECUTION_TARGET_KINDS.filter(kind => (targets[kind] || []).length
    && ['ready', 'partial'].includes(targetStates[kind]));
  // A module the caller cannot read, a read that failed and a list the loader
  // could only read in part are three different answers: each is stated, and the
  // last one never passes for a complete list of targets.
  const notes = EXECUTION_TARGET_KINDS.filter(kind => ['denied', 'unavailable', 'partial'].includes(targetStates[kind]))
    .map(kind => `<p class="note" data-execution-target-kind-${esc(targetStates[kind])}="${esc(kind)}">
      ${esc(t(targetKindKeys[kind]))}: ${esc(t(targetStates[kind] === 'denied' ? 'executionLinksModuleDenied'
        : targetStates[kind] === 'partial' ? 'executionLinksTargetsPartial' : 'executionLinksTargetsUnavailable'))}</p>`).join('');
  const refs = Array.isArray(currentRevision.refs) ? currentRevision.refs : [];
  if (!availableKinds.length) {
    return `${notes}<p class="note" data-execution-links-no-target>${esc(t('executionLinksNoTarget'))}</p>`;
  }
  const kind = availableKinds[0];
  const identity = inputTarget && availableKinds.includes(inputTarget.kind)
    && (targets[inputTarget.kind] || []).some(target => String(target.id) === String(inputTarget.id))
    ? inputTarget : { kind, id: targets[kind][0].id };
  const scopeOptions = refs.map(scopeOption);
  return `<form data-handover-form="execution-link" data-handover-entity="target:${esc(identity.kind)}:${esc(identity.id)}" class="form-grid">
    <label class="field"><span>${esc(t('executionLinksTargetKind'))}</span>
      <select name="targetKind" required>${availableKinds.map(option => `<option value="${esc(option)}">${esc(t(targetKindKeys[option]))}</option>`).join('')}</select></label>
    <label class="field"><span>${esc(t('executionLinksTarget'))}</span>
      <select name="targetId" required>${(targets[kind] || []).map(target => `<option value="${esc(target.id)}">${esc(target.label)}</option>`).join('')}</select></label>
    <label class="field"><span>${esc(t('executionLinksRequirement'))}</span>
      <select name="requirement" required>${requirementsFor(kind).map(requirement => `<option value="${esc(requirement)}">${esc(t(requirementKeys[requirement]))}</option>`).join('')}</select></label>
    <label class="field"><span>${esc(t('executionLinksScope'))}</span>
      ${scopeOptions.length ? `<select name="scope" required>${scopeOptions.map(option => `<option value="${esc(option.value)}">${esc(option.label)}</option>`).join('')}</select>`
        : `<select name="scope" disabled></select>`}</label>
    <div class="form-actions"><button type="submit" class="primary" ${scopeOptions.length ? '' : 'disabled'}>${esc(t('executionLinksCreate'))}</button></div>
    <p class="note full">${esc(t('executionLinksNotice'))}</p>
    ${scopeOptions.length ? '' : `<p class="note full" data-execution-links-no-scope>${esc(t('executionLinksNoScope'))}</p>`}
    ${notes}
  </form>`;
}

function revokeForm(link, t) {
  return `<form data-handover-form="revoke-execution-link" data-handover-entity="link:${esc(link.id)}" data-execution-link-id="${esc(link.id)}" class="form-grid">
    <label class="field full"><span>${esc(t('executionLinkRevokeReason'))}</span>
      <textarea name="reason" required maxlength="2000" rows="2"></textarea></label>
    <p class="note full">${esc(t('executionLinkRevokeConfirm'))}</p>
    <div class="form-actions">
      <button type="submit" class="danger">${esc(t('executionLinkRevokeConfirmAction'))}</button>
      <button type="button" data-handover-action="cancel-execution-link-revoke">${esc(t('cancel'))}</button>
    </div>
  </form>`;
}

function linkRow(link, { outcomes, canWrite, revokeLinkId, t }) {
  const actions = !canWrite ? '' : !link.active ? ''
    : revokeLinkId === link.id ? revokeForm(link, t)
      : `<button type="button" data-handover-action="revoke-execution-link" data-id="${esc(link.id)}">${esc(t('executionLinkRevoke'))}</button>`;
  return `<tr data-execution-link-id="${esc(link.id)}" data-target-kind="${esc(link.target?.kind)}"
      data-link-active="${link.active ? 'true' : 'false'}">
    <td><span class="badge" data-status="${link.active ? 'active' : 'revoked'}">${esc(t(link.active ? 'executionLinkActive' : 'executionLinkRevoked'))}</span></td>
    <td>${label(targetKindKeys, link.target?.kind, t)}</td>
    <td>${esc(link.target?.label || link.target?.id || '—')}</td>
    <td>${esc(link.target?.status || '—')}</td>
    <td>${label(scopeKindKeys, link.scope?.kind, t)}: ${esc(link.scope?.label || link.scope?.ref_id || '—')}</td>
    <td>${label(requirementKeys, link.requirement, t)}</td>
    <td data-execution-outcome-cell="true">${outcomeCell(link, outcomes, t)}</td>
    <td>${instantLabel(link.created_at)}<br><code>${esc(link.created_by_id || '—')}</code></td>
    <td>${actions}</td>
  </tr>`;
}

// The panel is a read of the server's state: the outcome of each active link is
// the answer of the explicit access check, and a link whose target module is
// denied never reaches this list because the API already omitted it.
export function renderHandoverExecutionLinks({
  links = [], outcomes = {}, targets = {}, targetStates = {}, currentRevision = null,
  revokeLinkId = null, inputTarget = null, error = null, canWrite = false, t,
} = {}) {
  const rows = Array.isArray(links) ? links : [];
  const active = rows.filter(link => link.active).length;
  return `<section class="handover-execution-links panel" data-handover-execution-links>
    <div class="panel-header"><div><h2>${esc(t('executionLinks'))}</h2>
      <p class="subtitle">${esc(t('executionLinksServerNotice'))}</p></div></div>
    <div class="panel-body">
      ${error ? `<p role="alert" data-execution-links-error>${esc(error)}</p>` : ''}
      <p class="note">${esc(t('executionLinksRecordNotice'))}</p>
      <p class="note" data-execution-links-counts>${esc(t('executionLinksActive'))}: <strong>${active}</strong>
        · ${esc(t('executionLinksRevoked'))}: <strong>${rows.length - active}</strong></p>
      ${rows.length ? `<div class="table-scroll"><table><thead><tr>
        <th scope="col">${esc(t('executionLinksLinkState'))}</th>
        <th scope="col">${esc(t('executionLinksTargetKind'))}</th>
        <th scope="col">${esc(t('executionLinksTarget'))}</th>
        <th scope="col">${esc(t('executionLinksTargetStatus'))}</th>
        <th scope="col">${esc(t('executionLinksScopeColumn'))}</th>
        <th scope="col">${esc(t('executionLinksRequirement'))}</th>
        <th scope="col">${esc(t('executionLinkOutcome'))}</th>
        <th scope="col">${esc(t('executionLinkDeclaredAt'))}</th>
        <th scope="col">${esc(t('handoverActions'))}</th>
      </tr></thead><tbody>${rows.map(link => linkRow(link, { outcomes, canWrite, revokeLinkId, t })).join('')}
      </tbody></table></div>` : `<p class="note" data-execution-links-empty>${esc(t('executionLinksEmpty'))}</p>`}
      ${canWrite ? creationForm({ targets, targetStates, currentRevision, inputTarget, t })
        : `<p class="note" data-execution-links-read-only>${esc(t('executionLinksReadOnly'))}</p>`}
    </div>
  </section>`;
}
