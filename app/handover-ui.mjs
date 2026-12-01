import {
  EXECUTION_REQUIREMENT_KEYS, executionOutcomeFromAccess, executionOutcomeFromError, executionOutcomeKey,
  executionRequirementsFor, renderHandoverExecutionLinks,
} from './execution-links-ui.mjs';

const mounted = new WeakMap();
const editRoles = new Set(['owner', 'editor', 'demo_user']);
const kindKeys = { place: 'handoverRefPlace', asset: 'handoverRefAsset', document: 'handoverRefDocument', evidence: 'handoverRefEvidence' };
const statusKeys = { draft: 'handoverStatusDraft', published: 'handoverStatusPublished', superseded: 'handoverStatusSuperseded' };
const authorityKeys = { executor: 'attestationAuthorityExecutor', verifier: 'attestationAuthorityVerifier' };
const esc = value => String(value ?? '').replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character]);

export function handoverRoleCanEdit(role) {
  return editRoles.has(role);
}

function statusBadge(status, t) {
  return `<span class="badge" data-status="${esc(status)}">${esc(t(statusKeys[status] || 'coreUnknown'))}</span>`;
}

const authorityLabel = (role, t) => esc(t(authorityKeys[role] || 'coreUnknown'));

export function attestationAuthorityValue(authority) {
  return `${authority.authorityRoleId}:${authority.delegationId ?? ''}`;
}

export function renderHandoverAttestations({ set, canWrite = false, t }) {
  if (!set) return '';
  const attestations = Array.isArray(set.attestations) ? set.attestations : [];
  const authorities = Array.isArray(set.authorities) ? set.authorities : [];
  const published = set.revision_status === 'published';
  const requirementForm = canWrite && published && Number(set.attested_count) === 0
    ? `<form data-handover-form="attestation-requirement" class="form-grid">
      <label class="field"><span>${esc(t('attestationRequirement'))}</span>
        <input type="number" name="requiredSignatories" min="1" max="20" required value="${Number(set.required_signatories)}"></label>
      <div class="form-actions"><button type="submit">${esc(t('attestationRequirementSave'))}</button></div>
      <p class="note full">${esc(t('attestationRequirementLocked'))}</p>
    </form>` : '';
  const attestForm = published && !set.complete && authorities.length
    ? `<form data-handover-form="attest" class="form-grid">
      <label class="field"><span>${esc(t('attestationChooseAuthority'))}</span>
        <select name="authority" required>${authorities.map(authority => `<option value="${esc(attestationAuthorityValue(authority))}">
          ${authorityLabel(authority.role, t)} · ${esc(authority.holder?.label || '')}${authority.delegationId ? ` · ${esc(t('attestationDelegatedFrom'))}` : ''}
        </option>`).join('')}</select></label>
      <label class="field full"><span>${esc(t('attestationText'))}</span>
        <textarea name="text" required maxlength="5000" rows="3"></textarea></label>
      <label class="field"><span>${esc(t('attestationPassword'))}</span>
        <input type="password" name="password" required autocomplete="current-password"></label>
      <div class="form-actions"><button type="submit" class="primary">${esc(t('attestationSubmit'))}</button></div>
    </form>`
    : published && !set.complete ? `<p class="note">${esc(t('attestationNoAuthority'))}</p>` : '';
  return `<section class="handover-attestations panel" data-handover-attestations data-status="${esc(set.revision_status)}">
    <div class="panel-header"><div><h2>${esc(t('handoverAttestations'))}</h2>
      <p class="subtitle">${esc(t('attestationNotice'))}</p></div></div>
    <div class="panel-body">
      <p data-attestation-summary>${esc(t('attestationRequired'))}: <strong>${Number(set.required_signatories)}</strong>
        · ${esc(t('attestationCollected'))}: <strong>${Number(set.attested_count)}</strong>
        ${set.complete ? `<span class="badge">${esc(t('attestationComplete'))}</span>` : ''}</p>
      ${attestations.length ? `<div class="table-scroll"><table><thead><tr>
        <th scope="col">${esc(t('attestationPerson'))}</th><th scope="col">${esc(t('attestationCompany'))}</th>
        <th scope="col">${esc(t('attestationAuthority'))}</th><th scope="col">${esc(t('attestationAt'))}</th>
        <th scope="col">${esc(t('attestationHash'))}</th></tr></thead><tbody>
        ${attestations.map(row => `<tr data-attestation-id="${esc(row.id)}">
          <td>${esc(row.person?.label || '—')}</td>
          <td>${esc(row.person?.company?.label || '—')}</td>
          <td>${authorityLabel(row.authority_role, t)}${row.delegation ? ` · ${esc(t('attestationDelegatedFrom'))} ${esc(row.holder?.label || '')}` : ''}</td>
          <td>${esc(String(row.attested_at || '').replace('T', ' ').slice(0, 19))}</td>
          <td><code>${esc(row.attestation_hash || '—')}</code><br>
            <span class="badge" data-hash-valid="${row.hash_valid ? 'true' : 'false'}">${esc(t(row.hash_valid ? 'attestationHashValid' : 'attestationHashInvalid'))}</span></td>
        </tr>`).join('')}
      </tbody></table></div>` : `<p class="note">${esc(t('attestationNone'))}</p>`}
      ${requirementForm}
      ${attestForm}
    </div>
  </section>`;
}

const releaseOutcomeKeys = {
  not_released: 'releaseOutcomeNotReleased',
  released_with_restrictions: 'releaseOutcomeRestricted',
  released_for_defined_use: 'releaseOutcomeDefinedUse',
};

function releaseValidity(value, t) {
  if (!value) return '—';
  return value.indefinite ? esc(t('releaseValidityIndefinite')) : date(value.until);
}

// The scope of a historical decision is resolved against the revision it was
// recorded on; the labels of the selected revision are used only as a fallback.
function releaseScopeText(decision, revision, t) {
  const areas = Array.isArray(decision.scope) ? decision.scope : [];
  if (!areas.length) return '—';
  const refs = Array.isArray(revision?.refs) ? revision.refs : [];
  return areas.map(area => {
    const ref = refs.find(row => row.ref_kind === area.kind &&
      String(row.ref_id).toLowerCase() === String(area.id).toLowerCase());
    return `${esc(t(kindKeys[area.kind] || 'coreUnknown'))}: ${esc(ref?.label || area.id)}`;
  }).join('<br>');
}

