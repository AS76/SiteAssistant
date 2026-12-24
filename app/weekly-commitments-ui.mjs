// Pure rules and markup for the weekly commitments lookahead, including the
// slice B action matrix and forms. The shell supplies translation, escaping
// and the loaded data. This module never touches the DOM, network or storage
// and never predicts a server capability beyond the published contract.

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const LOOKAHEAD_WEEKS = 4;
export const WEEKLY_LOOKAHEAD_MIN = 3;
export const WEEKLY_LOOKAHEAD_MAX = 6;
export const WEEKLY_LIST_LIMIT = 500;
export const WEEKLY_STATUSES = Object.freeze(['proposto', 'preso', 'mantenuto', 'mancato', 'annullato']);
export const WEEKLY_REASON_CODES = Object.freeze([
  'predecessor_incomplete', 'materials', 'equipment', 'crew_availability',
  'access_permit', 'decision_information', 'interference', 'environmental',
  'priority_change', 'insufficient_confirmation', 'to_determine', 'other',
]);
export const WEEKLY_CONFIRMATION_FORMS = Object.freeze(['structured_confirmation', 'diary_entry', 'attachment']);
export const WEEKLY_PROPOSE_ROLES = Object.freeze(['owner', 'editor', 'demo_user']);
export const WEEKLY_PUBLISH_ROLES = Object.freeze(['owner', 'editor']);
export const WEEKLY_VERIFY_ROLES = Object.freeze(['owner', 'verifier']);
export const WEEKLY_TRANSCRIBE_ROLES = Object.freeze(['owner', 'editor', 'demo_user']);
export const WEEKLY_ACTIONS = Object.freeze(['take', 'mantenuto', 'mancato', 'annullato']);
export const WEEKLY_NOTE_REQUIRED_REASONS = Object.freeze(['other', 'to_determine']);

// ---------------------------------------------------------------------------
// Date helpers (weeks start on Monday, the rule of server/operational-day.mjs)
// ---------------------------------------------------------------------------

export function weekStart(day) {
  const date = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return day;
  const offset = (date.getUTCDay() + 6) % 7;
  date.setUTCDate(date.getUTCDate() - offset);
  return date.toISOString().slice(0, 10);
}

