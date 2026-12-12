// Pure rules and markup for the RFI and correspondence register. No DOM and no
// network: the view passes the translator and the escaper, so the list, the
// detail and the API cannot disagree about what a state means.
//
// The server contract lives in server/correspondence.mjs. A transmission is a
// recorded fact, never a delivery claim: the interface says "record
// transmission" and never "send". The head can be changed only before the first
// transmission, and the snapshot written with a transmission is immutable.

import { formatDateInput } from './domain.mjs';
import { statusGlyphMarkup } from './status-glyphs.mjs';

export const correspondenceWriteRoles = Object.freeze(['owner', 'editor']);
// Matches the server's MAX_LIMIT: past this page the UI says the list is bounded.
export const CORRESPONDENCE_LIST_LIMIT = 500;
export const correspondenceKinds = Object.freeze(['rfi', 'instruction', 'notice', 'letter', 'transmittal']);
export const correspondenceStatuses = Object.freeze(['open', 'answered', 'closed', 'cancelled']);
export const correspondenceDirections = Object.freeze(['outgoing', 'incoming']);
export const correspondenceChannels = Object.freeze(['email', 'pec', 'portal', 'handover', 'post', 'other']);
const TERMINAL = Object.freeze(['closed', 'cancelled']);
const RESPONSE_OPEN = 'open';

// Every key this module renders. The test uses the list to prove both
// languages exist and do not silently fall back to the key itself.
export const correspondenceMessageKeys = Object.freeze([
  'correspondence', 'correspondenceSub', 'correspondenceNew', 'correspondenceEmpty', 'correspondenceEmptyHint',
  'correspondenceRefresh', 'correspondenceCreated', 'correspondenceSaved', 'correspondenceLimitNotice',
  'correspondenceFilterKind', 'correspondenceFilterStatus', 'correspondenceAllKinds', 'correspondenceAllStatuses',
  'correspondenceNumber', 'correspondenceKind', 'correspondenceSubject', 'correspondenceBody',
  'correspondenceDirection', 'correspondenceCounterparty', 'correspondenceStatus', 'correspondenceVersion',
  'correspondenceResponseRequired', 'correspondenceDueDate', 'correspondenceDue', 'correspondenceNoDue',
  'correspondenceDueOverdue', 'correspondenceDueSoon', 'correspondenceYes', 'correspondenceNo',
  'correspondenceCreatedAt', 'correspondenceUpdatedAt',
  'correspondenceKindRfi', 'correspondenceKindInstruction', 'correspondenceKindNotice', 'correspondenceKindLetter',
  'correspondenceKindTransmittal', 'correspondenceKindUnknown',
  'correspondenceStatusOpen', 'correspondenceStatusAnswered', 'correspondenceStatusClosed',
  'correspondenceStatusCancelled', 'correspondenceStatusUnknown',
  'correspondenceDirectionOutgoing', 'correspondenceDirectionIncoming', 'correspondenceDirectionUnknown',
  'correspondenceChannelEmail', 'correspondenceChannelPec', 'correspondenceChannelPortal',
  'correspondenceChannelHandover', 'correspondenceChannelPost', 'correspondenceChannelOther',
  'correspondenceEventRecorded', 'correspondenceEventTransmitted', 'correspondenceEventAnswered',
  'correspondenceEventClosed', 'correspondenceEventCancelled', 'correspondenceEventUnknown',
  'correspondenceRecipients', 'correspondenceNoRecipients', 'correspondenceRecipientKind',
  'correspondenceRecipientName', 'correspondenceRecipientEmail', 'correspondenceRecipientTo',
  'correspondenceRecipientCc', 'correspondenceAddRecipient', 'correspondenceRemoveRecipient',
  'correspondenceDocumentRevision', 'correspondenceDocumentRevisionHint', 'correspondenceAmends',
  'correspondenceItems', 'correspondenceItemsHint', 'correspondenceNoItems',
  'correspondenceRecordTransmission', 'correspondenceTransmitHint', 'correspondenceChannel',
  'correspondenceEffectiveAt', 'correspondenceEffectiveAtHint', 'correspondenceNote',
  'correspondenceAnswer', 'correspondenceClose', 'correspondenceCancel', 'correspondenceCancelHint',
  'correspondenceCancelReasonRequired', 'correspondenceEdit', 'correspondenceEditHint', 'correspondenceSaveEdit',
  'correspondenceEvents', 'correspondenceNoEvents', 'correspondenceSnapshots', 'correspondenceNoSnapshots',
  'correspondenceSnapshotsHint', 'correspondenceSnapshotHash', 'correspondenceAttachments',
  'correspondenceNoAttachments', 'correspondenceAttachmentUpload', 'correspondenceAttachmentHint',
  'correspondenceAttachmentInvalid', 'correspondenceAttachmentDelete', 'correspondenceDownload',
  'correspondenceReadOnly', 'correspondenceConflictReloaded',
  'correspondenceErrorConflict', 'correspondenceErrorLocked', 'correspondenceErrorAlreadyTransmitted',
  'correspondenceErrorInvalidTransition', 'correspondenceErrorNotAnswerable', 'correspondenceErrorItemsRequired',
  'correspondenceErrorRecipientRequired', 'correspondenceErrorRevisionNotIssued',
  'correspondenceErrorNotTransmittal', 'correspondenceErrorNumberExists',
]);

