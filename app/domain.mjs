import { HSE_READ_ROLES, HSE_WRITE_ROLES } from './hse-permissions.mjs';

// Display precision only: imported values and calculations retain their original precision.
export function formatDisplayNumber(value, {
  kind = 'number', language = 'it', currency, currencyDisplay, maximumFractionDigits, roundingMode, signed = false,
} = {}) {
  if (value == null || value === '') return '—';
  const digits = { money: 2, hours: 1, count: 0 }[kind];
  const options = { minimumFractionDigits: digits ?? 0, maximumFractionDigits: maximumFractionDigits ?? digits ?? 4, roundingMode };
  // A money field shows a currency only when the data declares one: with no currency
  // the amount stays a plain decimal number, because a symbol would be invented here.
  // There is no default currency: callers pass the declared code or an explicit null.
  if (kind === 'money' && currency != null && currency !== '') Object.assign(options, { style: 'currency', currency, currencyDisplay });
  if (signed) options.signDisplay = 'always';
  return new Intl.NumberFormat(language === 'it' ? 'it-IT' : 'en-GB', { ...options, useGrouping: 'always' }).format(Number(value));
}

export const STATUSES = ['todo', 'in_progress', 'to_verify', 'closed', 'blocked'];
export const PRIORITIES = ['low', 'normal', 'high', 'urgent'];
export const TASK_KINDS = Object.freeze(['ordinary', 'corrective']);
export const taskKindLabelKey = kind => kind === 'corrective' ? 'kindCorrective' : 'kindOrdinary';
export function taskVerificationOutcome(task) {
  if (task.status !== 'closed') return 'pending';
  if (task.closed_with_waiver) return 'waived';
  return task.verified_at ? 'verified' : 'legacy';
}
export const taskFormalAcceptance = task => task.acceptance_state === 'accepted' ? 'accepted' : 'not_recorded';
export const TASK_COLUMNS = Object.freeze(['title', 'area', 'status', 'company', 'assignee', 'reviewer', 'due']);
export const REPORT_PROGRESS_COLUMNS = ['reportArea', 'reportItems', 'reportActual', 'reportPlanned', 'reportSource'];
export const REPORT_DEVIATION_COLUMNS = ['reportArea', 'reportTotal', 'reportOpen', 'reportClosed', 'reportByStatus'];

// CSV rows for the printable report. Values stay raw so the caller applies labels;
// a missing number becomes an empty cell instead of the word "null".
export function reportProgressRows(progress) {
  return (progress || []).map(row => [row.area, row.items, row.actual ?? '', row.planned ?? '', row.source]);
}
export function reportDeviationRows(deviations, label = status => status ?? 'unknown') {
  return (deviations || []).map(row => [row.area, row.total, row.open, row.closed,
    (row.by_status || []).map(entry => `${label(entry.status)}: ${entry.count}`).join('; ')]);
}


export function defaultViewState() {
  return { filters: { search: '', status: '', person: '', priority: '' },
    sort: { key: 'due', direction: 'asc' }, columns: [...TASK_COLUMNS], layout: 'board' };
}
// Read only contract fields, without traversing arbitrary stored objects. Bounded text
// and column input keep even malformed legacy payloads small and cheap to sanitize.
export function sanitizeViewState(payload) {
  const result = defaultViewState();
  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const own = (value, key) => object(value) && Object.hasOwn(value, key) ? value[key] : undefined;
  try {
    const filters = own(payload, 'filters'), sort = own(payload, 'sort');
    for (const key of ['search', 'person']) {
      const value = own(filters, key);
      if (typeof value === 'string') result.filters[key] = value.slice(0, 512);
    }
    for (const [key, allowed] of [['status', STATUSES], ['priority', PRIORITIES]]) {
      const value = own(filters, key);
      if (allowed.includes(value)) result.filters[key] = value;
    }
    const key = own(sort, 'key'), direction = own(sort, 'direction');
    if (TASK_COLUMNS.includes(key)) result.sort.key = key;
    if (['asc', 'desc'].includes(direction)) result.sort.direction = direction;
    const columns = own(payload, 'columns');
    if (Array.isArray(columns)) {
      const known = new Set(columns.slice(0, 64));
      const visible = TASK_COLUMNS.filter(column => known.has(column));
      // At least one column remains visible, in the established table order.
      if (visible.length) result.columns = visible;
    }
    const layout = own(payload, 'layout');
    if (['board', 'list', 'light'].includes(layout)) result.layout = layout;
    return result;
  } catch {
    // Non-JSON callers may supply throwing getters or revoked proxies.
    return defaultViewState();
  }
}
export function viewStatePayload(state) { return sanitizeViewState(state); }

// Apply after the shared search and filters; never include corrective work.
export function lightTaskRows(tasks) {
  return tasks.filter(task => task.kind === 'ordinary').sort((a, b) => {
    const closed = Number(a.status === 'closed') - Number(b.status === 'closed');
    if (closed) return closed;
    if (Boolean(a.due) !== Boolean(b.due)) return a.due ? -1 : 1;
    return String(a.due ?? '').localeCompare(String(b.due ?? ''))
      || String(a.title ?? '').localeCompare(String(b.title ?? ''), 'en', { numeric: true })
      || String(a.id).localeCompare(String(b.id));
  });
}

export function transitionNeedsDialog(requirements) {
  return Boolean(requirements.note || requirements.reason);
}

