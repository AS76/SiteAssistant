import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

import { messages } from '../app/i18n.mjs';
import { documentListMarkup, documentRow } from '../app/documents-ui.mjs';
import { qualityNcrListMarkup, qualityNcrRow } from '../app/quality-ui.mjs';
import { wirListMarkup, wirRow } from '../app/quality-wir-ui.mjs';
import { correspondenceListMarkup, correspondenceRow } from '../app/correspondence-ui.mjs';
import { TASK_COLUMNS, filterSortRecords, lightTaskRows, transitionNeedsDialog, transitionRequirements, allowedTransitions, transitionPayload, counts, STATUSES, PRIORITIES, TASK_KINDS, taskKindLabelKey, taskFormalAcceptance, taskVerificationOutcome } from '../app/domain.mjs';

const css = await readFile(new URL('../app/styles.css', import.meta.url), 'utf8');
const appSource = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');

const t = key => messages.it[key] ?? key;
const esc = value => String(value ?? '').replace(/[&<>"']/g,
  character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const context = (role = 'owner', extra = {}) => ({ role, userId: 'user-owner', offline: false, t, esc, language: 'it', ...extra });

// Every phone card reads the column from the cell, so the label of a cell must be
// the label of its header. Comparing the rendered strings catches a reordered or
// forgotten column as well as a mistyped translation.
function tableShape(html) {
  const headers = [...html.matchAll(/<th [^>]*>([\s\S]*?)<\/th>/g)]
    .map(match => match[1].replace(/<[^>]*>/g, '').trim());
  const body = /<tbody>([\s\S]*)<\/tbody>/.exec(html)?.[1] ?? '';
  const cells = [...body.matchAll(/<td data-label="([^"]*)"/g)].map(match => match[1]);
  return { headers, cells };
}
function assertCardTable(html, rows, file) {
  const { headers, cells } = tableShape(html);
  assert.ok(headers.length > 0, `${file}: headers`);
  assert.equal(cells.length, rows * headers.length, `${file}: every cell is labelled`);
  for (let index = 0; index < cells.length; index += 1) {
    assert.equal(cells[index], headers[index % headers.length], `${file}: cell ${index} label`);
  }
}

const documentRowFixture = (extra = {}) => ({
  id: 'doc-1', number: 'D-001', displayNumber: 'D-001', title: 'Synthetic drawing',
  category: 'drawing', issuer: 'Synthetic issuer', status: 'withdrawn',
  withdrawnAt: '2026-02-01T08:00:00.000Z', currentRevision: null, revisions: [], ...extra,
});
const ncrFixture = (extra = {}) => ({
  id: 'ncr-1', siteId: 'site-1', number: 1, displayNumber: 'NCR-0001', externalReference: null,
  title: 'Synthetic nonconformance', description: 'Synthetic description',
  severity: 'high', source: 'internal', status: 'draft', placeId: null, assetId: null,
  responsibleCompanyId: null, responsibleCompanyName: 'Synthetic company', documentRevisionId: null,
  currentResponseId: null, acceptedResponseId: null, acceptedAt: null, resolutionVerifiedById: null,
  resolutionVerifiedAt: null, resolutionEvidenceNote: null, closedAt: null, version: 1,
  createdAt: '2026-02-01T08:00:00.000Z', updatedAt: '2026-02-01T08:00:00.000Z',
  responses: [], events: [], attachments: [], ...extra,
});
const wirFixture = (extra = {}) => ({
  id: 'wir-1', siteId: 'site-1', number: 1, displayNumber: 'WIR-0001', externalReference: null,
  title: 'Synthetic work to inspect', description: 'Synthetic description',
  placeId: 'place-1', assetId: null, documentRevisionId: null, itpPointCode: null,
  requestedById: 'user-editor', requestedAt: '2026-02-01T08:00:00.000Z', inspectorId: null,
  inspectedAt: null, outcomeNote: null, qualityNcrId: null, supersedesWirId: null,
  status: 'requested', version: 1, createdAt: '2026-02-01T08:00:00.000Z',
  updatedAt: '2026-02-01T08:00:00.000Z', events: [], attachments: [], ...extra,
});
const correspondenceFixture = (extra = {}) => ({
  id: 'corr-1', siteId: 'site-1', kind: 'rfi', number: 'RFI-001', displayNumber: 'RFI-001',
  subject: 'Synthetic request', body: null, direction: 'outgoing', counterparty: 'Synthetic counterparty',
  status: 'open', responseRequired: true, dueDate: null, version: 1,
  createdAt: '2026-01-10T08:00:00.000Z', updatedAt: '2026-01-10T08:00:00.000Z',
  recipients: [], items: [], events: [], snapshots: [], attachments: [], ...extra,
});

test('document, NCR, WIR and correspondence registers become labelled cards on a phone', () => {
  const cases = [
    ['documents', documentListMarkup([documentRowFixture(), documentRowFixture({ id: 'doc-2' })], { ...context(), language: 'it' })],
    ['ncr', qualityNcrListMarkup([ncrFixture(), ncrFixture({ id: 'ncr-2' })], context())],
    ['wir', wirListMarkup([wirFixture(), wirFixture({ id: 'wir-2' })], { ...context(), places: [{ id: 'place-1', name: 'Synthetic place' }] })],
    ['correspondence', correspondenceListMarkup([correspondenceFixture(), correspondenceFixture({ id: 'corr-2' })], context())],
  ];
  for (const [file, html] of cases) {
    assert.match(html, /<div class="table-scroll mobile-card-wrap"><table class="[^"]*\bmobile-card-table\b/,
      `${file}: the wrapper stops scrolling and the table turns into cards`);
    assertCardTable(html, 2, file);
  }
});

test('the register rows carry the same labels in English', () => {
  const english = (role = 'owner') => ({ role, userId: 'user-owner', offline: false, esc, language: 'en',
    t: key => messages.en[key] ?? key });
  const cases = [
    ['documents', documentListMarkup([documentRowFixture()], english())],
    ['ncr', qualityNcrListMarkup([ncrFixture()], english())],
    ['wir', wirListMarkup([wirFixture()], { ...english(), places: [{ id: 'place-1', name: 'Synthetic place' }] })],
    ['correspondence', correspondenceListMarkup([correspondenceFixture()], english())],
  ];
  for (const [file, html] of cases) assertCardTable(html, 1, `en ${file}`);
});

test('secondary badges pair a glyph with the word instead of colour alone', () => {
  assert.match(documentRow(documentRowFixture({ status: 'active' }), context()), /<span class="badge-glyph" aria-hidden="true">✓<\/span>\s*Attivo/);
  assert.match(qualityNcrRow(ncrFixture({ severity: 'critical', status: 'closed' }), context()),
    /<span class="badge quality-severity[^"]*"><span class="badge-glyph" aria-hidden="true">▲<\/span>\s*Critica/);
  assert.match(wirRow(wirFixture({ status: 'passed' }), context()),
    /<span class="badge wir-status[^"]*"><span class="badge-glyph" aria-hidden="true">✓<\/span>\s*Superata/);
  assert.match(correspondenceRow(correspondenceFixture({ status: 'cancelled' }), context()),
    /<span class="badge correspondence-status[^"]*"><span class="badge-glyph" aria-hidden="true">◇<\/span>\s*Annullata/);
  // An unknown value keeps the word and invents no symbol.
  assert.doesNotMatch(wirRow(wirFixture({ status: 'unheard_of' }), context()), /<span class="badge-glyph"/);
});

// The task list keeps the columnheader role and moves sorting to a native button
// inside it. The renderers are exercised here, not the whole app bootstrap.
async function taskListUi(tasks, overrides = {}) {
  const section = (start, end) => appSource.slice(appSource.indexOf(start), appSource.indexOf(end));
  const nodes = { '#main': { innerHTML: '' }, '#task-summary': { innerHTML: '' }, '#task-results': { innerHTML: '' } };
  const context = {
    state: { tasks, attachments: [] }, siteId: 'site-a', taskView: 'list', view: 'tasks', actor: 'Synthetic reviewer', pendingOps: [],
    filters: { search: '', status: '', person: '', priority: '', kind: '' },
    siteTasks: () => tasks.filter(task => task.siteId === 'site-a'),
    $: selector => nodes[selector], t: key => messages.it[key] ?? key,
    session: { user: { id: 'reviewer' } }, role: () => 'owner', moduleVisible: () => true, offline: false,
    coreResource: () => ({ data: [] }), compactNavigation: () => false,
    taskSort: { key: 'due', direction: 'asc' }, taskColumns: [...TASK_COLUMNS], TASK_COLUMNS, filterSortRecords,
    canWriteTask: () => true, loadSavedViews() {}, renderSavedViews() {}, renderViewDirty() {},
    heading: () => '', taskListControls: () => '',
    personName: name => name || '—', dueMarkup: task => task.due || '—', priorityBadge: () => '',
    taskWbsText: () => 'WBS', badge: status => status, syncBadge: () => '',
    dateLabel: value => value || '—', timeLabel: value => value,
    empty: title => messages.it[title],
    lightTaskRows, transitionNeedsDialog, transitionRequirements, allowedTransitions, transitionPayload,
    counts, STATUSES, PRIORITIES, TASK_KINDS, taskKindLabelKey, taskFormalAcceptance, taskVerificationOutcome,
    showModal() {}, field: () => '', formActions: () => '', writeOperation: async () => {}, toast() {},
    errorMessage: error => error.message,
    ...overrides,
  };
  runInNewContext([
    section('const esc =', 'let session ='),
    section('const button =', 'function toast('),
    section('const taskStatusLabel =', 'const priorityBadge ='),
    section('const notebookStates =', 'function todayTaskItem('),
    section('function filteredTasks()', 'const currentViewState ='),
    section('const canEditTask =', 'const canCreateSite ='),
    section('const coreDetailButton =', 'function progressBar('),
    section('function progressVerificationWarning(', 'function renderBookings('),
    section('function renderTasks()', 'function taskCard('),
    section('function taskCard(', 'const lightTransitions ='),
    section('const lightTransitions =', 'function renderDiary()'),
  ].join('\n'), context);
  return { context, nodes };
}

const listTasks = [
  { id: 'task-b', siteId: 'site-a', kind: 'ordinary', status: 'todo', title: 'Beta task', area: 'Area A', company: 'Company A', assignee: 'Executor A', reviewer: 'Reviewer A', priority: 'normal', due: '2026-03-02' },
  { id: 'task-a', siteId: 'site-a', kind: 'ordinary', status: 'closed', title: 'Alpha task', area: 'Area B', company: 'Company B', assignee: 'Executor B', reviewer: 'Reviewer B', priority: 'high', due: '2026-03-01' },
];

test('the task list header is a columnheader with a real button and no button role', async () => {
  const { context, nodes } = await taskListUi(listTasks);
  context.renderTasks();
  const html = nodes['#task-results'].innerHTML;
  assert.match(html, /<div class="table-scroll mobile-card-wrap"><table class="task-list-table mobile-card-table">/);
  assert.doesNotMatch(html, /role="button"/);
  for (const key of TASK_COLUMNS) {
    assert.match(html, new RegExp(`<th scope="col" class="sortable"[^>]*><button type="button" class="th-sort" data-task-sort="${key}"><span>${messages.it[key]}</span></button></th>`), key);
  }
  // Only the sorted column states its order; the others stay silent.
  assert.equal((html.match(/aria-sort=/g) || []).length, 1);
  assert.match(html, /<th scope="col" class="sortable" data-sort="asc" aria-sort="ascending"><button[^>]*data-task-sort="due"/);
  assertCardTable(html, 2, 'tasks');
});

test('clicking a header sorts by that column and reflects aria-sort on the th', async () => {
  const { context, nodes } = await taskListUi(listTasks);
  context.renderTasks();
  const click = key => context.handleTaskSortClick({ target: { closest: () => ({ dataset: { taskSort: key } }) } });

  assert.equal(click('status'), true);
  assert.deepEqual({ ...context.taskSort }, { key: 'status', direction: 'asc' });
  assert.match(nodes['#task-results'].innerHTML, /data-sort="asc" aria-sort="ascending"><button[^>]*data-task-sort="status"/);
  assert.equal((nodes['#task-results'].innerHTML.match(/aria-sort=/g) || []).length, 1);

  assert.equal(click('status'), true);
  assert.deepEqual({ ...context.taskSort }, { key: 'status', direction: 'desc' });
  assert.match(nodes['#task-results'].innerHTML, /data-sort="desc" aria-sort="descending"><button[^>]*data-task-sort="status"/);
  assert.doesNotMatch(nodes['#task-results'].innerHTML, /aria-sort="ascending"/);

  // A new column always starts ascending, so the row order matches the arrow.
  assert.equal(click('title'), true);
  assert.deepEqual({ ...context.taskSort }, { key: 'title', direction: 'asc' });
  const titles = [...nodes['#task-results'].innerHTML.matchAll(/data-command="detail" data-id="[^"]+" aria-label="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(titles, ['Alpha task', 'Beta task']);
  // A click that starts outside a sort header is ignored.
  assert.equal(context.handleTaskSortClick({ target: { closest: () => null } }), false);
});

test('the sort header target and the dialog clearance are sized for a thumb', () => {
  assert.match(css, /\.task-list-table th\.sortable \.th-sort \{[^}]*min-height: 44px/);
  assert.match(css, /\.task-list-table th\[data-sort="asc"\] \.th-sort::after \{ content: "▲"/);
  // The modal stops above the fixed bottom bar instead of running under it.
  assert.match(css, /@media \(max-width: 800px\) \{\s*dialog:modal:not\(\.hse-inspection-modal\) \{[\s\S]*?--dialog-clearance: calc\(56px \+ env\(safe-area-inset-bottom\)\)[\s\S]*?max-height: calc\(100dvh - var\(--dialog-clearance\) - 12px\)/);
});