const kindKeys = {
  rfi: 'correspondenceKindRfi',
  instruction: 'correspondenceKindInstruction',
  notice: 'correspondenceKindNotice',
  letter: 'correspondenceKindLetter',
  transmittal: 'correspondenceKindTransmittal',
};
const statusKeys = {
  open: 'correspondenceStatusOpen',
  answered: 'correspondenceStatusAnswered',
  closed: 'correspondenceStatusClosed',
  cancelled: 'correspondenceStatusCancelled',
};
const directionKeys = {
  outgoing: 'correspondenceDirectionOutgoing',
  incoming: 'correspondenceDirectionIncoming',
};
const channelKeys = {
  email: 'correspondenceChannelEmail',
  pec: 'correspondenceChannelPec',
  portal: 'correspondenceChannelPortal',
  handover: 'correspondenceChannelHandover',
  post: 'correspondenceChannelPost',
  other: 'correspondenceChannelOther',
};
const eventKeys = {
  recorded: 'correspondenceEventRecorded',
  transmitted: 'correspondenceEventTransmitted',
  answered: 'correspondenceEventAnswered',
  closed: 'correspondenceEventClosed',
  cancelled: 'correspondenceEventCancelled',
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
    offline: Boolean(ctx.offline),
  };
}

// The demo role is simulated and is not a correspondence author, exactly as on
// the server. Nothing is queued offline, so no write control is offered there.
export function canWrite(role, offline = false) {
  return !offline && correspondenceWriteRoles.includes(role);
}

export function kindLabelKey(kind) {
  return kindKeys[kind] ?? 'correspondenceKindUnknown';
}

export function statusKey(status) {
  return statusKeys[status] ?? 'correspondenceStatusUnknown';
}

export function directionKey(direction) {
  return directionKeys[direction] ?? 'correspondenceDirectionUnknown';
}

export function channelKey(channel) {
  return channelKeys[channel] ?? 'correspondenceChannelOther';
}

export function eventKey(event) {
  return eventKeys[event] ?? 'correspondenceEventUnknown';
}

