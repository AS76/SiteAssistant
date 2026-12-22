// Pure rules and markup for the punch list (site leftovers) register.
// The shell supplies translation, escaping and references. This module never
// touches the DOM, network or storage and never predicts a server capability.

import {
  formatQualityInstant, referenceAssetLabel, referenceMemberLabel, referencePlaceLabel,
} from './quality-ui.mjs';
import { statusGlyphMarkup } from './status-glyphs.mjs';

export const formatPunchInstant = formatQualityInstant;
export const PUNCH_LIST_LIMIT = 500;
export const punchWriteRoles = Object.freeze(['owner', 'editor', 'site_manager']);
// The verify capability is not exposed in the session: every real membership
// offers the control, the server decides and the shell translates FORBIDDEN.
// The simulated demo role is explicitly excluded.
export const punchVerifyRoles = Object.freeze(['owner', 'editor', 'site_manager', 'supervisor', 'hse',
  'quality', 'pm', 'contractor_admin', 'worker', 'viewer', 'verifier']);
export const punchStatuses = Object.freeze(['open', 'in_progress', 'resolved', 'verified', 'closed', 'rejected']);
export const punchSeverities = Object.freeze(['blocking', 'major', 'minor']);
export const punchEvents = Object.freeze(['created', 'started', 'resolved', 'verified', 'closed', 'rejected',
  'verification_failed']);
const TERMINAL = Object.freeze(['closed', 'rejected']);
const NON_TERMINAL = Object.freeze(['open', 'in_progress', 'resolved', 'verified']);

export const punchMessageKeys = Object.freeze([
  'punch', 'punchSub', 'punchNew', 'punchRefresh', 'punchEmpty', 'punchEmptyHint', 'punchEmptyFiltered',
  'punchEmptyFilteredHint', 'punchClearFilters', 'punchLimitNotice', 'punchReadOnly',
  'punchConflictReloaded', 'punchCreated', 'punchSaved', 'punchCreateHint', 'punchNoAreasHint',
  'punchBlockingNotice', 'punchDowngradeVerify', 'punchNoEvents', 'punchSummary',
  'punchFilterStatus', 'punchFilterSeverity', 'punchFilterArea', 'punchAllStatuses', 'punchAllSeverities',
  'punchAllAreas', 'punchSeverity', 'punchTitleField', 'punchStatus', 'punchArea', 'punchResponsible',
  'punchCreatedBy', 'punchCreatedAt', 'punchVersion', 'punchDescription', 'punchRequestedAt', 'punchUpdatedAt',
  'punchResolutionNote', 'punchResolvedBy', 'punchResolvedAt', 'punchVerifiedBy', 'punchVerifiedAt',
  'punchClosedBy', 'punchClosedAt', 'punchRejectedBy', 'punchRejectedAt', 'punchRejectionNote',
  'punchTimeline', 'punchAreaPlace', 'punchAreaAsset', 'punchResponsibleTeam', 'punchResponsibleCompany',
  'punchResponsibleIdHint', 'punchChooseResponsible', 'punchReasonLabel', 'punchReasonRequired',
  'punchResolutionLabel', 'punchNoteOptional',
  'punchAreaKind', 'punchResponsibleKind', 'punchChooseSeverity', 'punchChooseArea',
  'punchStatusOpen', 'punchStatusInProgress', 'punchStatusResolved', 'punchStatusVerified',
  'punchStatusClosed', 'punchStatusRejected', 'punchStatusUnknown',
  'punchSeverityBlocking', 'punchSeverityMajor', 'punchSeverityMinor', 'punchSeverityUnknown',
  'punchEventCreated', 'punchEventStarted', 'punchEventResolved', 'punchEventVerified',
  'punchEventClosed', 'punchEventRejected', 'punchEventVerificationFailed', 'punchEventUnknown',
  'punchActionStart', 'punchActionResolve', 'punchActionVerify', 'punchActionFailVerification',
  'punchActionClose', 'punchActionReject', 'punchActionEdit',
  'punchStartHint', 'punchResolveHint', 'punchVerifyHint', 'punchFailHint', 'punchCloseHint',
  'punchRejectHint', 'punchEditHint',
  'punchErrorConflict', 'punchErrorTransition', 'punchErrorLocked', 'punchErrorAreaImmutable',
  'punchErrorResolverExcluded', 'punchErrorBlocking', 'punchErrorVerifyForbidden', 'punchErrorNotFound',
  'punchErrorAreaRef', 'punchErrorResponsibleRef',
  'loading', 'cancel', 'save', 'optional', 'coreOnlineOnly', 'coreOnlineHint', 'coreUnknown',
  'invalidData', 'forbidden', 'versionConflict', 'apiError',
]);

