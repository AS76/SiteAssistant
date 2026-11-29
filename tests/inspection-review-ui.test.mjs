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

const siteId = 'synthetic-site', inspectionId = 'synthetic-inspection', userId = 'synthetic-user';
const asset = { id: 'synthetic-asset', name: 'Synthetic asset', status: 'never' };
const inspection = (fields = {}) => ({
  id: inspectionId, asset_id: asset.id, site_id: siteId, performed_on: '2026-11-26', mode: 'internal',
  outcome: 'pass', status: 'submitted', revision: 1, submitted_by_id: 'synthetic-submitter',
  created_at: '2026-11-26T08:00:00Z', items: [], ...fields,
});
const inspectionsPath = '/api/hse/inspections';
const listPath = `${inspectionsPath}?siteId=${siteId}&assetId=${asset.id}`;
const detailPath = `${inspectionsPath}/${inspectionId}`;
const statusPath = `${detailPath}/status`, historyPath = `${detailPath}/history`;
const auditAt = '2026-11-26T08:00:00Z';
const event = (id, action, actor, changes, at = auditAt) => ({
  id, action, actor, at, entity_type: 'hse_inspection', entity_id: inspectionId, changes: JSON.stringify(changes),
});

function statusForm(html) {
  const [tag, id] = html.match(/<form id="([^"]+)"[^>]*>/);
  const dataset = Object.fromEntries([...tag.matchAll(/data-([\w-]+)="([^"]*)"/g)].map(([, key, value]) => [key, value]));
  const [, noteAttrs] = html.match(/<textarea([^>]*)>/);
  const note = { value: '', required: /\brequired\b/.test(noteAttrs) };
  const error = { hidden: true, textContent: '', focus() {} }, submit = { disabled: false };
  return { id, dataset, elements: { note }, error, submit, reportValidity: () => true,
    querySelector: selector => ({ '.form-error': error, '[type=submit]': submit })[selector] };
}