function releaseUsersText(decision, t) {
  const users = Array.isArray(decision.users) ? decision.users : [];
  if (!users.length) return '—';
  return users.map(entry => entry.role
    ? esc(t(`responsibleRole_${entry.role}`))
    : `<code>${esc(entry.userId)}</code>`).join(', ');
}

function releaseResidualText(decision, t) {
  const actions = Array.isArray(decision.residual_actions) ? decision.residual_actions : [];
  if (!actions.length) return '—';
  return actions.map(row => `${esc(row.action)} — ${esc(t('releaseResponsible'))}: <code>${esc(row.responsibleUserId)}</code>`)
    .join('<br>');
}

function releaseRevisionBadge(decision, { revision, currentRevisionId }, t) {
  const current = currentRevisionId != null && decision.revision_id === currentRevisionId;
  const selected = revision != null && decision.revision_id === revision.id;
  return `<span class="badge" data-release-revision-badge="${current ? 'current' : 'historical'}"
    data-release-selected="${selected}">${esc(t(current ? 'releaseCurrentRevision' : 'releaseHistoricalRevision'))}</span>`;
}

export function renderHandoverReleases({
  releases = null, canWrite = false, revision = null, currentRevisionId = null, t,
}) {
  if (releases == null) return '';
  const decisions = Array.isArray(releases) ? releases : Array.isArray(releases.decisions) ? releases.decisions : [];
  const refs = Array.isArray(revision?.refs) ? revision.refs : [];
  const form = canWrite && revision?.status === 'published' ? `<form data-handover-form="release-decision" class="form-grid">
    <label class="field"><span>${esc(t('releaseOutcome'))}</span>
      <select name="outcome" required>${Object.entries(releaseOutcomeKeys).map(([outcome, key]) =>
        `<option value="${outcome}">${esc(t(key))}</option>`).join('')}</select></label>
    <label class="field"><span>${esc(t('releaseValidity'))}</span>
      <select name="validityKind">
        <option value="">${esc(t('releaseValidityNone'))}</option>
        <option value="until">${esc(t('releaseValidityUntil'))}</option>
        <option value="indefinite">${esc(t('releaseValidityIndefinite'))}</option>
      </select></label>
    <label class="field"><span>${esc(t('releaseValidityUntil'))}</span>
      <input type="date" name="validityUntil"></label>
    <label class="field full"><span>${esc(t('releaseConditions'))}</span>
      <textarea name="conditions" maxlength="10000" rows="2"></textarea></label>
    <label class="field full"><span>${esc(t('releaseMeasures'))}</span>
      <textarea name="measures" maxlength="10000" rows="2"></textarea></label>
    <fieldset class="field full"><legend>${esc(t('releaseScope'))}</legend>
      ${refs.length ? refs.map(ref => `<label><input type="checkbox" name="scope" value="${esc(ref.ref_kind)}:${esc(ref.ref_id)}">
        ${esc(ref.label)}</label>`).join('') : `<p class="note">${esc(t('releaseNoScope'))}</p>`}
    </fieldset>
    <fieldset class="field full"><legend>${esc(t('releaseUsers'))}</legend>
      ${['owner', 'editor', 'verifier', 'viewer'].map(role => `<label><input type="checkbox" name="userRole" value="${role}">
        ${esc(t(`responsibleRole_${role}`))}</label>`).join('')}
      <label class="full"><span>${esc(t('releaseUserIds'))}</span>
        <input name="userIds" placeholder="${esc(t('releaseUserIdsHint'))}"></label>
    </fieldset>
    <label class="field full"><span>${esc(t('releaseResidualActions'))}</span>
      <textarea name="residualActions" rows="3" placeholder="${esc(t('releaseResidualActionsHint'))}"></textarea></label>
    <div class="form-actions"><button type="submit" class="primary">${esc(t('releaseSubmit'))}</button></div>
    <p class="note full">${esc(t('releaseNotice'))}</p>
  </form>` : '';
  return `<section class="handover-releases panel" data-handover-releases>
    <div class="panel-header"><div><h2>${esc(t('handoverReleases'))}</h2>
      <p class="subtitle">${esc(t('releaseNotice'))}</p></div></div>
    <div class="panel-body">
      ${decisions.length ? `<ol class="handover-release-history">${decisions.map(decision => `
        <li data-release-id="${esc(decision.id)}" data-release-outcome="${esc(decision.outcome)}"
            data-release-revision="${esc(decision.revision_id)}">
          <div class="panel-header"><div>
            <h3><span class="badge" data-status="${esc(decision.outcome)}">${esc(t(releaseOutcomeKeys[decision.outcome] || 'coreUnknown'))}</span>
              ${esc(t('handoverVersion'))} ${Number(decision.revision_number)}
              ${releaseRevisionBadge(decision, { revision, currentRevisionId }, t)}</h3>
            <p class="subtitle">${esc(t('releaseDecidedAt'))}: ${esc(String(decision.decided_at || '').replace('T', ' ').slice(0, 19))}
              · ${esc(t('releaseDecidedBy'))}: <code>${esc(decision.decided_by_id || '—')}</code></p>
          </div></div>
          <dl class="detail-grid">
            <div><dt>${esc(t('releaseValidity'))}</dt><dd>${releaseValidity(decision.validity, t)}</dd></div>
            <div><dt>${esc(t('releaseConditions'))}</dt><dd class="prewrap">${esc(decision.conditions || '—')}</dd></div>
            <div><dt>${esc(t('releaseMeasures'))}</dt><dd class="prewrap">${esc(decision.measures || '—')}</dd></div>
            <div><dt>${esc(t('releaseScope'))}</dt><dd>${releaseScopeText(decision, decision.revision_id === revision?.id ? revision : null, t)}</dd></div>
            <div><dt>${esc(t('releaseUsers'))}</dt><dd>${releaseUsersText(decision, t)}</dd></div>
            <div><dt>${esc(t('releaseResidualActions'))}</dt><dd>${releaseResidualText(decision, t)}</dd></div>
          </dl>
        </li>`).join('')}</ol>` : `<p class="note">${esc(t('releaseNone'))}</p>`}
      ${form}
    </div>
  </section>`;
}

