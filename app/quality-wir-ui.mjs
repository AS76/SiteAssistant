// Pure rules and markup for the work inspection request (WIR) register. No DOM
// and no network: the view passes the translator, the escaper and the reference
// lists, so the list, the detail and the API cannot disagree about what a state
// means.
//
// The server contract lives in server/wir.mjs. A WIR asks for a piece of work to
// be inspected; the inspection is a separate act by another person holding the
// S1 verify capability, and the requester cannot inspect their own request. That
// rule is not hidden here: the control stays visible to every real member role and
// the server's 409 QUALITY_WIR_SELF_INSPECT is translated. Nothing in this module
// offers an edit the server does not expose: after the inspection the record is
// evidence, so only the append-only events remain.
//
// The attachment freeze follows the server, which accepts an upload or a delete
// only while the status is 'requested'; from the inspection onwards the files are
// shown as frozen.

import {
  formatQualityInstant, qualityNcrNumber, referenceAssetLabel, referenceDocumentRevisionLabel,
  referenceMemberLabel, referencePlaceLabel,
} from './quality-ui.mjs';
import { statusGlyphMarkup } from './status-glyphs.mjs';

export const formatWirInstant = formatQualityInstant;

// Requesting and closing are authoring acts in this slice, exactly as on the
// server: the demo role is simulated and is deliberately absent.
export const wirWriteRoles = Object.freeze(['owner', 'editor', 'site_manager']);
// The inspection is decided by the server through the S1 'verify' grant, which a
// viewer membership can hold. Every real member role may therefore see the
// control; the server decides and a denial is translated.
export const wirVerifyRoles = Object.freeze(['owner', 'editor', 'site_manager', 'supervisor', 'hse',
  'quality', 'pm', 'contractor_admin', 'worker', 'viewer', 'verifier']);
// Matches the server's MAX_LIMIT: past this page the UI says the list is bounded.
export const QUALITY_WIR_LIST_LIMIT = 500;
export const wirStatuses = Object.freeze(['requested', 'passed', 'failed', 'closed', 'cancelled']);
export const wirOutcomes = Object.freeze(['passed', 'failed']);
const FROZEN = Object.freeze(['passed', 'failed', 'closed', 'cancelled']);

// Every key this module renders. The test uses the list to prove both languages
// exist and do not silently fall back to the key itself.
export const wirMessageKeys = Object.freeze([
  'wirs', 'wirsSub', 'wirsNew', 'wirsEmpty', 'wirsEmptyHint', 'wirsRefresh', 'wirsCreated', 'wirsSaved',
  'wirsLimitNotice', 'wirsReadOnly', 'wirsConflictReloaded', 'wirsCreateHint',
  'wirFilterStatus', 'wirFilterPlace', 'wirAllStatuses', 'wirAllPlaces',
  'wirNumber', 'wirTitleField', 'wirDescription', 'wirStatus', 'wirPlace', 'wirAsset', 'wirDocumentRevision',
  'wirItpPoint', 'itpLinkedActivity', 'wirRequestedBy', 'wirRequestedAt', 'wirInspector', 'wirInspectedAt',
  'wirOutcomeNote',
  'wirLinkedNcr', 'wirSupersedes', 'wirVersion', 'wirCreatedAt', 'wirUpdatedAt', 'wirExternalReference',
  'wirOutcome', 'wirOutcomePassed', 'wirOutcomeFailed', 'wirOutcomeUnknown',
  'wirStatusRequested', 'wirStatusPassed', 'wirStatusFailed', 'wirStatusClosed', 'wirStatusCancelled',
  'wirStatusUnknown',
  'wirEventRequested', 'wirEventInspected', 'wirEventClosed', 'wirEventCancelled', 'wirEventUnknown',
  'wirTimeline', 'wirNoEvents',
  'wirAttachments', 'wirNoAttachments', 'wirAttachmentUpload', 'wirAttachmentHint', 'wirAttachmentInvalid',
  'wirAttachmentDelete', 'wirDownload', 'wirFrozenNote',
  'wirInspect', 'wirInspectHint', 'wirInspectionNote', 'wirInspectionNoteRequired', 'wirFailureNoteRequired',
  'wirOutcomeRequired', 'wirLinkNcr', 'wirNoNcr', 'wirSelfInspectNote',
  'wirClose', 'wirCloseHint', 'wirCancel', 'wirCancelHint', 'wirCancelReasonRequired',
  'wirPlaceChoose', 'wirPlaceRequired', 'wirUuidHint', 'wirNoPlace',
  'wirItpPointChoose', 'wirItpPointHint', 'wirItpPointLockedHint', 'wirNoItpPoint',
  'wirErrorConflict', 'wirErrorTransition', 'wirErrorSelfInspect', 'wirErrorNotFound', 'wirErrorEvidenceFrozen',
  'wirErrorReference', 'wirErrorRevisionNotIssued', 'wirErrorNumberExists', 'wirErrorForbidden',
  'wirErrorItpPointNotFound', 'wirErrorItpPointMismatch',
  'optional', 'cancel', 'save', 'coreUnknown',
]);