export function addDays(day, days) {
  const date = new Date(`${day}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) return day;
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function weeksBetween(from, to) {
  if (!from || !to) return 0;
  const a = Date.parse(from), b = Date.parse(to);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.round((b - a) / (7 * 86_400_000));
}

// An instant is shown the way the rest of the interface shows one (day, short
// month, year, hour and minute), in the time zone of the site when the shell
// supplies it. The raw value never becomes visible text: the caller keeps it in
// the attributes of the element, and an unparsable value is reported as
// unavailable instead of being printed as it arrived.
export function weeklyInstantLabel(value, { language = 'it', timeZone } = {}) {
  if (value == null || value === '') return '—';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return '—';
  const locale = language === 'it' ? 'it-IT' : 'en-GB';
  const options = { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' };
  try {
    return new Intl.DateTimeFormat(locale, timeZone ? { ...options, timeZone } : options).format(parsed);
  } catch (error) {
    // An unknown zone name is a configuration mistake, not a reason to fail.
    if (!(error instanceof RangeError)) throw error;
    return new Intl.DateTimeFormat(locale, options).format(parsed);
  }
}

// ---------------------------------------------------------------------------
// Label keys
// ---------------------------------------------------------------------------

const statusKeys = Object.freeze({
  proposto: 'weeklyStatusProposto', preso: 'weeklyStatusPreso', mantenuto: 'weeklyStatusMantenuto',
  mancato: 'weeklyStatusMancato', annullato: 'weeklyStatusAnnullato',
});
const reasonKeys = Object.freeze(Object.fromEntries(WEEKLY_REASON_CODES.map(code => [code, `weeklyReason_${code}`])));
const formKeys = Object.freeze({
  structured_confirmation: 'weeklyFormStructuredConfirmation', diary_entry: 'weeklyFormDiaryEntry',
  attachment: 'weeklyFormAttachment',
});
const eventKeys = Object.freeze({
  proposed: 'weeklyEventProposed', taken: 'weeklyEventTaken', kept: 'weeklyEventKept',
  missed: 'weeklyEventMissed', cancelled: 'weeklyEventCancelled', published: 'weeklyEventPublished',
});

export const weeklyStatusKey = status => statusKeys[status] ?? 'weeklyStatusUnknown';
export const weeklyReasonKey = code => reasonKeys[code] ?? 'weeklyReasonOther';
export const weeklyFormKey = form => formKeys[form] ?? 'weeklyFormAttachment';
export const weeklyEventKey = action => eventKeys[action] ?? 'weeklyEventPublished';

// ---------------------------------------------------------------------------
// Normalizers (snake_case wire rows or camelCase client rows)
// ---------------------------------------------------------------------------

const pick = (row, camel, snake, fallback = null) => row?.[camel] ?? row?.[snake] ?? fallback;

export function normalizeCommitmentEvent(row) {
  if (!row) return null;
  return {
    id: pick(row, 'id', 'id'),
    action: pick(row, 'action', 'action'),
    fromStatus: pick(row, 'fromStatus', 'from_status'),
    toStatus: pick(row, 'toStatus', 'to_status'),
    actorId: pick(row, 'actorId', 'actor_id'),
    recordedById: pick(row, 'recordedById', 'recorded_by_id'),
    at: pick(row, 'at', 'at'),
    reasonCode: pick(row, 'reasonCode', 'reason_code'),
    reasonNote: pick(row, 'reasonNote', 'reason_note'),
    source: pick(row, 'source', 'source'),
  };
}

export function normalizeCommitment(row) {
  if (!row) return null;
  return {
    id: pick(row, 'id', 'id'),
    siteId: pick(row, 'siteId', 'site_id'),
    taskId: pick(row, 'taskId', 'task_id'),
    supersedesId: pick(row, 'supersedesId', 'supersedes_id'),
    proposedById: pick(row, 'proposedById', 'proposed_by_id'),
    takenById: pick(row, 'takenById', 'taken_by_id'),
    recordedById: pick(row, 'recordedById', 'recorded_by_id'),
    responsibleKind: pick(row, 'responsibleKind', 'responsible_kind'),
    responsibleName: pick(row, 'responsibleName', 'responsible_name'),
    result: pick(row, 'result', 'result'),
    criterion: pick(row, 'criterion', 'criterion'),
    confirmationForm: pick(row, 'confirmationForm', 'confirmation_form'),
    promisedDay: pick(row, 'promisedDay', 'promised_day'),
    takenAt: pick(row, 'takenAt', 'taken_at'),
    status: pick(row, 'status', 'status') ?? 'proposto',
    statusReasonCode: pick(row, 'statusReasonCode', 'status_reason_code'),
    statusReasonNote: pick(row, 'statusReasonNote', 'status_reason_note'),
    closedById: pick(row, 'closedById', 'closed_by_id'),
    closedAt: pick(row, 'closedAt', 'closed_at'),
    confirmedById: pick(row, 'confirmedById', 'confirmed_by_id'),
    confirmedAt: pick(row, 'confirmedAt', 'confirmed_at'),
    confirmationSource: pick(row, 'confirmationSource', 'confirmation_source'),
    confirmationAdmissible: pick(row, 'confirmationAdmissible', 'confirmation_admissible'),
    version: pick(row, 'version', 'version', 0),
    createdAt: pick(row, 'createdAt', 'created_at'),
    updatedAt: pick(row, 'updatedAt', 'updated_at'),
    deadlineAt: pick(row, 'deadlineAt', 'deadline_at'),
    taskTitle: pick(row, 'taskTitle', 'task_title'),
    taskStatus: pick(row, 'taskStatus', 'task_status'),
    taskCompany: pick(row, 'taskCompany', 'task_company'),
    events: Array.isArray(row?.events) ? row.events.map(normalizeCommitmentEvent).filter(Boolean) : [],
  };
}

const emptyPpc = () => ({
  published: false, status: 'no_plan', consolidated: false, applicable: false,
  numerator: 0, denominator: 0, percentage: null, open_outcomes: 0, cancellations: [],
  added_after_publication: { total: 0, open: 0, kept: 0 }, provisional: false,
  snapshot_id: null, version: null, published_at: null,
});

export function normalizeWeekPpc(row) {
  if (!row) return emptyPpc();
  const pickValue = (snake, camel) => row[snake] ?? row[camel];
  const added = pickValue('added_after_publication', 'addedAfterPublication');
  return {
    published: Boolean(row.published),
    status: row.status ?? (row.applicable ? 'consolidated' : 'no_plan'),
    consolidated: Boolean(row.consolidated),
    applicable: Boolean(row.applicable),
    numerator: Number(row.numerator ?? 0),
    denominator: Number(row.denominator ?? 0),
    percentage: row.percentage ?? null,
    open_outcomes: Number(pickValue('open_outcomes', 'openOutcomes') ?? 0),
    cancellations: Array.isArray(row.cancellations) ? row.cancellations : [],
    added_after_publication: added
      ? { total: Number(added.total ?? 0),
        open: Number(added.open ?? 0),
        kept: Number(added.kept ?? 0) }
      : { total: 0, open: 0, kept: 0 },
    provisional: Boolean(row.provisional),
    snapshot_id: pickValue('snapshot_id', 'snapshotId') ?? null,
    version: row.version ?? null,
    published_at: pickValue('published_at', 'publishedAt') ?? null,
  };
}

export function weeklyPpcStatusKey(ppc) {
  const status = normalizeWeekPpc(ppc).status;
  if (status === 'no_plan') return 'weeklyPpcNoPlan';
  if (status === 'not_applicable') return 'weeklyPpcNotApplicable';
  if (status === 'provisional') return 'weeklyPpcProvisional';
  if (status === 'consolidated') return 'weeklyPpcConsolidated';
  return 'weeklyPpcUnknown';
}

// ---------------------------------------------------------------------------
// Capability predicates and the per-role action matrix (mirrors the server)
// ---------------------------------------------------------------------------

export const weeklyCanPropose = (role, offline = false) => !offline && WEEKLY_PROPOSE_ROLES.includes(role);
export const weeklyCanPublish = (role, offline = false) => !offline && WEEKLY_PUBLISH_ROLES.includes(role);
export const weeklyCanVerify = (role, offline = false) => !offline && WEEKLY_VERIFY_ROLES.includes(role);

// The UI matrix follows docs/weekly-commitment-cycle.md section 6 and the
// server rules, but the server stays the authority:
// - any non-viewer member may take a proposal for themselves; an editor,
//   owner or demo_user may transcribe for another non-viewer member;
// - a proposal is cancelled by its author or by an editor-family role;
// - a taken promise is closed/cancelled only by owner or verifier;
// - whoever took the promise never sees a kept/missed closure, even when the
//   role would otherwise allow it (the server rejects kept with that rule).
export function weeklyActions(row, { role, userId, offline = false } = {}) {
  const item = normalizeCommitment(row);
  if (!item || offline) return [];
  const actions = [];
  const member = Boolean(role) && role !== 'viewer';
  const transcriber = WEEKLY_TRANSCRIBE_ROLES.includes(role);
  const verifier = WEEKLY_VERIFY_ROLES.includes(role);
  const taker = Boolean(userId && item.takenById && item.takenById === userId);
  if (item.status === 'proposto') {
    if (member) actions.push('take');
    if (transcriber || (userId && item.proposedById === userId)) actions.push('annullato');
  } else if (item.status === 'preso') {
    if (verifier) {
      if (!taker) actions.push('mantenuto', 'mancato');
      actions.push('annullato');
    }
  }
  return actions;
}

// The instant typed in the browser (datetime-local, no offset) is converted
// to an ISO instant with Z. An already explicit offset is normalized through
// Date so the wire always receives a valid ISO instant.
export function weeklyInstantIso(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : '';
}

// Every i18n key the module (and its view) may need.
export const weeklyMessageKeys = Object.freeze([
  'lookahead', 'lookaheadSub', 'lookaheadReload', 'lookaheadBack',
  'weeklyStatusProposto', 'weeklyStatusPreso', 'weeklyStatusMantenuto',
  'weeklyStatusMancato', 'weeklyStatusAnnullato', 'weeklyStatusUnknown',
  'weeklyReason_predecessor_incomplete', 'weeklyReason_materials', 'weeklyReason_equipment',
  'weeklyReason_crew_availability', 'weeklyReason_access_permit', 'weeklyReason_decision_information',
  'weeklyReason_interference', 'weeklyReason_environmental', 'weeklyReason_priority_change',
  'weeklyReason_insufficient_confirmation', 'weeklyReason_to_determine', 'weeklyReason_other',
  'weeklyReasonOther',
  'weeklyFormStructuredConfirmation', 'weeklyFormDiaryEntry', 'weeklyFormAttachment',
  'weeklyEventProposed', 'weeklyEventTaken', 'weeklyEventKept', 'weeklyEventMissed',
  'weeklyEventCancelled', 'weeklyEventPublished',
  'weeklyPpcNoPlan', 'weeklyPpcNotApplicable', 'weeklyPpcProvisional', 'weeklyPpcConsolidated',
  'weeklyPpcUnknown',
  'weeklyListEmpty', 'weeklyListEmptyHint', 'weeklyPromisedDay', 'weeklyDeadline',
  'weeklyResponsible', 'weeklyTaskStatus', 'weeklyCriterion', 'weeklyResult',
  'weeklyNoEvents', 'weeklyTimeline', 'weeklyOpenOutcomes', 'weeklyCancellations',
  'weeklyAddedAfterPublication', 'weeklySnapshotPublished', 'weeklyWeekPrev', 'weeklyWeekNext',
  'weeklyErrorValid', 'weeklyErrorForbidden', 'weeklyErrorModuleForbidden', 'weeklyErrorTaskNotFound',
  'weeklyErrorTaskNotPersistent', 'weeklyErrorCommitmentNotFound', 'weeklyErrorCommitmentConflict',
  'weeklyErrorVerifierNotAvailable', 'weeklyErrorNotYetMissed', 'weeklyErrorConfirmationFormLocked',
  'weeklyErrorConfirmationNotAdmissible', 'weeklyErrorConfirmationInFuture',
  'weeklyErrorConfirmationLate', 'weeklyErrorWeekAlreadyPublished', 'weeklyErrorWeekOutcomesOpen',
  'weeklyErrorTakeNotMember',
  'weeklyNew', 'weeklyPublish', 'weeklyPublished', 'weeklyCreated', 'weeklySaved',
  'weeklyActionTake', 'weeklyActionMantenuto', 'weeklyActionMancato', 'weeklyActionAnnullato',
  'weeklyCreateHint', 'weeklyTakeHint', 'weeklyTakeTranscribeHint', 'weeklyTakeResponsibleHint',
  'weeklyOutcomeKeptHint', 'weeklyOutcomeMissedHint', 'weeklyOutcomeCancelHint',
  'weeklyTask', 'weeklyChooseTask', 'weeklyResponsibleName', 'weeklyChooseResponsible',
  'weeklyKindCrew', 'weeklyKindCompany', 'weeklyTaker', 'weeklyTakerSelf',
  'weeklyConfirmationForm', 'weeklyConfirmationFormFixed',
  'weeklyConfirmer', 'weeklyChooseConfirmer', 'weeklyConfirmerHint', 'weeklyNoConfirmer',
  'weeklyConfirmedAt', 'weeklyConfirmedAtHint', 'weeklyConfirmationSource',
  'weeklyReasonCode', 'weeklyChooseReason', 'weeklyReasonNote', 'weeklyReasonNoteRequired',
  'weeklyTakerBlocked', 'weeklyReadOnly', 'weeklyOpenTaken', 'weeklyConflictReloaded',
  'loading', 'coreOnlineOnly', 'coreOnlineHint', 'coreUnknown', 'invalidData', 'forbidden', 'apiError',
]);

// ---------------------------------------------------------------------------
// Context and escaping (the shell supplies t and esc)
// ---------------------------------------------------------------------------

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g,
  character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const fill = (template, values) => String(template).replace(/\{(\w+)\}/g,
  (match, key) => values[key] ?? match);

function context(ctx = {}) {
  return {
    t: ctx.t || (key => key),
    esc: ctx.esc || escapeHtml,
    language: ctx.language || 'it',
    timeZone: ctx.timeZone,
    role: ctx.role,
    userId: ctx.userId,
    offline: Boolean(ctx.offline),
    members: Array.isArray(ctx.members) ? ctx.members : [],
    tasks: Array.isArray(ctx.tasks) ? ctx.tasks : [],
  };
}

function referenceMembers(ctx) {
  return ctx.members.map(member => ({
    id: String(member?.userId ?? member?.user_id ?? member?.id ?? ''),
    name: String(member?.name ?? member?.email ?? ''),
    role: String(member?.role ?? ''),
  })).filter(member => member.id);
}

function formErrorMarkup() {
  return '<div class="form-error" role="alert" tabindex="-1" hidden></div>';
}

function formActionsMarkup(t, labelKey = 'save') {
  return `<div class="form-actions"><button type="button" data-command="close-modal">${escapeHtml(t('cancel'))}</button>
    <button type="submit" class="primary">${escapeHtml(t(labelKey))}</button></div>`;
}

// ---------------------------------------------------------------------------
// Markup helpers
// ---------------------------------------------------------------------------

function statusBadgeMarkup(item, ctx) {
  const { t, esc } = context(ctx);
  const status = item?.status ?? 'proposto';
  return `<span class="badge weekly-status weekly-status-${esc(status)}">${esc(t(weeklyStatusKey(status)))}</span>`;
}

function eventMarkup(event, ctx) {
  const { t, esc } = context(ctx);
  const label = t(weeklyEventKey(event?.action));
  return `<li class="weekly-event">
    <div class="weekly-event-head"><strong>${esc(label)}</strong>
      <time datetime="${esc(event?.at || '')}">${esc(event?.at || '—')}</time></div>
    ${event?.reasonCode ? `<p class="weekly-event-reason">${esc(t(weeklyReasonKey(event.reasonCode)))}</p>` : ''}
    ${event?.reasonNote ? `<p class="weekly-event-note">${esc(event.reasonNote)}</p>` : ''}
  </li>`;
}

// ---------------------------------------------------------------------------
// weeklyListMarkup: the commitments of one week (read-only rows)
// ---------------------------------------------------------------------------

export function weeklyListMarkup(rows, ctx = {}) {
  const normalized = context(ctx);
  const { t, esc } = normalized;
  const list = (Array.isArray(rows) ? rows : []).map(normalizeCommitment).filter(Boolean);
  if (!list.length) {
    return `<div class="empty"><strong>${esc(t('weeklyListEmpty'))}</strong>${esc(t('weeklyListEmptyHint'))}</div>`;
  }
  return `<ul class="weekly-list">
${list.map(item => `<li class="weekly-row" data-commitment-id="${esc(item.id)}">
  <button type="button" class="weekly-row-open" data-command="lookahead-open" data-id="${esc(item.id)}">
    <span class="weekly-row-main">
      <strong>${esc(item.taskTitle || item.result || '—')}</strong>
      ${statusBadgeMarkup(item, normalized)}
    </span>
    <span class="weekly-row-meta">
      <span>${esc(item.promisedDay || '—')}</span>
      <span>${esc(item.deadlineAt || '—')}</span>
      ${item.statusReasonCode ? `<span>${esc(t(weeklyReasonKey(item.statusReasonCode)))}</span>` : ''}
    </span>
    <span class="weekly-row-criterion">${esc(item.criterion || '—')}</span>
  </button>
</li>`).join('')}
</ul>`;
}

// ---------------------------------------------------------------------------
// weeklyDetailMarkup: the commitment fields and the event timeline
// ---------------------------------------------------------------------------

export function weeklyDetailMarkup(row, ctx = {}) {
  const normalized = context(ctx);
  const { t, esc } = normalized;
  const item = normalizeCommitment(row);
  if (!item) return '';
  const parts = [`<section class="weekly-detail" data-commitment-id="${esc(item.id)}">`];
  parts.push(`<h4>${esc(item.taskTitle || item.result || '—')}</h4>`);
  parts.push('<dl class="detail-grid weekly-detail-meta">');
  const rows = [
    [t(weeklyStatusKey(item.status)), statusBadgeMarkup(item, normalized)],
    [t('weeklyPromisedDay'), esc(item.promisedDay || '—')],
    [t('weeklyDeadline'), esc(item.deadlineAt || '—')],
    [t('weeklyResponsible'), esc([item.responsibleKind, item.responsibleName].filter(Boolean).join(' · ') || '—')],
    [t('weeklyTaskStatus'), esc(item.taskStatus || '—')],
  ];
  for (const [label, value] of rows) {
    parts.push(`<div><dt>${esc(label)}</dt><dd>${value}</dd></div>`);
  }
  parts.push(`<div class="full"><dt>${esc(t('weeklyCriterion'))}</dt><dd class="prewrap">${esc(item.criterion || '—')}</dd></div>`);
  parts.push(`<div class="full"><dt>${esc(t('weeklyResult'))}</dt><dd class="prewrap">${esc(item.result || '—')}</dd></div>`);
  parts.push('</dl>');
  const taker = Boolean(normalized.userId && item.takenById && item.takenById === normalized.userId);
  if (taker && item.status === 'preso') {
    parts.push(`<p class="note weekly-taker-note" role="note">${esc(t('weeklyTakerBlocked'))}</p>`);
  }
  const actions = weeklyActions(item, {
    role: normalized.role, userId: normalized.userId, offline: normalized.offline,
  });
  if (actions.length) {
    parts.push(`<div class="weekly-actions">${actions.map(action => {
      const labelKey = action === 'take' ? 'weeklyActionTake'
        : action === 'mantenuto' ? 'weeklyActionMantenuto'
          : action === 'mancato' ? 'weeklyActionMancato' : 'weeklyActionAnnullato';
      return `<button type="button" class="${action === 'annullato' ? 'danger' : ''}" data-command="lookahead-action-${esc(action)}" data-id="${esc(item.id)}">${esc(t(labelKey))}</button>`;
    }).join('')}</div>`);
  } else if (normalized.role) {
    parts.push(`<p class="note weekly-readonly" role="note">${esc(t('weeklyReadOnly'))}</p>`);
  }
  const events = item.events || [];
  if (!events.length) {
    parts.push(`<p class="note">${esc(t('weeklyNoEvents'))}</p>`);
  } else {
    parts.push(`<h4>${esc(t('weeklyTimeline'))}</h4>`);
    parts.push(`<ol class="weekly-timeline">${events.map(event => eventMarkup(event, normalized)).join('')}</ol>`);
  }
  parts.push('</section>');
  return parts.join('');
}

// ---------------------------------------------------------------------------
// Slice B forms: create, take, outcome (kept, missed, cancelled)
// ---------------------------------------------------------------------------

function optionsMarkup(entries, { selected = null, placeholder = null } = {}) {
  const list = (Array.isArray(entries) ? entries : []).map(entry =>
    `<option value="${escapeHtml(entry.value)}"${entry.value === selected ? ' selected' : ''}>${escapeHtml(entry.label)}</option>`).join('');
  return (placeholder == null ? '' : `<option value="">${escapeHtml(placeholder)}</option>`) + list;
}

function reasonOptionsMarkup(t, selected = null) {
  return optionsMarkup(WEEKLY_REASON_CODES.map(code => ({ value: code, label: t(weeklyReasonKey(code)) })),
    { selected, placeholder: t('weeklyChooseReason') });
}

function formSelect(t, id, name, labelKey, options, { required = false, full = false, hint = '' } = {}) {
  const label = t(labelKey);
  return `<label class="field${full ? ' full' : ''}" for="${escapeHtml(id)}"><span>${escapeHtml(label)}${required ? ' *' : ''}</span>
    <select id="${escapeHtml(id)}" name="${escapeHtml(name)}"${required ? ' required' : ''}>${options}</select>${hint ? `<small>${escapeHtml(t(hint))}</small>` : ''}</label>`;
}

function formTextarea(t, id, name, labelKey, value = '', { required = false, full = false, max = 4000, hint = '' } = {}) {
  return `<label class="field${full ? ' full' : ''}" for="${escapeHtml(id)}"><span>${escapeHtml(t(labelKey))}${required ? ' *' : ''}</span>
    <textarea id="${escapeHtml(id)}" name="${escapeHtml(name)}" rows="3" maxlength="${max}"${required ? ' required' : ''}>${escapeHtml(value ?? '')}</textarea>${hint ? `<small>${escapeHtml(t(hint))}</small>` : ''}</label>`;
}

function formInput(t, id, name, labelKey, value = '', { type = 'text', required = false, full = false, max = 300, hint = '' } = {}) {
  return `<label class="field${full ? ' full' : ''}" for="${escapeHtml(id)}"><span>${escapeHtml(t(labelKey))}${required ? ' *' : ''}</span>
    <input id="${escapeHtml(id)}" name="${escapeHtml(name)}" type="${escapeHtml(type)}" maxlength="${max}"${required ? ' required' : ''} value="${escapeHtml(value ?? '')}">${hint ? `<small>${escapeHtml(t(hint))}</small>` : ''}</label>`;
}

export function weeklyCreateFormMarkup(ctx = {}) {
  const normalized = context(ctx);
  const { t, esc } = normalized;
  const taskOptions = normalized.tasks.map(task => ({
    value: task?.id ?? task?.taskId ?? '',
    label: String(task?.title ?? task?.taskTitle ?? task?.id ?? ''),
    status: String(task?.status ?? task?.taskStatus ?? ''),
  })).filter(option => option.value);
  const options = optionsMarkup(taskOptions.map(option => ({
    value: option.value,
    label: `${option.label}${option.status ? ` · ${option.status}` : ''}`,
  })), { placeholder: t('weeklyChooseTask') });
  return `<form id="weekly-create-form" class="weekly-form weekly-create-form" data-weekly-form="create">
    ${formErrorMarkup()}
    <div class="form-grid">
      ${formSelect(t, 'weekly-create-task', 'task_id', 'weeklyTask', options, { required: true, full: true })}
      ${formTextarea(t, 'weekly-create-result', 'result', 'weeklyResult', '', { required: true, full: true, max: 4000 })}
      ${formTextarea(t, 'weekly-create-criterion', 'criterion', 'weeklyCriterion', '', { required: true, full: true, max: 4000 })}
      ${formInput(t, 'weekly-create-day', 'promised_day', 'weeklyPromisedDay', '', { type: 'date', full: false })}
      ${formSelect(t, 'weekly-create-responsible-kind', 'responsible_kind', 'weeklyResponsible',
        optionsMarkup([
          { value: 'crew', label: t('weeklyKindCrew') },
          { value: 'company', label: t('weeklyKindCompany') },
        ], { placeholder: t('weeklyChooseResponsible') }))}
      ${formInput(t, 'weekly-create-responsible-name', 'responsible_name', 'weeklyResponsibleName', '', { full: false, max: 300 })}
    </div>
    <p class="note">${esc(t('weeklyCreateHint'))}</p>
    ${formActionsMarkup(t)}
  </form>`;
}

export function weeklyTakeFormMarkup(row, ctx = {}) {
  const normalized = context(ctx);
  const { t, esc } = normalized;
  const item = normalizeCommitment(row);
  if (!item) return '';
  const members = referenceMembers(normalized).filter(member => member.role !== 'viewer');
  const transcriber = WEEKLY_TRANSCRIBE_ROLES.includes(normalized.role);
  const selfId = String(normalized.userId ?? '');
  const takerOptions = [`<option value="${esc(selfId)}" selected>${esc(t('weeklyTakerSelf'))}</option>`]
    .concat(transcriber ? members.filter(member => member.id !== selfId).map(member =>
      `<option value="${esc(member.id)}">${esc(member.name || member.id)}</option>`) : [])
    .join('');
  const formOptions = WEEKLY_CONFIRMATION_FORMS.map(form =>
    `<option value="${esc(form)}"${item.confirmationForm === form ? ' selected' : ''}>${esc(t(weeklyFormKey(form)))}</option>`).join('');
  const responsibleOptions = optionsMarkup([
    { value: 'crew', label: t('weeklyKindCrew') },
    { value: 'company', label: t('weeklyKindCompany') },
  ], { selected: item.responsibleKind ?? null, placeholder: t('weeklyChooseResponsible') });
  return `<form id="weekly-take-form" class="weekly-form weekly-take-form" data-weekly-form="take"
    data-commitment="${esc(item.id)}">
    ${formErrorMarkup()}
    <div class="form-grid">
      ${formInput(t, 'weekly-take-day', 'promised_day', 'weeklyPromisedDay', item.promisedDay ?? '', { type: 'date', required: true })}
      ${formSelect(t, 'weekly-take-confirmation-form', 'confirmation_form', 'weeklyConfirmationForm', formOptions, { required: true })}
      ${formSelect(t, 'weekly-take-taker', 'taken_by_id', 'weeklyTaker', takerOptions, {
        hint: transcriber ? 'weeklyTakeTranscribeHint' : '',
      })}
      ${formTextarea(t, 'weekly-take-result', 'result', 'weeklyResult', item.result ?? '', { full: true, max: 4000 })}
      ${formTextarea(t, 'weekly-take-criterion', 'criterion', 'weeklyCriterion', item.criterion ?? '', { full: true, max: 4000 })}
      ${formSelect(t, 'weekly-take-responsible-kind', 'responsible_kind', 'weeklyResponsible', responsibleOptions, {
        hint: 'weeklyTakeResponsibleHint',
      })}
      ${formInput(t, 'weekly-take-responsible-name', 'responsible_name', 'weeklyResponsibleName', item.responsibleName ?? '', { max: 300 })}
    </div>
    <p class="note">${esc(t('weeklyTakeHint'))}</p>
    ${formActionsMarkup(t, 'weeklyActionTake')}
  </form>`;
}

export function weeklyOutcomeFormMarkup(row, outcomeOrCtx = {}, maybeCtx = {}) {
  let outcome;
  let ctx;
  if (typeof outcomeOrCtx === 'string') {
    outcome = outcomeOrCtx;
    ctx = maybeCtx || {};
  } else {
    ctx = outcomeOrCtx || {};
    outcome = ctx.outcome || 'mantenuto';
  }
  const normalized = context(ctx);
  const { t, esc } = normalized;
  const item = normalizeCommitment(row);
  if (!item) return '';
  if (!['mantenuto', 'mancato', 'annullato'].includes(outcome)) outcome = 'mantenuto';
  const labelKey = outcome === 'mantenuto' ? 'weeklyActionMantenuto'
    : outcome === 'mancato' ? 'weeklyActionMancato' : 'weeklyActionAnnullato';
  const parts = [`<form id="weekly-outcome-form" class="weekly-form weekly-outcome-form weekly-outcome-${esc(outcome)}"
    data-weekly-form="outcome" data-outcome="${esc(outcome)}" data-commitment="${esc(item.id)}"
    data-confirmation-form="${esc(item.confirmationForm ?? '')}">
    ${formErrorMarkup()}
    <input type="hidden" name="outcome" value="${esc(outcome)}">`];
  if (outcome === 'mantenuto') {
    const confirmers = referenceMembers(normalized)
      .filter(member => member.id !== String(normalized.userId ?? '') && member.id !== String(item.takenById ?? ''));
    const options = optionsMarkup(confirmers.map(member => ({
      value: member.id, label: member.name || member.id,
    })), { placeholder: t('weeklyChooseConfirmer') });
    parts.push(`<div class="form-grid">
      ${formSelect(t, 'weekly-outcome-confirmer', 'confirmed_by_id', 'weeklyConfirmer', options, {
        required: true, full: true, hint: 'weeklyConfirmerHint',
      })}
      ${confirmers.length ? '' : `<p class="note full" role="note">${esc(t('weeklyNoConfirmer'))}</p>`}
      ${formInput(t, 'weekly-outcome-confirmed-at', 'confirmed_at', 'weeklyConfirmedAt', '', {
        type: 'datetime-local', required: true, hint: 'weeklyConfirmedAtHint',
      })}
      ${formTextarea(t, 'weekly-outcome-source', 'confirmation_source', 'weeklyConfirmationSource', '', {
        required: true, full: true, max: 1000,
      })}
      <div class="field full"><span>${esc(t('weeklyConfirmationForm'))}</span>
        <p class="weekly-readonly" data-confirmation-form="${esc(item.confirmationForm ?? '')}">${esc(item.confirmationForm ? t(weeklyFormKey(item.confirmationForm)) : '—')}</p>
        <input type="hidden" name="confirmation_form" value="${esc(item.confirmationForm ?? '')}">
        <small>${esc(t('weeklyConfirmationFormFixed'))}</small></div>
    </div>
    <p class="note">${esc(t('weeklyOutcomeKeptHint'))}</p>`);
  } else {
    const reasonOptions = reasonOptionsMarkup(t);
    parts.push(`<div class="form-grid">
      ${formSelect(t, 'weekly-outcome-reason', 'reason_code', 'weeklyReasonCode', reasonOptions, { required: true, full: true })}
      ${formTextarea(t, 'weekly-outcome-note', 'reason_note', 'weeklyReasonNote', '', {
        full: true, max: 5000, hint: 'weeklyReasonNoteRequired',
      })}
    </div>
    <p class="note">${esc(t(outcome === 'mancato' ? 'weeklyOutcomeMissedHint' : 'weeklyOutcomeCancelHint'))}</p>`);
  }
  parts.push(`${formActionsMarkup(t, labelKey)}</form>`);
  return parts.join('');
}

// ---------------------------------------------------------------------------
// weeklyPpcMarkup: fraction, status, cancellations, additions, snapshot
// ---------------------------------------------------------------------------

export function weeklyPpcMarkup(ppc, ctx = {}) {
  const normalized = context(ctx);
  const { t, esc } = normalized;
  const state = normalizeWeekPpc(ppc);
  const statusKey = weeklyPpcStatusKey(state);
  const fraction = `${state.numerator}/${state.denominator}`;
  const percentage = !state.applicable || state.percentage == null ? '—'
    : `${state.percentage.toFixed(1)}%`;
  const parts = [`<section class="weekly-ppc" data-ppc-status="${esc(state.status)}">`];
  parts.push(`<p class="weekly-ppc-status">${esc(t(statusKey))}</p>`);
  parts.push(`<p class="weekly-ppc-fraction">${esc(fraction)} · ${esc(percentage)}</p>`);
  if (state.status === 'provisional') {
    parts.push(`<p class="weekly-ppc-open">${esc(`${t('weeklyOpenOutcomes')}: ${state.open_outcomes}`)}</p>`);
  }
  if (state.cancellations.length) {
    parts.push(`<p class="weekly-ppc-cancellations">${esc(t('weeklyCancellations'))}:`
      + state.cancellations.map(c => `${esc(c.reason || 'other')} × ${esc(String(c.count))}`).join(', ') + '</p>');
  }
  if (state.added_after_publication.total) {
    parts.push(`<p class="weekly-ppc-added">${esc(t('weeklyAddedAfterPublication'))}: ${state.added_after_publication.total}`
      + ` (${esc(String(state.added_after_publication.open))} open, ${esc(String(state.added_after_publication.kept))} kept)</p>`);
  }
  if (state.snapshot_id || state.version || state.published_at) {
    // The publication instant is readable text; the ISO value stays in the
    // attributes, where a technical inspection can still find it.
    const published = state.published_at
      ? ` · <time class="weekly-ppc-published" datetime="${esc(state.published_at)}"`
        + ` data-published-at="${esc(state.published_at)}">`
        + `${esc(weeklyInstantLabel(state.published_at, normalized))}</time>`
      : '';
    parts.push(`<p class="weekly-ppc-snapshot">${esc(t('weeklySnapshotPublished'))}`
      + ` ${esc(state.version != null ? `v${state.version}` : '')}` + published + '</p>');
  }
  parts.push('</section>');
  return parts.join('');
}

// ---------------------------------------------------------------------------
// weeklyWeekNavMarkup: previous / current / next for the week navigation
// ---------------------------------------------------------------------------

export function weeklyWeekNavMarkup({ current, previous, next, ctx = {} }) {
  const normalized = context(ctx);
  const { t, esc } = normalized;
  const parts = ['<div class="weekly-weeknav">'];
  if (previous) {
    parts.push(`<button type="button" class="weekly-weeknav-button" data-command="lookahead-week-prev">${esc(t('weeklyWeekPrev'))}</button>`);
  }
  parts.push(`<span class="weekly-weeknav-current" data-week="${esc(current?.week ?? '')}">${esc(current?.label || current?.week || '—')}</span>`);
  if (next) {
    parts.push(`<button type="button" class="weekly-weeknav-button" data-command="lookahead-week-next">${esc(t('weeklyWeekNext'))}</button>`);
  }
  parts.push('</div>');
  return parts.join('');
}

// ---------------------------------------------------------------------------
// weeklyLookaheadMarkup: the strip of the lookahead weeks (3-6, default 4)
// ---------------------------------------------------------------------------

export function weeklyLookaheadMarkup(weeks, ctx = {}) {
  const normalized = context(ctx);
  const { t, esc } = normalized;
  const list = (Array.isArray(weeks) ? weeks : []).map(week => {
    const state = normalizeWeekPpc(week?.ppc);
    return `<div class="weekly-week-card" data-week="${esc(week?.week ?? '')}">
  <strong>${esc(week?.label || week?.week || '—')}</strong>
  <span>${esc(t(state.status === 'consolidated' ? 'weeklyPpcConsolidated'
    : state.status === 'provisional' ? 'weeklyPpcProvisional'
    : state.status === 'not_applicable' ? 'weeklyPpcNotApplicable'
    : 'weeklyPpcNoPlan'))}</span>
  <span>${esc(String(week?.count ?? 0))}</span>
</div>`;
  });
  return `<div class="weekly-lookahead">${list.join('')}</div>`;
}

// ---------------------------------------------------------------------------
// weeklyErrorMessage
// ---------------------------------------------------------------------------

const errorKeys = {
  VALIDATION_ERROR: 'weeklyErrorValid', FORBIDDEN: 'weeklyErrorForbidden',
  MODULE_FORBIDDEN: 'weeklyErrorModuleForbidden', TASK_NOT_FOUND: 'weeklyErrorTaskNotFound',
  TASK_NOT_PERSISTENT: 'weeklyErrorTaskNotPersistent', COMMITMENT_NOT_FOUND: 'weeklyErrorCommitmentNotFound',
  COMMITMENT_CONFLICT: 'weeklyErrorCommitmentConflict', VERIFIER_NOT_AVAILABLE: 'weeklyErrorVerifierNotAvailable',
  NOT_YET_MISSED: 'weeklyErrorNotYetMissed', CONFIRMATION_FORM_LOCKED: 'weeklyErrorConfirmationFormLocked',
  CONFIRMATION_NOT_ADMISSIBLE: 'weeklyErrorConfirmationNotAdmissible', CONFIRMATION_IN_FUTURE: 'weeklyErrorConfirmationInFuture',
  CONFIRMATION_LATE: 'weeklyErrorConfirmationLate', WEEK_ALREADY_PUBLISHED: 'weeklyErrorWeekAlreadyPublished',
  WEEK_OUTCOMES_OPEN: 'weeklyErrorWeekOutcomesOpen', TAKER_NOT_MEMBER: 'weeklyErrorTakeNotMember',
};

export function weeklyErrorMessage(error, translate = key => key) {
  const code = error?.code;
  if (errorKeys[code]) return translate(errorKeys[code]);
  if (error?.status === 403) return translate('weeklyErrorForbidden');
  if (error?.status === 400) return translate('weeklyErrorValid');
  if (!error?.status && /^[a-z][A-Za-z0-9]+$/.test(error?.message || '')) return translate(error.message);
  return translate('apiError');
}