const stateKeys = {
  not_released: 'releaseOutcomeNotReleased',
  released_with_restrictions: 'releaseOutcomeRestricted',
  released_for_defined_use: 'releaseOutcomeDefinedUse',
  suspended: 'stateSuspended',
  revoked: 'stateRevoked',
  unverifiable: 'stateUnverifiable',
};
const stateEventKeys = { suspension: 'stateEventSuspension', revocation: 'stateEventRevocation' };
const basisKeys = {
  revision_not_current: 'stateBasisRevisionNotCurrent',
  content_changed: 'stateBasisContentChanged',
  revision_missing: 'stateBasisRevisionMissing',
  validity_unreadable: 'stateBasisValidityUnreadable',
};

// Instants are shown as recorded, in UTC, because the recorded calendar day of
// a validity and the instant it expires are different things.
function instantLabel(value) {
  if (!value) return '—';
  return `${esc(String(value).replace('T', ' ').slice(0, 19))} UTC`;
}

// The effective state is what the server computed for this dossier; the
// interface never derives a release from a historical decision. When the state
// cannot be verified the panel says so instead of leaving a release implied.
export function renderHandoverState({ state = undefined, canWrite = false, t }) {
  if (state === undefined) return '';
  const notice = `<p class="subtitle">${esc(t('stateNotice'))}</p>`;
  if (state == null) {
    return `<section class="handover-state panel" data-handover-state data-release-state="unverifiable">
      <div class="panel-header"><div><h2>${esc(t('handoverEffectiveState'))}</h2>${notice}</div></div>
      <div class="panel-body">
        <p><span class="badge" data-state="unverifiable">${esc(t('stateUnverifiable'))}</span></p>
        <p class="note">${esc(t('stateUnverifiableHint'))}</p>
      </div>
    </section>`;
  }
  const effective = stateKeys[state.state] ? state.state : 'unverifiable';
  const decision = state.decision || null;
  const events = Array.isArray(state.events) ? state.events : [];
  const released = Boolean(decision) && decision.outcome !== 'not_released';
  // A revoked release is terminal; a decision that releases nothing has no
  // suspension to record.
  const canAct = canWrite && released && effective !== 'revoked';
  const notes = [];
  if (effective === 'unverifiable' && basisKeys[state.basis]) {
    notes.push(`<p class="note" data-state-basis="${esc(state.basis)}">${esc(t(basisKeys[state.basis]))}</p>`);
  }
  if (effective === 'revoked') {
    notes.push(`<p class="note">${esc(t('stateRevokedAt'))}: ${instantLabel(state.revoked_at)}</p>`);
  }
  if (effective === 'suspended') {
    notes.push(`<p class="note">${esc(t('stateSuspendedUntil'))}: ${state.suspended_until == null
      ? esc(t('stateIndefinite')) : instantLabel(state.suspended_until)}</p>`);
  }
  if (state.expired) {
    notes.push(`<p class="note" data-state-expired="true">${esc(t('stateExpired'))} ${instantLabel(state.expiresAt)}</p>`);
  }
  const eventsTable = events.length ? `<div class="table-scroll"><table><thead><tr>
    <th scope="col">${esc(t('stateEventKind'))}</th><th scope="col">${esc(t('stateReason'))}</th>
    <th scope="col">${esc(t('stateSuspendedUntil'))}</th><th scope="col">${esc(t('stateActor'))}</th>
    <th scope="col">${esc(t('stateAt'))}</th></tr></thead><tbody>
    ${events.map(event => `<tr data-state-event-id="${esc(event.id)}" data-event-kind="${esc(event.kind)}">
      <td><span class="badge" data-status="${esc(event.kind)}">${esc(t(stateEventKeys[event.kind] || 'coreUnknown'))}</span></td>
      <td class="prewrap">${esc(event.reason)}</td>
      <td>${event.kind !== 'suspension' ? esc(t('stateFinal'))
        : event.suspended_until == null ? esc(t('stateIndefinite')) : instantLabel(event.suspended_until)}</td>
      <td><code>${esc(event.actor_id)}</code></td>
      <td>${instantLabel(event.created_at)}</td></tr>`).join('')}
    </tbody></table></div>` : `<p class="note">${esc(t('stateNoEvents'))}</p>`;
  const suspendForm = canAct ? `<form data-handover-form="release-suspend" class="form-grid">
    <label class="field full"><span>${esc(t('stateReason'))}</span>
      <textarea name="reason" required maxlength="2000" rows="2"></textarea></label>
    <label class="field"><span>${esc(t('stateSuspendedUntil'))}</span>
      <input type="datetime-local" name="suspendedUntil"></label>
    <div class="form-actions"><button type="submit">${esc(t('stateSuspend'))}</button></div>
    <p class="note full">${esc(t('stateSuspendHint'))}</p>
  </form>` : '';
  const revokeForm = canAct ? `<form data-handover-form="release-revoke" class="form-grid">
    <label class="field full"><span>${esc(t('stateReason'))}</span>
      <textarea name="reason" required maxlength="2000" rows="2"></textarea></label>
    <label class="field"><span>${esc(t('statePassword'))}</span>
      <input type="password" name="password" required autocomplete="current-password"></label>
    <div class="form-actions"><button type="submit" class="primary">${esc(t('stateRevoke'))}</button></div>
    <p class="note full">${esc(t('stateRevokeHint'))}</p>
  </form>` : '';
  return `<section class="handover-state panel" data-handover-state data-release-state="${esc(effective)}">
    <div class="panel-header"><div><h2>${esc(t('handoverEffectiveState'))}</h2>${notice}</div></div>
    <div class="panel-body">
      <p><span class="badge" data-state="${esc(effective)}">${esc(t(stateKeys[effective]))}</span>
        ${decision ? `<span class="note">${esc(t('handoverVersion'))} ${Number(decision.revision_number)}
          · ${esc(t(releaseOutcomeKeys[decision.outcome] || 'coreUnknown'))}</span>` : ''}</p>
      ${decision ? `<dl class="detail-grid">
        <div><dt>${esc(t('releaseValidity'))}</dt><dd>${releaseValidity(decision.validity, t)}
          ${decision.validity_timezone ? ` · ${esc(decision.validity_timezone)}` : ''}</dd></div>
        <div><dt>${esc(t('stateExpiresAt'))}</dt><dd>${state.expiresAt == null
          ? esc(t('stateExpiryNone')) : instantLabel(state.expiresAt)}</dd></div>
        <div><dt>${esc(t('releaseDecidedAt'))}</dt><dd>${instantLabel(decision.decided_at)}</dd></div>
        <div><dt>${esc(t('releaseDecidedBy'))}</dt><dd><code>${esc(decision.decided_by_id || '—')}</code></dd></div>
      </dl>` : `<p class="note">${esc(t('releaseNone'))}</p>`}
      ${notes.join('')}
      ${decision ? `<h3>${esc(t('stateEvents'))}</h3>${eventsTable}` : ''}
      ${suspendForm}
      ${revokeForm}
    </div>
  </section>`;
}

