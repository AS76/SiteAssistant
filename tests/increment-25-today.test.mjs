import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { validDate, initialView, todayActions, todayBlockedTaskMeta, todayRoleQueues, recentActions, visibleModules, filterSortRecords, corePermissions, allowedTransitions, defaultViewState, navHubs, hubForView, counts, deviationManagementCount, shortReference } from '../app/domain.mjs';
import { navLabel, renderHubBar, renderSubStrip, renderMobileNav } from '../app/navigation.mjs';
import { messages } from '../app/i18n.mjs';
import { createOfflineStore, overlayPending, taskLocationNeedsReview } from '../app/offline.mjs';
import { mockIndexedDB, mockLocks } from './helpers/indexeddb.mjs';
import { hasOpenProgressSteps } from '../app/domain.mjs';

const day = '2026-04-15', userId = 'synthetic-user';
const task = (id, extra = {}) => ({ id, title: `Synthetic ${id}`, siteId: 'site-a', kind: 'ordinary', status: 'todo', due: day, executor_id: userId, ...extra });
const input = extra => ({ userId, today: day, diary: [{ date: day }], ...extra });
const ids = rows => Array.from(rows, row => row.id);
const progress = id => ({ id, description: `Synthetic ${id}`, steps: [{ percent: 0 }] });

test('personal overdue tasks precede today, verification, and shared actions without duplicates', () => {
  const tasks = [task('today'), task('overdue', { due: '2026-04-01' }), task('review', { executor_id: 'other', verifier_id: userId, status: 'to_verify', due: null }),
    task('both', { verifier_id: userId, status: 'to_verify' }), task('future', { due: '2026-04-16' }), task('closed', { status: 'closed' }),
    task('other', { executor_id: 'other' })];
  const before = structuredClone(tasks);
  const result = todayActions(input({ tasks }));
  assert.deepEqual(ids(result), ['overdue', 'both', 'today', 'review']);
  assert.equal(new Set(ids(result)).size, result.length);
  assert.equal(result.at(-1).meta.label, 'todayVerify');
  assert.deepEqual(result[0].target, { view: 'tasks', filters: { id: 'overdue' } });
  assert.deepEqual(tasks, before);
});

test('five-row budget applies across personal, progress, diary and read-only deviations', () => {
  const result = todayActions(input({ tasks: [task('mine'), task('review', { executor_id: 'other', verifier_id: userId, status: 'to_verify' })],
    progress: [progress('p3'), progress('p1'), progress('p2')], diary: [], deviations: [{ id: 'd', status: 'open' }] }));
  assert.deepEqual(result.map(row => row.kind), ['task', 'task', 'progress', 'progress', 'diary']);
  assert.equal(result.length, 5);
  assert.deepEqual(ids(result).slice(2, 4), ['p1', 'p2']);
  assert.equal(todayActions(input({ tasks: Array.from({ length: 8 }, (_, i) => task(`t${i}`)) })).length, 5);
});

test('the latest operational diary entry with a next step adds a row even with five task rows', () => {
  const tasks = Array.from({ length: 5 }, (_, index) => task(`task-${index}`));
  const diary = [
    { date: '2026-04-14', shift: 'night', createdAt: '2026-04-16T01:00:00Z', next: 'Older operational day' },
    { date: day, shift: 'night', createdAt: '2026-04-16T03:00:00Z', next: '  Synthetic handover  ' },
    { date: day, shift: 'day', createdAt: '2026-04-15T16:00:00Z', next: 'Earlier shift' },
  ];
  const result = todayActions(input({ tasks, diary }));
  assert.deepEqual(result.slice(0, 5).map(row => row.kind), Array(5).fill('task'));
  assert.deepEqual(result.at(-1), {
    kind: 'diary-next', id: day, title: 'Synthetic handover', meta: { label: 'next', date: day, shift: 'night' },
    target: { view: 'diary', date: day },
  });
  for (const next of [null, '', ' \t ']) {
    const entries = diary.map(entry => entry === diary[1] ? { ...entry, next } : entry);
    assert.equal(todayActions(input({ tasks, diary: entries })).at(-1).title, 'Earlier shift');
  }
  assert.equal(todayActions(input({ tasks, diary: diary.map(entry => ({ ...entry, next: '' })) })).some(row => row.kind === 'diary-next'), false);
  assert.equal(todayActions(input({ diary, modules: { diary: false } })).some(row => row.kind === 'diary-next'), false);
});

test('the next step uses the latest operational date and compares same-day creation times across offsets', () => {
  const diary = [
    { date: '2026-04-14', shift: 'night', createdAt: '2026-04-16T05:00:00Z', next: 'Prior operational day' },
    { date: day, shift: 'day', createdAt: '2026-04-16T03:00:00Z', next: 'Latest contribution' },
    { date: day, shift: 'night', createdAt: '2026-04-16T04:30:00+02:00', next: 'Earlier contribution' },
  ];
  const next = todayActions(input({ diary })).find(row => row.kind === 'diary-next');
  assert.equal(next?.title, 'Latest contribution');
  assert.equal(next.meta.shift, 'day');
  assert.deepEqual(next.target, { view: 'diary', date: day });
});

test('unlinked executor is never personal even with a matching display name, and is last', () => {
  const tasks = [task('unlinked', { executor_id: null, assignee: 'Synthetic user', due: '2026-04-01' }),
    task('no-id', { executor_id: undefined, due: '2026-04-02' }), task('today-unlinked', { executor_id: null }),
    task('no-due', { executor_id: null, due: null }), task('mine')];
  const result = todayActions(input({ tasks, progress: [progress('p')], deviations: [{ id: 'd', title: 'Synthetic deviation', status: 'open' }] }));
  assert.deepEqual(ids(result), ['mine', 'p', 'd', 'unlinked', 'no-id']);
  for (const row of result.slice(-2)) assert.equal(row.meta.label, 'todayUnassigned');
  assert.deepEqual(ids(todayActions(input({ tasks, userId: null }))), ['unlinked', 'no-id']);
});

test('shared actions use open steps, missing diary and non-terminal known deviation statuses', () => {
  const items = [progress('open'), { id: 'unknown-step', steps: [{ percent: null }] }, { id: 'done', steps: [{ percent: 100 }] },
    { id: 'empty', steps: [] }, { id: 'imported', progressPct: 20 }];
  const before = structuredClone(items);
  const result = todayActions(input({ progress: items, deviations: [{ id: 'closed', status: 'closed' }, { id: 'rejected', status: 'rejected' },
    { id: 'unknown', status: null }, { id: 'active', status: 'work_completed' }] }));
  assert.deepEqual(ids(result), ['open', 'unknown-step', 'active']);
  assert.equal(result.at(-1).meta.label, 'todayReadOnly');
  assert.deepEqual(items, before);
  const aggregate = todayActions(input({ progress: [{ id: 'computed', progressTypeId: 'type', progressPct: 50 },
    { id: 'finished', progressTypeId: 'type', progressPct: 100 }, { id: 'unknown', progressTypeId: 'type', progressPct: null }] }));
  assert.deepEqual(ids(aggregate), ['computed']);
  assert.equal(todayActions(input({ diary: [] }))[0].target.date, day);
});

test('module denials remove action rows while Today remains a composite destination', () => {
  const data = input({ tasks: [task('mine')], progress: [progress('p')], diary: [], deviations: [{ id: 'd', status: 'open' }] });
  assert.deepEqual(todayActions({ ...data, modules: { tasks: false } }).map(row => row.kind), ['progress', 'diary', 'deviation']);
  const modules = { tasks: false, progress: false, diary: false, deviations: false, today: false };
  assert.deepEqual(todayActions({ ...data, modules }), []);
  assert.deepEqual(visibleModules(['today', 'tasks', 'overview'], modules), ['today', 'overview']);
});

