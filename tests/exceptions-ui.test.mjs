import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { messages } from '../app/i18n.mjs';
import { createApi, ApiError } from '../app/api.mjs';
import { initialView, navHubs, visibleModules } from '../app/domain.mjs';
import { NAV_ITEMS, MOBILE_BAR, navLabel, renderMoreMenu } from '../app/navigation.mjs';
import {
  RULE_IDS, URGENCY_IDS, exceptionsMessageKeys,
  exceptionRuleKey, exceptionUrgencyKey, exceptionAgeLabel, exceptionOwnerLabel,
  shouldShowCalmExceptions, filterExceptionsData, orderExceptionRules,
  exceptionsRibbonMarkup, exceptionsBannerMarkup, exceptionsToolbarMarkup,
  exceptionsRowMarkup, exceptionsRulePanelMarkup, exceptionsContentMarkup,
} from '../app/exceptions-ui.mjs';

const moduleSource = await readFile(new URL('../app/exceptions-ui.mjs', import.meta.url), 'utf8');
const appSource = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
const swSource = await readFile(new URL('../app/sw.js', import.meta.url), 'utf8');
const cssSource = await readFile(new URL('../app/styles.css', import.meta.url), 'utf8');
const browserC03 = await readFile(new URL('./browser-c03.cjs', import.meta.url), 'utf8');
const browserQuality = await readFile(new URL('./browser-quality.cjs', import.meta.url), 'utf8');
const browserAssets = await readFile(new URL('./browser-assets.cjs', import.meta.url), 'utf8');
const browserPlaces = await readFile(new URL('./browser-places.cjs', import.meta.url), 'utf8');