const statusKeys = {
  requested: 'wirStatusRequested',
  passed: 'wirStatusPassed',
  failed: 'wirStatusFailed',
  closed: 'wirStatusClosed',
  cancelled: 'wirStatusCancelled',
};
const outcomeKeys = {
  passed: 'wirOutcomePassed',
  failed: 'wirOutcomeFailed',
};
const eventKeys = {
  requested: 'wirEventRequested',
  inspected: 'wirEventInspected',
  closed: 'wirEventClosed',
  cancelled: 'wirEventCancelled',
};

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g,
  character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const pick = (row, camel, snake, fallback = null) => row?.[camel] ?? row?.[snake] ?? fallback;
const firstText = (...values) => values.map(value => String(value ?? '').trim()).find(Boolean) || '';
const fill = (template, values) => String(template)
  .replace(/\{(\w+)\}/g, (match, key) => values[key] ?? match);

function context(ctx = {}) {
  return {
    t: ctx.t || (key => key),
    esc: ctx.esc || escapeHtml,
    language: ctx.language || 'it',
    role: ctx.role,
    userId: ctx.userId,
    offline: Boolean(ctx.offline),
    places: Array.isArray(ctx.places) ? ctx.places : [],
    assets: Array.isArray(ctx.assets) ? ctx.assets : [],
    documents: Array.isArray(ctx.documents) ? ctx.documents : [],
    members: Array.isArray(ctx.members) ? ctx.members : [],
    ncrs: Array.isArray(ctx.ncrs) ? ctx.ncrs : [],
    wirs: Array.isArray(ctx.wirs) ? ctx.wirs : [],
    itpPoints: Array.isArray(ctx.itpPoints) ? ctx.itpPoints : [],
    // The site progress item is reached through the linked ITP point. The shell
    // loads it only for a member who can see the progress module, so an absent
    // item means the chain stays on the point.
    progressItems: Array.isArray(ctx.progressItems) ? ctx.progressItems : [],
    prefill: ctx.prefill && typeof ctx.prefill === 'object' && !Array.isArray(ctx.prefill)
      ? ctx.prefill : {},
  };
}

function normalizeEvent(row) {
  if (!row) return null;
  return {
    id: pick(row, 'id', 'id'),
    event: pick(row, 'event', 'event'),
    actorId: pick(row, 'actorId', 'actor_id'),
    at: pick(row, 'at', 'at'),
    note: pick(row, 'note', 'note'),
    version: Number(pick(row, 'version', 'version', 0)),
  };
}

function normalizeAttachment(row) {
  if (!row) return null;
  return {
    id: pick(row, 'id', 'id'),
    filename: pick(row, 'filename', 'filename'),
    mime: pick(row, 'mime', 'mime') ?? pick(row, 'contentType', 'content_type'),
    size: Number(pick(row, 'size', 'size', 0)),
    sha256: pick(row, 'sha256', 'sha256') ?? pick(row, 'contentSha256', 'content_sha256'),
    createdAt: pick(row, 'createdAt', 'created_at'),
  };
}

