// Pure rules and markup for the inspection and test plan (ITP) register.
// The shell supplies translation, escaping and references. This module never
// touches the DOM, network or storage and never predicts a server capability.

import {
  formatQualityInstant, referenceDocumentRevisionLabel, referenceMemberLabel, referencePlaceLabel,
} from './quality-ui.mjs';
import { statusGlyphMarkup } from './status-glyphs.mjs';
import { wirCanWrite, wirStatusKey } from './quality-wir-ui.mjs';

export const formatItpInstant = formatQualityInstant;
export const QUALITY_ITP_LIST_LIMIT = 500;
export const itpWriteRoles = Object.freeze(['owner', 'editor', 'site_manager']);
// The S1 verify grant is not exposed in the session. Every real membership can
// therefore offer the control, while the server remains the authority and the
// shell translates FORBIDDEN. The simulated demo role is explicitly excluded.
export const itpVerifyRoles = Object.freeze(['owner', 'editor', 'site_manager', 'supervisor', 'hse',
  'quality', 'pm', 'contractor_admin', 'worker', 'viewer', 'verifier']);
export const itpStatuses = Object.freeze(['planned', 'ready', 'verified', 'released', 'rejected']);
export const itpTypes = Object.freeze(['hold', 'witness']);
const TERMINAL = Object.freeze(['released', 'rejected']);

export const itpMessageKeys = Object.freeze([
  'itp', 'itpSub', 'itpNew', 'itpRefresh', 'itpEmpty', 'itpEmptyHint', 'itpEmptyFiltered',
  'itpEmptyFilteredHint', 'itpClearFilters', 'itpLimitNotice', 'itpReadOnly', 'itpCreatorNote',
  'itpReleasedByWaiver', 'itpConflictReloaded', 'itpCreateHint', 'itpCreated', 'itpSaved',
  'itpFilterStatus', 'itpFilterType', 'itpAllStatuses', 'itpAllTypes', 'itpCode', 'itpTitleField',
  'itpType', 'itpAcceptanceCriteria', 'itpLinkedActivity', 'itpNoLinkedActivity', 'itpStatus',
  'itpPlace', 'itpDocumentRevision', 'itpVersion', 'itpCreatedBy', 'itpCreatedAt', 'itpUpdatedAt',
  'itpVerifiedBy', 'itpVerifiedAt', 'itpReleasedBy', 'itpReleasedAt', 'itpRejectedBy', 'itpRejectedAt',
  'itpTypeHold', 'itpTypeWitness', 'itpTypeUnknown',
  'itpStatusPlanned', 'itpStatusReady', 'itpStatusVerified', 'itpStatusReleased', 'itpStatusRejected',
  'itpStatusUnknown',
  'itpEventCreated', 'itpEventReady', 'itpEventNotified', 'itpEventVerified', 'itpEventReleased',
  'itpEventRejected', 'itpEventWaived', 'itpEventUnknown', 'itpTimeline', 'itpNoEvents',
  'itpActionReady', 'itpActionNotify', 'itpActionVerify', 'itpActionRelease', 'itpActionReject',
  'itpActionWaive', 'itpReadyHint', 'itpNotifyHint', 'itpVerifyHint', 'itpVerifyHintWitness', 'itpReleaseHint',
  'itpRejectHint', 'itpWaiveHint', 'itpReasonLabel', 'itpReasonRequired', 'itpNoteOptional',
  'itpProgressItem', 'itpProgressItemChoose', 'itpProgressItemNone', 'itpProgressItemRequired',
  'itpProgressItemHint', 'itpLinkedWirs', 'itpNoLinkedWirs', 'itpHoldWirRequired', 'itpWirOpen',
  'itpWirCreate', 'itpErrorLinkHasWirs',
  'itpErrorHoldWirRequired', 'itpErrorConflict', 'itpErrorTransition', 'itpErrorCreatorExcluded',
  'itpErrorVerifyForbidden', 'itpErrorLocked', 'itpErrorLinkImmutable', 'itpErrorNotFound',
  'itpErrorProgressItem', 'itpErrorReference',
  'loading', 'cancel', 'save', 'optional', 'coreOnlineOnly', 'coreOnlineHint', 'coreUnknown',
  'invalidData', 'forbidden', 'versionConflict', 'apiError',
]);

