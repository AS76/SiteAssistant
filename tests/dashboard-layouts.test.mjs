import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createContext, runInContext } from 'node:vm';
import { DASHBOARD_WIDGETS, DEFAULT_DASHBOARD_WIDGETS, defaultDashboardLayout, validDashboardWidgets } from '../app/dashboard-layout.mjs';
import { formatDisplayNumber } from '../app/domain.mjs';
import { messages } from '../app/i18n.mjs';
import { createApi, ApiError } from '../app/api.mjs';
import { createSite } from '../server/repository.mjs';
import { createServer } from '../server/http.mjs';
import { applyMigration } from '../server/migrations/index.mjs';
import { openTestDb, isPg } from './helpers/db.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';

const expectedIds = ['kpi_open_deviations', 'kpi_booked_hours', 'kpi_open_claims', 'kpi_settled_claims',
  'deviations_by_status', 'progress_by_section', 'hours_by_week', 'earned_value', 'priority_work', 'daily_pulse', 'journal_today'];

test('dashboard catalog is fixed, unique, bilingual and defaults contain every widget in catalog order', () => {
  assert.deepEqual(DASHBOARD_WIDGETS.map(widget => widget.id), expectedIds);
  assert.equal(new Set(expectedIds).size, 11);
  assert.deepEqual(DEFAULT_DASHBOARD_WIDGETS, expectedIds);
  assert.deepEqual(defaultDashboardLayout(), { widgets: expectedIds, custom: false });
  const changed = defaultDashboardLayout(); changed.widgets.pop();
  assert.equal(defaultDashboardLayout().widgets.length, 11);
  assert.equal(validDashboardWidgets([...expectedIds].reverse()), true);
  assert.equal(validDashboardWidgets(['journal_today']), true);
  for (const value of [null, undefined, {}, 'journal_today', [], ['unknown'], ['journal_today', 'journal_today'],
    [null], [42], Array(2), [...expectedIds, 'extra']]) assert.equal(validDashboardWidgets(value), false);
  assert.ok(Object.isFrozen(DASHBOARD_WIDGETS));
  for (const widget of DASHBOARD_WIDGETS) assert.ok(Object.isFrozen(widget));
  for (const language of ['it', 'en']) {
    for (const key of [...DASHBOARD_WIDGETS.map(widget => widget.label), 'layoutCustomize', 'layoutReset', 'layoutHint',
      'layoutMoveUp', 'layoutMoveDown', 'layoutInvalid', 'layoutSaved', 'layoutResetDone', 'layoutFallback']) {
      assert.equal(typeof messages[language][key], 'string', `${language}: ${key}`);
    }
  }
});