const statusKeys = Object.freeze({
  open: 'punchStatusOpen', in_progress: 'punchStatusInProgress', resolved: 'punchStatusResolved',
  verified: 'punchStatusVerified', closed: 'punchStatusClosed', rejected: 'punchStatusRejected',
});
const severityKeys = Object.freeze({
  blocking: 'punchSeverityBlocking', major: 'punchSeverityMajor', minor: 'punchSeverityMinor',
});
const eventKeys = Object.freeze({
  created: 'punchEventCreated', started: 'punchEventStarted', resolved: 'punchEventResolved',
  verified: 'punchEventVerified', closed: 'punchEventClosed', rejected: 'punchEventRejected',
  verification_failed: 'punchEventVerificationFailed',
});
const severityGlyphs = Object.freeze({ blocking: '▲', major: '◆', minor: '▽' });
const fallbackStatusGlyphs = Object.freeze({
  open: '○', in_progress: '▶', resolved: '◆', verified: '✓', closed: '✓', rejected: '▲',
});
const actionPresentation = Object.freeze({
  started: { label: 'punchActionStart', hint: 'punchStartHint' },
  resolved: { label: 'punchActionResolve', hint: 'punchResolveHint', resolution: true, required: true },
  verified: { label: 'punchActionVerify', hint: 'punchVerifyHint' },
  verification_failed: { label: 'punchActionFailVerification', hint: 'punchFailHint', reason: true, required: true },
  closed: { label: 'punchActionClose', hint: 'punchCloseHint' },
  rejected: { label: 'punchActionReject', hint: 'punchRejectHint', reason: true, required: true, danger: true },
});

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g,
  character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const pick = (row, camel, snake, fallback = null) => row?.[camel] ?? row?.[snake] ?? fallback;
const fill = (template, values) => String(template).replace(/\{(\w+)\}/g,
  (match, key) => values[key] ?? match);

function context(ctx = {}) {
  return {
    t: ctx.t || (key => key), esc: ctx.esc || escapeHtml, language: ctx.language || 'it',
    role: ctx.role, userId: ctx.userId, offline: Boolean(ctx.offline),
    members: Array.isArray(ctx.members) ? ctx.members : [],
    places: Array.isArray(ctx.places) ? ctx.places : [],
    assets: Array.isArray(ctx.assets) ? ctx.assets : [],
    teams: Array.isArray(ctx.teams) ? ctx.teams : [],
    companies: Array.isArray(ctx.companies) ? ctx.companies : [],
    filters: ctx.filters || {},
    // The shell passes the grant explicitly; pure callers that pass reference
    // lists without the flag are treated as having the registry available.
    registryVisible: ctx.registryVisible !== undefined || ctx.registry !== undefined
      ? Boolean(ctx.registryVisible ?? ctx.registry)
      : (Array.isArray(ctx.teams) && ctx.teams.length > 0)
        || (Array.isArray(ctx.companies) && ctx.companies.length > 0),
    prefill: ctx.prefill && typeof ctx.prefill === 'object' ? ctx.prefill : null,
    kind: ctx.kind, ref: ctx.ref, areaKind: ctx.areaKind, areaRef: ctx.areaRef,
  };
}

function normalizeEvent(row) {
  if (!row) return null;
  return {
    id: pick(row, 'id', 'id'),
    itemId: pick(row, 'itemId', 'item_id'),
    event: pick(row, 'event', 'event'),
    actorId: pick(row, 'actorId', 'actor_id'),
    at: pick(row, 'at', 'at'),
    note: pick(row, 'note', 'note'),
    version: Number(pick(row, 'version', 'version', 0)),
  };
}

export function normalizePunchItem(row) {
  if (!row) return null;
  const areaKey = pick(row, 'areaKey', 'area_key');
  let placeId = pick(row, 'placeId', 'place_id');
  let assetId = pick(row, 'assetId', 'asset_id');
  if (!placeId && !assetId && typeof areaKey === 'string') {
    if (areaKey.startsWith('place:')) placeId = areaKey.slice(6);
    else if (areaKey.startsWith('asset:')) assetId = areaKey.slice(6);
  }
  return {
    id: pick(row, 'id', 'id'),
    siteId: pick(row, 'siteId', 'site_id'),
    placeId,
    assetId,
    areaKey: areaKey || (placeId ? `place:${String(placeId).toLowerCase()}`
      : assetId ? `asset:${String(assetId).toLowerCase()}` : null),
    title: pick(row, 'title', 'title'),
    description: pick(row, 'description', 'description'),
    severity: pick(row, 'severity', 'severity'),
    responsibleTeamId: pick(row, 'responsibleTeamId', 'responsible_team_id'),
    responsibleCompanyId: pick(row, 'responsibleCompanyId', 'responsible_company_id'),
    requestedAt: pick(row, 'requestedAt', 'requested_at'),
    status: pick(row, 'status', 'status', 'open'),
    version: Number(pick(row, 'version', 'version', 0)),
    resolutionNote: pick(row, 'resolutionNote', 'resolution_note'),
    resolvedBy: pick(row, 'resolvedBy', 'resolved_by'),
    resolvedAt: pick(row, 'resolvedAt', 'resolved_at'),
    verifiedBy: pick(row, 'verifiedBy', 'verified_by'),
    verifiedAt: pick(row, 'verifiedAt', 'verified_at'),
    closedBy: pick(row, 'closedBy', 'closed_by'),
    closedAt: pick(row, 'closedAt', 'closed_at'),
    rejectedBy: pick(row, 'rejectedBy', 'rejected_by'),
    rejectedAt: pick(row, 'rejectedAt', 'rejected_at'),
    rejectionNote: pick(row, 'rejectionNote', 'rejection_note'),
    createdBy: pick(row, 'createdBy', 'created_by'),
    createdAt: pick(row, 'createdAt', 'created_at'),
    updatedAt: pick(row, 'updatedAt', 'updated_at'),
    events: Array.isArray(row.events) ? row.events.map(normalizeEvent).filter(Boolean) : [],
  };
}

