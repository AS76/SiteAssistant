import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createContext, runInContext } from 'node:vm';
import { deviationLinkLabel } from '../app/domain.mjs';
import { messages } from '../app/i18n.mjs';
import { itpCanWrite, itpErrorMessage, itpFiltersMarkup, itpListMarkup } from '../app/quality-itp-ui.mjs';

const source = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
function section(start, end) {
  const from = source.indexOf(start), to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `source section ${start}`);
  return source.slice(from, to);
}

const t = key => messages.it[key] ?? key;
const esc = value => String(value ?? '').replace(/[&<>"']/g,
  character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);

const SITE = 'site-1', USER = 'user-1';
const TASK_ID = '11111111-1111-4111-8111-111111111115';
const UNKNOWN_TASK_ID = '22222222-2222-4222-8222-222222222222';
const ITEM_ID = '33333333-3333-4333-8333-333333333333';
const TASK = { id: TASK_ID, siteId: SITE, title: 'Synthetic corrective task', wbsCode: 'WBS-4.2' };
const TASK_LABEL = 'Synthetic corrective task · WBS-4.2';

// Runs the real deviation detail and the real click table with a synthetic site,
// without a browser. Only DOM sinks, network reads and side effects are mocked.
function deviationDetail({ links = [], tasks = [TASK] } = {}) {
  const dialogs = [], opened = [], handlers = [];
  const modal = { open: true, classList: { add() {} } };
  const context = createContext({
    t, esc, deviationLinkLabel,
    siteId: SITE, modalVersion: 0, offline: false, navigator: { onLine: true },
    state: { tasks, diary: [], attachments: [] },
    $: selector => selector === '#modal' ? modal : null,
    moduleVisible: () => true,
    freshApi: {
      getDeviation: async id => ({ id, siteId: SITE, title: 'Synthetic deviation', deviationNo: 'DEV-04', links, impacts: [] }),
      listDeviationEvents: async () => [],
      listAttachments: async () => [],
      listAssignable: async () => [],
    },
    canReadDeviationRegistry: () => false,
    deviationWrite: () => false,
    todayResource: () => [],
    rememberTodayResource() {},
    coreData: () => [],
    coreFields: () => '',
    deviationCode: value => esc(value),
    deviationState: value => esc(value),
    coreDate: value => esc(value),
    deviationRegistrySection: () => '',
    deviationGovernance: () => '',
    showModal: (title, content) => dialogs.push({ title, content }),
    showDetail: id => opened.push(id),
    errorMessage: error => error.message,
    button: () => '',
    document: { addEventListener: (type, handler) => { if (type === 'click') handlers.push(handler); } },
  });
  runInContext([
    section('const coreDetailButton =', 'function progressBar('),
    section('async function showCoreDetail(', 'function showBookingDelete('),
  ].join('\n'), context);
  // Every handler is a closure; only the dispatched command runs. Stub the flat
  // references the command table evaluates at registration time.
  for (const [, name] of source.matchAll(/(?:async )?function (\w+)\(/g)) if (!(name in context)) context[name] = () => {};
  runInContext(section("document.addEventListener('click',", "document.addEventListener('submit',"), context);
  const references = () => dialogs.at(-1).content.slice(dialogs.at(-1).content.indexOf('data-detail-panel="refs"'));
  // Clicks the task link of the markup with the dataset its tag declares.
  const click = html => {
    const tag = /<button\b[^>]*data-command="detail"[^>]*>/.exec(html)?.[0];
    assert.ok(tag, 'a task button to click');
    const dataset = Object.fromEntries([...tag.matchAll(/\bdata-([a-z-]+)="([^"]*)"/g)]
      .map(([, key, value]) => [key.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase()), value]));
    const target = { dataset, closest: selector => selector === '[data-command]' ? target : null };
    for (const handler of handlers) handler({ target });
  };
  return { context, dialogs, opened, references, click };
}

test('a deviation linked to a task shows a navigable button with the canonical task label', async () => {
  const detail = deviationDetail({ links: [{ entityType: 'task', entityId: TASK_ID }] });
  await detail.context.showCoreDetail('deviations', 'deviation-1');
  assert.equal(detail.dialogs.length, 2);
  assert.equal(detail.dialogs.at(-1).title, 'Synthetic deviation');
  const references = detail.references();
  assert.ok(references.includes(`<li data-entity-type="task" data-entity-id="${TASK_ID}">${t('tasks')}: `
    + `<button type="button" data-command="detail" data-id="${TASK_ID}">${TASK_LABEL}</button></li>`));
  // The label names the task by title and WBS: the identifier stays in the attributes.
  const button = /<button type="button" data-command="detail" data-id="([^"]+)">([^<]*)<\/button>/.exec(references);
  assert.equal(button[1], TASK_ID);
  assert.equal(button[2], TASK_LABEL);
  assert.equal(button[2].includes(TASK_ID), false);
  // The button opens that task through the command the task rows already use.
  detail.click(references);
  assert.deepEqual(detail.opened, [TASK_ID]);
});

