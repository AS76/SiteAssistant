import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createContext, runInContext } from 'node:vm';
import { formatDisplayNumber, DEVIATION_STATUSES, DEVIATION_MANAGEMENT_STATUSES, DEVIATION_MANAGEMENT_FILTER,
  isDeviationInManagement, deviationManagementCount, deviationStatusLabelKey, groupDeviationRows, filterSortRecords, validDate } from '../app/domain.mjs';
import { messages } from '../app/i18n.mjs';
import { DASHBOARD_WIDGETS } from '../app/dashboard-layout.mjs';

// REN-03 fixture: a synthetic counting scenario.
const fixture = () => [
  ...Array.from({ length: 2 }, (_, index) => ({ id: `open-${index}`, deviationNo: `SYN-O${index}`, title: `Synthetic open ${index}`, status: 'open', creationDate: `2026-11-0${index + 1}T08:00:00Z` })),
  ...Array.from({ length: 2 }, (_, index) => ({ id: `approved-${index}`, deviationNo: `SYN-A${index}`, title: `Synthetic approved ${index}`, status: 'approved', creationDate: `2026-11-1${index}T08:00:00Z` })),
  ...Array.from({ length: 2 }, (_, index) => ({ id: `progress-${index}`, deviationNo: `SYN-P${index}`, title: `Synthetic in progress ${index}`, status: 'in_progress', creationDate: `2026-11-2${index}T08:00:00Z` })),
  { id: 'completed-0', deviationNo: 'SYN-W0', title: 'Synthetic work completed', status: 'work_completed', creationDate: '2026-11-05T08:00:00Z' },
  { id: 'closed-0', deviationNo: 'SYN-C0', title: 'Synthetic closed', status: 'closed', creationDate: '2026-11-06T08:00:00Z' },
];
const statusCounts = rows => [...DEVIATION_STATUSES, 'unknown'].map(status => ({
  status, count: rows.filter(row => row.status === status).length,
}));

test('REN-03 counting rule: management is open + approved + in progress + work completed', () => {
  const rows = fixture();
  assert.deepEqual(DEVIATION_MANAGEMENT_STATUSES, ['open', 'approved', 'in_progress', 'work_completed']);
  assert.equal(rows.filter(isDeviationInManagement).length, 7);
  assert.equal(deviationManagementCount(rows), 7);
  // The same rule reads grouped status counters without changing their counts.
  const grouped = statusCounts(rows).map(row => ({ ...row }));
  assert.equal(deviationManagementCount(grouped), 7);
  assert.equal(deviationManagementCount(grouped, { requireAllStatuses: true }), 7);
  // Closed, rejected and unmapped records never enter the management scope.
  for (const row of rows.filter(row => ['closed', 'rejected'].includes(row.status))) assert.equal(isDeviationInManagement(row), false);
  assert.equal(isDeviationInManagement({ status: null }), false);
  assert.equal(isDeviationInManagement({}), false);
  assert.equal(deviationManagementCount([{ id: 'unknown', status: null }]), 0);
  // Records and counters are not mutated by counting.
  assert.deepEqual(rows, fixture());
  assert.deepEqual(grouped, statusCounts(rows));
});

test('REN-03 counting rule: a missing or incomplete payload is not a false zero', () => {
  for (const value of [null, undefined, {}, 'open', 42]) assert.equal(deviationManagementCount(value), null);
  assert.equal(deviationManagementCount([], { requireAllStatuses: false }), 0);
  // A grouped payload that misses a management bucket would undercount.
  const complete = statusCounts(fixture()).map(row => ({ ...row, count: 0 }));
  assert.equal(deviationManagementCount(complete, { requireAllStatuses: true }), 0);
  const partial = complete.filter(row => row.status !== 'work_completed');
  assert.equal(deviationManagementCount(partial, { requireAllStatuses: true }), null);
  assert.equal(deviationManagementCount([], { requireAllStatuses: true }), null);
});

const source = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
const css = await readFile(new URL('../app/styles.css', import.meta.url), 'utf8');
function section(start, end) {
  const from = source.indexOf(start), to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `source section ${start}`);
  return source.slice(from, to);
}
// Reads one flat CSS rule by its exact selector; these rules have no nested braces.
function rule(selector) {
  const start = css.indexOf(`${selector} {`);
  assert.ok(start >= 0, `missing rule: ${selector}`);
  const end = css.indexOf('}', start);
  assert.ok(end > start, `unterminated rule: ${selector}`);
  return css.slice(start + selector.length + 2, end);
}