export const punchStatusKey = status => statusKeys[status] ?? 'punchStatusUnknown';
export const punchSeverityKey = severity => severityKeys[severity] ?? 'punchSeverityUnknown';
export const punchEventKey = event => eventKeys[event] ?? 'punchEventUnknown';
export const punchCanWrite = (role, offline = false) => !offline && punchWriteRoles.includes(role);
export const punchCanVerify = (role, offline = false) => !offline && punchVerifyRoles.includes(role);
export const punchIsReadOnly = row => TERMINAL.includes(normalizePunchItem(row)?.status);

// State x role x resolver matrix. The resolver never sees a verification-family
// action (mirrors PUNCH_ITEM_RESOLVER_EXCLUDED); the creator is allowed.
export function punchActions(row, { role, userId, offline = false } = {}) {
  const item = normalizePunchItem(row);
  if (!item || offline) return [];
  const actions = [];
  const writer = punchCanWrite(role, false);
  if (writer && item.status === 'open') actions.push('started');
  if (writer && ['open', 'in_progress'].includes(item.status)) actions.push('resolved');
  const resolver = Boolean(userId && item.resolvedBy && item.resolvedBy === userId);
  if (punchCanVerify(role, false) && !resolver) {
    if (item.status === 'resolved') actions.push('verified', 'verification_failed');
    if (item.status === 'verified') actions.push('closed');
    if (['open', 'in_progress'].includes(item.status)) actions.push('rejected');
  }
  if (writer && item.status === 'open') actions.push('edit');
  return actions;
}

function memberLabel(id, ctx) {
  const { t } = context(ctx);
  return referenceMemberLabel(id, ctx) || t('coreUnknown');
}

function outcomeMember(id, ctx) {
  const { t } = context(ctx);
  return id ? (referenceMemberLabel(id, ctx) || t('coreUnknown')) : '—';
}

function areaKind(item) {
  if (item?.placeId) return 'place';
  if (item?.assetId) return 'asset';
  return null;
}

function areaListLabel(item, ctx) {
  const { t } = context(ctx);
  const kind = areaKind(item);
  if (kind === 'place') return referencePlaceLabel(item.placeId, ctx) || t('coreUnknown');
  if (kind === 'asset') return referenceAssetLabel(item.assetId, ctx) || t('coreUnknown');
  return t('coreUnknown');
}

function areaDetailLabel(item, ctx) {
  const { t } = context(ctx);
  const kind = areaKind(item);
  if (kind === 'place') return `${t('punchAreaPlace')} · ${referencePlaceLabel(item.placeId, ctx) || t('coreUnknown')}`;
  if (kind === 'asset') return `${t('punchAreaAsset')} · ${referenceAssetLabel(item.assetId, ctx) || t('coreUnknown')}`;
  return t('coreUnknown');
}

function responsibleName(item, ctx) {
  const { teams, companies } = context(ctx);
  if (item?.responsibleTeamId) {
    const team = teams.find(row => row?.id === item.responsibleTeamId);
    return String(team?.name ?? '').trim() || null;
  }
  if (item?.responsibleCompanyId) {
    const company = companies.find(row => row?.id === item.responsibleCompanyId);
    return String(company?.name ?? '').trim() || null;
  }
  return null;
}

function responsibleListLabel(item, ctx) {
  const { t } = context(ctx);
  return responsibleName(item, ctx) || t('coreUnknown');
}

function responsibleDetailLabel(item, ctx) {
  const { t } = context(ctx);
  if (item?.responsibleTeamId) {
    return `${t('punchResponsibleTeam')} · ${responsibleName(item, ctx) || t('coreUnknown')}`;
  }
  if (item?.responsibleCompanyId) {
    return `${t('punchResponsibleCompany')} · ${responsibleName(item, ctx) || t('coreUnknown')}`;
  }
  return t('coreUnknown');
}

function punchStatusGlyphMarkup(status) {
  const glyph = statusGlyphMarkup(status);
  if (glyph) return glyph;
  const fallback = Object.hasOwn(fallbackStatusGlyphs, status) ? fallbackStatusGlyphs[status] : '';
  return fallback ? `<span class="badge-glyph" aria-hidden="true">${fallback}</span> ` : '';
}

function severityBadgeMarkup(item, ctx) {
  const { t, esc } = context(ctx);
  const severity = item?.severity || 'unknown';
  const glyph = severityGlyphs[severity];
  return `<span class="badge punch-severity punch-severity-${esc(severity)}">${glyph
    ? `<span class="badge-glyph" aria-hidden="true">${glyph}</span> ` : ''}${esc(t(punchSeverityKey(severity)))}</span>`;
}

function statusBadgeMarkup(item, ctx) {
  const { t, esc } = context(ctx);
  const status = item?.status || 'open';
  return `<span class="badge punch-status punch-status-${esc(status)}">${punchStatusGlyphMarkup(status)}${esc(t(punchStatusKey(status)))}</span>`;
}

