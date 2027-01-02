import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

import { messages } from '../app/i18n.mjs';
import {
  createApi, weeklyCommitmentFromApi, weeklyCommitmentPayload, weeklyConstraintFromApi,
  weeklyConstraintPayload, weeklyPpcFromApi,
} from '../app/api.mjs';
import { initialView, navHubs, visibleModules } from '../app/domain.mjs';
import { NAV_ITEMS, navLabel } from '../app/navigation.mjs';
import {
  LOOKAHEAD_WEEKS, WEEKLY_LIST_LIMIT, WEEKLY_LOOKAHEAD_MAX, WEEKLY_LOOKAHEAD_MIN,
  WEEKLY_STATUSES, WEEKLY_REASON_CODES, WEEKLY_CONFIRMATION_FORMS,
  WEEKLY_PROPOSE_ROLES, WEEKLY_PUBLISH_ROLES, WEEKLY_VERIFY_ROLES,
  WEEKLY_TRANSCRIBE_ROLES, WEEKLY_ACTIONS, WEEKLY_NOTE_REQUIRED_REASONS,
  WEEKLY_CONSTRAINT_KINDS, WEEKLY_CONSTRAINT_REFS, WEEKLY_CONSTRAINT_REF_KINDS,
  weekStart, addDays, weeksBetween,
  normalizeCommitment, normalizeCommitmentEvent, normalizeCommitmentConstraint, normalizeWeekPpc,
  weeklyStatusKey, weeklyReasonKey, weeklyFormKey, weeklyEventKey, weeklyPpcStatusKey,
  weeklyConstraintKindKey,
  weeklyActions, weeklyCanPropose, weeklyCanPublish, weeklyCanVerify, weeklyInstantIso,
  weeklyInstantLabel, weeklyDayLabel,
  weeklyPpcMarkup, weeklyWeekNavMarkup, weeklyLookaheadMarkup, weeklyListMarkup,
  weeklyDetailMarkup, weeklyCreateFormMarkup, weeklyTakeFormMarkup, weeklyOutcomeFormMarkup,
  weeklyConstraintCountMarkup, weeklyConstraintsMarkup, weeklyConstraintFormMarkup,
  weeklyConstraintFieldState, weeklyConstraintInput,
  weeklyErrorMessage, weeklyConstraintErrorMessage, weeklyMessageKeys,
} from '../app/weekly-commitments-ui.mjs';

const moduleSource = await readFile(new URL('../app/weekly-commitments-ui.mjs', import.meta.url), 'utf8');
const appSource = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
const swSource = await readFile(new URL('../app/sw.js', import.meta.url), 'utf8');
const cssSource = await readFile(new URL('../app/styles.css', import.meta.url), 'utf8');
const browserC03 = await readFile(new URL('./browser-c03.cjs', import.meta.url), 'utf8');
const browserQuality = await readFile(new URL('./browser-quality.cjs', import.meta.url), 'utf8');
const browserAssets = await readFile(new URL('./browser-assets.cjs', import.meta.url), 'utf8');
const browserPlaces = await readFile(new URL('./browser-places.cjs', import.meta.url), 'utf8');

