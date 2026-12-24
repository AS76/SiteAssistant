import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

import { messages } from '../app/i18n.mjs';
import { createApi, weeklyCommitmentFromApi, weeklyCommitmentPayload, weeklyPpcFromApi } from '../app/api.mjs';
import { initialView, navHubs, visibleModules } from '../app/domain.mjs';
import { NAV_ITEMS, navLabel } from '../app/navigation.mjs';
import {
  LOOKAHEAD_WEEKS, WEEKLY_LIST_LIMIT, WEEKLY_LOOKAHEAD_MAX, WEEKLY_LOOKAHEAD_MIN,
  WEEKLY_STATUSES, WEEKLY_REASON_CODES, WEEKLY_CONFIRMATION_FORMS,
  WEEKLY_PROPOSE_ROLES, WEEKLY_PUBLISH_ROLES, WEEKLY_VERIFY_ROLES,
  WEEKLY_TRANSCRIBE_ROLES, WEEKLY_ACTIONS, WEEKLY_NOTE_REQUIRED_REASONS,
  weekStart, addDays, weeksBetween, weeklyInstantLabel,
  normalizeCommitment, normalizeCommitmentEvent, normalizeWeekPpc,
  weeklyStatusKey, weeklyReasonKey, weeklyFormKey, weeklyEventKey, weeklyPpcStatusKey,
  weeklyActions, weeklyCanPropose, weeklyCanPublish, weeklyCanVerify, weeklyInstantIso,
  weeklyPpcMarkup, weeklyWeekNavMarkup, weeklyLookaheadMarkup, weeklyListMarkup,
  weeklyDetailMarkup, weeklyCreateFormMarkup, weeklyTakeFormMarkup, weeklyOutcomeFormMarkup,
  weeklyErrorMessage, weeklyMessageKeys,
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
const LOOKAHEAD_PAST_WEEKS = Number(/const LOOKAHEAD_PAST_WEEKS = (\d+);/.exec(appSource)?.[1]);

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
  const context = {
    view: 'lookahead',
    session: { user: { id: 'user-1' } },
    siteId: 'site-1',
    offline: false,
    navigator: { onLine: true },
    moduleVisible: () => true,
    role: () => 'owner',
    language: 'it',
    // The lookahead context names the site time zone for the readable instants.
    currentSite: () => ({ time_zone: 'Europe/Rome' }),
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
    toast() {},
    showModal(title, content) {
      context.modalVersion = (context.modalVersion || 0) + 1;
      modalCalls.push({ title, content });
    },
    closeModal() {}, modalVersion: 0,
    FormData: globalThis.FormData,
    render() {},
  };
  const block = appSource.slice(appSource.indexOf('function lookaheadViewContext('),
    appSource.indexOf('function renderItp()'));
  runInNewContext(block + `
    this.__lookahead = { renderLookahead, invalidateLookahead, lookaheadSelectedWeek,
      lookaheadOffsetBounds, lookaheadFutureWeeks, loadLookaheadWeekData, loadLookaheadDetail,
      loadLookaheadMembers, weeklyIdempotencyKey, showLookaheadCreate, openLookaheadAction,
      publishLookaheadWeek, submitWeeklyForm };
  `, context);
  Object.assign(context, context.__lookahead);
  context.render = () => context.renderLookahead();
  // The real command handlers are extracted from the shell so their resets can
  // be exercised against the lookahead state.
  const commandLines = appSource.split('\n')
    .filter(line => /^\s+'lookahead-(reload|back|week-prev|week-next|open|new|publish|action-[a-z]+)':/.test(line));
  runInNewContext(`this.__commands = {\n${commandLines.join('\n')}\n};`, context);
  return { context, nodes, modalCalls };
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
  assert.match(detail, /2026-01-09T05:00:00\.000Z/);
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
  }, context());
  assert.match(provisional, /weeklyPpcProvisional/);
  assert.match(provisional, /4\/6 · 66\.7%/);
  assert.match(provisional, /weeklyOpenOutcomes: 2/);
  assert.match(provisional, /weeklyCancellations/);
  assert.match(provisional, /materials × 1/);
  assert.match(provisional, /weeklyAddedAfterPublication/);
  assert.match(provisional, /v2/);
  // The raw instant is an attribute of the element, never the text of the panel.
  assert.doesNotMatch(provisional, />[^<]*2026-01-05T07:00:00\.000Z[^<]*</);
  assert.match(provisional, /data-published-at="2026-01-05T07:00:00\.000Z"/);
  const consolidated = weeklyPpcMarkup({
    status: 'consolidated', published: true, applicable: true, consolidated: true, numerator: 5, denominator: 5, percentage: 100,
  }, context());
  assert.match(consolidated, /weeklyPpcConsolidated/);
  assert.match(consolidated, /5\/5 · 100\.0%/);
});