export function punchFiltersMarkup(filters = {}, ctx = {}) {
  const normalized = context(ctx);
  const { t, esc, places, assets } = normalized;
  const statuses = [`<option value="">${esc(t('punchAllStatuses'))}</option>`]
    .concat(punchStatuses.map(status => `<option value="${esc(status)}"${filters.status === status ? ' selected' : ''}>${esc(t(punchStatusKey(status)))}</option>`)).join('');
  const severities = [`<option value="">${esc(t('punchAllSeverities'))}</option>`]
    .concat(punchSeverities.map(severity => `<option value="${esc(severity)}"${filters.severity === severity ? ' selected' : ''}>${esc(t(punchSeverityKey(severity)))}</option>`)).join('');
  const placeOptions = places.map(place => `<option value="place:${esc(place.id)}"${filters.area === `place:${place.id}` ? ' selected' : ''}>${esc(referencePlaceLabel(place.id, normalized) || t('coreUnknown'))}</option>`).join('');
  const assetOptions = assets.map(asset => `<option value="asset:${esc(asset.id)}"${filters.area === `asset:${asset.id}` ? ' selected' : ''}>${esc(referenceAssetLabel(asset.id, normalized) || t('coreUnknown'))}</option>`).join('');
  const areaOptions = [`<option value="">${esc(t('punchAllAreas'))}</option>`]
    .concat(places.length ? [`<optgroup label="${esc(t('punchAreaPlace'))}">${placeOptions}</optgroup>`] : [])
    .concat(assets.length ? [`<optgroup label="${esc(t('punchAreaAsset'))}">${assetOptions}</optgroup>`] : [])
    .join('');
  return `<div class="quality-toolbar punch-toolbar">
    <label class="field quality-filter"><span>${esc(t('punchFilterStatus'))}</span>
      <select data-punch-filter="status">${statuses}</select></label>
    <label class="field quality-filter"><span>${esc(t('punchFilterSeverity'))}</span>
      <select data-punch-filter="severity">${severities}</select></label>
    <label class="field quality-filter"><span>${esc(t('punchFilterArea'))}</span>
      <select data-punch-filter="area">${areaOptions}</select></label>
  </div>`;
}

export function punchRow(row, ctx = {}) {
  const normalized = context(ctx);
  const { t, esc, language } = normalized;
  const item = normalizePunchItem(row);
  if (!item) return '';
  return `<tr class="punch-row" data-punch-id="${esc(item.id)}">
    <td data-label="${esc(t('punchSeverity'))}">${severityBadgeMarkup(item, normalized)}</td>
    <td data-label="${esc(t('punchTitleField'))}"><button type="button" data-command="punch-open" data-id="${esc(item.id)}" class="mobile-card-action">${esc(item.title || '—')}</button></td>
    <td data-label="${esc(t('punchStatus'))}">${statusBadgeMarkup(item, normalized)}</td>
    <td data-label="${esc(t('punchArea'))}">${esc(areaListLabel(item, normalized))}</td>
    <td data-label="${esc(t('punchResponsible'))}">${esc(responsibleListLabel(item, normalized))}</td>
    <td data-label="${esc(t('punchCreatedAt'))}">${esc(formatPunchInstant(item.createdAt, language))}</td>
  </tr>`;
}

function summaryMarkup(list, ctx) {
  const { t, esc } = context(ctx);
  const openRows = list.filter(item => NON_TERMINAL.includes(item.status));
  const open = openRows.length;
  const blockingOpen = openRows.filter(item => item.severity === 'blocking').length;
  const bySeverity = {
    blocking: openRows.filter(item => item.severity === 'blocking').length,
    major: openRows.filter(item => item.severity === 'major').length,
    minor: openRows.filter(item => item.severity === 'minor').length,
  };
  return `<p class="note punch-summary" role="status">${esc(fill(t('punchSummary'), {
    open, blockingOpen, ...bySeverity,
  }))}</p>`;
}

export function punchListMarkup(rows, ctx = {}) {
  const normalized = context(ctx);
  const { t, esc, filters } = normalized;
  const list = Array.isArray(rows) ? rows.map(normalizePunchItem).filter(Boolean) : [];
  if (!list.length) {
    if (filters.status || filters.severity || filters.area) {
      return `<div class="empty"><strong>${esc(t('punchEmptyFiltered'))}</strong>${esc(t('punchEmptyFilteredHint'))}
        <div class="empty-actions"><button type="button" data-command="punch-clear-filters">${esc(t('punchClearFilters'))}</button></div></div>`;
    }
    return `<div class="empty"><strong>${esc(t('punchEmpty'))}</strong>${esc(t('punchEmptyHint'))}</div>`;
  }
  const notice = list.length >= PUNCH_LIST_LIMIT
    ? `<p class="note punch-limit" role="status">${esc(fill(t('punchLimitNotice'), { count: PUNCH_LIST_LIMIT }))}</p>` : '';
  const summary = list.length < PUNCH_LIST_LIMIT ? summaryMarkup(list, normalized) : '';
  return `${notice}${summary}<div class="table-scroll mobile-card-wrap"><table class="quality-table punch-table mobile-card-table">
    <thead><tr><th scope="col">${esc(t('punchSeverity'))}</th><th scope="col">${esc(t('punchTitleField'))}</th>
      <th scope="col">${esc(t('punchStatus'))}</th><th scope="col">${esc(t('punchArea'))}</th>
      <th scope="col">${esc(t('punchResponsible'))}</th><th scope="col">${esc(t('punchCreatedAt'))}</th></tr></thead>
    <tbody>${list.map(item => punchRow(item, normalized)).join('')}</tbody></table></div>`;
}

