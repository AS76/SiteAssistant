// Pure rules and markup for the nonconformance report (NCR) register. No DOM and
// no network: the view passes the translator and the escaper, so the list, the
// detail and the API cannot disagree about what a state means.
//
// The server contract lives in server/quality.mjs. Four acts stay distinct:
// recording a response, accepting it, verifying the resolution and closing the
// record. A recorded response is immutable, so the interface never offers to
// edit or delete one; accepting a response is not a verification that the works
// were corrected, and closing an NCR is not contractual acceptance of the works.
//
// The attachment freeze follows the server, which refuses a change from 'closed'
// and 'cancelled' only: it does not hide an upload the server would accept.

import { normalizeDocument, revisionLabelText } from './documents-ui.mjs';
import { statusGlyphMarkup } from './status-glyphs.mjs';

export const qualityWriteRoles = Object.freeze(['owner', 'editor']);
// The verification capability is decided by the server (the S1 'verify' grant
// that a site manager may hold), so the control is offered to those roles and a
// refusal is translated instead of being reported as success.
// A verification act is not decided by the membership role: the server grants it
// through the S1 verify capability, which can be assigned to a member whose
// membership is viewer. Every real role may therefore see the control; the
// server decides and a denial is translated. The demo role is not a reviewer.
export const qualityVerifyRoles = Object.freeze(['owner', 'editor', 'site_manager', 'verifier', 'viewer']);
// Matches the server's MAX_LIMIT: past this page the UI says the list is bounded.
export const QUALITY_NCR_LIST_LIMIT = 500;
export const qualitySeverities = Object.freeze(['low', 'medium', 'high', 'critical']);
export const qualitySources = Object.freeze(['internal', 'external', 'client', 'audit']);
export const qualityStatuses = Object.freeze(['draft', 'issued', 'response_recorded', 'response_accepted',
  'resolution_verified', 'closed', 'cancelled']);
export const qualityDispositions = Object.freeze(['rework', 'repair', 'replace', 'reject', 'use_as_is', 'other']);
const TERMINAL = Object.freeze(['closed', 'cancelled']);

// Every key this module renders. The test uses the list to prove both languages
// exist and do not silently fall back to the key itself.
export const qualityMessageKeys = Object.freeze([
  'quality', 'qualitySub', 'qualityNew', 'qualityEmpty', 'qualityEmptyHint', 'qualityRefresh',
  'qualityCreated', 'qualitySaved', 'qualityLimitNotice', 'qualityReadOnly', 'qualityConflictReloaded',
  'qualityImmutabilityNote', 'qualityCreateHint',
  'qualityFilterStatus', 'qualityFilterSeverity', 'qualityAllStatuses', 'qualityAllSeverities',
  'qualityNumber', 'qualityTitleField', 'qualityDescription', 'qualitySeverity', 'qualitySource',
  'qualityStatus', 'qualityVersion', 'qualityCreatedAt', 'qualityUpdatedAt', 'qualityPlace', 'qualityAsset',
  'qualityCompany', 'qualityCompanyChoose', 'qualityCompanyFreeText', 'qualityCompanyHint',
  'qualityCompanyRequired',
  'qualityDocumentRevision', 'qualityExternalReference', 'qualityUuidHint', 'qualityNoPlace', 'qualityNoCompany',
  'qualitySeverityLow', 'qualitySeverityMedium', 'qualitySeverityHigh', 'qualitySeverityCritical',
  'qualitySeverityUnknown',
  'qualityStatusDraft', 'qualityStatusIssued', 'qualityStatusResponseRecorded', 'qualityStatusResponseAccepted',
  'qualityStatusResolutionVerified', 'qualityStatusClosed', 'qualityStatusCancelled', 'qualityStatusUnknown',
  'qualitySourceInternal', 'qualitySourceExternal', 'qualitySourceClient', 'qualitySourceAudit',
  'qualitySourceUnknown',
  'qualityDispositionRework', 'qualityDispositionRepair', 'qualityDispositionReplace',
  'qualityDispositionReject', 'qualityDispositionUseAsIs', 'qualityDispositionOther', 'qualityDispositionUnknown',
  'qualityEventIssued', 'qualityEventResponseRecorded', 'qualityEventResponseAccepted',
  'qualityEventResponseRejected', 'qualityEventResolutionVerified', 'qualityEventClosed',
  'qualityEventCancelled', 'qualityEventUnknown',
  'qualityResponses', 'qualityNoResponses', 'qualityResponseSeq', 'qualityResponseDisposition',
  'qualityResponseNote', 'qualityResponseTechnicalAuthorization', 'qualityResponseBy', 'qualityResponseAt',
  'qualityEvents', 'qualityNoEvents',
  'qualityResolutionEvidence', 'qualityResolutionEvidenceNote', 'qualityResolutionVerifiedBy',
  'qualityResolutionVerifiedAt', 'qualityNoEvidence',
  'qualityAttachments', 'qualityNoAttachments', 'qualityAttachmentUpload', 'qualityAttachmentHint',
  'qualityAttachmentInvalid', 'qualityAttachmentDelete', 'qualityDownload',
  'qualityIssue', 'qualityIssueHint', 'qualityRecordResponse', 'qualityAcceptResponse', 'qualityRejectResponse',
  'qualityVerifyResolution', 'qualityClose', 'qualityCancel', 'qualityCancelHint', 'qualityCancelReasonRequired',
  'qualityEditDraft', 'qualityEditHint', 'qualitySaveEdit', 'qualityResponseNoteRequired',
  'qualitySelfAcceptNote', 'qualityVerifyEvidenceHint', 'qualityTechnicalRequired', 'qualityEvidenceNoteRequired',
  'qualityErrorConflict', 'qualityErrorTransition', 'qualityErrorSelfAccept', 'qualityErrorSelfVerify',
  'qualityErrorEvidenceRequired', 'qualityErrorEvidenceFrozen', 'qualityErrorNotFound', 'qualityErrorLocked',
  'qualityErrorIncomplete', 'qualityErrorReference', 'qualityErrorRevisionNotIssued',
  'qualityErrorNumberExists', 'qualityErrorForbidden', 'coreUnknown',
]);

