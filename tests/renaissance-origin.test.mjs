import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { messages } from '../app/i18n.mjs';
import { initialView } from '../app/domain.mjs';

const source = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
function slice(start, end) {
  const first = source.indexOf(start), last = source.indexOf(end, first);
  assert.ok(first >= 0 && last > first, `source section ${start}`);
  return source.slice(first, last);
}

const day = '2026-04-15';
const task = (id, extra = {}) => ({ id, title: `Synthetic ${id}`, siteId: 'site-a', kind: 'ordinary', status: 'todo', due: day, ...extra });
const blankFilters = () => ({ search: '', status: '', person: '', priority: '', kind: '' });
const plain = value => JSON.parse(JSON.stringify(value));
const escapeHtml = value => String(value).replace(/[&<>"']/g,
  character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));

// Runs the real origin-context code with a synthetic DOM and storage-free state.
function originUi({ tasks = [], view = 'today', hash = '#today', filters = blankFilters(),
  selectedViewId = '', savedViews = [] } = {}) {
  const routes = [], renders = [], handlers = {}, prevented = [];
  const context = {
    location: { hash }, view, filters: { ...filters }, taskView: 'board',
    siteId: 'site-a', state: { sites: [{ id: 'site-a' }, { id: 'site-b' }] },
    savedViewsCache: { data: savedViews }, selectedViewId,
    siteTasks: () => tasks,
    t: key => messages.it[key] ?? key, esc: escapeHtml,
    canCloseTodayTask: () => true, moduleVisible: () => true,
    go: next => {
      routes.push(next);
      if (context.location.hash !== `#${next}`) context.location.hash = `#${next}`;
      else { context.view = next; context.render(); }
    },
    render: () => { renders.push(context.view); },
    renderTasks: () => { renders.push('tasks'); },
    selectedSavedView: () => context.savedViewsCache.data.find(item => item.id === context.selectedViewId),
    applyViewState: payload => { context.filters = { ...payload.filters }; },
    closeModal() {}, resetSavedViews() {}, resetCore() {}, loadData() {},
    operationalDay: () => ({ date: day, shift: 'day' }), reportDate: '', offline: true,
    wbsCache: new Map(), documentsCache: new Map(), documentsLoading: new Map(),
    correspondenceCache: new Map(), correspondenceLoading: new Map(),
    qualityCache: new Map(), qualityLoading: new Map(),
    wirCache: new Map(), wirLoading: new Map(), wirPlacesCache: new Map(), wirNcrCache: new Map(),
    wirFilters: { status: '', placeId: '' },
    showCoreDetail() {}, coreFilters: { deviations: { status: '', priority: '' }, progress: { wbsId: '' } },
    // Session boundary dependencies: clearSession must drop the origin context too.
    reportPrintIntent: null, lastReport: null, overviewCache: new Map(), siteRolesCache: new Map(),
    pendingLanguage: undefined, language: 'it', interfaceLanguage: () => 'it', actor: '', loadError: null,
    offlineScope: undefined, sessionExpiredNotice: false, pendingOps: [], session: { user: { id: 'synthetic' } },
    loading: false, storageError: false, accountLock: async run => run(), forgetActive: async () => {},
    document: { addEventListener: (type, listener) => { handlers[type] = listener; } },
  };
  for (const [, name] of source.matchAll(/(?:async )?function (\w+)\(/g)) {
    if (!(name in context)) context[name] = () => {};
  }
  runInNewContext([
    slice('let originContext = null;', 'let wbsView'),
    slice('function filteredTasks()', 'const currentViewState ='),
    slice('function openTodayAction(', 'function runTodayQuick('),
    slice('function openProgressVerifications(', 'function summaryFilters('),
    slice('function clearSession(', 'async function forgetActive('),
    slice('function navigateFromMenu(', 'function selectSite('),
    slice('function selectSite(', 'function showModal('),
    slice("document.addEventListener('click',", "document.addEventListener('submit',"),
    'globalThis.originState = () => originContext;\nglobalThis.setOrigin = value => { originContext = value; };',
  ].join('\n'), context);
  const command = dataset => handlers.click({
    target: { closest: selector => selector === '#navigation a, .more-nav a' ? null : { dataset } },
    preventDefault() { prevented.push(dataset); },
  });
  const nav = href => handlers.click({
    target: { closest: selector => selector === '#navigation a, .more-nav a' ? { getAttribute: () => href } : null },
    preventDefault() { prevented.push(href); },
  });
  return { context, routes, renders, prevented, command, nav, origin: () => context.originState() };
}

test('a task opened from Today becomes a contextual row with provenance and two ways out', () => {
  const tasks = [task('t1'), task('t2')];
  const saved = { filters: { search: 'saved', status: '', person: '', priority: '' } };
  const ui = originUi({ tasks, selectedViewId: 'view-1', savedViews: [{ id: 'view-1', payload: saved }],
    filters: { search: 'old', status: 'in_progress', person: '', priority: 'urgent', kind: '' } });
  ui.context.taskView = 'board';
  const beforeFilters = structuredClone(ui.context.filters);

  ui.context.openTodayAction({ dataset: { kind: 'task', id: 't2' } });
  assert.deepEqual(plain(ui.origin()), { source: 'today', taskId: 't2', returnTo: 'today' });
  assert.deepEqual(ui.context.filters, beforeFilters);
  assert.equal(ui.context.selectedViewId, 'view-1');
  assert.equal(ui.context.taskView, 'list');
  assert.deepEqual(plain(ui.routes), ['tasks']);
  assert.deepEqual(plain(ui.context.filteredTasks().map(row => row.id)), ['t2']);

  const banner = ui.context.originBannerMarkup();
  assert.match(banner, /Da Oggi/);
  assert.match(banner, /<span class="num">1 attività<\/span>/);
  assert.match(banner, /Torna a Oggi/);
  assert.match(banner, /Mostra tutte le attività/);
  assert.equal((banner.match(/data-command="origin-/g) || []).length, 2);
  assert.doesNotMatch(banner, /Esci da Oggi/);

  // Clear filters cleans user filters only; the origin selection stays until its own command.
  ui.command({ command: 'clear-filters' });
  assert.deepEqual(plain(ui.origin()), { source: 'today', taskId: 't2', returnTo: 'today' });
  assert.deepEqual(plain(ui.context.filters), blankFilters());
  ui.command({ command: 'origin-clear' });
  assert.equal(ui.origin(), null);
  assert.deepEqual(plain(ui.context.filteredTasks().map(row => row.id)), ['t1', 't2']);
  assert.equal(ui.context.originBannerMarkup(), '');
});

test('Torna a Oggi closes the contextual selection and returns to the briefing', () => {
  const ui = originUi({ tasks: [task('t1')] });
  ui.context.openTodayAction({ dataset: { kind: 'task', id: 't1' } });
  assert.ok(ui.origin());
  ui.command({ command: 'origin-back' });
  assert.equal(ui.origin(), null);
  assert.equal(ui.routes.at(-1), 'today');
});

test('entering Tasks from the menu ignores the Today point selection and shows the general list', () => {
  const tasks = Array.from({ length: 18 }, (_, index) => task(`t${index}`));
  const ui = originUi({ tasks, view: 'today', hash: '#today' });
  ui.context.openTodayAction({ dataset: { kind: 'task', id: 't5' } });
  assert.equal(ui.context.filteredTasks().length, 1);

  ui.context.navigateFromMenu('tasks');
  assert.equal(ui.origin(), null);
  assert.equal(ui.context.filteredTasks().length, 18);
  assert.equal(ui.context.originBannerMarkup(), '');
  assert.equal(ui.context.originBannerMarkup().includes(messages.it.todayFiltered), false);
});

test('a menu click on Tasks takes effect even on the current hash and never inherits the point task', () => {
  const tasks = Array.from({ length: 18 }, (_, index) => task(`t${index}`));
  const ui = originUi({ tasks, view: 'tasks', hash: '#tasks' });
  assert.equal(ui.context.filteredTasks().length, 18);
  ui.context.setOrigin({ source: 'today', taskId: 't3', returnTo: 'today' });
  assert.equal(ui.context.filteredTasks().length, 1);

  ui.nav('#tasks');
  assert.equal(ui.origin(), null);
  assert.deepEqual(plain(ui.prevented), ['#tasks']);
  assert.equal(ui.routes.at(-1), 'tasks');
  assert.equal(ui.renders.includes('tasks'), true);
  assert.equal(ui.context.filteredTasks().length, 18);
});

test('the menu restores the active saved view instead of a dirty filter state', () => {
  const saved = { filters: { search: 'saved', status: '', person: '', priority: '' } };
  const ui = originUi({
    tasks: [task('t1'), task('saved-row', { title: 'Saved row' })],
    selectedViewId: 'view-1', savedViews: [{ id: 'view-1', payload: saved }],
    filters: { search: 'dirty', status: '', person: '', priority: '', kind: '' },
  });
  ui.context.openTodayAction({ dataset: { kind: 'task', id: 't1' } });
  ui.context.navigateFromMenu('tasks');
  assert.deepEqual(plain(ui.context.filters), saved.filters);
  assert.deepEqual(plain(ui.context.filteredTasks().map(row => row.id)), ['saved-row']);
});

test('browser back from the contextual list returns to Today and drops the context', () => {
  const listeners = {};
  const context = {
    location: { hash: '#today' }, view: 'tasks',
    window: { innerWidth: 1344, addEventListener: (event, listener) => { listeners[event] = listener; } },
    initialView, originContext: { source: 'today', taskId: 't1', returnTo: 'today' },
    closeModal() {}, render() {}, $: () => ({ focus() {} }),
  };
  const listener = source.split('\n').find(line => line.startsWith("window.addEventListener('hashchange'"));
  runInNewContext(`${slice('const LOGIN_PANEL_HASH', 'let session = null;')}\n`
    + `${slice('function scrollToLoginPanel', 'let loginRetryUntil')}\n${listener}\n`
    + 'globalThis.originState = () => originContext;\nglobalThis.viewState = () => view;', context);
  listeners.hashchange();
  assert.equal(context.originState(), null);
  assert.equal(context.viewState(), 'today');
});

test('a reload starts from the general list because the origin context lives only in memory', () => {
  assert.doesNotMatch(source, /(?:localStorage|sessionStorage)[^\n]*originContext|originContext[^\n]*(?:localStorage|sessionStorage)/);
  const tasks = Array.from({ length: 18 }, (_, index) => task(`t${index}`));
  const ui = originUi({ tasks });
  assert.equal(ui.origin(), null);
  assert.equal(ui.context.filteredTasks().length, 18);
  assert.equal(ui.context.originBannerMarkup(), '');
});

test('changing site drops the origin context so no previous-site row survives', () => {
  const ui = originUi({ tasks: [task('t1')] });
  ui.context.openTodayAction({ dataset: { kind: 'task', id: 't1' } });
  assert.ok(ui.origin());
  ui.context.selectSite('site-b');
  assert.equal(ui.origin(), null);
  assert.deepEqual(plain(ui.context.filters), blankFilters());
});

test('opening progress verifications clears the Today context so the WBS scope applies', () => {
  const ui = originUi({ tasks: [task('today-task'), task('verification', { status: 'to_verify', wbsId: 'w1', due: null })] });
  ui.context.openTodayAction({ dataset: { kind: 'task', id: 'today-task' } });
  assert.equal(ui.origin().source, 'today');
  ui.context.openProgressVerifications('w1');
  assert.equal(ui.origin(), null);
  assert.deepEqual(plain(ui.context.filters), { ...blankFilters(), wbsId: 'w1', openVerification: true });
  assert.deepEqual(plain(ui.context.filteredTasks().map(row => row.id)), ['verification']);
});

test('clearing the session drops the Today context before another account signs in', () => {
  const ui = originUi({ tasks: [task('today-task')] });
  ui.context.openTodayAction({ dataset: { kind: 'task', id: 'today-task' } });
  assert.ok(ui.origin());
  ui.context.clearSession();
  assert.equal(ui.origin(), null);
  assert.deepEqual(plain(ui.context.filters), blankFilters());
  assert.equal(ui.context.session, null);
});