const statusKeys = Object.freeze({
  planned: 'itpStatusPlanned', ready: 'itpStatusReady', verified: 'itpStatusVerified',
  released: 'itpStatusReleased', rejected: 'itpStatusRejected',
});
const typeKeys = Object.freeze({ hold: 'itpTypeHold', witness: 'itpTypeWitness' });
const eventKeys = Object.freeze({
  created: 'itpEventCreated', ready: 'itpEventReady', notified: 'itpEventNotified',
  verified: 'itpEventVerified', released: 'itpEventReleased', rejected: 'itpEventRejected',
  waived: 'itpEventWaived',
});
const actionPresentation = Object.freeze({
  ready: { label: 'itpActionReady', hint: 'itpReadyHint' },
  notified: { label: 'itpActionNotify', hint: 'itpNotifyHint' },
  verified: { label: 'itpActionVerify', hint: 'itpVerifyHint' },
  rejected: { label: 'itpActionReject', hint: 'itpRejectHint', reason: true, danger: true },
  released: { label: 'itpActionRelease', hint: 'itpReleaseHint' },
  waived: { label: 'itpActionWaive', hint: 'itpWaiveHint', reason: true, danger: true },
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
    documents: Array.isArray(ctx.documents) ? ctx.documents : [],
    progressItems: Array.isArray(ctx.progressItems) ? ctx.progressItems : [],
    progressSelectable: Boolean(ctx.progressSelectable), filters: ctx.filters || {},
    wirCreate: ctx.wirCreate !== false,
  };
}

function normalizeEvent(row) {
  if (!row) return null;
  return {
    id: pick(row, 'id', 'id'), pointId: pick(row, 'pointId', 'point_id'),
    event: pick(row, 'event', 'event'), actorId: pick(row, 'actorId', 'actor_id'),
    at: pick(row, 'at', 'at'), note: pick(row, 'note', 'note'),
    version: Number(pick(row, 'version', 'version', 0)),
  };
}

function normalizeLinkedWir(row) {
  if (!row) return null;
  const number = Number(pick(row, 'number', 'number', 0));
  const displayNumber = pick(row, 'displayNumber', 'display_number')
    || (number ? `WIR-${String(number).padStart(4, '0')}` : '');
  return {
    id: pick(row, 'id', 'id'),
    number,
    displayNumber,
    title: pick(row, 'title', 'title'),
    status: pick(row, 'status', 'status'),
    requestedAt: pick(row, 'requestedAt', 'requested_at'),
    inspectedAt: pick(row, 'inspectedAt', 'inspected_at'),
  };
}

export function normalizeQualityItp(row) {
  if (!row) return null;
  return {
    id: pick(row, 'id', 'id'), siteId: pick(row, 'siteId', 'site_id'),
    code: pick(row, 'code', 'code'), type: pick(row, 'type', 'type'),
    title: pick(row, 'title', 'title'),
    acceptanceCriteria: pick(row, 'acceptanceCriteria', 'acceptance_criteria'),
    placeId: pick(row, 'placeId', 'place_id'),
    siteProgressItemId: pick(row, 'siteProgressItemId', 'site_progress_item_id'),
    documentRevisionId: pick(row, 'documentRevisionId', 'document_revision_id'),
    status: pick(row, 'status', 'status', 'planned'),
    version: Number(pick(row, 'version', 'version', 0)),
    createdBy: pick(row, 'createdBy', 'created_by'), createdAt: pick(row, 'createdAt', 'created_at'),
    updatedAt: pick(row, 'updatedAt', 'updated_at'),
    verifiedBy: pick(row, 'verifiedBy', 'verified_by'), verifiedAt: pick(row, 'verifiedAt', 'verified_at'),
    releasedBy: pick(row, 'releasedBy', 'released_by'), releasedAt: pick(row, 'releasedAt', 'released_at'),
    rejectedBy: pick(row, 'rejectedBy', 'rejected_by'), rejectedAt: pick(row, 'rejectedAt', 'rejected_at'),
    events: Array.isArray(row.events) ? row.events.map(normalizeEvent).filter(Boolean) : [],
    wirs: Array.isArray(row.wirs) ? row.wirs.map(normalizeLinkedWir).filter(Boolean) : [],
  };
}