test('the publication instant is readable and keeps the ISO value only in attributes', () => {
  const iso = '2026-01-05T07:00:00.000Z';
  const ppc = {
    status: 'consolidated', published: true, applicable: true, consolidated: true,
    numerator: 5, denominator: 5, percentage: 100, snapshot_id: 'snapshot-1', version: 2, published_at: iso,
  };
  const label = (extra = {}) => /<time[^>]*>([^<]*)<\/time>/.exec(weeklyPpcMarkup(ppc, context(extra)))[1];
  // Same style and language as the instants of the rest of the app, in the site time zone.
  assert.match(label({ timeZone: 'UTC' }), /^05 gen 2026,\s*07:00$/);
  assert.match(label({ timeZone: 'Australia/Sydney' }), /^05 gen 2026,\s*18:00$/);
  assert.match(label({ timeZone: 'UTC', language: 'en' }), /^05 Jan 2026,\s*07:00$/);
  const utc = weeklyPpcMarkup(ppc, context({ timeZone: 'UTC' }));
  assert.match(utc, new RegExp(`datetime="${iso.replaceAll('.', '\\.')}" data-published-at="${iso.replaceAll('.', '\\.')}"`));
  assert.equal(utc.includes(`>${iso}<`), false);
  // An unknown zone name degrades to the runtime zone instead of breaking the panel.
  const broken = weeklyPpcMarkup(ppc, context({ timeZone: 'Not/AZone' }));
  assert.match(broken, /<time[^>]*data-published-at=/);
  assert.equal(broken.includes(`>${iso}<`), false);
  // The helper reports an unusable value as unavailable, never as the raw text.
  assert.equal(weeklyInstantLabel('not-a-date', { timeZone: 'UTC' }), '—');
  assert.equal(weeklyInstantLabel(null), '—');
  assert.equal(weeklyInstantLabel(''), '—');
  // The shell hands the site time zone to the lookahead context.
  assert.match(appSource, /timeZone: timeZoneForSite\(currentSite\(\)\)/);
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
  assert.deepEqual(navHubs().find(hub => hub.id === 'regia').items, ['today', 'overview', 'lookahead']);
  assert.deepEqual(navHubs({ tasks: false }).find(hub => hub.id === 'regia').items, ['today', 'overview']);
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
      'lookahead-action-take', 'lookahead-back', 'lookahead-new', 'lookahead-open',
      'lookahead-publish', 'lookahead-reload', 'lookahead-week-next', 'lookahead-week-prev']);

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
    takenById: 'user-2', result: 'R2', criterion: 'C2',
  }, 'key-take');
  call = calls.at(-1);
  assert.equal(call.url, 'https://api.example.invalid/api/sites/site-1/commitments/commitment-1/take');
  assert.equal(call.options.method, 'POST');
  assert.equal(call.options.headers['Idempotency-Key'], 'key-take');
  assert.deepEqual(JSON.parse(call.options.body), {
    promised_day: '2026-01-08', confirmation_form: 'structured_confirmation',
    taken_by_id: 'user-2', result: 'R2', criterion: 'C2',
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
  assert.match(swSource, /const VERSION = 'siteassistant-v15-141';/);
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