function eventsMarkup(item, ctx) {
  const { t, esc, language } = context(ctx);
  if (!item.events.length) return `<p class="note">${esc(t('punchNoEvents'))}</p>`;
  return `<ol class="quality-timeline punch-timeline">${item.events.map(event => `<li class="quality-event" data-event="${esc(event.event)}">
    <div class="quality-event-head"><strong>${esc(t(punchEventKey(event.event)))}</strong>
      <time datetime="${esc(event.at || '')}">${esc(formatPunchInstant(event.at, language))}</time></div>
    <p class="punch-event-actor">${esc(memberLabel(event.actorId, ctx))}</p>
    ${event.note ? `<p class="quality-event-note">${esc(event.note)}</p>` : ''}
    </li>`).join('')}</ol>`;
}

function eventForm(item, event, ctx) {
  const { t, esc } = context(ctx);
  const presentation = actionPresentation[event];
  if (!presentation) return '';
  const id = `punch-${event}-note`;
  const labelKey = presentation.resolution ? 'punchResolutionLabel'
    : presentation.reason ? 'punchReasonLabel' : 'punchNoteOptional';
  const requiredAttr = presentation.required ? ' required minlength="3"' : '';
  const note = `<label class="field full" for="${esc(id)}"><span>${esc(t(labelKey))}${presentation.required ? ' *' : ''}</span>
    <textarea id="${esc(id)}" name="note" rows="2" maxlength="5000"${requiredAttr}></textarea>
    ${presentation.required ? `<small>${esc(t('punchReasonRequired'))}</small>` : ''}</label>`;
  return `<form class="quality-form punch-inline-form" data-punch-form="event" data-punch="${esc(item.id)}"
    data-version="${esc(item.version)}">
    <input type="hidden" name="event" value="${esc(event)}">
    <div class="form-error" role="alert" tabindex="-1" hidden></div>
    <h4>${esc(t(presentation.label))}</h4>${note}<p class="note">${esc(t(presentation.hint))}</p>
    <div class="form-actions"><button type="submit" class="${presentation.danger ? 'danger' : 'primary'}">${esc(t(presentation.label))}</button></div>
  </form>`;
}

function areaOptionsMarkup(list, kind, selectedId, ctx) {
  const { t, esc } = context(ctx);
  const resolve = kind === 'place' ? referencePlaceLabel : referenceAssetLabel;
  const placeholder = `<option value="">${esc(t('punchChooseArea'))}</option>`;
  return placeholder + list.map(row => `<option value="${esc(row.id)}"${selectedId === row.id ? ' selected' : ''}>${esc(resolve(row.id, ctx) || row.name || t('coreUnknown'))}</option>`).join('');
}

function areaControlsMarkup(ctx) {
  const normalized = context(ctx);
  const { t, esc } = normalized;
  const activePlaces = normalized.places.filter(place => !(place.archived_at || place.archivedAt));
  const activeAssets = normalized.assets.filter(asset => !(asset.archived_at || asset.archivedAt));
  const prefill = normalized.prefill || {};
  const requestedKind = prefill.kind ?? normalized.kind ?? normalized.areaKind;
  const prefillRef = prefill.ref ?? normalized.ref ?? normalized.areaRef ?? null;
  const noAreas = !activePlaces.length && !activeAssets.length;
  const kind = ['place', 'asset'].includes(requestedKind) ? requestedKind
    : activePlaces.length ? 'place' : activeAssets.length ? 'asset' : 'place';
  const placeSelect = `<label class="field" for="punch-area-place" data-punch-area-field="place"${kind === 'place' ? '' : ' hidden'}>
    <span>${esc(t('punchAreaPlace'))} *</span>
    <select id="punch-area-place" name="placeId" data-punch-area-select="place"${kind === 'place' ? ' required' : ' disabled'}>${areaOptionsMarkup(activePlaces, 'place', kind === 'place' ? prefillRef : null, normalized)}</select>
  </label>`;
  const assetSelect = `<label class="field" for="punch-area-asset" data-punch-area-field="asset"${kind === 'asset' ? '' : ' hidden'}>
    <span>${esc(t('punchAreaAsset'))} *</span>
    <select id="punch-area-asset" name="assetId" data-punch-area-select="asset"${kind === 'asset' ? ' required' : ' disabled'}>${areaOptionsMarkup(activeAssets, 'asset', kind === 'asset' ? prefillRef : null, normalized)}</select>
  </label>`;
  return `<label class="field" for="punch-area-kind"><span>${esc(t('punchAreaKind'))} *</span>
      <select id="punch-area-kind" name="areaKind" data-punch-area-kind required>
        <option value="place"${kind === 'place' ? ' selected' : ''}>${esc(t('punchAreaPlace'))}</option>
        <option value="asset"${kind === 'asset' ? ' selected' : ''}>${esc(t('punchAreaAsset'))}</option>
      </select></label>
    ${placeSelect}${assetSelect}
    ${noAreas ? `<p class="note" role="note">${esc(t('punchNoAreasHint'))}</p>` : ''}`;
}