export const itpStatusKey = status => statusKeys[status] ?? 'itpStatusUnknown';
export const itpTypeKey = type => typeKeys[type] ?? 'itpTypeUnknown';
export const itpEventKey = event => eventKeys[event] ?? 'itpEventUnknown';
export const itpCanWrite = (role, offline = false) => !offline && itpWriteRoles.includes(role);
export const itpCanVerify = (role, offline = false) => !offline && itpVerifyRoles.includes(role);
export const itpIsReadOnly = row => TERMINAL.includes(normalizeQualityItp(row)?.status);

// Only these events are rendered. Verification-family acts never reach the
// creator: this mirrors ITP_POINT_CREATOR_EXCLUDED instead of relying on a 403.
export function itpActions(row, { role, userId, offline = false } = {}) {
  const point = normalizeQualityItp(row);
  if (!point || offline) return [];
  const actions = [];
  const writer = itpCanWrite(role, false);
  if (writer && point.status === 'planned') actions.push('ready');
  if (writer && point.type === 'witness' && point.status === 'ready') actions.push('notified');
  const creator = Boolean(userId && point.createdBy === userId);
  if (!itpCanVerify(role, false) || creator) return actions;
  if (point.status === 'ready') {
    actions.push('verified', 'rejected');
    if (point.type === 'witness') actions.push('waived');
  }
  if (point.status === 'verified') actions.push('released');
  return actions;
}

function typeBadgeMarkup(row, ctx) {
  const { t, esc } = context(ctx);
  const type = normalizeQualityItp(row)?.type;
  return `<span class="badge itp-type itp-type-${esc(type || 'unknown')}">${esc(t(itpTypeKey(type)))}</span>`;
}

function statusBadgeMarkup(row, ctx) {
  const { t, esc } = context(ctx);
  const status = normalizeQualityItp(row)?.status ?? 'planned';
  return `<span class="badge itp-status itp-status-${esc(status)}">${statusGlyphMarkup(status)}${esc(t(itpStatusKey(status)))}</span>`;
}

// A linked activity is named by its description and, when the record carries
// one, by its code: the identifier is never printed in full. A link whose
// record is not loaded keeps the type label plus a short reference, and the
// full value stays in a data-* attribute of the cell for the technical read.
function shortReference(id) {
  const value = String(id ?? '');
  if (!value) return '';
  return value.length > 16 ? `${value.slice(0, 8)}…${value.slice(-4)}` : value;
}

const firstText = (...values) => values.map(value => String(value ?? '').trim()).find(Boolean) || '';

function activityLabel(id, ctx) {
  const { progressItems, t } = context(ctx);
  if (!id) return null;
  const item = progressItems.find(row => row?.id === id);
  // The canonical title comes from description, with title accepted as the
  // same field when an import or a test row carries it. The short identifier
  // remains only the diagnostic fallback when the linked item is really absent.
  const title = firstText(pick(item, 'description', 'description'), pick(item, 'title', 'title'));
  const code = firstText(pick(item, 'code', 'code'), pick(item, 'wbsCode', 'wbs_code'));
  const readable = [title, code].filter(Boolean).join(' · ');
  return readable || [t('itpProgressItem'), shortReference(id)].filter(Boolean).join(' · ');
}