test('a deviation without a linked task shows no link and no placeholder', async () => {
  for (const links of [[], [{ entityType: 'site_progress_item', entityId: ITEM_ID }]]) {
    const detail = deviationDetail({ links });
    await detail.context.showCoreDetail('deviations', 'deviation-1');
    const references = detail.references();
    assert.equal(/<button/.test(references), false, JSON.stringify(links));
    assert.equal(/data-command="detail"/.test(references), false, JSON.stringify(links));
    assert.equal(/data-entity-type="task"/.test(references), false, JSON.stringify(links));
    if (links.length) {
      // A reference of another kind keeps its plain text.
      assert.ok(references.includes(`<li data-entity-type="site_progress_item" data-entity-id="${ITEM_ID}">`
        + `${t('coreProgressItem')}: 33333333…3333</li>`));
    } else {
      assert.ok(references.includes(`<p>${t('coreNoReferences')}</p>`));
      assert.equal(/<li/.test(references), false);
    }
  }
});

test('a task reference whose record is not loaded stays plain text', async () => {
  const detail = deviationDetail({ links: [{ entityType: 'task', entityId: UNKNOWN_TASK_ID }], tasks: [] });
  await detail.context.showCoreDetail('deviations', 'deviation-1');
  const references = detail.references();
  assert.ok(references.includes(`<li data-entity-type="task" data-entity-id="${UNKNOWN_TASK_ID}">${t('tasks')}: 22222222…2222</li>`));
  assert.equal(/<button|data-command="detail"/.test(references), false);
  assert.equal(references.split(UNKNOWN_TASK_ID).length - 1, 1);
});

// Runs the real ITP list with a synthetic site: the reads are mocked, the
// markup and the reference context are the real ones.
function itpList({ pointsCached = false } = {}) {
  const renders = [], pending = [];
  const main = {
    innerHTML: '', busy: null,
    setAttribute(name, value) { if (name === 'aria-busy') this.busy = value; },
    removeAttribute(name) { if (name === 'aria-busy') this.busy = null; },
    insertAdjacentHTML(_position, html) { this.innerHTML += html; },
  };
  const list = { innerHTML: '' };
  const points = [{
    id: 'itp-1', siteId: SITE, code: 'ITP-001', type: 'hold', title: 'Synthetic ITP point',
    siteProgressItemId: ITEM_ID, status: 'planned', version: 1, createdAt: '2026-02-01T08:00:00.000Z',
    events: [], wirs: [],
  }];
  const itpCache = new Map(), itpReferenceCache = new Map();
  const context = createContext({
    t, esc, language: 'it', itpCanWrite, itpFiltersMarkup, itpListMarkup, itpErrorMessage,
    view: 'itp', siteId: SITE, session: { user: { id: USER } }, offline: false, navigator: { onLine: true },
    role: () => 'viewer', moduleVisible: () => true,
    button: () => '', heading: () => '', empty: key => t(key),
    $: selector => selector === '#main' ? main : selector === '#itp-list' ? list : null,
    itpFilters: { status: '', type: '' }, itpCache, itpReferenceCache,
    loadItpPoints: (selected, filters) => {
      const loading = (async () => { itpCache.set(context.itpCacheKey(USER, selected, filters), points); })();
      pending.push(loading);
      return loading;
    },
    loadItpReferences: selected => {
      const loading = (async () => {
        itpReferenceCache.set(`${USER}:${selected}`, {
          progressItems: [{ id: ITEM_ID, description: 'Synthetic activity', wbsCode: 'WBS-01' }],
          progressSelectable: true,
        });
      })();
      pending.push(loading);
      return loading;
    },
    render: () => renders.push(1),
  });
  runInContext([
    section('function itpViewContext(', 'async function loadItpReferences('),
    section('function renderItp()', 'async function showItpCreate('),
  ].join('\n'), context);
  if (pointsCached) itpCache.set(context.itpCacheKey(USER, SITE, { status: '', type: '' }), points);
  return {
    renderItp: () => context.renderItp(), main, list, renders,
    settled: async () => {
      await Promise.allSettled(pending);
      await new Promise(resolve => setImmediate(resolve));
    },
  };
}

test('the ITP list names the linked activity once its references are available', async () => {
  // The activity label needs the linked item: whether the points are already
  // cached or still loading, the list never paints an identifier for it.
  for (const pointsCached of [false, true]) {
    const view = itpList({ pointsCached });
    view.renderItp();
    assert.equal(view.list.innerHTML, `<p role="status">${t('loading')}</p>`, `pointsCached=${pointsCached}`);
    assert.equal(view.main.busy, 'true');
    await view.settled();
    assert.equal(view.renders.length, 1);
    view.renderItp();
    assert.equal(view.main.busy, null);
    const html = view.list.innerHTML;
    assert.match(html, new RegExp(`data-progress-item-id="${ITEM_ID}">Synthetic activity · WBS-01</span>`));
    assert.equal(html.includes('33333333…3333'), false);
    assert.equal(html.includes('<p role="status">'), false);
  }
});