test('recent actions contain three closures ordered by actual timestamps including offsets', () => {
  const tasks = [task('a', { status: 'closed', closedAt: '2026-04-15T10:00:00Z' }),
    task('b', { status: 'closed', closedAt: '2026-04-15T11:30:00+02:00' }),
    task('c', { status: 'closed', verified_at: '2026-04-16T08:00:00Z' }),
    task('d', { status: 'closed', closedAt: '2026-04-14T12:00:00Z' }), task('open', { closedAt: '2026-04-17T00:00:00Z' })];
  const before = structuredClone(tasks), result = recentActions({ tasks });
  assert.deepEqual(ids(result), ['c', 'a', 'b']);
  assert.equal(result[0].date, tasks[2].verified_at); assert.equal(result[0].title, tasks[2].title);
  assert.deepEqual(tasks, before);
});

test('undated closures sort by due descending without presenting due as closure date', () => {
  const result = recentActions({ tasks: [task('early', { status: 'closed', due: '2026-04-01' }), task('late', { status: 'closed', due: day }),
    task('undated', { status: 'closed', due: null, closedAt: 'invalid' }), task('dated', { status: 'closed', closedAt: '2026-01-01T00:00:00Z' })] });
  assert.deepEqual(ids(result), ['dated', 'late', 'early']);
  assert.equal(result[1].date, null); assert.deepEqual(recentActions({}), []);
});

test('initial view lands on Today at every width when no hash was provided', () => {
  for (const width of [320, 390, 799, 799.5, 800, 801, 1179, 1180, 1280, 1440]) assert.equal(initialView({ width }), 'today');
  for (const hash of ['#overview', '#tasks', '#today', '#diary', '#report']) {
    for (const width of [390, 1440]) assert.equal(initialView({ width, hash }), hash.slice(1));
  }
  assert.equal(initialView({ width: 390, hash: '#unknown' }), 'overview');
});

const source = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
const section = (start, end) => {
  const first = source.indexOf(start), last = source.indexOf(end, first);
  assert.ok(first >= 0 && last > first, `source section ${start}`);
  return source.slice(first, last);
};
const plain = value => JSON.parse(JSON.stringify(value));
function todayUi({ tasks = [], diary = [], snapshots = {}, modules = {}, memberRole = 'verifier', language = 'it', offline = false, load = async () => [] } = {}) {
  const nodes = { '#main': { innerHTML: '' }, '#attachment-form [name=file]': { click: () => clicks.push('file') } };
  const dialogs = [], routes = [], clicks = [], writes = [], requests = [];
  const read = name => options => { requests.push([name, options.siteId]); return load(name, options.siteId); };
  const context = {
    state: { sites: [{ id: 'site-a' }], tasks, diary, attachments: [], todayResources: snapshots },
    session: { user: { id: userId } }, siteId: 'site-a', actor: 'Synthetic user', offlineScope: 'synthetic-scope', storageReady: true,
    pendingOps: [], offline, storageError: false, view: 'today', taskView: 'board', filters: defaultViewState().filters,
    coreFilters: { progress: { wbsId: 'old' }, deviations: { status: 'closed', priority: 'high' } },
    freshApi: { listProgress: read('progress'), listDeviations: read('deviations') }, moduleResources: {},
    coreCache: new Map(), role: () => memberRole, canWriteTask: () => ['owner', 'editor', 'verifier'].includes(memberRole),
    permissions: () => corePermissions(memberRole), currentModules: () => modules,
    moduleVisible: module => visibleModules([module], modules).length > 0,
    QUALITY_WIR_LIST_LIMIT: 500, QUALITY_ITP_LIST_LIMIT: 500, QUALITY_NCR_LIST_LIMIT: 500,
    todayActions, todayBlockedTaskMeta, todayRoleQueues, recentActions, filterSortRecords, allowedTransitions, hasOpenProgressSteps, counts, deviationManagementCount, taskLocationNeedsReview, shortReference,
    today: () => day, diaryDayAge: () => 0, operationalDay: () => ({ date: day, shift: 'day' }), validDate, notebookTime: () => '',
    language, t: key => messages[context.language][key], timeLabel: value => value,
    siteTasks: () => context.state.tasks.filter(row => row.siteId === context.siteId),
    heading: title => `<h1>${messages.it[title]}</h1>`, $: selector => nodes[selector],
    showModal: (title, html) => dialogs.push({ title, html }), formActions: () => '',
    field: () => '', wireDropzone() {},
    accountLock: run => Promise.resolve().then(run), persistState: async () => writes.push(structuredClone(context.state)),
    resetSavedViews: () => { context.filters = defaultViewState().filters; },
    go: next => { context.view = next; routes.push(next); },
  };
  runInNewContext([
    section('const esc =', 'let session ='), section('const button =', 'function toast('),
    section('const dateLabel =', 'const coreDate ='), section('const paths =', 'const button ='),
    section('async function loadPages(', 'async function loadData('),
    section('function coreResource(', 'const coreData ='),
    section('function todayResource(', 'function renderOverview()'),
    section('function filteredTasks()', 'const currentViewState ='),
    section('const canEditTask =', 'const canCreateSite ='),
    section('const lightTransitions =', 'function lightTaskButton('),
    section('function showEntryForm(', '// Photos:'),
    section('function showAttachmentForm(', 'async function openAttachment('),
  ].join('\n'), context);
  context.render = () => context.renderToday();
  return { context, nodes, dialogs, routes, clicks, writes, requests,
    async settle() { await Promise.all([...context.coreCache.values()].flatMap(cache => [...cache.values()].map(entry => entry.promise))); } };
}
function todayClick(context, dataset) {
  let click;
  context.document = { addEventListener: (_event, handler) => { click = handler; } };
  for (const [, name] of source.matchAll(/(?:async )?function (\w+)\(/g)) if (!(name in context)) context[name] = () => {};
  runInNewContext(section("document.addEventListener('click',", "document.addEventListener('submit',"), context);
  click({ target: { closest: () => ({ dataset }) } });
}

test('Today renderer scopes to active site, escapes titles and shows resource loading', () => {
  const { context, nodes, writes } = todayUi({ tasks: [
    task('mine', { title: '<img src=x onerror=bad()>' }),
    task('verify', { status: 'to_verify', verifier_id: userId, submitted_by_id: 'other' }),
    task('future', { due: '2026-04-16' }), task('recent', { status: 'closed' }), task('other-site', { siteId: 'site-b' }),
  ] });
  context.renderToday();
  const html = nodes['#main'].innerHTML;
  assert.match(html, /&lt;img src=x onerror=bad\(\)&gt;/); assert.doesNotMatch(html, /<img|other-site/);
  assert.equal((html.match(/data-command="today-quick"/g) || []).length, 4);
  assert.match(html, /class="notebook-primary" data-command="transition" data-id="verify" data-to="closed"/);
  assert.equal((html.match(/class="notebook-primary"/g) || []).length, 1);
  assert.match(html, /id="today-upcoming"[\s\S]*data-id="future"[\s\S]*In arrivo/);
  assert.ok(html.indexOf('id="today-verify-heading"') < html.indexOf('id="today-work-heading"'));
  assert.ok(html.indexOf('today-work-heading') < html.indexOf('today-quick'));
  assert.ok(html.indexOf('today-quick') < html.indexOf('today-recent'));
  assert.equal(writes.length, 0);
});

const contextLabels = {
  it: { blocked: 'Bloccata', reason: 'Motivo', one: '1 giorno di ritardo', three: '3 giorni di ritardo', zero: '0 giorni di ritardo',
    date: '14 apr 2026', history: 'Cronologia', next: 'Prossimo passo', shift: 'Turno notturno',
    open: 'Apri attività', handover: 'Diario · contributo del turno' },
  en: { blocked: 'Blocked', reason: 'Reason', one: '1 day overdue', three: '3 days overdue', zero: '0 days overdue',
    date: '14 Apr 2026', history: 'History', next: 'Next step', shift: 'Night shift',
    open: 'Open task', handover: 'Diary · shift contribution' },
};
const rowMarkup = (html, id, tag = 'li') => [...html.matchAll(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'g'))]
  .find(([, row]) => row.includes(`data-id="${id}"`))?.[1];

