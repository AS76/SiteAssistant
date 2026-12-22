// Pure rules and markup for the weekly commitments lookahead (read-only in
// this slice). The shell supplies translation, escaping and the loaded
// data. This module never touches the DOM, network or storage and never
// predicts a server capability beyond the published read model.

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
// Capability predicates (the write matrix is slice B; this slice is read-only)
// ---------------------------------------------------------------------------

export const weeklyCanPropose = (role, offline = false) => !offline && WEEKLY_PROPOSE_ROLES.includes(role);
export const weeklyCanPublish = (role, offline = false) => !offline && WEEKLY_PUBLISH_ROLES.includes(role);
export const weeklyCanVerify = (role, offline = false) => !offline && WEEKLY_VERIFY_ROLES.includes(role);

// Slice A exposes no write action: the read-only rows carry no action.
// The signature follows the other register modules (row, options) even
// though this slice never emits an action.
export function weeklyActions(row, { role, userId, offline } = {}) {
  return [];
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
  };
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
      <span>${esc(t(weeklyReasonKey(item.statusReasonCode)))}</span>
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
    parts.push(`<p class="weekly-ppc-snapshot">${esc(t('weeklySnapshotPublished'))}`
      + ` ${esc(state.version != null ? `v${state.version}` : '')}`
      + (state.published_at ? ` · ${esc(state.published_at)}` : '') + '</p>');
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