const t = key => messages.it[key] ?? key;
const esc = value => String(value ?? '').replace(/[&<>"']/g,
  character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const tKeys = key => key;
const context = (extra = {}) => ({ t: tKeys, esc, language: 'it', ...extra });

const commitment = (extra = {}) => ({
  id: 'commitment-1', site_id: 'site-1', task_id: 'task-1',
  result: 'Synthetic result delivered', criterion: 'Observable criterion met',
  promised_day: '2026-01-08', deadline_at: '2026-01-09T05:00:00.000Z',
  status: 'preso', responsible_kind: 'crew', responsible_name: 'Example crew',
  task_title: 'Synthetic task', task_status: 'todo', task_company: 'Synthetic company',
  ...extra,
});
// Rows of weekly_commitment_constraints as the wire sends them (snake_case).
const constraint = (extra = {}) => ({
  id: 'constraint-1', commitment_id: 'commitment-1', kind: 'access', ref_kind: null, ref_id: null,
  label: 'Permit for the night shift', ref_label: null, display_label: 'Permit for the night shift',
  note: null, created_by: 'user-1', created_at: '2026-01-05T08:00:00.000Z', frozen: false,
  ...extra,
});
const LOOKAHEAD_PAST_WEEKS = Number(/const LOOKAHEAD_PAST_WEEKS = (\d+);/.exec(appSource)?.[1]);
// The text a reader sees: the tags go away with their attributes.
const visibleText = markup => markup.replace(/<[^>]*>/g, ' ');

// A form as the shell reads it: named controls, the reference options and the
// dataset the submission path uses.
function fakeForm(values = {}, dataset = {}) {
  const control = (name, extra = {}) => ({ name, value: values[name] ?? '', ...extra });
  const refKind = {
    ...control('ref_kind'),
    options: ['', ...WEEKLY_CONSTRAINT_REF_KINDS].map(value => ({ value, disabled: false })),
  };
  const refFields = [{ hidden: true }, { hidden: true }];
  return {
    dataset: { ...dataset },
    elements: {
      kind: control('kind'), ref_kind: refKind, ref_id: control('ref_id', { required: false }),
      label: control('label', { required: false }), note: control('note'),
    },
    querySelectorAll: selector => (selector === '[data-constraint-ref]' ? refFields : []),
    refFields,
  };
}
class FakeFormData {
  constructor(form) { return Object.entries(form.elements).map(([name, control]) => [name, control.value]); }
}

// Runs the real lookahead block extracted from app.mjs with stubbed shell
// globals so the async cache and week-selection behaviour can be exercised.
function lookaheadUi({
  week = '2026-01-05',
  list = async () => [],
  ppc = async () => ({ status: 'no_plan', published: false }),
  detail = async () => null,
  assignable = async () => [],
  tasks = async () => [],
} = {}) {
  const nodes = {
    '#main': { innerHTML: '', insertAdjacentHTML(_where, html) { this.innerHTML += html; } },
    '#lookahead-strip': { innerHTML: '' },
    '#lookahead-current': { innerHTML: '', insertAdjacentHTML(_where, html) { this.innerHTML += html; } },
  };
  const modalCalls = [];
  const toasts = [];
  const context = {
    view: 'lookahead',
    session: { user: { id: 'user-1' } },
    siteId: 'site-1',
    offline: false,
    navigator: { onLine: true },
    moduleVisible: () => true,
    role: () => 'owner',
    language: 'it',
    currentSite: () => ({ id: 'site-1', time_zone: 'UTC' }),
    timeZoneForSite: site => site?.time_zone ?? 'UTC',
    t: key => messages.it[key] ?? key,
    esc,
    heading: (title, _subtitle, actions = '') => `<h1>${title}</h1>${actions}`,
    empty: (title, hint) => `<div class="empty">${title}:${hint}</div>`,
    button: (key, command) => `<button type="button" data-command="${command}">${key}</button>`,
    $: selector => nodes[selector],
    freshApi: {
      listCommitments: list, getWeekPpc: ppc, getCommitment: detail,
      listAssignable: assignable, listTasks: tasks,
      createCommitment: async () => null, takeCommitment: async () => null,
      closeCommitment: async () => null, publishWeek: async () => null,
      addCommitmentConstraint: async () => null, removeCommitmentConstraint: async () => null,
    },
    weeklyCache: new Map(),
    weeklyLoading: new Map(),
    lookaheadDetailCache: new Map(),
    lookaheadMembersCache: new Map(),
    lookaheadCount: LOOKAHEAD_WEEKS,
    lookaheadOffset: 0,
    lookaheadDetailId: null,
    lookaheadDetailNotice: '',
    lookaheadEpoch: 0,
    lookaheadPublishKey: null,
    lookaheadPublishing: false,
    LOOKAHEAD_PAST_WEEKS,
    WEEKLY_LIST_LIMIT,
    WEEKLY_NOTE_REQUIRED_REASONS,
    weekStart, addDays, operationalDay: () => ({ date: week, shift: 'day' }),
    normalizeCommitment, normalizeWeekPpc, weeklyPpcMarkup, weeklyWeekNavMarkup,
    weeklyLookaheadMarkup, weeklyListMarkup, weeklyDetailMarkup, weeklyErrorMessage,
    weeklyStatusKey, weeklyReasonKey, weeklyFormKey,
    weeklyCanPropose, weeklyCanPublish, weeklyCanVerify, weeklyActions, weeklyInstantIso,
    weeklyCreateFormMarkup, weeklyTakeFormMarkup, weeklyOutcomeFormMarkup,
    weeklyConstraintFieldState, weeklyConstraintInput, weeklyConstraintErrorMessage,
    toast(message) { toasts.push(message); },
    showModal(title, content) {
      context.modalVersion = (context.modalVersion || 0) + 1;
      modalCalls.push({ title, content });
    },
    closeModal() {}, modalVersion: 0,
    FormData: FakeFormData,
    render() {},
  };
  const block = appSource.slice(appSource.indexOf('function lookaheadViewContext('),
    appSource.indexOf('function renderItp()'));
  runInNewContext(block + `
    this.__lookahead = { renderLookahead, invalidateLookahead, lookaheadSelectedWeek,
      lookaheadOffsetBounds, lookaheadFutureWeeks, loadLookaheadWeekData, loadLookaheadDetail,
      loadLookaheadMembers, weeklyIdempotencyKey, showLookaheadCreate, openLookaheadAction,
      publishLookaheadWeek, submitWeeklyForm, syncWeeklyConstraintFields, removeLookaheadConstraint };
  `, context);
  Object.assign(context, context.__lookahead);
  context.render = () => context.renderLookahead();
  // The real command handlers are extracted from the shell so their resets can
  // be exercised against the lookahead state.
  const commandLines = appSource.split('\n')
    .filter(line => /^\s+'lookahead-(reload|back|week-prev|week-next|open|new|publish|action-[a-z]+|constraint-remove)':/.test(line));
  runInNewContext(`this.__commands = {\n${commandLines.join('\n')}\n};`, context);
  return { context, nodes, modalCalls, toasts };
}

test('weekly message keys exist in both languages and IT/EN parity holds', () => {
  assert.deepEqual(Object.keys(messages.it).sort(), Object.keys(messages.en).sort());
  for (const key of weeklyMessageKeys) {
    assert.equal(typeof messages.it[key], 'string', `it: ${key} is missing`);
    assert.equal(typeof messages.en[key], 'string', `en: ${key} is missing`);
  }
  assert.equal(messages.it.lookahead, 'Lookahead settimanale');
  assert.equal(messages.en.lookahead, 'Weekly lookahead');
  assert.deepEqual([...WEEKLY_STATUSES], ['proposto', 'preso', 'mantenuto', 'mancato', 'annullato']);
  assert.equal(WEEKLY_REASON_CODES.length, 12);
  assert.deepEqual([...WEEKLY_CONFIRMATION_FORMS], ['structured_confirmation', 'diary_entry', 'attachment']);
  assert.equal(LOOKAHEAD_WEEKS, 4);
  assert.equal(WEEKLY_LOOKAHEAD_MIN, 3);
  assert.equal(WEEKLY_LOOKAHEAD_MAX, 6);
  assert.equal(WEEKLY_LIST_LIMIT, 500);
  assert.deepEqual([...WEEKLY_PROPOSE_ROLES], ['owner', 'editor', 'demo_user']);
  assert.deepEqual([...WEEKLY_PUBLISH_ROLES], ['owner', 'editor']);
  assert.deepEqual([...WEEKLY_VERIFY_ROLES], ['owner', 'verifier']);
});

test('week helpers follow the Monday rule and never use the browser time zone', () => {
  assert.equal(weekStart('2026-01-08'), '2026-01-05');
  assert.equal(weekStart('2026-01-05'), '2026-01-05');
  assert.equal(weekStart('2026-01-11'), '2026-01-05');
  assert.equal(addDays('2026-01-05', 7), '2026-01-12');
  assert.equal(addDays('2026-12-28', 7), '2027-01-04');
  assert.equal(weeksBetween('2026-01-05', '2026-01-19'), 2);
  assert.equal(weeksBetween('', '2026-01-19'), 0);
});

test('normalizers accept snake_case wire rows and camelCase rows', () => {
  const fromWire = normalizeCommitment(commitment({
    events: [{ id: 'event-1', action: 'taken', from_status: 'proposto', to_status: 'preso',
      actor_id: 'user-1', recorded_by_id: 'user-1', at: '2026-01-06T08:00:00.000Z' }],
  }));
  assert.equal(fromWire.status, 'preso');
  assert.equal(fromWire.promisedDay, '2026-01-08');
  assert.equal(fromWire.deadlineAt, '2026-01-09T05:00:00.000Z');
  assert.equal(fromWire.taskTitle, 'Synthetic task');
  assert.equal(fromWire.events[0].fromStatus, 'proposto');
  assert.equal(fromWire.events[0].recordedById, 'user-1');
  const fromCamel = normalizeCommitment({
    id: 'commitment-2', siteId: 'site-1', promisedDay: '2026-01-09', deadlineAt: '2026-01-10T05:00:00.000Z',
    events: [{ id: 'event-2', action: 'kept', fromStatus: 'preso', toStatus: 'mantenuto', reasonCode: 'materials' }],
  });
  assert.equal(fromCamel.promisedDay, '2026-01-09');
  assert.equal(fromCamel.events[0].toStatus, 'mantenuto');
  assert.equal(fromCamel.events[0].reasonCode, 'materials');
  assert.equal(normalizeCommitmentEvent(null), null);

  const noPlan = normalizeWeekPpc(null);
  assert.equal(noPlan.status, 'no_plan');
  assert.equal(noPlan.applicable, false);
  assert.equal(noPlan.numerator, 0);
  assert.equal(noPlan.denominator, 0);
  assert.equal(noPlan.percentage, null);
  const published = normalizeWeekPpc({
    published: true, status: 'provisional', applicable: true, provisional: true,
    numerator: 4, denominator: 6, percentage: 66.7, open_outcomes: 2,
    cancellations: [{ reason: 'materials', count: 1 }],
    added_after_publication: { total: 3, open: 1, kept: 1 },
    snapshot_id: 'snapshot-1', version: 2, published_at: '2026-01-05T07:00:00.000Z',
  });
  assert.equal(published.status, 'provisional');
  assert.equal(published.open_outcomes, 2);
  assert.deepEqual(published.added_after_publication, { total: 3, open: 1, kept: 1 });
  assert.deepEqual(published.cancellations, [{ reason: 'materials', count: 1 }]);
});

test('the PPC normalizer accepts camelCase from the real api client and snake_case rows', async () => {
  const reply = value => ({ status: 200, ok: true, headers: { get: () => null }, json: async () => value });
  const api = createApi({
    baseUrl: 'https://api.example.invalid',
    fetchImpl: async () => reply({
      site_id: 'site-1', week_start: '2026-01-05', published: true, status: 'provisional',
      applicable: true, provisional: true, numerator: 4, denominator: 6, percentage: 66.7,
      open_outcomes: 2, cancellations: [{ reason: 'materials', count: 1 }],
      added_after_publication: { total: 3, open: 1, kept: 1 },
      snapshot_id: 'snapshot-1', version: 2, published_at: '2026-01-05T07:00:00.000Z',
    }),
  });
  const fromApi = await api.getWeekPpc('site-1', '2026-01-05');
  // weeklyPpcFromApi produces camelCase keys; the normalizer must read them.
  assert.equal(fromApi.openOutcomes, 2);
  assert.deepEqual(fromApi.addedAfterPublication, { total: 3, open: 1, kept: 1 });
  assert.equal(fromApi.snapshotId, 'snapshot-1');
  assert.equal(fromApi.publishedAt, '2026-01-05T07:00:00.000Z');
  const normalized = normalizeWeekPpc(fromApi);
  assert.equal(normalized.open_outcomes, 2);
  assert.deepEqual(normalized.added_after_publication, { total: 3, open: 1, kept: 1 });
  assert.equal(normalized.snapshot_id, 'snapshot-1');
  assert.equal(normalized.published_at, '2026-01-05T07:00:00.000Z');
  assert.equal(normalized.status, 'provisional');
  // The markup built from the composed client row shows the same counters.
  const markup = weeklyPpcMarkup(fromApi, context());
  assert.match(markup, /weeklyOpenOutcomes: 2/);
  assert.match(markup, /weeklyAddedAfterPublication/);
  assert.match(markup, /weeklyAddedAfterPublication: 3/);
  // Snake_case rows keep working unchanged.
  const snake = normalizeWeekPpc({
    status: 'consolidated', published: true, applicable: true, consolidated: true,
    numerator: 5, denominator: 5, percentage: 100, open_outcomes: 0,
    added_after_publication: { total: 1, open: 0, kept: 1 },
    snapshot_id: 'snapshot-2', version: 1, published_at: '2026-01-05T08:00:00.000Z',
  });
  assert.equal(snake.open_outcomes, 0);
  assert.deepEqual(snake.added_after_publication, { total: 1, open: 0, kept: 1 });
  assert.equal(snake.snapshot_id, 'snapshot-2');
  // A camelCase row with no snake_case fields is accepted as well.
  const camel = normalizeWeekPpc({
    status: 'provisional', published: true, applicable: true, provisional: true,
    numerator: 1, denominator: 2, percentage: 50, openOutcomes: 1,
    addedAfterPublication: { total: 2, open: 1, kept: 1 },
    snapshotId: 'snapshot-3', version: 3, publishedAt: '2026-01-06T08:00:00.000Z',
  });
  assert.equal(camel.open_outcomes, 1);
  assert.deepEqual(camel.added_after_publication, { total: 2, open: 1, kept: 1 });
  assert.equal(camel.snapshot_id, 'snapshot-3');
  assert.equal(camel.published_at, '2026-01-06T08:00:00.000Z');
});

test('constraint rows normalize from the wire and from the client', () => {
  assert.deepEqual([...WEEKLY_CONSTRAINT_KINDS], ['material', 'access', 'hold', 'resource']);
  assert.deepEqual(WEEKLY_CONSTRAINT_REFS.material, ['purchase_order_item']);
  assert.deepEqual(WEEKLY_CONSTRAINT_REFS.hold, ['itp_point']);
  assert.deepEqual(WEEKLY_CONSTRAINT_REFS.resource, ['asset', 'team', 'company']);
  assert.deepEqual(WEEKLY_CONSTRAINT_REFS.access, []);
  assert.deepEqual([...WEEKLY_CONSTRAINT_REF_KINDS],
    ['purchase_order_item', 'itp_point', 'asset', 'team', 'company']);
  assert.equal(weeklyConstraintKindKey('hold'), 'weeklyConstraintKind_hold');
  assert.equal(weeklyConstraintKindKey('wbs'), 'weeklyConstraintKindUnknown');

  const fromWire = normalizeCommitmentConstraint(constraint({
    id: 'constraint-9', kind: 'material', ref_kind: 'purchase_order_item', ref_id: 'po-item-1',
    label: null, ref_label: 'PO-001 · MAT-1 · Synthetic cable', display_label: 'PO-001 · MAT-1 · Synthetic cable',
    note: 'Delivery before the front opens', frozen: true,
  }));
  assert.equal(fromWire.commitmentId, 'commitment-1');
  assert.equal(fromWire.refKind, 'purchase_order_item');
  assert.equal(fromWire.refLabel, 'PO-001 · MAT-1 · Synthetic cable');
  assert.equal(fromWire.displayLabel, 'PO-001 · MAT-1 · Synthetic cable');
  assert.equal(fromWire.createdBy, 'user-1');
  assert.equal(fromWire.frozen, true);
  const fromClient = normalizeCommitmentConstraint({
    id: 'constraint-9', commitmentId: 'commitment-1', kind: 'access', refKind: null, refId: null,
    label: 'Night permit', refLabel: null, displayLabel: 'Night permit', note: null, frozen: false,
  });
  assert.equal(fromClient.displayLabel, 'Night permit');
  assert.equal(fromClient.refKind, null);
  assert.equal(fromClient.frozen, false);
  // Only an explicit true is frozen, and a row without constraints has none.
  assert.equal(normalizeCommitmentConstraint({ id: 'x', frozen: 'true' }).frozen, false);
  assert.equal(normalizeCommitmentConstraint(null), null);
  assert.deepEqual(normalizeCommitment(commitment()).constraints, []);
  assert.equal(normalizeCommitment(commitment({ constraints: [constraint(), null] })).constraints.length, 1);
});

test('status, reason, form, event and PPC keys map to the message catalogue', () => {
  assert.equal(weeklyStatusKey('proposto'), 'weeklyStatusProposto');
  assert.equal(weeklyStatusKey('annullato'), 'weeklyStatusAnnullato');
  assert.equal(weeklyStatusKey('unknown'), 'weeklyStatusUnknown');
  assert.equal(weeklyReasonKey('materials'), 'weeklyReason_materials');
  assert.equal(weeklyReasonKey('unknown'), 'weeklyReasonOther');
  assert.equal(weeklyFormKey('attachment'), 'weeklyFormAttachment');
  assert.equal(weeklyFormKey('unknown'), 'weeklyFormAttachment');
  assert.equal(weeklyEventKey('missed'), 'weeklyEventMissed');
  assert.equal(weeklyEventKey('published'), 'weeklyEventPublished');
  assert.equal(weeklyPpcStatusKey({ status: 'no_plan' }), 'weeklyPpcNoPlan');
  assert.equal(weeklyPpcStatusKey({ status: 'not_applicable' }), 'weeklyPpcNotApplicable');
  assert.equal(weeklyPpcStatusKey({ status: 'provisional' }), 'weeklyPpcProvisional');
  assert.equal(weeklyPpcStatusKey({ status: 'consolidated' }), 'weeklyPpcConsolidated');
  for (const key of ['weeklyStatusProposto', 'weeklyStatusPreso', 'weeklyStatusMantenuto',
    'weeklyStatusMancato', 'weeklyStatusAnnullato', 'weeklyStatusUnknown']) assert.ok(t(key) !== key);
  for (const code of WEEKLY_REASON_CODES) assert.ok(t(weeklyReasonKey(code)) !== weeklyReasonKey(code));
});

test('capability predicates and the per-role action matrix mirror the server', () => {
  assert.equal(weeklyCanPropose('owner'), true);
  assert.equal(weeklyCanPropose('editor'), true);
  assert.equal(weeklyCanPropose('demo_user'), true);
  assert.equal(weeklyCanPropose('verifier'), false);
  assert.equal(weeklyCanPropose('owner', true), false);
  assert.equal(weeklyCanPublish('owner'), true);
  assert.equal(weeklyCanPublish('editor'), true);
  assert.equal(weeklyCanPublish('demo_user'), false);
  assert.equal(weeklyCanPublish('viewer'), false);
  assert.equal(weeklyCanVerify('owner'), true);
  assert.equal(weeklyCanVerify('verifier'), true);
  assert.equal(weeklyCanVerify('editor'), false);
  assert.deepEqual([...WEEKLY_ACTIONS], ['take', 'mantenuto', 'mancato', 'annullato']);
  assert.deepEqual([...WEEKLY_TRANSCRIBE_ROLES], ['owner', 'editor', 'demo_user']);
  assert.deepEqual([...WEEKLY_NOTE_REQUIRED_REASONS], ['other', 'to_determine']);

  const proposal = commitment({ status: 'proposto', taken_by_id: null, proposed_by_id: 'author-1' });
  // Proposals: any non-viewer may take; editors/owners/demo_user or the author
  // may withdraw (annullato).
  assert.deepEqual(weeklyActions(proposal, { role: 'owner', userId: 'user-1' }), ['take', 'annullato']);
  assert.deepEqual(weeklyActions(proposal, { role: 'editor', userId: 'user-1' }), ['take', 'annullato']);
  assert.deepEqual(weeklyActions(proposal, { role: 'demo_user', userId: 'user-1' }), ['take', 'annullato']);
  assert.deepEqual(weeklyActions(proposal, { role: 'verifier', userId: 'user-1' }), ['take']);
  assert.deepEqual(weeklyActions(proposal, { role: 'worker', userId: 'user-1' }), ['take']);
  assert.deepEqual(weeklyActions(proposal, { role: 'viewer', userId: 'user-1' }), []);
  assert.deepEqual(weeklyActions(proposal, { role: 'viewer', userId: 'author-1' }), ['annullato']);
  assert.deepEqual(weeklyActions(proposal, { role: 'demo_user', userId: 'author-1', offline: true }), []);

  const taken = commitment({ status: 'preso', taken_by_id: 'taker-1', proposed_by_id: 'author-1' });
  // Taken: verification closure is owner/verifier only; the taker never gets
  // the kept/missed closure even if the role would allow it.
  assert.deepEqual(weeklyActions(taken, { role: 'owner', userId: 'user-1' }), ['mantenuto', 'mancato', 'annullato']);
  assert.deepEqual(weeklyActions(taken, { role: 'verifier', userId: 'user-1' }), ['mantenuto', 'mancato', 'annullato']);
  assert.deepEqual(weeklyActions(taken, { role: 'editor', userId: 'user-1' }), []);
  assert.deepEqual(weeklyActions(taken, { role: 'demo_user', userId: 'user-1' }), []);
  assert.deepEqual(weeklyActions(taken, { role: 'viewer', userId: 'user-1' }), []);
  assert.deepEqual(weeklyActions(taken, { role: 'owner', userId: 'taker-1' }), ['annullato']);
  assert.deepEqual(weeklyActions(taken, { role: 'verifier', userId: 'taker-1' }), ['annullato']);
  assert.deepEqual(weeklyActions(taken, { role: 'owner', userId: 'user-1', offline: true }), []);
  for (const status of ['mantenuto', 'mancato', 'annullato']) {
    assert.deepEqual(weeklyActions(commitment({ status, taken_by_id: 'taker-1' }), { role: 'owner', userId: 'user-1' }), []);
  }
});

test('the commitment list is read-only, escaped and links to the detail', () => {
  const empty = weeklyListMarkup([], context());
  assert.match(empty, /weeklyListEmpty/);
  const rows = weeklyListMarkup([
    commitment({ criterion: 'Criterion with <script>alert(1)</script>' }),
    commitment({ id: 'commitment-2', status: 'proposto', promised_day: null, deadline_at: undefined }),
  ], context());
  assert.match(rows, /<button type="button" class="weekly-row-open" data-command="lookahead-open" data-id="commitment-1">/);
  assert.match(rows, /<li class="weekly-row" data-commitment-id="commitment-1">/);
  // The detail action is a native button: focusable and Enter/Space activatable.
  assert.doesNotMatch(rows, /<li[^>]*data-command="lookahead-open"/);
  assert.match(rows, /badge weekly-status weekly-status-preso/);
  assert.match(rows, /weeklyStatusPreso/);
  assert.doesNotMatch(rows, /<script>alert/);
  assert.match(rows, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(rows, /badge weekly-status weekly-status-proposto/);
  assert.match(rows, /data-id="commitment-2"/);
});

test('the card counts the constraints per kind without touching the order of the rows', () => {
  const rows = weeklyListMarkup([
    commitment({
      id: 'commitment-1', constraints: [
        constraint({ id: 'c-1', kind: 'material' }),
        constraint({ id: 'c-2', kind: 'access' }),
        constraint({ id: 'c-3', kind: 'hold' }),
        constraint({ id: 'c-4', kind: 'resource' }),
        constraint({ id: 'c-5', kind: 'resource' }),
      ],
    }),
    commitment({ id: 'commitment-2', constraints: [] }),
    commitment({ id: 'commitment-3' }),
  ], context());
  const row = id => rows.slice(rows.indexOf(`data-id="${id}"`), rows.indexOf('</li>', rows.indexOf(`data-id="${id}"`)));
  const first = row('commitment-1');
  // Known kinds in a stable order, with the glyph of the hold point next to its word.
  assert.match(first, /class="badge weekly-constraint-count weekly-constraint-count-material" data-constraint-kind="material" data-constraint-count="1">weeklyConstraintKind_material · 1</);
  assert.match(first, /class="badge weekly-constraint-count weekly-constraint-count-access" data-constraint-kind="access" data-constraint-count="1">weeklyConstraintKind_access · 1</);
  assert.match(first, /class="badge weekly-constraint-count weekly-constraint-count-hold" data-constraint-kind="hold" data-constraint-count="1"><span class="badge-glyph" aria-hidden="true">◆<\/span> weeklyConstraintKind_hold · 1</);
  assert.match(first, /class="badge weekly-constraint-count weekly-constraint-count-resource" data-constraint-kind="resource" data-constraint-count="2">weeklyConstraintKind_resource · 2</);
  assert.equal(first.match(/weekly-constraint-count-/g).length, 4);
  assert.ok(first.indexOf('count-material') < first.indexOf('count-access'));
  assert.ok(first.indexOf('count-access') < first.indexOf('count-hold'));
  assert.ok(first.indexOf('count-hold') < first.indexOf('count-resource'));
  // A row without constraints, or with a list that is not one, shows no counter.
  assert.doesNotMatch(row('commitment-2'), /weekly-constraint/);
  assert.doesNotMatch(row('commitment-3'), /weekly-constraint/);
  // The rows keep their order and the PPC panel knows nothing of constraints.
  assert.ok(rows.indexOf('data-id="commitment-1"') < rows.indexOf('data-id="commitment-2"'));
  assert.ok(rows.indexOf('data-id="commitment-2"') < rows.indexOf('data-id="commitment-3"'));
  assert.doesNotMatch(weeklyPpcMarkup({ status: 'consolidated', published: true, applicable: true, consolidated: true,
    numerator: 2, denominator: 2, percentage: 100 }, context()), /constraint/i);
  assert.equal(weeklyConstraintCountMarkup(commitment(), context()), '');
});

test('the detail renders fields, deadline and the event timeline in order', () => {
  const detail = weeklyDetailMarkup(commitment({
    events: [
      { id: 'e1', action: 'proposed', to_status: 'proposto', at: '2026-01-05T08:00:00.000Z' },
      { id: 'e2', action: 'taken', from_status: 'proposto', to_status: 'preso', at: '2026-01-06T08:00:00.000Z' },
      { id: 'e3', action: 'missed', from_status: 'preso', to_status: 'mancato',
        reason_code: 'materials', reason_note: 'Note with <b>markup</b>', at: '2026-01-09T08:00:00.000Z' },
    ],
  }), context());
  assert.match(detail, /Observable criterion met/);
  // The deadline keeps its ISO instant in the attribute and is readable in the
  // text: the raw value is never what the reader sees.
  assert.match(detail, /<time class="weekly-detail-deadline" datetime="2026-01-09T05:00:00\.000Z">/);
  assert.doesNotMatch(visibleText(detail), /2026-01-09T05:00:00\.000Z/);
  assert.match(detail, /weeklyDetail|weekly-detail/);
  const first = detail.indexOf('weeklyEventProposed');
  const second = detail.indexOf('weeklyEventTaken');
  const third = detail.indexOf('weeklyEventMissed');
  assert.ok(first >= 0 && second > first && third > second);
  assert.match(detail, /weeklyReason_materials/);
  assert.match(detail, /Note with &lt;b&gt;markup&lt;\/b&gt;/);
  assert.doesNotMatch(detail, /<b>markup<\/b>/);
  const noEvents = weeklyDetailMarkup(commitment({ events: [] }), context());
  assert.match(noEvents, /weeklyNoEvents/);
});

test('deadlines, events and promised days are readable and never a raw ISO value', () => {
  // The instant is rendered in the calendar of the site; the ISO value stays
  // in the attribute of the element, for the technical read.
  const ctx = context({ timeZone: 'UTC' });
  const row = commitment({
    events: [{ id: 'e1', action: 'proposed', to_status: 'proposto', at: '2026-01-05T08:00:00.000Z' }],
  });
  const list = weeklyListMarkup([row], ctx);
  assert.match(list, /<time class="weekly-row-day" datetime="2026-01-08">08 gen 2026<\/time>/);
  assert.match(list, /<time class="weekly-row-deadline" datetime="2026-01-09T05:00:00\.000Z">09 gen 2026, 05:00<\/time>/);
  assert.doesNotMatch(visibleText(list), /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
  const detail = weeklyDetailMarkup(row, ctx);
  assert.match(detail, /<time class="weekly-detail-day" datetime="2026-01-08">08 gen 2026<\/time>/);
  assert.match(detail, /<time class="weekly-detail-deadline" datetime="2026-01-09T05:00:00\.000Z">09 gen 2026, 05:00<\/time>/);
  assert.match(detail, /<time datetime="2026-01-05T08:00:00\.000Z">05 gen 2026, 08:00<\/time>/);
  assert.doesNotMatch(visibleText(detail), /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
  // The zone of the site decides, like for the publication instant.
  assert.match(weeklyListMarkup([row], context({ timeZone: 'Europe/Rome' })),
    /datetime="2026-01-09T05:00:00\.000Z">09 gen 2026, 06:00<\/time>/);
  // A promise without a day or a deadline has the em dash, not the raw value.
  const empty = weeklyListMarkup([commitment({ promised_day: null, deadline_at: undefined })], ctx);
  assert.match(empty, /<time class="weekly-row-day" datetime="">—<\/time>/);
  assert.match(empty, /<time class="weekly-row-deadline" datetime="">—<\/time>/);

  // The promised day is a calendar day: no time zone can move it.
  assert.equal(weeklyDayLabel('2026-01-08', { language: 'it' }), '08 gen 2026');
  assert.equal(weeklyDayLabel('2026-01-08', { language: 'en' }), '08 Jan 2026');
  assert.equal(weeklyDayLabel('2026-12-31'), '31 dic 2026');
  assert.equal(weeklyDayLabel(null), '—');
  assert.equal(weeklyDayLabel(''), '—');
  assert.equal(weeklyDayLabel('2026-02-31'), '—');
  assert.equal(weeklyDayLabel('not-a-date'), '—');
  assert.equal(weeklyDayLabel('2026-01-08T00:00:00.000Z'), '—');
});

test('the detail lists the constraints with name, kind, note and the frozen badge', () => {
  const constraints = [
    constraint({
      id: 'c-material', kind: 'material', ref_kind: 'purchase_order_item', ref_id: 'po-item-1',
      label: null, ref_label: 'PO-001 · MAT-1 · Synthetic cable',
      display_label: 'PO-001 · MAT-1 · Synthetic cable', note: 'Delivery before the front opens',
    }),
    constraint({
      id: 'c-hold', kind: 'hold', ref_kind: 'itp_point', ref_id: 'itp-1',
      label: 'Hold on the <pour>', ref_label: 'ITP-001 · Synthetic hold', display_label: 'Hold on the <pour>',
      note: null, frozen: true,
    }),
    // A member without the module of the record reads no name at all.
    constraint({
      id: 'c-resource', kind: 'resource', ref_kind: 'asset', ref_id: 'asset-1',
      label: null, ref_label: null, display_label: null, note: 'Crane on site',
    }),
    constraint({ id: 'c-access', kind: 'access', label: 'Night permit', display_label: 'Night permit' }),
  ];
  const row = commitment({ constraints });
  const owner = weeklyDetailMarkup(row, context({ role: 'owner', userId: 'user-1' }));
  assert.match(owner, /<h4>weeklyConstraints<\/h4>/);
  assert.match(owner, /<ul class="weekly-timeline weekly-constraint-list">/);
  assert.match(owner, /data-constraint-id="c-material" data-constraint-kind="material" data-frozen="false"/);
  assert.match(owner, /<strong>PO-001 · MAT-1 · Synthetic cable<\/strong>/);
  assert.match(owner, /class="badge weekly-constraint-kind weekly-constraint-kind-material" data-constraint-kind="material">weeklyConstraintKind_material<\/span>/);
  assert.match(owner, /<p class="weekly-event-note">Delivery before the front opens<\/p>/);
  // A frozen constraint shows the badge and no removal; its label is escaped.
  assert.match(owner, /data-constraint-id="c-hold" data-constraint-kind="hold" data-frozen="true"/);
  assert.match(owner, /<strong>Hold on the &lt;pour&gt;<\/strong>/);
  assert.doesNotMatch(owner, /<pour>/);
  assert.match(owner, /class="badge weekly-constraint-kind weekly-constraint-kind-hold" data-constraint-kind="hold"><span class="badge-glyph" aria-hidden="true">◆<\/span> weeklyConstraintKind_hold<\/span>/);
  assert.match(owner, /<span class="badge weekly-constraint-frozen">weeklyConstraintFrozen<\/span>/);
  assert.match(owner, /weeklyConstraintFrozenHint/);
  // A constraint without a readable name keeps the em dash.
  assert.match(owner, /data-constraint-id="c-resource" data-constraint-kind="resource" data-frozen="false">\s*<div class="weekly-event-head">\s*<strong>—<\/strong>/);
  // The removal exists only on a constraint that is not frozen, and names its commitment.
  const removals = owner.match(/data-command="lookahead-constraint-remove"[^>]*>/g) ?? [];
  assert.deepEqual(removals.map(button => /data-id="([^"]+)"/.exec(button)[1]).sort(),
    ['c-access', 'c-material', 'c-resource']);
  for (const button of removals) {
    assert.match(button, /data-commitment="commitment-1"/);
    assert.match(button, /aria-label="weeklyConstraintRemove: /);
  }
  assert.doesNotMatch(weeklyDetailMarkup(row, context({ role: 'owner', userId: 'user-1' })).match(/data-constraint-id="c-hold"[\s\S]*?<\/li>/)[0],
    /lookahead-constraint-remove/);

  // The editor proposes like the owner; the viewer only reads.
  const editor = weeklyDetailMarkup(row, context({ role: 'editor', userId: 'user-2' }));
  assert.equal((editor.match(/lookahead-constraint-remove/g) ?? []).length, 3);
  assert.match(editor, /data-weekly-form="constraint"/);
  const viewer = weeklyDetailMarkup(row, context({ role: 'viewer', userId: 'user-3' }));
  assert.doesNotMatch(viewer, /lookahead-constraint-remove/);
  assert.doesNotMatch(viewer, /data-weekly-form="constraint"/);
  assert.match(viewer, /<strong>PO-001 · MAT-1 · Synthetic cable<\/strong>/);
  assert.match(viewer, /weekly-constraint-frozen/);
  // Offline proposes nothing: neither the removal nor the form.
  const offline = weeklyDetailMarkup(row, context({ role: 'owner', userId: 'user-1', offline: true }));
  assert.doesNotMatch(offline, /lookahead-constraint-remove/);
  assert.doesNotMatch(offline, /data-weekly-form="constraint"/);

  // Without constraints the section says so and still offers the form to whoever proposes.
  const empty = weeklyDetailMarkup(commitment(), context({ role: 'owner', userId: 'user-1' }));
  assert.match(empty, /weeklyConstraintsEmpty/);
  assert.doesNotMatch(empty, /weekly-constraint-list/);
  assert.doesNotMatch(empty, /weeklyConstraintFrozenHint/);
  assert.match(empty, /data-weekly-form="constraint"/);
  assert.equal(weeklyConstraintsMarkup(null, context()), '');
  assert.equal(weeklyConstraintFormMarkup(null, context()), '');
});

test('the PPC panel shows the fraction, status, cancellations and additions', () => {
  const noPlan = weeklyPpcMarkup({ status: 'no_plan', published: false }, context());
  assert.match(noPlan, /weeklyPpcNoPlan/);
  assert.match(noPlan, /0\/0/);
  assert.doesNotMatch(noPlan, /%/);
  const notApplicable = weeklyPpcMarkup({
    status: 'not_applicable', published: true, applicable: false, numerator: 0, denominator: 0, percentage: null,
  }, context());
  assert.match(notApplicable, /weeklyPpcNotApplicable/);
  assert.match(notApplicable, /0\/0/);
  assert.doesNotMatch(notApplicable, /%/);
  const provisional = weeklyPpcMarkup({
    status: 'provisional', published: true, applicable: true, provisional: true, numerator: 4, denominator: 6,
    percentage: 66.7, open_outcomes: 2, cancellations: [{ reason: 'materials', count: 1 }],
    added_after_publication: { total: 3, open: 1, kept: 1 }, snapshot_id: 'snapshot-1', version: 2,
    published_at: '2026-01-05T07:00:00.000Z',
  }, context({ timeZone: 'UTC' }));
  assert.match(provisional, /weeklyPpcProvisional/);
  assert.match(provisional, /4\/6 · 66\.7%/);
  assert.match(provisional, /weeklyOpenOutcomes: 2/);
  assert.match(provisional, /weeklyCancellations/);
  assert.match(provisional, /materials × 1/);
  assert.match(provisional, /weeklyAddedAfterPublication/);
  assert.match(provisional, /v2/);
  // The publication instant is readable in the calendar of the site: the ISO
  // value stays in the attributes of the element, never in its text.
  assert.match(provisional, /<time class="weekly-ppc-published-at" datetime="2026-01-05T07:00:00\.000Z" data-published-at="2026-01-05T07:00:00\.000Z">05 gen 2026, 07:00<\/time>/);
  assert.doesNotMatch(provisional, />2026-01-05T07:00:00\.000Z</);
  const consolidated = weeklyPpcMarkup({
    status: 'consolidated', published: true, applicable: true, consolidated: true, numerator: 5, denominator: 5, percentage: 100,
  }, context());
  assert.match(consolidated, /weeklyPpcConsolidated/);
  assert.match(consolidated, /5\/5 · 100\.0%/);
});

test('the publication instant is shown in the calendar of the site, never as a raw ISO value', () => {
  const iso = '2026-01-05T07:00:00.000Z';
  assert.equal(weeklyInstantLabel(iso, { language: 'it', timeZone: 'UTC' }), '05 gen 2026, 07:00');
  assert.equal(weeklyInstantLabel(iso, { language: 'en', timeZone: 'UTC' }), '05 Jan 2026, 07:00');
  // The zone of the site decides, not the zone of the runtime.
  assert.equal(weeklyInstantLabel(iso, { language: 'en', timeZone: 'Europe/Rome' }), '05 Jan 2026, 08:00');
  assert.equal(weeklyInstantLabel(null), '—');
  assert.equal(weeklyInstantLabel(''), '—');
  assert.equal(weeklyInstantLabel('not-a-date', { timeZone: 'UTC' }), '—');
  // An unknown zone must not blank the instant.
  const unknownZone = weeklyInstantLabel(iso, { language: 'it', timeZone: 'Mars/Olympus' });
  assert.match(unknownZone, /2026/);
  assert.notEqual(unknownZone, '—');

  const markup = weeklyPpcMarkup({
    status: 'consolidated', published: true, applicable: true, consolidated: true,
    numerator: 5, denominator: 5, percentage: 100, version: 3, published_at: iso,
  }, context({ timeZone: 'Europe/Rome' }));
  assert.match(markup, /data-published-at="2026-01-05T07:00:00\.000Z">05 gen 2026, 08:00<\/time>/);
  assert.doesNotMatch(markup, />2026-01-05T07:00:00\.000Z</);
});

test('week navigation and the lookahead strip expose the read-only cards', () => {
  const nav = weeklyWeekNavMarkup({
    current: { week: '2026-01-05' }, previous: true, next: true, ctx: context(),
  });
  assert.match(nav, /data-command="lookahead-week-prev"/);
  assert.match(nav, /data-command="lookahead-week-next"/);
  assert.match(nav, /data-week="2026-01-05"/);
  const firstOnly = weeklyWeekNavMarkup({ current: { week: '2026-01-05' }, previous: false, next: true, ctx: context() });
  assert.doesNotMatch(firstOnly, /lookahead-week-prev/);
  assert.match(firstOnly, /lookahead-week-next/);
  const strip = weeklyLookaheadMarkup([
    { week: '2026-01-12', count: 3, ppc: { status: 'no_plan' } },
    { week: '2026-01-19', count: 0, ppc: { status: 'provisional' } },
  ], context());
  assert.match(strip, /data-week="2026-01-12"/);
  assert.match(strip, /data-week="2026-01-19"/);
  assert.match(strip, /weeklyPpcNoPlan/);
  assert.match(strip, /weeklyPpcProvisional/);
});

test('the error mapper translates wire codes including open outcomes', () => {
  for (const code of ['VALIDATION_ERROR', 'FORBIDDEN', 'MODULE_FORBIDDEN', 'TASK_NOT_FOUND',
    'TASK_NOT_PERSISTENT', 'COMMITMENT_NOT_FOUND', 'COMMITMENT_CONFLICT', 'VERIFIER_NOT_AVAILABLE',
    'NOT_YET_MISSED', 'CONFIRMATION_FORM_LOCKED', 'CONFIRMATION_NOT_ADMISSIBLE',
    'CONFIRMATION_IN_FUTURE', 'CONFIRMATION_LATE', 'WEEK_ALREADY_PUBLISHED', 'WEEK_OUTCOMES_OPEN',
    'TAKER_NOT_MEMBER']) {
    const message = weeklyErrorMessage({ code, status: 400 }, t);
    assert.notEqual(message, 'apiError', code);
    assert.ok(message.length > 0);
  }
  assert.equal(weeklyErrorMessage({ code: 'WEEK_OUTCOMES_OPEN' }, t), t('weeklyErrorWeekOutcomesOpen'));
  assert.equal(weeklyErrorMessage({ status: 403 }, t), t('weeklyErrorForbidden'));
  assert.equal(weeklyErrorMessage({ status: 400 }, t), t('weeklyErrorValid'));
  assert.equal(weeklyErrorMessage({ status: 500, message: 'boom' }, t), t('apiError'));
  assert.equal(weeklyErrorMessage({ message: 'forbidden' }, t), t('forbidden'));
});

test('the error mapper names the planning horizon and the constraint codes', () => {
  for (const code of ['COMMITMENT_OUTSIDE_HORIZON', 'CONSTRAINT_NOT_FOUND', 'CONSTRAINT_REF_NOT_FOUND',
    'CONSTRAINT_LIMIT_REACHED', 'CONSTRAINT_DUPLICATE', 'CONSTRAINT_FROZEN']) {
    const message = weeklyErrorMessage({ code, status: 422 }, t);
    assert.notEqual(message, 'apiError', code);
    assert.notEqual(message, code, code);
  }
  // A promised day outside the selected week is told as such by the create form.
  assert.equal(weeklyErrorMessage({ code: 'COMMITMENT_OUTSIDE_HORIZON', status: 422 }, t),
    t('weeklyErrorCommitmentOutsideHorizon'));
});

test('a constraint failure shows what the server said next to the translated cause', () => {
  const refused = (status, code, message) => Object.assign(new Error(message), { status, code });
  const detail = message => t('weeklyErrorServerDetail').replace('{message}', message);
  const cases = [
    [400, 'VALIDATION_ERROR', 'A hold constraint must name its itp_point.', 'weeklyErrorValid'],
    [404, 'CONSTRAINT_REF_NOT_FOUND', 'The referenced record does not exist on this site.', 'weeklyErrorConstraintRefNotFound'],
    [409, 'CONSTRAINT_LIMIT_REACHED', 'A commitment takes at most 10 constraints.', 'weeklyErrorConstraintLimitReached'],
    [409, 'CONSTRAINT_DUPLICATE', 'This constraint is already recorded.', 'weeklyErrorConstraintDuplicate'],
    [409, 'CONSTRAINT_FROZEN', 'A constraint frozen by a published week cannot be removed.', 'weeklyErrorConstraintFrozen'],
    [404, 'CONSTRAINT_NOT_FOUND', 'Constraint not found.', 'weeklyErrorConstraintNotFound'],
  ];
  for (const [status, code, message, key] of cases) {
    assert.equal(weeklyConstraintErrorMessage(refused(status, code, message), t),
      `${t(key)} ${detail(message)}`, code);
    assert.match(weeklyConstraintErrorMessage(refused(status, code, message), t), new RegExp(message.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
  // A failure raised in the shell carries a message key, never server prose.
  assert.equal(weeklyConstraintErrorMessage(new Error('forbidden'), t), t('forbidden'));
  assert.equal(weeklyConstraintErrorMessage(new Error('invalidData'), t), t('invalidData'));
  assert.equal(weeklyConstraintErrorMessage(new Error('coreOnlineOnly'), t), t('coreOnlineOnly'));
  assert.equal(weeklyConstraintErrorMessage(Object.assign(new Error('apiUnavailable'), { code: 'NETWORK_ERROR' }), t),
    t('apiUnavailable'));
  // A server answer without a message, or with an unreadable body, stays generic.
  assert.equal(weeklyConstraintErrorMessage({ status: 500, code: 'API_ERROR' }, t), t('apiError'));
  assert.equal(weeklyConstraintErrorMessage(Object.assign(new Error('apiError'), { status: 502, code: 'INVALID_RESPONSE' }), t),
    t('apiError'));
  assert.equal(weeklyConstraintErrorMessage({ status: 403, code: 'FORBIDDEN', message: 'inadequate role' }, t),
    `${t('weeklyErrorForbidden')} ${detail('inadequate role')}`);
});

test('the api client sends the documented read paths and maps the wire rows', async () => {
  const calls = [];
  const reply = value => ({ status: 200, ok: true, headers: { get: () => null }, json: async () => value });
  const api = createApi({
    baseUrl: 'https://api.example.invalid',
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      if (url.includes('/commitments/weeks/')) {
        return reply({
          site_id: 'site-1', week_start: '2026-01-05', published: true, status: 'provisional',
          numerator: 4, denominator: 6, percentage: 66.7, cancellations: [{ reason: 'materials', count: 1 }],
          added_after_publication: { total: 2, open: 1, kept: 1 },
        });
      }
      if (url.endsWith('/commitments/commitment-1')) {
        return reply({
          id: 'commitment-1', site_id: 'site-1', status: 'preso',
          events: [{ id: 'event-1', action: 'taken', from_status: 'proposto', to_status: 'preso' }],
        });
      }
      return reply([{ id: 'commitment-1', site_id: 'site-1', promised_day: '2026-01-08' }]);
    },
  });
  const list = await api.listCommitments('site-1', { week_start: '2026-01-05', limit: 500 });
  assert.equal(calls.at(-1).url,
    'https://api.example.invalid/api/sites/site-1/commitments?week_start=2026-01-05&limit=500');
  assert.equal(calls.at(-1).options.method, undefined);
  assert.equal(list[0].promisedDay, '2026-01-08');
  assert.equal(list[0].siteId, 'site-1');

  const detail = await api.getCommitment('site-1', 'commitment-1');
  assert.equal(calls.at(-1).url, 'https://api.example.invalid/api/sites/site-1/commitments/commitment-1');
  assert.equal(calls.at(-1).options.method, undefined);
  assert.equal(detail.events[0].fromStatus, 'proposto');
  assert.equal(detail.events[0].toStatus, 'preso');

  const ppc = await api.getWeekPpc('site-1', '2026-01-05');
  assert.equal(calls.at(-1).url,
    'https://api.example.invalid/api/sites/site-1/commitments/weeks/2026-01-05/ppc');
  assert.equal(calls.at(-1).options.method, undefined);
  assert.equal(ppc.status, 'provisional');
  assert.deepEqual(ppc.cancellations, [{ reason: 'materials', count: 1 }]);
  assert.deepEqual(ppc.addedAfterPublication, { total: 2, open: 1, kept: 1 });

  // The payload mapper keeps snake_case and only the supplied fields.
  assert.deepEqual(weeklyCommitmentPayload({ taskId: 'task-1', result: 'Result', criterion: 'Criterion' }), {
    task_id: 'task-1', result: 'Result', criterion: 'Criterion',
  });
  assert.deepEqual(weeklyCommitmentPayload({ promisedDay: null, responsibleKind: 'crew' }), {
    promised_day: null, responsible_kind: 'crew',
  });
  assert.deepEqual(weeklyCommitmentPayload({ task_id: 'task-2', status: 'preso' }), {
    task_id: 'task-2', status: 'preso',
  });
  assert.equal('version' in weeklyCommitmentPayload({ result: 'Result' }), false);
  assert.deepEqual(weeklyCommitmentPayload({ weekStart: '2026-04-20' }), { week_start: '2026-04-20' });
  assert.equal(weeklyCommitmentFromApi(null), null);
  assert.deepEqual(weeklyPpcFromApi(null), null);
});

test('the weekly module stays pure and DOM-free', () => {
  assert.doesNotMatch(moduleSource, /\bdocument\./);
  assert.doesNotMatch(moduleSource, /\bwindow\./);
  assert.doesNotMatch(moduleSource, /\bfetch\(/);
  assert.doesNotMatch(moduleSource, /\blocalStorage|\bsessionStorage/);
  assert.match(moduleSource, /export function weeklyDetailMarkup/);
  assert.match(moduleSource, /export function weeklyPpcMarkup/);
  assert.match(moduleSource, /export function weeklyListMarkup/);
  assert.match(moduleSource, /export function weeklyErrorMessage/);
  assert.match(moduleSource, /export const weeklyMessageKeys/);
});

test('the shell wires lookahead as the third La Regia entry, online-only and without a write queue', () => {
  assert.equal(initialView({ width: 1280, hash: '#lookahead' }), 'lookahead');
  assert.equal(NAV_ITEMS.includes('lookahead'), true);
  assert.equal(navLabel('lookahead'), 'lookahead');
  assert.equal(messages.it.lookahead, 'Lookahead settimanale');
  assert.equal(messages.en.lookahead, 'Weekly lookahead');
  assert.deepEqual(navHubs().find(hub => hub.id === 'regia').items, ['today', 'exceptions', 'overview', 'lookahead']);
  assert.deepEqual(navHubs({ tasks: false }).find(hub => hub.id === 'regia').items, ['today', 'exceptions', 'overview']);
  assert.deepEqual(visibleModules(['lookahead'], { tasks: true }), ['lookahead']);
  assert.deepEqual(visibleModules(['lookahead'], { tasks: false }), []);

  const renderer = appSource.slice(appSource.indexOf('function lookaheadViewContext('),
    appSource.indexOf('function renderItp()'));
  assert.ok(renderer.length > 0);
  assert.match(renderer, /if \(view !== 'lookahead' \|\| !moduleVisible\('lookahead'\)\) return;/);
  assert.match(renderer, /offline \|\| !navigator\.onLine/);
  assert.match(renderer, /empty\('coreOnlineOnly', 'coreOnlineHint'\)/);
  assert.match(renderer, /freshApi\.listCommitments\(selected/);
  assert.match(renderer, /freshApi\.getCommitment\(siteId, id\)/);
  assert.match(renderer, /freshApi\.getWeekPpc\(selected, week\)/);
  assert.match(renderer, /weeklyErrorMessage\(error, t\)/);
  assert.doesNotMatch(renderer, /addOp|queueOp|enqueue|localStorage|sessionStorage/);
  assert.match(appSource, /lookahead: renderLookahead/);
  assert.match(appSource, /lookahead: 'moduli\/attivita\/'/);
  assert.match(appSource, /module !== 'punch' && module !== 'lookahead'/);
  assert.match(appSource, /'lookahead-reload': \(\) => \{ lookaheadDetailId = null; invalidateLookahead\(siteId\); render\(\); \}/);
  assert.match(appSource, /'lookahead-week-prev':/);
  assert.match(appSource, /'lookahead-week-next':/);
  assert.match(appSource, /'lookahead-open': \(\) => \{ void showLookaheadDetail\(id\); \}/);

  const selectSite = appSource.slice(appSource.indexOf('function selectSite(id)'),
    appSource.indexOf('function showModal('));
  assert.match(selectSite, /weeklyCache\.clear\(\); weeklyLoading\.clear\(\)/);
  assert.match(selectSite, /lookaheadDetailCache\.clear\(\)/);
  assert.match(selectSite, /lookaheadEpoch \+= 1/);
  const clearSession = appSource.slice(appSource.indexOf('function clearSession('),
    appSource.indexOf('// Counts pending 401 invalidations'));
  assert.match(clearSession, /weeklyCache\.clear\(\); weeklyLoading\.clear\(\)/);
  assert.match(clearSession, /lookaheadDetailCache\.clear\(\)/);
  assert.match(clearSession, /lookaheadEpoch \+= 1/);
  const invalidate = appSource.slice(appSource.indexOf('function invalidateLookahead('),
    appSource.indexOf('async function loadLookaheadWeekData('));
  assert.match(invalidate, /lookaheadEpoch \+= 1/);
});

test('a failed commitment list read propagates to the renderer and is never cached', async () => {
  // The loader must not swallow a list failure into an empty list.
  const start = appSource.indexOf('async function loadLookaheadWeekData(');
  const end = appSource.indexOf('function lookaheadWeekEntry(', start);
  assert.ok(start >= 0 && end > start);
  const loaderSource = appSource.slice(start, end);
  assert.doesNotMatch(loaderSource, /listCommitments[\s\S]*?\.catch\(/);
  const failure = Object.assign(new Error('list failed'), { code: 'API_ERROR', status: 500 });
  const runtime = api => new Function('freshApi', 'WEEKLY_LIST_LIMIT',
    `${loaderSource}; return loadLookaheadWeekData;`)(api, WEEKLY_LIST_LIMIT);
  const failingList = runtime({
    listCommitments: async () => { throw failure; },
    getWeekPpc: async () => ({ status: 'consolidated', published: true }),
  });
  await assert.rejects(() => failingList('site-1', '2026-01-05'), error => error === failure);
  // A non-409 PPC failure also propagates.
  const failingPpc = runtime({
    listCommitments: async () => [{ id: 'commitment-1', status: 'proposto' }],
    getWeekPpc: async () => { throw Object.assign(new Error('ppc failed'), { code: 'API_ERROR', status: 500 }); },
  });
  await assert.rejects(() => failingPpc('site-1', '2026-01-05'), /ppc failed/);
  // A week over with open outcomes still keeps the list and reports no PPC.
  const openOutcomes = runtime({
    listCommitments: async () => [{ id: 'commitment-1', status: 'preso' }],
    getWeekPpc: async () => { throw Object.assign(new Error('open'), { code: 'WEEK_OUTCOMES_OPEN', status: 409 }); },
  });
  const result = await openOutcomes('site-1', '2026-01-05');
  assert.equal(result.rows.length, 1);
  assert.equal(result.ppc, null);

  // The renderer shows the error state in both the strip and the selected week
  // list, and the cache write happens only after a successful load.
  const renderer = appSource.slice(appSource.indexOf('function lookaheadViewContext('),
    appSource.indexOf('function renderItp()'));
  const stripBlock = renderer.slice(renderer.indexOf('const entries = [];'),
    renderer.indexOf('// The selected week list.'));
  assert.match(stripBlock, /catch \(error\) \{ failure = error; break; \}/);
  assert.match(stripBlock, /if \(failure\) \{\s*strip\.innerHTML = `<p role="alert">\$\{esc\(weeklyErrorMessage\(failure, t\)\)\}<\/p>`;/);
  assert.match(stripBlock, /weeklyCache\.set\(lookaheadCacheKey\(session\?\.user\?\.id, selected, week\), data\)/);
  const listBlock = renderer.slice(renderer.indexOf('// The selected week list'));
  assert.match(listBlock, /catch \(error\) \{[\s\S]*?currentList\.innerHTML = `<p role="alert">\$\{esc\(weeklyErrorMessage\(error, t\)\)\}<\/p>`;[\s\S]*?return;/);
});

test('an invalidation during a pending lookahead read discards the stale response', async () => {
  assert.ok(LOOKAHEAD_PAST_WEEKS >= 1);
  const pending = new Map();
  const list = (selected, filters) => new Promise(resolve => pending.set(filters.week_start, resolve));
  const ui = lookaheadUi({ list, ppc: async () => ({ status: 'no_plan', published: false }) });
  const { context, nodes } = ui;
  context.renderLookahead();
  // The strip and the selected week both have a request in flight.
  assert.equal(pending.size, 2);
  // A reload/invalidation while the reads are pending bumps the epoch.
  context.invalidateLookahead('site-1');
  const epoch = context.lookaheadEpoch;
  // The old responses resolve after the invalidation.
  for (const [week, resolve] of pending) resolve([{ id: `old-${week}`, status: 'proposto' }]);
  await new Promise(resolve => setImmediate(resolve));
  // The stale responses enter neither the cache nor the rendered list.
  assert.equal(context.weeklyCache.size, 0);
  assert.equal(context.lookaheadDetailCache.size, 0);
  assert.doesNotMatch(nodes['#lookahead-current'].innerHTML, /old-/);
  assert.doesNotMatch(nodes['#lookahead-strip'].innerHTML, /old-/);

  // A read that completes in the same epoch is cached normally.
  const fresh = lookaheadUi({
    list: async (selected, filters) => [{ id: `new-${filters.week_start}`, status: 'proposto' }],
    ppc: async () => ({ status: 'no_plan', published: false }),
  });
  fresh.context.renderLookahead();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fresh.context.weeklyCache.size, LOOKAHEAD_WEEKS + 1);
  assert.match(fresh.nodes['#lookahead-current'].innerHTML, /new-2026-01-05/);

  // The detail cache follows the same epoch rule.
  const detailResolvers = [];
  const detailUi = lookaheadUi({
    list: async () => [], ppc: async () => ({ status: 'no_plan', published: false }),
    detail: () => new Promise(resolve => detailResolvers.push(resolve)),
  });
  detailUi.context.lookaheadDetailId = 'commitment-1';
  detailUi.context.renderLookahead();
  await Promise.resolve();
  assert.equal(detailResolvers.length, 1);
  detailUi.context.invalidateLookahead('site-1');
  detailResolvers[0]({ id: 'commitment-1', result: 'stale detail' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(detailUi.context.lookaheadDetailCache.size, 0);
  assert.doesNotMatch(detailUi.nodes['#main'].innerHTML, /stale detail/);
});

test('week navigation selects concluded past weeks while the strip stays on future weeks', async () => {
  const listCalls = [];
  const ppcCalls = [];
  const ui = lookaheadUi({
    list: async (selected, filters) => {
      listCalls.push(filters.week_start);
      return [{ id: `commitment-${filters.week_start}`, status: 'mantenuto', task_title: 'Synthetic task' }];
    },
    ppc: async (selected, week) => {
      ppcCalls.push(week);
      return week === '2025-12-29'
        ? { status: 'consolidated', published: true, applicable: true, consolidated: true,
          numerator: 5, denominator: 5, percentage: 100, open_outcomes: 0 }
        : { status: 'no_plan', published: false };
    },
  });
  const { context, nodes } = ui;
  assert.equal(LOOKAHEAD_PAST_WEEKS, 12);
  // The offset can walk into the past, clamped to the past horizon.
  context.lookaheadOffset = -1;
  assert.equal(context.lookaheadSelectedWeek(), '2025-12-29');
  const bounds = context.lookaheadOffsetBounds();
  assert.equal(bounds.min, -LOOKAHEAD_PAST_WEEKS);
  assert.equal(bounds.max, LOOKAHEAD_WEEKS);
  context.lookaheadOffset = -1000;
  assert.equal(context.lookaheadSelectedWeek(), addDays('2026-01-05', 7 * -LOOKAHEAD_PAST_WEEKS));
  // The strip lists only the future weeks after the current one.
  assert.deepEqual([...context.lookaheadFutureWeeks()],
    ['2026-01-12', '2026-01-19', '2026-01-26', '2026-02-02']);
  context.lookaheadOffset = -1;
  context.renderLookahead();
  await new Promise(resolve => setImmediate(resolve));
  // The concluded week is requested and its consolidated PPC is visible.
  assert.ok(listCalls.includes('2025-12-29'));
  assert.ok(ppcCalls.includes('2025-12-29'));
  assert.match(nodes['#lookahead-current'].innerHTML, /Consolidato/);
  assert.match(nodes['#lookahead-current'].innerHTML, /5\/5 · 100\.0%/);
  // The strip stays on the future weeks and never shows the past selection.
  assert.match(nodes['#lookahead-strip'].innerHTML, /data-week="2026-01-12"/);
  assert.doesNotMatch(nodes['#lookahead-strip'].innerHTML, /2025-12-29/);

  // The handlers move the selection across the full range and the epoch guards
  // past and future navigation.
  assert.match(appSource, /'lookahead-week-prev': \(\) => \{ lookaheadDetailId = null; lookaheadOffset = Math\.max\(lookaheadOffsetBounds\(\)\.min, lookaheadOffset - 1\); lookaheadEpoch \+= 1; render\(\); \}/);
  assert.match(appSource, /'lookahead-week-next': \(\) => \{ lookaheadDetailId = null; lookaheadOffset = Math\.min\(lookaheadOffsetBounds\(\)\.max, lookaheadOffset \+ 1\); lookaheadEpoch \+= 1; render\(\); \}/);
});

test('the detail has a back action and the selection resets on site or session change', async () => {
  const detailCalls = [];
  const listCalls = [];
  const ui = lookaheadUi({
    list: async (selected, filters) => {
      listCalls.push([selected, filters.week_start]);
      return [{ id: 'commitment-1', status: 'preso', task_title: 'Synthetic task', promised_day: '2026-01-08' }];
    },
    ppc: async () => ({ status: 'no_plan', published: false }),
    detail: async (selected, id) => { detailCalls.push([selected, id]); return commitment({ id }); },
  });
  const { context, nodes } = ui;
  assert.deepEqual(Object.keys(context.__commands).sort(),
    ['lookahead-action-annullato', 'lookahead-action-mancato', 'lookahead-action-mantenuto',
      'lookahead-action-take', 'lookahead-back', 'lookahead-constraint-remove', 'lookahead-new',
      'lookahead-open', 'lookahead-publish', 'lookahead-reload', 'lookahead-week-next', 'lookahead-week-prev']);

  // Open the detail through the real command handler.
  context.id = 'commitment-1';
  context.__commands['lookahead-open']();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(detailCalls, [['site-1', 'commitment-1']]);
  assert.equal(context.lookaheadDetailId, 'commitment-1');
  assert.match(nodes['#main'].innerHTML, /weekly-detail/);
  assert.match(nodes['#main'].innerHTML, /data-command="lookahead-back"/);

  // Back returns to the list and clears the selection.
  context.__commands['lookahead-back']();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(context.lookaheadDetailId, null);
  assert.doesNotMatch(nodes['#main'].innerHTML, /weekly-detail/);
  assert.match(nodes['#lookahead-current'].innerHTML, /weekly-list/);
  assert.match(nodes['#lookahead-current'].innerHTML, /data-id="commitment-1"/);
  assert.doesNotMatch(nodes['#main'].innerHTML, /data-command="lookahead-back"/);

  // Reopen the detail, then simulate a site switch: the selection is cleared
  // by selectSite and the old commitment id is never requested again.
  context.id = 'commitment-1';
  context.__commands['lookahead-open']();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(detailCalls.length, 2);
  const callsBeforeSwitch = listCalls.length;
  context.siteId = 'site-2';
  context.lookaheadDetailId = null;
  context.lookaheadOffset = 0;
  context.lookaheadEpoch += 1;
  context.renderLookahead();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(detailCalls.length, 2, 'the old commitment id must not be requested after the site switch');
  assert.ok(listCalls.slice(callsBeforeSwitch).every(([selected]) => selected === 'site-2'));
  assert.equal(context.lookaheadDetailId, null);

  // Session reset: the selection and offset are cleared, the epoch invalidated
  // and the old detail id is not requested again.
  context.lookaheadDetailId = 'commitment-1';
  context.lookaheadOffset = -2;
  const detailBeforeReset = detailCalls.length;
  context.lookaheadDetailId = null;
  context.lookaheadOffset = 0;
  context.lookaheadEpoch += 1;
  context.weeklyCache.clear();
  context.lookaheadDetailCache.clear();
  context.renderLookahead();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(detailCalls.length, detailBeforeReset);
  assert.equal(context.lookaheadDetailId, null);
  assert.equal(context.lookaheadOffset, 0);

  // The week navigation leaves the detail and moves to the selected week.
  context.lookaheadDetailId = 'commitment-1';
  context.__commands['lookahead-week-prev']();
  assert.equal(context.lookaheadDetailId, null);
  assert.equal(context.lookaheadOffset, -1);
  await new Promise(resolve => setImmediate(resolve));
  assert.doesNotMatch(nodes['#main'].innerHTML, /weekly-detail/);

  // Source: selectSite and clearSession reset the selection and the offset.
  const selectSite = appSource.slice(appSource.indexOf('function selectSite(id)'),
    appSource.indexOf('function showModal('));
  assert.match(selectSite, /lookaheadDetailId = null/);
  assert.match(selectSite, /lookaheadOffset = 0/);
  const clearSession = appSource.slice(appSource.indexOf('function clearSession('),
    appSource.indexOf('// Counts pending 401 invalidations'));
  assert.match(clearSession, /lookaheadDetailId = null/);
  assert.match(clearSession, /lookaheadOffset = 0/);
  assert.match(appSource, /'lookahead-back': \(\) => \{ lookaheadDetailId = null; lookaheadEpoch \+= 1; render\(\); \}/);
});

test('confirmation instants are normalized to ISO with Z or offset', () => {
  assert.equal(weeklyInstantIso('2026-01-07T10:30:00+02:00'), '2026-01-07T08:30:00.000Z');
  assert.equal(weeklyInstantIso('2026-01-07T10:30:00.000Z'), '2026-01-07T10:30:00.000Z');
  const local = weeklyInstantIso('2026-01-07T10:30');
  assert.match(local, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.equal(weeklyInstantIso('not-a-date'), '');
  assert.equal(weeklyInstantIso(''), '');
});

test('detail actions follow the role matrix and explain why the taker cannot close', () => {
  const row = commitment({ status: 'preso', taken_by_id: 'taker-1' });
  const ownerOther = weeklyDetailMarkup(row, context({ role: 'owner', userId: 'user-1' }));
  assert.match(ownerOther, /data-command="lookahead-action-mantenuto"/);
  assert.match(ownerOther, /data-command="lookahead-action-mancato"/);
  assert.match(ownerOther, /data-command="lookahead-action-annullato"/);
  assert.doesNotMatch(ownerOther, /weekly-taker-note/);

  const ownerTaker = weeklyDetailMarkup(row, context({ role: 'owner', userId: 'taker-1' }));
  assert.match(ownerTaker, /weekly-taker-note/);
  assert.match(ownerTaker, /weeklyTakerBlocked/);
  assert.doesNotMatch(ownerTaker, /lookahead-action-mantenuto/);
  assert.doesNotMatch(ownerTaker, /lookahead-action-mancato/);
  assert.match(ownerTaker, /lookahead-action-annullato/);

  const editor = weeklyDetailMarkup(row, context({ role: 'editor', userId: 'user-1' }));
  assert.doesNotMatch(editor, /lookahead-action-/);
  assert.match(editor, /weeklyReadOnly/);

  const proposal = commitment({ status: 'proposto', taken_by_id: null, proposed_by_id: 'author-1' });
  const editorProposal = weeklyDetailMarkup(proposal, context({ role: 'editor', userId: 'user-1' }));
  assert.match(editorProposal, /lookahead-action-take/);
  assert.match(editorProposal, /lookahead-action-annullato/);
  const viewerProposal = weeklyDetailMarkup(proposal, context({ role: 'viewer', userId: 'user-1' }));
  assert.doesNotMatch(viewerProposal, /lookahead-action-/);
  assert.match(viewerProposal, /weeklyReadOnly/);
});

test('create and take forms expose the documented fields and escape references', () => {
  const ctx = context({
    role: 'editor', userId: 'user-1',
    tasks: [{ id: 'task-1', title: 'Task <script>alert(1)</script>', status: 'todo' }],
    members: [
      { user_id: 'user-1', name: 'Self <b>', role: 'editor' },
      { user_id: 'user-2', name: 'Other member', role: 'worker' },
      { user_id: 'user-3', name: 'Viewer member', role: 'viewer' },
    ],
  });
  const create = weeklyCreateFormMarkup(ctx);
  assert.match(create, /data-weekly-form="create"/);
  assert.match(create, /name="task_id" required/);
  assert.match(create, /value="task-1"/);
  assert.doesNotMatch(create, /<script>alert/);
  assert.match(create, /Task &lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(create, /name="result"/);
  assert.match(create, /name="criterion"/);
  assert.match(create, /name="promised_day" type="date"/);
  assert.match(create, /name="responsible_kind"/);
  assert.match(create, /value="crew"/);
  assert.match(create, /value="company"/);
  assert.match(create, /name="responsible_name"/);
  assert.match(create, /class="form-error"/);
  assert.match(create, /type="submit"/);

  const proposal = commitment({
    status: 'proposto', taken_by_id: null, promised_day: null,
    confirmation_form: null, result: 'Old <result>', criterion: 'Old <criterion>',
    responsible_kind: 'crew', responsible_name: 'Crew <1>',
  });
  const take = weeklyTakeFormMarkup(proposal, ctx);
  assert.match(take, /data-weekly-form="take"/);
  assert.match(take, /data-commitment="commitment-1"/);
  assert.match(take, /name="promised_day"[^>]*required/);
  assert.match(take, /name="confirmation_form"/);
  assert.match(take, /weeklyFormStructuredConfirmation/);
  assert.match(take, /weeklyFormDiaryEntry/);
  assert.match(take, /weeklyFormAttachment/);
  assert.match(take, /name="taken_by_id"/);
  assert.match(take, /value="user-1" selected/);
  assert.match(take, /value="user-2"/);
  assert.doesNotMatch(take, /value="user-3"/);
  assert.match(take, /Old &lt;result&gt;/);
  assert.match(take, /Old &lt;criterion&gt;/);
  assert.match(take, /Crew &lt;1&gt;/);
  assert.match(take, /weeklyTakeHint/);

  const viewerTake = weeklyTakeFormMarkup(proposal, { ...ctx, role: 'viewer' });
  assert.doesNotMatch(viewerTake, /value="user-2"/);
});

test('kept outcome excludes self and taker from confirmers and locks the form', () => {
  const row = commitment({
    status: 'preso', taken_by_id: 'taker-1', confirmation_form: 'attachment',
  });
  const ctx = context({
    role: 'owner', userId: 'user-1',
    members: [
      { user_id: 'user-1', name: 'Current <script>', role: 'owner' },
      { user_id: 'taker-1', name: 'Taker', role: 'editor' },
      { user_id: 'user-3', name: 'Confirmer <b>', role: 'verifier' },
      { user_id: 'user-4', name: 'Other', role: 'worker' },
      { user_id: 'user-5', name: 'Viewer confirmer', role: 'viewer' },
    ],
  });
  const kept = weeklyOutcomeFormMarkup(row, 'mantenuto', ctx);
  assert.match(kept, /data-weekly-form="outcome"/);
  assert.match(kept, /data-outcome="mantenuto"/);
  assert.match(kept, /data-confirmation-form="attachment"/);
  assert.match(kept, /name="outcome" value="mantenuto"/);
  assert.match(kept, /name="confirmed_by_id"/);
  assert.match(kept, /value="user-3"/);
  assert.match(kept, /value="user-4"/);
  assert.match(kept, /value="user-5"/);
  assert.match(kept, /Viewer confirmer/);
  assert.doesNotMatch(kept, /value="user-1"/);
  assert.doesNotMatch(kept, /value="taker-1"/);
  assert.doesNotMatch(kept, /Current &lt;script&gt;/);
  assert.match(kept, /Confirmer &lt;b&gt;/);
  assert.match(kept, /name="confirmed_at" type="datetime-local" maxlength="300" required/);
  assert.match(kept, /name="confirmation_source"/);
  assert.match(kept, /weekly-readonly/);
  assert.match(kept, /weeklyFormAttachment/);
  assert.match(kept, /name="confirmation_form" value="attachment"/);
  assert.match(kept, /weeklyConfirmationFormFixed/);
  assert.match(kept, /weeklyOutcomeKeptHint/);

  const noConfirmer = weeklyOutcomeFormMarkup(row, 'mantenuto', context({
    role: 'owner', userId: 'user-1',
    members: [
      { user_id: 'user-1', name: 'Current', role: 'owner' },
      { user_id: 'taker-1', name: 'Taker', role: 'editor' },
    ],
  }));
  assert.match(noConfirmer, /weeklyNoConfirmer/);
});

test('missed and cancelled outcomes use the catalogue and the note hint', () => {
  const row = commitment({ status: 'preso', taken_by_id: 'taker-1' });
  const ctx = context({ role: 'verifier', userId: 'user-2' });
  for (const outcome of ['mancato', 'annullato']) {
    const markup = weeklyOutcomeFormMarkup(row, outcome, ctx);
    assert.match(markup, new RegExp(`data-outcome="${outcome}"`));
    assert.match(markup, /name="reason_code" required/);
    assert.match(markup, /name="reason_note"/);
    assert.match(markup, /weeklyReasonNoteRequired/);
    for (const code of WEEKLY_REASON_CODES) {
      assert.match(markup, new RegExp(`value="${code}"`));
      assert.match(markup, new RegExp(`weeklyReason_${code}`));
    }
    assert.doesNotMatch(markup, /name="confirmed_by_id"/);
  }
  assert.match(weeklyOutcomeFormMarkup(row, 'mancato', ctx), /weeklyOutcomeMissedHint/);
  assert.match(weeklyOutcomeFormMarkup(row, 'annullato', ctx), /weeklyOutcomeCancelHint/);
  // The alternate signature with outcome in the context also works.
  assert.match(weeklyOutcomeFormMarkup(row, { ...ctx, outcome: 'annullato' }), /data-outcome="annullato"/);
});

test('the constraint form exposes the documented fields and builds the request of the chosen kind', () => {
  const form = weeklyConstraintFormMarkup(commitment(), context({ role: 'editor', userId: 'user-1' }));
  assert.match(form, /<form id="weekly-constraint-form" class="weekly-form weekly-constraint-form" data-weekly-form="constraint"\s+data-commitment="commitment-1">/);
  assert.match(form, /<div class="form-error" role="alert"/);
  assert.match(form, /<select id="weekly-constraint-kind" name="kind" required>/);
  assert.match(form, /<option value="">weeklyConstraintChooseKind<\/option>/);
  for (const kind of WEEKLY_CONSTRAINT_KINDS) {
    assert.match(form, new RegExp(`value="${kind}">weeklyConstraintKind_${kind}</option>`));
  }
  // The reference fields ship hidden: the shell shows them once a kind is chosen.
  assert.match(form, /<label data-constraint-ref hidden class="field" for="weekly-constraint-ref-kind">/);
  assert.match(form, /<select id="weekly-constraint-ref-kind" name="ref_kind">/);
  assert.match(form, /<label data-constraint-ref hidden class="field" for="weekly-constraint-ref-id">/);
  assert.match(form, /<input id="weekly-constraint-ref-id" name="ref_id" type="text" maxlength="64"/);
  assert.match(form, /<option value="">weeklyConstraintRefNone<\/option>/);
  for (const ref of WEEKLY_CONSTRAINT_REF_KINDS) {
    assert.match(form, new RegExp(`value="${ref}">weeklyConstraintRef_${ref}</option>`));
  }
  assert.match(form, /<input id="weekly-constraint-label" name="label" type="text" maxlength="300"/);
  assert.match(form, /<textarea id="weekly-constraint-note" name="note" rows="3" maxlength="2000">/);
  assert.match(form, /weeklyConstraintRefIdHint/);
  assert.match(form, /weeklyConstraintLabelHint/);
  assert.match(form, /weeklyConstraintFormHint/);
  assert.match(form, /<button type="submit" class="primary">weeklyConstraintNew<\/button>/);
  // It lives in the detail, not in a dialog: there is nothing to cancel.
  assert.doesNotMatch(form, /close-modal/);
  assert.equal(form.match(/data-constraint-ref/g).length, 2);

  // What each kind shows and requires.
  assert.deepEqual(weeklyConstraintFieldState('material', ''), {
    showsRef: true, refKinds: ['purchase_order_item'], refKind: 'purchase_order_item',
    refIdRequired: true, labelRequired: false,
  });
  assert.deepEqual(weeklyConstraintFieldState('hold', 'asset'), {
    showsRef: true, refKinds: ['itp_point'], refKind: 'itp_point',
    refIdRequired: true, labelRequired: false,
  });
  assert.deepEqual(weeklyConstraintFieldState('resource', 'team'), {
    showsRef: true, refKinds: ['asset', 'team', 'company'], refKind: 'team',
    refIdRequired: true, labelRequired: false,
  });
  assert.deepEqual(weeklyConstraintFieldState('resource', 'itp_point'), {
    showsRef: true, refKinds: ['asset', 'team', 'company'], refKind: '',
    refIdRequired: false, labelRequired: false,
  });
  assert.deepEqual(weeklyConstraintFieldState('resource', ''), {
    showsRef: true, refKinds: ['asset', 'team', 'company'], refKind: '',
    refIdRequired: false, labelRequired: false,
  });
  assert.deepEqual(weeklyConstraintFieldState('access', 'asset'), {
    showsRef: false, refKinds: [], refKind: '', refIdRequired: false, labelRequired: true,
  });
  assert.deepEqual(weeklyConstraintFieldState('', ''), {
    showsRef: false, refKinds: [], refKind: '', refIdRequired: false, labelRequired: false,
  });
  assert.deepEqual(weeklyConstraintFieldState('constructor', ''), {
    showsRef: false, refKinds: [], refKind: '', refIdRequired: false, labelRequired: false,
  });

  // The request body: a reference only as a pair, blanks are not sent.
  assert.deepEqual(weeklyConstraintInput({
    kind: 'material', ref_kind: 'purchase_order_item', ref_id: ' po-item-1 ', label: '', note: ' Before the front opens ',
  }), { kind: 'material', refKind: 'purchase_order_item', refId: 'po-item-1', note: 'Before the front opens' });
  assert.deepEqual(weeklyConstraintInput({ kind: 'resource', ref_kind: 'asset', ref_id: '' }), { kind: 'resource' });
  assert.deepEqual(weeklyConstraintInput({ kind: 'resource', ref_id: 'asset-1' }), { kind: 'resource' });
  assert.deepEqual(weeklyConstraintInput({ kind: 'access', label: ' Night permit ' }), { kind: 'access', label: 'Night permit' });
  assert.deepEqual(weeklyConstraintInput({ kind: ' resource ', ref_kind: ' team ', ref_id: ' team-1 ', label: 'Crew A', note: '' }),
    { kind: 'resource', refKind: 'team', refId: 'team-1', label: 'Crew A' });
  assert.equal(weeklyConstraintInput({ kind: 'wbs', label: 'Not a kind' }), null);
  assert.equal(weeklyConstraintInput({ kind: '' }), null);
  assert.equal(weeklyConstraintInput({}), null);
});

test('the api client sends slice B writes with snake_case bodies and Idempotency-Key', async () => {
  const calls = [];
  const reply = value => ({ status: 200, ok: true, headers: { get: () => null }, json: async () => value });
  const api = createApi({
    baseUrl: 'https://api.example.invalid',
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return reply({ id: 'commitment-1', site_id: 'site-1', status: 'proposto', events: [] });
    },
  });
  await api.createCommitment('site-1', {
    taskId: 'task-1', result: 'R', criterion: 'C', promisedDay: '2026-01-08',
    responsibleKind: 'crew', responsibleName: 'Crew',
  }, 'key-create');
  let call = calls.at(-1);
  assert.equal(call.url, 'https://api.example.invalid/api/sites/site-1/commitments');
  assert.equal(call.options.method, 'POST');
  assert.equal(call.options.headers['Idempotency-Key'], 'key-create');
  assert.deepEqual(JSON.parse(call.options.body), {
    task_id: 'task-1', result: 'R', criterion: 'C', promised_day: '2026-01-08',
    responsible_kind: 'crew', responsible_name: 'Crew',
  });

  await api.takeCommitment('site-1', 'commitment-1', {
    promisedDay: '2026-01-08', confirmationForm: 'structured_confirmation',
    takenById: 'user-2', result: 'R2', criterion: 'C2', weekStart: '2026-01-05',
  }, 'key-take');
  call = calls.at(-1);
  assert.equal(call.url, 'https://api.example.invalid/api/sites/site-1/commitments/commitment-1/take');
  assert.equal(call.options.method, 'POST');
  assert.equal(call.options.headers['Idempotency-Key'], 'key-take');
  // The planning week of the taking travels with it, snake_case on the wire.
  assert.deepEqual(JSON.parse(call.options.body), {
    promised_day: '2026-01-08', confirmation_form: 'structured_confirmation',
    taken_by_id: 'user-2', result: 'R2', criterion: 'C2', week_start: '2026-01-05',
  });
  assert.equal('version' in JSON.parse(call.options.body), false);

  await api.closeCommitment('site-1', 'commitment-1', {
    outcome: 'mantenuto', confirmedById: 'user-3', confirmedAt: '2026-01-07T10:00:00.000Z',
    confirmationSource: 'Diary note', confirmationForm: 'structured_confirmation',
  }, 'key-kept');
  call = calls.at(-1);
  assert.equal(call.url, 'https://api.example.invalid/api/sites/site-1/commitments/commitment-1/outcome');
  assert.equal(call.options.headers['Idempotency-Key'], 'key-kept');
  assert.deepEqual(JSON.parse(call.options.body), {
    outcome: 'mantenuto', confirmed_by_id: 'user-3', confirmed_at: '2026-01-07T10:00:00.000Z',
    confirmation_source: 'Diary note', confirmation_form: 'structured_confirmation',
  });

  await api.closeCommitment('site-1', 'commitment-1', {
    outcome: 'mancato', reasonCode: 'other', reasonNote: 'Synthetic note',
  }, 'key-missed');
  call = calls.at(-1);
  assert.deepEqual(JSON.parse(call.options.body), {
    outcome: 'mancato', reason_code: 'other', reason_note: 'Synthetic note',
  });

  await api.publishWeek('site-1', '2026-01-05', 'key-publish');
  call = calls.at(-1);
  assert.equal(call.url, 'https://api.example.invalid/api/sites/site-1/commitments/weeks/2026-01-05/publish');
  assert.equal(call.options.method, 'POST');
  assert.equal(call.options.headers['Idempotency-Key'], 'key-publish');
  assert.equal(call.options.body, '{}');

  assert.deepEqual(weeklyCommitmentPayload({
    outcome: 'annullato', reasonCode: 'materials', reasonNote: null,
  }), { outcome: 'annullato', reason_code: 'materials', reason_note: null });
  assert.deepEqual(weeklyCommitmentPayload({
    outcome: 'mantenuto', confirmationSource: 'Source',
  }), { outcome: 'mantenuto', confirmation_source: 'Source' });
});

test('the api client lists, adds and removes the constraints of a commitment', async () => {
  const calls = [];
  const reply = value => ({ status: 200, ok: true, headers: { get: () => null }, json: async () => value });
  let answer = null;
  const api = createApi({
    baseUrl: 'https://api.example.invalid',
    fetchImpl: async (url, options) => { calls.push({ url, options }); return reply(answer); },
  });
  const base = 'https://api.example.invalid/api/sites/site-1/commitments/commitment-1/constraints';

  answer = [constraint({
    id: 'c-1', kind: 'material', ref_kind: 'purchase_order_item', ref_id: 'po-item-1',
    label: null, ref_label: 'PO-001 · MAT-1 · Synthetic cable', display_label: 'PO-001 · MAT-1 · Synthetic cable', frozen: true,
  })];
  const list = await api.listCommitmentConstraints('site-1', 'commitment-1');
  assert.equal(calls.at(-1).url, base);
  assert.equal(calls.at(-1).options.method, undefined);
  assert.equal(list.length, 1);
  assert.equal(list[0].displayLabel, 'PO-001 · MAT-1 · Synthetic cable');
  assert.equal(list[0].refKind, 'purchase_order_item');
  assert.equal(list[0].commitmentId, 'commitment-1');
  assert.equal(list[0].frozen, true);

  answer = constraint({ id: 'c-2', kind: 'access', label: 'Night permit', display_label: 'Night permit' });
  const added = await api.addCommitmentConstraint('site-1', 'commitment-1', {
    kind: 'access', label: 'Night permit', note: 'Synthetic note',
  }, 'key-constraint');
  let call = calls.at(-1);
  assert.equal(call.url, base);
  assert.equal(call.options.method, 'POST');
  assert.equal(call.options.headers['Idempotency-Key'], 'key-constraint');
  assert.deepEqual(JSON.parse(call.options.body), { kind: 'access', label: 'Night permit', note: 'Synthetic note' });
  assert.equal(added.id, 'c-2');
  assert.equal(added.displayLabel, 'Night permit');

  // Without a key the header is not sent, and a reference travels snake_case.
  await api.addCommitmentConstraint('site-1', 'commitment-1', { kind: 'hold', refKind: 'itp_point', refId: 'itp-1' });
  call = calls.at(-1);
  assert.equal('Idempotency-Key' in call.options.headers, false);
  assert.deepEqual(JSON.parse(call.options.body), { kind: 'hold', ref_kind: 'itp_point', ref_id: 'itp-1' });

  answer = { id: 'c-2', commitment_id: 'commitment-1', removed: true };
  const removed = await api.removeCommitmentConstraint('site-1', 'commitment-1', 'c-2');
  call = calls.at(-1);
  assert.equal(call.url, `${base}/c-2`);
  assert.equal(call.options.method, 'DELETE');
  assert.equal(call.options.body, undefined);
  assert.equal(removed.removed, true);
  assert.equal(removed.commitmentId, 'commitment-1');

  assert.deepEqual(weeklyConstraintPayload({ kind: 'resource', ref_kind: 'asset', ref_id: 'asset-1', label: null }),
    { kind: 'resource', ref_kind: 'asset', ref_id: 'asset-1', label: null });
  assert.deepEqual(weeklyConstraintPayload({ kind: 'access' }), { kind: 'access' });
  assert.equal(weeklyConstraintFromApi(null), null);
});

test('the shell keeps one idempotency key per form and reloads conflicts without retry', async () => {
  const ui = lookaheadUi();
  const form = { dataset: {} };
  const first = ui.context.weeklyIdempotencyKey(form);
  const second = ui.context.weeklyIdempotencyKey(form);
  assert.match(first, /^[0-9a-f-]{36}$|^weekly-/);
  assert.equal(first, second);
  assert.equal(form.dataset.idempotencyKey, first);

  const renderer = appSource.slice(appSource.indexOf('function lookaheadViewContext('),
    appSource.indexOf('function renderItp()'));
  assert.match(renderer, /function submitWeeklyForm\(form\)/);
  assert.match(renderer, /const key = weeklyIdempotencyKey\(form\)/);
  assert.match(renderer, /freshApi\.createCommitment\(selected, input, key\)/);
  assert.match(renderer, /freshApi\.takeCommitment\(selected, id, input, key\)/);
  assert.match(renderer, /freshApi\.closeCommitment\(selected, id, input, key\)/);
  assert.match(renderer, /freshApi\.publishWeek\(selected, week, lookaheadPublishKey\.key\)/);
  assert.match(renderer, /error\?\.code === 'COMMITMENT_CONFLICT'/);
  assert.match(renderer, /reloadLookaheadDetailAfterConflict/);
  assert.match(renderer, /weeklyConflictReloaded/);
  assert.match(renderer, /WEEK_OUTCOMES_OPEN/);
  assert.match(renderer, /outcomesOpen/);
  assert.match(renderer, /weeklyOpenTaken/);
  assert.match(renderer, /WEEK_ALREADY_PUBLISHED/);
  assert.match(renderer, /weeklyNoteRequired\(input\.reasonCode\)/);
  assert.match(renderer, /new Error\('weeklyReasonNoteRequired'\)/);
  assert.match(renderer, /weeklyInstantIso\(data\.confirmed_at\)/);
  assert.match(appSource, /'lookahead-new': \(\) => \{ void showLookaheadCreate\(\); \}/);
  assert.match(appSource, /'lookahead-publish': \(\) => \{ void publishLookaheadWeek\(\); \}/);
  assert.match(appSource, /'lookahead-action-take':/);
  assert.match(appSource, /form\.dataset\?\.weeklyForm/);
  assert.match(appSource, /await submitWeeklyForm\(form\)/);
  assert.doesNotMatch(appSource, /'lookahead-action-take'[\s\S]{0,200}addOp/);
  // The constraints are written with the same per-form key and the same
  // detail reload; the constraint form shows the server message on a refusal.
  assert.match(renderer, /freshApi\.addCommitmentConstraint\(selected, id, input, key\)/);
  assert.match(renderer, /freshApi\.removeCommitmentConstraint\(selected, commitmentId, constraintId\)/);
  assert.match(renderer, /weeklyConstraintInput\(data\)/);
  assert.match(renderer, /weeklyConstraintErrorMessage\(error, t\)/);
  assert.match(appSource, /form\.dataset\.weeklyForm === 'constraint'/);
  assert.match(appSource, /'lookahead-constraint-remove': \(\) => \{ void removeLookaheadConstraint\(target\.dataset\.commitment, id\); \}/);
});

test('the shell adds a constraint with the fields of the chosen kind and one key per form', async () => {
  const calls = [];
  const ui = lookaheadUi();
  ui.context.freshApi.addCommitmentConstraint = async (...args) => {
    calls.push(args);
    return constraint({ id: 'c-new' });
  };
  const form = fakeForm({
    kind: 'material', ref_kind: 'purchase_order_item', ref_id: 'po-item-1', label: '',
    note: 'Before the front opens',
  }, { weeklyForm: 'constraint', commitment: 'commitment-1' });
  const row = await ui.context.submitWeeklyForm(form);
  assert.equal(row.id, 'c-new');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].slice(0, 3), ['site-1', 'commitment-1', {
    kind: 'material', refKind: 'purchase_order_item', refId: 'po-item-1', note: 'Before the front opens',
  }]);
  const key = calls[0][3];
  assert.match(key, /^[0-9a-f-]{36}$|^weekly-/);
  // The caches are dropped so the detail shows what the server stored.
  assert.equal(ui.context.lookaheadEpoch, 1);
  assert.deepEqual(ui.toasts, [messages.it.weeklyConstraintAdded]);
  // A second submit of the same form replays the same key.
  await ui.context.submitWeeklyForm(form);
  assert.equal(calls.length, 2);
  assert.equal(calls[1][3], key);

  // Whoever cannot propose adds nothing.
  const viewerUi = lookaheadUi();
  const viewerCalls = [];
  viewerUi.context.role = () => 'viewer';
  viewerUi.context.freshApi.addCommitmentConstraint = async (...args) => { viewerCalls.push(args); };
  await assert.rejects(() => viewerUi.context.submitWeeklyForm(fakeForm({ kind: 'access', label: 'Night permit' },
    { weeklyForm: 'constraint', commitment: 'commitment-1' })), /forbidden/);
  assert.deepEqual(viewerCalls, []);

  // A kind the contract does not know is refused before the request.
  const invalidUi = lookaheadUi();
  const invalidCalls = [];
  invalidUi.context.freshApi.addCommitmentConstraint = async (...args) => { invalidCalls.push(args); };
  await assert.rejects(() => invalidUi.context.submitWeeklyForm(fakeForm({ kind: 'wbs', label: 'x' },
    { weeklyForm: 'constraint', commitment: 'commitment-1' })), /invalidData/);
  assert.deepEqual(invalidCalls, []);
});

test('the take submit declares the selected week as its planning horizon', async () => {
  const calls = [];
  const ui = lookaheadUi();
  ui.context.freshApi.takeCommitment = async (...args) => {
    calls.push(args);
    return commitment({ status: 'preso' });
  };
  const takeForm = () => ({
    dataset: { weeklyForm: 'take', commitment: 'commitment-1' },
    elements: {
      promised_day: { value: '2026-01-08' }, confirmation_form: { value: 'structured_confirmation' },
      taken_by_id: { value: '' }, result: { value: '' }, criterion: { value: '' },
      responsible_kind: { value: '' }, responsible_name: { value: '' },
    },
  });
  const form = takeForm();
  const row = await ui.context.submitWeeklyForm(form);
  assert.equal(row.status, 'preso');
  assert.equal(calls.length, 1);
  // The selected lookahead week travels with the taking, as it does with the
  // proposal: the server checks the promised day against that week.
  assert.deepEqual(calls[0].slice(0, 2), ['site-1', 'commitment-1']);
  assert.deepEqual({ ...calls[0][2] }, {
    promisedDay: '2026-01-08', confirmationForm: 'structured_confirmation', weekStart: '2026-01-05',
  });
  const key = calls[0][3];
  assert.match(key, /^[0-9a-f-]{36}$|^weekly-/);

  // Walking to another week moves the declared horizon with the selection, and
  // the same form instance keeps its key.
  ui.context.lookaheadOffset = -1;
  await ui.context.submitWeeklyForm(form);
  assert.equal(calls[1][2].weekStart, '2025-12-29');
  assert.equal(calls[1][3], key);

  // A refusal on the horizon is not a conflict: it reaches the form, which
  // shows the translated cause and keeps the values.
  const refusedUi = lookaheadUi();
  refusedUi.context.freshApi.takeCommitment = async () => {
    throw Object.assign(new Error('promised_day must fall in the planning week 2026-01-05 to 2026-01-11 (UTC).'),
      { status: 422, code: 'COMMITMENT_OUTSIDE_HORIZON' });
  };
  await assert.rejects(() => refusedUi.context.submitWeeklyForm(takeForm()), error => {
    assert.equal(error.status, 422);
    assert.equal(error.code, 'COMMITMENT_OUTSIDE_HORIZON');
    assert.equal(weeklyErrorMessage(error, t), t('weeklyErrorCommitmentOutsideHorizon'));
    return true;
  });
  assert.deepEqual(refusedUi.toasts, []);
  const modal = refusedUi.modalCalls.at(-1);
  assert.equal(modal, undefined, 'the refused taking writes nothing and opens no dialog');

  // The shell reads the horizon from the selection in the take branch, and the
  // take form carries the target where the refusal is shown.
  const renderer = appSource.slice(appSource.indexOf('function lookaheadViewContext('),
    appSource.indexOf('function renderItp()'));
  const takeBranch = renderer.slice(renderer.indexOf("if (kind === 'take')"),
    renderer.indexOf("if (kind !== 'outcome')"));
  assert.match(takeBranch, /input\.weekStart = lookaheadSelectedWeek\(\);/);
  assert.match(weeklyTakeFormMarkup(commitment({ status: 'proposto' }), context({ role: 'editor', userId: 'user-1' })),
    /class="form-error"/);
});

test('removing a constraint reloads the detail on a refusal and says what the server said', async () => {
  const hold = constraint({
    id: 'c-1', kind: 'hold', ref_kind: 'itp_point', ref_id: 'itp-1',
    label: 'Hold on the pour', display_label: 'Hold on the pour', frozen: true,
  });
  const calls = [];
  const ui = lookaheadUi({
    detail: async () => commitment({ id: 'commitment-1', constraints: [hold] }),
  });
  ui.context.freshApi.removeCommitmentConstraint = async (...args) => {
    calls.push(args);
    return { id: 'c-1', commitment_id: 'commitment-1', removed: true };
  };
  // The button of a row names its commitment: the command passes it through.
  ui.context.target = { dataset: { commitment: 'commitment-1' } };
  ui.context.id = 'c-1';
  ui.context.__commands['lookahead-constraint-remove']();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [['site-1', 'commitment-1', 'c-1']]);
  assert.deepEqual(ui.toasts, [messages.it.weeklyConstraintRemoved]);
  assert.equal(ui.context.lookaheadEpoch, 1);

  // A constraint the week froze meanwhile: the server refuses with 409, the
  // detail is read again and the server message is what the page says.
  const frozenUi = lookaheadUi({
    detail: async () => commitment({ id: 'commitment-1', constraints: [hold] }),
  });
  frozenUi.context.freshApi.removeCommitmentConstraint = async () => {
    throw Object.assign(new Error('A constraint frozen by a published week cannot be removed.'),
      { status: 409, code: 'CONSTRAINT_FROZEN' });
  };
  frozenUi.context.lookaheadDetailId = 'commitment-1';
  await frozenUi.context.removeLookaheadConstraint('commitment-1', 'c-1');
  assert.deepEqual(frozenUi.toasts, [`${messages.it.weeklyErrorConstraintFrozen} `
    + messages.it.weeklyErrorServerDetail.replace('{message}', 'A constraint frozen by a published week cannot be removed.')]);
  assert.equal(frozenUi.context.lookaheadEpoch, 1);
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  const html = frozenUi.nodes['#main'].innerHTML;
  assert.match(html, /weekly-constraint-frozen/);
  assert.match(html, /Hold on the pour/);
  assert.doesNotMatch(html, /lookahead-constraint-remove/);

  // A transport or server failure is said without dropping the detail in the page.
  const failedUi = lookaheadUi();
  failedUi.context.freshApi.removeCommitmentConstraint = async () => {
    throw Object.assign(new Error('boom'), { status: 500, code: 'API_ERROR' });
  };
  await failedUi.context.removeLookaheadConstraint('commitment-1', 'c-1');
  assert.equal(failedUi.context.lookaheadEpoch, 0);
  assert.equal(failedUi.toasts.length, 1);

  // Neither a viewer nor an offline session reaches the request.
  const viewerUi = lookaheadUi();
  const viewerCalls = [];
  viewerUi.context.role = () => 'viewer';
  viewerUi.context.freshApi.removeCommitmentConstraint = async (...args) => { viewerCalls.push(args); };
  await viewerUi.context.removeLookaheadConstraint('commitment-1', 'c-1');
  assert.deepEqual(viewerCalls, []);
  assert.deepEqual(viewerUi.toasts, [messages.it.forbidden]);
  const offlineUi = lookaheadUi();
  const offlineCalls = [];
  offlineUi.context.offline = true;
  offlineUi.context.freshApi.removeCommitmentConstraint = async (...args) => { offlineCalls.push(args); };
  await offlineUi.context.removeLookaheadConstraint('commitment-1', 'c-1');
  assert.deepEqual(offlineCalls, []);
  assert.deepEqual(offlineUi.toasts, [messages.it.coreOnlineOnly]);
});

test('the reference fields of the constraint form follow the chosen kind', () => {
  const ui = lookaheadUi();
  const form = fakeForm({ kind: 'material' });
  const enabled = () => form.elements.ref_kind.options.filter(option => !option.disabled).map(option => option.value);
  ui.context.syncWeeklyConstraintFields(form);
  assert.deepEqual(enabled(), ['', 'purchase_order_item']);
  assert.equal(form.elements.ref_kind.value, 'purchase_order_item');
  assert.equal(form.elements.ref_id.required, true);
  assert.equal(form.elements.label.required, false);
  assert.deepEqual(form.refFields.map(field => field.hidden), [false, false]);

  // A hold names its ITP point; a selection of another kind does not survive.
  form.elements.kind.value = 'hold';
  ui.context.syncWeeklyConstraintFields(form);
  assert.deepEqual(enabled(), ['', 'itp_point']);
  assert.equal(form.elements.ref_kind.value, 'itp_point');
  assert.equal(form.elements.ref_id.required, true);

  // A resource may name an asset, a team or a company, or none: the identifier
  // is required only when a record is chosen.
  form.elements.kind.value = 'resource';
  ui.context.syncWeeklyConstraintFields(form);
  assert.deepEqual(enabled(), ['', 'asset', 'team', 'company']);
  assert.equal(form.elements.ref_kind.value, '');
  assert.equal(form.elements.ref_id.required, false);
  form.elements.ref_kind.value = 'team';
  ui.context.syncWeeklyConstraintFields(form);
  assert.equal(form.elements.ref_kind.value, 'team');
  assert.equal(form.elements.ref_id.required, true);
  assert.equal(form.elements.label.required, false);

  // An access names no record: the reference fields go away, the label is required.
  form.elements.kind.value = 'access';
  ui.context.syncWeeklyConstraintFields(form);
  assert.deepEqual(enabled(), ['']);
  assert.equal(form.elements.ref_kind.value, '');
  assert.equal(form.elements.ref_id.required, false);
  assert.equal(form.elements.label.required, true);
  assert.deepEqual(form.refFields.map(field => field.hidden), [true, true]);

  // No kind yet: nothing is required and no reference field is shown.
  const blank = fakeForm({});
  ui.context.syncWeeklyConstraintFields(blank);
  assert.equal(blank.elements.ref_id.required, false);
  assert.equal(blank.elements.label.required, false);
  assert.deepEqual(blank.refFields.map(field => field.hidden), [true, true]);

  // The shell listens to the form wherever it is rendered.
  assert.match(appSource, /document\.addEventListener\('change', async event => \{\s*\/\/ The fields of the constraint form depend on its kind[\s\S]{0,200}?const constraintForm = event\.target\.closest\?\.\('form\[data-weekly-form="constraint"\]'\);\s*if \(constraintForm\) syncWeeklyConstraintFields\(constraintForm\);/);
});

test('lookahead loading dialogs capture the modal version after opening', async () => {
  let resolveTasks;
  const ui = lookaheadUi({
    tasks: () => new Promise(resolve => { resolveTasks = resolve; }),
  });
  const creating = ui.context.showLookaheadCreate();
  assert.equal(ui.context.modalVersion, 1);
  assert.equal(ui.modalCalls.length, 1);
  assert.match(ui.modalCalls[0].content, /role="status"/);
  resolveTasks([{ id: 'task-1', title: 'Synthetic task', status: 'todo' }]);
  await creating;
  assert.equal(ui.modalCalls.length, 2);
  assert.match(ui.modalCalls[1].content, /data-weekly-form="create"/);
  assert.match(ui.modalCalls[1].content, /value="task-1"/);

  let rejectDetail;
  const actionUi = lookaheadUi({
    detail: () => new Promise((_, reject) => { rejectDetail = reject; }),
    assignable: async () => [{ user_id: 'user-1', name: 'Owner member', role: 'owner' }],
  });
  const opening = actionUi.context.openLookaheadAction('commitment-1', 'mantenuto');
  assert.equal(actionUi.context.modalVersion, 1);
  rejectDetail(Object.assign(new Error('Synthetic failure'), { status: 409, code: 'COMMITMENT_CONFLICT' }));
  await opening;
  assert.equal(actionUi.modalCalls.length, 2);
  assert.match(actionUi.modalCalls[1].content, /role="alert"/);
});

test('lookahead confirmers include viewers while takers keep the non-viewer filter', async () => {
  const calls = [];
  const members = [
    { user_id: 'user-1', name: 'Owner member', role: 'owner' },
    { user_id: 'taker-1', name: 'Taker member', role: 'editor' },
    { user_id: 'viewer-1', name: 'Viewer member', role: 'viewer' },
  ];
  const ui = lookaheadUi({
    assignable: async (...args) => { calls.push(args); return members; },
    detail: async () => commitment({
      status: 'preso', taken_by_id: 'taker-1', confirmation_form: 'attachment',
    }),
  });
  await ui.context.openLookaheadAction('commitment-1', 'mantenuto');
  assert.deepEqual(calls, [['site-1', 'confirmer']]);
  const kept = ui.modalCalls.at(-1).content;
  assert.match(kept, /name="confirmed_by_id"/);
  assert.match(kept, /value="viewer-1"/);
  assert.match(kept, /Viewer member/);
  assert.doesNotMatch(kept, /value="user-1"/);
  assert.doesNotMatch(kept, /value="taker-1"/);

  const takeUi = lookaheadUi({
    assignable: async () => members,
    detail: async () => commitment({
      status: 'proposto', taken_by_id: null, confirmation_form: 'structured_confirmation',
    }),
  });
  await takeUi.context.openLookaheadAction('commitment-1', 'take');
  const take = takeUi.modalCalls.at(-1).content;
  assert.match(take, /name="taken_by_id"/);
  assert.match(take, /value="user-1" selected/);
  assert.match(take, /value="taker-1"/);
  assert.doesNotMatch(take, /value="viewer-1"/);
});

test('409 WEEK_OUTCOMES_OPEN shows taken commitments to close and does not retry the PPC', async () => {
  const ppcCalls = [];
  const ui = lookaheadUi({
    list: async () => [
      { id: 'taken-1', status: 'preso', task_title: 'Synthetic taken', promised_day: '2026-01-08' },
      { id: 'proposed-1', status: 'proposto', task_title: 'Synthetic proposal' },
    ],
    ppc: async (selected, week) => {
      ppcCalls.push(week);
      throw Object.assign(new Error('open'), { code: 'WEEK_OUTCOMES_OPEN', status: 409 });
    },
  });
  ui.context.renderLookahead();
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  const html = ui.nodes['#lookahead-current'].innerHTML;
  assert.ok(html.includes(messages.it.weeklyErrorWeekOutcomesOpen));
  assert.ok(html.includes(messages.it.weeklyOpenTaken));
  assert.match(html, /data-id="taken-1"/);
  assert.match(html, /data-id="proposed-1"/);
  assert.equal(ppcCalls.filter(week => week === '2026-01-05').length, 1);
});

test('the service worker, browser allowlists and styles ship the lookahead module', () => {
  assert.match(swSource, /'\.\/weekly-commitments-ui\.mjs'/);
  assert.match(swSource, /const VERSION = 'siteassistant-v15-160';/);
  const swVersion = Number(/const VERSION = 'siteassistant-v15-(\d+)'/.exec(swSource)?.[1]);
  assert.ok(swVersion >= 136, `cache version ${swVersion}`);
  assert.match(browserC03, /'weekly-commitments-ui\.mjs'/);
  assert.match(browserQuality, /'weekly-commitments-ui\.mjs'/);
  assert.match(browserAssets, /'weekly-commitments-ui\.mjs'/);
  assert.match(browserPlaces, /'weekly-commitments-ui\.mjs'/);
  const badgeReset = cssSource.indexOf('.badge { background: var(--surface-2); color: var(--ink-2); border-color: var(--rule); }');
  assert.ok(badgeReset >= 0);
  for (const selector of ['.badge.weekly-status-proposto', '.badge.weekly-status-preso',
    '.badge.weekly-status-mantenuto', '.badge.weekly-status-mancato', '.badge.weekly-status-annullato']) {
    const at = cssSource.indexOf(selector);
    assert.ok(at > badgeReset, `${selector} must follow the .badge reset`);
    const body = cssSource.slice(at, cssSource.indexOf('}', at));
    assert.doesNotMatch(body, /#[0-9a-f]{3,8}/i, `${selector} must use tokens`);
    assert.match(body, /var\(--/);
  }
  for (const selector of ['.weekly-list', '.weekly-row', '.weekly-row-open', '.weekly-detail', '.weekly-timeline',
    '.weekly-ppc', '.weekly-weeknav', '.weekly-lookahead']) {
    assert.ok(cssSource.includes(selector), `${selector} must be styled`);
  }
});

test('the commitment list omits the reason segment when statusReasonCode is absent', () => {
  const rows = WEEKLY_STATUSES.map((status, index) => commitment({
    id: `commitment-${index}`, status, status_reason_code: null, status_reason_note: null,
  }));
  for (const row of rows) {
    const html = weeklyListMarkup([row], context());
    assert.doesNotMatch(html, /weeklyReason/, `status ${row.status} must not show a reason key`);
    assert.doesNotMatch(html, /Altro|Other/);
  }
  const withReason = weeklyListMarkup([
    commitment({ id: 'mancato-1', status: 'mancato', status_reason_code: 'materials' }),
  ], context());
  assert.match(withReason, /weeklyReason_materials/);
});

test('viewer detail render does not request assignable members while acting roles do', async () => {
  const assignableCalls = [];
  const viewerUi = lookaheadUi({
    detail: async () => commitment({ id: 'commitment-1' }),
    assignable: async (...args) => { assignableCalls.push(args); return []; },
  });
  viewerUi.context.role = () => 'viewer';
  viewerUi.context.lookaheadDetailId = 'commitment-1';
  viewerUi.context.renderLookahead();
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(assignableCalls, []);
  assert.match(viewerUi.nodes['#main'].innerHTML, /weekly-detail/);

  const ownerCalls = [];
  const ownerUi = lookaheadUi({
    detail: async () => commitment({ id: 'commitment-1' }),
    assignable: async (...args) => { ownerCalls.push(args); return []; },
  });
  ownerUi.context.lookaheadDetailId = 'commitment-1';
  ownerUi.context.renderLookahead();
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(ownerCalls, [['site-1', 'confirmer']]);
});

test('publish week action is hidden when the selected week already has a published snapshot', async () => {
  const publishedUi = lookaheadUi({
    ppc: async () => ({
      status: 'provisional', published: true, applicable: true, provisional: true,
      snapshot_id: 'snapshot-1', version: 1,
    }),
  });
  publishedUi.context.renderLookahead();
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.doesNotMatch(publishedUi.nodes['#main'].innerHTML, /lookahead-publish/);

  const unpublishedUi = lookaheadUi({
    ppc: async () => ({ status: 'no_plan', published: false }),
  });
  unpublishedUi.context.renderLookahead();
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.match(unpublishedUi.nodes['#main'].innerHTML, /lookahead-publish/);
});

test('offline and online handlers re-render the lookahead view', () => {
  const offlineHandler = appSource.slice(appSource.indexOf("window.addEventListener('offline'"),
    appSource.indexOf("window.addEventListener('online'"));
  const onlineHandler = appSource.slice(appSource.indexOf("window.addEventListener('online'"),
    appSource.indexOf("document.addEventListener('visibilitychange'"));
  assert.match(offlineHandler, /\['today', 'lookahead',/);
  assert.match(onlineHandler, /\['today', 'tasks', 'lookahead',/);
  assert.equal(messages.it.weeklyReason_insufficient_confirmation, 'Riscontro insufficiente');
});