const severityKeys = {
  low: 'qualitySeverityLow',
  medium: 'qualitySeverityMedium',
  high: 'qualitySeverityHigh',
  critical: 'qualitySeverityCritical',
};
const statusKeys = {
  draft: 'qualityStatusDraft',
  issued: 'qualityStatusIssued',
  response_recorded: 'qualityStatusResponseRecorded',
  response_accepted: 'qualityStatusResponseAccepted',
  resolution_verified: 'qualityStatusResolutionVerified',
  closed: 'qualityStatusClosed',
  cancelled: 'qualityStatusCancelled',
};
const sourceKeys = {
  internal: 'qualitySourceInternal',
  external: 'qualitySourceExternal',
  client: 'qualitySourceClient',
  audit: 'qualitySourceAudit',
};
const dispositionKeys = {
  rework: 'qualityDispositionRework',
  repair: 'qualityDispositionRepair',
  replace: 'qualityDispositionReplace',
  reject: 'qualityDispositionReject',
  use_as_is: 'qualityDispositionUseAsIs',
  other: 'qualityDispositionOther',
};
const eventKeys = {
  issued: 'qualityEventIssued',
  response_recorded: 'qualityEventResponseRecorded',
  response_accepted: 'qualityEventResponseAccepted',
  response_rejected: 'qualityEventResponseRejected',
  resolution_verified: 'qualityEventResolutionVerified',
  closed: 'qualityEventClosed',
  cancelled: 'qualityEventCancelled',
};

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g,
  character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const pick = (row, camel, snake, fallback = null) => row?.[camel] ?? row?.[snake] ?? fallback;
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
    companies: Array.isArray(ctx.companies) ? ctx.companies : [],
    places: Array.isArray(ctx.places) ? ctx.places : [],
    assets: Array.isArray(ctx.assets) ? ctx.assets : [],
    documents: Array.isArray(ctx.documents) ? ctx.documents : [],
    members: Array.isArray(ctx.members) ? ctx.members : [],
  };
}

const readableText = value => (typeof value === 'string' ? value.trim() : value == null ? '' : String(value).trim());

// Client-side reference labels. A reference that is not in the loaded list is
// reported as unavailable by the caller, never by printing its raw identifier.
export function referencePlaceLabel(placeId, ctx = {}) {
  if (!placeId) return null;
  const { places } = context(ctx);
  const place = places.find(item => item && item.id === placeId);
  if (!place) return null;
  const name = readableText(place.name);
  const code = readableText(place.code ?? place.placeCode ?? place.place_code);
  if (name && code) return `${name} · ${code}`;
  return name || code || null;
}

export function referenceAssetLabel(assetId, ctx = {}) {
  if (!assetId) return null;
  const { assets } = context(ctx);
  const asset = assets.find(item => item && item.id === assetId);
  if (!asset) return null;
  const tag = readableText(pick(asset, 'tag', 'tag'));
  const name = readableText(pick(asset, 'name', 'name'));
  return [tag, name].filter(Boolean).join(' · ') || null;
}

export function referenceDocumentRevisionLabel(revisionId, ctx = {}) {
  if (!revisionId) return null;
  const { documents, t } = context(ctx);
  for (const raw of documents) {
    const document = normalizeDocument(raw);
    if (!document) continue;
    const revision = document.revisions.find(item => item.id === revisionId)
      ?? (document.currentRevision?.id === revisionId ? document.currentRevision : null);
    if (!revision) continue;
    const number = readableText(document.displayNumber) || readableText(document.number);
    const label = readableText(revisionLabelText(revision, t));
    return [number, label].filter(Boolean).join(' · ') || null;
  }
  return null;
}

export function referenceMemberLabel(userId, ctx = {}) {
  if (!userId) return null;
  const { members } = context(ctx);
  const member = members.find(item => item && (item.user_id === userId || item.id === userId));
  if (!member) return null;
  return readableText(member.name ?? member.fullName ?? member.full_name) || null;
}

export function qualityNcrNumber(row) {
  const ncr = normalizeQualityNcr(row);
  if (!ncr) return '';
  return ncr.displayNumber || (ncr.number ? `NCR-${String(ncr.number).padStart(4, '0')}` : '');
}

// The demo role is simulated and is not an NCR author, exactly as on the server.
export function qualityCanWrite(role, offline = false) {
  return !offline && qualityWriteRoles.includes(role);
}

// A verification act is offered to every role the server may have granted the
// capability: the decision stays on the server, a denial is translated.
export function qualityCanVerify(role, offline = false) {
  return !offline && qualityVerifyRoles.includes(role);
}

