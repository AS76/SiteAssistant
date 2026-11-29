import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createContext, runInContext } from 'node:vm';
import { createApi } from '../app/api.mjs';
import * as domain from '../app/domain.mjs';
import { messages } from '../app/i18n.mjs';

const source = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
function fragment(start, end) {
  const from = source.indexOf(start), to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, start);
  return source.slice(from, to);
}

const siteId = 'synthetic-site', inspectionId = 'synthetic-inspection', findingId = 'synthetic-finding';
const asset = { id: 'synthetic-asset', name: 'Synthetic asset', status: 'never' };
const items = [
  { item_code: 'positive', label: 'First <check>', result: 'ok' },
  { item_code: 'caution', label: 'Second & check', result: 'not_verified' },
  { item_code: 'failed', label: 'Third check', result: 'not_ok' },
];
const inspection = { id: inspectionId, performed_on: '2026-11-26', outcome: 'pass_with_notes', mode: 'internal' };
const finding = (fields = {}) => ({
  id: findingId, site_id: siteId, inspection_id: inspectionId, item_code: 'caution',
  item: { code: 'caution', label: 'Second & check', result: 'not_verified' },
  kind: 'observation', severity: 'medium', status: 'open', revision: 1,
  description: 'Synthetic finding', stop_work_declared: false, ...fields,
});
const linkedFinding = finding({
  kind: 'immediate_danger', severity: 'high', status: 'reopened', stop_work_declared: true,
  item: { code: 'caution', label: '<img src=x>', result: 'not_verified' },
  description: '<script>synthetic</script>',
  task: { id: 'task', title: '<Task>', status: 'in_progress', kind: 'corrective', due_date: '2026-12-01' },
  deviation: { id: 'deviation', deviation_no: 'DEV<&', title: '<Deviation>', status: 'open' },
  hse_event: { id: 'event', event_no: 'HSE<&', type: 'near_miss', severity: 'high', occurred_on: '2026-11-26' },
});
const findingsPath = `/api/hse/findings?siteId=${siteId}&inspectionId=${inspectionId}`;
const revision = { id: 'next-revision', revision: 2, supersedes_id: findingId };
const audit = [
  { id: 'a', action: 'create', at: '2026-11-26T08:00:00Z', actor: '<Actor>',
    entity_id: findingId, changes: JSON.stringify({ status: 'open', supersedes_id: 'previous', note: '<first note>' }) },
  { id: 'b', action: 'update', at: '2026-11-26T08:00:00Z', actor: 'Synthetic actor',
    entity_id: findingId, changes: JSON.stringify({ status: { from: 'open', to: 'corrected' }, note: '<second note>' }) },
];

function formFromHtml(html) {
  const [tag, id] = html.match(/<form id="([^"]+)"[^>]*>/);
  const dataset = Object.fromEntries([...tag.matchAll(/data-([\w-]+)="([^"]*)"/g)]
    .map(([, key, value]) => [key.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase()), value]));
  const elements = {}, selectors = {}, dateErrors = {};
  const control = (attrs, value) => {
    const name = attrs.match(/\bname="([^"]+)"/)[1];
    const id = attrs.match(/\bid="([^"]+)"/)?.[1];
    const date = attrs.includes('data-date-input');
    if (date) dateErrors[`#${id}-error`] = { textContent: '' };
    elements[name] = { id, name, value, date, required: /\brequired\b/.test(attrs), checked: false,
      focus() { this.focused = true; }, setCustomValidity() {}, setAttribute() {}, removeAttribute() {} };
  };
  for (const [, attrs, options] of html.matchAll(/<select([^>]*)>([\s\S]*?)<\/select>/g)) {
    const match = options.match(/<option value="([^"]*)" selected>/) ?? options.match(/<option value="([^"]*)"/);
    control(attrs, match[1]);
  }
  for (const [, attrs, value] of html.matchAll(/<textarea([^>]*)>([\s\S]*?)<\/textarea>/g)) control(attrs, value);
  for (const [, attrs] of html.matchAll(/<input([^>]*)>/g)) control(attrs, attrs.match(/\bvalue="([^"]*)"/)?.[1] ?? '');
  const error = { hidden: true, textContent: '', focus() {} }, submit = { disabled: false };
  const task = { hidden: true, disabled: true }, event = { hidden: true, disabled: true };
  Object.assign(selectors, { '.form-error': error, '[type=submit]': submit, '[data-finding-task]': task, '[data-finding-event]': event });
  let onChange;
  return { id, dataset, elements, dateErrors, error, submit, task, event,
    addEventListener(type, fn) { if (type === 'change') onChange = fn; },
    change(name, value) {
      elements[name][typeof value === 'boolean' ? 'checked' : 'value'] = value;
      onChange?.();
    },
    enabled(name) {
      if (['taskTitle', 'executor', 'verifier', 'dueDate'].includes(name)) return !task.disabled;
      if (['stopWorkDeclared', 'eventType', 'eventSeverity', 'occurredOn', 'location', 'measures'].includes(name)) return !event.disabled;
      return true;
    },
    querySelector: selector => selectors[selector],
    querySelectorAll(selector) {
      return selector === '[data-date-input]:enabled' ? Object.values(elements).filter(input => input.date && this.enabled(input.name)) : [];
    },
    reportValidity() { return true; },
  };
}