export function itpFiltersMarkup(filters = {}, ctx = {}) {
  const { t, esc } = context(ctx);
  const statuses = [`<option value="">${esc(t('itpAllStatuses'))}</option>`]
    .concat(itpStatuses.map(status => `<option value="${esc(status)}"${filters.status === status ? ' selected' : ''}>${esc(t(itpStatusKey(status)))}</option>`)).join('');
  const types = [`<option value="">${esc(t('itpAllTypes'))}</option>`]
    .concat(itpTypes.map(type => `<option value="${esc(type)}"${filters.type === type ? ' selected' : ''}>${esc(t(itpTypeKey(type)))}</option>`)).join('');
  return `<div class="quality-toolbar itp-toolbar">
    <label class="field quality-filter"><span>${esc(t('itpFilterStatus'))}</span>
      <select data-itp-filter="status">${statuses}</select></label>
    <label class="field quality-filter"><span>${esc(t('itpFilterType'))}</span>
      <select data-itp-filter="type">${types}</select></label>
  </div>`;
}

export function itpRow(row, ctx = {}) {
  const { t, esc, language } = context(ctx);
  const point = normalizeQualityItp(row);
  if (!point) return '';
  const linked = activityLabel(point.siteProgressItemId, ctx);
  const linkedMarkup = point.siteProgressItemId
    ? `<span data-progress-item-id="${esc(point.siteProgressItemId)}">${esc(linked || t('coreUnknown'))}</span>` : '—';
  return `<tr class="itp-row" data-itp-id="${esc(point.id)}">
    <td data-label="${esc(t('itpCode'))}"><button type="button" data-command="itp-open" data-id="${esc(point.id)}">${esc(point.code || '—')}</button></td>
    <td data-label="${esc(t('itpType'))}">${typeBadgeMarkup(point, ctx)}</td>
    <td data-label="${esc(t('itpTitleField'))}">${esc(point.title || '—')}</td>
    <td data-label="${esc(t('itpStatus'))}">${statusBadgeMarkup(point, ctx)}</td>
    <td data-label="${esc(t('itpLinkedActivity'))}">${linkedMarkup}</td>
    <td data-label="${esc(t('itpCreatedAt'))}">${esc(formatItpInstant(point.createdAt, language))}</td>
  </tr>`;
}

export function itpListMarkup(rows, ctx = {}) {
  const { t, esc, filters } = context(ctx);
  const list = Array.isArray(rows) ? rows.map(normalizeQualityItp).filter(Boolean) : [];
  if (!list.length) {
    if (filters.status || filters.type) {
      return `<div class="empty"><strong>${esc(t('itpEmptyFiltered'))}</strong>${esc(t('itpEmptyFilteredHint'))}
        <div class="empty-actions"><button type="button" data-command="itp-clear-filters">${esc(t('itpClearFilters'))}</button></div></div>`;
    }
    return `<div class="empty"><strong>${esc(t('itpEmpty'))}</strong>${esc(t('itpEmptyHint'))}</div>`;
  }
  const notice = list.length >= QUALITY_ITP_LIST_LIMIT
    ? `<p class="note quality-limit" role="status">${esc(fill(t('itpLimitNotice'), { count: QUALITY_ITP_LIST_LIMIT }))}</p>` : '';
  return `${notice}<div class="table-scroll mobile-card-wrap"><table class="quality-table itp-table mobile-card-table">
    <thead><tr><th scope="col">${esc(t('itpCode'))}</th><th scope="col">${esc(t('itpType'))}</th>
      <th scope="col">${esc(t('itpTitleField'))}</th><th scope="col">${esc(t('itpStatus'))}</th>
      <th scope="col">${esc(t('itpLinkedActivity'))}</th><th scope="col">${esc(t('itpCreatedAt'))}</th></tr></thead>
    <tbody>${list.map(point => itpRow(point, ctx)).join('')}</tbody></table></div>`;
}

function memberLabel(id, ctx) {
  const { t } = context(ctx);
  return referenceMemberLabel(id, ctx) || t('coreUnknown');
}

function referenceLabel(id, resolve, ctx) {
  const { t } = context(ctx);
  if (!id) return t('coreUnknown');
  return resolve(id, ctx) || t('coreUnknown');
}