function date(value) {
  return value ? esc(String(value).slice(0, 10)) : '—';
}

function dateInputValue(value) {
  return value ? esc(String(value).slice(0, 10)) : '';
}

function pathText(value) {
  if (value == null || value === '') return '—';
  try {
    const path = JSON.parse(value);
    if (Array.isArray(path)) return path.map(node => node.name || node.id || node.kind).filter(Boolean).join(' / ') || '—';
  } catch { /* The stored value may be plain text. */ }
  return String(value);
}

export function renderHandoverList({ dossiers = [], canWrite = false, t }) {
  return `<section class="handover-view" data-handover-view="list">
    <div class="panel"><div class="panel-header"><div><h1>${esc(t('handoverTitle'))}</h1><p class="subtitle">${esc(t('handoverDeliveryNotice'))}</p></div></div>
      <div class="panel-body">
        ${canWrite ? `<form data-handover-form="create-dossier" class="form-grid">
          <label class="field"><span>${esc(t('handoverDossierTitle'))}</span><input name="title" required maxlength="200"></label>
          <div class="form-actions"><button type="submit" class="primary">${esc(t('handoverNewDossier'))}</button></div>
        </form>` : ''}
        <h2>${esc(t('handoverDossiers'))}</h2>
        ${dossiers.length ? `<ul class="handover-dossier-list">${dossiers.map(dossier => `<li>
          <button type="button" class="text-button" data-handover-action="open" data-id="${esc(dossier.id)}">${esc(dossier.title)}</button>
          <span>${esc(t('handoverRevisions'))}: ${Number(dossier.revision_count || 0)}</span>
          ${dossier.current_revision ? statusBadge(dossier.current_revision.status, t) : `<span class="note">${esc(t('handoverNoCurrent'))}</span>`}
        </li>`).join('')}</ul>` : `<p class="note">${esc(t('handoverNoDossiers'))}</p>`}
      </div>
    </div>
  </section>`;
}

export function renderHandoverRevision({ revision, canWrite = false, isCurrent = false, t }) {
  if (!revision) return `<p class="note">${esc(t('handoverSelectRevision'))}</p>`;
  const refs = Array.isArray(revision.refs) ? revision.refs : [];
  const excluded = Array.isArray(revision.excluded_place_ids) ? revision.excluded_place_ids : [];
  const grouped = Object.fromEntries(Object.keys(kindKeys).map(kind => [kind, refs.filter(ref => ref.ref_kind === kind)]));
  const draft = revision.status === 'draft';
  const hashKey = revision.hash_valid == null ? 'handoverHashDraft' : revision.hash_valid ? 'handoverHashValid' : 'handoverHashInvalid';
  return `<article class="handover-snapshot" data-handover-revision="${esc(revision.id)}" data-status="${esc(revision.status)}">
    <div class="panel-header"><div><h2>${esc(t('handoverSnapshot'))} · ${Number(revision.revision)}</h2>
      <p>${esc(revision.title)} ${statusBadge(revision.status, t)}</p></div></div>
    <div class="panel-body">
      <dl class="detail-grid">
        <div><dt>${esc(t('handoverIntendedUse'))}</dt><dd class="prewrap">${esc(revision.intended_use)}</dd></div>
        <div><dt>${esc(t('handoverExcludedPlaceIds'))}</dt><dd>${excluded.length ? excluded.map(esc).join(', ') : '—'}</dd></div>
        <div><dt>${esc(t('handoverValidUntil'))}</dt><dd>${date(revision.valid_until)}</dd></div>
        <div><dt>${esc(t('handoverCompletionDue'))}</dt><dd>${date(revision.completion_due)}</dd></div>
        <div><dt>${esc(t('handoverHash'))}</dt><dd><code>${esc(revision.content_hash || '—')}</code> · ${esc(t(hashKey))}</dd></div>
      </dl>
      ${Object.entries(kindKeys).map(([kind, key]) => `<section class="handover-ref-group" data-ref-kind="${kind}">
        <h3>${esc(t(key))}</h3>
        ${grouped[kind].length ? `<div class="table-scroll"><table><thead><tr><th>${esc(t('handoverLabel'))}</th><th>${esc(t('handoverStatus'))}</th><th>${esc(t('handoverRecordedPath'))}</th>${draft && canWrite ? `<th>${esc(t('handoverActions'))}</th>` : ''}</tr></thead><tbody>
          ${grouped[kind].map(ref => `<tr data-ref-id="${esc(ref.id)}"><td>${esc(ref.label)}</td><td>${esc(ref.ref_status)}</td><td>${esc(pathText(ref.recorded_path))}</td>${draft && canWrite ? `<td><button type="button" class="text-button" data-handover-action="remove-ref" data-id="${esc(ref.id)}">${esc(t('handoverRemove'))}</button></td>` : ''}</tr>`).join('')}
        </tbody></table></div>` : `<p class="note">${esc(t('handoverNoRefs'))}</p>`}
      </section>`).join('')}
      ${canWrite && draft ? `<form data-handover-form="edit-revision" class="form-grid">
        <label class="field"><span>${esc(t('handoverRevisionTitle'))}</span><input name="title" required maxlength="200" value="${esc(revision.title)}"></label>
        <label class="field full"><span>${esc(t('handoverIntendedUse'))}</span><textarea name="intendedUse" required maxlength="10000">${esc(revision.intended_use)}</textarea></label>
        <label class="field"><span>${esc(t('handoverExcludedPlaceIds'))}</span><input name="excludedPlaceIds" value="${esc(excluded.join(','))}"></label>
        <label class="field"><span>${esc(t('handoverValidUntil'))}</span><input type="date" name="validUntil" value="${dateInputValue(revision.valid_until)}"></label>
        <label class="field"><span>${esc(t('handoverCompletionDue'))}</span><input type="date" name="completionDue" value="${dateInputValue(revision.completion_due)}"></label>
        <div class="form-actions"><button type="submit" class="primary">${esc(t('handoverSaveChanges'))}</button></div>
      </form>
      <form data-handover-form="add-ref" class="form-grid">
        <label class="field"><span>${esc(t('handoverRefKind'))}</span><select name="refKind">${Object.entries(kindKeys).map(([kind, key]) => `<option value="${kind}">${esc(t(key))}</option>`).join('')}</select></label>
        <label class="field full"><span>${esc(t('handoverRefId'))}</span><select name="refId" required></select></label>
        <div class="form-actions"><button type="submit" class="primary">${esc(t('handoverAddRef'))}</button></div>
      </form>
      <div class="form-actions"><button type="button" class="primary" data-handover-action="publish">${esc(t('handoverPublish'))}</button></div>` : ''}
      ${canWrite && revision.status === 'published' && isCurrent ? `<div class="form-actions"><button type="button" data-handover-action="supersede">${esc(t('handoverSupersede'))}</button></div>` : ''}
      ${revision.status !== 'draft' ? `<p class="note">${esc(t('handoverFrozen'))}</p>` : ''}
    </div>
  </article>`;
}