function ui({ role = 'editor', language = 'en', rows = [], respond } = {}) {
  const main = { innerHTML: '', insertAdjacentHTML(_where, html) { this.innerHTML += html; }, setAttribute() {} };
  const requests = [], dialogs = [], notifications = [], listeners = {}, missingKeys = [];
  let form, closed = 0;
  const api = createApi({ baseUrl: 'https://api.example.invalid', fresh: true, fetchImpl: async (url, options) => {
    const path = new URL(url).pathname + new URL(url).search;
    const request = { path, options };
    requests.push(request);
    const response = await respond?.(request);
    if (response) return response;
    if (path.includes('/inspection-templates')) return Response.json({ templates: [] });
    if (path.includes('/inspections?')) return Response.json([inspection]);
    if (path.endsWith(`/inspections/${inspectionId}`)) return Response.json({ ...inspection, items, asset: { id: asset.id } });
    if (path === findingsPath) return Response.json(rows);
    if (path === '/api/hse/findings' && options.method === 'POST') {
      const input = JSON.parse(options.body);
      const created = finding({ description: input.description, item_code: input.itemCode, kind: input.kind, severity: input.severity });
      rows = [...rows, created];
      return Response.json(created, { status: 201 });
    }
    if (path.endsWith('/status') && options.method === 'PATCH') {
      const { to } = JSON.parse(options.body);
      const original = rows[0];
      const updated = { ...original, status: to };
      if (to === 'reopened') {
        const successor = { ...original, ...revision, status: 'open' };
        rows = [updated, successor];
        return Response.json(successor);
      }
      rows = [updated];
      return Response.json(updated);
    }
    if (path.endsWith('/history')) return Response.json({ finding: rows[0], history: audit });
    throw new Error(`Unexpected request ${path}`);
  } });
  const context = createContext({
    ...domain, messages, language, siteId, view: 'hse', hseView: 'inspections', session: { user: { id: 'synthetic-user' } },
    coreCache: new Map([[siteId, new Map([['hseAssets', { data: [asset] }]])]]), moduleResources: { hse: ['hseAssets'] },
    api, freshApi: api, permissions: () => domain.corePermissions(role), offline: false, navigator: { onLine: true },
    state: { tasks: [], attachments: [] }, crypto: globalThis.crypto, modalVersion: 0,
    t(key) { if (!Object.hasOwn(messages[language], key)) missingKeys.push(key); return messages[language][key] ?? key; },
    $: selector => selector === '#main' ? main : selector === `#${form?.id}` ? form : form?.dateErrors[selector],
    document: { addEventListener(type, callback) { listeners[type] = callback; } },
    render: () => { main.innerHTML = run('renderHseAssetDetail()'); },
    showModal(title, html) {
      context.modalVersion++;
      dialogs.push({ title, html });
      form = html.includes('<form') ? formFromHtml(html) : null;
    },
    closeModal() { context.modalVersion++; closed++; },
    toast: message => notifications.push(message),
    FormData: class {
      constructor(target) {
        return Object.values(target.elements).filter(input => target.enabled(input.name)).map(input => [input.name, input.value]);
      }
    },
  });
  // The production renderers, form code, cache and delegated handlers run against synthetic controls.
  for (const [, name] of source.matchAll(/(?:async )?function (\w+)\(/g)) if (!(name in context)) context[name] = () => {};
  const run = script => runInContext(script, context);
  for (const [start, end] of [
    ['const esc =', 'let session ='], ['const dateLabel =', 'function timeZoneForSite('],
    ['const paths =', 'const badge ='], ['const button =', 'function toast('],
    ['const errorKeys =', 'function clearSession('], ['function rememberTask(', 'function heading('],
    ['function coreResource(', 'function progressBar('],
    ['function renderHseViewToggle()', 'function renderHse()'], ['function field(', 'function showPasswordForm()'],
    ["document.addEventListener('click',", "document.addEventListener('submit',"],
    ["document.addEventListener('submit',", "$('#modal').addEventListener('cancel'"],
  ]) run(fragment(start, end));
  const click = (command, extra = {}) => listeners.click({ target: { closest: () => ({ dataset: { command, ...extra } }) } });
  const settle = async () => {
    for (let turn = 0; turn < 8; turn++) {
      const pending = [...context.coreCache.get(siteId).values()].filter(entry => entry.pending).map(entry => entry.promise);
      if (!pending.length) return;
      await Promise.all(pending);
    }
    assert.fail('Resource cache did not settle');
  };
  return {
    context, api, requests, dialogs, notifications, missingKeys, click, settle,
    get html() { return main.innerHTML; }, get form() { return form; }, get closed() { return closed; },
    get modal() { return dialogs.at(-1)?.html ?? ''; }, get writes() { return requests.filter(request => request.options.method); },
    async detail() { run(`openHseAssetDetail('${asset.id}')`); await settle(); },
    toggle() { click('hse-inspection-toggle', { id: inspectionId }); },
    async expand() { await this.detail(); this.toggle(); await settle(); },
    newFinding() { click('hse-finding-new', { id: inspectionId }); },
    changeStatus(to) { click('hse-finding-status', { id: findingId, inspectionId, to }); },
    date(name, iso) { form.change(name, domain.formatDateInput(iso, language)); },
    save() { return listeners.submit({ target: form, preventDefault() {} }); },
    history() { click('hse-finding-history', { id: findingId }); return new Promise(resolve => setImmediate(resolve)); },
  };
}

test('findings load lazily when expanded and render escaped summaries and both revisions', async () => {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const screen = ui({ rows: [linkedFinding], respond: ({ path }) => path === findingsPath ? pending : null });
  await screen.detail();
  assert.ok(!screen.requests.some(({ path }) => path === findingsPath));
  screen.toggle();
  assert.match(screen.html, /<p role="status">Loading findings…<\/p>/);
  release(Response.json([linkedFinding, finding(revision)]));
  await screen.settle();
  for (const value of [
    '&lt;img src=x&gt;', 'Immediate danger', 'Severity · High', 'Reopened', '&lt;script&gt;synthetic&lt;/script&gt;',
    'Linked task', '&lt;Task&gt; · Corrective · In progress · 01 Dec 2026', 'DEV&lt;&amp; · &lt;Deviation&gt; · Open',
    'HSE&lt;&amp; · Near misses · High · 26 Nov 2026', 'Stop-work declared', 'Revision 1', 'Revision 2', 'Supersedes revision 1',
  ]) assert.ok(screen.html.includes(value), value);
  assert.doesNotMatch(screen.html, /<img src=x>|<script>|<Task>|<Deviation>/);
  assert.equal(screen.requests.filter(({ path }) => path === findingsPath).length, 1);
  screen.toggle();
  assert.doesNotMatch(screen.html, /hse-finding-card/);
  screen.toggle();
  assert.equal(screen.requests.filter(({ path }) => path === findingsPath).length, 1);
  assert.deepEqual(screen.missingKeys, []);
});

test('findings errors leave the snapshot intact and creation waits for the inspection detail', async () => {
  let release;
  const detail = new Promise(resolve => { release = resolve; });
  const screen = ui({ respond: ({ path }) => path.endsWith(`/inspections/${inspectionId}`) ? detail
    : path === findingsPath ? Response.json({ error: 'Synthetic error' }, { status: 500 }) : null });
  const opening = screen.detail();
  screen.toggle();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(screen.html, /<p role="alert">Could not load findings\.<\/p>/);
  assert.doesNotMatch(screen.html, /data-command="hse-finding-new"/);
  release(Response.json({ ...inspection, items, asset }));
  await opening;
  assert.match(screen.html, /<p role="alert">Could not load findings\.<\/p>/);
  assert.match(screen.html, /First &lt;check&gt;/);
  assert.match(screen.html, /data-command="hse-finding-new"/);
  assert.deepEqual(screen.missingKeys, []);
});

test('create defaults to the first failed or unverified item and supports observations on positive items', async () => {
  const screen = ui();
  await screen.expand();
  assert.ok(screen.html.includes(messages.en.hseFindingsEmpty));
  screen.newFinding();
  assert.equal(screen.form.elements.itemCode.value, 'caution');
  assert.ok(screen.modal.includes(`value="positive">First &lt;check&gt; · ${messages.en.inspectionItemResult_ok}`));
  assert.match(screen.modal, /name="description"[^>]*required[^>]*maxlength="2000"/);
  screen.form.change('itemCode', 'positive');
  screen.form.change('description', '  Positive observation  ');
  await screen.save();
  await screen.settle();
  const [request] = screen.writes;
  assert.equal(request.path, '/api/hse/findings');
  assert.equal(request.options.method, 'POST');
  assert.match(request.options.headers['Idempotency-Key'], /^[0-9a-f-]{36}$/);
  assert.deepEqual(JSON.parse(request.options.body), { siteId, inspectionId, itemCode: 'positive',
    kind: 'observation', severity: 'low', description: 'Positive observation' });
  assert.match(screen.html, /aria-expanded="true"/);
  assert.match(screen.html, /Positive observation/);
  assert.equal(screen.requests.filter(({ path }) => path === findingsPath).length, 2);
  assert.equal(screen.closed, 1);
  assert.deepEqual(screen.notifications, [messages.en.hseFindingSaved]);
  assert.deepEqual(screen.missingKeys, []);
});

test('corrective task requires executor, verifier and due date and defaults the title to the description', async () => {
  const screen = ui({ language: 'it' });
  await screen.expand();
  screen.newFinding();
  assert.equal(screen.form.task.hidden, true);
  screen.form.change('addTask', true);
  assert.equal(screen.form.task.disabled, false);
  screen.form.change('description', '  Synthetic repair  ');
  await screen.save();
  assert.equal(screen.form.error.textContent, messages.it.hseFindingTaskPeopleRequired);
  screen.form.change('executor', '  Synthetic executor ');
  screen.form.change('verifier', 'Synthetic verifier');
  await screen.save();
  assert.ok(screen.form.dateErrors['#field-dueDate-error'].textContent);
  assert.equal(screen.writes.length, 0);
  screen.date('dueDate', '2026-12-01');
  await screen.save();
  await screen.settle();
  assert.deepEqual(JSON.parse(screen.writes[0].options.body), {
    siteId, inspectionId, itemCode: 'caution', kind: 'observation', severity: 'low', description: 'Synthetic repair',
    task: { title: 'Synthetic repair', executor: 'Synthetic executor', verifier: 'Synthetic verifier', dueDate: '2026-12-01' },
  });
  assert.deepEqual(screen.missingKeys, []);
});

test('immediate danger requires stop-work and event fields and sends the event with the declaration', async () => {
  const screen = ui();
  await screen.expand();
  screen.newFinding();
  screen.form.change('description', 'Synthetic immediate danger');
  screen.form.change('kind', 'immediate_danger');
  assert.equal(screen.form.event.hidden, false);
  await screen.save();
  assert.equal(screen.form.error.textContent, messages.en.hseFindingStopWorkRequired);
  screen.form.change('stopWorkDeclared', true);
  await screen.save();
  assert.equal(screen.form.error.textContent, messages.en.hseFindingEventRequired);
  screen.form.change('eventType', 'near_miss');
  screen.form.change('eventSeverity', 'high');
  await screen.save();
  assert.ok(screen.form.dateErrors['#field-occurredOn-error'].textContent);
  assert.equal(screen.writes.length, 0);
  screen.date('occurredOn', '2026-11-26');
  screen.form.change('location', 'Synthetic work area');
  screen.form.change('measures', '  Stopped the work  ');
  await screen.save();
  await screen.settle();
  assert.deepEqual(JSON.parse(screen.writes[0].options.body), {
    siteId, inspectionId, itemCode: 'caution', kind: 'immediate_danger', severity: 'low', description: 'Synthetic immediate danger',
    stopWorkDeclared: true, hseEvent: { type: 'near_miss', severity: 'high', occurredOn: '2026-11-26',
      location: 'Synthetic work area', measures: 'Stopped the work' },
  });
  assert.deepEqual(screen.missingKeys, []);
});

test('creating a finding refreshes its corrective task and invalidates the HSE register', async t => {
  const task = { ...linkedFinding.task, site_id: siteId, executor: 'Synthetic executor', verifier: 'Synthetic verifier' };
  const created = finding({ kind: 'immediate_danger', stop_work_declared: true, task: linkedFinding.task,
    hse_event: linkedFinding.hse_event });
  const taskPath = `/api/tasks/${task.id}`;
  const taskListPath = `/api/tasks?limit=200&offset=0&siteId=${siteId}`;
  const failed = () => Response.json({ error: 'Synthetic error' }, { status: 500 });
  for (const refresh of ['detail', 'list fallback', 'unavailable']) {
    await t.test(refresh, async () => {
      let saved = false, releaseDetail;
      const detail = new Promise(resolve => { releaseDetail = resolve; });
      const screen = ui({ respond: ({ path, options }) => {
        if (path === '/api/hse/findings' && options.method === 'POST') {
          saved = true;
          return Response.json(created, { status: 201 });
        }
        if (path === findingsPath && saved) return Response.json([created]);
        if (path === taskPath) return detail;
        if (path === taskListPath) return refresh === 'list fallback' ? Response.json([task]) : failed();
      } });
      const cache = screen.context.coreCache.get(siteId);
      cache.set('hse', { data: [] });
      cache.set('progress', { data: [] });
      const otherTask = { id: 'other-task', localOnly: true };
      screen.context.state.tasks.push(otherTask);
      if (refresh === 'list fallback') screen.context.state.tasks.push({ id: task.id, status: 'open' });
      await screen.expand();
      screen.newFinding();
      screen.form.change('description', created.description);
      screen.form.change('kind', created.kind);
      screen.form.change('stopWorkDeclared', true);
      screen.form.change('eventType', created.hse_event.type);
      screen.form.change('eventSeverity', created.hse_event.severity);
      screen.date('occurredOn', created.hse_event.occurred_on);
      screen.form.change('addTask', true);
      screen.form.change('executor', task.executor);
      screen.form.change('verifier', task.verifier);
      screen.date('dueDate', task.due_date);

      const saving = screen.save();
      await new Promise(resolve => setImmediate(resolve));
      const closedBeforeRefresh = screen.closed;
      releaseDetail(refresh === 'detail' ? Response.json(task) : failed());
      await saving;
      await screen.settle();

      assert.equal(closedBeforeRefresh, 1);
      assert.deepEqual(screen.notifications, [messages.en.hseFindingSaved]);
      assert.match(screen.html, /Synthetic finding/);
      assert.equal(cache.has('hse'), false);
      const taskRequests = screen.requests.filter(({ path }) => path.startsWith('/api/tasks')).map(({ path }) => path);
      assert.deepEqual(taskRequests, refresh === 'detail' ? [taskPath] : [taskPath, taskListPath]);
      const [unchanged, corrective, ...extra] = screen.context.state.tasks;
      assert.equal(unchanged, otherTask);
      assert.equal(extra.length, 0);
      if (refresh === 'unavailable') assert.equal(corrective, undefined);
      else {
        assert.equal(corrective.id, task.id);
        assert.equal(corrective.siteId, siteId);
        assert.equal(corrective.assignee, task.executor);
        assert.equal(corrective.status, task.status);
        assert.equal(cache.has('progress'), false);
      }
    });
  }
});

test('offline writes are blocked and failed create retries use the same key and show localized errors', async () => {
  let attempts = 0;
  const screen = ui({ language: 'it', respond: ({ options }) => options.method === 'POST' && attempts++ === 0
    ? Response.json({ error: 'Synthetic error', code: 'FINDING_ITEM_RESULT_INVALID' }, { status: 400 }) : null });
  await screen.expand();
  screen.context.offline = true;
  screen.newFinding();
  assert.deepEqual(screen.notifications, [messages.it.hseInspectionOffline]);
  assert.equal(screen.form, undefined);
  screen.context.offline = false;
  screen.newFinding();
  screen.form.change('description', 'Synthetic follow-up');
  screen.context.navigator.onLine = false;
  await screen.save();
  assert.equal(screen.writes.length, 0);
  assert.equal(screen.form.error.textContent, messages.it.hseInspectionOffline);
  screen.context.navigator.onLine = true;
  await screen.save();
  assert.equal(screen.closed, 0);
  assert.equal(screen.form.error.textContent, messages.it.hseFindingItemResultInvalid);
  await screen.save();
  await screen.settle();
  assert.equal(screen.writes.length, 2);
  assert.equal(screen.writes[0].options.headers['Idempotency-Key'], screen.writes[1].options.headers['Idempotency-Key']);
  assert.equal(screen.closed, 1);
  assert.deepEqual(screen.missingKeys, []);
});

test('status actions follow the current status and permissions', async () => {
  const expected = {
    owner: [['actioned', 'corrected'], ['corrected'], ['verified'], ['closed'], ['reopened'], []],
    editor: [['actioned', 'corrected'], ['corrected'], [], [], ['reopened'], []],
    verifier: [[], [], ['verified'], ['closed'], [], []],
    demo_user: [['actioned', 'corrected'], ['corrected'], ['verified'], ['closed'], ['reopened'], []],
  };
  for (const [role, actions] of Object.entries(expected)) {
    const rows = domain.FINDING_STATUSES.map(status => finding({ id: status, status }));
    const screen = ui({ role, rows });
    await screen.expand();
    assert.equal(screen.html.includes('data-command="hse-finding-new"'), role !== 'verifier');
    const cards = screen.html.split('<article class="hse-finding-card">').slice(1);
    assert.deepEqual(cards.map(card => [...card.matchAll(/data-to="([^"]+)"/g)].map(match => match[1])), actions, role);
    assert.ok(cards.every(card => card.includes('data-command="hse-finding-history"')));
    assert.deepEqual(screen.missingKeys, []);
  }
});

test('status forms enforce notes, patch the finding and refresh the expanded inspection', async () => {
  const transitions = [
    ['open', 'actioned', 'editor', false], ['open', 'corrected', 'editor', true],
    ['corrected', 'verified', 'verifier', true], ['verified', 'closed', 'owner', false],
    ['closed', 'reopened', 'demo_user', true],
  ];
  for (const [status, to, role, requiresNote] of transitions) {
    const screen = ui({ role, rows: [finding({ status })] });
    await screen.expand();
    screen.changeStatus(status);
    assert.equal(screen.dialogs.length, 0);
    screen.changeStatus(to);
    assert.equal(screen.form.id, 'hse-finding-status-form');
    assert.equal(screen.form.dataset.id, findingId);
    assert.equal(screen.form.dataset.to, to);
    assert.equal(screen.form.elements.note.required, requiresNote);
    if (requiresNote) {
      screen.form.change('note', '   ');
      await screen.save();
      assert.equal(screen.form.error.textContent, messages.en.hseFindingNoteRequired);
      assert.equal(screen.writes.length, 0);
      screen.form.change('note', '  Synthetic status note  ');
    }
    await screen.save();
    await screen.settle();
    const [request] = screen.writes;
    assert.equal(request.path, `/api/hse/findings/${findingId}/status`);
    assert.equal(request.options.method, 'PATCH');
    assert.deepEqual(JSON.parse(request.options.body), { to, note: requiresNote ? 'Synthetic status note' : '' });
    assert.equal(screen.requests.filter(({ path }) => path === findingsPath).length, 2);
    assert.match(screen.html, /aria-expanded="true"/);
    assert.ok(screen.html.includes(messages.en[domain.findingStatusLabelKey(to)]));
    if (to === 'reopened') assert.match(screen.html, /Revision 1[\s\S]*Revision 2 · Supersedes revision 1/);
    assert.equal(screen.closed, 1);
    assert.deepEqual(screen.notifications, [messages.en.hseFindingStatusSaved]);
    assert.deepEqual(screen.missingKeys, []);
  }
});

test('status writes require connectivity and display the server verification restriction', async () => {
  const screen = ui({ role: 'verifier', rows: [finding({ status: 'corrected' })], respond: ({ options }) => options.method
    ? Response.json({ error: messages.en.hseFindingIndependentVerification, code: 'INVALID_TRANSITION' }, { status: 409 }) : null });
  await screen.expand();
  screen.context.navigator.onLine = false;
  screen.changeStatus('verified');
  assert.deepEqual(screen.notifications, [messages.en.hseInspectionOffline]);
  assert.equal(screen.dialogs.length, 0);
  screen.context.navigator.onLine = true;
  screen.changeStatus('verified');
  screen.context.offline = true;
  screen.form.change('note', 'Synthetic verification');
  await screen.save();
  assert.equal(screen.form.error.textContent, messages.en.hseInspectionOffline);
  assert.equal(screen.writes.length, 0);
  screen.context.offline = false;
  await screen.save();
  assert.equal(screen.form.error.textContent, messages.en.hseFindingIndependentVerification);
  assert.equal(screen.closed, 0);
  assert.deepEqual(screen.missingKeys, []);
});

test('history renders the ordered API events with escaped actor and notes', async () => {
  const screen = ui({ role: 'verifier', rows: [finding()] });
  await screen.expand();
  const history = screen.history();
  assert.match(screen.modal, /role="status">Loading history…/);
  await history;
  assert.equal(screen.dialogs.at(-1).title, messages.en.hseFindingHistory);
  assert.match(screen.modal, /Created · Open[\s\S]*&lt;Actor&gt;[\s\S]*&lt;first note&gt;[\s\S]*Open → Corrected[\s\S]*Synthetic actor[\s\S]*&lt;second note&gt;/);
  assert.equal((screen.modal.match(/<time datetime="2026-11-26T08:00:00Z">/g) ?? []).length, 2);
  assert.doesNotMatch(screen.modal, /<Actor>|<first note>|<second note>|<form/);
  assert.deepEqual(screen.missingKeys, []);
});

test('failed history loads show an alert without disturbing the findings list', async () => {
  const screen = ui({ rows: [finding()], respond: ({ path }) => path.endsWith('/history')
    ? Response.json({ error: 'Synthetic error' }, { status: 500 }) : null });
  await screen.expand();
  const list = screen.html;
  await screen.history();
  assert.match(screen.modal, /role="alert">Could not load finding history\./);
  assert.equal(screen.html, list);
  assert.deepEqual(screen.missingKeys, []);
});

test('the API maps nested finding summaries and audit snapshots to camelCase', async () => {
  const screen = ui({ rows: [linkedFinding] });
  const [row] = await screen.api.listFindings({ siteId, inspectionId });
  const { finding: fromHistory, history } = await screen.api.findingHistory(findingId);
  assert.deepEqual(row, fromHistory);
  assert.equal(row.inspectionId, inspectionId);
  assert.equal(row.stopWorkDeclared, true);
  assert.deepEqual(row.item, linkedFinding.item);
  assert.equal(row.task.dueDate, linkedFinding.task.due_date);
  assert.equal(row.deviation.deviationNo, linkedFinding.deviation.deviation_no);
  assert.equal(row.hseEvent.eventNo, linkedFinding.hse_event.event_no);
  assert.equal(row.hseEvent.occurredOn, linkedFinding.hse_event.occurred_on);
  assert.ok(!('hse_event' in row));
  assert.equal(history[0].entityId, findingId);
  assert.deepEqual(history[0].changes, { status: 'open', supersedesId: 'previous', note: '<first note>' });
  assert.deepEqual(history[1].changes.status, { from: 'open', to: 'corrected' });
  assert.ok(screen.requests.every(({ options }) => !options.method && options.cache === 'reload'));
});

test('finding label helpers and UI resolve in both languages without missing-key fallback', async () => {
  const keys = language => Object.keys(messages[language]).filter(key => /^(hseFindings?|findingKind_|findingStatus_)/.test(key)).sort();
  assert.deepEqual(keys('it'), keys('en'));
  for (const [helper, values] of [
    [domain.findingKindLabelKey, domain.FINDING_KINDS],
    [domain.findingStatusLabelKey, domain.FINDING_STATUSES],
    [domain.findingSeverityLabelKey, domain.HSE_SEVERITIES],
  ]) {
    for (const value of values) {
      const key = helper(value);
      assert.notEqual(key, 'coreUnknown');
      for (const language of ['it', 'en']) assert.ok(messages[language][key], `${language}: ${key}`);
    }
    for (const unknown of [null, undefined, '__proto__', 'unknown']) assert.equal(helper(unknown), 'coreUnknown');
  }
  for (const language of ['it', 'en']) {
    assert.ok(keys(language).every(key => messages[language][key]));
    const screen = ui({ language, rows: [linkedFinding] });
    await screen.expand();
    screen.newFinding();
    assert.ok(screen.html.includes(messages[language].hseFindings));
    assert.ok(screen.modal.includes(messages[language].hseFindingAddTask));
    await screen.history();
    assert.ok(screen.modal.includes(messages[language].findingStatus_corrected));
    assert.deepEqual(screen.missingKeys, []);
  }
});