for (const [language, labels] of Object.entries(contextLabels)) {
  test(`Today lists every blocker once before verification, work and upcoming (${language})`, () => {
    const { context, nodes, routes } = todayUi({ language, tasks: [
      task('known', { status: 'blocked', due: '2026-04-12', last_block_note: 'Missing <guard>', area: 'Area A', wbsCode: 'WBS-1', company: 'Synthetic company' }),
      task('unknown', { status: 'blocked', due: '2026-04-14', last_block_note: '  ', executor_id: 'other' }),
      task('due-today', { status: 'blocked', events: [{ to_status: 'blocked', reason: 'Synthetic event reason' }] }),
      task('future-blocked', { status: 'blocked', due: '2026-04-16', last_block_note: 'Future block' }),
    ] });
    context.renderToday();
    const html = nodes['#main'].innerHTML;
    const card = html.match(/<section class="today-block"[\s\S]*?<\/section>/)?.[0] ?? '';
    assert.match(card, new RegExp(`▲</span> ${labels.blocked}</span>`));
    assert.match(card, /<h2 class="today-block-title">Synthetic known<\/h2>/);
    assert.match(card, /datetime="2026-04-12"/);
    assert.ok(card.includes(labels.three));
    assert.ok(card.includes(`${labels.reason}: Missing &lt;guard&gt;`), card);
    assert.ok(card.includes('Area A') && card.includes('WBS-1') && card.includes('Synthetic company'));
    assert.match(card, new RegExp(`data-command="today-open" data-kind="task" data-id="known"[^>]*>${labels.open}`));
    const unknown = rowMarkup(html, 'unknown'), dueToday = rowMarkup(html, 'due-today');
    assert.ok(unknown && dueToday, 'all secondary blockers are explicit rows');
    // The blocker area lists each block exactly once. Since F-07a a personal
    // block also returns in the assigned-to-me queue, so the count is scoped
    // to the area before the verification section.
    const blockerArea = html.slice(0, html.indexOf('id="today-verify-heading"'));
    for (const id of ['known', 'unknown', 'due-today', 'future-blocked']) {
      assert.equal((blockerArea.match(new RegExp(`data-id="${id}"`, 'g')) || []).length, 1, `${id} appears exactly once`);
    }
    // The personal queue claims the assigned blocks (executor of record) and
    // never the one assigned to somebody else.
    const mineArea = html.match(/aria-labelledby="today-mine-heading"[\s\S]*?<\/section>/)?.[0] ?? '';
    for (const id of ['known', 'due-today', 'future-blocked']) assert.ok(mineArea.includes(`data-id="${id}"`), `${id} in the personal queue`);
    assert.doesNotMatch(mineArea, /data-id="unknown"/);
    assert.ok(html.indexOf('class="today-block"') < html.indexOf(unknown));
    assert.ok(html.indexOf(unknown) < html.indexOf(dueToday));
    assert.ok(html.indexOf(dueToday) < html.indexOf(rowMarkup(html, 'future-blocked')));
    assert.ok(html.indexOf(rowMarkup(html, 'future-blocked')) < html.indexOf('id="today-verify-heading"'));
    assert.ok(html.indexOf('id="today-verify-heading"') < html.indexOf('id="today-work-heading"'));
    assert.ok(dueToday.includes(labels.zero) || dueToday.includes(`${labels.reason}: Synthetic event reason`));
    assert.doesNotMatch(dueToday, /class="[^"]*\boverdue\b/);
    todayClick(context, { command: 'today-open', kind: 'task', id: 'known' });
    assert.deepEqual(routes, ['tasks']);
    assert.deepEqual(plain(context.originContext), { source: 'today', taskId: 'known', returnTo: 'today' });
  });

  test(`Today shows the latest nonblank next step in the handover panel with its origin (${language})`, () => {
    const diaryDate = '2026-04-14';
    const { context, nodes, routes } = todayUi({ language, diary: [
      { siteId: 'site-b', date: day, shift: 'night', next: 'Other site handover' },
      { siteId: 'site-a', date: day, shift: 'day', next: ' \t ' },
      { siteId: 'site-a', date: diaryDate, shift: 'day', createdAt: '2026-04-14T16:00:00Z', next: 'Earlier shift' },
      { siteId: 'site-a', date: diaryDate, shift: 'night', createdAt: '2026-04-15T01:00:00Z', next: 'Check <guard>' },
    ] });
    context.renderToday();
    const html = nodes['#main'].innerHTML;
    const handover = html.match(/<section class="handover-card"[\s\S]*?<\/section>/)?.[0] ?? '';
    assert.match(handover, /aria-labelledby="today-handover-title"/);
    assert.ok(handover.includes(messages[language].todayHandover));
    assert.match(handover, /<button[^>]*data-kind="diary-next"[^>]*>\s*Check &lt;guard&gt;<\/button>/);
    assert.ok(handover.includes(`<span class="handover-source">${labels.handover} · ${labels.date} · ${labels.shift}</span>`));
    assert.doesNotMatch(html, /Other site handover|Earlier shift/);
    // The next step is not attributed to the blocker card.
    assert.doesNotMatch(html.match(/<section class="today-block"[\s\S]*?<\/section>/)?.[0] ?? '', /Check &lt;guard&gt;/);
    todayClick(context, { command: 'today-open', kind: 'diary-next', id: diaryDate });
    assert.equal(context.reportDate, diaryDate);
    assert.deepEqual(routes, ['diary']);
    context.state.diary = context.state.diary.map(entry => ({ ...entry, next: null }));
    context.renderToday();
    assert.doesNotMatch(nodes['#main'].innerHTML, /data-kind="diary-next"|today-handover-title/);
  });
}

test('denied task module hides tasks, recent closures and task photo destinations, even on direct commands', () => {
  const { context, nodes, routes } = todayUi({ tasks: [task('mine'), task('closed', { status: 'closed' })], modules: { tasks: false } });
  context.renderToday(); const html = nodes['#main'].innerHTML;
  assert.doesNotMatch(html, /data-action="verify"|Synthetic mine|Synthetic closed/);
  assert.deepEqual(plain(context.todayPhotoTargets()), []);
  context.runTodayQuick('verify'); context.openTodayAction({ dataset: { kind: 'task', id: 'mine' } });
  assert.deepEqual(routes, []);
});

test('row targets reset task and progress filters and open the deviation record directly', () => {
  const { context, routes } = todayUi({ tasks: [task('mine')], snapshots: { 'site-a': { progress: [progress('p')], deviations: [{ id: 'd', title: 'Synthetic deviation', status: 'open' }] } } });
  const details = [];
  context.showCoreDetail = (...args) => details.push(args);
  const open = (kind, id) => context.openTodayAction({ dataset: { kind, id } });
  context.filters = { ...context.filters, search: 'old', priority: 'urgent', closable: true };
  open('task', 'mine'); assert.deepEqual(ids(context.filteredTasks()), ['mine']); assert.equal(context.taskView, 'list');
  open('progress', 'p'); assert.deepEqual(plain(context.coreFilters.progress), { wbsId: '', id: 'p' });
  open('diary', day); assert.equal(context.reportDate, day);
  open('deviation', 'd'); assert.deepEqual(details, [['deviations', 'd']]);
  assert.equal(context.coreFilters.deviations.status, 'closed');
  assert.deepEqual(routes, ['tasks', 'progress', 'diary']);
});