function responsibleControlsMarkup(item, ctx, prefix) {
  const normalized = context(ctx);
  const { t, esc } = normalized;
  const { teams, companies, registryVisible } = normalized;
  const registryMode = registryVisible && (teams.length > 0 || companies.length > 0);
  const currentKind = item?.responsibleTeamId ? 'team'
    : item?.responsibleCompanyId ? 'company'
      : (teams.length ? 'team' : companies.length ? 'company' : 'team');
  // The assigned responsible must always remain selectable, even when the
  // paged reference list does not contain it (for example an archived record).
  const teamRows = item?.responsibleTeamId && !teams.some(team => team?.id === item.responsibleTeamId)
    ? [...teams, { id: item.responsibleTeamId, name: '' }] : teams;
  const companyRows = item?.responsibleCompanyId && !companies.some(company => company?.id === item.responsibleCompanyId)
    ? [...companies, { id: item.responsibleCompanyId, name: '' }] : companies;
  const teamOptionsMarkup = (row, renderCtx) => {
    const placeholder = `<option value="">${esc(renderCtx.t('punchChooseResponsible'))}</option>`;
    return placeholder + teamRows.map(team => `<option value="${esc(team.id)}"${row?.responsibleTeamId === team.id ? ' selected' : ''}>${esc(String(team.name ?? '').trim() || renderCtx.t('coreUnknown'))}</option>`).join('');
  };
  const companyOptionsMarkup = (row, renderCtx) => {
    const placeholder = `<option value="">${esc(renderCtx.t('punchChooseResponsible'))}</option>`;
    return placeholder + companyRows.map(company => `<option value="${esc(company.id)}"${row?.responsibleCompanyId === company.id ? ' selected' : ''}>${esc(String(company.name ?? '').trim() || renderCtx.t('coreUnknown'))}</option>`).join('');
  };
  const teamSelect = (active) => `<label class="field" for="${esc(prefix)}-responsible-team" data-punch-resp-field="team"${active ? '' : ' hidden'}>
      <span>${esc(t('punchResponsibleTeam'))} *</span>
      <select id="${esc(prefix)}-responsible-team" name="responsibleTeamId" data-punch-resp-select="team"${active ? ' required' : ' disabled'}>${teamOptionsMarkup(item, normalized)}</select>
    </label>`;
  const companySelect = (active) => `<label class="field" for="${esc(prefix)}-responsible-company" data-punch-resp-field="company"${active ? '' : ' hidden'}>
      <span>${esc(t('punchResponsibleCompany'))} *</span>
      <select id="${esc(prefix)}-responsible-company" name="responsibleCompanyId" data-punch-resp-select="company"${active ? ' required' : ' disabled'}>${companyOptionsMarkup(item, normalized)}</select>
    </label>`;
  if (!registryMode) {
    const existingId = item?.responsibleTeamId || item?.responsibleCompanyId || '';
    return `<label class="field" for="${esc(prefix)}-responsible-kind"><span>${esc(t('punchResponsibleKind'))} *</span>
        <select id="${esc(prefix)}-responsible-kind" name="responsibleKind" data-punch-resp-kind required>
          <option value="team"${currentKind === 'team' ? ' selected' : ''}>${esc(t('punchResponsibleTeam'))}</option>
          <option value="company"${currentKind === 'company' ? ' selected' : ''}>${esc(t('punchResponsibleCompany'))}</option>
        </select></label>
      <label class="field" for="${esc(prefix)}-responsible-id"><span>${esc(t('punchResponsible'))} *</span>
        <input id="${esc(prefix)}-responsible-id" name="responsibleId" data-punch-resp-id required maxlength="36" autocomplete="off" value="${esc(existingId)}">
        <small>${esc(t('punchResponsibleIdHint'))}</small></label>`;
  }
  return `<label class="field" for="${esc(prefix)}-responsible-kind"><span>${esc(t('punchResponsibleKind'))} *</span>
      <select id="${esc(prefix)}-responsible-kind" name="responsibleKind" data-punch-resp-kind required>
        <option value="team"${currentKind === 'team' ? ' selected' : ''}>${esc(t('punchResponsibleTeam'))}</option>
        <option value="company"${currentKind === 'company' ? ' selected' : ''}>${esc(t('punchResponsibleCompany'))}</option>
      </select></label>
    ${teamSelect(currentKind === 'team')}${companySelect(currentKind === 'company')}`;
}

// The server validates a responsible reference against active registry rows.
// On edit, omit the responsible fields when they did not change so an existing
// assignment to a later-archived team or company is preserved without revalidation.
export function punchEditPayload(current, input = {}) {
  const currentTeam = current?.responsibleTeamId ?? current?.responsible_team_id ?? null;
  const currentCompany = current?.responsibleCompanyId ?? current?.responsible_company_id ?? null;
  const nextTeam = input?.responsibleTeamId ?? null;
  const nextCompany = input?.responsibleCompanyId ?? null;
  const payload = {
    version: Number(input?.version ?? current?.version ?? 0),
    title: String(input?.title ?? '').trim(),
    description: String(input?.description ?? '').trim(),
    severity: String(input?.severity ?? '').trim(),
  };
  if (nextTeam !== currentTeam || nextCompany !== currentCompany) {
    payload.responsibleTeamId = nextTeam;
    payload.responsibleCompanyId = nextCompany;
  }
  return payload;
}