const transitions = {
  todo: ['in_progress', 'blocked'],
  in_progress: ['to_verify', 'blocked'],
  to_verify: ['closed', 'in_progress', 'blocked'],
  closed: ['in_progress'],
};
const fail = code => { throw new Error(code); };
export function today(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
export function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
export function formatDateInput(iso, language) {
  if (!iso) return '';
  const [year, month, day] = iso.split('-');
  return `${day}/${month}/${year}`;
}
export function parseDateInput(value, language) {
  if (value === '') return '';
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value);
  if (!match) return null;
  const [, day, month, year] = match;
  const iso = `${year}-${month}-${day}`;
  return year !== '0000' && validDate(iso) ? iso : null;
}
function text(value, required = false) {
  if (value == null) value = '';
  if (typeof value !== 'string' || value.length > 10000 || (required && !value.trim())) fail('invalidData');
  return value.trim();
}
function date(value, required = false) {
  const result = text(value, required);
  if (!result && !required) return null;
  if (!validDate(result)) fail('invalidDate');
  return result;
}
// Validate form values and map them to the API's write payloads.
export function sitePayload(input) {
  const result = { code: text(input.code, true), name: text(input.name, true), location: text(input.location), start_date: date(input.start), end_date: date(input.end) };
  if (result.start_date && result.end_date && result.end_date < result.start_date) fail('dateOrder');
  for (const key of ['jurisdiction', 'time_zone', 'day_cutoff_time', 'content_language']) {
    if (Object.hasOwn(input, key)) result[key] = input[key];
  }
  if (result.content_language === '') result.content_language = null;
  return result;
}
export function taskPayload(input) {
  const result = {
    siteId: text(input.siteId, true), title: text(input.title, true), area: text(input.area), company: text(input.company),
    executor: text(input.assignee, true), verifier: text(input.reviewer, true), priority: text(input.priority) || 'normal', due_date: date(input.due),
  };
  if (Object.hasOwn(input, 'wbsId')) result.wbsId = text(input.wbsId) || null;
  if (input.placeId) result.placeId = text(input.placeId, true);
  if (input.assetId) {
    if (!result.placeId) fail('taskLocationPlaceRequired');
    result.assetId = text(input.assetId, true);
  }
  // Only an explicit corrective classification is sent; the server defaults to ordinary.
  if (input.kind === 'corrective') result.kind = 'corrective';
  else if (input.kind !== undefined && input.kind !== '' && input.kind !== 'ordinary') fail('invalidData');
  if (result.executor === result.verifier) fail('separatePeople');
  for (const key of ['executor_id', 'verifier_id']) {
    if (input[key] != null && input[key] !== '') result[key] = text(input[key], true);
  }
  if (result.executor_id && result.executor_id === result.verifier_id) fail('separatePeople');
  return result;
}
export function diaryPayload(input) {
  if (!['day', 'night'].includes(input.shift)) fail('invalidData');
  const operationalDate = date(input.date, true);
  return { siteId: text(input.siteId, true),
    ...(input.useServerDay ? {} : { operational_date: operationalDate, shift: input.shift }),
    ...(input.motivation === undefined ? {} : { motivation: text(input.motivation) }),
    plan: text(input.plan), actual: text(input.actual), impediments: text(input.blockers), next_step: text(input.next) };
}
export function allowedTransitions(task) {
  if (task.status === 'blocked') {
    return ['todo', 'in_progress', 'to_verify'].includes(task.blocked_from) ? [task.blocked_from] : [];
  }
  return [...(transitions[task.status] || [])];
}
export function transitionRequirements(task, to) {
  return {
    note: task.status !== 'blocked' && (['to_verify', 'closed'].includes(to) || (task.status === 'to_verify' && to === 'in_progress')),
    reason: to === 'blocked' || task.status === 'closed',
  };
}
export function transitionPayload(task, input) {
  if (!allowedTransitions(task).includes(input.to)) fail('actionDenied');
  const result = { to: input.to, actor: text(input.actor, true), note: text(input.note), reason: text(input.reason) };
  const required = transitionRequirements(task, input.to);
  if (input.to === 'closed' && input.waiver === true) {
    if (result.reason.length < 15) fail('taskEvidenceRequired');
    result.waiver = true;
  } else if (required.note && !result.note) fail('noteRequired');
  if (required.reason && !result.reason) fail('reasonRequired');
  return result;
}
export function counts(tasks, referenceDate = today()) {
  return { execution: tasks.filter(task => ['todo', 'in_progress', 'blocked'].includes(task.status)).length,
    review: tasks.filter(task => task.status === 'to_verify').length,
    closed: tasks.filter(task => task.status === 'closed').length,
    overdue: tasks.filter(task => task.status !== 'closed' && task.due && task.due < referenceDate).length,
    blocked: tasks.filter(task => task.status === 'blocked').length };
}