export function renderHandoverDetail({ dossier, selectedRevision, canWrite = false, attestationSet = null, releases = null,
  releaseState = undefined, execution = null, t }) {
  const currentId = dossier.current_revision_id;
  return `<section class="handover-view" data-handover-view="detail">
    <div class="panel"><div class="panel-header"><div><button type="button" class="text-button" data-handover-action="back">← ${esc(t('handoverDossiers'))}</button>
      <h1>${esc(dossier.title)}</h1><p class="subtitle">${esc(t('handoverDeliveryNotice'))}</p></div></div>
      <div class="panel-body">
        ${canWrite ? `<form data-handover-form="rename-dossier" class="form-grid"><label class="field"><span>${esc(t('handoverDossierTitle'))}</span><input name="title" required maxlength="200" value="${esc(dossier.title)}"></label><div class="form-actions"><button type="submit">${esc(t('handoverRenameDossier'))}</button></div></form>` : ''}
        <h2>${esc(t('handoverRevisions'))}</h2>
        ${dossier.revisions.length ? `<ol class="handover-timeline">${dossier.revisions.map(revision => `<li data-status="${esc(revision.status)}">
          <button type="button" class="text-button" data-handover-action="open-revision" data-id="${esc(revision.id)}">${esc(t('handoverVersion'))} ${Number(revision.revision)} · ${esc(revision.title)}</button>
          ${statusBadge(revision.status, t)} ${revision.id === currentId ? `<strong>${esc(t('handoverCurrent'))}</strong>` : ''}
        </li>`).join('')}</ol>` : `<p class="note">${esc(t('handoverNoRevisions'))}</p>`}
        ${canWrite ? `<form data-handover-form="create-revision" class="form-grid">
          <label class="field"><span>${esc(t('handoverRevisionTitle'))}</span><input name="title" required maxlength="200" value="${esc(dossier.title)}"></label>
          <label class="field full"><span>${esc(t('handoverIntendedUse'))}</span><textarea name="intendedUse" required maxlength="10000">${esc(t('handoverDeliveryNotice'))}</textarea></label>
          <label class="field"><span>${esc(t('handoverExcludedPlaceIds'))}</span><input name="excludedPlaceIds"></label>
          <label class="field"><span>${esc(t('handoverValidUntil'))}</span><input type="date" name="validUntil"></label>
          <label class="field"><span>${esc(t('handoverCompletionDue'))}</span><input type="date" name="completionDue"></label>
          <div class="form-actions"><button type="submit" class="primary">${esc(t('handoverCreateRevision'))}</button></div>
        </form>` : ''}
      </div>
    </div>
    ${renderHandoverRevision({ revision: selectedRevision, canWrite,
      isCurrent: selectedRevision?.id === currentId, t })}
    ${renderHandoverAttestations({ set: attestationSet, canWrite, t })}
    ${renderHandoverState({ state: releaseState, canWrite, t })}
    ${renderHandoverReleases({ releases, canWrite, revision: selectedRevision,
      currentRevisionId: dossier.current_revision_id, t })}
    ${execution ? renderHandoverExecutionLinks({ ...execution, canWrite, t }) : ''}
  </section>`;
}

function formText(form, name) {
  return String(form.elements[name]?.value || '').trim();
}

function checkedValues(form, name) {
  if (typeof form.querySelectorAll === 'function') {
    return [...form.querySelectorAll(`[name="${name}"]:checked`)].map(element => String(element.value));
  }
  const field = form.elements?.[name];
  if (!field) return [];
  return (Array.isArray(field) ? field : [field]).filter(element => element.checked).map(element => String(element.value));
}