export function formatCorrespondenceDate(value, language = 'it') {
  if (value == null || value === '') return '—';
  const parsed = new Date(`${String(value).slice(0, 10)}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) return '—';
  return new Intl.DateTimeFormat(language === 'it' ? 'it-IT' : 'en-GB',
    { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(parsed);
}

export function formatCorrespondenceInstant(value, language = 'it') {
  if (value == null || value === '') return '—';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return '—';
  return new Intl.DateTimeFormat(language === 'it' ? 'it-IT' : 'en-GB',
    { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(parsed);
}

export function shortHash(value) {
  return String(value ?? '').slice(0, 12);
}

function normalizeRecipient(row) {
  if (!row) return null;
  return {
    kind: pick(row, 'kind', 'kind', 'to'),
    name: pick(row, 'name', 'name'),
    email: pick(row, 'email', 'email'),
    ordinal: Number(pick(row, 'ordinal', 'ordinal', 0)),
  };
}

function normalizeItem(row) {
  if (!row) return null;
  return {
    id: pick(row, 'id', 'id'),
    documentRevisionId: pick(row, 'documentRevisionId', 'document_revision_id'),
    documentNumber: pick(row, 'documentNumber', 'document_number'),
    revisionLabel: pick(row, 'revisionLabel', 'revision_label'),
  };
}

function normalizeEvent(row) {
  if (!row) return null;
  return {
    id: pick(row, 'id', 'id'),
    event: pick(row, 'event', 'event'),
    channel: pick(row, 'channel', 'channel'),
    actorId: pick(row, 'actorId', 'actor_id'),
    recordedAt: pick(row, 'recordedAt', 'recorded_at'),
    effectiveAt: pick(row, 'effectiveAt', 'effective_at'),
    note: pick(row, 'note', 'note'),
    version: Number(pick(row, 'version', 'version', 0)),
  };
}

function camelObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) =>
    [key.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase()), entry]));
}

function normalizeSnapshot(row) {
  if (!row) return null;
  return {
    id: pick(row, 'id', 'id'),
    eventId: pick(row, 'eventId', 'event_id'),
    content: camelObject(pick(row, 'content', 'content')),
    recipients: (pick(row, 'recipients', 'recipients', []) || []).map(entry => camelObject(entry)),
    attachments: (pick(row, 'attachments', 'attachments', []) || []).map(entry => camelObject(entry)),
    snapshotHash: pick(row, 'snapshotHash', 'snapshot_hash'),
    createdAt: pick(row, 'createdAt', 'created_at'),
    createdBy: pick(row, 'createdBy', 'created_by'),
  };
}

function normalizeAttachment(row) {
  if (!row) return null;
  return {
    id: pick(row, 'id', 'id'),
    filename: pick(row, 'filename', 'filename'),
    mime: pick(row, 'mime', 'mime'),
    size: Number(pick(row, 'size', 'size', 0)),
    sha256: pick(row, 'sha256', 'sha256'),
    createdAt: pick(row, 'createdAt', 'created_at'),
  };
}

// The server flags due rows in the list, but the detail returns the head
// without flags. The same rule is applied here so both views agree.
export function dueFlagFor(row, today = new Date().toISOString().slice(0, 10), dueSoonDays = 7) {
  const responseRequiredValue = pick(row, 'responseRequired', 'response_required', false);
  const required = responseRequiredValue === true || responseRequiredValue === 1;
  if (!required || pick(row, 'status', 'status') !== RESPONSE_OPEN) return { overdue: false, dueSoon: false };
  const due = pick(row, 'dueDate', 'due_date');
  if (!due) return { overdue: false, dueSoon: false };
  const day = String(due).slice(0, 10);
  if (day < today) return { overdue: true, dueSoon: false };
  const horizon = new Date(`${today}T00:00:00.000Z`);
  horizon.setUTCDate(horizon.getUTCDate() + dueSoonDays);
  return { overdue: false, dueSoon: day <= horizon.toISOString().slice(0, 10) };
}

export function normalizeCorrespondence(row) {
  if (!row) return null;
  const responseRequiredValue = pick(row, 'responseRequired', 'response_required', false);
  const computed = dueFlagFor(row);
  const explicitOverdue = pick(row, 'overdue', 'overdue');
  const explicitDueSoon = pick(row, 'dueSoon', 'due_soon');
  return {
    id: pick(row, 'id', 'id'),
    siteId: pick(row, 'siteId', 'site_id'),
    kind: pick(row, 'kind', 'kind', 'letter'),
    number: pick(row, 'number', 'number'),
    displayNumber: pick(row, 'displayNumber', 'display_number'),
    subject: pick(row, 'subject', 'subject'),
    body: pick(row, 'body', 'body'),
    direction: pick(row, 'direction', 'direction'),
    counterparty: pick(row, 'counterparty', 'counterparty'),
    status: pick(row, 'status', 'status', 'open'),
    responseRequired: responseRequiredValue === true || responseRequiredValue === 1,
    dueDate: pick(row, 'dueDate', 'due_date'),
    overdue: typeof explicitOverdue === 'boolean' ? explicitOverdue : computed.overdue,
    dueSoon: typeof explicitDueSoon === 'boolean' ? explicitDueSoon : computed.dueSoon,
    documentRevisionId: pick(row, 'documentRevisionId', 'document_revision_id'),
    amendsCorrespondenceId: pick(row, 'amendsCorrespondenceId', 'amends_correspondence_id'),
    version: Number(pick(row, 'version', 'version', 0)),
    createdAt: pick(row, 'createdAt', 'created_at'),
    createdBy: pick(row, 'createdBy', 'created_by'),
    updatedAt: pick(row, 'updatedAt', 'updated_at'),
    recipients: Array.isArray(row.recipients) ? row.recipients.map(normalizeRecipient).filter(Boolean) : [],
    items: Array.isArray(row.items) ? row.items.map(normalizeItem).filter(Boolean) : [],
    events: Array.isArray(row.events) ? row.events.map(normalizeEvent).filter(Boolean) : [],
    snapshots: Array.isArray(row.snapshots) ? row.snapshots.map(normalizeSnapshot).filter(Boolean) : [],
    attachments: Array.isArray(row.attachments) ? row.attachments.map(normalizeAttachment).filter(Boolean) : [],
  };
}

export function hasTransmission(row) {
  const correspondence = normalizeCorrespondence(row);
  return Boolean(correspondence?.events.some(event => event.event === 'transmitted'));
}

export function isTerminal(row) {
  return TERMINAL.includes(normalizeCorrespondence(row)?.status);
}

// A transmission can be recorded once, and never on a closed or cancelled row.
export function canTransmit(row) {
  const correspondence = normalizeCorrespondence(row);
  return Boolean(correspondence) && !TERMINAL.includes(correspondence.status) && !hasTransmission(correspondence);
}

// Only a row that actually requires an answer, still open, can be answered.
export function canAnswer(row) {
  const correspondence = normalizeCorrespondence(row);
  return Boolean(correspondence) && correspondence.responseRequired && correspondence.status === RESPONSE_OPEN;
}

export function canClose(row) {
  return ['open', 'answered'].includes(normalizeCorrespondence(row)?.status);
}

export function canCancel(row) {
  return ['open', 'answered'].includes(normalizeCorrespondence(row)?.status);
}

// The form action is not the server event name: the server accepts
// answered/closed/cancelled, while the three inline forms are actioned as
// answer/close/cancel. The mapping is explicit so a raw form action is never
// sent as an event.
export const correspondenceEventNames = Object.freeze({
  answer: 'answered',
  close: 'closed',
  cancel: 'cancelled',
});

export function correspondenceEventName(action) {
  return correspondenceEventNames[action] ?? null;
}

// Editing is possible only before the first transmission and outside a terminal
// state: the server refuses with CORRESPONDENCE_LOCKED or ..._ALREADY_TRANSMITTED.
export function canEdit(row) {
  const correspondence = normalizeCorrespondence(row);
  return Boolean(correspondence) && !TERMINAL.includes(correspondence.status) && !hasTransmission(correspondence);
}

export function canSetItems(row) {
  const correspondence = normalizeCorrespondence(row);
  return Boolean(correspondence) && correspondence.kind === 'transmittal' && canEdit(correspondence);
}

// Attachments follow the same lock as the head: upload until transmission,
// delete until close or cancellation.
export function canUploadAttachment(row) {
  return canEdit(row);
}

export function canDeleteAttachment(row) {
  const correspondence = normalizeCorrespondence(row);
  return Boolean(correspondence) && !TERMINAL.includes(correspondence.status);
}

function statusBadgeMarkup(row, ctx) {
  const { t, esc } = context(ctx);
  const status = normalizeCorrespondence(row)?.status ?? 'open';
  return `<span class="badge correspondence-status correspondence-status-${esc(status)}">${statusGlyphMarkup(status)}${esc(t(statusKey(status)))}</span>`;
}

export function dueBadgeMarkup(row, ctx = {}) {
  const { t, esc } = context(ctx);
  const correspondence = normalizeCorrespondence(row);
  if (!correspondence?.overdue && !correspondence?.dueSoon) return '';
  const flag = correspondence.overdue ? 'overdue' : 'dueSoon';
  const key = correspondence.overdue ? 'correspondenceDueOverdue' : 'correspondenceDueSoon';
  return `<span class="badge correspondence-due correspondence-due-${flag}">${statusGlyphMarkup(flag)}${esc(t(key))}</span>`;
}

export function correspondenceRecipientRowMarkup(kind = 'to', ctx = {}) {
  const { t, esc } = context(ctx);
  const options = ['to', 'cc'].map(entry =>
    `<option value="${entry}"${entry === kind ? ' selected' : ''}>${esc(t(entry === 'to'
      ? 'correspondenceRecipientTo' : 'correspondenceRecipientCc'))}</option>`).join('');
  return `<div class="correspondence-recipient" data-correspondence-recipient>
    <label class="field"><span>${esc(t('correspondenceRecipientKind'))}</span>
      <select data-recipient-kind>${options}</select></label>
    <label class="field"><span>${esc(t('correspondenceRecipientName'))}</span>
      <input data-recipient-name maxlength="200" autocomplete="off"></label>
    <label class="field"><span>${esc(t('correspondenceRecipientEmail'))}</span>
      <input data-recipient-email type="email" maxlength="320" autocomplete="off"></label>
    <button type="button" class="text-button" data-command="correspondence-recipient-remove"
      aria-label="${esc(t('correspondenceRemoveRecipient'))}">×</button>
  </div>`;
}

function dateControl(name, value, ctx, id, required = false) {
  const { t, esc, language } = context(ctx);
  return `<input id="${esc(id)}" type="text" data-date-input name="${esc(name)}" inputmode="numeric"
    autocomplete="off" value="${esc(formatDateInput(value, language))}" placeholder="${esc(t('dateFormat'))}"
    ${required ? 'required' : ''} aria-describedby="${esc(id)}-format ${esc(id)}-error">
    <small id="${esc(id)}-format">${esc(t('dateFormatHint'))}</small>
    <small id="${esc(id)}-error" class="date-error" role="alert"></small>`;
}

export function correspondenceFiltersMarkup(filters = {}, ctx = {}) {
  const { t, esc } = context(ctx);
  const kindOptions = [`<option value="">${esc(t('correspondenceAllKinds'))}</option>`]
    .concat(correspondenceKinds.map(kind => `<option value="${esc(kind)}"${filters.kind === kind ? ' selected' : ''}>${esc(t(kindLabelKey(kind)))}</option>`)).join('');
  const statusOptions = [`<option value="">${esc(t('correspondenceAllStatuses'))}</option>`]
    .concat(correspondenceStatuses.map(status => `<option value="${esc(status)}"${filters.status === status ? ' selected' : ''}>${esc(t(statusKey(status)))}</option>`)).join('');
  return `<div class="correspondence-toolbar">
    <label class="field correspondence-filter"><span>${esc(t('correspondenceFilterKind'))}</span>
      <select data-correspondence-filter="kind">${kindOptions}</select></label>
    <label class="field correspondence-filter"><span>${esc(t('correspondenceFilterStatus'))}</span>
      <select data-correspondence-filter="status">${statusOptions}</select></label>
  </div>`;
}

// One list row: number, kind, subject, direction, counterparty, state and the
// due flag. Every user value is escaped, including the hostile ones, and every
// cell keeps its column label for the phone card layout.
export function correspondenceRow(row, ctx = {}) {
  const { t, esc } = context(ctx);
  const correspondence = normalizeCorrespondence(row);
  if (!correspondence) return '';
  const number = correspondence.displayNumber || correspondence.number || '';
  return `<tr class="correspondence-row" data-correspondence-id="${esc(correspondence.id)}">
    <td data-label="${esc(t('correspondenceNumber'))}"><button type="button" data-command="correspondence-open" data-id="${esc(correspondence.id)}">${esc(number || '—')}</button></td>
    <td data-label="${esc(t('correspondenceKind'))}">${esc(t(kindLabelKey(correspondence.kind)))}</td>
    <td data-label="${esc(t('correspondenceSubject'))}">${esc(correspondence.subject || '—')}</td>
    <td data-label="${esc(t('correspondenceDirection'))}">${esc(t(directionKey(correspondence.direction)))}</td>
    <td data-label="${esc(t('correspondenceCounterparty'))}">${esc(correspondence.counterparty || '—')}</td>
    <td data-label="${esc(t('correspondenceStatus'))}">${statusBadgeMarkup(correspondence, ctx)}</td>
    <td data-label="${esc(t('correspondenceDue'))}">${dueBadgeMarkup(correspondence, ctx)}</td>
  </tr>`;
}

export function correspondenceListMarkup(rows, ctx = {}) {
  const { t, esc } = context(ctx);
  const list = Array.isArray(rows) ? rows.map(normalizeCorrespondence).filter(Boolean) : [];
  if (!list.length) {
    return `<div class="empty"><strong>${esc(t('correspondenceEmpty'))}</strong>${esc(t('correspondenceEmptyHint'))}</div>`;
  }
  // The server returns a bounded page (500). Say so instead of presenting a
  // partial register as complete.
  const limitNotice = list.length >= CORRESPONDENCE_LIST_LIMIT
    ? `<p class="note correspondence-limit" role="status">${esc(fill(t('correspondenceLimitNotice'), { count: CORRESPONDENCE_LIST_LIMIT }))}</p>` : '';
  return `${limitNotice}<div class="table-scroll mobile-card-wrap"><table class="correspondence-table mobile-card-table">
    <thead><tr>
      <th scope="col">${esc(t('correspondenceNumber'))}</th>
      <th scope="col">${esc(t('correspondenceKind'))}</th>
      <th scope="col">${esc(t('correspondenceSubject'))}</th>
      <th scope="col">${esc(t('correspondenceDirection'))}</th>
      <th scope="col">${esc(t('correspondenceCounterparty'))}</th>
      <th scope="col">${esc(t('correspondenceStatus'))}</th>
      <th scope="col">${esc(t('correspondenceDue'))}</th>
    </tr></thead>
    <tbody>${list.map(correspondence => correspondenceRow(correspondence, ctx)).join('')}</tbody>
  </table></div>`;
}

function recipientsMarkup(correspondence, ctx) {
  const { t, esc } = context(ctx);
  if (!correspondence.recipients.length) return `<p class="note">${esc(t('correspondenceNoRecipients'))}</p>`;
  return `<ul class="correspondence-recipients">${correspondence.recipients.map(recipient =>
    `<li><span class="badge">${esc(t(recipient.kind === 'cc'
      ? 'correspondenceRecipientCc' : 'correspondenceRecipientTo'))}</span>
      <strong>${esc(recipient.name || '—')}</strong>
      ${recipient.email ? `<span class="note">${esc(recipient.email)}</span>` : ''}</li>`).join('')}</ul>`;
}

function itemsMarkup(correspondence, ctx) {
  const { t, esc } = context(ctx);
  if (!correspondence.items.length) return `<p class="note">${esc(t('correspondenceNoItems'))}</p>`;
  return `<ul class="correspondence-items">${correspondence.items.map(item =>
    `<li><strong>${esc(item.documentNumber || '—')}</strong>
      <span>${esc(item.revisionLabel || '—')}</span>
      <span class="note">${esc(item.documentRevisionId)}</span></li>`).join('')}</ul>`;
}

function eventsMarkup(correspondence, ctx) {
  const { t, esc, language } = context(ctx);
  if (!correspondence.events.length) return `<p class="note">${esc(t('correspondenceNoEvents'))}</p>`;
  return `<ol class="correspondence-timeline">${correspondence.events.map(event =>
    `<li class="correspondence-event" data-event="${esc(event.event)}">
      <div class="correspondence-event-head"><strong>${esc(t(eventKey(event.event)))}</strong>
        <time datetime="${esc(event.recordedAt || '')}">${esc(formatCorrespondenceInstant(event.recordedAt, language))}</time></div>
      ${event.channel ? `<div class="note">${esc(t('correspondenceChannel'))}: ${esc(t(channelKey(event.channel)))}</div>` : ''}
      ${event.effectiveAt ? `<div class="note">${esc(t('correspondenceEffectiveAt'))}: ${esc(formatCorrespondenceInstant(event.effectiveAt, language))}</div>` : ''}
      ${event.note ? `<p class="correspondence-event-note">${esc(event.note)}</p>` : ''}
    </li>`).join('')}</ol>`;
}

function snapshotsMarkup(correspondence, ctx) {
  const { t, esc, language } = context(ctx);
  if (!correspondence.snapshots.length) return `<p class="note">${esc(t('correspondenceNoSnapshots'))}</p>`;
  return `<ul class="correspondence-snapshots">${correspondence.snapshots.map(snapshot =>
    `<li><time datetime="${esc(snapshot.createdAt || '')}">${esc(formatCorrespondenceInstant(snapshot.createdAt, language))}</time>
      <span class="note">${esc(t('correspondenceSnapshotHash'))}: <code>${esc(shortHash(snapshot.snapshotHash))}</code></span></li>`).join('')}</ul>`;
}

function attachmentsMarkup(correspondence, ctx) {
  const { t, esc, role, offline } = context(ctx);
  const writer = canWrite(role, offline);
  const deletable = writer && canDeleteAttachment(correspondence);
  if (!correspondence.attachments.length) return `<p class="note">${esc(t('correspondenceNoAttachments'))}</p>`;
  return `<ul class="correspondence-attachments">${correspondence.attachments.map(file =>
    `<li><span class="correspondence-file">${esc(file.filename || '—')}</span>
      <button type="button" data-command="correspondence-attachment-download"
        data-correspondence="${esc(correspondence.id)}" data-attachment="${esc(file.id)}"
        data-filename="${esc(file.filename || 'attachment')}">${esc(t('correspondenceDownload'))}</button>
      ${deletable ? `<button type="button" class="danger" data-command="correspondence-attachment-delete"
        data-correspondence="${esc(correspondence.id)}" data-attachment="${esc(file.id)}"
        data-filename="${esc(file.filename || 'attachment')}">${esc(t('correspondenceAttachmentDelete'))}</button>` : ''}
    </li>`).join('')}</ul>`;
}

function editForm(correspondence, ctx) {
  const { t, esc } = context(ctx);
  return `<form class="correspondence-form" data-correspondence-form="edit"
    data-correspondence="${esc(correspondence.id)}" data-version="${esc(correspondence.version)}">
    <div class="form-error" role="alert" tabindex="-1" hidden></div>
    <h4>${esc(t('correspondenceEdit'))}</h4>
    <div class="form-grid">
      <label class="field"><span>${esc(t('correspondenceSubject'))}</span>
        <input name="subject" required maxlength="500" value="${esc(correspondence.subject || '')}"></label>
      <label class="field"><span>${esc(t('correspondenceCounterparty'))}</span>
        <input name="counterparty" required maxlength="300" value="${esc(correspondence.counterparty || '')}"></label>
      <label class="field"><span>${esc(t('correspondenceDueDate'))} <small>(${esc(t('optional'))})</small></span>
        ${dateControl('dueDate', correspondence.dueDate, ctx, 'correspondence-edit-due-date')}</label>
      <label class="field full"><span>${esc(t('correspondenceBody'))} <small>(${esc(t('optional'))})</small></span>
        <textarea name="body" rows="3" maxlength="20000">${esc(correspondence.body || '')}</textarea></label>
      <label class="field checkbox"><span>${esc(t('correspondenceResponseRequired'))}</span>
        <input type="checkbox" name="responseRequired"${correspondence.responseRequired ? ' checked' : ''}></label>
    </div>
    <p class="note">${esc(t('correspondenceEditHint'))}</p>
    <div class="form-actions"><button type="submit" class="primary">${esc(t('correspondenceSaveEdit'))}</button></div>
  </form>`;
}

function transmitForm(correspondence, ctx) {
  const { t, esc } = context(ctx);
  const channels = correspondenceChannels.map(channel =>
    `<option value="${esc(channel)}">${esc(t(channelKey(channel)))}</option>`).join('');
  return `<form class="correspondence-form" data-correspondence-form="transmit"
    data-correspondence="${esc(correspondence.id)}" data-version="${esc(correspondence.version)}">
    <div class="form-error" role="alert" tabindex="-1" hidden></div>
    <h4>${esc(t('correspondenceRecordTransmission'))}</h4>
    <div class="form-grid">
      <label class="field"><span>${esc(t('correspondenceChannel'))}</span>
        <select name="channel" required>${channels}</select></label>
      <label class="field"><span>${esc(t('correspondenceEffectiveAt'))} <small>(${esc(t('optional'))})</small></span>
        <input name="effectiveAt" maxlength="40" autocomplete="off" placeholder="2026-01-31T09:30+01:00">
        <small>${esc(t('correspondenceEffectiveAtHint'))}</small></label>
      <label class="field full"><span>${esc(t('correspondenceNote'))} <small>(${esc(t('optional'))})</small></span>
        <textarea name="note" rows="2" maxlength="2000"></textarea></label>
    </div>
    <p class="note">${esc(t('correspondenceTransmitHint'))}</p>
    <div class="form-actions"><button type="submit" class="primary">${esc(t('correspondenceRecordTransmission'))}</button></div>
  </form>`;
}

function eventForm(correspondence, kind, labelKey, ctx, { noteRequired = false } = {}) {
  const { t, esc } = context(ctx);
  return `<form class="correspondence-form correspondence-inline-form" data-correspondence-form="${esc(kind)}"
    data-correspondence="${esc(correspondence.id)}" data-version="${esc(correspondence.version)}">
    <div class="form-error" role="alert" tabindex="-1" hidden></div>
    <label class="field"><span>${esc(t('correspondenceNote'))}${noteRequired ? '' : ` <small>(${esc(t('optional'))})</small>`}</span>
      <input name="note" maxlength="2000" ${noteRequired ? 'required minlength="3"' : ''}></label>
    ${kind === 'cancel' ? `<p class="note">${esc(t('correspondenceCancelHint'))}</p>` : ''}
    <div class="form-actions"><button type="submit" class="${kind === 'cancel' ? 'danger' : 'primary'}">${esc(t(labelKey))}</button></div>
  </form>`;
}

function itemsForm(correspondence, ctx) {
  const { t, esc } = context(ctx);
  return `<form class="correspondence-form" data-correspondence-form="items"
    data-correspondence="${esc(correspondence.id)}" data-version="${esc(correspondence.version)}">
    <div class="form-error" role="alert" tabindex="-1" hidden></div>
    <h4>${esc(t('correspondenceItems'))}</h4>
    <label class="field full"><span>${esc(t('correspondenceItems'))}</span>
      <textarea name="documentRevisionIds" rows="2" autocomplete="off"
        >${esc(correspondence.items.map(item => item.documentRevisionId).join('\n'))}</textarea>
      <small>${esc(t('correspondenceItemsHint'))}</small></label>
    <div class="form-actions"><button type="submit" class="primary">${esc(t('correspondenceItems'))}</button></div>
  </form>`;
}

function attachmentForm(correspondence, ctx) {
  const { t, esc } = context(ctx);
  return `<form class="correspondence-form correspondence-inline-form" data-correspondence-form="attachment"
    data-correspondence="${esc(correspondence.id)}">
    <div class="form-error" role="alert" tabindex="-1" hidden></div>
    <label class="field"><span>${esc(t('correspondenceAttachmentUpload'))}</span>
      <input type="file" name="file" required>
      <small>${esc(t('correspondenceAttachmentHint'))}</small></label>
    <div class="form-actions"><button type="submit" class="primary">${esc(t('correspondenceAttachmentUpload'))}</button></div>
  </form>`;
}

export function correspondenceCreateFormMarkup(ctx = {}) {
  const { t, esc } = context(ctx);
  const kinds = correspondenceKinds.map(kind =>
    `<option value="${esc(kind)}">${esc(t(kindLabelKey(kind)))}</option>`).join('');
  const directions = correspondenceDirections.map(direction =>
    `<option value="${esc(direction)}">${esc(t(directionKey(direction)))}</option>`).join('');
  return `<form id="correspondence-create-form" data-correspondence-form="create">
    <div class="form-error" role="alert" tabindex="-1" hidden></div>
    <div class="form-grid">
      <label class="field"><span>${esc(t('correspondenceKind'))}</span>
        <select name="kind" required>${kinds}</select></label>
      <label class="field"><span>${esc(t('correspondenceNumber'))}</span>
        <input name="number" required maxlength="120" autocomplete="off"></label>
      <label class="field full"><span>${esc(t('correspondenceSubject'))}</span>
        <input name="subject" required maxlength="500"></label>
      <label class="field"><span>${esc(t('correspondenceDirection'))}</span>
        <select name="direction" required>${directions}</select></label>
      <label class="field"><span>${esc(t('correspondenceCounterparty'))}</span>
        <input name="counterparty" required maxlength="300"></label>
      <label class="field"><span>${esc(t('correspondenceDueDate'))} <small>(${esc(t('optional'))})</small></span>
        ${dateControl('dueDate', '', ctx, 'correspondence-due-date')}</label>
      <label class="field checkbox"><span>${esc(t('correspondenceResponseRequired'))}</span>
        <input type="checkbox" name="responseRequired"></label>
      <label class="field full"><span>${esc(t('correspondenceBody'))} <small>(${esc(t('optional'))})</small></span>
        <textarea name="body" rows="3" maxlength="20000"></textarea></label>
      <label class="field full"><span>${esc(t('correspondenceDocumentRevision'))} <small>(${esc(t('optional'))})</small></span>
        <input name="documentRevisionId" maxlength="36" autocomplete="off">
        <small>${esc(t('correspondenceDocumentRevisionHint'))}</small></label>
    </div>
    <h4>${esc(t('correspondenceRecipients'))}</h4>
    <div data-correspondence-recipients>
      ${correspondenceRecipientRowMarkup('to', ctx)}
      ${correspondenceRecipientRowMarkup('cc', ctx)}
    </div>
    <button type="button" data-command="correspondence-recipient-add">${esc(t('correspondenceAddRecipient'))}</button>
    <label class="field full"><span>${esc(t('correspondenceItems'))} <small>(${esc(t('optional'))})</small></span>
      <textarea name="documentRevisionIds" rows="2" autocomplete="off"></textarea>
      <small>${esc(t('correspondenceItemsHint'))}</small></label>
    <div class="form-actions"><button type="button" data-command="close-modal">${esc(t('cancel'))}</button>
      <button type="submit" class="primary">${esc(t('save'))}</button></div>
  </form>`;
}

// The modal body for one correspondence. Recipients, items, events as a
// timeline, snapshots and attachments are all read from the detail response.
export function correspondenceDetailMarkup(row, ctx = {}) {
  const { t, esc, language, role, offline } = context(ctx);
  const correspondence = normalizeCorrespondence(row);
  if (!correspondence) return '';
  const writer = canWrite(role, offline);
  const parts = [`<section class="correspondence-detail" data-correspondence-id="${esc(correspondence.id)}">`];
  parts.push(`<dl class="detail-grid correspondence-meta">
    <div><dt>${esc(t('correspondenceKind'))}</dt><dd>${esc(t(kindLabelKey(correspondence.kind)))}</dd></div>
    <div><dt>${esc(t('correspondenceNumber'))}</dt><dd>${esc(correspondence.displayNumber || correspondence.number || '—')}</dd></div>
    <div><dt>${esc(t('correspondenceDirection'))}</dt><dd>${esc(t(directionKey(correspondence.direction)))}</dd></div>
    <div><dt>${esc(t('correspondenceCounterparty'))}</dt><dd>${esc(correspondence.counterparty || '—')}</dd></div>
    <div><dt>${esc(t('correspondenceStatus'))}</dt><dd>${statusBadgeMarkup(correspondence, ctx)}</dd></div>
    <div><dt>${esc(t('correspondenceDueDate'))}</dt><dd>${correspondence.dueDate
      ? esc(formatCorrespondenceDate(correspondence.dueDate, language)) : esc(t('correspondenceNoDue'))}
      ${dueBadgeMarkup(correspondence, ctx)}</dd></div>
    <div><dt>${esc(t('correspondenceResponseRequired'))}</dt><dd>${esc(t(correspondence.responseRequired
      ? 'correspondenceYes' : 'correspondenceNo'))}</dd></div>
    <div><dt>${esc(t('correspondenceVersion'))}</dt><dd>${esc(correspondence.version)}</dd></div>
    <div><dt>${esc(t('correspondenceCreatedAt'))}</dt><dd>${esc(formatCorrespondenceInstant(correspondence.createdAt, language))}</dd></div>
    <div><dt>${esc(t('correspondenceUpdatedAt'))}</dt><dd>${esc(formatCorrespondenceInstant(correspondence.updatedAt, language))}</dd></div>
  </dl>`);
  if (correspondence.subject) {
    parts.push(`<h3 class="correspondence-subject">${esc(correspondence.subject)}</h3>`);
  }
  if (correspondence.body) {
    parts.push(`<div class="correspondence-body">${esc(correspondence.body)}</div>`);
  }
  if (correspondence.documentRevisionId) {
    parts.push(`<p class="note">${esc(t('correspondenceDocumentRevision'))}: <code>${esc(correspondence.documentRevisionId)}</code></p>`);
  }
  if (correspondence.amendsCorrespondenceId) {
    parts.push(`<p class="note">${esc(t('correspondenceAmends'))}: <code>${esc(correspondence.amendsCorrespondenceId)}</code></p>`);
  }
  parts.push(`<h3>${esc(t('correspondenceRecipients'))}</h3>${recipientsMarkup(correspondence, ctx)}`);
  if (correspondence.kind === 'transmittal' || correspondence.items.length) {
    parts.push(`<h3>${esc(t('correspondenceItems'))}</h3>${itemsMarkup(correspondence, ctx)}`);
  }
  parts.push(`<h3>${esc(t('correspondenceEvents'))}</h3>${eventsMarkup(correspondence, ctx)}`);
  parts.push(`<h3>${esc(t('correspondenceSnapshots'))}</h3>
    <p class="note">${esc(t('correspondenceSnapshotsHint'))}</p>${snapshotsMarkup(correspondence, ctx)}`);
  parts.push(`<h3>${esc(t('correspondenceAttachments'))}</h3>${attachmentsMarkup(correspondence, ctx)}`);

  if (!writer) {
    parts.push(`<p class="note" role="note">${esc(t('correspondenceReadOnly'))}</p>`);
  } else {
    if (canEdit(correspondence)) {
      parts.push(editForm(correspondence, ctx));
      if (canSetItems(correspondence)) parts.push(itemsForm(correspondence, ctx));
      parts.push(attachmentForm(correspondence, ctx));
    }
    if (canTransmit(correspondence)) parts.push(transmitForm(correspondence, ctx));
    if (canAnswer(correspondence)) parts.push(eventForm(correspondence, 'answer', 'correspondenceAnswer', ctx));
    if (canClose(correspondence)) parts.push(eventForm(correspondence, 'close', 'correspondenceClose', ctx));
    if (canCancel(correspondence)) {
      parts.push(eventForm(correspondence, 'cancel', 'correspondenceCancel', ctx, { noteRequired: true }));
    }
  }
  parts.push('</section>');
  return parts.join('');
}