export function qualitySeverityKey(severity) {
  return severityKeys[severity] ?? 'qualitySeverityUnknown';
}

export function qualityStatusKey(status) {
  return statusKeys[status] ?? 'qualityStatusUnknown';
}

export function qualitySourceKey(source) {
  return sourceKeys[source] ?? 'qualitySourceUnknown';
}

export function qualityDispositionKey(disposition) {
  return dispositionKeys[disposition] ?? 'qualityDispositionUnknown';
}

export function qualityEventKey(event) {
  return eventKeys[event] ?? 'qualityEventUnknown';
}

export function formatQualityInstant(value, language = 'it') {
  if (value == null || value === '') return '—';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return '—';
  return new Intl.DateTimeFormat(language === 'it' ? 'it-IT' : 'en-GB',
    { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(parsed);
}

function normalizeResponse(row) {
  if (!row) return null;
  return {
    id: pick(row, 'id', 'id'),
    seq: Number(pick(row, 'seq', 'seq', 0)),
    disposition: pick(row, 'disposition', 'disposition'),
    note: pick(row, 'note', 'note'),
    technicalAuthorizationRef: pick(row, 'technicalAuthorizationRef', 'technical_authorization_ref'),
    // The author of a response can never accept it: the rule compares this id.
    responseBy: pick(row, 'responseBy', 'response_by') ?? pick(row, 'responseById', 'response_by_id'),
    responseAt: pick(row, 'responseAt', 'response_at'),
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
    responseId: pick(row, 'responseId', 'response_id'),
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

export function normalizeQualityNcr(row) {
  if (!row) return null;
  return {
    id: pick(row, 'id', 'id'),
    siteId: pick(row, 'siteId', 'site_id'),
    number: Number(pick(row, 'number', 'number', 0)),
    displayNumber: pick(row, 'displayNumber', 'display_number'),
    externalReference: pick(row, 'externalReference', 'external_reference'),
    title: pick(row, 'title', 'title'),
    description: pick(row, 'description', 'description'),
    severity: pick(row, 'severity', 'severity'),
    source: pick(row, 'source', 'source'),
    status: pick(row, 'status', 'status', 'draft'),
    placeId: pick(row, 'placeId', 'place_id'),
    assetId: pick(row, 'assetId', 'asset_id'),
    responsibleCompanyId: pick(row, 'responsibleCompanyId', 'responsible_company_id'),
    responsibleCompanyName: pick(row, 'responsibleCompanyName', 'responsible_company_name'),
    documentRevisionId: pick(row, 'documentRevisionId', 'document_revision_id'),
    currentResponseId: pick(row, 'currentResponseId', 'current_response_id'),
    acceptedResponseId: pick(row, 'acceptedResponseId', 'accepted_response_id'),
    acceptedAt: pick(row, 'acceptedAt', 'accepted_at'),
    resolutionVerifiedById: pick(row, 'resolutionVerifiedById', 'resolution_verified_by_id'),
    resolutionVerifiedAt: pick(row, 'resolutionVerifiedAt', 'resolution_verified_at'),
    resolutionEvidenceNote: pick(row, 'resolutionEvidenceNote', 'resolution_evidence_note'),
    closedAt: pick(row, 'closedAt', 'closed_at'),
    version: Number(pick(row, 'version', 'version', 0)),
    createdAt: pick(row, 'createdAt', 'created_at'),
    updatedAt: pick(row, 'updatedAt', 'updated_at'),
    responses: Array.isArray(row.responses) ? row.responses.map(normalizeResponse).filter(Boolean) : [],
    events: Array.isArray(row.events) ? row.events.map(normalizeEvent).filter(Boolean) : [],
    attachments: Array.isArray(row.attachments) ? row.attachments.map(normalizeAttachment).filter(Boolean) : [],
  };
}

export function isQualityTerminal(row) {
  return TERMINAL.includes(normalizeQualityNcr(row)?.status);
}

// The head names its current response; the highest sequence is the fallback for
// a list row that carries no responses.
export function currentQualityResponse(row) {
  const ncr = normalizeQualityNcr(row);
  if (!ncr || !ncr.responses.length) return null;
  const named = ncr.currentResponseId
    ? ncr.responses.find(response => response.id === ncr.currentResponseId) : null;
  return named ?? ncr.responses[ncr.responses.length - 1];
}

// Issue needs the fields the server checks again inside the transaction.
export function canIssueNcr(row) {
  const ncr = normalizeQualityNcr(row);
  return Boolean(ncr) && ncr.status === 'draft' && Boolean(ncr.title) && Boolean(ncr.description)
    && Boolean(ncr.severity) && Boolean(ncr.responsibleCompanyName);
}

export function canEditDraftNcr(row) {
  return normalizeQualityNcr(row)?.status === 'draft';
}

export function canRecordResponse(row) {
  return normalizeQualityNcr(row)?.status === 'issued';
}

export function canAcceptResponse(row, { userId } = {}) {
  const ncr = normalizeQualityNcr(row);
  if (!ncr || ncr.status !== 'response_recorded') return false;
  const response = currentQualityResponse(ncr);
  if (!response) return false;
  // The author of the response under review never accepts it, even when the
  // server would refuse with QUALITY_NCR_SELF_ACCEPT.
  return !userId || response.responseBy !== userId;
}

export function canRejectResponse(row) {
  const ncr = normalizeQualityNcr(row);
  return Boolean(ncr) && ncr.status === 'response_recorded' && Boolean(currentQualityResponse(ncr));
}

// Verification is an act with evidence: the note is an argument of the act and
// at least one attachment must already be on the NCR.
export function canVerifyResolution(row) {
  const ncr = normalizeQualityNcr(row);
  return Boolean(ncr) && ncr.status === 'response_accepted' && ncr.attachments.length > 0;
}

export function needsResolutionEvidence(row) {
  const ncr = normalizeQualityNcr(row);
  return Boolean(ncr) && ncr.status === 'response_accepted' && ncr.attachments.length === 0;
}

export function canCloseNcr(row) {
  return normalizeQualityNcr(row)?.status === 'resolution_verified';
}

export function canCancelNcr(row) {
  const ncr = normalizeQualityNcr(row);
  return Boolean(ncr) && !TERMINAL.includes(ncr.status);
}

// The server freezes the attachment set only from closed and cancelled, so the
// interface does not hide an upload that is still allowed.
export function canUploadNcrAttachment(row) {
  return !isQualityTerminal(row);
}

export function canDeleteNcrAttachment(row) {
  return !isQualityTerminal(row);
}

function statusBadgeMarkup(row, ctx) {
  const { t, esc } = context(ctx);
  const status = normalizeQualityNcr(row)?.status ?? 'draft';
  return `<span class="badge quality-status quality-status-${esc(status)}">${statusGlyphMarkup(status)}${esc(t(qualityStatusKey(status)))}</span>`;
}

export function severityBadgeMarkup(row, ctx = {}) {
  const { t, esc } = context(ctx);
  const severity = normalizeQualityNcr(row)?.severity;
  return `<span class="badge quality-severity quality-severity-${esc(severity || 'unknown')}">${statusGlyphMarkup(severity)}${esc(t(qualitySeverityKey(severity)))}</span>`;
}

export function qualityNcrFiltersMarkup(filters = {}, ctx = {}) {
  const { t, esc } = context(ctx);
  const statusOptions = [`<option value="">${esc(t('qualityAllStatuses'))}</option>`]
    .concat(qualityStatuses.map(status =>
      `<option value="${esc(status)}"${filters.status === status ? ' selected' : ''}>${esc(t(qualityStatusKey(status)))}</option>`)).join('');
  const severityOptions = [`<option value="">${esc(t('qualityAllSeverities'))}</option>`]
    .concat(qualitySeverities.map(severity =>
      `<option value="${esc(severity)}"${filters.severity === severity ? ' selected' : ''}>${esc(t(qualitySeverityKey(severity)))}</option>`)).join('');
  return `<div class="quality-toolbar">
    <label class="field quality-filter"><span>${esc(t('qualityFilterStatus'))}</span>
      <select data-quality-filter="status">${statusOptions}</select></label>
    <label class="field quality-filter"><span>${esc(t('qualityFilterSeverity'))}</span>
      <select data-quality-filter="severity">${severityOptions}</select></label>
  </div>`;
}

// One list row: number, title, severity, status, responsible company and when it
// was recorded. Every user value is escaped, including the hostile ones, and
// every cell keeps its column label for the phone card layout.
export function qualityNcrRow(row, ctx = {}) {
  const { t, esc, language } = context(ctx);
  const ncr = normalizeQualityNcr(row);
  if (!ncr) return '';
  const number = qualityNcrNumber(ncr);
  return `<tr class="quality-row" data-quality-id="${esc(ncr.id)}">
    <td data-label="${esc(t('qualityNumber'))}"><button type="button" data-command="quality-open" data-id="${esc(ncr.id)}">${esc(number || '—')}</button></td>
    <td data-label="${esc(t('qualityTitleField'))}">${esc(ncr.title || '—')}</td>
    <td data-label="${esc(t('qualitySeverity'))}">${severityBadgeMarkup(ncr, ctx)}</td>
    <td data-label="${esc(t('qualityStatus'))}">${statusBadgeMarkup(ncr, ctx)}</td>
    <td data-label="${esc(t('qualityCompany'))}">${esc(ncr.responsibleCompanyName || '—')}</td>
    <td data-label="${esc(t('qualityCreatedAt'))}">${esc(formatQualityInstant(ncr.createdAt, language))}</td>
  </tr>`;
}

export function qualityNcrListMarkup(rows, ctx = {}) {
  const { t, esc } = context(ctx);
  const list = Array.isArray(rows) ? rows.map(normalizeQualityNcr).filter(Boolean) : [];
  if (!list.length) {
    return `<div class="empty"><strong>${esc(t('qualityEmpty'))}</strong>${esc(t('qualityEmptyHint'))}</div>`;
  }
  // The server returns a bounded page (500). Say so instead of presenting a
  // partial register as complete.
  const limitNotice = list.length >= QUALITY_NCR_LIST_LIMIT
    ? `<p class="note quality-limit" role="status">${esc(fill(t('qualityLimitNotice'), { count: QUALITY_NCR_LIST_LIMIT }))}</p>` : '';
  return `${limitNotice}<div class="table-scroll mobile-card-wrap"><table class="quality-table mobile-card-table">
    <thead><tr>
      <th scope="col">${esc(t('qualityNumber'))}</th>
      <th scope="col">${esc(t('qualityTitleField'))}</th>
      <th scope="col">${esc(t('qualitySeverity'))}</th>
      <th scope="col">${esc(t('qualityStatus'))}</th>
      <th scope="col">${esc(t('qualityCompany'))}</th>
      <th scope="col">${esc(t('qualityCreatedAt'))}</th>
    </tr></thead>
    <tbody>${list.map(ncr => qualityNcrRow(ncr, ctx)).join('')}</tbody>
  </table></div>`;
}

function optionalReference(name, labelKey, value, ctx, id) {
  const { t, esc } = context(ctx);
  return `<label class="field" for="${esc(id)}"><span>${esc(t(labelKey))} <small>(${esc(t('optional'))})</small></span>
    <input id="${esc(id)}" name="${esc(name)}" maxlength="36" autocomplete="off" value="${esc(value ?? '')}">
    <small>${esc(t('qualityUuidHint'))}</small></label>`;
}

function companyControls(ctx) {
  const { t, esc, companies } = context(ctx);
  const select = companies.length
    ? `<label class="field" for="quality-company-id"><span>${esc(t('qualityCompany'))} <small>(${esc(t('optional'))})</small></span>
        <select id="quality-company-id" name="responsibleCompanyId">
          <option value="">${esc(t('qualityCompanyChoose'))}</option>
          ${companies.map(company => `<option value="${esc(company.id)}">${esc(company.name || company.id)}</option>`).join('')}
        </select>
        <small>${esc(t('qualityCompanyHint'))}</small></label>` : '';
  return `${select}
    <label class="field" for="quality-company-name"><span>${esc(t('qualityCompanyFreeText'))}${companies.length ? '' : ' *'}</span>
      <input id="quality-company-name" name="responsibleCompanyName" maxlength="300" autocomplete="off"${companies.length ? '' : ' required'}>
      ${companies.length ? `<small>${esc(t('qualityCompanyHint'))}</small>` : ''}</label>`;
}

export function qualityNcrCreateFormMarkup(ctx = {}) {
  const { t, esc } = context(ctx);
  const severities = qualitySeverities.map(severity =>
    `<option value="${esc(severity)}">${esc(t(qualitySeverityKey(severity)))}</option>`).join('');
  const sources = qualitySources.map(source =>
    `<option value="${esc(source)}">${esc(t(qualitySourceKey(source)))}</option>`).join('');
  return `<form id="quality-create-form" data-quality-form="create">
    <div class="form-error" role="alert" tabindex="-1" hidden></div>
    <div class="form-grid">
      <label class="field full" for="quality-title"><span>${esc(t('qualityTitleField'))} *</span>
        <input id="quality-title" name="title" required maxlength="300" autocomplete="off"></label>
      <label class="field full" for="quality-description"><span>${esc(t('qualityDescription'))} *</span>
        <textarea id="quality-description" name="description" rows="3" required maxlength="20000"></textarea></label>
      <label class="field" for="quality-severity"><span>${esc(t('qualitySeverity'))} *</span>
        <select id="quality-severity" name="severity" required>${severities}</select></label>
      <label class="field" for="quality-source"><span>${esc(t('qualitySource'))}</span>
        <select id="quality-source" name="source">${sources}</select></label>
      ${companyControls(ctx)}
      ${optionalReference('placeId', 'qualityPlace', '', ctx, 'quality-place')}
      ${optionalReference('assetId', 'qualityAsset', '', ctx, 'quality-asset')}
      ${optionalReference('documentRevisionId', 'qualityDocumentRevision', '', ctx, 'quality-revision')}
      <label class="field" for="quality-external"><span>${esc(t('qualityExternalReference'))} <small>(${esc(t('optional'))})</small></span>
        <input id="quality-external" name="externalReference" maxlength="300" autocomplete="off"></label>
    </div>
    <p class="note">${esc(t('qualityCreateHint'))}</p>
    <div class="form-actions"><button type="button" data-command="close-modal">${esc(t('cancel'))}</button>
      <button type="submit" class="primary">${esc(t('save'))}</button></div>
  </form>`;
}

export function qualityNcrEditFormMarkup(row, ctx = {}) {
  const { t, esc } = context(ctx);
  const ncr = normalizeQualityNcr(row);
  if (!ncr) return '';
  const severities = qualitySeverities.map(severity =>
    `<option value="${esc(severity)}"${ncr.severity === severity ? ' selected' : ''}>${esc(t(qualitySeverityKey(severity)))}</option>`).join('');
  const sources = qualitySources.map(source =>
    `<option value="${esc(source)}"${ncr.source === source ? ' selected' : ''}>${esc(t(qualitySourceKey(source)))}</option>`).join('');
  return `<form class="quality-form" data-quality-form="edit"
    data-ncr="${esc(ncr.id)}" data-version="${esc(ncr.version)}"
    data-company-name="${esc(ncr.responsibleCompanyName ?? '')}">
    <div class="form-error" role="alert" tabindex="-1" hidden></div>
    <input type="hidden" name="responsibleCompanyId" value="${esc(ncr.responsibleCompanyId ?? '')}">
    <h4>${esc(t('qualityEditDraft'))}</h4>
    <div class="form-grid">
      <label class="field full" for="quality-edit-title"><span>${esc(t('qualityTitleField'))} *</span>
        <input id="quality-edit-title" name="title" required maxlength="300" value="${esc(ncr.title ?? '')}"></label>
      <label class="field full" for="quality-edit-description"><span>${esc(t('qualityDescription'))} *</span>
        <textarea id="quality-edit-description" name="description" rows="3" required maxlength="20000">${esc(ncr.description ?? '')}</textarea></label>
      <label class="field" for="quality-edit-severity"><span>${esc(t('qualitySeverity'))} *</span>
        <select id="quality-edit-severity" name="severity" required>${severities}</select></label>
      <label class="field" for="quality-edit-source"><span>${esc(t('qualitySource'))}</span>
        <select id="quality-edit-source" name="source">${sources}</select></label>
      <label class="field" for="quality-edit-company"><span>${esc(t('qualityCompanyFreeText'))} *</span>
        <input id="quality-edit-company" name="responsibleCompanyName" required maxlength="300"
          value="${esc(ncr.responsibleCompanyName ?? '')}"></label>
      <label class="field" for="quality-edit-external"><span>${esc(t('qualityExternalReference'))} <small>(${esc(t('optional'))})</small></span>
        <input id="quality-edit-external" name="externalReference" maxlength="300" value="${esc(ncr.externalReference ?? '')}"></label>
    </div>
    <p class="note">${esc(t('qualityEditHint'))}</p>
    <div class="form-actions"><button type="submit" class="primary">${esc(t('qualitySaveEdit'))}</button></div>
  </form>`;
}

// A transition form carries the NCR id and the version that was read: the
// server refuses a write against a version that is no longer current.
function transitionForm(ncr, kind, labelKey, ctx, body = '', { danger = false, hint = '' } = {}) {
  const { t, esc } = context(ctx);
  return `<form class="quality-form quality-inline-form" data-quality-form="${esc(kind)}"
    data-ncr="${esc(ncr.id)}" data-version="${esc(ncr.version)}">
    <div class="form-error" role="alert" tabindex="-1" hidden></div>
    ${body}
    ${hint ? `<p class="note">${esc(t(hint))}</p>` : ''}
    <div class="form-actions"><button type="submit" class="${danger ? 'danger' : 'primary'}">${esc(t(labelKey))}</button></div>
  </form>`;
}

function issueForm(ncr, ctx) {
  const { t, esc } = context(ctx);
  return transitionForm(ncr, 'issue', 'qualityIssue', ctx,
    `<h4>${esc(t('qualityIssue'))}</h4>`, { hint: 'qualityIssueHint' });
}

function responseForm(ncr, ctx) {
  const { t, esc } = context(ctx);
  const dispositions = qualityDispositions.map(disposition =>
    `<option value="${esc(disposition)}">${esc(t(qualityDispositionKey(disposition)))}</option>`).join('');
  const body = `<h4>${esc(t('qualityRecordResponse'))}</h4>
    <div class="form-grid">
      <label class="field" for="quality-response-disposition"><span>${esc(t('qualityResponseDisposition'))} *</span>
        <select id="quality-response-disposition" name="disposition" required>${dispositions}</select></label>
      <label class="field" for="quality-response-technical"><span>${esc(t('qualityResponseTechnicalAuthorization'))} <small>(${esc(t('optional'))})</small></span>
        <input id="quality-response-technical" name="technicalAuthorizationRef" maxlength="300" autocomplete="off"></label>
      <label class="field full" for="quality-response-note"><span>${esc(t('qualityResponseNote'))} *</span>
        <textarea id="quality-response-note" name="note" rows="3" required minlength="3" maxlength="5000"></textarea>
        <small>${esc(t('qualityResponseNoteRequired'))}</small></label>
    </div>`;
  return transitionForm(ncr, 'respond', 'qualityRecordResponse', ctx, body);
}

function acceptForm(ncr, ctx) {
  const { t, esc } = context(ctx);
  const body = `<h4>${esc(t('qualityAcceptResponse'))}</h4>
    <label class="field" for="quality-accept-note"><span>${esc(t('qualityResponseNote'))} <small>(${esc(t('optional'))})</small></span>
      <textarea id="quality-accept-note" name="note" rows="2" maxlength="5000"></textarea></label>`;
  return transitionForm(ncr, 'accept', 'qualityAcceptResponse', ctx, body);
}

function rejectForm(ncr, ctx) {
  const { t, esc } = context(ctx);
  const body = `<h4>${esc(t('qualityRejectResponse'))}</h4>
    <label class="field" for="quality-reject-note"><span>${esc(t('qualityResponseNote'))} *</span>
      <input id="quality-reject-note" name="note" required minlength="3" maxlength="5000"></label>`;
  return transitionForm(ncr, 'reject', 'qualityRejectResponse', ctx, body, { danger: true });
}

function verifyForm(ncr, ctx) {
  const { t, esc } = context(ctx);
  const body = `<h4>${esc(t('qualityVerifyResolution'))}</h4>
    <label class="field full" for="quality-verify-note"><span>${esc(t('qualityResolutionEvidenceNote'))} *</span>
      <textarea id="quality-verify-note" name="resolutionEvidenceNote" rows="3" required minlength="3"
        maxlength="5000"></textarea>
      <small>${esc(t('qualityVerifyEvidenceHint'))}</small></label>`;
  return transitionForm(ncr, 'verify', 'qualityVerifyResolution', ctx, body);
}

function closeForm(ncr, ctx) {
  const { t, esc } = context(ctx);
  const body = `<h4>${esc(t('qualityClose'))}</h4>
    <label class="field" for="quality-close-note"><span>${esc(t('qualityResponseNote'))} <small>(${esc(t('optional'))})</small></span>
      <textarea id="quality-close-note" name="note" rows="2" maxlength="5000"></textarea></label>`;
  return transitionForm(ncr, 'close', 'qualityClose', ctx, body);
}

function cancelForm(ncr, ctx) {
  const { t, esc } = context(ctx);
  const body = `<label class="field" for="quality-cancel-note"><span>${esc(t('qualityResponseNote'))} *</span>
      <input id="quality-cancel-note" name="note" required minlength="3" maxlength="5000"></label>
    <p class="note">${esc(t('qualityCancelHint'))}</p>`;
  return transitionForm(ncr, 'cancel', 'qualityCancel', ctx, body, { danger: true });
}

function attachmentForm(ncr, ctx) {
  const { t, esc } = context(ctx);
  return `<form class="quality-form quality-inline-form" data-quality-form="attachment"
    data-ncr="${esc(ncr.id)}">
    <div class="form-error" role="alert" tabindex="-1" hidden></div>
    <label class="field" for="quality-attachment-file"><span>${esc(t('qualityAttachmentUpload'))}</span>
      <input id="quality-attachment-file" type="file" name="file" required>
      <small>${esc(t('qualityAttachmentHint'))}</small></label>
    <div class="form-actions"><button type="submit" class="primary">${esc(t('qualityAttachmentUpload'))}</button></div>
  </form>`;
}

function responsesMarkup(ncr, ctx) {
  const { t, esc, language } = context(ctx);
  if (!ncr.responses.length) return `<p class="note">${esc(t('qualityNoResponses'))}</p>`;
  return `<ol class="quality-responses">${ncr.responses.map(response =>
    `<li class="quality-response" data-response-seq="${esc(response.seq)}">
      <div class="quality-response-head"><strong>${esc(fill(t('qualityResponseSeq'), { seq: response.seq }))}</strong>
        <span class="badge">${esc(t(qualityDispositionKey(response.disposition)))}</span>
        <time datetime="${esc(response.responseAt || '')}">${esc(formatQualityInstant(response.responseAt, language))}</time></div>
      ${response.note ? `<p class="quality-response-note">${esc(response.note)}</p>` : ''}
      ${response.technicalAuthorizationRef ? `<div class="note">${esc(t('qualityResponseTechnicalAuthorization'))}:
        ${esc(response.technicalAuthorizationRef)}</div>` : ''}
      <div class="note">${esc(t('qualityResponseBy'))}: ${esc(referenceMemberLabel(response.responseBy, ctx) || t('coreUnknown'))}</div>
    </li>`).join('')}</ol>
    <p class="note" role="note">${esc(t('qualityImmutabilityNote'))}</p>`;
}

function eventsMarkup(ncr, ctx) {
  const { t, esc, language } = context(ctx);
  if (!ncr.events.length) return `<p class="note">${esc(t('qualityNoEvents'))}</p>`;
  return `<ol class="quality-timeline">${ncr.events.map(event =>
    `<li class="quality-event" data-event="${esc(event.event)}">
      <div class="quality-event-head"><strong>${esc(t(qualityEventKey(event.event)))}</strong>
        <time datetime="${esc(event.at || '')}">${esc(formatQualityInstant(event.at, language))}</time></div>
      ${event.note ? `<p class="quality-event-note">${esc(event.note)}</p>` : ''}
    </li>`).join('')}</ol>`;
}

function evidenceMarkup(ncr, ctx) {
  const { t, esc, language } = context(ctx);
  if (!ncr.resolutionEvidenceNote && !ncr.resolutionVerifiedAt) {
    return `<p class="note">${esc(t('qualityNoEvidence'))}</p>`;
  }
  return `<div class="quality-evidence">
    ${ncr.resolutionEvidenceNote ? `<p class="quality-evidence-note">${esc(ncr.resolutionEvidenceNote)}</p>` : ''}
    ${ncr.resolutionVerifiedAt ? `<p class="note">${esc(t('qualityResolutionVerifiedAt'))}:
      ${esc(formatQualityInstant(ncr.resolutionVerifiedAt, language))}</p>` : ''}
    ${ncr.resolutionVerifiedById || ncr.resolutionVerifiedAt ? `<p class="note">${esc(t('qualityResolutionVerifiedBy'))}:
      ${esc(referenceMemberLabel(ncr.resolutionVerifiedById, ctx) || t('coreUnknown'))}</p>` : ''}
  </div>`;
}

function attachmentsMarkup(ncr, ctx) {
  const { t, esc, role, offline } = context(ctx);
  const deletable = qualityCanWrite(role, offline) && canDeleteNcrAttachment(ncr);
  if (!ncr.attachments.length) return `<p class="note">${esc(t('qualityNoAttachments'))}</p>`;
  return `<ul class="quality-attachments">${ncr.attachments.map(file =>
    `<li><span class="quality-file">${esc(file.filename || '—')}</span>
      <button type="button" data-command="quality-attachment-download"
        data-ncr="${esc(ncr.id)}" data-attachment="${esc(file.id)}"
        data-filename="${esc(file.filename || 'attachment')}">${esc(t('qualityDownload'))}</button>
      ${deletable ? `<button type="button" class="danger" data-command="quality-attachment-delete"
        data-ncr="${esc(ncr.id)}" data-attachment="${esc(file.id)}"
        data-filename="${esc(file.filename || 'attachment')}">${esc(t('qualityAttachmentDelete'))}</button>` : ''}
    </li>`).join('')}</ul>`;
}

// The modal body for one NCR: head, description, responses, timeline, evidence,
// attachments and the transition forms the current state allows.
export function qualityNcrDetailMarkup(row, ctx = {}) {
  const { t, esc, language, role, offline } = context(ctx);
  const ncr = normalizeQualityNcr(row);
  if (!ncr) return '';
  const writer = qualityCanWrite(role, offline);
  const verifier = qualityCanVerify(role, offline);
  const parts = [`<section class="quality-detail" data-quality-id="${esc(ncr.id)}">`];
  parts.push(`<dl class="detail-grid quality-meta">
    <div><dt>${esc(t('qualityNumber'))}</dt><dd>${esc(ncr.displayNumber || '—')}</dd></div>
    <div><dt>${esc(t('qualityStatus'))}</dt><dd>${statusBadgeMarkup(ncr, ctx)}</dd></div>
    <div><dt>${esc(t('qualitySeverity'))}</dt><dd>${severityBadgeMarkup(ncr, ctx)}</dd></div>
    <div><dt>${esc(t('qualitySource'))}</dt><dd>${esc(t(qualitySourceKey(ncr.source)))}</dd></div>
    <div><dt>${esc(t('qualityCompany'))}</dt><dd>${esc(ncr.responsibleCompanyName || t('qualityNoCompany'))}</dd></div>
    <div><dt>${esc(t('qualityPlace'))}</dt><dd>${esc(referencePlaceLabel(ncr.placeId, ctx) || t('coreUnknown'))}</dd></div>
    <div><dt>${esc(t('qualityAsset'))}</dt><dd>${esc(referenceAssetLabel(ncr.assetId, ctx) || t('coreUnknown'))}</dd></div>
    <div><dt>${esc(t('qualityDocumentRevision'))}</dt><dd>${esc(referenceDocumentRevisionLabel(ncr.documentRevisionId, ctx) || t('coreUnknown'))}</dd></div>
    <div><dt>${esc(t('qualityExternalReference'))}</dt><dd>${esc(ncr.externalReference || t('qualityNoPlace'))}</dd></div>
    <div><dt>${esc(t('qualityVersion'))}</dt><dd>${esc(ncr.version)}</dd></div>
    <div><dt>${esc(t('qualityCreatedAt'))}</dt><dd>${esc(formatQualityInstant(ncr.createdAt, language))}</dd></div>
    <div><dt>${esc(t('qualityUpdatedAt'))}</dt><dd>${esc(formatQualityInstant(ncr.updatedAt, language))}</dd></div>
  </dl>`);
  if (ncr.title) parts.push(`<h3 class="quality-title">${esc(ncr.title)}</h3>`);
  if (ncr.description) parts.push(`<div class="quality-description">${esc(ncr.description)}</div>`);
  parts.push(`<h3>${esc(t('qualityResponses'))}</h3>${responsesMarkup(ncr, ctx)}`);
  parts.push(`<h3>${esc(t('qualityEvents'))}</h3>${eventsMarkup(ncr, ctx)}`);
  parts.push(`<h3>${esc(t('qualityResolutionEvidence'))}</h3>${evidenceMarkup(ncr, ctx)}`);
  parts.push(`<h3>${esc(t('qualityAttachments'))}</h3>${attachmentsMarkup(ncr, ctx)}`);

  if (!writer && !verifier) {
    parts.push(`<p class="note" role="note">${esc(t('qualityReadOnly'))}</p>`);
  } else {
    if (writer && canEditDraftNcr(ncr)) parts.push(qualityNcrEditFormMarkup(ncr, ctx));
    // An attachment is evidence: it is attached before the act that freezes it.
    if (writer && canUploadNcrAttachment(ncr)) parts.push(attachmentForm(ncr, ctx));
    if (writer && canIssueNcr(ncr)) parts.push(issueForm(ncr, ctx));
    if (writer && canRecordResponse(ncr)) parts.push(responseForm(ncr, ctx));
    // The author of the response under review is told why acceptance is not
    // theirs instead of seeing a control the server would refuse.
    if (verifier && ncr.status === 'response_recorded' && ctx?.userId
      && currentQualityResponse(ncr)?.responseBy === ctx.userId) {
      parts.push(`<p class="note" role="note">${esc(t('qualitySelfAcceptNote'))}</p>`);
    }
    if (verifier && canAcceptResponse(ncr, { userId: ctx?.userId })) parts.push(acceptForm(ncr, ctx));
    if (verifier && canRejectResponse(ncr)) parts.push(rejectForm(ncr, ctx));
    if (verifier && canVerifyResolution(ncr)) parts.push(verifyForm(ncr, ctx));
    if (verifier && needsResolutionEvidence(ncr)) {
      parts.push(`<p class="note" role="note">${esc(t('qualityVerifyEvidenceHint'))}</p>`);
    }
    if (writer && canCloseNcr(ncr)) parts.push(closeForm(ncr, ctx));
    if (writer && canCancelNcr(ncr)) parts.push(cancelForm(ncr, ctx));
  }
  parts.push('</section>');
  return parts.join('');
}