export function normalizeQualityWir(row) {
  if (!row) return null;
  return {
    id: pick(row, 'id', 'id'),
    siteId: pick(row, 'siteId', 'site_id'),
    number: Number(pick(row, 'number', 'number', 0)),
    displayNumber: pick(row, 'displayNumber', 'display_number'),
    externalReference: pick(row, 'externalReference', 'external_reference'),
    title: pick(row, 'title', 'title'),
    description: pick(row, 'description', 'description'),
    placeId: pick(row, 'placeId', 'place_id'),
    assetId: pick(row, 'assetId', 'asset_id'),
    documentRevisionId: pick(row, 'documentRevisionId', 'document_revision_id'),
    itpPointCode: pick(row, 'itpPointCode', 'itp_point_code'),
    itpPointId: pick(row, 'itpPointId', 'itp_point_id'),
    requestedById: pick(row, 'requestedById', 'requested_by_id'),
    requestedAt: pick(row, 'requestedAt', 'requested_at'),
    inspectorId: pick(row, 'inspectorId', 'inspector_id'),
    inspectedAt: pick(row, 'inspectedAt', 'inspected_at'),
    outcomeNote: pick(row, 'outcomeNote', 'outcome_note'),
    qualityNcrId: pick(row, 'qualityNcrId', 'quality_ncr_id'),
    supersedesWirId: pick(row, 'supersedesWirId', 'supersedes_wir_id'),
    status: pick(row, 'status', 'status', 'requested'),
    version: Number(pick(row, 'version', 'version', 0)),
    createdAt: pick(row, 'createdAt', 'created_at'),
    updatedAt: pick(row, 'updatedAt', 'updated_at'),
    events: Array.isArray(row.events) ? row.events.map(normalizeEvent).filter(Boolean) : [],
    attachments: Array.isArray(row.attachments) ? row.attachments.map(normalizeAttachment).filter(Boolean) : [],
  };
}

export function wirStatusKey(status) {
  return statusKeys[status] ?? 'wirStatusUnknown';
}

export function wirOutcomeKey(outcome) {
  return outcomeKeys[outcome] ?? 'wirOutcomeUnknown';
}

export function wirEventKey(event) {
  return eventKeys[event] ?? 'wirEventUnknown';
}

export function wirNumber(row) {
  const wir = normalizeQualityWir(row);
  if (!wir) return '';
  return wir.displayNumber || (wir.number ? `WIR-${String(wir.number).padStart(4, '0')}` : '');
}

// The demo role is simulated and is not a WIR author, exactly as on the server.
export function wirCanWrite(role, offline = false) {
  return !offline && wirWriteRoles.includes(role);
}

// The inspection capability is decided by the server: the control is offered to
// every role that may hold it and a refusal is translated instead of hidden.
export function wirCanVerify(role, offline = false) {
  return !offline && wirVerifyRoles.includes(role);
}

// The server admits the inspection only from 'requested' and refuses the
// requester: the second rule stays a translated 409, not a hidden control.
export function canInspectWir(row) {
  return normalizeQualityWir(row)?.status === 'requested';
}

// Closing needs a passed inspection; cancelling exists only before it, because
// from the inspection onwards the record is evidence.
export function canCloseWir(row) {
  return normalizeQualityWir(row)?.status === 'passed';
}

export function canCancelWir(row) {
  return normalizeQualityWir(row)?.status === 'requested';
}

export function wirFilesFrozen(row) {
  return FROZEN.includes(normalizeQualityWir(row)?.status);
}

// The server freezes the file set from the inspection act onwards.
export function canUploadWirAttachment(row) {
  return !wirFilesFrozen(row);
}

export function canDeleteWirAttachment(row) {
  return !wirFilesFrozen(row);
}

// The record is read-only once the inspection has happened: no edit is offered
// for a state the server keeps as evidence.
export function wirIsReadOnly(row) {
  return wirFilesFrozen(row);
}

function placeOptions(ctx) {
  const { places } = context(ctx);
  return places.filter(place => place && place.id);
}

function placeLabel(placeId, ctx) {
  return referencePlaceLabel(placeId, ctx);
}

function statusBadgeMarkup(row, ctx) {
  const { t, esc } = context(ctx);
  const status = normalizeQualityWir(row)?.status ?? 'requested';
  return `<span class="badge wir-status wir-status-${esc(status)}">${statusGlyphMarkup(status)}${esc(t(wirStatusKey(status)))}</span>`;
}

export function wirFiltersMarkup(filters = {}, ctx = {}) {
  const { t, esc } = context(ctx);
  const statusOptions = [`<option value="">${esc(t('wirAllStatuses'))}</option>`]
    .concat(wirStatuses.map(status =>
      `<option value="${esc(status)}"${filters.status === status ? ' selected' : ''}>${esc(t(wirStatusKey(status)))}</option>`)).join('');
  const placeList = placeOptions(ctx);
  const placeSelectOptions = [`<option value="">${esc(t('wirAllPlaces'))}</option>`]
    .concat(placeList.map(place =>
      `<option value="${esc(place.id)}"${filters.placeId === place.id ? ' selected' : ''}>${esc(place.name || t('coreUnknown'))}</option>`)).join('');
  return `<div class="quality-toolbar wir-toolbar">
    <label class="field quality-filter"><span>${esc(t('wirFilterStatus'))}</span>
      <select data-wir-filter="status">${statusOptions}</select></label>
    <label class="field quality-filter"><span>${esc(t('wirFilterPlace'))}</span>
      <select data-wir-filter="placeId">${placeSelectOptions}</select></label>
  </div>`;
}