function eventsMarkup(point, ctx) {
  const { t, esc, language } = context(ctx);
  if (!point.events.length) return `<p class="note">${esc(t('itpNoEvents'))}</p>`;
  return `<ol class="quality-timeline">${point.events.map(event => `<li class="quality-event" data-event="${esc(event.event)}">
    <div class="quality-event-head"><strong>${esc(t(itpEventKey(event.event)))}</strong>
      <time datetime="${esc(event.at || '')}">${esc(formatItpInstant(event.at, language))}</time></div>
    <p class="itp-event-actor">${esc(memberLabel(event.actorId, ctx))}</p>
    ${event.note ? `<p class="quality-event-note">${esc(event.note)}</p>` : ''}
    </li>`).join('')}</ol>`;
}

function linkedWirsMarkup(point, ctx) {
  const { t, esc, language, role, offline, wirCreate } = context(ctx);
  const canCreateWir = wirCreate && wirCanWrite(role, offline);
  const list = point.wirs.length
    ? `<ul class="itp-wir-list">${point.wirs.map(wir => {
      const status = wir.status || 'unknown';
      return `<li data-wir-id="${esc(wir.id)}">
        <span class="quality-meta"><strong>${esc(wir.displayNumber || '—')}</strong> · ${esc(wir.title || '—')}</span>
        <span class="badge wir-status wir-status-${esc(status)}">${statusGlyphMarkup(status)}${esc(t(wirStatusKey(status)))}</span>
        <time datetime="${esc(wir.inspectedAt || '')}">${esc(formatItpInstant(wir.inspectedAt, language))}</time>
        <button type="button" data-command="itp-wir-open" data-id="${esc(wir.id)}">${esc(t('itpWirOpen'))}</button>
      </li>`;
    }).join('')}</ul>`
    : `<p class="note">${esc(t('itpNoLinkedWirs'))}</p>`;
  const latest = point.wirs[0];
  const holdNeedsWir = point.type === 'hold' && point.status === 'verified'
    && (!latest || !['passed', 'closed'].includes(latest.status));
  const createAction = canCreateWir
    ? `<div class="itp-wir-actions"><button type="button" class="primary" data-command="itp-wir-new" data-id="${esc(point.id)}">${esc(t('itpWirCreate'))}</button></div>`
    : '';
  return `<section class="itp-wirs">
    <h3>${esc(t('itpLinkedWirs'))}</h3>
    ${list}
    ${holdNeedsWir ? `<p class="note" role="note">${esc(t('itpHoldWirRequired'))}</p>` : ''}
    ${createAction}
  </section>`;
}

function eventForm(point, event, ctx) {
  const { t, esc } = context(ctx);
  const presentation = actionPresentation[event];
  if (!presentation) return '';
  const hintKey = event === 'verified' && point.type === 'witness'
    ? 'itpVerifyHintWitness' : presentation.hint;
  const id = `itp-${event}-note`;
  const note = `<label class="field full" for="${esc(id)}"><span>${esc(t(presentation.reason ? 'itpReasonLabel' : 'itpNoteOptional'))}${presentation.reason ? ' *' : ''}</span>
    <textarea id="${esc(id)}" name="note" rows="2" maxlength="5000"${presentation.reason ? ' required minlength="3"' : ''}></textarea>
    ${presentation.reason ? `<small>${esc(t('itpReasonRequired'))}</small>` : ''}</label>`;
  return `<form class="quality-form itp-inline-form" data-itp-form="event" data-itp="${esc(point.id)}"
    data-version="${esc(point.version)}">
    <input type="hidden" name="event" value="${esc(event)}">
    <div class="form-error" role="alert" tabindex="-1" hidden></div>
    <h4>${esc(t(presentation.label))}</h4>${note}<p class="note">${esc(t(hintKey))}</p>
    <div class="form-actions"><button type="submit" class="${presentation.danger ? 'danger' : 'primary'}">${esc(t(presentation.label))}</button></div>
  </form>`;
}

