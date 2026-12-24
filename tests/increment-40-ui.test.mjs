import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createContext, runInContext } from 'node:vm';
import { formatDisplayNumber, DEVIATION_STATUSES, DEVIATION_MANAGEMENT_FILTER, isDeviationInManagement, deviationManagementCount, deviationStatusLabelKey, deviationLinkLabel, shortRecordReference, groupDeviationRows, filterSortRecords, validDate } from '../app/domain.mjs';
import { messages } from '../app/i18n.mjs';

const source = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
const css = await readFile(new URL('../app/styles.css', import.meta.url), 'utf8');
const knownRows = () => DEVIATION_STATUSES.map((status, index) => ({
  id: `synthetic-${index}`, title: `Example ${index}`, deviationNo: `SYN-${index}`, status,
}));

test('deviation presentation groups partition all official statuses exactly once', () => {
  const rows = knownRows(), before = structuredClone(rows), groups = groupDeviationRows(rows);
  assert.equal(groups.length, 4);
  assert.deepEqual(groups.map(group => group.statuses), [
    ['open', 'approved'], ['in_progress'], ['work_completed'], ['closed', 'rejected'],
  ]);
  const statuses = groups.flatMap(group => group.statuses);
  assert.deepEqual([...statuses].sort(), [...DEVIATION_STATUSES].sort());
  assert.equal(new Set(statuses).size, statuses.length);
  for (const row of rows) {
    assert.equal(groups.filter(group => group.statuses.includes(row.status)).length, 1);
    assert.equal(groups.flatMap(group => group.rows).filter(item => item === row).length, 1);
  }
  assert.deepEqual(groups.map(group => group.rows.length), [2, 1, 1, 2]);
  assert.deepEqual(rows, before);
  assert.deepEqual(groupDeviationRows().map(group => group.rows), [[], [], [], []]);
  groups[0].statuses.pop();
  assert.deepEqual(groupDeviationRows()[0].statuses, ['open', 'approved']);
});

test('unknown deviation statuses add only one conditional fifth group without losing raw values', () => {
  const unknown = [null, undefined, '', 'future_status'].map((status, index) => ({ id: `unknown-${index}`, status }));
  const rows = [...knownRows(), ...unknown], before = structuredClone(rows), groups = groupDeviationRows(rows);
  assert.equal(groups.length, 5);
  assert.equal(groups[4].label, 'coreUnmappedStatus');
  assert.deepEqual(groups[4].rows, unknown);
  for (const row of rows) assert.equal(groups.flatMap(group => group.rows).filter(item => item === row).length, 1);
  assert.deepEqual(rows, before);
  assert.equal(groupDeviationRows(knownRows()).length, 4);
});

// Execute actual renderers with synthetic records, without browser processes or sockets.
function deviationUi({ language = 'it', width = 1440, rows = knownRows(), layout = 'board' } = {}, render = 'renderDeviations()') {
  const context = createContext({
    window: { matchMedia: () => ({ matches: width <= 520 }) }, formatDisplayNumber, language, DEVIATION_STATUSES, groupDeviationRows, filterSortRecords,
    DEVIATION_MANAGEMENT_FILTER, isDeviationInManagement, deviationManagementCount, deviationStatusLabelKey,
    messages, validDate, siteId: 'site-1', session: { roles: [{ site_id: 'site-1', role: 'owner' }] }, offline: false,
    coreData: () => rows, coreFilters: { deviations: { status: '', priority: '' } },
    deviationView: layout, compactNavigation: () => width < 800,
    $: () => ({ innerHTML: '' }),
    renderReconciliation: () => '', empty: () => '', moduleVisible: () => false, attachmentSection: () => '',
    formActions: () => '', showModal: (_title, html) => { context.modalContent = html; },
  });
  for (const [start, end] of [
    ['const esc =', 'let session ='],
    ['const evidenceLabels =', 'const personName'],
    ['const dateLabel =', 'const paths ='],
    ['const role =', 'const currentModules ='],
    ['const button =', 'function toast('],
    ['const notebookStates =', 'function todayTaskItem('],
    ['const coreValue =', 'function progressBar('],
    ['const deviationGlyphs =', 'const RECONCILIATION_KINDS'],
    ['function renderDeviationSummary(', 'function renderProgress()'],
    ['function coreFields(', 'function progressStepsSection('],
    ['const deviationWrite =', 'async function showCoreDetail('],
    ['function field(', 'function dateInput('],
  ]) {
    const from = source.indexOf(start), to = source.indexOf(end, from);
    assert.ok(from >= 0 && to > from);
    runInContext(source.slice(from, to), context);
  }
  return runInContext(render, context);
}