test('dashboard layout HTTP contract, persistence, authorization and isolation', async t => {
  const { db, close } = await openTestDb();
  t.after(close);
  const site = await createSite(db, { code: randomUUID(), name: 'Synthetic overview site' });
  const other = await createSite(db, { code: randomUUID(), name: 'Synthetic second site' });
  const outsider = await createSite(db, { code: randomUUID(), name: 'Synthetic restricted site' });
  const auth = await authFixture(db, site);
  for (const [role, user] of Object.entries(auth.users)) {
    await db.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)', other.id, user.id, role);
  }
  const api = requestListener(createServer(db));
  const read = (siteId = site.id, role = 'owner') => api(`/api/dashboard/layout?site_id=${siteId}`, { cookie: auth.cookies[role] });
  const save = (widgets, siteId = site.id, role = 'owner', extra = {}) => api('/api/dashboard/layout', {
    method: 'PUT', body: { site_id: siteId, widgets, ...extra }, cookie: auth.cookies[role],
  });
  const reset = (siteId = site.id, role = 'owner') => api(`/api/dashboard/layout?site_id=${siteId}`, {
    method: 'DELETE', cookie: auth.cookies[role],
  });
  const defaultResult = { widgets: expectedIds, custom: false };

  await t.test('GET without a row returns defaults without inserting anything', async () => {
    const response = await read();
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, defaultResult);
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.deepEqual(await db.all('SELECT * FROM dashboard_layouts'), []);
  });

  await t.test('PUT preserves selection and order, upserts one row and keeps identity and creation time', async () => {
    const first = ['journal_today', 'kpi_settled_claims', 'hours_by_week'];
    const response = await save(first);
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, { widgets: first, custom: true });
    assert.deepEqual((await read()).body, response.body);
    const before = await db.get('SELECT * FROM dashboard_layouts WHERE site_id = ? AND owner_id = ?', site.id, auth.users.owner.id);
    assert.deepEqual(JSON.parse(before.widgets_json), first);
    const widgets = [...expectedIds].reverse();
    assert.deepEqual((await save(widgets)).body, { widgets, custom: true });
    assert.deepEqual((await read()).body, { widgets, custom: true });
    const rows = await db.all('SELECT * FROM dashboard_layouts WHERE site_id = ? AND owner_id = ?', site.id, auth.users.owner.id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, before.id);
    assert.deepEqual(rows[0].created_at, before.created_at);
    assert.ok(Number.isFinite(Date.parse(rows[0].updated_at)));
  });

  await t.test('unknown IDs, duplicates, empty and non-array widgets return LAYOUT_INVALID without changing the row', async () => {
    const before = (await read()).body;
    for (const widgets of [['unknown'], ['journal_today', 'unknown'], ['hours_by_week', 'hours_by_week'], [],
      null, {}, 'hours_by_week', 1, true, [null], [1], Array(12).fill('hours_by_week')]) {
      const response = await save(widgets);
      assert.equal(response.status, 400, JSON.stringify(widgets));
      assert.equal(response.body.code, 'LAYOUT_INVALID');
      assert.deepEqual((await read()).body, before);
    }
    const missing = await api('/api/dashboard/layout', { method: 'PUT', body: { site_id: site.id }, cookie: auth.cookies.owner });
    assert.equal(missing.status, 400); assert.equal(missing.body.code, 'LAYOUT_INVALID');
  });

  await t.test('users on the same site and sites for the same user have distinct layouts', async () => {
    const a = ['daily_pulse', 'journal_today'], b = ['kpi_booked_hours'], c = ['earned_value', 'priority_work'];
    await save(a);
    assert.deepEqual((await read(site.id, 'editor')).body, defaultResult);
    assert.deepEqual((await read(other.id)).body, defaultResult);
    await save(b, site.id, 'editor'); await save(c, other.id);
    assert.deepEqual((await read()).body, { widgets: a, custom: true });
    assert.deepEqual((await read(site.id, 'editor')).body, { widgets: b, custom: true });
    assert.deepEqual((await read(other.id)).body, { widgets: c, custom: true });
    // Owner IDs supplied by clients never select another user's layout.
    await save(a, site.id, 'owner', { owner_id: auth.users.editor.id, shared: true });
    assert.deepEqual((await read(site.id, 'editor')).body, { widgets: b, custom: true });
  });

  await t.test('DELETE is idempotent, restores defaults and only removes the current site/user row', async () => {
    const editorBefore = (await read(site.id, 'editor')).body, otherBefore = (await read(other.id)).body;
    for (let n = 0; n < 2; n++) {
      const response = await reset();
      assert.equal(response.status, 200);
      assert.deepEqual(response.body, defaultResult);
      assert.deepEqual((await read()).body, defaultResult);
    }
    assert.equal(await db.get('SELECT id FROM dashboard_layouts WHERE site_id = ? AND owner_id = ?', site.id, auth.users.owner.id), undefined);
    assert.deepEqual((await read(site.id, 'editor')).body, editorBefore);
    assert.deepEqual((await read(other.id)).body, otherBefore);
  });

  for (const role of ['owner', 'editor', 'verifier', 'viewer']) await t.test(`${role} can read, save and reset their own layout`, async () => {
    const widgets = ['priority_work', 'hours_by_week'];
    assert.equal((await read(site.id, role)).status, 200);
    const response = await save(widgets, site.id, role);
    assert.equal(response.status, 200);
    assert.deepEqual((await read(site.id, role)).body, { widgets, custom: true });
    assert.equal((await reset(site.id, role)).status, 200);
    assert.deepEqual((await read(site.id, role)).body, defaultResult);
  });

  await t.test('every method requires a session and site membership, including after membership removal', async () => {
    for (const method of ['GET', 'PUT', 'DELETE']) {
      const body = method === 'PUT' ? { site_id: site.id, widgets: ['daily_pulse'] } : undefined;
      const response = await api(`/api/dashboard/layout${method === 'PUT' ? '' : `?site_id=${site.id}`}`, { method, body });
      assert.equal(response.status, 401);
    }
    const before = await db.all('SELECT * FROM dashboard_layouts');
    // No membership (F-22): the answer is the one for a site that does not exist.
    for (const role of Object.keys(auth.users)) {
      assert.equal((await read(outsider.id, role)).status, 404);
      assert.equal((await save(['daily_pulse'], outsider.id, role)).status, 404);
      assert.equal((await reset(outsider.id, role)).status, 404);
    }
    await save(['daily_pulse'], site.id, 'viewer');
    await db.run('DELETE FROM site_members WHERE site_id = ? AND user_id = ?', site.id, auth.users.viewer.id);
    assert.equal((await read(site.id, 'viewer')).status, 404);
    assert.equal((await save(['journal_today'], site.id, 'viewer')).status, 404);
    assert.equal((await reset(site.id, 'viewer')).status, 404);
    assert.equal((await db.all('SELECT * FROM dashboard_layouts')).length, before.length + 1);
  });

  await t.test('layout writes and deletes do not change dashboard aggregation', async () => {
    const path = `/api/dashboard?site_id=${site.id}`;
    const before = await api(path, { cookie: auth.cookies.owner });
    assert.equal(before.status, 200);
    await save(['journal_today']);
    assert.deepEqual((await api(path, { cookie: auth.cookies.owner })).body, before.body);
    await reset();
    assert.deepEqual((await api(path, { cookie: auth.cookies.owner })).body, before.body);
  });

  await t.test('migration replay preserves rows; unique, foreign key and required JSON constraints hold', async () => {
    await save(['journal_today']);
    const rows = await db.all('SELECT * FROM dashboard_layouts');
    await applyMigration(db, '022_dashboard_layouts.sql', { driver: isPg ? 'pg' : 'sqlite' });
    assert.deepEqual(await db.all('SELECT * FROM dashboard_layouts'), rows);
    const insert = (siteId, ownerId, widgets = '[]') => db.run(`INSERT INTO dashboard_layouts
      (id, site_id, owner_id, widgets_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
    randomUUID(), siteId, ownerId, widgets, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
    await assert.rejects(() => insert(site.id, auth.users.owner.id));
    await assert.rejects(() => insert(randomUUID(), auth.users.owner.id));
    await assert.rejects(() => insert(site.id, randomUUID()));
    await assert.rejects(() => insert(outsider.id, auth.users.owner.id, null));
    assert.deepEqual(await db.all('SELECT * FROM dashboard_layouts'), rows);
  });
});

test('dashboard layout API client sends authenticated GET, PUT and DELETE and preserves errors', async () => {
  const calls = [], widgets = ['journal_today', 'kpi_open_claims'];
  const api = createApi({ baseUrl: '/synthetic/', fresh: true, fetchImpl: async (url, options) => {
    calls.push({ url, options });
    return Response.json({ widgets, custom: options.method === 'PUT' });
  } });
  assert.deepEqual(await api.dashboardLayout('site &/'), { widgets, custom: false });
  assert.deepEqual(await api.saveDashboardLayout('site &/', widgets), { widgets, custom: true });
  assert.deepEqual(await api.deleteDashboardLayout('site &/'), { widgets, custom: false });
  assert.equal(calls[0].url, '/synthetic/api/dashboard/layout?site_id=site+%26%2F');
  assert.equal(calls[0].options.cache, 'reload');
  assert.equal(calls[1].url, '/synthetic/api/dashboard/layout');
  assert.equal(calls[1].options.method, 'PUT');
  assert.deepEqual(JSON.parse(calls[1].options.body), { site_id: 'site &/', widgets });
  assert.equal(calls[2].options.method, 'DELETE');
  assert.equal(calls[2].url, calls[0].url);
  assert.equal(calls[2].options.body, undefined);
  for (const call of calls) assert.equal(call.options.credentials, 'include');
  const failing = createApi({ fetchImpl: async () => Response.json({ error: 'Invalid synthetic layout', code: 'LAYOUT_INVALID' }, { status: 400 }) });
  await assert.rejects(() => failing.saveDashboardLayout('synthetic', ['unknown']), error => error instanceof ApiError
    && error.status === 400 && error.code === 'LAYOUT_INVALID');
});

// The overview renderer is executed with synthetic widgets and a DOM sink: no bootstrap.
const appSource = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
function appSection(start, end) {
  const from = appSource.indexOf(start), to = appSource.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `source section ${start}`);
  return appSource.slice(from, to);
}
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, character =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const localPanels = {
  progress_by_section: '<div id="local-progress">progress</div>',
  deviations_by_status: '<div id="local-deviations">deviations</div>',
  earned_value: '<div id="local-earned">earned</div>',
  hours_by_week: '<div id="local-hours">hours</div>',
  priority_work: '<div id="local-priority">priority</div>',
  daily_pulse: '<div id="local-pulse">pulse</div>',
  journal_today: '<div id="local-journal">journal</div>',
};
function overviewContext(overrides = {}) {
  const context = createContext({
    language: 'it',
    t: key => messages.it[key] ?? key,
    esc: escapeHtml,
    DASHBOARD_WIDGETS,
    formatDisplayNumber,
    localOverviewWidgets: () => localPanels,
    money: () => '0', earnedValueSummary: () => '', donut: () => '', sectionBars: () => '',
    weeklyBookingHours: () => [], deviationManagementCount: () => 0, deviationStatusLabelKey: key => key,
    dateLabel: value => value,
    role: () => undefined, loadAssistantUsage: () => {},
    currentSite: () => ({ id: 'site-a', assistant_enabled: true }),
    assistantUsageState: null, assistantUsageLoad: 0,
    siteId: 'site-a', session: { user: { id: 'synthetic-owner' } }, view: 'overview', offline: false,
    document: { body: { contains: () => true } },
    ...overrides,
  });
  runInContext(appSection('function renderOverviewWidgets(', 'async function readOverviewLayout('), context);
  return context;
}

test('overview keeps the saved panel order inside each column instead of re-sorting it', () => {
  const context = overviewContext();
  const target = { innerHTML: '', dataset: {}, setAttribute() {} };
  // A saved swap that the fixed column lists would silently undo.
  context.renderOverviewWidgets(target,
    ['hours_by_week', 'progress_by_section', 'journal_today', 'daily_pulse', 'priority_work'], null);
  const html = target.innerHTML;
  const at = id => html.indexOf(`data-widget="${id}"`);
  assert.ok(at('hours_by_week') > 0 && at('progress_by_section') > 0);
  assert.ok(at('hours_by_week') < at('progress_by_section'), 'saved order wins in the primary column');
  assert.ok(at('journal_today') < at('daily_pulse') && at('daily_pulse') < at('priority_work'),
    'saved order wins in the aside column');
  // The column partition itself is unchanged: primary blocks stay before the aside.
  assert.ok(at('progress_by_section') < at('journal_today'));
});

test('overview hides the claims KPIs when the dashboard payload has no claims', () => {
  const context = overviewContext();
  const target = { innerHTML: '', dataset: {}, setAttribute() {} };
  // The payload of a site without the impacts module: the core sections are
  // present, but the payload carries no claims.
  const data = { deviations: [], progress: [], hours: [], workDays: [], hoursCoverage: null };
  context.renderOverviewWidgets(target, ['kpi_open_claims', 'kpi_settled_claims', 'kpi_booked_hours'], data);
  const html = target.innerHTML;
  assert.equal(html.includes('data-widget="kpi_open_claims"'), false, 'the open claims KPI is hidden');
  assert.equal(html.includes('data-widget="kpi_settled_claims"'), false, 'the settled claims KPI is hidden');
  assert.ok(html.includes('data-widget="kpi_booked_hours"'), 'the other KPIs stay');
});

test('overview renders the claims KPIs when the payload carries claims', () => {
  const context = overviewContext();
  const target = { innerHTML: '', dataset: {}, setAttribute() {} };
  const data = { deviations: [], progress: [], hours: [], workDays: [], hoursCoverage: null,
    claims: { open: null, settled: null, coverage: {
      open: { known: 0, total: 0 }, settled: { known: 0, total: 0 },
    } } };
  context.renderOverviewWidgets(target, ['kpi_open_claims', 'kpi_settled_claims'], data);
  const html = target.innerHTML;
  assert.ok(html.includes('data-widget="kpi_open_claims"'), 'the open claims KPI renders');
  assert.ok(html.includes('data-widget="kpi_settled_claims"'), 'the settled claims KPI renders');
});

test('assistant cost panel leaves Loading after both overview renders', async () => {
  const usage = { month: '2026-11', estimated_cost_usd: 1.5, requests: 2, unpriced_requests: 0,
    status: 'normal', thresholds_usd: { warning: 10, critical: 18, blocked: 25 } };
  const aside = { hidden: false };
  const body = { innerHTML: '', isConnected: true, closest: () => aside };
  const target = { innerHTML: '', dataset: {}, setAttribute() {} };
  const context = overviewContext({
    role: () => 'owner',
    assistantUsageState: null,
    freshApi: { assistantUsage: async () => usage },
    $: selector => selector === '#assistant-usage-body' ? body : null,
  });
  runInContext(appSection('function assistantUsageBodyHtml(', 'function localOverviewWidgets('), context);
  context.renderOverviewWidgets(target, ['journal_today'], null);
  assert.ok(target.innerHTML.includes(`<p role="status">${messages.it.loading}</p>`), 'first render starts on Loading');
  await context.loadAssistantUsage();
  // The figures render replaces the whole workspace: the cached result must survive it.
  context.renderOverviewWidgets(target, ['journal_today'], null);
  assert.equal(target.innerHTML.includes(messages.it.loading), false, 'the second render keeps the usage');
  assert.match(target.innerHTML, /assistant-usage-summary/);
  assert.ok(target.innerHTML.includes(messages.it.aiUsageNormal));
  assert.equal(aside.hidden, false);
});

for (const language of ['it', 'en']) {
  test(`overview hides the assistant cost panel when the site assistant is disabled (${language})`, () => {
    const usage = { month: '2026-11', estimated_cost_usd: 1.5, requests: 2, unpriced_requests: 0,
      status: 'normal', thresholds_usd: { warning: 10, critical: 18, blocked: 25 } };
    const amount = formatDisplayNumber(1.5, {
      kind: 'money', language, currency: 'USD', currencyDisplay: 'code', maximumFractionDigits: 2, roundingMode: 'trunc',
    });
    const render = enabled => {
      let loads = 0;
      const context = overviewContext({
        language,
        t: key => messages[language][key] ?? key,
        role: () => 'owner',
        currentSite: () => ({ id: 'site-a', assistant_enabled: enabled }),
        assistantUsageState: { siteId: 'site-a', usage },
        loadAssistantUsage: () => { loads += 1; },
      });
      runInContext(appSection('function assistantUsageBodyHtml(', 'function applyAssistantUsage('), context);
      const target = { innerHTML: '', dataset: {}, setAttribute() {} };
      context.renderOverviewWidgets(target, ['journal_today'], null);
      return { html: target.innerHTML, loads };
    };
    const disabled = render(false);
    assert.equal(disabled.html.includes(messages[language].aiUsageTitle), false, 'no cost title when disabled');
    assert.equal(disabled.html.includes(amount), false, 'no cost amount when disabled');
    assert.equal(disabled.html.includes('assistant-usage-summary'), false, 'no usage panel when disabled');
    assert.equal(disabled.html.includes('id="assistant-usage"'), false);
    assert.equal(disabled.loads, 0, 'no usage request when disabled');
    const enabled = render(true);
    assert.ok(enabled.html.includes(messages[language].aiUsageTitle), 'cost title when enabled');
    assert.ok(enabled.html.includes(amount), 'cost amount when enabled');
    assert.ok(enabled.html.includes(messages[language].aiUsageNormal));
    assert.equal(enabled.loads, 1);
  });
}

test('assistant usage is not requested while the site assistant is disabled', async () => {
  let fetches = 0;
  const context = overviewContext({
    role: () => 'owner',
    currentSite: () => ({ id: 'site-a', assistant_enabled: false }),
    freshApi: { assistantUsage: async () => { fetches += 1; return null; } },
  });
  runInContext(appSection('function assistantUsageBodyHtml(', 'function localOverviewWidgets('), context);
  await context.loadAssistantUsage();
  assert.equal(fetches, 0);
});