// One list row: number, title, status, place and when the inspection was asked.
// Every user value is escaped, including the hostile ones, and every cell keeps
// its column label for the phone card layout.
export function wirRow(row, ctx = {}) {
  const { t, esc, language } = context(ctx);
  const wir = normalizeQualityWir(row);
  if (!wir) return '';
  return `<tr class="wir-row" data-wir-id="${esc(wir.id)}">
    <td data-label="${esc(t('wirNumber'))}"><button type="button" data-command="wir-open" data-id="${esc(wir.id)}">${esc(wirNumber(wir) || '—')}</button></td>
    <td data-label="${esc(t('wirTitleField'))}">${esc(wir.title || '—')}</td>
    <td data-label="${esc(t('wirStatus'))}">${statusBadgeMarkup(wir, ctx)}</td>
    <td data-label="${esc(t('wirPlace'))}">${esc(placeLabel(wir.placeId, ctx) || t('coreUnknown'))}</td>
    <td data-label="${esc(t('wirRequestedAt'))}">${esc(formatWirInstant(wir.requestedAt, language))}</td>
  </tr>`;
}

export function wirListMarkup(rows, ctx = {}) {
  const { t, esc } = context(ctx);
  const list = Array.isArray(rows) ? rows.map(normalizeQualityWir).filter(Boolean) : [];
  if (!list.length) {
    return `<div class="empty"><strong>${esc(t('wirsEmpty'))}</strong>${esc(t('wirsEmptyHint'))}</div>`;
  }
  // The server returns a bounded page (500). Say so instead of presenting a
  // partial register as complete.
  const limitNotice = list.length >= QUALITY_WIR_LIST_LIMIT
    ? `<p class="note quality-limit" role="status">${esc(fill(t('wirsLimitNotice'), { count: QUALITY_WIR_LIST_LIMIT }))}</p>` : '';
  return `${limitNotice}<div class="table-scroll mobile-card-wrap"><table class="quality-table wir-table mobile-card-table">
    <thead><tr>
      <th scope="col">${esc(t('wirNumber'))}</th>
      <th scope="col">${esc(t('wirTitleField'))}</th>
      <th scope="col">${esc(t('wirStatus'))}</th>
      <th scope="col">${esc(t('wirPlace'))}</th>
      <th scope="col">${esc(t('wirRequestedAt'))}</th>
    </tr></thead>
    <tbody>${list.map(wir => wirRow(wir, ctx)).join('')}</tbody>
  </table></div>`;
}

function optionalReference(name, labelKey, value, ctx, id, hintKey = 'wirUuidHint') {
  const { t, esc } = context(ctx);
  return `<label class="field" for="${esc(id)}"><span>${esc(t(labelKey))} <small>(${esc(t('optional'))})</small></span>
    <input id="${esc(id)}" name="${esc(name)}" maxlength="36" autocomplete="off" value="${esc(value ?? '')}">
    <small>${esc(t(hintKey))}</small></label>`;
}

// The place is mandatory because a WIR without a place cannot be inspected. A
// site with places gets a select; an empty list falls back to the identifier the
// register already knows, never to a guessed place.
function placeControl(ctx) {
  const { t, esc, prefill } = context(ctx);
  const places = placeOptions(ctx);
  if (!places.length) {
    return `<label class="field" for="wir-place"><span>${esc(t('wirPlace'))} *</span>
      <input id="wir-place" name="placeId" required maxlength="36" autocomplete="off" value="${esc(prefill.placeId ?? '')}">
      <small>${esc(t('wirPlaceRequired'))}</small></label>`;
  }
  return `<label class="field" for="wir-place"><span>${esc(t('wirPlace'))} *</span>
    <select id="wir-place" name="placeId" required>
      <option value="">${esc(t('wirPlaceChoose'))}</option>
      ${places.map(place => `<option value="${esc(place.id)}"${prefill.placeId === place.id ? ' selected' : ''}>${esc(place.name || t('coreUnknown'))}</option>`).join('')}
    </select></label>`;
}