for (const language of ['it', 'en']) {
  const labels = language === 'it' ? ['Da avviare', 'In corso', 'Da chiudere', 'Chiuse'] : ['To start', 'In progress', 'To close', 'Closed'];
  const notation = (glyph, label, tone) => `<span class="notebook-state notebook-state-${tone}"><span aria-hidden="true">${glyph}</span> ${label}</span>`;
  const groupHeader = index => `${notation(['○', '▶', '◆', '✓'][index], labels[index],
    ['deviationsGroupOpen', 'deviationsGroupInProgress', 'deviationsGroupToClose', 'deviationsGroupClosed'][index])}<span class="count num">${[2, 1, 1, 2][index]}</span>`;
  const statusNotation = status => notation({
    open: '○', approved: '○', in_progress: '▶', work_completed: '◆', rejected: '▲', closed: '✓',
  }[status], messages[language][status === 'open' ? deviationStatusLabelKey(status) : status === 'closed' ? 'notebookClosed' : status], status);
  const sourceLabels = [
    ['internal', language === 'it' ? 'Inserimento manuale' : 'Manual entry'],
    ['other', language === 'it' ? 'Altro' : 'Other'],
  ];
  test(`desktop deviation board renders four translated groups with counts and official state labels (${language})`, () => {
    for (const width of [800, 1024, 1440]) {
      const html = deviationUi({ language, width });
      const columns = [...html.matchAll(/<section class="core-column">([\s\S]*?)<\/section>/g)];
      assert.equal(columns.length, 4);
      columns.forEach(([, column], index) => {
        assert.ok(column.includes(groupHeader(index)));
      });
      for (const status of DEVIATION_STATUSES) {
        assert.ok(html.includes(statusNotation(status)));
      }
      assert.doesNotMatch(html, /<details|class="core-unknown"/);
      assert.match(html, /aria-describedby="deviation-board-scroll-hint"/);
      assert.ok(html.includes(`>${messages[language].deviationsScroll} ↔</p>`));
    }
  });

  test(`phone deviation accordion retains native disclosures and uses the same four groups (${language})`, () => {
    const html = deviationUi({ language, width: 390 });
    const groups = [...html.matchAll(/<details class="board-status"[^>]*>([\s\S]*?)<\/details>/g)];
    assert.equal(groups.length, 4);
    groups.forEach(([, group], index) => {
      assert.ok(group.includes(`<summary class="notebook-section-head">${groupHeader(index)}</summary>`));
    });
    assert.equal((html.match(/class="board-status" open/g) || []).length, 1);
    assert.doesNotMatch(html, /class="core-column"|deviation-board-scroll-hint/);
    for (const status of DEVIATION_STATUSES) assert.ok(html.includes(statusNotation(status)));
  });

  test(`deviation list uses core cards with all eight translated cell labels (${language})`, () => {
    const html = deviationUi({ language, width: 390, layout: 'list' });
    assert.match(html, /class="core-table-wrap"><table class="core-table"/);
    assert.equal((html.match(/<td data-label=/g) || []).length, 8 * DEVIATION_STATUSES.length);
    for (const key of ['coreReference', 'title', 'status', 'priority', 'coreAssignedTo', 'coreCreated', 'coreClosed']) {
      assert.ok(html.includes(`data-label="${messages[language][key]}"`));
    }
    const lastSeen = language === 'it' ? 'Ultimo export completo' : 'Last complete export';
    assert.ok(html.includes(`data-label="${lastSeen}"`));
  });

  test(`deviation provenance displays readable source system values (${language})`, () => {
    const field = language === 'it' ? 'Sistema sorgente' : 'Source system';
    const missing = language === 'it' ? 'Non disponibile' : 'Not available';
    const cases = [
      ...sourceLabels,
      [undefined, missing], [null, missing], ['', missing], ['future_source', 'future_source'],
    ];
    for (const [sourceSystem, label] of cases) {
      const row = JSON.stringify({ id: 'synthetic', sourceSystem });
      const html = deviationUi({ language }, `deviationGovernance(${row}, [], [])`);
      assert.ok(html.includes(`<dt>${field}</dt><dd>${label}</dd>`), String(sourceSystem));
    }
  });

  test(`deviation import renders translated source options with stable values (${language})`, () => {
    const html = deviationUi({ language }, 'showDeviationImport(); modalContent');
    const select = html.match(/<select name="sourceSystem"[^>]*>([\s\S]*?)<\/select>/);
    assert.ok(select);
    const options = [...select[1].matchAll(/<option\b([^>]*)>([^<]*)<\/option>/g)];
    assert.deepEqual(options.map(([, attrs, label]) => [attrs.match(/\bvalue="([^"]*)"/)?.[1], label]), sourceLabels);
  });
}

test('unknown deviation rows appear in a fifth column or disclosure only when present', () => {
  for (const width of [1440, 390]) {
    const html = deviationUi({ width, rows: [...knownRows(), { id: 'unknown', title: 'Synthetic unknown', status: null }] });
    assert.equal((html.match(width === 390 ? /<details class="board-status"/g : /<section class="core-column"/g) || []).length, 5);
    assert.equal((html.match(/data-id="unknown"/g) || []).length, 1);
    assert.match(html, /Stato non mappato/);
    assert.match(html, /notebook-state notebook-state-unknown"><span aria-hidden="true">○<\/span> Non disponibile<\/span>/);
  }
});

test('scroll hint and edge rules respond to overflow, scrolling and resizing', () => {
  const classes = new Set(), hint = { hidden: true };
  const board = { clientWidth: 900, scrollWidth: 1088, scrollLeft: 0,
    parentElement: { classList: { toggle(key, enabled) { if (enabled) classes.add(key); else classes.delete(key); } } } };
  const context = createContext({ $: selector => selector === '#deviation-board' ? board : hint });
  runInContext(source.slice(source.indexOf('function updateDeviationBoardScroll()'), source.indexOf('function renderDeviations()')), context);
  const update = () => runInContext('updateDeviationBoardScroll()', context);
  update(); assert.equal(hint.hidden, false); assert.deepEqual([...classes], ['scroll-right']);
  board.scrollLeft = 90; update(); assert.deepEqual([...classes].sort(), ['scroll-left', 'scroll-right']);
  board.scrollLeft = 188; update(); assert.deepEqual([...classes], ['scroll-left']);
  board.clientWidth = 1200; board.scrollLeft = 0; update(); assert.equal(hint.hidden, true); assert.equal(classes.size, 0);
  assert.match(source, /window\.addEventListener\('resize', updateDeviationBoardScroll\)/);
  assert.match(source, /addEventListener\('scroll', updateDeviationBoardScroll, \{ passive: true \}\)/);
  assert.match(css, /\.deviation-board-frame::after\s*\{[^}]*border-left:\s*1px solid var\(--rule-2\)/);
  assert.match(css, /\.deviation-board-frame\.scroll-right::after\s*\{\s*opacity: 1/);
  context.$ = () => null; assert.doesNotThrow(update);
});

function phoneCardCss() {
  const start = css.indexOf('/* Phones: tables become cards.');
  const end = css.indexOf('/* Assistant', start);
  assert.ok(start >= 0 && end > start);
  const block = css.slice(start, end);
  assert.match(block, /@media\(max-width:800px\)/);
  return block;
}

test('light table shares the phone card layout and uses notebook styling in the two record views', () => {
  const block = phoneCardCss();
  assert.match(block, /\.core-table-wrap,\.mobile-card-wrap\{[^}]*overflow:visible/);
  assert.match(block, /\.core-table tr,\.mobile-card-table tr\{display:block;[^}]*border-radius:10px/);
  assert.match(block, /\.core-table td::before,\.mobile-card-table td::before\{content:attr\(data-label\)/);
  assert.match(block, /\.mobile-card-table td\{[^}]*overflow-wrap:anywhere;min-width:0;max-width:none/);
  assert.match(block, /\.mobile-card-table td\.mobile-card-actions\{flex-direction:column;align-items:stretch/);
  assert.match(block, /\.mobile-card-table \.mobile-card-action\{width:100%;min-height:44px/);
  assert.match(css, /\.notebook-records table td\s*\{[^}]*height: 48px/);
  assert.match(css, /\.notebook-records \.mobile-card-table td\.mobile-card-actions\s*\{[^}]*flex-direction: row/);
});


test('deviation links resolve title or code from loaded records and shorten unresolved ids', () => {
  const taskId = '11111111-1111-4111-8111-111111111111';
  const itemId = '22222222-2222-4222-8222-222222222222';
  const diaryId = '33333333-3333-4333-8333-333333333333';
  const sources = {
    tasks: [{ id: taskId, title: 'Synthetic task', wbsCode: 'WBS-01' }],
    progressItems: [{ id: itemId, description: 'Synthetic activity', wbsCode: 'WBS-02' }],
    diary: [{ id: diaryId, date: '2026-01-05', shift: 'day' }],
  };
  assert.equal(deviationLinkLabel({ entityType: 'task', entityId: taskId }, sources), 'Synthetic task · WBS-01');
  assert.equal(deviationLinkLabel({ entity_type: 'site_progress_item', entity_id: itemId }, sources), 'Synthetic activity · WBS-02');
  assert.equal(deviationLinkLabel({ entityType: 'diary', entityId: diaryId }, sources), '2026-01-05 · day');
  const unresolvedId = '44444444-4444-4444-8444-444444444444';
  const unresolved = deviationLinkLabel({ entityType: 'task', entityId: unresolvedId }, sources);
  assert.equal(unresolved, '44444444…4444');
  assert.equal(unresolved.includes(unresolvedId), false);
  assert.equal(shortRecordReference('progress-1'), 'progress-1');
  assert.equal(deviationLinkLabel({ entityType: 'task', entityId: '' }, sources), '');
  assert.match(source, /deviationLinkLabel\(link, linkSources\)/);
  assert.doesNotMatch(source, /: \$\{esc\(link\.entityId\)\}/);
});