export function punchEditFormMarkup(row, ctx = {}) {
  const normalized = context(ctx);
  const { t, esc } = normalized;
  const item = normalizePunchItem(row);
  if (!item) return '';
  const canDowngrade = punchCanVerify(normalized.role, normalized.offline);
  const severityOptions = punchSeverities.map(severity => {
    const disabled = item.severity === 'blocking' && severity !== 'blocking' && !canDowngrade;
    return `<option value="${esc(severity)}"${item.severity === severity ? ' selected' : ''}${disabled ? ' disabled' : ''}>${esc(t(punchSeverityKey(severity)))}</option>`;
  }).join('');
  const downgradeHint = item.severity === 'blocking' && !canDowngrade
    ? `<p class="note" role="note">${esc(t('punchDowngradeVerify'))}</p>` : '';
  return `<form class="quality-form punch-edit-form" id="punch-edit-form" data-punch-form="edit"
    data-punch="${esc(item.id)}" data-version="${esc(item.version)}"
    data-punch-team="${esc(item.responsibleTeamId || '')}" data-punch-company="${esc(item.responsibleCompanyId || '')}"${item.severity === 'blocking' ? ' data-punch-blocking="1"' : ''}>
    <div class="form-error" role="alert" tabindex="-1" hidden></div>
    <input type="hidden" name="version" value="${esc(item.version)}">
    <h4>${esc(t('punchActionEdit'))}</h4>
    <div class="form-grid">
      <label class="field" for="punch-edit-title"><span>${esc(t('punchTitleField'))} *</span>
        <input id="punch-edit-title" name="title" required maxlength="300" autocomplete="off" value="${esc(item.title || '')}"></label>
      <label class="field" for="punch-edit-severity"><span>${esc(t('punchSeverity'))} *</span>
        <select id="punch-edit-severity" name="severity" required>${severityOptions}</select></label>
      <label class="field full" for="punch-edit-description"><span>${esc(t('punchDescription'))} *</span>
        <textarea id="punch-edit-description" name="description" rows="4" required maxlength="20000">${esc(item.description || '')}</textarea></label>
      <div class="field full"><span>${esc(t('punchArea'))}</span><p class="note">${esc(areaDetailLabel(item, normalized))}</p></div>
      ${responsibleControlsMarkup(item, normalized, 'punch-edit')}
    </div>${downgradeHint}<p class="note">${esc(t('punchEditHint'))}</p>
    <div class="form-actions"><button type="button" data-command="close-modal">${esc(t('cancel'))}</button>
      <button type="submit" class="primary">${esc(t('save'))}</button></div>
  </form>`;
}

export function punchDetailMarkup(row, ctx = {}) {
  const normalized = context(ctx);
  const { t, esc, language, role, userId, offline } = normalized;
  const item = normalizePunchItem(row);
  if (!item) return '';
  const parts = [`<section class="punch-detail" data-punch-id="${esc(item.id)}">`];
  parts.push(`<dl class="detail-grid quality-meta">
    <div class="full"><dt>${esc(t('punchTitleField'))}</dt><dd>${esc(item.title || '—')}</dd></div>
    <div><dt>${esc(t('punchSeverity'))}</dt><dd>${severityBadgeMarkup(item, normalized)}</dd></div>
    <div><dt>${esc(t('punchStatus'))}</dt><dd>${statusBadgeMarkup(item, normalized)}</dd></div>
    <div><dt>${esc(t('punchVersion'))}</dt><dd>${esc(item.version)}</dd></div>
    <div><dt>${esc(t('punchArea'))}</dt><dd>${esc(areaDetailLabel(item, normalized))}</dd></div>
    <div><dt>${esc(t('punchResponsible'))}</dt><dd>${esc(responsibleDetailLabel(item, normalized))}</dd></div>
    <div class="full"><dt>${esc(t('punchDescription'))}</dt><dd class="quality-description">${esc(item.description || '—')}</dd></div>
    <div><dt>${esc(t('punchRequestedAt'))}</dt><dd>${esc(formatPunchInstant(item.requestedAt, language))}</dd></div>
    <div><dt>${esc(t('punchCreatedBy'))}</dt><dd>${esc(memberLabel(item.createdBy, normalized))}</dd></div>
    <div><dt>${esc(t('punchCreatedAt'))}</dt><dd>${esc(formatPunchInstant(item.createdAt, language))}</dd></div>
    <div><dt>${esc(t('punchUpdatedAt'))}</dt><dd>${esc(formatPunchInstant(item.updatedAt, language))}</dd></div>
    <div class="full"><dt>${esc(t('punchResolutionNote'))}</dt><dd class="quality-description">${esc(item.resolutionNote || '—')}</dd></div>
    <div><dt>${esc(t('punchResolvedBy'))}</dt><dd>${esc(outcomeMember(item.resolvedBy, normalized))}</dd></div>
    <div><dt>${esc(t('punchResolvedAt'))}</dt><dd>${esc(formatPunchInstant(item.resolvedAt, language))}</dd></div>
    <div><dt>${esc(t('punchVerifiedBy'))}</dt><dd>${esc(outcomeMember(item.verifiedBy, normalized))}</dd></div>
    <div><dt>${esc(t('punchVerifiedAt'))}</dt><dd>${esc(formatPunchInstant(item.verifiedAt, language))}</dd></div>
    <div><dt>${esc(t('punchClosedBy'))}</dt><dd>${esc(outcomeMember(item.closedBy, normalized))}</dd></div>
    <div><dt>${esc(t('punchClosedAt'))}</dt><dd>${esc(formatPunchInstant(item.closedAt, language))}</dd></div>
    <div><dt>${esc(t('punchRejectedBy'))}</dt><dd>${esc(outcomeMember(item.rejectedBy, normalized))}</dd></div>
    <div><dt>${esc(t('punchRejectedAt'))}</dt><dd>${esc(formatPunchInstant(item.rejectedAt, language))}</dd></div>
    <div class="full"><dt>${esc(t('punchRejectionNote'))}</dt><dd class="quality-description">${esc(item.rejectionNote || '—')}</dd></div>
  </dl>`);
  if (item.severity === 'blocking' && NON_TERMINAL.includes(item.status)) {
    parts.push(`<p class="note punch-blocking-notice" role="note">${esc(t('punchBlockingNotice'))}</p>`);
  }
  parts.push(`<h3>${esc(t('punchTimeline'))}</h3>${eventsMarkup(item, normalized)}`);
  const actions = punchActions(item, { role, userId, offline });
  for (const action of actions) {
    if (action === 'edit') parts.push(punchEditFormMarkup(item, normalized));
    else parts.push(eventForm(item, action, normalized));
  }
  if (!actions.length) parts.push(`<p class="note" role="note">${esc(t('punchReadOnly'))}</p>`);
  parts.push('</section>');
  return parts.join('');
}