export function itpDetailMarkup(row, ctx = {}) {
  const normalizedContext = context(ctx);
  const { t, esc, language, role, userId, offline } = normalizedContext;
  const point = normalizeQualityItp(row);
  if (!point) return '';
  const parts = [`<section class="itp-detail" data-itp-id="${esc(point.id)}">`];
  const linked = point.siteProgressItemId
    ? activityLabel(point.siteProgressItemId, normalizedContext) : t('itpNoLinkedActivity');
  const waived = point.type === 'witness' && !point.verifiedBy
    && point.events.some(event => event.event === 'waived');
  parts.push(`<dl class="detail-grid quality-meta">
    <div><dt>${esc(t('itpCode'))}</dt><dd>${esc(point.code || '—')}</dd></div>
    <div><dt>${esc(t('itpType'))}</dt><dd>${typeBadgeMarkup(point, ctx)}</dd></div>
    <div><dt>${esc(t('itpStatus'))}</dt><dd>${statusBadgeMarkup(point, ctx)}</dd></div>
    <div><dt>${esc(t('itpVersion'))}</dt><dd>${esc(point.version)}</dd></div>
    <div class="full"><dt>${esc(t('itpTitleField'))}</dt><dd>${esc(point.title || '—')}</dd></div>
    <div class="full"><dt>${esc(t('itpAcceptanceCriteria'))}</dt><dd class="quality-description">${esc(point.acceptanceCriteria || '—')}</dd></div>
    <div class="full"><dt>${esc(t('itpLinkedActivity'))}</dt><dd data-progress-item-id="${esc(point.siteProgressItemId || '')}">${esc(linked || t('coreUnknown'))}</dd></div>
    <div><dt>${esc(t('itpPlace'))}</dt><dd>${esc(referenceLabel(point.placeId, referencePlaceLabel, ctx))}</dd></div>
    <div><dt>${esc(t('itpDocumentRevision'))}</dt><dd>${esc(referenceLabel(point.documentRevisionId, referenceDocumentRevisionLabel, ctx))}</dd></div>
    <div><dt>${esc(t('itpCreatedBy'))}</dt><dd>${esc(memberLabel(point.createdBy, ctx))}</dd></div>
    <div><dt>${esc(t('itpCreatedAt'))}</dt><dd>${esc(formatItpInstant(point.createdAt, language))}</dd></div>
    <div><dt>${esc(t('itpUpdatedAt'))}</dt><dd>${esc(formatItpInstant(point.updatedAt, language))}</dd></div>
    <div><dt>${esc(t('itpVerifiedBy'))}</dt><dd>${esc(waived ? t('itpReleasedByWaiver') : memberLabel(point.verifiedBy, ctx))}</dd></div>
    <div><dt>${esc(t('itpVerifiedAt'))}</dt><dd>${esc(formatItpInstant(point.verifiedAt, language))}</dd></div>
    <div><dt>${esc(t('itpReleasedBy'))}</dt><dd>${esc(memberLabel(point.releasedBy, ctx))}</dd></div>
    <div><dt>${esc(t('itpReleasedAt'))}</dt><dd>${esc(formatItpInstant(point.releasedAt, language))}</dd></div>
    <div><dt>${esc(t('itpRejectedBy'))}</dt><dd>${esc(memberLabel(point.rejectedBy, ctx))}</dd></div>
    <div><dt>${esc(t('itpRejectedAt'))}</dt><dd>${esc(formatItpInstant(point.rejectedAt, language))}</dd></div>
  </dl>`);
  parts.push(linkedWirsMarkup(point, normalizedContext));
  parts.push(`<h3>${esc(t('itpTimeline'))}</h3>${eventsMarkup(point, ctx)}`);
  const actions = itpActions(point, { role, userId, offline });
  if (point.createdBy && point.createdBy === userId && itpCanVerify(role, offline)
    && ['ready', 'verified'].includes(point.status)) {
    parts.push(`<p class="note" role="note">${esc(t('itpCreatorNote'))}</p>`);
  }
  for (const action of actions) parts.push(eventForm(point, action, ctx));
  if (!actions.length) parts.push(`<p class="note" role="note">${esc(t('itpReadOnly'))}</p>`);
  parts.push('</section>');
  return parts.join('');
}