function releaseInput(form, revision) {
  const scope = checkedValues(form, 'scope').flatMap(value => {
    const index = value.indexOf(':');
    return index < 0 ? [] : [{ kind: value.slice(0, index), id: value.slice(index + 1) }];
  });
  const users = [
    ...checkedValues(form, 'userRole').map(role => ({ role })),
    ...formText(form, 'userIds').split(',').map(value => value.trim()).filter(Boolean).map(userId => ({ userId })),
  ];
  const kind = formText(form, 'validityKind');
  const validity = kind === 'indefinite' ? { indefinite: true }
    : kind === 'until' ? { until: formText(form, 'validityUntil') } : null;
  const residualActions = formText(form, 'residualActions').split('\n').map(line => line.trim()).filter(Boolean)
    .map(line => {
      const [action = '', responsibleUserId = ''] = line.split('|').map(value => value.trim());
      return { action, responsibleUserId };
    });
  return {
    revisionId: revision.id,
    outcome: formText(form, 'outcome'),
    conditions: formText(form, 'conditions') || null,
    measures: formText(form, 'measures') || null,
    scope, users, validity, residualActions,
  };
}

function revisionInput(form) {
  const excluded = formText(form, 'excludedPlaceIds');
  return {
    title: formText(form, 'title'),
    intendedUse: formText(form, 'intendedUse'),
    excludedPlaceIds: excluded ? excluded.split(',').map(value => value.trim()).filter(Boolean) : [],
    validUntil: formText(form, 'validUntil') || null,
    completionDue: formText(form, 'completionDue') || null,
  };
}

function referenceEntries(references) {
  return Object.entries(references).flatMap(([kind, rows]) => rows.map(row => ({
    kind, id: row.id, label: row.label || row.filename || row.name || row.tag || row.id,
  })));
}