// Sites with ITP points use their stable ids. The free-text code remains only
// as the compatibility path for registers that have no ITP points yet.
function itpPointControl(ctx) {
  const { t, esc, itpPoints, prefill } = context(ctx);
  if (prefill.itpPointId) {
    const point = itpPoints.find(item => item?.id === prefill.itpPointId);
    const label = point
      ? `${point.code || t('coreUnknown')} · ${point.title || t('coreUnknown')}`
      : t('coreUnknown');
    return `<label class="field" for="wir-itp-display"><span>${esc(t('wirItpPoint'))}</span>
      <input id="wir-itp" type="hidden" name="itpPointId" value="${esc(prefill.itpPointId)}">
      <input id="wir-itp-display" value="${esc(label)}" readonly aria-readonly="true">
      <small>${esc(t('wirItpPointLockedHint'))}</small></label>`;
  }
  const points = itpPoints.filter(point => point && point.id);
  if (!points.length) {
    return `<label class="field" for="wir-itp"><span>${esc(t('wirItpPoint'))} <small>(${esc(t('optional'))})</small></span>
      <input id="wir-itp" name="itpPointCode" maxlength="120" autocomplete="off"></label>`;
  }
  return `<label class="field" for="wir-itp"><span>${esc(t('wirItpPoint'))} <small>(${esc(t('optional'))})</small></span>
    <select id="wir-itp" name="itpPointId">
      <option value="">${esc(t('wirItpPointChoose'))}</option>
      ${points.map(point => `<option value="${esc(point.id)}">${esc(point.code || t('coreUnknown'))} · ${esc(point.title || t('coreUnknown'))}</option>`).join('')}
    </select><small>${esc(t('wirItpPointHint'))}</small></label>`;
}

export function wirCreateFormMarkup(ctx = {}) {
  const { t, esc, prefill } = context(ctx);
  return `<form id="wir-create-form" data-wir-form="create"${prefill.itpPointId ? ` data-itp-point="${esc(prefill.itpPointId)}"` : ''}>
    <div class="form-error" role="alert" tabindex="-1" hidden></div>
    <div class="form-grid">
      <label class="field full" for="wir-title"><span>${esc(t('wirTitleField'))} *</span>
        <input id="wir-title" name="title" required maxlength="300" autocomplete="off" value="${esc(prefill.title ?? '')}"></label>
      <label class="field full" for="wir-description"><span>${esc(t('wirDescription'))} *</span>
        <textarea id="wir-description" name="description" rows="3" required maxlength="20000">${esc(prefill.description ?? '')}</textarea></label>
      ${placeControl(ctx)}
      ${optionalReference('assetId', 'wirAsset', prefill.assetId ?? '', ctx, 'wir-asset')}
      ${optionalReference('documentRevisionId', 'wirDocumentRevision', prefill.documentRevisionId ?? '', ctx, 'wir-revision')}
      ${itpPointControl(ctx)}
      <label class="field" for="wir-external"><span>${esc(t('wirExternalReference'))} <small>(${esc(t('optional'))})</small></span>
        <input id="wir-external" name="externalReference" maxlength="300" autocomplete="off" value="${esc(prefill.externalReference ?? '')}"></label>
      ${optionalReference('supersedesWirId', 'wirSupersedes', prefill.supersedesWirId ?? '', ctx, 'wir-supersedes')}
    </div>
    <p class="note">${esc(t('wirsCreateHint'))}</p>
    <div class="form-actions"><button type="button" data-command="close-modal">${esc(t('cancel'))}</button>
      <button type="submit" class="primary">${esc(t('save'))}</button></div>
  </form>`;
}

// Every transition carries the WIR id and the version that was read: the server
// refuses a write against a version that is no longer current.
function transitionForm(wir, kind, labelKey, ctx, body = '', { danger = false, hint = '' } = {}) {
  const { t, esc } = context(ctx);
  return `<form class="quality-form wir-inline-form" data-wir-form="${esc(kind)}"
    data-wir="${esc(wir.id)}" data-version="${esc(wir.version)}">
    <div class="form-error" role="alert" tabindex="-1" hidden></div>
    ${body}
    ${hint ? `<p class="note">${esc(t(hint))}</p>` : ''}
    <div class="form-actions"><button type="submit" class="${danger ? 'danger' : 'primary'}">${esc(t(labelKey))}</button></div>
  </form>`;
}