// Runs the real deviation renderers with a synthetic site, without a browser.
function deviationUi({ language = 'it', width = 1440, rows = fixture(), layout = 'list', status = '' } = {}) {
  const nodes = new Map();
  const node = selector => {
    if (!nodes.has(selector)) nodes.set(selector, { innerHTML: '', hidden: false });
    return nodes.get(selector);
  };
  const t = key => messages[language][key] ?? key;
  const context = createContext({
    window: { matchMedia: () => ({ matches: width <= 520 }) }, formatDisplayNumber, language, t,
    DEVIATION_STATUSES, DEVIATION_MANAGEMENT_FILTER, isDeviationInManagement, deviationManagementCount, deviationStatusLabelKey,
    groupDeviationRows, filterSortRecords, validDate, siteId: 'site-1',
    session: { roles: [{ site_id: 'site-1', role: 'owner' }] }, offline: false,
    coreData: name => name === 'deviations' ? rows : [],
    coreFilters: { deviations: { status, priority: '' } }, deviationView: layout,
    compactNavigation: () => width < 800, role: () => 'owner', moduleVisible: () => true,
    $: node, renderReconciliation: () => '', empty: () => '', attachmentSection: () => '',
    formActions: () => '', showModal: () => {},
  });
  for (const [start, end] of [
    ['const esc =', 'let session ='],
    ['const dateLabel =', 'const paths ='],
    ['const button =', 'function toast('],
    ['const notebookStates =', 'function todayTaskItem('],
    ['const coreValue =', 'function progressBar('],
    ['const deviationGlyphs =', 'const RECONCILIATION_KINDS'],
    ['function renderDeviationSummary(', 'function renderProgress()'],
  ]) runInContext(section(start, end), context);
  return { context, node, run: code => runInContext(code, context) };
}
const renderedRows = html => (html.match(/data-command="core-detail" data-module="deviations"/g) || []).length;

test('REN-03 KPI click opens the list with exactly the same seven rows as the count', () => {
  const ui = deviationUi({ status: DEVIATION_MANAGEMENT_FILTER, layout: 'list' });
  const html = ui.run('renderDeviations()');
  assert.equal(deviationManagementCount(fixture()), 7);
  assert.equal(renderedRows(html), 7);
  const summary = ui.node('#deviation-summary').innerHTML;
  assert.ok(summary.includes(messages.it.deviationFilterInManagement));
  assert.ok(summary.includes('<strong class="num">7</strong>'));
  // The list states the same definition the KPI links to.
  assert.ok(html.includes(messages.it.deviationsInManagementDefinition));
  // The status control keeps the dedicated client value, selected.
  assert.match(html, new RegExp(`<option value="${DEVIATION_MANAGEMENT_FILTER}" selected>${messages.it.deviationFilterInManagement}</option>`));
  // The scope is a presentation filter: no new record, and the raw payload is intact.
  assert.deepEqual(fixture().length, 8);
  assert.equal(ui.run('renderDeviations().includes("Synthetic closed")'), false);
});