function ui({ role = 'owner', language = 'en', rows = [inspection()], audit = [], respond } = {}) {
  const requests = [], dialogs = [], notifications = [], listeners = {}, missingKeys = [];
  let html = '', form, closed = 0;
  const api = createApi({ baseUrl: 'https://api.example.invalid', fresh: true, fetchImpl: async (url, options) => {
    const { pathname, search } = new URL(url);
    const path = pathname + search;
    const request = { path, options };
    requests.push(request);
    const override = await respond?.(request);
    if (override) return override;
    if (pathname === '/api/hse/inspection-templates') return Response.json({ templates: [] });
    if (pathname === '/api/hse/findings') return Response.json([]);
    if (path === listPath) return Response.json(rows);
    if (path === historyPath) return Response.json({ inspection: rows.find(row => row.id === inspectionId), history: audit });
    if (path === statusPath && options.method === 'PATCH') {
      const { to } = JSON.parse(options.body);
      const original = rows.find(row => row.id === inspectionId);
      if (to === 'reopened') {
        const successor = { ...original, id: 'synthetic-successor', status: 'submitted', revision: original.revision + 1,
          supersedes_id: original.id, submitted_by_id: userId, created_at: '2026-11-28T08:00:00Z' };
        rows = [successor, { ...original, status: to, superseded_by_id: successor.id }];
        return Response.json(successor);
      }
      const updated = { ...original, status: to };
      rows = rows.map(row => row === original ? updated : row);
      return Response.json(updated);
    }
    const row = rows.find(item => path === `${inspectionsPath}/${encodeURIComponent(item.id)}`);
    if (row) return Response.json(row);
    throw new Error(`Unexpected request ${path}`);
  } });
  const cache = new Map([['hseAssets', { data: [asset] }]]);
  const context = createContext({
    ...domain, messages, language, siteId, view: 'hse', session: { user: { id: userId } },
    coreCache: new Map([[siteId, cache]]), moduleResources: { hse: ['hseAssets'] },
    api, freshApi: api, permissions: () => domain.corePermissions(role), offline: false, navigator: { onLine: true },
    state: { attachments: [] }, modalVersion: 0,
    t(key) { if (!Object.hasOwn(messages[language], key)) missingKeys.push(key); return messages[language][key] ?? key; },
    $: selector => selector === `#${form?.id}` ? form : null,
    document: { addEventListener(type, callback) { listeners[type] = callback; } },
    render: () => { html = run('renderHseAssetDetail()'); },
    showModal(title, content) {
      context.modalVersion++;
      dialogs.push({ title, content });
      form = content.includes('<form') ? statusForm(content) : null;
    },
    closeModal() { context.modalVersion++; closed++; },
    toast: message => notifications.push(message),
  });
  for (const [, name] of source.matchAll(/(?:async )?function (\w+)\(/g)) if (!(name in context)) context[name] = () => {};
  const run = script => runInContext(script, context);
  for (const [start, end] of [
    ['const esc =', 'let session ='], ['const dateLabel =', 'function timeZoneForSite('],
    ['const paths =', 'const badge ='], ['const button =', 'function toast('],
    ['const errorKeys =', 'function clearSession('], ['function coreResource(', 'function progressBar('],
    ['function renderHseViewToggle()', 'function renderHse()'], ['function field(', 'function showPasswordForm()'],
    ["document.addEventListener('click',", "document.addEventListener('submit',"],
    ["document.addEventListener('submit',", "$('#modal').addEventListener('cancel'"],
  ]) run(fragment(start, end));
  const click = (command, data) => listeners.click({ target: { closest: () => ({ dataset: { command, ...data } }) } });
  const settle = async () => {
    for (let turn = 0; turn < 8; turn++) {
      const pending = [...cache.values()].filter(entry => entry.pending).map(entry => entry.promise);
      if (!pending.length) return;
      await Promise.all(pending);
    }
    assert.fail('Resource cache did not settle');
  };
  return {
    requests, dialogs, notifications, missingKeys, settle,
    get html() { return html; }, get form() { return form; }, get closed() { return closed; },
    get modal() { return dialogs.at(-1)?.content ?? ''; },
    get writes() { return requests.filter(request => request.options.method === 'PATCH'); },
    async open({ expand = false } = {}) {
      run(`openHseAssetDetail('${asset.id}')`);
      if (expand) click('hse-inspection-toggle', { id: inspectionId });
      await settle();
    },
    changeStatus(to) { click('hse-inspection-status', { id: inspectionId, to }); },
    save() { return listeners.submit({ target: form, preventDefault() {} }); },
    history() { click('hse-inspection-history', { id: inspectionId }); return new Promise(resolve => setImmediate(resolve)); },
    disconnect() { context.navigator.onLine = false; },
  };
}

const statuses = ['submitted', 'reviewed', 'closed', 'reopened'];
const roleTargets = {
  owner: ['reviewed', 'closed', 'reopened'], editor: ['reopened'], verifier: ['reviewed', 'closed'],
  viewer: [], demo_user: ['reviewed', 'closed', 'reopened'],
};

test('workflow labels and transitions match status, role and note requirements', () => {
  assert.deepEqual(domain.INSPECTION_WORKFLOW_STATUSES, statuses);
  const transitions = {
    submitted: { to: 'reviewed', requiresNote: true }, reviewed: { to: 'closed', requiresNote: false },
    closed: { to: 'reopened', requiresNote: true },
  };
  for (const status of statuses) {
    assert.equal(domain.inspectionWorkflowStatusLabelKey(status), `inspectionWorkflow_${status}`);
    for (const [role, targets] of Object.entries(roleTargets)) {
      const transition = transitions[status];
      assert.deepEqual(domain.inspectionStatusActions(status, domain.corePermissions(role)),
        transition && targets.includes(transition.to) ? [transition] : []);
    }
  }
  assert.equal(domain.inspectionWorkflowStatusLabelKey('__proto__'), 'coreUnknown');
  assert.deepEqual(domain.inspectionStatusActions('unknown', domain.corePermissions('owner')), []);
});

test('each displayed status has a badge beside the outcome and row metadata is escaped', async () => {
  for (const language of ['it', 'en']) {
    const rows = statuses.map((status, index) => inspection({ id: `synthetic-${status}`, status, revision: index + 1 }));
    rows.push(inspection({ id: 'synthetic-"-<row>', status: '<status>', revision: '<revision>', notes: '<notes>' }));
    const screen = ui({ rows, language });
    await screen.open();
    const labels = messages[language];
    const tones = { submitted: 'high', reviewed: 'closed', closed: 'closed', reopened: '' };
    for (const status of statuses) {
      assert.ok(screen.html.includes(`${labels.inspectionOutcome_pass}</span><span class="badge hse-inspection-workflow ${tones[status]}">${labels[`inspectionWorkflow_${status}`]}</span>`));
    }
    for (const value of ['synthetic-&quot;-&lt;row&gt;', '&lt;revision&gt;', '&lt;notes&gt;', labels.coreUnknown]) {
      assert.ok(screen.html.includes(value), value);
    }
    assert.doesNotMatch(screen.html, /<row>|<status>|<revision>|<notes>/);
    assert.equal([...screen.html.matchAll(/data-command="hse-inspection-history"/g)].length, rows.length);
    assert.deepEqual(screen.missingKeys, []);
  }
});

test('each role sees only permitted actions and superseded and self-submitted rows have none', async () => {
  const sources = { reviewed: 'submitted', closed: 'reviewed', reopened: 'closed' };
  const rows = statuses.map(status => inspection({ id: `synthetic-${status}`, status }));
  rows.push(inspection({ id: 'synthetic-superseded', status: 'closed', superseded_by_id: 'synthetic-successor' }));
  rows.push(inspection({ id: 'synthetic-own', submitted_by_id: userId }));
  for (const [role, expected] of Object.entries(roleTargets)) {
    const screen = ui({ role, rows });
    await screen.open();
    const actions = [...screen.html.matchAll(/data-command="hse-inspection-status" data-id="([^"]+)" data-to="([^"]+)"/g)];
    assert.deepEqual(actions.map(([, id, to]) => [id, to]), expected.map(to => [`synthetic-${sources[to]}`, to]));
  }
});

test('status actions wait for detail while the badge and History button are visible', async () => {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const screen = ui({ respond: ({ path }) => path === detailPath ? pending : null });
  const opening = screen.open();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(screen.html, /hse-inspection-workflow high">Submitted/);
  assert.match(screen.html, /data-command="hse-inspection-history"/);
  assert.doesNotMatch(screen.html, /data-command="hse-inspection-status"/);
  screen.changeStatus('reviewed');
  assert.equal(screen.dialogs.length, 0);
  release(Response.json(inspection()));
  await opening;
  assert.match(screen.html, /data-command="hse-inspection-status"/);
});

test('review requires a nonblank note, PATCHes it and refreshes the expanded row', async () => {
  const screen = ui({ role: 'verifier', rows: [inspection({ submitted_by_id: null })] });
  await screen.open({ expand: true });
  screen.changeStatus('submitted');
  assert.equal(screen.dialogs.length, 0);
  screen.changeStatus('reviewed');
  assert.equal(screen.form.id, 'hse-inspection-status-form');
  assert.deepEqual(screen.form.dataset, { site: siteId, id: inspectionId, to: 'reviewed' });
  assert.equal(screen.form.elements.note.required, true);
  assert.match(screen.modal, /name="note"[^>]*maxlength="2000"/);
  screen.form.elements.note.value = '  ';
  await screen.save();
  assert.equal(screen.form.error.textContent, messages.en.hseInspectionStatusNoteRequired);
  assert.equal(screen.writes.length, 0);
  screen.form.elements.note.value = '  Synthetic review  ';
  await screen.save();
  await screen.settle();
  assert.equal(screen.writes.length, 1);
  assert.equal(screen.writes[0].path, statusPath);
  assert.deepEqual(JSON.parse(screen.writes[0].options.body), { to: 'reviewed', note: 'Synthetic review' });
  assert.equal(screen.requests.filter(({ path }) => path === listPath).length, 2);
  assert.equal(screen.requests.filter(({ path }) => path === detailPath).length, 2);
  assert.match(screen.html, /aria-expanded="true"/);
  assert.match(screen.html, /hse-inspection-workflow closed">Reviewed/);
  assert.match(screen.html, /data-to="closed"/);
  assert.equal(screen.closed, 1);
  assert.deepEqual(screen.notifications, [messages.en.hseInspectionStatusSaved]);
  assert.deepEqual(screen.missingKeys, []);
});

test('an open finding blocks closure and leaves the form available with localized feedback', async () => {
  for (const language of ['it', 'en']) {
    const screen = ui({ language, rows: [inspection({ status: 'reviewed' })], respond: ({ path }) => path === statusPath
      ? Response.json({ error: 'Synthetic conflict', code: 'FINDINGS_OPEN' }, { status: 409 }) : null });
    await screen.open();
    screen.changeStatus('closed');
    assert.equal(screen.form.elements.note.required, false);
    await screen.save();
    assert.deepEqual(JSON.parse(screen.writes[0].options.body), { to: 'closed', note: '' });
    assert.equal(screen.form.error.textContent, messages[language].hseInspectionFindingsOpen);
    assert.equal(screen.form.error.hidden, false);
    assert.equal(screen.form.submit.disabled, false);
    assert.equal(screen.closed, 0);
    assert.deepEqual(screen.notifications, []);
    assert.deepEqual(screen.missingKeys, []);
  }
});

test('self-review and invalid transition responses use the inspection workflow messages', async () => {
  for (const [code, key] of [['SELF_REVIEW_FORBIDDEN', 'hseInspectionSelfReviewForbidden'],
    ['INVALID_TRANSITION', 'hseInspectionInvalidTransition']]) {
    const screen = ui({ respond: ({ path }) => path === statusPath
      ? Response.json({ error: 'Synthetic conflict', code }, { status: 409 }) : null });
    await screen.open();
    screen.changeStatus('reviewed');
    screen.form.elements.note.value = 'Synthetic note';
    await screen.save();
    assert.equal(screen.form.error.textContent, messages.en[key]);
    assert.equal(screen.closed, 0);
  }
});

test('reopening requires a note and renders revision 2 and the reopened original', async () => {
  const screen = ui({ role: 'editor', language: 'it', rows: [inspection({ status: 'closed' })] });
  await screen.open({ expand: true });
  screen.changeStatus('reopened');
  assert.equal(screen.form.elements.note.required, true);
  await screen.save();
  assert.equal(screen.writes.length, 0);
  screen.form.elements.note.value = 'Synthetic reopen reason';
  await screen.save();
  await screen.settle();
  assert.deepEqual(JSON.parse(screen.writes[0].options.body), { to: 'reopened', note: 'Synthetic reopen reason' });
  const [successor, previous] = screen.html.split('<article class="hse-history-row">').slice(1);
  assert.match(successor, /Inviata/);
  assert.match(successor, /Revisione 2 · Sostituisce la revisione 1/);
  assert.match(previous, /Riaperta/);
  assert.match(previous, /Revisione 1/);
  assert.match(previous, /aria-expanded="true"/);
  assert.doesNotMatch(previous, /data-command="hse-inspection-status"/);
  assert.deepEqual(screen.missingKeys, []);
});

test('history renders ordered audit events and escapes timestamps, actors and notes', async () => {
  const audit = [event('a', 'create', '<Actor>', { status: 'submitted' }),
    event('b', 'update', 'Synthetic reviewer', { status: { from: 'submitted', to: 'reviewed' }, note: '<review & note>' }),
    event('c', 'update', null, { item_evidence: {} }, '<invalid timestamp>')];
  const screen = ui({ role: 'verifier', audit });
  await screen.open();
  assert.ok(!screen.requests.some(({ path }) => path === historyPath));
  const loading = screen.history();
  assert.match(screen.modal, /role="status"/);
  await loading;
  assert.deepEqual([...screen.modal.matchAll(/<li class="event"><strong>([^<]+)<\/strong>/g)].map(([, value]) => value),
    ['Created · Submitted', 'Submitted → Reviewed', 'Updated']);
  for (const value of [`datetime="${auditAt}"`, '&lt;Actor&gt;', 'Synthetic reviewer', '&lt;review &amp; note&gt;',
    '&lt;invalid timestamp&gt;', messages.en.auditUnknownUser]) assert.ok(screen.modal.includes(value), value);
  assert.doesNotMatch(screen.modal, /<form|<Actor>|<review|<invalid timestamp>/);
  assert.equal(screen.dialogs.at(-1).title, messages.en.hseInspectionAudit);
  assert.equal(screen.requests.filter(({ path }) => path === historyPath).length, 1);
  assert.deepEqual(screen.missingKeys, []);
});

test('history shows localized empty and failed states', async () => {
  for (const language of ['it', 'en']) {
    const empty = ui({ language });
    await empty.open();
    await empty.history();
    assert.ok(empty.modal.includes(messages[language].hseInspectionAuditEmpty));
    const failed = ui({ language, respond: ({ path }) => path === historyPath
      ? Response.json({ error: 'Synthetic failure' }, { status: 500 }) : null });
    await failed.open();
    await failed.history();
    assert.ok(failed.modal.includes(`<p role="alert">${messages[language].hseInspectionAuditError}</p>`));
    assert.deepEqual([...empty.missingKeys, ...failed.missingKeys], []);
  }
});

test('offline review is blocked both when opening and when submitting the form', async () => {
  const alreadyOffline = ui();
  await alreadyOffline.open();
  alreadyOffline.disconnect();
  alreadyOffline.changeStatus('reviewed');
  assert.equal(alreadyOffline.dialogs.length, 0);
  assert.deepEqual(alreadyOffline.notifications, [messages.en.hseInspectionOffline]);
  const wentOffline = ui();
  await wentOffline.open();
  wentOffline.changeStatus('reviewed');
  wentOffline.form.elements.note.value = 'Synthetic note';
  wentOffline.disconnect();
  await wentOffline.save();
  assert.equal(wentOffline.form.error.textContent, messages.en.hseInspectionOffline);
  assert.equal(wentOffline.writes.length, 0);
});

test('API client encodes inspection IDs and maps workflow metadata and audit changes', async () => {
  const id = 'synthetic /&';
  const row = inspection({ id, status: 'reviewed', revision: 2, supersedes_id: 'previous', superseded_by_id: 'next',
    submitted_at: auditAt, reviewed_at: auditAt, reviewed_by_id: userId, closed_at: auditAt,
    items: [{ item_code: 'synthetic-item' }], asset: { template_code: 'synthetic-template' } });
  const audit = event('a', 'create', userId, { status: 'submitted', supersedes_id: 'previous' });
  const requests = [];
  const api = createApi({ baseUrl: 'https://api.example.invalid', fetchImpl: async (url, options) => {
    requests.push({ path: new URL(url).pathname, method: options.method ?? 'GET' });
    return Response.json(options.method === 'PATCH' ? row : { inspection: row, history: [audit] });
  } });
  const saved = await api.transitionInspection(id, { to: 'reviewed', note: 'Synthetic review' });
  const history = await api.inspectionHistory(id);
  assert.deepEqual(requests, [{ path: `${inspectionsPath}/synthetic%20%2F%26/status`, method: 'PATCH' },
    { path: `${inspectionsPath}/synthetic%20%2F%26/history`, method: 'GET' }]);
  assert.deepEqual(history.inspection, saved);
  const { status, revision, supersedesId, supersededById, submittedById, submittedAt, reviewedById, reviewedAt, closedAt } = saved;
  assert.deepEqual({ status, revision, supersedesId, supersededById, submittedById, submittedAt, reviewedById, reviewedAt, closedAt },
    { status: 'reviewed', revision: 2, supersedesId: 'previous', supersededById: 'next',
      submittedById: 'synthetic-submitter', submittedAt: auditAt, reviewedById: userId, reviewedAt: auditAt, closedAt: auditAt });
  assert.deepEqual(saved.items, [{ itemCode: 'synthetic-item' }]);
  assert.deepEqual(saved.asset, { templateCode: 'synthetic-template' });
  assert.equal(history.history[0].entityId, inspectionId);
  assert.deepEqual(history.history[0].changes, { status: 'submitted', supersedesId: 'previous' });
});

test('inspection review keys have Italian and English strings', () => {
  const pattern = /^(inspectionWorkflow_|hseInspection(?:Action_|Audit|Revision$|Supersedes$|Status|SelfReview|FindingsOpen|InvalidTransition))/;
  const keys = Object.keys(messages.it).filter(key => pattern.test(key)).sort();
  assert.deepEqual(keys, Object.keys(messages.en).filter(key => pattern.test(key)).sort());
  for (const language of ['it', 'en']) for (const key of keys) {
    assert.ok(messages[language][key]?.trim() && messages[language][key] !== key, `${language}.${key}`);
  }
});