// The inspection act: outcome, a note that is an argument (a failure needs a
// reason of at least three characters) and, only with a failure, the nonconformance
// it raises. The NCR select is rendered once and enabled by the view when the
// failure radio is chosen, so a passed inspection never carries a stray link.
function inspectForm(wir, ctx) {
  const { t, esc, ncrs } = context(ctx);
  const outcomes = wirOutcomes.map(outcome =>
    `<label class="wir-outcome"><input type="radio" name="outcome" value="${esc(outcome)}"
      data-wir-outcome required> ${esc(t(wirOutcomeKey(outcome)))}</label>`).join('');
  // A cancelled NCR cannot receive a link: the server rejects the whole
  // inspection, so it is never offered in the first place.
  const linkableNcrs = ncrs.filter(ncr => ncr.status !== 'cancelled');
  const ncrOptions = [`<option value="">${esc(t('wirNoNcr'))}</option>`]
    .concat(linkableNcrs.map(ncr => `<option value="${esc(ncr.id)}">${esc(qualityNcrNumber(ncr) || t('coreUnknown'))}</option>`)).join('');
  const body = `<h4>${esc(t('wirInspect'))}</h4>
    <fieldset class="wir-outcomes">
      <legend>${esc(t('wirOutcome'))} *</legend>
      ${outcomes}
    </fieldset>
    <label class="field full" for="wir-inspection-note"><span>${esc(t('wirInspectionNote'))} *</span>
      <textarea id="wir-inspection-note" name="note" rows="3" required minlength="1" maxlength="5000"></textarea>
      <small>${esc(t('wirInspectionNoteRequired'))}</small></label>
    <div class="wir-ncr-field" data-wir-ncr-field hidden>
      <label class="field" for="wir-ncr"><span>${esc(t('wirLinkNcr'))}</span>
        <select id="wir-ncr" name="qualityNcrId" disabled>${ncrOptions}</select></label>
    </div>
    <p class="note">${esc(t('wirInspectHint'))}</p>`;
  return transitionForm(wir, 'inspect', 'wirInspect', ctx, body);
}

function closeForm(wir, ctx) {
  const { t, esc } = context(ctx);
  const body = `<h4>${esc(t('wirClose'))}</h4>`;
  return transitionForm(wir, 'close', 'wirClose', ctx, body, { hint: 'wirCloseHint' });
}

function cancelForm(wir, ctx) {
  const { t, esc } = context(ctx);
  const body = `<label class="field" for="wir-cancel-note"><span>${esc(t('wirInspectionNote'))} *</span>
      <input id="wir-cancel-note" name="note" required minlength="3" maxlength="5000"></label>
    <p class="note">${esc(t('wirCancelHint'))}</p>`;
  return transitionForm(wir, 'cancel', 'wirCancel', ctx, body, { danger: true });
}

function attachmentForm(wir, ctx) {
  const { t, esc } = context(ctx);
  return `<form class="quality-form wir-inline-form" data-wir-form="attachment"
    data-wir="${esc(wir.id)}">
    <div class="form-error" role="alert" tabindex="-1" hidden></div>
    <label class="field" for="wir-attachment-file"><span>${esc(t('wirAttachmentUpload'))}</span>
      <input id="wir-attachment-file" type="file" name="files" multiple required>
      <small>${esc(t('wirAttachmentHint'))}</small></label>
    <div class="form-actions"><button type="submit" class="primary">${esc(t('wirAttachmentUpload'))}</button></div>
  </form>`;
}

function eventsMarkup(wir, ctx) {
  const { t, esc, language } = context(ctx);
  if (!wir.events.length) return `<p class="note">${esc(t('wirNoEvents'))}</p>`;
  return `<ol class="quality-timeline">${wir.events.map(event =>
    `<li class="quality-event" data-event="${esc(event.event)}">
      <div class="quality-event-head"><strong>${esc(t(wirEventKey(event.event)))}</strong>
        <time datetime="${esc(event.at || '')}">${esc(formatWirInstant(event.at, language))}</time></div>
      ${event.note ? `<p class="quality-event-note">${esc(event.note)}</p>` : ''}
    </li>`).join('')}</ol>`;
}

function attachmentsMarkup(wir, ctx) {
  const { t, esc, role, offline } = context(ctx);
  const deletable = wirCanWrite(role, offline) && canDeleteWirAttachment(wir);
  if (!wir.attachments.length) return `<p class="note">${esc(t('wirNoAttachments'))}</p>`;
  return `<ul class="quality-attachments">${wir.attachments.map(file =>
    `<li><span class="quality-file">${esc(file.filename || '—')}</span>
      <button type="button" data-command="wir-attachment-download"
        data-wir="${esc(wir.id)}" data-attachment="${esc(file.id)}"
        data-filename="${esc(file.filename || 'attachment')}">${esc(t('wirDownload'))}</button>
      ${deletable ? `<button type="button" class="danger" data-command="wir-attachment-delete"
        data-wir="${esc(wir.id)}" data-attachment="${esc(file.id)}"
        data-filename="${esc(file.filename || 'attachment')}">${esc(t('wirAttachmentDelete'))}</button>` : ''}
    </li>`).join('')}</ul>`;
}