export function mountHandoverDossiers(root, { api, site, role, language = 'it', offline = false, t, errorMessage = error => error?.message || 'error' }) {
  const previous = mounted.get(root);
  previous?.abort?.();
  const controller = new AbortController();
  mounted.set(root, { abort: () => controller.abort() });
  root.innerHTML = '<div data-handover-mount></div>';
  const container = root.firstElementChild;
  const canWrite = handoverRoleCanEdit(role);
  let dossiers = [], dossier = null, revision = null, attestationSet = null, releases = null, releaseState,
    references = { place: [], asset: [], document: [], evidence: [] };
  // C-13. The outcome of a link is never stored: it is the answer of the explicit
  // access check at the moment the dossier is opened.
  let executionLinks = [], executionOutcomes = {}, executionError = null, executionRevokeId = null,
    executionCurrentRevision = null, executionTargets = {}, executionTargetStates = {};
  // A lost response re-renders the form, so the retry key of the pending attempt lives here and not
  // in the form dataset: the same declaration must retry with the same key and cannot duplicate.
  let attestationAttempt = null;
  const alive = () => !controller.signal.aborted && root.isConnected && container.isConnected;
  const failure = error => `<p role="alert">${esc(errorMessage(error))}</p>`;

  function renderList(error = null) {
    if (!alive()) return;
    container.innerHTML = `${error ? failure(error) : ''}${renderHandoverList({ dossiers, canWrite, t })}`;
  }

  function renderDetail(error = null) {
    if (!alive()) return;
    container.innerHTML = `${error ? failure(error) : ''}${renderHandoverDetail({ dossier, selectedRevision: revision,
      canWrite, attestationSet, releases, releaseState,
      execution: {
        links: executionLinks, outcomes: executionOutcomes, targets: executionTargets,
        targetStates: executionTargetStates, currentRevision: executionCurrentRevision,
        revokeLinkId: executionRevokeId, error: executionError,
      },
      t })}`;
    populateReferences();
    populateExecutionTargets();
  }

  function populateReferences() {
    const refKind = container.querySelector('select[name="refKind"]'), refId = container.querySelector('select[name="refId"]');
    if (!refKind || !refId) return;
    const update = () => {
      refId.innerHTML = referenceEntries({ [refKind.value]: references[refKind.value] || [] })
        .map(entry => `<option value="${esc(entry.id)}">${esc(entry.label)}</option>`).join('');
    };
    refKind.onchange = update;
    update();
  }

  async function loadList() {
    try {
      dossiers = await api.listHandoverDossiers(site);
      if (alive()) renderList();
    } catch (error) { if (alive()) renderList(error); }
  }

  // C-13: the choices of the link form are the records the server lets this
  // caller read. A module the server denies is stated as denied instead of
  // leaving an empty list that would look like "no records".
  function populateExecutionTargets() {
    const kindField = container.querySelector('select[name="targetKind"]');
    const targetField = container.querySelector('select[name="targetId"]');
    if (!kindField || !targetField) return;
    const update = () => {
      const kind = kindField.value;
      targetField.innerHTML = (executionTargets[kind] || [])
        .map(target => `<option value="${esc(target.id)}">${esc(target.label)}</option>`).join('');
      const requirementField = container.querySelector('select[name="requirement"]');
      // The requirement follows the target kind: only a task has transitions of
      // its own, exactly as the API refuses any other combination.
      if (requirementField) {
        requirementField.innerHTML = executionRequirementsFor(kind)
          .map(requirement => `<option value="${esc(requirement)}">${esc(t(EXECUTION_REQUIREMENT_KEYS[requirement]))}</option>`).join('');
      }
    };
    kindField.onchange = update;
    update();
  }

  // A site can hold more deviations than one page, and the server always applies
  // LIMIT and OFFSET: the loader follows the pages instead of treating the first
  // answer as the whole list. The page cap is stated in the form, never silent.
  const DEVIATION_PAGE_SIZE = 200;
  const DEVIATION_MAX_PAGES = 20;
  async function listAllDeviations() {
    const rows = [];
    for (let page = 0; page < DEVIATION_MAX_PAGES; page++) {
      const batch = await api.listDeviations({ site_id: site, limit: DEVIATION_PAGE_SIZE, offset: rows.length });
      const entries = Array.isArray(batch) ? batch : [];
      rows.push(...entries);
      if (entries.length < DEVIATION_PAGE_SIZE) return { rows, partial: false };
    }
    return { rows, partial: true };
  }

  async function loadExecutionTargets() {
    if (!canWrite || !dossier) return;
    const loaders = {
      wbs: async () => ({ rows: (await api.listWbs(site, true)).map(node => ({
        id: node.id, label: `${node.wbs_code}${node.description ? ` · ${node.description}` : ''}`,
      })) }),
      task: async () => ({ rows: (await api.listTasks({ site_id: site })).map(task => ({
        id: task.id, label: `${task.title || task.id}${task.status ? ` · ${task.status}` : ''}`,
      })) }),
      deviation: async () => {
        const { rows, partial } = await listAllDeviations();
        return { rows: rows.map(row => ({
          id: row.id, label: `${row.deviationNo ?? row.deviation_no ?? '—'} · ${row.title ?? '—'}`,
        })), state: partial ? 'partial' : 'ready' };
      },
    };
    const targets = {}, states = {};
    for (const kind of Object.keys(loaders)) {
      try {
        const loaded = await loaders[kind]();
        targets[kind] = loaded.rows;
        states[kind] = loaded.state || 'ready';
      } catch (error) {
        // The module permission belongs to the server: a refusal is shown as a
        // refusal and no target of that kind is offered.
        states[kind] = ['MODULE_FORBIDDEN', 'FORBIDDEN'].includes(error?.code) ? 'denied' : 'unavailable';
        targets[kind] = [];
      }
    }
    if (!alive()) return;
    executionTargets = targets;
    executionTargetStates = states;
    renderDetail();
  }

  // One read per target and requirement: two areas of the same target share the
  // same check, and every active prerequisite must hold for the outcome to say
  // the transition is allowed.
  async function loadExecutionOutcomes(links) {
    const outcomes = {};
    for (const link of links) {
      if (!link.active) continue;
      const key = executionOutcomeKey(link.target?.kind, link.target?.id, link.requirement);
      if (Object.hasOwn(outcomes, key)) continue;
      try {
        outcomes[key] = executionOutcomeFromAccess(await api.handoverExecutionAccess(site, {
          targetKind: link.target?.kind, targetId: link.target?.id, requirement: link.requirement,
        }));
      } catch (error) {
        // A refusal is displayed as the server reported it; nothing is inferred
        // from the frozen target status of the link.
        outcomes[key] = executionOutcomeFromError(error);
      }
    }
    return outcomes;
  }

  async function loadExecutionLinks() {
    executionLinks = [];
    executionOutcomes = {};
    executionError = null;
    try {
      const result = await api.listHandoverExecutionLinks(site, dossier.id);
      executionLinks = Array.isArray(result?.links) ? result.links : [];
      executionOutcomes = await loadExecutionOutcomes(executionLinks);
    } catch (error) {
      // A denied module and a failed read both leave the list empty and state
      // why: the interface never falls back to a stored copy of the links.
      executionError = errorMessage(error);
    }
  }

  // A new decision, a suspension and a revocation all change the answer of the
  // access check: the outcomes are asked again before the panel is painted, so a
  // suspended or revoked release never keeps showing "prerequisite met" while
  // the server already refuses the transition.
  async function reloadExecutionOutcomes() {
    if (!executionLinks.length && !executionError) return;
    await loadExecutionLinks();
  }

  async function loadExecutionCurrentRevision() {
    const meta = (dossier.revisions || []).find(row => row.id === dossier.current_revision_id) || null;
    if (!meta || meta.status !== 'published') return null;
    if (revision?.id === meta.id) return revision;
    try { return await api.getHandoverRevision(site, dossier.id, meta.id); }
    catch { return null; }
  }

  async function loadReferenceChoices() {
    if (!canWrite) return;
    const [places, assets, attachments] = await Promise.all([
      api.listPlaces(site, { includeArchived: true }), api.listAssets(site, { includeArchived: true }),
      api.listAttachments({ site_id: site }),
    ]);
    references = {
      place: places.map(row => ({ id: row.id, label: row.name })),
      asset: assets.map(row => ({ id: row.id, label: [row.tag, row.name].filter(Boolean).join(' · ') })),
      document: attachments.map(row => ({ id: row.id, label: row.filename })),
      evidence: attachments.map(row => ({ id: row.id, label: row.filename })),
    };
    if (dossier && revision?.status === 'draft' && alive()) populateReferences();
  }

  async function loadAttestations(revisionId) {
    try { return await api.getHandoverAttestations(site, dossier.id, revisionId); }
    catch { return null; }
  }

  async function loadReleases() {
    try { return await api.listHandoverReleases(site, dossier.id); }
    catch { return null; }
  }

  // The effective state is recomputed by the server at every read. When the
  // call fails the panel states that the state is not verifiable: the interface
  // never falls back to the last known decision.
  async function loadReleaseState() {
    try { return await api.getHandoverReleaseState(site, dossier.id); }
    catch { return null; }
  }

  async function loadRevision(id) {
    revision = await api.getHandoverRevision(site, dossier.id, id);
    attestationSet = revision.status === 'draft' ? null : await loadAttestations(id);
    if (alive()) renderDetail();
  }

  async function openDossier(id, revisionId = null) {
    try {
      dossier = await api.getHandoverDossier(site, id);
      const selected = revisionId || dossier.current_revision_id || dossier.revisions[0]?.id;
      revision = selected ? await api.getHandoverRevision(site, dossier.id, selected) : null;
      attestationSet = revision && revision.status !== 'draft' ? await loadAttestations(revision.id) : null;
      releases = await loadReleases();
      releaseState = await loadReleaseState();
      executionCurrentRevision = await loadExecutionCurrentRevision();
      executionRevokeId = null;
      await loadExecutionLinks();
      if (!alive()) return;
      renderDetail();
      void loadReferenceChoices().catch(error => { if (alive()) renderDetail(error); });
      void loadExecutionTargets().catch(error => { if (alive()) renderDetail(error); });
    } catch (error) { if (alive()) renderList(error); }
  }

  container.onclick = async event => {
    const control = event.target.closest('[data-handover-action]');
    if (!control || !alive()) return;
    const action = control.dataset.handoverAction;
    try {
      if (action === 'open') await openDossier(control.dataset.id);
      else if (action === 'open-revision') await loadRevision(control.dataset.id);
      else if (action === 'back') { dossier = null; revision = null; attestationSet = null; releases = null; releaseState = undefined;
        executionLinks = []; executionOutcomes = {}; executionError = null; executionRevokeId = null;
        executionCurrentRevision = null; executionTargets = {}; executionTargetStates = {};
        await loadList(); }
      else if (action === 'revoke-execution-link') { executionRevokeId = control.dataset.id; renderDetail(); }
      else if (action === 'cancel-execution-link-revoke') { executionRevokeId = null; renderDetail(); }
      else if (action === 'remove-ref') {
        revision = await api.removeHandoverRef(site, dossier.id, revision.id, control.dataset.id);
        await openDossier(dossier.id, revision.id);
      } else if (action === 'publish') {
        revision = await api.publishHandoverRevision(site, dossier.id, revision.id);
        await openDossier(dossier.id, revision.id);
      } else if (action === 'supersede') {
        revision = await api.supersedeHandoverRevision(site, dossier.id, revision.id);
        await openDossier(dossier.id, revision.id);
      }
    } catch (error) { if (alive()) renderDetail(error); }
  };

  container.onsubmit = async event => {
    const form = event.target.closest('[data-handover-form]');
    if (!form || !alive()) return;
    event.preventDefault();
    const operation = form.dataset.handoverForm;
    try {
      if (operation === 'create-dossier') {
        const created = await api.createHandoverDossier(site, { title: formText(form, 'title') });
        await loadList();
        await openDossier(created.id);
      } else if (!dossier) return;
      else if (operation === 'rename-dossier') {
        dossier = await api.updateHandoverDossier(site, dossier.id, { title: formText(form, 'title') });
        renderDetail();
      } else if (operation === 'create-revision') {
        const prior = dossier.current_revision?.status === 'published' ? dossier.current_revision_id : null;
        const created = await api.createHandoverRevision(site, dossier.id, { ...revisionInput(form), supersedesId: prior });
        await openDossier(dossier.id, created.id);
      } else if (operation === 'edit-revision') {
        revision = await api.updateHandoverRevision(site, dossier.id, revision.id, revisionInput(form));
        await openDossier(dossier.id, revision.id);
      } else if (operation === 'add-ref') {
        revision = await api.addHandoverRef(site, dossier.id, revision.id,
          { refKind: formText(form, 'refKind'), refId: formText(form, 'refId') });
        await openDossier(dossier.id, revision.id);
      } else if (operation === 'attestation-requirement') {
        attestationSet = await api.setHandoverAttestationRequirement(site, dossier.id, revision.id,
          { requiredSignatories: Number(formText(form, 'requiredSignatories')) });
        renderDetail();
      } else if (operation === 'attest') {
        const [authorityRoleId, delegated = ''] = formText(form, 'authority').split(':');
        const body = { authorityRoleId, delegationId: delegated || null, text: formText(form, 'text'),
          revisionContentHash: attestationSet.revision_content_hash };
        const fingerprint = JSON.stringify([body, revision.id]);
        // The same content keeps one idempotency key, so a retried submission cannot duplicate it,
        // even when the failed response re-rendered the form and discarded its dataset.
        if (attestationAttempt?.fingerprint !== fingerprint) attestationAttempt = { fingerprint, key: crypto.randomUUID() };
        await api.reauthenticate({ password: form.elements.password?.value || '' });
        attestationSet = await api.attestHandoverRevision(site, dossier.id, revision.id, body,
          attestationAttempt.key);
        renderDetail();
      } else if (operation === 'release-decision') {
        await api.createHandoverRelease(site, dossier.id, releaseInput(form, revision));
        releases = await loadReleases();
        releaseState = await loadReleaseState();
        // A new decision is the state a refused prerequisite is waiting for.
        await reloadExecutionOutcomes();
        renderDetail();
      } else if (operation === 'release-suspend') {
        const until = formText(form, 'suspendedUntil');
        releaseState = await api.recordHandoverReleaseState(site, dossier.id, {
          kind: 'suspension', decisionId: releaseState?.decision?.id, reason: formText(form, 'reason'),
          suspendedUntil: until && Number.isFinite(Date.parse(until)) ? new Date(until).toISOString() : null,
        });
        await reloadExecutionOutcomes();
        renderDetail();
      } else if (operation === 'release-revoke') {
        await api.reauthenticate({ password: form.elements.password?.value || '' });
        releaseState = await api.recordHandoverReleaseState(site, dossier.id, {
          kind: 'revocation', decisionId: releaseState?.decision?.id, reason: formText(form, 'reason'),
        });
        await reloadExecutionOutcomes();
        renderDetail();
      } else if (operation === 'execution-link') {
        // The link names the current published revision, as the API requires: the
        // area is the one recorded by that revision and not by the browsed one.
        const [scopeKind, scopeRefId] = formText(form, 'scope').split(':');
        await api.createHandoverExecutionLink(site, dossier.id, {
          revisionId: executionCurrentRevision.id, scopeKind, scopeRefId,
          targetKind: formText(form, 'targetKind'), targetId: formText(form, 'targetId'),
          requirement: formText(form, 'requirement'),
        });
        await loadExecutionLinks();
        renderDetail();
      } else if (operation === 'revoke-execution-link') {
        await api.revokeHandoverExecutionLink(site, dossier.id, form.dataset.executionLinkId,
          { reason: formText(form, 'reason') });
        executionRevokeId = null;
        await loadExecutionLinks();
        renderDetail();
      }
    } catch (error) {
      if (!alive()) return;
      if (dossier) renderDetail(error);
      else renderList(error);
    }
  };

  container.innerHTML = `<p role="status">${esc(t(offline ? 'handoverOnlineOnly' : 'loading'))}</p>`;
  if (offline) return;
  void loadList();
  return { reload: loadList, destroy: () => controller.abort() };
}