const APP_VIEWS = ['today', 'exceptions', 'overview', 'lookahead', 'sites', 'tasks', 'wbs', 'places', 'assets', 'handover', 'areas', 'registry', 'documents', 'correspondence', 'quality', 'wirs', 'itp', 'punch', 'deviations', 'client_messages', 'progress', 'bookings', 'impacts', 'diary', 'tools', 'certifications', 'hse', 'logistics', 'report', 'reporting', 'workforce_presence'];
// An empty hash lands on Today at every viewport width: La Regia is the
// working surface. Only an unknown hash falls back to the overview.
export function initialView({ width, hash = '' }) {
  if (!hash) return 'today';
  const name = hash.replace(/^#/, '');
  return APP_VIEWS.includes(name) ? name : 'overview';
}

export function todayBlockedTaskMeta(task, day) {
  return {
    blockNote: task.last_block_note?.trim() || task.events?.findLast(event => event.to_status === 'blocked')?.reason?.trim() || null,
    overdueDays: validDate(task.due) && task.due < day ? (Date.parse(day) - Date.parse(task.due)) / 86_400_000 : 0,
  };
}

export function hasOpenProgressSteps(item) {
  return Array.isArray(item.steps) ? item.steps.some(step => step.percent == null || Number(step.percent) < 100)
    // List responses expose the computed aggregate, detail responses expose steps.
    : item.progressTypeId != null && item.progressPct != null && Number(item.progressPct) < 100;
}

// Targets and metadata contain contract fields and translation keys, never UI text.
export function todayActions({ tasks = [], progress = [], diary = [], deviations = [], userId, today: day, modules = {},
  plannedDay = item => item.plannedStart?.slice(0, 10) } = {}) {
  const rows = [], seen = new Set();
  const orderedTasks = filterSortRecords(tasks, {}, [{ key: 'due' }, { key: 'title' }, { key: 'id' }]);
  const addTask = (task, label) => {
    if (seen.has(task.id)) return;
    seen.add(task.id);
    const meta = { label, status: task.status, due: task.due ?? null };
    if (task.status === 'blocked') Object.assign(meta, todayBlockedTaskMeta(task, day));
    rows.push({ kind: 'task', id: task.id, title: task.title, meta,
      target: { view: 'tasks', filters: { id: task.id } } });
  };
  if (visibleModules(['tasks'], modules).length) {
    for (const task of orderedTasks) if (userId && task.executor_id === userId && task.status !== 'closed' && task.due && task.due <= day) addTask(task, 'todayMine');
    for (const task of orderedTasks) if (userId && task.verifier_id === userId && task.status === 'to_verify') addTask(task, 'todayVerify');
  }
  if (visibleModules(['progress'], modules).length) {
    const open = progress.filter(item => hasOpenProgressSteps(item) && !(plannedDay(item) > day));
    for (const item of filterSortRecords(open, {}, [{ key: 'description' }, { key: 'id' }]).slice(0, 2)) {
      rows.push({ kind: 'progress', id: item.id, title: item.description, meta: { label: 'todayOpenSteps' },
        target: { view: 'progress', filters: { id: item.id } } });
    }
  }
  if (visibleModules(['diary'], modules).length && !diary.some(entry => entry.date === day)) {
    rows.push({ kind: 'diary', id: day, title: null, meta: { label: 'todayDiaryMissing', date: day }, target: { view: 'diary', date: day } });
  }
  if (visibleModules(['deviations'], modules).length) {
    for (const item of filterSortRecords(deviations.filter(row => ['open', 'approved', 'in_progress', 'work_completed'].includes(row.status)), {}, [{ key: 'creationDate' }, { key: 'id' }])) {
      rows.push({ kind: 'deviation', id: item.id, title: item.title, meta: { label: 'todayReadOnly', status: item.status },
        target: { view: 'deviations', filters: { id: item.id } } });
    }
  }
  if (visibleModules(['tasks'], modules).length) {
    for (const task of orderedTasks) if (task.executor_id == null && task.status !== 'closed' && task.due && task.due < day) addTask(task, 'todayUnassigned');
  }
  const selected = rows.slice(0, 5);
  if (!visibleModules(['diary'], modules).length) return selected;
  const diaryByTime = diary.filter(entry => validDate(entry.date) && entry.date <= day && entry.next?.trim()).map(entry => {
    const createdTime = Date.parse(entry.createdAt);
    return { ...entry, createdTime: Number.isFinite(createdTime) ? createdTime : null };
  });
  const latest = filterSortRecords(diaryByTime, {}, [{ key: 'date', descending: true },
    { key: 'createdTime', descending: true }, { key: 'shift', descending: true }])[0];
  if (!latest) return selected;
  const tasksInView = selected.filter(row => row.kind === 'task');
  const nextRow = { kind: 'diary-next', id: latest.date, title: latest.next.trim(), meta: { label: 'next', date: latest.date, shift: latest.shift },
    target: { view: 'diary', date: latest.date } };
  return [...tasksInView, nextRow, ...rows.filter(row => row.kind !== 'task')].slice(0, Math.max(5, tasksInView.length + 1));
}

export function recentActions({ tasks = [] }) {
  const closure = task => {
    const at = task.closedAt ?? task.verified_at;
    return typeof at === 'string' && Number.isFinite(Date.parse(at)) ? at : null;
  };
  return tasks.filter(task => task.status === 'closed').sort((a, b) => {
    const first = closure(a), second = closure(b);
    if (first && second) return Date.parse(second) - Date.parse(first) || String(a.id).localeCompare(String(b.id));
    if (Boolean(first) !== Boolean(second)) return first ? -1 : 1;
    return String(b.due || '').localeCompare(String(a.due || '')) || String(a.id).localeCompare(String(b.id));
  }).slice(0, 3).map(task => ({ id: task.id, title: task.title, date: closure(task), target: { view: 'tasks', filters: { id: task.id } } }));
}
// The Today role queues (F-07a). Queues are defined by real assignments and
// permissions, never by guessed professional profiles: "mine" compares user
// ids, "verify" delegates to the review permission the shell already enforces,
// "site" exists only for the operational authority roles and "quality" only
// inside the strict quality module. Rows carry contract fields and translation
// keys, never UI text, and an unreadable resource yields no row.
export const TODAY_QUALITY_PENDING_DAYS = 3;
const TODAY_QUEUE_SITE_ROLES = new Set(['owner', 'editor']);
const TODAY_NCR_DECISION_STATUSES = new Set(['issued', 'response_recorded']);
const TODAY_QUALITY_SIGNAL_ORDER = { wir: 0, itp: 1, ncr: 2 };
const queuePick = (row, ...keys) => {
  for (const key of keys) if (row?.[key] != null) return row[key];
  return null;
};
// Whole days between an instant and the operational day: a missing or invalid
// instant is null so the caller never invents an age.
const signalAgeDays = (instant, day, operationalDayOf = null) => {
  if (typeof instant !== 'string' || !validDate(day)) return null;
  // Age is measured in the site's operational calendar: the instant becomes
  // the operational date of its own timezone and cutoff, not UTC midnight.
  const instantDay = typeof operationalDayOf === 'function' ? operationalDayOf(instant) : null;
  const from = instantDay && validDate(instantDay) ? Date.parse(`${instantDay}T00:00:00Z`) : Date.parse(instant);
  const to = Date.parse(`${day}T00:00:00Z`);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
  return Math.floor((to - from) / 86_400_000);
};
export function todayRoleQueues({ tasks = [], deviations = [], quality = {}, userId = null, userRole = null,
  modules = {}, canReview = null, day = null, operationalDayOf = null } = {}) {
  const queues = { verify: [], mine: [], site: [], quality: [] };
  const seen = new Set();
  // Priority verify > mine > site > quality: earlier queues claim a row, and
  // the same kind+id never appears twice across the queues.
  const push = (queue, row) => {
    const key = `${row.kind}:${row.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    queue.push(row);
  };
  const taskRow = (task, extra = {}) => ({ kind: 'task', id: task.id, title: task.title, status: task.status,
    due: task.due ?? null, ...extra });
  const orderedTasks = filterSortRecords((Array.isArray(tasks) ? tasks : [])
    .filter(task => task && task.status !== 'closed'), {}, [{ key: 'due' }, { key: 'title' }, { key: 'id' }]);
  for (const task of orderedTasks) {
    if (task.status !== 'to_verify' || typeof canReview !== 'function' || !canReview(task)) continue;
    push(queues.verify, taskRow(task, { inVerification: true }));
  }
  for (const task of orderedTasks) {
    const executor = userId != null && task.executor_id === userId;
    const verifier = userId != null && task.verifier_id === userId;
    if (!executor && !verifier) continue;
    push(queues.mine, taskRow(task, {
      assignedAs: [executor ? 'executor' : null, verifier ? 'verifier' : null].filter(Boolean),
      inVerification: task.status === 'to_verify',
    }));
  }
  if (TODAY_QUEUE_SITE_ROLES.has(userRole)) {
    for (const task of orderedTasks) if (task.status === 'blocked') push(queues.site, taskRow(task, { signal: 'blocked' }));
    for (const task of orderedTasks) {
      // Verification candidates belong to the verification flow above; the site
      // overview lists execution overdues no other queue has claimed.
      if (task.status === 'blocked' || task.status === 'to_verify' || !validDate(day)
        || !validDate(task.due) || task.due >= day) continue;
      push(queues.site, taskRow(task, { signal: 'overdue' }));
    }
    const openDeviations = filterSortRecords((Array.isArray(deviations) ? deviations : [])
      .filter(row => ['open', 'approved', 'in_progress', 'work_completed'].includes(row?.status)), {},
      [{ key: 'creationDate' }, { key: 'id' }]);
    for (const row of openDeviations) push(queues.site, { kind: 'deviation', id: row.id,
      title: row.title || row.description || row.id, status: row.status, due: null, signal: 'deviation' });
  }
  if (visibleModules(['quality'], modules).length) {
    const qualitySignal = (kind, row, extra) => push(queues.quality, {
      kind, id: row.id, view: { wir: 'wirs', itp: 'itp', ncr: 'quality' }[kind],
      code: queuePick(row, 'displayNumber', 'display_number', 'code'), title: row.title ?? '',
      status: row.status, ...extra,
    });
    // A WIR waits for inspection only in the real 'requested' status, and the
    // signal starts after the pending threshold of whole days.
    for (const row of Array.isArray(quality.wirs) ? quality.wirs : []) {
      if (row?.status !== 'requested') continue;
      const ageDays = signalAgeDays(queuePick(row, 'requestedAt', 'requested_at', 'createdAt', 'created_at'), day, operationalDayOf);
      if (ageDays == null || ageDays <= TODAY_QUALITY_PENDING_DAYS) continue;
      qualitySignal('wir', row, { days: ageDays });
    }
    // A hold point in 'ready' is immediate news: no threshold on the wait.
    for (const row of Array.isArray(quality.itps) ? quality.itps : []) {
      if (row?.type !== 'hold' || row?.status !== 'ready') continue;
      qualitySignal('itp', row, { days: signalAgeDays(queuePick(row, 'updatedAt', 'updated_at', 'createdAt', 'created_at'), day, operationalDayOf) });
    }
    // An NCR needs a decision in 'issued' (response to record) and
    // 'response_recorded' (response to accept or reject).
    for (const row of Array.isArray(quality.ncrs) ? quality.ncrs : []) {
      if (!TODAY_NCR_DECISION_STATUSES.has(row?.status)) continue;
      const ageDays = signalAgeDays(queuePick(row, 'updatedAt', 'updated_at', 'createdAt', 'created_at'), day, operationalDayOf);
      if (ageDays == null || ageDays <= TODAY_QUALITY_PENDING_DAYS) continue;
      qualitySignal('ncr', row, { days: ageDays });
    }
    queues.quality.sort((a, b) => (TODAY_QUALITY_SIGNAL_ORDER[a.kind] ?? 9) - (TODAY_QUALITY_SIGNAL_ORDER[b.kind] ?? 9)
      || (b.days ?? -1) - (a.days ?? -1)
      || String(a.code ?? '').localeCompare(String(b.code ?? ''), 'en', { numeric: true })
      || String(a.id).localeCompare(String(b.id)));
  }
  return queues;
}
export function csvCell(value) {
  let result = String(value ?? '');
  if (/^[\s\u0000-\u001f]*[=+@-]/u.test(result) || /^[\t\r\n]/u.test(result)) result = `'${result}`;
  return `"${result.replaceAll('"', '""')}"`;
}

export const DEVIATION_STATUSES = ['open', 'approved', 'in_progress', 'work_completed', 'closed', 'rejected'];
// REN-03: one counting rule for "in management" (open, approved, in progress,
// work completed), shared by the overview KPI, the Today KPI and the list
// filter. It never rewrites the official status of a record.
export const DEVIATION_MANAGEMENT_STATUSES = Object.freeze(['open', 'approved', 'in_progress', 'work_completed']);
// Client-side filter value: no schema or API field, only a presentation scope.
export const DEVIATION_MANAGEMENT_FILTER = 'not_closed';
export const isDeviationInManagement = row => DEVIATION_MANAGEMENT_STATUSES.includes(row?.status);
// A row without an explicit count (a record) weighs one, so records and grouped
// counters go through the same function. A grouped payload that misses one
// management bucket would undercount: it returns null instead of a false zero.
export function deviationManagementCount(rows, { requireAllStatuses = false } = {}) {
  if (!Array.isArray(rows)) return null;
  if (requireAllStatuses && !DEVIATION_MANAGEMENT_STATUSES.every(status => rows.some(row => row?.status === status))) return null;
  return rows.filter(isDeviationInManagement).reduce((sum, row) => sum + (Number.isFinite(row?.count) ? row.count : 1), 0);
}
// "open" is a deviation still to start, not the generic task state: the module
// keeps its own label instead of inheriting the task wording.
export const deviationStatusLabelKey = status => status === 'open' ? 'deviationStatusOpen' : status;

// A reference of a deviation is presented by the title and the code of the
// linked record, resolved against the data the shell already loaded. The
// identifier is never printed in full: an unresolved link keeps its type label
// plus a short reference, and the caller keeps the full value in the data-*
// attributes of the row for the technical read.
export const DEVIATION_LINK_TYPE_KEYS = Object.freeze({
  site_progress_item: 'coreProgressItem', task: 'tasks', diary: 'diary',
});
export function shortReference(id) {
  const value = String(id ?? '');
  if (!value) return '';
  return value.length > 16 ? `${value.slice(0, 8)}…${value.slice(-4)}` : value;
}
const linkedText = value => String(value ?? '').trim();
export function deviationLinkLabel(link, {
  t = key => key, tasks = [], progressItems = [], diary = [],
} = {}) {
  const entityType = link?.entityType ?? link?.entity_type ?? null;
  const entityId = link?.entityId ?? link?.entity_id ?? null;
  const sources = { site_progress_item: progressItems, task: tasks, diary };
  const source = sources[entityType];
  const rows = Array.isArray(source) ? source : [];
  const record = rows.find(row => row?.id === entityId) || null;
  // A diary entry has neither title nor code: its day identifies it.
  const title = linkedText(record?.title) || linkedText(record?.description)
    || (entityType === 'diary' ? linkedText(record?.date) : '');
  const code = linkedText(record?.code) || linkedText(record?.wbsCode)
    || linkedText(record?.wbs_code) || linkedText(record?.wbs);
  const parts = [title, code].filter(Boolean);
  return {
    entityType, entityId,
    typeLabel: t(DEVIATION_LINK_TYPE_KEYS[entityType] || 'coreReference'),
    resolved: parts.length > 0,
    label: parts.length ? parts.join(' · ') : shortReference(entityId),
  };
}
// Presentation groups preserve each record and its precise official status.
export function groupDeviationRows(records = []) {
  const groups = [
    { label: 'deviationsGroupOpen', statuses: ['open', 'approved'] },
    { label: 'deviationsGroupInProgress', statuses: ['in_progress'] },
    { label: 'deviationsGroupToClose', statuses: ['work_completed'] },
    { label: 'deviationsGroupClosed', statuses: ['closed', 'rejected'] },
  ].map(group => ({ ...group, rows: records.filter(row => group.statuses.includes(row.status)) }));
  const unknown = records.filter(row => !DEVIATION_STATUSES.includes(row.status));
  if (unknown.length) groups.push({ label: 'coreUnmappedStatus', statuses: [], rows: unknown });
  return groups;
}
export const IMPACT_STATUSES = ['open', 'notification_sent', 'submitted', 'closed'];
export const IMPACT_RESULTS = ['settled', 'dropped', 'rejected'];
export const TOOL_STATUSES = Object.freeze(['available', 'in_use', 'maintenance', 'retired']);
export const TOOL_STATUS_LABELS = Object.freeze({
  available: 'toolStatusAvailable', in_use: 'toolStatusInUse',
  maintenance: 'toolStatusMaintenance', retired: 'toolStatusRetired',
});
// The five hubs replace the three sidebar groups. Every live view except
// `sites`, `reporting` and `report` lives in exactly one hub: sites stay in
// the site selector and in the "more" sheet, and reporting is reached from
// the overview and the settings. No view appears in two hubs.
// S5: `hse` is excluded from the initial scope (G1), so the hubs carry no
// entry for it in any preset or grant. The view stays routable in APP_VIEWS:
// a deep link lands on the explicit exclusion notice instead of data.
export const NAV_HUBS = Object.freeze([
  Object.freeze({ id: 'regia', label: 'hubRegia', items: Object.freeze(['today', 'exceptions', 'overview', 'lookahead']) }),
  Object.freeze({ id: 'execution', label: 'hubExecution', items: Object.freeze(['tasks', 'diary', 'progress', 'deviations', 'bookings', 'wbs']) }),
  Object.freeze({ id: 'assurance', label: 'hubAssurance', items: Object.freeze(['itp', 'wirs', 'quality', 'punch', 'handover', 'areas', 'certifications']) }),
  Object.freeze({ id: 'logistics', label: 'hubLogistics', items: Object.freeze(['logistics', 'places', 'assets', 'tools']) }),
  Object.freeze({ id: 'governance', label: 'hubGovernance', items: Object.freeze(['documents', 'correspondence', 'client_messages', 'impacts', 'workforce_presence', 'registry']) }),
]);
const strictModules = new Set(['logistics', 'workforce_names', 'workforce_presence', 'registry', 'documents', 'quality']);
// The correspondence register is not a separate grant: it lives inside the
// strict documents module, exactly like the register it extends. The work
// inspection requests live inside the strict quality module for the same reason.
// Exceptions has no alias and no module of its own (S4-I1): it is a
// cross-module aggregate the server already gates rule by rule, so the view
// stays visible independently of the strict quality module. With no alias
// and no module entry, visibleModules admits it unless explicitly denied.
const moduleAliases = Object.freeze({ correspondence: 'documents', wirs: 'quality', itp: 'quality', punch: 'quality', lookahead: 'tasks' });
// S4-I2: the documents *view* is Core consultation and stays navigable without
// the strict module (the server answers only emitted documents to a member
// without it). The unconditional list is matched on the view name, not on the
// alias target, so `correspondence` — aliased to the same strict module —
// stays gated on the actual grant and does not become visible through it.
const alwaysVisibleViews = new Set(['sites', 'overview', 'today', 'places', 'assets', 'handover', 'areas', 'documents']);
export function visibleModules(items, modules = {}) {
  return items.filter(module => {
    const target = moduleAliases[module] ?? module;
    return alwaysVisibleViews.has(module) ||
      (strictModules.has(target) ? modules[target] === true || modules[target] === 1 : modules[target] !== false);
  });
}
// F-20: the shell offers a view only when the role can really read it. The
// viewer is the only active site role the server denies on HSE and
// certifications (`corePermissions`), so those two views leave its navigation;
// every other role keeps exactly the views it has today. A deep link still
// lands on the permission-denied page: the filter mirrors the permission, it
// hides nothing.
export function roleVisibleViews(views, role) {
  if (role !== 'viewer') return views;
  const { hse, certifications } = corePermissions(role);
  return views.filter(view => (view === 'hse' ? hse : view === 'certifications' ? certifications : true));
}
// The hubs with their visible items, in fixed order. A hub whose every view
// is denied disappears from the shell instead of showing an empty section.
export function navHubs(modules = {}, role = null) {
  return NAV_HUBS
    .map(hub => ({ id: hub.id, label: hub.label, items: roleVisibleViews(visibleModules(hub.items, modules), role) }))
    .filter(hub => hub.items.length);
}
export function hubForView(view) {
  return NAV_HUBS.find(hub => hub.items.includes(view)) || null;
}
export function toolStatusLabelKey(status) {
  return TOOL_STATUS_LABELS[status] || 'coreUnknown';
}
export function toolCompanies(tools = []) {
  return [...new Set(tools.map(tool => tool?.company).filter(company => typeof company === 'string' && company))].sort();
}
export function filterTools(tools = [], { company = '', status = '' } = {}) {
  return tools.filter(tool => (!company || tool.company === company) && (!status || tool.status === status))
    .sort((a, b) => {
      if (a.company == null && b.company != null) return 1;
      if (a.company != null && b.company == null) return -1;
      return String(a.company ?? '').localeCompare(String(b.company ?? ''), 'en', { numeric: true })
        || String(a.name ?? '').localeCompare(String(b.name ?? ''), 'en', { numeric: true })
        || String(a.id ?? '').localeCompare(String(b.id ?? ''));
    });
}
// H3-6d: the structured medical category is excluded from the initial release.
// The category menus and filters are built from this list, so the excluded
// category is not offered; legacy rows never reach the client.
export const CERT_CATEGORIES = Object.freeze(['qualification', 'training', 'other']);
export const CERT_STATUSES = Object.freeze(['expired', 'expiring', 'valid', 'no_expiry']);
export const certCategoryLabelKey = category => CERT_CATEGORIES.includes(category) ? `certCategory_${category}` : 'coreUnknown';
export const certStatusLabelKey = status => CERT_STATUSES.includes(status) ? `certStatus_${status}` : 'coreUnknown';
export function filterCertifications(certifications = [], { employee = '', category = '', status: state = '' } = {}) {
  return certifications.filter(cert => (!employee || cert.employee_id === employee)
    && (!category || cert.category === category) && (!state || cert.status === state));
}
export function certificationCounts(certifications = []) {
  const counts = { expired: 0, expiring: 0, valid: 0, no_expiry: 0 };
  for (const cert of certifications) if (counts[cert.status] !== undefined) counts[cert.status] += 1;
  return counts;
}
export function impactTransitions(status) {
  return [...({ open: ['notification_sent', 'closed'], notification_sent: ['submitted'], submitted: ['closed'], closed: [] }[status] || [])];
}
export function corePermissions(role) {
  const edit = ['editor', 'owner', 'demo_user'].includes(role);
  const write = edit || role === 'verifier';
  return { book: edit, transition: ['owner', 'verifier', 'demo_user'].includes(role),
    steps: edit, assign: ['owner', 'demo_user'].includes(role),
    tools: edit, certifications: write, certificationWrite: edit,
    hse: HSE_READ_ROLES.includes(role), hseWrite: HSE_WRITE_ROLES.includes(role) };
}
export const HSE_TYPES = Object.freeze(['near_miss', 'accident', 'observation', 'inspection', 'external_visit']);
// What a person can type by hand: the other two come from the inspection flow.
export const HSE_MANUAL_TYPES = Object.freeze(['near_miss', 'accident', 'observation']);
export const HSE_SEVERITIES = Object.freeze(['low', 'medium', 'high']);
export function filterHseEvents(events = [], { type = '', severity = '', from = '', to = '' } = {}) {
  return events.filter(row => (!type || row.type === type) && (!severity || row.severity === severity)
    && (!from || row.occurredOn >= from) && (!to || row.occurredOn <= to))
    .sort((a, b) => b.occurredOn.localeCompare(a.occurredOn) || a.id.localeCompare(b.id));
}
export function hseCounts(events = []) {
  const byType = Object.fromEntries(HSE_TYPES.map(type => [type, 0]));
  for (const row of events) if (Object.hasOwn(byType, row.type)) byType[row.type] += 1;
  return { ...byType, total: events.length };
}
// Which offline banner to show, if any. A missing service worker never raises a permanent
// error while the app is online; the storage message is reserved for a broken IndexedDB.
export function offlineBannerState({ offline = false, storageError = false, swUnavailable = false, pending = 0 } = {}) {
  const queued = pending > 0;
  return {
    visible: Boolean(offline || storageError || queued || (swUnavailable && (offline || queued))),
    offline: Boolean(offline),
    storage: Boolean(storageError),
    serviceWorker: Boolean(swUnavailable && (offline || queued)),
    pending: queued ? pending : 0,
  };
}
// Exact matching, nulls last and ID tie-breaking keep imported lists stable without mutating the cache.
export function filterSortRecords(records, filters = {}, sort = [{ key: 'title' }]) {
  return records.filter(row => Object.entries(filters).every(([key, value]) =>
    value === '' || value === undefined || row[key] === value)).sort((a, b) => {
    for (const { key, descending = false } of sort) {
      const av = a[key], bv = b[key];
      if (av == null && bv == null) continue;
      if (av == null) return 1;
      if (bv == null) return -1;
      const order = typeof av === 'number' && typeof bv === 'number' ? av - bv
        : String(av).localeCompare(String(bv), 'en', { numeric: true });
      if (order) return descending ? -order : order;
    }
    return String(a.id).localeCompare(String(b.id));
  });
}
// Add decimal amounts without losing PostgreSQL NUMERIC precision or assuming a currency.
function decimalTotal(values) {
  if (!values.length) return '0';
  let total = 0n, scale = 0, known = 0;
  for (const value of values) {
    if (value == null) continue;
    const match = /^([+-]?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(String(value));
    if (!match) continue;
    let digits = BigInt(`${match[1] === '-' ? '-' : ''}${match[2]}${match[3] || ''}`);
    let places = (match[3]?.length || 0) - Number(match[4] || 0);
    if (places < 0) { digits *= 10n ** BigInt(-places); places = 0; }
    const nextScale = Math.max(scale, places);
    total = total * 10n ** BigInt(nextScale - scale) + digits * 10n ** BigInt(nextScale - places);
    scale = nextScale; known++;
  }
  if (!known) return null;
  const sign = total < 0n ? '-' : '', digits = (total < 0n ? -total : total).toString().padStart(scale + 1, '0');
  return sign + (scale ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}` : digits);
}
export function impactTotals(records) {
  return { claimAmount: decimalTotal(records.map(row => row.claimAmount)), settlementAmount: decimalTotal(records.map(row => row.settlementAmount)),
    missingClaim: records.filter(row => row.claimAmount == null).length, missingSettlement: records.filter(row => row.settlementAmount == null).length };
}
export function groupBookings(bookings, workDays, employees, items) {
  const days = new Map(workDays.map(row => [row.id, row])), people = new Map(employees.map(row => [row.id, row]));
  const progress = new Map(items.map(row => [row.id, row])), groups = new Map();
  const groupFor = (day, workDayId) => {
    const date = day?.operationalDate ?? null, employeeId = day?.employeeId ?? null;
    // Keep unresolved work days separate rather than inventing a shared employee.
    const key = JSON.stringify([day?.siteId ?? null, date, employeeId ?? workDayId]);
    if (!groups.has(key)) groups.set(key, { date, employeeId, employee: people.get(employeeId), workDays: [], rows: [] });
    return groups.get(key);
  };
  for (const day of workDays) groupFor(day, day.id).workDays.push(day);
  for (const booking of bookings) {
    const day = days.get(booking.workDayId), employee = people.get(day?.employeeId);
    const group = groupFor(day, booking.workDayId);
    group.rows.push({ ...booking, day, employee, item: progress.get(booking.siteProgressItemId), employeeNo: employee?.employeeNo ?? null });
  }
  const result = [...groups.values()].map(group => {
    // Source totals count each work day once, even when it has several bookings.
    const sourceWorkTime = sourceHours(group.workDays, 'workTime');
    const sourceBookedHours = sourceHours(group.workDays, 'bookedHours');
    const sourceOpenHours = sourceHours(group.workDays, 'openHours');
    const appBookedHours = Number(decimalTotal(group.rows.map(row => row.hours)));
    const missing = Object.entries({ sourceWorkTime, sourceBookedHours, sourceOpenHours })
      .filter(([, value]) => value == null).map(([field]) => field);
    const variance = sourceWorkTime == null || sourceBookedHours == null ? null
      : Number(decimalTotal([sourceWorkTime, -sourceBookedHours, -appBookedHours]));
    return { ...group, sourceWorkTime, sourceBookedHours, sourceOpenHours, appBookedHours, variance, missing,
      employeeNo: group.employee?.employeeNo ?? null,
      rows: filterSortRecords(group.rows, {}, [{ key: 'siteProgressItemId' }]) };
  });
  return filterSortRecords(result, {}, [{ key: 'date', descending: true }, { key: 'employeeNo' }, { key: 'employeeId' }]);
}

// A partial source total is unknown; missing input must never become zero.
function sourceHours(workDays, field) {
  if (!workDays.length || workDays.some(day => day[field] == null)) return null;
  return Number(decimalTotal(workDays.map(day => day[field])));
}

export function weeklyBookingHours(bookedWeeks, workDays) {
  const byWeek = new Map(bookedWeeks.map(row => [row.week, { week: row.week, appBookedHours: row.hours,
    hoursExact: row.hoursExact ?? row.hours, workDays: [] }]));
  for (const day of workDays) {
    if (!validDate(day.operationalDate)) continue;
    const date = new Date(`${day.operationalDate}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
    const week = date.toISOString().slice(0, 10);
    if (!byWeek.has(week)) byWeek.set(week, { week, appBookedHours: 0, hoursExact: 0, workDays: [] });
    byWeek.get(week).workDays.push(day);
  }
  return [...byWeek.values()].sort((a, b) => a.week.localeCompare(b.week)).slice(-6)
    .map(({ week, appBookedHours, hoursExact, workDays: days }) => ({ week, appBookedHours, hoursExact,
      sourceWorkTime: sourceHours(days, 'workTime') }));
}
export function progressWithHours(items, bookings) {
  const hours = new Map();
  for (const row of bookings) hours.set(row.siteProgressItemId, (hours.get(row.siteProgressItemId) || 0) + Number(row.hours));
  return items.map(item => ({ ...item, bookedHours: item.bookedHours ?? hours.get(item.id) ?? 0 }));
}
export function flattenWbs(nodes) {
  return nodes.flatMap(node => [node, ...flattenWbs(node.children || [])]);
}
// A text hint for human review, never detection of the contents of an image.
export function hseAttachmentNeedsReview(filename = '', description = '') {
  return /(?:^|[^\p{L}])(?:person(?:a|e|s)?|people|infortuni(?:o)?|ferit[aeoi]|sangue|vis[oi]|volt[oi]|injur(?:y|ies|ed)|wound(?:s|ed)?|blood(?:y)?|faces?)(?=$|[^\p{L}])/iu.test(`${filename} ${description}`);
}

export const INSPECTION_STATUSES = ['ok', 'due_soon', 'overdue', 'failed', 'never'];
export function inspectionStatusLabelKey(status) {
  return INSPECTION_STATUSES.includes(status) ? `inspectionStatus_${status}` : 'coreUnknown';
}
export function inspectionOutcomeLabelKey(outcome) {
  return ['pass', 'pass_with_notes', 'fail'].includes(outcome) ? `inspectionOutcome_${outcome}` : 'coreUnknown';
}
export function inspectionModeLabelKey(mode) {
  return ['internal', 'external'].includes(mode) ? `inspectionMode_${mode}` : 'coreUnknown';
}
export function inspectionItemResultLabelKey(result) {
  return ['ok', 'not_ok', 'na', 'not_verified'].includes(result) ? `inspectionItemResult_${result}` : 'coreUnknown';
}
export const INSPECTION_WORKFLOW_STATUSES = Object.freeze(['submitted', 'reviewed', 'closed', 'reopened']);
export const inspectionWorkflowStatusLabelKey = status =>
  INSPECTION_WORKFLOW_STATUSES.includes(status) ? `inspectionWorkflow_${status}` : 'coreUnknown';

const inspectionTransitions = [
  { from: 'submitted', to: 'reviewed', permission: 'transition', requiresNote: true },
  { from: 'reviewed', to: 'closed', permission: 'transition', requiresNote: false },
  { from: 'closed', to: 'reopened', permission: 'hseWrite', requiresNote: true },
];
export function inspectionStatusActions(status, permissions) {
  return inspectionTransitions.filter(({ from, permission }) => from === status && permissions[permission])
    .map(({ to, requiresNote }) => ({ to, requiresNote }));
}

export const FINDING_KINDS = Object.freeze(['observation', 'non_conformity', 'immediate_danger', 'recommendation', 'to_verify']);
export const FINDING_STATUSES = Object.freeze(['open', 'actioned', 'corrected', 'verified', 'closed', 'reopened']);
export const findingKindLabelKey = kind => FINDING_KINDS.includes(kind) ? `findingKind_${kind}` : 'coreUnknown';
export const findingStatusLabelKey = status => FINDING_STATUSES.includes(status) ? `findingStatus_${status}` : 'coreUnknown';
export const findingSeverityLabelKey = severity => HSE_SEVERITIES.includes(severity) ? `hseSeverity_${severity}` : 'coreUnknown';

const findingTransitions = [
  { to: 'actioned', from: ['open'], permission: 'hseWrite', requiresNote: false },
  { to: 'corrected', from: ['open', 'actioned'], permission: 'hseWrite', requiresNote: true },
  { to: 'verified', from: ['corrected'], permission: 'transition', requiresNote: true },
  { to: 'closed', from: ['verified'], permission: 'transition', requiresNote: false },
  { to: 'reopened', from: ['closed'], permission: 'hseWrite', requiresNote: true },
];
export function findingStatusActions(status, permissions) {
  return findingTransitions.filter(({ from, permission }) => from.includes(status) && permissions[permission])
    .map(({ to, requiresNote }) => ({ to, requiresNote }));
}

export function inspectionPhotoRequired({ result, evidence_required_on, evidenceMissing }) {
  return ['not_ok', 'not_verified'].includes(result)
    && (evidenceMissing ?? evidence_required_on?.split(/[\s,]+/).includes(result) ?? false);
}
export function inspectionSuggestion(items = []) {
  const { missing } = inspectionProgress(items);
  const reasons = missing.map(itemCode => ({ code: 'INSPECTION_ITEMS_INCOMPLETE', itemCode }));
  if (!items.length) reasons.push({ code: 'INSPECTION_ITEMS_INCOMPLETE', itemCode: null });
  const negative = item => item.result === 'not_ok' || item.result === 'not_verified';
  for (const item of items) {
    if (item.result === 'na' && item.na_requires_reason !== false && !(typeof item.note === 'string' && item.note.trim())) {
      reasons.push({ code: 'INSPECTION_NA_NOTE_REQUIRED', itemCode: item.code });
    }
    if (item.critical === true && negative(item)) {
      reasons.push({ code: item.result === 'not_ok' ? 'INSPECTION_CRITICAL_NOT_OK' : 'INSPECTION_CRITICAL_NOT_VERIFIED',
        itemCode: item.code });
    }
  }
  if (!items.length || missing.length || reasons.some(reason => reason.code === 'INSPECTION_NA_NOTE_REQUIRED')) {
    return { outcome: null, reasons };
  }
  if (reasons.length) return { outcome: 'fail', reasons };
  return { outcome: items.some(negative) ? 'pass_with_notes' : 'pass', reasons };
}
export function inspectionProgress(items = []) {
  const missing = items.filter(item => !['ok', 'not_ok', 'na', 'not_verified'].includes(item.result)).map(item => item.code);
  return { answered: items.length - missing.length, total: items.length, missing };
}
export function inspectionPayload({ asset, siteId, fields, items }) {
  return {
    siteId, assetId: asset.id, performedOn: fields.performedOn, performedBy: fields.performedBy,
    performerRole: fields.performerRole ?? '', mode: fields.mode, outcome: fields.outcome, notes: fields.notes ?? '',
    items: items.map(item => ({ code: item.code, result: item.result,
      ...(['not_ok', 'na'].includes(item.result) ? { note: item.note ?? '' } : {}) })),
  };
}
export function inspectionTally(items = []) {
  const tally = { ok: 0, notOk: 0, na: 0, total: items.length };
  for (const item of items) {
    if (item.result === 'ok') tally.ok++;
    else if (item.result === 'not_ok') tally.notOk++;
    else if (item.result === 'na') tally.na++;
  }
  return tally;
}
export function sortInspections(rows = []) {
  return [...rows].sort((a, b) => String(b.performedOn ?? '').localeCompare(String(a.performedOn ?? ''))
    || (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
}
export function filterHseAssets(assets = [], { category = '', status = '' } = {}) {
  return assets.filter(row => (!category || row.category === category) && (!status || row.status === status));
}
export function sortHseAssets(assets = [], order = 'due') {
  return [...assets].sort((a, b) => {
    if (order === 'name') return String(a.name ?? '').localeCompare(String(b.name ?? ''), ['it', 'en']);
    const key = order === 'last' ? 'lastInspectionOn' : 'nextDueOn';
    const av = a[key], bv = b[key];
    if (av == null && bv == null) return 0;
    if (av == null) return 1;
    if (bv == null) return -1;
    return order === 'last' ? bv.localeCompare(av) : av.localeCompare(bv);
  });
}
export function hseAssetCounts(assets = []) {
  const counts = { ok: 0, due_soon: 0, overdue: 0, failed: 0, never: 0, total: assets.length };
  for (const row of assets) if (INSPECTION_STATUSES.includes(row.status)) counts[row.status]++;
  return counts;
}