const esc = value => String(value ?? '').replace(/[&<>"']/g,
  character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const ctx = (language = 'it') => ({
  t: key => messages[language][key] ?? key,
  esc, language, timeZone: 'UTC', siteLabel: 'FITT-01 · Borgo Nuvolario',
});

const site = { id: 'site-1', code: 'FITT-01', name: 'Borgo Nuvolario', operationalDate: '2026-12-22' };
const makeItem = (extra = {}) => ({
  id: 'item-1', siteId: 'site-1', siteCode: 'FITT-01', siteName: 'Borgo Nuvolario',
  ruleId: 'ncr_open_overdue', module: 'quality', urgency: 'critical',
  reference: 'NCR-0012', title: 'Synthetic nonconformance', status: 'issued',
  ageDays: 10, ageKind: 'since_created', occurredAt: '2026-12-12T10:00:00.000Z',
  expectedOwner: { kind: 'company', key: 'responsible_company', name: 'Example company' },
  target: { view: 'quality', id: 'item-1' }, meta: {}, ...extra,
});
const makeRule = (extra = {}) => ({
  id: 'ncr_open_overdue', module: 'quality', status: 'ok', unavailableReason: null,
  threshold: { kind: 'open_overdue', days: 7 }, freshness: '2026-12-22T15:00:00.000Z',
  count: 1, items: [makeItem()], ...extra,
});
const makeData = (extra = {}) => ({
  computedAt: '2026-12-22T15:00:00.000Z',
  scope: { siteId: 'site-1', accessibleSiteCount: 2 },
  allClear: false, partialData: false,
  summary: { total: 1, byUrgency: { critical: 1, high: 0, attention: 0 }, evaluatedRules: 1, unavailableRules: 0 },
  sites: [site], rules: [makeRule()], ...extra,
});

test('exceptions message keys exist in IT and EN with the required dashboard names', () => {
  assert.deepEqual(Object.keys(messages.it).sort(), Object.keys(messages.en).sort());
  for (const key of exceptionsMessageKeys) {
    assert.equal(typeof messages.it[key], 'string', `it: ${key}`);
    assert.equal(typeof messages.en[key], 'string', `en: ${key}`);
  }
  assert.equal(messages.it.exceptions, 'Eccezioni');
  assert.equal(messages.en.exceptions, 'Exceptions dashboard');
  assert.equal(messages.it.exceptionsAllSites, 'Tutti i cantieri accessibili');
  assert.match(messages.it.exceptionsUnavailablePrefix, /^Dato non disponibile$/);
  assert.match(messages.en.exceptionsUnavailablePrefix, /^Data unavailable$/);
  assert.equal(exceptionRuleKey('ncr_open_overdue'), 'exceptionsRule_ncr_open_overdue');
  assert.equal(exceptionRuleKey('unknown'), 'exceptionsRuleUnknown');
  assert.equal(exceptionUrgencyKey('critical'), 'exceptionsUrgencyCritical');
  assert.equal(exceptionUrgencyKey('unknown'), 'exceptionsUrgencyAttention');
});

test('exceptions sits in La Regia as the second entry, keeps the mobile bar at six slots and follows the quality grant', () => {
  assert.equal(initialView({ width: 390, hash: '#exceptions' }), 'exceptions');
  assert.equal(initialView({ width: 1440, hash: '#exceptions' }), 'exceptions');
  assert.equal(NAV_ITEMS.includes('exceptions'), true);
  assert.equal(navLabel('exceptions'), 'exceptions');
  assert.deepEqual(navHubs({ quality: true }).find(hub => hub.id === 'regia').items,
    ['today', 'exceptions', 'overview', 'lookahead']);
  assert.deepEqual(navHubs().find(hub => hub.id === 'regia').items,
    ['today', 'overview', 'lookahead']);
  assert.deepEqual(visibleModules(['exceptions'], { quality: true }), ['exceptions']);
  assert.deepEqual(visibleModules(['exceptions'], { quality: false }), []);
  assert.deepEqual(visibleModules(['exceptions'], {}), []);
  assert.equal(MOBILE_BAR.includes('exceptions'), false);
  assert.equal(MOBILE_BAR.length, 5);
  const icon = key => `<i>${key}</i>`;
  const t = key => messages.it[key];
  const more = renderMoreMenu({ modules: { quality: true }, icon, t });
  assert.match(more, /data-hub="regia"[\s\S]*href="#exceptions"[\s\S]*href="#overview"[\s\S]*href="#lookahead"/);
  const denied = renderMoreMenu({ modules: {}, icon, t });
  assert.doesNotMatch(denied, /href="#exceptions"/);
});

test('the ribbon reports urgency counts and the unavailable rules cell', () => {
  const data = makeData({
    summary: { total: 4, byUrgency: { critical: 2, high: 1, attention: 1 }, evaluatedRules: 5, unavailableRules: 2 },
    partialData: true,
  });
  const html = exceptionsRibbonMarkup(data, ctx());
  assert.match(html, /class="kpi-ribbon exceptions-ribbon"/);
  assert.match(html, /Critiche.*<strong class="num">2<\/strong>/);
  assert.match(html, /Alte.*<strong class="num">1<\/strong>/);
  assert.match(html, /Attenzione.*<strong class="num">1<\/strong>/);
  assert.match(html, /Regole non disp\..*<strong class="num">2<\/strong>/);
});

test('the calm banner appears only for a genuine allClear and never for partial or unavailable rules', () => {
  const okZero = (id, module) => makeRule({ id, module, status: 'ok', count: 0, items: [] });
  const allOk = makeData({
    allClear: true, partialData: false,
    summary: { total: 0, byUrgency: { critical: 0, high: 0, attention: 0 }, evaluatedRules: 2, unavailableRules: 0 },
    rules: [okZero('ncr_open_overdue', 'quality'), okZero('punch_blocking_open', 'quality')],
  });
  assert.equal(shouldShowCalmExceptions(allOk), true);
  const calm = exceptionsContentMarkup(allOk, {}, ctx());
  assert.match(calm, /class="calm-banner"/);
  assert.match(calm, /Nessuna eccezione aperta sui dati verificati/);
  assert.doesNotMatch(calm, /class="today-partial"/);

  const lyingAllClear = { ...allOk, allClear: true, partialData: true };
  assert.equal(shouldShowCalmExceptions(lyingAllClear), false);
  const withUnavailable = makeData({
    allClear: false, partialData: true,
    summary: { total: 0, byUrgency: { critical: 0, high: 0, attention: 0 }, evaluatedRules: 0, unavailableRules: 1 },
    rules: [makeRule({
      id: 'attendance_missing_operational_day', module: 'workforce_presence', status: 'unavailable',
      unavailableReason: 'hr_source_not_configured', threshold: { kind: 'operational_day', graceMinutes: 0 },
      freshness: null, count: null, items: [],
    })],
  });
  assert.equal(shouldShowCalmExceptions(withUnavailable), false);
  const partial = exceptionsContentMarkup(withUnavailable, {}, ctx());
  assert.match(partial, /class="today-partial"/);
  assert.doesNotMatch(partial, /class="calm-banner"/);
  assert.match(partial, /Nessuna eccezione rilevata sui dati disponibili · 1 regole non verificabili/);

  const partialRule = makeData({
    allClear: false, partialData: true,
    summary: { total: 1, byUrgency: { critical: 1, high: 0, attention: 0 }, evaluatedRules: 0, unavailableRules: 1 },
    rules: [makeRule({ status: 'partial', unavailableReason: 'query_timeout' })],
  });
  assert.equal(shouldShowCalmExceptions(partialRule), false);
  const partialMarkup = exceptionsContentMarkup(partialRule, {}, ctx());
  assert.match(partialMarkup, /class="today-partial"/);
  assert.doesNotMatch(partialMarkup, /class="calm-banner"/);
  assert.match(partialMarkup, /Dato non disponibile · Errore lettura per timeout/);
});

test('an ok rule renders panels, op rows with a single badge and a 54px target, while unavailable never shows zero', () => {
  const html = exceptionsRulePanelMarkup(makeRule(), ctx());
  assert.match(html, /class="panel exceptions-rule-panel"/);
  assert.match(html, /data-status="ok"/);
  assert.match(html, /class="op-list"/);
  assert.match(html, /class="op-row exceptions-row urgent"/);
  assert.match(html, /data-command="exceptions-open"/);
  assert.match(html, /data-target-view="quality"/);
  assert.match(html, /data-site-id="site-1"/);
  assert.equal((html.match(/class="badge /g) || []).length, 1, 'one status/urgency badge per row');
  assert.match(html, /▲.*Critica/);
  assert.match(html, /NCR-0012 · Synthetic nonconformance/);
  assert.match(html, /Qualità · NCR · FITT-01 · Borgo Nuvolario · Aperta da 10 gg · Atteso: Impresa responsabile · Example company/);
  assert.match(cssSource, /\.exceptions-row-btn \{[^}]*min-height: 54px/);
  assert.match(cssSource, /a\.op-row, button\.op-row, \.op-row:has\(> a\), \.op-row:has\(> button\) \{ min-height: 54px; \}/);
  assert.match(cssSource, /\.exceptions-row-meta \{[^}]*overflow-wrap: anywhere/);
  assert.match(cssSource, /@media \(width < 640px\) \{[\s\S]*?\.exceptions-toolbar select[^{]*\{ font-size: 16px; \}/);

  const unavailable = makeRule({
    id: 'attendance_missing_operational_day', module: 'workforce_presence', status: 'unavailable',
    unavailableReason: 'hr_source_not_configured', threshold: { kind: 'operational_day', graceMinutes: 0 },
    freshness: null, count: null, items: [],
  });
  const unavailableHtml = exceptionsRulePanelMarkup(unavailable, ctx());
  assert.match(unavailableHtml, /data-status="unavailable"/);
  assert.match(unavailableHtml, /class="badge exceptions-unavailable"/);
  assert.match(unavailableHtml, /Dato non disponibile · Fonte presenze non configurata/);
  assert.doesNotMatch(unavailableHtml, /<strong class="num">/);
  assert.doesNotMatch(unavailableHtml, /exceptions-open/);
  assert.match(unavailableHtml, /Presenze mancanti sul giorno operativo/);
});

test('rule ordering places urgency blocks first, unavailable before zero rules and the zero rules in details', () => {
  const critical = makeRule({ id: 'itp_hold_blocking', module: 'itp', items: [makeItem({
    id: 'itp-1', ruleId: 'itp_hold_blocking', module: 'itp', target: { view: 'itp', id: 'itp-1' },
  })] });
  const attention = makeRule({ id: 'wir_pending_inspection', module: 'wirs', items: [makeItem({
    id: 'wir-1', ruleId: 'wir_pending_inspection', module: 'wirs', urgency: 'attention',
    expectedOwner: { key: 'independent_verifier' }, target: { view: 'wirs', id: 'wir-1' },
  })] });
  const unavailable = makeRule({
    id: 'commitments_missed_no_reason', module: 'tasks', status: 'unavailable',
    unavailableReason: 'no_commitments_in_window', threshold: { kind: 'missed_no_reason', days: 14 },
    count: null, items: [],
  });
  const zero = makeRule({ id: 'punch_blocking_open', module: 'quality', count: 0, items: [] });
  const { active, zero: zeroRules } = orderExceptionRules([zero, attention, unavailable, critical]);
  assert.deepEqual(active.map(rule => rule.id), ['itp_hold_blocking', 'wir_pending_inspection', 'commitments_missed_no_reason']);
  assert.deepEqual(zeroRules.map(rule => rule.id), ['punch_blocking_open']);

  const data = makeData({
    summary: { total: 2, byUrgency: { critical: 1, high: 0, attention: 1 }, evaluatedRules: 2, unavailableRules: 1 },
    partialData: true, rules: [zero, attention, unavailable, critical],
  });
  const html = exceptionsContentMarkup(data, {}, ctx());
  assert.ok(html.indexOf('data-rule="itp_hold_blocking"') < html.indexOf('data-rule="wir_pending_inspection"'));
  assert.ok(html.indexOf('data-rule="wir_pending_inspection"') < html.indexOf('data-rule="commitments_missed_no_reason"'));
  assert.match(html, /<details class="panel exceptions-zero-rules">\s*<summary>Regole senza eccezioni \(1\)<\/summary>/);
  assert.match(html, /Rimanenze bloccanti aperte.*<strong class="num">0<\/strong>/);
});

test('filters select rule and urgency, the toolbar switches to all accessible sites and an empty filter offers reset', () => {
  const data = makeData();
  const filtered = filterExceptionsData(data, { rule: 'ncr_open_overdue', urgency: 'critical' });
  assert.deepEqual(filtered.rules.map(rule => rule.id), ['ncr_open_overdue']);
  assert.equal(filtered.summary.total, 1);
  assert.deepEqual(filterExceptionsData(data, { rule: 'punch_blocking_open' }).rules, []);
  assert.deepEqual(filterExceptionsData(data, { urgency: 'high' }).rules, []);

  const toolbar = exceptionsToolbarMarkup(data, { scopeAll: true, rule: 'ncr_open_overdue', urgency: 'high' }, ctx());
  assert.match(toolbar, /data-exceptions-scope checked/);
  assert.match(toolbar, /<option value="ncr_open_overdue" selected>NCR aperte oltre soglia<\/option>/);
  assert.match(toolbar, /<option value="high" selected>Alta<\/option>/);
  assert.match(toolbar, /Tutti i cantieri accessibili/);
  assert.match(toolbar, /Soglie: NCR &gt;7g · Corr\. &gt;7g/);
  assert.match(toolbar, /data-command="exceptions-reload"/);
  assert.doesNotMatch(exceptionsToolbarMarkup(data, {}, ctx()), /data-exceptions-scope checked/);

  const empty = exceptionsContentMarkup(data, { rule: 'punch_blocking_open' }, ctx());
  assert.match(empty, /class="empty"/);
  assert.match(empty, /Nessuna eccezione con questi filtri/);
  assert.match(empty, /data-command="exceptions-clear-filters"/);
  assert.match(empty, /Azzera filtri/);

  const english = exceptionsContentMarkup(data, {}, ctx('en'));
  assert.match(english, /Exceptions dashboard|Open exceptions|Qualità|Data updated|Open for 10 days/);
  assert.match(english, /All accessible sites/);
  assert.match(english, /Expected: Responsible company · Example company/);
});

test('age, owner and row metadata are localized in both languages without raw keys', () => {
  const item = makeItem({ ageKind: 'since_due', ageDays: 3, expectedOwner: { kind: 'role', key: 'owner_or_verifier' } });
  assert.equal(exceptionAgeLabel(item, ctx('it')), 'Scaduta da 3 gg');
  assert.equal(exceptionAgeLabel(item, ctx('en')), 'Overdue for 3 days');
  assert.equal(exceptionOwnerLabel(item.expectedOwner, ctx('it')), 'Owner / Verificatore');
  assert.equal(exceptionOwnerLabel(item.expectedOwner, ctx('en')), 'Owner / Verifier');
  assert.equal(exceptionAgeLabel(makeItem({
    ageKind: 'since_operational_day_start', ageDays: 0, meta: { hoursOpen: 4.5 },
  }), ctx('it')), 'Giorno operativo aperto da 4.5 h');
  for (const language of ['it', 'en']) {
    const html = exceptionsRowMarkup(item, ctx(language));
    assert.doesNotMatch(html, /exceptions[A-Z]/, `${language}: raw key leaked`);
    assert.equal((html.match(/class="badge /g) || []).length, 1);
  }
});

test('the API wrapper sends snake_case query parameters and propagates server errors', async () => {
  const calls = [];
  const api = createApi({ baseUrl: '/', fetchImpl: async (url, options) => {
    calls.push({ url, options });
    return Response.json(makeData());
  } });
  const result = await api.getExceptions({
    siteId: 'site/1', rule: 'ncr_open_overdue', urgency: 'high', ncrDays: 7, includeFuturePlanned: true,
  });
  assert.equal(result.allClear, false);
  const url = new URL(calls[0].url, 'https://example.invalid');
  assert.equal(url.pathname, '/api/exceptions');
  assert.equal(url.searchParams.get('site_id'), 'site/1');
  assert.equal(url.searchParams.get('rule'), 'ncr_open_overdue');
  assert.equal(url.searchParams.get('urgency'), 'high');
  assert.equal(url.searchParams.get('ncr_days'), '7');
  assert.equal(url.searchParams.get('include_future_planned'), 'true');
  assert.equal(calls[0].options.credentials, 'include');
  await api.getExceptions({});
  assert.equal(calls[1].url, '/api/exceptions');

  const failing = createApi({ baseUrl: '/', fetchImpl: async () => Response.json({ error: 'Synthetic failure', code: 'QUERY_FAILED' }, { status: 500 }) });
  await assert.rejects(() => failing.getExceptions({ siteId: 'site-1' }), error =>
    error instanceof ApiError && error.status === 500 && error.code === 'QUERY_FAILED');
});

test('the shell wires exceptions online-only with epoch-guarded cache, invalidation and originContext', () => {
  const renderer = appSource.slice(appSource.indexOf('function renderExceptions()'),
    appSource.indexOf('function exceptionItemById('));
  assert.ok(renderer.length > 0);
  assert.match(renderer, /if \(view !== 'exceptions' \|\| !moduleVisible\('exceptions'\)\) return;/);
  assert.match(renderer, /offline \|\| !navigator\.onLine/);
  assert.match(renderer, /empty\('coreOnlineOnly', 'coreOnlineHint'\)/);
  assert.match(renderer, /exceptionsContentMarkup\(cached, filters, exceptionsViewContext\(\)\)/);
  assert.match(renderer, /data-command="exceptions-reload"[\s\S]*t\('retry'\)/);
  assert.doesNotMatch(renderer, /addOp|queueOp|enqueue|localStorage|sessionStorage/);

  const block = appSource.slice(appSource.indexOf('const exceptionsCache = new Map();'),
    appSource.indexOf('function exceptionItemById('));
  assert.match(block, /let exceptionsEpoch = 0;/);
  assert.match(block, /freshApi\.getExceptions\(exceptionsQueryParams\(selected, filters\)\)/);
  assert.match(block, /function invalidateExceptions\(\) \{\s*exceptionsEpoch \+= 1;\s*exceptionsCache\.clear\(\);\s*exceptionsLoading\.clear\(\);\s*exceptionsErrors\.clear\(\);/);
  assert.match(block, /if \(epoch !== exceptionsEpoch \|\| session\?\.user\?\.id !== user\) return null;/);
  assert.match(block, /exceptionsErrors\.set\(key, error\);[\s\S]*throw error;/);
  assert.doesNotMatch(block, /catch\(\(\) =>/);

  const clearSession = appSource.slice(appSource.indexOf('function clearSession('),
    appSource.indexOf('// Counts pending 401 invalidations'));
  assert.match(clearSession, /invalidateExceptions\(\)/);
  assert.match(clearSession, /exceptionsFilters = \{ scopeAll: false, rule: '', urgency: '' \}/);
  const selectSite = appSource.slice(appSource.indexOf('function selectSite(id)'),
    appSource.indexOf('function showModal('));
  assert.match(selectSite, /invalidateExceptions\(\)/);
  assert.match(selectSite, /exceptionsFilters = \{ scopeAll: false, rule: '', urgency: '' \}/);

  assert.match(appSource, /exceptions: 'moduli\/panoramica\/'/);
  assert.match(appSource, /module !== 'lookahead' && module !== 'exceptions'/);
  assert.match(appSource, /if \(view === 'exceptions'\) \{ renderExceptions\(\); return; \}/);
  assert.match(appSource, /'exceptions-reload': \(\) => \{ invalidateExceptions\(\); render\(\); \}/);
  assert.match(appSource, /'exceptions-clear-filters': \(\) => \{ exceptionsFilters = \{ scopeAll: false, rule: '', urgency: '' \}; invalidateExceptions\(\); render\(\); \}/);
  assert.match(appSource, /'exceptions-open': \(\) => \{[\s\S]*exceptionItemById\(id, target\.dataset\.rule, target\.dataset\.siteId, target\.dataset\.targetView\)[\s\S]*openExceptionItem\(item\)/);
  assert.match(appSource, /'origin-back-exceptions': \(\) => exceptionsReturnToOrigin\(\)/);
  assert.match(appSource, /source: 'exceptions', targetView, targetId: item\.target\.id,\s*returnTo: 'exceptions', siteId: item\.siteId/);
  for (const target of ['quality', 'wirs', 'itp', 'punch', 'correspondence']) {
    assert.ok(appSource.includes(`void show${target === 'quality' ? 'QualityNcr' : target === 'wirs' ? 'Wir' : target === 'itp' ? 'Itp' : target === 'punch' ? 'Punch' : 'Correspondence'}Detail(item.target.id)`), target);
  }
  assert.match(appSource, /if \(targetView === 'workforce_presence'\) \{ go\('workforce_presence'\); return; \}/);
  assert.match(appSource, /if \(targetView === 'tasks'\) \{\s*taskView = 'list';\s*filters = \{ \.\.\.filters, id: item\.target\.id \};\s*go\('tasks'\);/);
  assert.match(appSource, /const keepExceptionsOrigin = typeof originContext === 'object' && originContext\?\.source === 'exceptions' && originContext\.targetView === view;/);
  assert.match(appSource, /exceptionsOriginBannerMarkup\(\)/);
  assert.match(appSource, /exceptionsOriginModalMarkup\(\)/);
  assert.match(appSource, /document\.addEventListener\('change', event => \{\s*if \(event\.target\.matches\('\[data-exceptions-scope\]'\)\) \{[\s\S]*exceptionsFilter/);
  // The online-only event handlers repaint the exceptions view too.
  assert.match(appSource, /window\.addEventListener\('offline', \(\) => \{[\s\S]*'exceptions'[\s\S]*\]\.includes\(view\)\) \{ closeModal\(\); render\(\); \}/);
  assert.match(appSource, /window\.addEventListener\('online', \(\) => \{[\s\S]*'exceptions'[\s\S]*\]\.includes\(view\)\) render\(\);/);
});

test('the service worker, browser allowlists and styles ship the exceptions module', () => {
  assert.match(swSource, /'\.\/exceptions-ui\.mjs'/);
  assert.match(swSource, /const VERSION = 'siteassistant-v15-136';/);
  const version = Number(/const VERSION = 'siteassistant-v15-(\d+)'/.exec(swSource)?.[1]);
  assert.ok(version >= 136, `cache version ${version}`);
  assert.match(browserC03, /'exceptions-ui\.mjs'/);
  assert.match(browserQuality, /'exceptions-ui\.mjs'/);
  assert.match(browserAssets, /'exceptions-ui\.mjs'/);
  assert.match(browserPlaces, /'exceptions-ui\.mjs'/);
  assert.match(cssSource, /\.exceptions-row-btn \{[^}]*min-height: 54px/);
  assert.match(cssSource, /\.badge\.exceptions-unavailable \{[^}]*var\(--/);
  assert.match(cssSource, /\.exceptions-origin-return button \{ min-height: 44px; \}/);
});

test('the exceptions markup module stays pure and DOM-free', () => {
  assert.doesNotMatch(moduleSource, /\bdocument\./);
  assert.doesNotMatch(moduleSource, /\bwindow\./);
  assert.doesNotMatch(moduleSource, /\bfetch\(/);
  assert.doesNotMatch(moduleSource, /\blocalStorage|\bsessionStorage/);
  assert.match(moduleSource, /export function exceptionsContentMarkup/);
  assert.match(moduleSource, /export function shouldShowCalmExceptions/);
});