export function punchCreateFormMarkup(ctx = {}) {
  const normalized = context(ctx);
  const { t, esc } = normalized;
  const activePlaces = normalized.places.filter(place => !(place.archived_at || place.archivedAt));
  const activeAssets = normalized.assets.filter(asset => !(asset.archived_at || asset.archivedAt));
  const noAreas = !activePlaces.length && !activeAssets.length;
  const severityOptions = [`<option value="">${esc(t('punchChooseSeverity'))}</option>`]
    .concat(punchSeverities.map(severity => `<option value="${esc(severity)}">${esc(t(punchSeverityKey(severity)))}</option>`)).join('');
  return `<form id="punch-create-form" data-punch-form="create"${noAreas ? ' data-punch-no-areas="1"' : ''}>
    <div class="form-error" role="alert" tabindex="-1" hidden></div>
    <div class="form-grid">
      <label class="field" for="punch-create-title"><span>${esc(t('punchTitleField'))} *</span>
        <input id="punch-create-title" name="title" required maxlength="300" autocomplete="off"></label>
      <label class="field" for="punch-create-severity"><span>${esc(t('punchSeverity'))} *</span>
        <select id="punch-create-severity" name="severity" required>${severityOptions}</select></label>
      <label class="field full" for="punch-create-description"><span>${esc(t('punchDescription'))} *</span>
        <textarea id="punch-create-description" name="description" rows="4" required maxlength="20000"></textarea></label>
      ${areaControlsMarkup(normalized)}
      ${responsibleControlsMarkup(null, normalized, 'punch-create')}
    </div><p class="note">${esc(t('punchCreateHint'))}</p>
    <div class="form-actions"><button type="button" data-command="close-modal">${esc(t('cancel'))}</button>
      <button type="submit" class="primary"${noAreas ? ' disabled' : ''}>${esc(t('save'))}</button></div>
  </form>`;
}

// Punch refusals must not collapse into the shell's generic 403 message. The
// caller identifies verification-family actions; creation/write FORBIDDEN stays
// a normal permission message. Local validation errors carry their UI key.
export function punchErrorMessage(error, translate = key => key, { verifyFamily = false } = {}) {
  const code = error?.code;
  const keys = {
    PUNCH_ITEM_CONFLICT: 'punchErrorConflict',
    PUNCH_ITEM_TRANSITION: 'punchErrorTransition',
    PUNCH_ITEM_LOCKED: 'punchErrorLocked',
    PUNCH_ITEM_AREA_IMMUTABLE: 'punchErrorAreaImmutable',
    PUNCH_ITEM_RESOLVER_EXCLUDED: 'punchErrorResolverExcluded',
    PUNCH_ITEM_BLOCKING: 'punchErrorBlocking',
    PUNCH_ITEM_NOT_FOUND: 'punchErrorNotFound',
    PUNCH_ITEM_PLACE_NOT_FOUND: 'punchErrorAreaRef',
    PUNCH_ITEM_ASSET_NOT_FOUND: 'punchErrorAreaRef',
    PUNCH_ITEM_TEAM_NOT_FOUND: 'punchErrorResponsibleRef',
    PUNCH_ITEM_COMPANY_NOT_FOUND: 'punchErrorResponsibleRef',
  };
  if (keys[code]) return translate(keys[code]);
  if (error?.status === 403) return translate(verifyFamily ? 'punchErrorVerifyForbidden' : 'forbidden');
  if (code === 'VALIDATION_ERROR' || error?.status === 400) return translate('invalidData');
  if (!error?.status && /^[a-z][A-Za-z0-9]+$/.test(error?.message || '')) return translate(error.message);
  return translate('apiError');
}