test('REN-03 KPI button navigates to the filter and resets any previous selection', () => {
  const clickSource = section("document.addEventListener('click',", "document.addEventListener('submit',");
  const harness = (moduleVisible = () => true) => {
    let handler;
    const routes = [];
    const context = createContext({
      document: { addEventListener: (_event, fn) => { handler = fn; } },
      coreFilters: { deviations: { status: 'closed', priority: 'high' } },
      deviationView: 'board', moduleVisible, go: next => routes.push(next), DEVIATION_MANAGEMENT_FILTER,
    });
    // Every handler is a closure; only the dispatched command runs. Stub the flat
    // references the command table evaluates at registration time.
    for (const [, name] of source.matchAll(/(?:async )?function (\w+)\(/g)) if (!(name in context)) context[name] = () => {};
    runInContext(clickSource, context);
    handler({ target: { closest: () => ({ dataset: { command: 'deviation-management' } }) } });
    return { context, routes };
  };
  const opened = harness();
  // Cross-realm object: compare its payload, not its prototype.
  assert.deepEqual(JSON.parse(JSON.stringify(opened.context.coreFilters.deviations)), { status: DEVIATION_MANAGEMENT_FILTER, priority: '' });
  assert.equal(opened.context.deviationView, 'list');
  assert.deepEqual(opened.routes, ['deviations']);
  const denied = harness(() => false);
  assert.deepEqual(denied.routes, [], 'a site without the deviations module is not navigated');
  assert.deepEqual(denied.context.coreFilters.deviations, { status: 'closed', priority: 'high' });
});

test('REN-03 board "Da avviare" column counts open + approved without changing statuses', () => {
  const ui = deviationUi({ layout: 'board', status: '', width: 1440 });
  const html = ui.run('renderDeviations()');
  const columns = [...html.matchAll(/<section class="core-column">([\s\S]*?)<\/section>/g)].map(match => match[1]);
  assert.equal(columns.length, 4);
  for (const language of ['it', 'en']) {
    assert.equal(messages[language].deviationsGroupOpen, language === 'it' ? 'Da avviare' : 'To start');
  }
  assert.ok(columns[0].includes(messages.it.deviationsGroupOpen));
  assert.match(columns[0], /<span class="count num">4<\/span>/);
  assert.deepEqual(columns.map(column => Number(column.match(/<span class="count num">(\d+)<\/span>/)[1])), [4, 2, 1, 1]);
  const groups = groupDeviationRows(fixture());
  assert.deepEqual(groups.map(group => group.rows.length), [4, 2, 1, 1]);
  assert.deepEqual(groups[0].statuses, ['open', 'approved']);
  // The column label is presentation only: each card keeps its official status.
  assert.equal(groups[0].rows.filter(row => row.status === 'open').length, 2);
  assert.equal(groups[0].rows.filter(row => row.status === 'approved').length, 2);
  assert.equal(groups[0].rows.some(row => row.status === 'in_progress'), false);
});

test('REN-03 status filter "Aperta" is the exact open state; Approved stays distinct', () => {
  const ui = deviationUi({ status: 'open', layout: 'list' });
  const html = ui.run('renderDeviations()');
  assert.equal(renderedRows(html), 2);
  assert.ok(ui.node('#deviation-summary').innerHTML.includes(messages.it.deviationStatusOpen));
  assert.ok(ui.node('#deviation-summary').innerHTML.includes('<strong class="num">2</strong>'));
  assert.ok(html.includes(`<option value="open" selected>${messages.it.deviationStatusOpen}</option>`));
  assert.match(html, new RegExp(`<option value="approved"\\s*>${messages.it.approved}</option>`));
  assert.notEqual(messages.it.deviationStatusOpen, messages.it.approved);
  assert.equal(deviationStatusLabelKey('open'), 'deviationStatusOpen');
  assert.equal(deviationStatusLabelKey('approved'), 'approved');
  // The generic task wording is untouched: only the deviation module renames open.
  assert.equal(messages.it.open, 'Aperto');
  assert.equal(messages.en.open, 'Open');
});

test('REN-03 KPI card shows the management total, its definition and no false zero', () => {
  const t = key => {
    assert.equal(typeof messages.it[key], 'string', `translation: ${key}`);
    return messages.it[key];
  };
  const context = createContext({
    language: 'it', t, esc: value => String(value ?? ''), formatDisplayNumber,
    DASHBOARD_WIDGETS, deviationManagementCount, deviationStatusLabelKey,
    STATUS_COLORS: { open: '#000' }, weeklyBookingHours: () => [], money: () => '0',
    earnedValueSummary: () => '', donut: () => '', sectionBars: () => '',
    dateLabel: value => value, localOverviewWidgets: () => ({}),
    role: () => undefined, loadAssistantUsage: () => {},
  });
  runInContext(section('function renderOverviewWidgets(', 'async function readOverviewLayout('), context);
  const render = (data, failed = false) => {
    const target = { innerHTML: '', setAttribute() {} };
    context.renderOverviewWidgets(target, ['kpi_open_deviations', 'deviations_by_status'], data, failed);
    return target.innerHTML;
  };
  const claims = { open: 0, settled: 0, coverage: {} };
  const data = deviations => ({ deviations, progress: [], hours: [], workDays: [], claims });
  // The server payload carries exactly the six official statuses.
  const counters = deviations => deviations.filter(row => DEVIATION_STATUSES.includes(row.status));
  const kpi = deviations => render(data(counters(deviations)));

  const cardValue = html => html.match(/data-command="deviation-management">[\s\S]*?<strong[^>]*>([^<]*)<\/strong>/)?.[1];
  const full = kpi(statusCounts(fixture()));
  assert.ok(full.includes(messages.it.kpiOpenDeviations));
  assert.match(full, /<button type="button" class="kpi-card kpi-card-link" data-widget="kpi_open_deviations" data-command="deviation-management">/);
  assert.equal(cardValue(full), '7');
  assert.ok(full.includes(messages.it.deviationsInManagementDefinition));
  assert.ok(full.includes(messages.it.kpiOpenDeviationsLink));

  // A genuinely empty site is zero; missing or partial payloads are "not available".
  assert.equal(cardValue(kpi(statusCounts([]))), '0');
  for (const incomplete of [[], statusCounts(fixture()).filter(row => row.status !== 'work_completed')]) {
    assert.equal(cardValue(kpi(incomplete)), messages.it.coreUnknown, 'missing buckets read as unavailable');
  }
  assert.equal(cardValue(render(null)), messages.it.loading);
});

test('REN-03 KPI definition is visible at first render in IT and EN', () => {
  const render = language => {
    const t = key => messages[language][key] ?? key;
    const context = createContext({
      language, t, esc: value => String(value ?? ''), formatDisplayNumber,
      DASHBOARD_WIDGETS, deviationManagementCount, deviationStatusLabelKey,
      STATUS_COLORS: { open: '#000' }, weeklyBookingHours: () => [], money: () => '0',
      earnedValueSummary: () => '', donut: () => '', sectionBars: () => '',
      dateLabel: value => value, localOverviewWidgets: () => ({}),
      role: () => undefined, loadAssistantUsage: () => {},
    });
    runInContext(section('function renderOverviewWidgets(', 'async function readOverviewLayout('), context);
    const target = { innerHTML: '', setAttribute() {} };
    const data = { deviations: statusCounts(fixture()), progress: [], hours: [], workDays: [], claims: { open: 0, settled: 0, coverage: {} } };
    context.renderOverviewWidgets(target, ['kpi_open_deviations'], data, false);
    return target.innerHTML;
  };
  for (const language of ['it', 'en']) {
    const html = render(language);
    // The definition is printed with the figure and the link opens the same filter.
    assert.ok(html.includes(`<span class="kpi-formula">${messages[language].deviationsInManagementDefinition}</span>`));
    assert.ok(html.includes(`<span class="kpi-foot"><strong>${messages[language].kpiOpenDeviationsLink}</strong></span>`));
    assert.ok(html.includes(messages[language].kpiOpenDeviations));
  }
});

test('REN-03 labels and definition are complete, distinct and mixed-language free in IT/EN', () => {
  const keys = ['kpiOpenDeviations', 'deviationsInManagementHow', 'deviationsInManagementDefinition',
    'deviationStatusOpen', 'deviationFilterInManagement', 'deviationsGroupOpen'];
  for (const key of keys) for (const language of ['it', 'en']) {
    assert.equal(typeof messages[language][key], 'string', `${language}: ${key}`);
    assert.ok(messages[language][key].trim().length > 0, `${language}: ${key}`);
  }
  assert.equal(messages.it.kpiOpenDeviations, 'Deviazioni in gestione');
  assert.equal(messages.en.kpiOpenDeviations, 'Deviations in management');
  assert.equal(messages.it.deviationStatusOpen, 'Aperta');
  assert.equal(messages.en.deviationStatusOpen, 'Open');
  assert.equal(messages.it.deviationFilterInManagement, 'In gestione');
  assert.equal(messages.en.deviationFilterInManagement, 'In management');
  for (const term of ['aperte', 'approvate', 'in corso', 'lavoro completato']) assert.ok(messages.it.deviationsInManagementDefinition.includes(term), term);
  for (const term of ['open', 'approved', 'in progress', 'work completed']) assert.ok(messages.en.deviationsInManagementDefinition.includes(term), term);
  assert.notEqual(messages.it.deviationsInManagementDefinition, messages.en.deviationsInManagementDefinition);
  // Every UI key used by the renderers exists in both dictionaries.
  for (const language of ['it', 'en']) {
    for (const key of Object.keys(messages.it)) assert.equal(typeof messages[language][key], 'string', `${language}: ${key}`);
  }
});

test('REN-03 KPI card keeps the numeric scale on the figure and the action on one 12px row', () => {
  // The value typography must target the figure only: as a descendant rule it
  // also hit the action <strong>, giving "Apri elenco →" a 30px line that wrapped
  // the arrow and grew the card from ~137px to 191px at 1348.
  assert.match(rule('.kpi-card > strong'), /font: 600 var\(--text-kpi\)\/1\.1 var\(--mono\)/);
  assert.equal(css.includes('.kpi-card strong {'), false, 'the KPI value rule must not leak to nested strong elements');
  // The action line is a single 12px row; the whole card is the button target.
  assert.match(rule('.kpi-card .kpi-foot'), /font-size: 12px;/);
  const foot = rule('.kpi-card .kpi-foot strong');
  assert.match(foot, /font: 700 12px\/1\.35 var\(--sans\)/);
  assert.match(foot, /white-space: nowrap;/);
  assert.match(rule('button.kpi-card-link'), /min-height: 44px;/);
});