function progressControl(ctx) {
  const { t, esc, progressItems, progressSelectable } = context(ctx);
  const requiredMarker = '<span data-itp-hold-only> *</span>';
  // The type select defaults to hold, so the initial hint describes the hold requirement.
  const hint = `<small data-itp-progress-hint>${esc(t('itpProgressItemRequired'))}</small>`;
  if (!progressSelectable) {
    return `<label class="field full" for="itp-progress-item"><span>${esc(t('itpProgressItem'))}${requiredMarker}</span>
      <input id="itp-progress-item" name="siteProgressItemId" required maxlength="36" autocomplete="off">
      <small data-itp-progress-hint>${esc(t('itpProgressItemRequired'))}</small></label>`;
  }
  return `<label class="field full" for="itp-progress-item"><span>${esc(t('itpProgressItem'))}${requiredMarker}</span>
    <select id="itp-progress-item" name="siteProgressItemId" required>
      <option value="" data-itp-progress-placeholder>${esc(t('itpProgressItemChoose'))}</option>
      ${progressItems.map(item => `<option value="${esc(item.id)}">${esc(activityLabel(item.id, ctx))}</option>`).join('')}
    </select>${hint}</label>`;
}

export function itpCreateFormMarkup(ctx = {}) {
  const { t, esc } = context(ctx);
  return `<form id="itp-create-form" data-itp-form="create">
    <div class="form-error" role="alert" tabindex="-1" hidden></div>
    <div class="form-grid">
      <label class="field" for="itp-code"><span>${esc(t('itpCode'))} *</span>
        <input id="itp-code" name="code" required maxlength="120" autocomplete="off"></label>
      <label class="field" for="itp-type"><span>${esc(t('itpType'))} *</span>
        <select id="itp-type" name="type" required data-itp-type>${itpTypes.map(type =>
    `<option value="${esc(type)}">${esc(t(itpTypeKey(type)))}</option>`).join('')}</select></label>
      <label class="field full" for="itp-title"><span>${esc(t('itpTitleField'))} *</span>
        <input id="itp-title" name="title" required maxlength="300" autocomplete="off"></label>
      <label class="field full" for="itp-acceptance"><span>${esc(t('itpAcceptanceCriteria'))} *</span>
        <textarea id="itp-acceptance" name="acceptance_criteria" rows="4" required maxlength="20000"></textarea></label>
      ${progressControl(ctx)}
    </div><p class="note">${esc(t('itpCreateHint'))}</p>
    <div class="form-actions"><button type="button" data-command="close-modal">${esc(t('cancel'))}</button>
      <button type="submit" class="primary">${esc(t('save'))}</button></div>
  </form>`;
}

// ITP refusals must not collapse into the shell's generic 403 message. The
// caller identifies verification-family events; creation/read FORBIDDEN stays a
// normal permission message. Local validation errors carry their UI key.
export function itpErrorMessage(error, translate = key => key, { verifyFamily = false } = {}) {
  const code = error?.code;
  const keys = {
    ITP_POINT_CONFLICT: 'itpErrorConflict', ITP_POINT_TRANSITION: 'itpErrorTransition',
    ITP_POINT_LOCKED: 'itpErrorLocked', ITP_POINT_LINK_IMMUTABLE: 'itpErrorLinkImmutable',
    ITP_POINT_CREATOR_EXCLUDED: 'itpErrorCreatorExcluded', ITP_POINT_NOT_FOUND: 'itpErrorNotFound',
    ITP_POINT_PROGRESS_ITEM_NOT_FOUND: 'itpErrorProgressItem',
    ITP_POINT_PLACE_NOT_FOUND: 'itpErrorReference', ITP_POINT_REVISION_NOT_FOUND: 'itpErrorReference',
    ITP_POINT_LINK_HAS_WIRS: 'itpErrorLinkHasWirs',
    ITP_HOLD_WIR_REQUIRED: 'itpErrorHoldWirRequired',
  };
  if (keys[code]) return translate(keys[code]);
  if (error?.status === 403) return translate(verifyFamily ? 'itpErrorVerifyForbidden' : 'forbidden');
  if (code === 'VALIDATION_ERROR' || error?.status === 400) return translate('invalidData');
  if (!error?.status && /^[a-z][A-Za-z0-9]+$/.test(error?.message || '')) return translate(error.message);
  return translate('apiError');
}