function ncrLabel(ncrId, ctx) {
  if (!ncrId) return null;
  const { ncrs } = context(ctx);
  const row = ncrs.find(item => item && item.id === ncrId);
  if (!row) return null;
  return qualityNcrNumber(row) || null;
}

function supersededWirLabel(wirId, ctx) {
  if (!wirId) return null;
  const { wirs } = context(ctx);
  const row = wirs.find(item => item && item.id === wirId);
  if (!row) return null;
  return wirNumber(row) || null;
}

function itpPointReference(wir, ctx) {
  const { itpPoints } = context(ctx);
  return wir.itpPointId ? itpPoints.find(item => item?.id === wir.itpPointId) || null : null;
}

// Canonical label of an ITP point: code · title, whichever of the two the
// record carries.
function itpPointCanonicalLabel(point) {
  return [firstText(point?.code), firstText(point?.title)].filter(Boolean).join(' · ');
}

function itpPointLabel(wir, ctx) {
  const { t } = context(ctx);
  if (wir.itpPointId) {
    // Never expose the raw UUID when a bounded reference list cannot resolve it.
    return itpPointCanonicalLabel(itpPointReference(wir, ctx)) || null;
  }
  return wir.itpPointCode || t('wirNoItpPoint');
}

// The site progress item hangs off the point, not off the WIR: it is named by
// its canonical label (description · code, the title as fallback) and opens the
// progress view on that item. A point without an item, an item the context
// does not carry (progress module not visible, record missing) and an item
// without a readable label leave the chain on the ITP point alone, without an
// error and without printing an identifier.
function progressItemLink(point, ctx) {
  const { t, esc, progressItems } = context(ctx);
  const itemId = pick(point, 'siteProgressItemId', 'site_progress_item_id');
  if (!itemId) return '';
  const item = progressItems.find(row => row?.id === itemId);
  if (!item) return '';
  const description = firstText(pick(item, 'description', 'description'), pick(item, 'title', 'title'));
  const code = firstText(pick(item, 'code', 'code'), pick(item, 'wbsCode', 'wbs_code'));
  const label = [description, code].filter(Boolean).join(' · ');
  if (!label) return '';
  return `<button type="button" data-command="core-detail" data-module="progress" data-id="${esc(itemId)}"`
    + ` aria-label="${esc(`${t('itpLinkedActivity')}: ${label}`)}">${esc(label)}</button>`;
}

// One row of the detail: the linked ITP point, then the site progress item it
// holds, as a short chain of navigable canonical labels. The identifiers stay
// in the data-* attributes of the buttons. A point the context cannot resolve
// and a record without a linked point keep the text the row showed before.
function itpChainMarkup(wir, ctx) {
  const { t, esc } = context(ctx);
  const point = itpPointReference(wir, ctx);
  const label = itpPointCanonicalLabel(point);
  if (!point || !label) return esc(itpPointLabel(wir, ctx) || t('coreUnknown'));
  const pointLink = `<button type="button" data-command="itp-open" data-id="${esc(point.id)}">${esc(label)}</button>`;
  const itemLink = progressItemLink(point, ctx);
  if (!itemLink) return pointLink;
  return `<span class="wir-itp-chain">${pointLink}`
    + '<span class="wir-chain-separator" aria-hidden="true"> › </span>'
    + `${itemLink}</span>`;
}

function referenceFact(label, ctx) {
  const { esc, t } = context(ctx);
  return esc(label || t('coreUnknown'));
}