test('close shortcut filters actual ordinary, permitted, independent reviews and respects pending operations', () => {
  const valid = task('valid', { status: 'to_verify', verifier_id: userId, submitted_by_id: 'other' });
  const { context } = todayUi({ tasks: [valid, { ...valid, id: 'other-reviewer', verifier_id: 'other' },
    { ...valid, id: 'legacy', verifier_id: null }, { ...valid, id: 'self', submitted_by_id: userId },
    { ...valid, id: 'missing-submitter', submitted_by_id: null }, { ...valid, id: 'corrective', kind: 'corrective' },
    { ...valid, id: 'todo', status: 'todo' }, { ...valid, id: 'pending' }] });
  context.pendingOps = [{ entity_id: 'pending', op_type: 'transition_task' }];
  context.runTodayQuick('verify');
  assert.equal(context.view, 'tasks'); assert.equal(context.taskView, 'light');
  assert.deepEqual(ids(context.filteredTasks()), ['valid']);
  const owner = todayUi({ tasks: [{ ...valid, verifier_id: null }], memberRole: 'owner' });
  owner.context.runTodayQuick('verify'); assert.deepEqual(ids(owner.context.filteredTasks()), ['valid']);
});

test('diary shortcut opens the current-day form in one tap; progress resets stale filters', () => {
  const { context, dialogs, routes } = todayUi({ memberRole: 'editor' });
  context.reportDate = '2026-01-01'; context.runTodayQuick('diary');
  assert.equal(context.reportDate, day); assert.match(dialogs[0].html, /id="entry-form"/); assert.match(dialogs[0].html, /2026-04-15/);
  context.runTodayQuick('progress'); assert.deepEqual(plain(context.coreFilters.progress), { wbsId: '' });
  assert.deepEqual(routes, ['progress']);
});

test('photo shortcut offers at most five permitted current-site targets and opens camera picker on second tap', () => {
  const { context, dialogs, clicks } = todayUi({ memberRole: 'editor', tasks: [...Array.from({ length: 8 }, (_, i) => task(`t${i}`)), task('closed', { status: 'closed' }), task('other-site', { siteId: 'site-b' })],
    diary: [{ id: 'entry', siteId: 'site-a', date: day, shift: 'day' }, { id: 'old', siteId: 'site-a', date: '2026-01-01' }] });
  context.runTodayQuick('photo');
  assert.equal((dialogs[0].html.match(/data-command="today-photo-target"/g) || []).length, 5);
  assert.doesNotMatch(dialogs[0].html, /other-site|data-id="closed"|data-id="old"/);
  context.openTodayPhoto('diary', 'entry');
  assert.match(dialogs[1].html, /id="attachment-form" data-entity-type="diary" data-entity-id="entry"/);
  assert.match(dialogs[1].html, /accept="image\/\*" capture="environment"/); assert.deepEqual(clicks, ['file']);
  context.openTodayPhoto('task', 'closed'); assert.equal(dialogs.length, 2);
});

test('viewers can open progress but cannot invoke write shortcuts, and all denied modules produce no quick actions', () => {
  const { context, nodes, dialogs, routes } = todayUi({ memberRole: 'viewer', tasks: [task('mine')] });
  for (const action of ['verify', 'diary', 'photo']) context.runTodayQuick(action);
  assert.deepEqual(dialogs, []); assert.deepEqual(routes, []);
  context.runTodayQuick('progress'); assert.deepEqual(routes, ['progress']);
  context.renderToday(); assert.equal((nodes['#main'].innerHTML.match(/data-action="\w+" disabled/g) || []).length, 2);
  const denied = todayUi({ modules: { tasks: false, diary: false, progress: false, deviations: false } });
  denied.context.renderToday(); assert.doesNotMatch(denied.nodes['#main'].innerHTML, /data-command="today-quick"|data-command="today-see-upcoming"/);
});

test('existing offline mirror reloads Today with cached resources and a derived queue count including zero', async () => {
  const store = createOfflineStore({ indexedDB: mockIndexedDB(), locks: mockLocks() });
  const ui = todayUi({ tasks: [task('mine')], offline: true });
  ui.context.persistState = () => store.setMirror('state:synthetic-scope', plain(ui.context.state));
  ui.context.rememberTodayResource('progress', [progress('cached-progress')]);
  await ui.context.accountLock(async () => {});
  const saved = await store.getMirror('state:synthetic-scope'); assert.ok(saved);
  const reloaded = todayUi({ tasks: saved.tasks, snapshots: saved.todayResources, offline: true });
  const ops = [{ entity_id: 'queued', op_type: 'create_diary', payload: { siteId: 'site-a', date: day }, status: 'pending' }];
  reloaded.context.state = overlayPending(reloaded.context.state, ops); reloaded.context.pendingOps = ops;
  reloaded.context.renderToday(); let html = reloaded.nodes['#main'].innerHTML;
  assert.match(html, /cached-progress/); assert.doesNotMatch(html, /data-kind="diary"/);
  assert.ok(html.includes(messages.it.todayCached)); assert.match(html, /<strong class="num">1<\/strong> scritture in coda/);
  reloaded.context.pendingOps = []; reloaded.context.renderToday(); html = reloaded.nodes['#main'].innerHTML;
  assert.match(html, /<strong class="num">0<\/strong> scritture in coda/);
  reloaded.context.siteId = 'site-b'; reloaded.context.renderToday(); assert.doesNotMatch(reloaded.nodes['#main'].innerHTML, /cached-progress/);
});

test('actual bootstrap and hash listener land on Today when the hash is empty and allow returning to Overview', () => {
  const listeners = {}, location = { hash: '' };
  let renders = 0, scrolled = 0;
  const context = { initialView, location, window: { innerWidth: 390, scrollTo() {}, addEventListener: (event, fn) => { listeners[event] = fn; } },
    closeModal() {}, render: () => renders++, $: selector => selector === '#login-panel'
      ? { scrollIntoView() { scrolled++; }, querySelector: () => null } : { focus() {} } };
  const bootstrap = source.split('\n').find(line => line.startsWith('let view ='));
  const listener = source.split('\n').find(line => line.startsWith("window.addEventListener('hashchange'"));
  runInNewContext(`${section('const LOGIN_PANEL_HASH', 'let session = null;')}\n${bootstrap}\n`
    + `${section('function scrollToLoginPanel', 'let loginRetryUntil')}\nlet reportPrintIntent = null;\n${listener}\n`
    + 'globalThis.getView = () => view; globalThis.getRouteHash = () => routeHash;', context);
  assert.equal(context.getView(), 'today'); assert.equal(location.hash, '');
  location.hash = '#overview'; listeners.hashchange(); assert.equal(context.getView(), 'overview');
  location.hash = '#today'; listeners.hashchange(); assert.equal(context.getView(), 'today');
  // An empty hash is not an unknown route: it goes back to Today at this width.
  location.hash = ''; listeners.hashchange(); assert.equal(context.getView(), 'today'); assert.equal(renders, 3);
  // The cover's access panel is not a destination: a deep link keeps the current
  // view and a hashchange only scrolls, never reroutes.
  assert.equal(context.getRouteHash()('#login-panel'), '');
  location.hash = '#login-panel'; listeners.hashchange();
  assert.equal(context.getView(), 'today'); assert.equal(renders, 3); assert.equal(scrolled, 1);
});

test('every Today label and metadata key is translated in Italian and English', () => {
  const keys = new Set([...Object.keys(messages.it), ...Object.keys(messages.en)].filter(key => key.startsWith('today')));
  for (const key of keys) for (const language of ['it', 'en']) assert.equal(typeof messages[language][key], 'string', `${language}: ${key}`);
  assert.equal(messages.it.todayVerifyTasks, 'Verifica attività'); assert.equal(messages.it.todayTakePhoto, 'Scatta foto');
});