// The modal body for one WIR: head facts, description, timeline, attachments and
// the transition forms the current state allows. A failed, closed or cancelled
// record is read-only: the inspection is evidence the server never reopens.
export function wirDetailMarkup(row, ctx = {}) {
  const { t, esc, language, role, offline } = context(ctx);
  const wir = normalizeQualityWir(row);
  if (!wir) return '';
  const writer = wirCanWrite(role, offline);
  const verifier = wirCanVerify(role, offline);
  const parts = [`<section class="wir-detail" data-wir-id="${esc(wir.id)}">`];
  parts.push(`<dl class="detail-grid quality-meta">
    <div><dt>${esc(t('wirNumber'))}</dt><dd>${esc(wirNumber(wir) || '—')}</dd></div>
    <div><dt>${esc(t('wirStatus'))}</dt><dd>${statusBadgeMarkup(wir, ctx)}</dd></div>
    <div><dt>${esc(t('wirPlace'))}</dt><dd>${referenceFact(referencePlaceLabel(wir.placeId, ctx), ctx)}</dd></div>
    <div><dt>${esc(t('wirAsset'))}</dt><dd>${referenceFact(referenceAssetLabel(wir.assetId, ctx), ctx)}</dd></div>
    <div><dt>${esc(t('wirDocumentRevision'))}</dt><dd>${referenceFact(referenceDocumentRevisionLabel(wir.documentRevisionId, ctx), ctx)}</dd></div>
    <div><dt>${esc(t('wirItpPoint'))}</dt><dd>${itpChainMarkup(wir, ctx)}</dd></div>
    <div><dt>${esc(t('wirExternalReference'))}</dt><dd>${esc(wir.externalReference || t('wirNoPlace'))}</dd></div>
    <div><dt>${esc(t('wirRequestedBy'))}</dt><dd>${referenceFact(referenceMemberLabel(wir.requestedById, ctx), ctx)}</dd></div>
    <div><dt>${esc(t('wirRequestedAt'))}</dt><dd>${esc(formatWirInstant(wir.requestedAt, language))}</dd></div>
    <div><dt>${esc(t('wirInspector'))}</dt><dd>${referenceFact(referenceMemberLabel(wir.inspectorId, ctx), ctx)}</dd></div>
    <div><dt>${esc(t('wirInspectedAt'))}</dt><dd>${esc(formatWirInstant(wir.inspectedAt, language))}</dd></div>
    <div><dt>${esc(t('wirLinkedNcr'))}</dt><dd>${referenceFact(ncrLabel(wir.qualityNcrId, ctx), ctx)}</dd></div>
    <div><dt>${esc(t('wirSupersedes'))}</dt><dd>${referenceFact(supersededWirLabel(wir.supersedesWirId, ctx), ctx)}</dd></div>
    <div><dt>${esc(t('wirVersion'))}</dt><dd>${esc(wir.version)}</dd></div>
    <div><dt>${esc(t('wirCreatedAt'))}</dt><dd>${esc(formatWirInstant(wir.createdAt, language))}</dd></div>
    <div><dt>${esc(t('wirUpdatedAt'))}</dt><dd>${esc(formatWirInstant(wir.updatedAt, language))}</dd></div>
  </dl>`);
  if (wir.title) parts.push(`<h3 class="quality-title">${esc(wir.title)}</h3>`);
  if (wir.description) parts.push(`<div class="quality-description">${esc(wir.description)}</div>`);
  if (wir.outcomeNote) {
    parts.push(`<div class="quality-evidence"><p class="quality-evidence-note">${esc(wir.outcomeNote)}</p></div>`);
  }
  parts.push(`<h3>${esc(t('wirTimeline'))}</h3>${eventsMarkup(wir, ctx)}`);
  parts.push(`<h3>${esc(t('wirAttachments'))}</h3>${attachmentsMarkup(wir, ctx)}`);

  // An upload is offered only while the server still accepts it: from the
  // inspection onwards the file set is frozen and the interface says so.
  if (writer && canUploadWirAttachment(wir)) parts.push(attachmentForm(wir, ctx));
  if (wirFilesFrozen(wir)) parts.push(`<p class="note" role="note">${esc(t('wirFrozenNote'))}</p>`);

  if (!writer && !verifier) {
    parts.push(`<p class="note" role="note">${esc(t('wirsReadOnly'))}</p>`);
    parts.push('</section>');
    return parts.join('');
  }
  const inspectOffered = canInspectWir(wir) && verifier;
  const cancelOffered = writer && canCancelWir(wir);
  const closeOffered = writer && canCloseWir(wir);
  if (inspectOffered) {
    // The requester is told why the inspection is not theirs, but the control
    // stays: the server answers 409 and that answer is translated.
    if (wir.requestedById && ctx?.userId && wir.requestedById === ctx.userId) {
      parts.push(`<p class="note" role="note">${esc(t('wirSelfInspectNote'))}</p>`);
    }
    parts.push(inspectForm(wir, ctx));
  }
  if (cancelOffered) parts.push(cancelForm(wir, ctx));
  if (closeOffered) parts.push(closeForm(wir, ctx));
  // A failed, closed or cancelled record offers no act at all: say it is read
  // only instead of leaving a detail that looks editable.
  if (wirIsReadOnly(wir) && !inspectOffered && !cancelOffered && !closeOffered) {
    parts.push(`<p class="note" role="note">${esc(t('wirsReadOnly'))}</p>`);
  }
  parts.push('</section>');
  return parts.join('');
}