test('the shell renders the six-slot bottom bar on mobile and the hub bar with sub-strip at width, respecting denials', () => {
  for (const width of [390, 800, 1280]) {
    const { context, nodes } = todayUi({ modules: { tasks: false } });
    const node = () => ({ innerHTML: '', dataset: {}, setAttribute() {}, insertAdjacentHTML() {}, querySelectorAll: () => [], append(child) { child.parentElement = this; } });
    context.$ = selector => nodes[selector] ??= node();
    context.window = { matchMedia: query => ({ matches: query.includes('1180') ? width >= 1180 : width < 640 }) };
    context.document = { documentElement: {}, querySelector: () => ({ classList: { toggle() {} } }) }; context.sessionStorage = { getItem: () => null };
    Object.assign(context, {
      language: 'it', loading: false, offline: false, pendingOps: [], renderOffline() {}, renderAssistantChrome() {}, renderPrivacyBanner() {},
      currentSite: () => undefined, icon: key => `<svg data-icon="${key}"></svg>`,
      navLabel, navHubs, hubForView, renderHubBar, renderSubStrip, renderMobileNav,
      contactHref: () => '/privacy?lang=it', noticeStatusLoaded: true, esc: String,
    });
    runInNewContext(section('function renderChrome()', 'let aiScope = null'), context);
    context.renderChrome();
    const nav = nodes['#navigation'], subnav = nodes['#hub-subnav'];
    assert.equal(nav.hidden, false);
    assert.equal(nodes['#network-state'].dataset.state, 'online');
    if (width < 640) {
      // Bottom bar: the visible primaries (Tasks denied) and Altro last; no hub markup.
      assert.deepEqual([...nav.innerHTML.matchAll(/href="#([^"]+)"/g)].map(match => match[1]),
        ['today', 'diary', 'deviations', 'progress']);
      assert.match(nav.innerHTML, /^<a href="#today" aria-current="page"/);
      assert.match(nav.innerHTML, /class="nav-more" data-command="more-nav"/);
      assert.doesNotMatch(nav.innerHTML, /href="#tasks"/);
      assert.equal(subnav.innerHTML, '');
      assert.equal(subnav.hidden, true);
    } else {
      // Hub bar: one anchor per non-empty hub; the denied Tasks moves the
      // execution anchor to Diary and Today starts the bar via La Regia.
      assert.deepEqual([...nav.innerHTML.matchAll(/data-hub="([^"]+)"/g)].map(match => match[1]),
        ['regia', 'execution', 'assurance', 'logistics', 'governance']);
      assert.match(nav.innerHTML, /^<a href="#today" data-hub="regia"/);
      assert.match(nav.innerHTML, /href="#diary" data-hub="execution"/);
      assert.doesNotMatch(nav.innerHTML, /href="#tasks"/);
      // The sub-strip lists La Regia's views with the current page marked once.
      assert.equal(subnav.hidden, false);
      assert.deepEqual([...subnav.innerHTML.matchAll(/href="#([^"]+)"/g)].map(match => match[1]), ['today', 'exceptions', 'overview']);
      assert.equal((subnav.innerHTML.match(/aria-current="page"/g) || []).length, 1);
    }
  }
});

test('loaded resources refresh the existing mirror and live cache, and late writes cannot cross account scope', async () => {
  const { context, writes } = todayUi();
  const entry = { data: [progress('old')] };
  context.coreCache.set('site-a', new Map([['progress', entry]]));
  context.rememberTodayResource('progress', [progress('new')]);
  await context.accountLock(async () => {});
  assert.deepEqual(ids(context.todayResource('progress')), ['new']); assert.equal(writes.length, 1);
  context.rememberTodayResource('progress', [progress('next')]);
  context.offlineScope = 'other-account'; context.state = { tasks: [], diary: [] };
  await context.accountLock(async () => {}); assert.equal(writes.length, 1);
});


test('cold Today loads progress and deviations itself, reuses each site cache, and ignores late site responses', async () => {
  let resolveA;
  const ui = todayUi({ diary: [{ siteId: 'site-a', date: day }], load: async (name, site) => {
    if (name === 'progress' && site === 'site-a') return new Promise(resolve => { resolveA = resolve; });
    return name === 'progress' ? [progress(`progress-${site}`)] : [{ id: `deviation-${site}`, status: 'open' }];
  } });
  ui.context.renderToday();
  assert.deepEqual(ui.requests, [['progress', 'site-a'], ['deviations', 'site-a']]);
  assert.match(ui.nodes['#main'].innerHTML, /Avanzamento · Caricamento/);
  assert.match(ui.nodes['#main'].innerHTML, /class="skeleton-list" aria-hidden="true"/);
  ui.context.siteId = 'site-b'; ui.context.renderToday();
  resolveA([progress('progress-site-a')]); await ui.settle();
  assert.match(ui.nodes['#main'].innerHTML, /progress-site-b|deviation-site-b/);
  assert.doesNotMatch(ui.nodes['#main'].innerHTML, /progress-site-a|deviation-site-a/);
  ui.context.siteId = 'site-a'; ui.context.renderToday();
  assert.match(ui.nodes['#main'].innerHTML, /progress-site-a/);
  assert.equal(ui.requests.length, 4);
  assert.ok(ui.context.state.todayResources['site-a'].progress.length);
});

test('failed resources retain loaded rows with inline retry while successful empty resources have an explicit state', async () => {
  const ui = todayUi({ snapshots: { 'site-a': { progress: [progress('stale')] } }, load: async name => {
    if (name === 'progress') throw new Error('Synthetic hidden detail');
    return [];
  } });
  ui.context.renderToday(); await ui.settle();
  const html = ui.nodes['#main'].innerHTML;
  assert.match(html, /role="alert"/); assert.match(html, /data-command="today-retry" data-resource="progress"/);
  assert.ok(html.includes(messages.it.todayResourceEmpty));
  assert.doesNotMatch(html, /hidden detail/);
  assert.match(html, /data-id="stale"/);
  ui.context.freshApi.listProgress = async () => [progress('recovered')];
  todayClick(ui.context, { command: 'today-retry', resource: 'progress' });
  assert.match(ui.nodes['#main'].innerHTML, /data-id="stale"/);
  await ui.settle(); assert.match(ui.nodes['#main'].innerHTML, /data-id="recovered"/);
});

test('membership denial 404 hides cached Today resources and offers no retry', async () => {
  const denial = Object.assign(new Error('Site not found'), { status: 404, code: 'SITE_NOT_FOUND' });
  const ui = todayUi({ snapshots: { 'site-a': { progress: [progress('stale')], deviations: [{ id: 'stale-dev', status: 'open' }] } },
    load: async () => { throw denial; } });
  ui.context.renderToday(); await ui.settle();
  const html = ui.nodes['#main'].innerHTML;
  assert.doesNotMatch(html, /stale/);
  assert.doesNotMatch(html, /today-retry/);
  assert.doesNotMatch(html, /role="alert"/);
});

test('hidden Today resources are never requested and offline missing data do not appear empty', async () => {
  const denied = todayUi({ modules: { progress: false, deviations: false } });
  denied.context.renderToday(); await denied.settle(); assert.deepEqual(denied.requests, []);
  const disconnected = todayUi({ offline: true, modules: { tasks: false, diary: false } });
  disconnected.context.renderToday(); assert.deepEqual(disconnected.requests, []);
  assert.ok(disconnected.nodes['#main'].innerHTML.includes(messages.it.todayUnavailableOffline));
  assert.ok(disconnected.nodes['#main'].innerHTML.includes(messages.it.todayIncomplete));
  assert.ok(disconnected.nodes['#main'].innerHTML.includes(messages.it.todayPartialTitle));
  assert.doesNotMatch(disconnected.nodes['#main'].innerHTML, /class="calm-banner"/);
  assert.ok(!disconnected.nodes['#main'].innerHTML.includes(messages.it.todayEmpty));
});

test('Today keeps yesterday and current operational progress actionable and puts future work in Upcoming', () => {
  const work = [
    { ...progress('yesterday'), plannedStart: '2026-04-14' },
    { ...progress('current'), plannedStart: day },
    { ...progress('future-step'), plannedStart: '2026-04-16' },
  ];
  assert.deepEqual(ids(todayActions(input({ progress: work }))), ['current', 'yesterday']);
  const ui = todayUi({ offline: true, snapshots: { 'site-a': { progress: work } } });
  ui.context.renderToday();
  const html = ui.nodes['#main'].innerHTML;
  assert.match(html.split('id="today-upcoming"')[0], /Synthetic current/);
  assert.doesNotMatch(html.split('id="today-upcoming"')[0], /Synthetic future-step/);
  assert.match(html.split('id="today-upcoming"')[1], /Synthetic future-step/);
  todayClick(ui.context, { command: 'today-open', kind: 'progress', id: 'future-step' });
  assert.equal(ui.routes.at(-1), 'progress');
});

test('future diary next steps stay out of Now even when a future night shift has the newest entry', () => {
  const diary = [
    { date: '2026-04-16', shift: 'night', next: 'Future handover', createdAt: '2026-04-15T14:00:00Z' },
    { date: day, shift: 'night', next: 'Current handover', createdAt: '2026-04-16T03:00:00Z' },
    { date: day, shift: 'day', next: 'Day shift handover', createdAt: '2026-04-15T15:00:00Z' },
  ];
  const ui = todayUi({ diary: diary.map(entry => ({ ...entry, siteId: 'site-a' })) });
  ui.context.renderToday();
  assert.match(ui.nodes['#main'].innerHTML, /Current handover/);
  assert.doesNotMatch(ui.nodes['#main'].innerHTML, /Future handover/);
  assert.equal(todayActions(input({ diary: diary.slice(0, 1) })).some(row => row.kind === 'diary-next'), false);
});

test('diary attachment controls require the diary module and owner or editor', () => {
  for (const memberRole of ['owner', 'editor', 'verifier', 'viewer']) {
    const ui = todayUi({ memberRole, diary: [{ id: 'entry', siteId: 'site-a', date: day, shift: 'day' }] });
    const allowed = ['owner', 'editor'].includes(memberRole);
    assert.equal(ui.context.todayPhotoTargets().some(item => item.type === 'diary'), allowed);
    ui.context.runTodayQuick('diary');
    assert.equal(ui.dialogs.some(dialog => dialog.html.includes('id="entry-photos"')), allowed);
  }
  const denied = todayUi({ memberRole: 'editor', modules: { diary: false }, diary: [{ id: 'entry', siteId: 'site-a', date: day, shift: 'day' }] });
  assert.equal(denied.context.todayPhotoTargets().length, 0);
});

test('Today shows the blocker card above a real KPI strip without inventing values', () => {
  const ui = todayUi({ offline: true, tasks: [
    task('blocked', { status: 'blocked', last_block_note: 'Synthetic block' }),
    task('review', { status: 'to_verify', verifier_id: userId, submitted_by_id: 'other' }),
    task('overdue', { due: '2026-04-01' }),
  ], snapshots: { 'site-a': { deviations: [{ id: 'open', status: 'open' }, { id: 'closed', status: 'closed' }] } } });
  ui.context.renderToday();
  const html = ui.nodes['#main'].innerHTML;
  const card = html.match(/<section class="today-block"[\s\S]*?<\/section>/)?.[0] ?? '';
  const kpis = html.match(/<ul class="kpi-ribbon"[\s\S]*?<\/ul>/)?.[0] ?? '';
  assert.match(card, /Synthetic blocked/);
  for (const label of [messages.it.todayRibbonBlocked, messages.it.todayRibbonVerify, messages.it.todayRibbonOverdue, messages.it.todayRibbonDeviations]) {
    assert.ok(kpis.includes(label), label);
  }
  assert.equal((kpis.match(/<strong class="num">1<\/strong>/g) || []).length, 4);
  assert.ok(html.indexOf('class="today-block"') < html.indexOf('class="kpi-ribbon"'));
  assert.ok(html.indexOf('id="today-verify-heading"') < html.indexOf('id="today-work-heading"'));
  assert.ok(html.indexOf('id="today-work-heading"') < html.indexOf('class="kpi-ribbon"'));
  // Values come only from loaded resources: without cached deviations the fourth KPI is absent.
  const noDeviations = todayUi({ offline: true, tasks: [task('blocked', { status: 'blocked' })] });
  noDeviations.context.renderToday();
  const partial = noDeviations.nodes['#main'].innerHTML.match(/<ul class="kpi-ribbon"[\s\S]*?<\/ul>/)?.[0] ?? '';
  assert.ok(partial.includes(messages.it.todayKpiBlocked));
  assert.equal(partial.includes(messages.it.todayKpiDeviations), false);
});

test('the verification permission note appears once at the queue head only when it is common to every review row', () => {
  const denied = id => task(id, { status: 'to_verify', verifier_id: 'synthetic-other', submitted_by_id: 'synthetic-submitter' });
  const queue = todayUi({ tasks: [denied('first'), denied('second')] });
  queue.context.renderToday();
  const html = queue.nodes['#main'].innerHTML;
  assert.equal((html.match(/class="note today-verify-note"/g) || []).length, 1);
  assert.equal(html.split(messages.it.verifyNoPermission).length - 1, 1);
  assert.ok(html.indexOf('today-verify-note') > html.indexOf('id="today-verify-heading"'));
  assert.equal((html.match(/today-review-note/g) || []).length, 0);

  const mixed = todayUi({ tasks: [task('mine', { status: 'to_verify', verifier_id: userId, submitted_by_id: 'other' }), denied('denied')] });
  mixed.context.renderToday();
  const mixedHtml = mixed.nodes['#main'].innerHTML;
  assert.equal(mixedHtml.includes('today-verify-note'), false);
  assert.equal(mixedHtml.includes(messages.it.verifyNoPermission), false);
});

test('Renaissance briefing strings are complete and distinct in Italian and English', () => {
  const keys = ['todayBlockSection', 'todayBlockOpen', 'todayKpiBlocked', 'todayKpiVerify', 'todayKpiOverdue',
    'todayKpiDeviations', 'todayHandover', 'todayHandoverFrom', 'originFromToday', 'originTaskOne',
    'originTaskMany', 'originBackToday', 'originShowAll', 'originGeneralList', 'originForwardGeneral',
    'todayRibbonBlocked', 'todayRibbonVerify',
    'todayRibbonOverdue', 'todayRibbonDeviations', 'todayVerifyQueue', 'todayVerifyEmpty', 'todayWorkEmpty'];
  for (const key of keys) for (const language of ['it', 'en']) {
    assert.equal(typeof messages[language][key], 'string', `${language}: ${key}`);
    assert.ok(messages[language][key].length > 0, `${language}: ${key}`);
  }
  assert.equal(messages.it.originFromToday, 'Da Oggi');
  assert.equal(messages.en.originFromToday, 'From Today');
  assert.equal(messages.it.originBackToday, 'Torna a Oggi');
  assert.equal(messages.en.originBackToday, 'Back to Today');
  assert.equal(messages.it.originShowAll, 'Mostra tutte le attività');
  assert.equal(messages.en.originShowAll, 'Show all tasks');
  assert.equal(messages.it.originGeneralList, 'Elenco generale delle attività');
  assert.equal(messages.en.originGeneralList, 'General task list');
  assert.match(messages.it.originForwardGeneral, /Dopo Avanti.*elenco generale/);
  assert.match(messages.en.originForwardGeneral, /After Forward.*general task list/);
  assert.equal(messages.it.todayBlockOpen, 'Apri attività');
  assert.equal(messages.en.todayBlockOpen, 'Open task');
  assert.equal(messages.it.todayHandover, 'Passaggio di turno');
  assert.equal(messages.en.todayHandover, 'Shift handover');
  assert.equal(messages.it.todayKpiDeviations, 'Deviazioni in gestione');
  assert.equal(messages.en.todayKpiDeviations, 'Deviations in management');
  assert.notEqual(messages.it.todayHandoverFrom, messages.en.todayHandoverFrom);
});

test('every verification card keeps its detail control even without transition rights', () => {
  const cases = [
    ['verifier', { verifier_id: userId, submitted_by_id: 'other' }, true],
    // The executor who submitted the task cannot verify their own work.
    ['editor', { executor_id: userId, submitted_by_id: userId, verifier_id: 'other' }, false],
    ['editor', { verifier_id: 'other', submitted_by_id: 'other' }, false],
    ['viewer', { verifier_id: 'other', submitted_by_id: 'other' }, false],
  ];
  for (const [memberRole, fields, canVerify] of cases) {
    const label = `${memberRole}${fields.executor_id ? ' executor' : ''}`;
    const { context, nodes, routes } = todayUi({ memberRole, tasks: [
      task('review', { status: 'to_verify', due: day, ...fields }),
    ] });
    context.renderToday();
    const html = nodes['#main'].innerHTML;
    const card = html.match(/<article class="verify-card">[\s\S]*?<\/article>/)?.[0] ?? '';
    assert.match(card, /data-command="today-open" data-kind="task" data-id="review"/, label);
    assert.ok(card.includes(messages.it.todayVerifyOpen), label);
    if (canVerify) assert.match(card, /data-command="transition"/, label);
    else assert.doesNotMatch(card, /data-command="transition"/, label);
    todayClick(context, { command: 'today-open', kind: 'task', id: 'review' });
    assert.deepEqual(routes, ['tasks'], label);
  }
});

test('complete data with only upcoming work produces the calm banner and keeps quick actions on Today', () => {
  const { context, nodes } = todayUi({ offline: true, diary: [{ siteId: 'site-a', date: day }],
    tasks: [task('future', { due: '2026-04-16', executor_id: 'other' })], snapshots: { 'site-a': { progress: [], deviations: [] } } });
  context.renderToday();
  const html = nodes['#main'].innerHTML;
  assert.match(html, /class="calm-banner"/);
  assert.ok(html.includes(messages.it.todayCalmTitle));
  assert.ok(html.includes(messages.it.todayCalmUpcoming.replace('{count}', '1')));
  assert.doesNotMatch(html, /class="today-partial"|id="today-work-heading"|id="today-verify-heading"/);
  assert.match(html, /id="today-quick-title"/);
  assert.equal((html.match(/data-command="today-quick"/g) || []).length, 3);
  assert.match(html, /data-action="photo"[^>]*disabled/);
  assert.match(html, /id="today-upcoming"[\s\S]*data-id="future"/);
});

test('quick actions in the empty state respect writer permissions', () => {
  const { context, nodes } = todayUi({ memberRole: 'viewer', tasks: [task('future', { due: '2026-04-16' })] });
  context.renderToday();
  const html = nodes['#main'].innerHTML;
  assert.equal((html.match(/data-command="today-quick"/g) || []).length, 3);
  assert.match(html, /data-action="diary"[^>]*disabled/);
  assert.match(html, /data-action="photo"[^>]*disabled/);
  assert.match(html, /data-action="progress"(?![^>]*disabled)/);
});

test('the single calm-day gate fails closed on omitted, busy, partial, handover, failed-queue or role-queue inputs', () => {
  const { context } = todayUi();
  const clear = { blockedTasks: [], verifyRows: [], workRows: [], diaryNext: null, incomplete: false, offlineFailedOps: false,
    queues: { verify: [], mine: [], site: [], quality: [] } };
  assert.equal(context.shouldShowCalmToday(clear), true);
  const emptyQueues = [{}, { verify: [] }, { verify: [], mine: [] }, { verify: [], mine: [], site: [] }, null, undefined];
  for (const input of [
    { ...clear, blockedTasks: undefined }, { ...clear, verifyRows: undefined }, { ...clear, workRows: undefined },
    { ...clear, blockedTasks: [{}] }, { ...clear, verifyRows: [{}] }, { ...clear, workRows: [{}] },
    { ...clear, diaryNext: {} }, { ...clear, diaryNext: undefined }, { ...clear, incomplete: true },
    { ...clear, incomplete: undefined }, { ...clear, offlineFailedOps: true }, { ...clear, offlineFailedOps: undefined },
    ...emptyQueues.map(queues => ({ ...clear, queues })),
    ...Object.keys(clear.queues).map(queue => ({ ...clear, queues: { ...clear.queues, [queue]: [{}] } })),
    { ...clear, queues: { ...clear.queues, quality: 'no list' } },
  ]) assert.equal(context.shouldShowCalmToday(input), false, JSON.stringify(input));
});

test('partial resources never become a calm empty day and retain actionable retry states', async () => {
  const ui = todayUi({ diary: [{ siteId: 'site-a', date: day }], load: async name => {
    if (name === 'progress') throw new Error('Synthetic hidden detail');
    return [];
  } });
  ui.context.renderToday(); await ui.settle();
  const html = ui.nodes['#main'].innerHTML;
  assert.doesNotMatch(html, /class="calm-banner"/);
  assert.match(html, /class="today-partial" role="status"/);
  assert.ok(html.includes(messages.it.todayPartialTitle));
  assert.match(html, /class="today-resource-states"[\s\S]*role="alert"[\s\S]*data-command="today-retry" data-resource="progress"/);
  assert.match(html, /data-command="today-quick" data-action="diary"/);
  assert.doesNotMatch(html, /hidden detail/);
});

test('missing current diary is a real work row and opens the current operational day', () => {
  const { context, nodes, routes } = todayUi({ offline: true, diary: [], snapshots: { 'site-a': { progress: [], deviations: [] } } });
  context.renderToday();
  const html = nodes['#main'].innerHTML;
  assert.doesNotMatch(html, /class="calm-banner"/);
  assert.ok(html.includes(messages.it.todayDiaryToday));
  assert.match(html, /data-command="today-open" data-kind="diary" data-id="2026-04-15"/);
  todayClick(context, { command: 'today-open', kind: 'diary', id: day });
  assert.equal(context.reportDate, day);
  assert.deepEqual(routes, ['diary']);
});

test('offline queue covers the four supported types and exposes failures and provenance reviews without a false calm day', () => {
  const { context, nodes } = todayUi({ offline: true, diary: [{ siteId: 'site-a', date: day }], snapshots: { 'site-a': { progress: [], deviations: [] } } });
  context.pendingOps = [
    { id: 'task-failed', op_type: 'create_task', status: 'failed', payload: { placeId: 'synthetic-place' }, error: { code: 'PLACE_ARCHIVED' } },
    { id: 'task-transition', op_type: 'transition_task', status: 'pending', payload: {} },
    { id: 'diary-pending', op_type: 'create_diary', status: 'pending', payload: {} },
    { id: 'attachment-review', op_type: 'create_attachment', status: 'needs_provenance', payload: {} },
    { id: 'unsupported', op_type: 'unsupported_operation', status: 'pending', payload: {} },
  ];
  context.renderToday();
  const html = nodes['#main'].innerHTML;
  assert.deepEqual(plain(context.todayQueueModel()), {
    ops: context.pendingOps.slice(0, 4).map(op => ({ ...op })),
    counts: { create_task: 1, transition_task: 1, create_diary: 1, create_attachment: 1 },
    failed: 1, needsProvenance: 2,
  });
  assert.equal((html.match(/data-queue-type=/g) || []).length, 4);
  for (const type of ['create_task', 'transition_task', 'create_diary', 'create_attachment']) {
    assert.match(html, new RegExp(`data-queue-type="${type}"[\\s\\S]*?<strong class="num">1<\\/strong>`));
  }
  assert.ok(html.includes(messages.it.todayQueueFailed));
  assert.ok(html.includes(messages.it.todayQueueNeedsProvenance));
  assert.match(html, /class="today-queue-issue" role="alert"/);
  assert.doesNotMatch(html, /class="calm-banner"/);
});

test('all open deviations remain actionable in work without task budget truncation or duplicate rows', () => {
  const { context, nodes } = todayUi({ offline: true, diary: [{ siteId: 'site-a', date: day }],
    snapshots: { 'site-a': { progress: [], deviations: ['first', 'second', 'third'].map((id, index) => ({ id, title: `Deviation ${id}`, status: index === 2 ? 'work_completed' : 'open' })) } } });
  context.renderToday();
  const html = nodes['#main'].innerHTML;
  const details = [];
  context.showCoreDetail = (...args) => details.push(args);
  for (const id of ['first', 'second', 'third']) {
    assert.equal((html.match(new RegExp(`data-command="today-open" data-kind="deviation" data-id="${id}"`, 'g')) || []).length, 1);
    context.openTodayAction({ dataset: { kind: 'deviation', id } });
  }
  assert.deepEqual(details, [['deviations', 'first'], ['deviations', 'second'], ['deviations', 'third']]);
});

test('Today requests the quality lists when the quality module is visible and the site defaults', async () => {
  const seen = [];
  const ui = todayUi({ modules: { quality: true } });
  ui.context.moduleVisible = (module, targetSite) => (targetSite === undefined || targetSite === 'site-a')
    && visibleModules([module], ui.context.currentModules()).length > 0;
  ui.context.freshApi = { ...ui.context.freshApi,
    listQualityWirs: async () => { seen.push('wirs'); return []; },
    listQualityItpPoints: async () => { seen.push('itp'); return []; },
    listQualityNcrs: async () => { seen.push('ncr'); return []; } };
  ui.context.QUALITY_WIR_LIST_LIMIT = 500; ui.context.QUALITY_ITP_LIST_LIMIT = 500; ui.context.QUALITY_NCR_LIST_LIMIT = 500;
  ui.context.renderToday(); await ui.settle();
  assert.deepEqual(seen.sort(), ['itp', 'ncr', 'wirs']);
});

test('cached deviations stay out of the site overview when the deviations module is denied', () => {
  const deviations = [{ id: 'dev-1', title: 'Synthetic hidden deviation', status: 'open', creationDate: '2026-04-16' }];
  const denied = todayUi({ offline: true, memberRole: 'editor', modules: { deviations: false }, snapshots: { 'site-a': { deviations } } });
  denied.context.renderToday();
  assert.doesNotMatch(denied.nodes['#main'].innerHTML, /Synthetic hidden deviation/);
  const allowed = todayUi({ offline: true, memberRole: 'editor', snapshots: { 'site-a': { deviations } } });
  allowed.context.renderToday();
  assert.match(allowed.nodes['#main'].innerHTML, /Synthetic hidden deviation/);
});

test('quality signals show translated status labels in the Today meta', async () => {
  const ui = todayUi({ modules: { quality: true } });
  ui.context.moduleVisible = (module, targetSite) => (targetSite === undefined || targetSite === 'site-a')
    && visibleModules([module], ui.context.currentModules()).length > 0;
  ui.context.operationalDay = instant => ({ date: instant ? new Date(instant).toISOString().slice(0, 10) : day, shift: 'day' });
  ui.context.QUALITY_WIR_LIST_LIMIT = 500; ui.context.QUALITY_ITP_LIST_LIMIT = 500; ui.context.QUALITY_NCR_LIST_LIMIT = 500;
  ui.context.freshApi = { ...ui.context.freshApi,
    listQualityWirs: async () => [{ id: 'w1', displayNumber: 'WIR-0001', title: 'Synthetic WIR', status: 'requested', requestedAt: '2026-04-01' }],
    listQualityItpPoints: async () => [], listQualityNcrs: async () => [] };
  ui.context.renderToday(); await ui.settle(); ui.context.renderToday();
  const html = ui.nodes['#main'].innerHTML;
  assert.match(html, /Synthetic WIR/);
  assert.ok(html.includes(messages.it.wirStatusRequested));
  assert.doesNotMatch(html, /wirStatusRequested/);
});

test('a quality list capped at the list limit marks Today data incomplete', async () => {
  const ui = todayUi({ modules: { quality: true } });
  ui.context.moduleVisible = (module, targetSite) => (targetSite === undefined || targetSite === 'site-a')
    && visibleModules([module], ui.context.currentModules()).length > 0;
  ui.context.QUALITY_WIR_LIST_LIMIT = 500; ui.context.QUALITY_ITP_LIST_LIMIT = 500; ui.context.QUALITY_NCR_LIST_LIMIT = 500;
  ui.context.freshApi = { ...ui.context.freshApi,
    listQualityWirs: async () => [], listQualityItpPoints: async () => [],
    listQualityNcrs: async () => Array.from({ length: 500 }, (_, i) => ({ id: `n${i}`, status: 'closed' })) };
  ui.context.renderToday(); await ui.settle(); ui.context.renderToday();
  const html = ui.nodes['#main'].innerHTML;
  assert.ok(html.includes(messages.it.todayPartialTitle));
  assert.ok(html.includes(messages.it.todayResourceCapped));
  assert.doesNotMatch(html, /class="calm-banner"/);
});

test('Today retry reloads a failed quality list', async () => {
  let calls = 0;
  const ui = todayUi({ modules: { quality: true } });
  ui.context.moduleVisible = (module, targetSite) => (targetSite === undefined || targetSite === 'site-a')
    && visibleModules([module], ui.context.currentModules()).length > 0;
  ui.context.QUALITY_WIR_LIST_LIMIT = 500; ui.context.QUALITY_ITP_LIST_LIMIT = 500; ui.context.QUALITY_NCR_LIST_LIMIT = 500;
  ui.context.freshApi = { ...ui.context.freshApi,
    listQualityWirs: async () => { calls += 1; if (calls === 1) throw new Error('Synthetic quality failure'); return []; },
    listQualityItpPoints: async () => [], listQualityNcrs: async () => [] };
  ui.context.renderToday(); await ui.settle();
  assert.equal(calls, 1);
  todayClick(ui.context, { command: 'today-retry', resource: 'wirs' });
  await ui.settle();
  assert.equal(calls, 2);
});

test('quality signal age follows the site operational day supplied by the caller', () => {
  const row = { id: 'w1', status: 'requested', requestedAt: '2026-04-11T08:00:00-10:00' };
  const queues = todayRoleQueues({ quality: { wirs: [row] }, userRole: 'owner', modules: { quality: true },
    day: '2026-04-15', operationalDayOf: () => '2026-04-11' });
  assert.equal(queues.quality.length, 1);
  assert.equal(queues.quality[0].days, 4);
});

test('blocked Today cards show a short reference instead of the full identifier', () => {
  const id = '11111111-2222-4333-8444-555555555555';
  const ui = todayUi({ tasks: [task(id, { status: 'blocked', last_block_note: 'Synthetic block' })] });
  ui.context.renderToday();
  const html = ui.nodes['#main'].innerHTML;
  const card = html.match(/<section class="today-block"[\s\S]*?<\/section>/)?.[0] ?? '';
  assert.match(card, />11111111…5555</);
  assert.doesNotMatch(card, />11111111-2222-4333-8444-555555555555</);
  assert.match(card, new RegExp(`data-id="${id}"`));
});
